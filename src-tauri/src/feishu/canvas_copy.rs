//! One targeted copy of a verified Chrome selection. Never expose the old
//! pasteboard to the page or use its contents to identify the new selection.
use crate::storage::Result;

#[cfg(not(target_os = "macos"))]
pub(super) fn copy(
    _pid: u32,
    _verify: impl FnOnce(&str, isize) -> Result<()>,
) -> Result<(String, String)> {
    Err("当前系统不支持读取飞书画布".into())
}

#[cfg(target_os = "macos")]
pub(super) fn copy(
    pid: u32,
    verify: impl FnOnce(&str, isize) -> Result<()>,
) -> Result<(String, String)> {
    // Two in-process copies could otherwise claim the same changeCount.
    static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = BUSY.try_lock().map_err(|_| "飞书画布复制正忙")?;
    objc2::rc::autoreleasepool(|_| {
        let session = mac::Session::prepare(pid)?;
        transfer::run(
            &session,
            || Ok(()),
            |before| verify(&session.marker, before),
        )
    })
}

#[cfg(any(target_os = "macos", test))]
mod transfer {
    use super::Result;
    use std::time::{Duration, Instant};

    pub(super) const FRONT: &str = "请保持指定的 Chrome 窗口在前台";
    pub(super) const INVALID: &str = "未取得单项飞书画布表格，请检查选区和复制权限";
    const CHANGED: &str = "剪贴板已变化，已停止读取飞书画布";
    const RESTORE: &str = "未能还原剪贴板，请检查剪贴板内容";
    pub(super) const TSV_LIMIT: usize = 2 * 1024 * 1024;
    pub(super) const HTML_LIMIT: usize = 4 * 1024 * 1024;

    pub(super) trait CopySession {
        type Saved;
        fn front(&self) -> bool;
        fn generation(&self) -> isize;
        fn save(&self) -> Result<Self::Saved>;
        fn marked(&self) -> bool;
        fn read(&self) -> Result<Option<(String, String)>>;
        fn clear_for_restore(&self) -> isize;
        fn restore(&self, saved: Self::Saved) -> bool;
    }

    // Identify the outer envelope without normalizing the strings. The
    // caller validates the exact stylesheet, attributes and cells separately.
    pub(super) fn sheet(tsv: &str, html: &str) -> bool {
        if tsv.len() > TSV_LIMIT
            || html.len() > HTML_LIMIT
            || !tsv.contains('\t')
            || tsv.contains('\0')
            || html.contains('\0')
        {
            return false;
        }
        let mut root = html.trim_ascii();
        if let Some(fragment) = root.strip_prefix(concat!(
            "<meta charset='utf-8'><!--StartFragment-->",
            r#"<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta><style>"#,
        )) {
            let Some((_, body)) = fragment
                .strip_suffix("<!--EndFragment-->")
                .and_then(|s| s.trim_ascii_end().split_once("</style>"))
            else {
                return false;
            };
            root = body.trim_ascii();
        }
        let Some((attrs, table)) = root
            .strip_prefix("<byte-sheet-html-origin")
            .and_then(|s| s.strip_suffix("</byte-sheet-html-origin>"))
            .and_then(|s| s.split_once('>'))
        else {
            return false;
        };
        let table = table.trim_ascii();
        (attrs.is_empty() || attrs.starts_with(|c: char| c.is_ascii_whitespace()))
            && (table.starts_with("<table ") || table.starts_with("<table>"))
            && table.ends_with("</table>")
            && !table.contains("<byte-sheet-html-origin")
    }

    fn check(session: &impl CopySession, expected: isize) -> Result<()> {
        if !session.front() {
            return Err(FRONT.into());
        }
        if session.generation() != expected {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn wait(session: &impl CopySession, before: isize) -> Result<(String, String)> {
        let start = Instant::now();
        let mut seen_copy = false;
        while start.elapsed() < Duration::from_millis(1800) {
            let current = session.generation();
            if current == before + 1 {
                // Chrome can claim the pasteboard before publishing the item.
                seen_copy = true;
                if let Some(pair) = session.read()? {
                    return Ok(pair);
                }
            } else if current != before || seen_copy {
                return Err(CHANGED.into());
            }
            std::thread::sleep(Duration::from_millis(60));
        }
        Err(INVALID.into())
    }

    pub(super) fn run(
        session: &impl CopySession,
        verify: impl FnOnce() -> Result<()>,
        send: impl FnOnce(isize) -> Result<()>,
    ) -> Result<(String, String)> {
        if !session.front() {
            return Err(FRONT.into());
        }
        let before = session.generation();
        if !(0..=isize::MAX - 2).contains(&before) {
            return Err(CHANGED.into());
        }
        let copied = before + 1;
        let saved = session.save()?;
        check(session, before)?;
        verify()?;
        check(session, before)?;
        let sent = send(before);
        if session.generation() == before
            && let Err(reason) = &sent
        {
            return Err(reason.clone());
        }

        let result = wait(session, before);
        if session.generation() != copied || !session.marked() {
            return Err("无法确认选区复制来源或剪贴板已变化，未恢复剪贴板".into());
        }

        // AppKit has no conditional clear. Keep the final check adjacent to
        // the claim, then refuse to write if another owner took over. Never
        // retry a clear or restore on an ambiguous result.
        check(session, copied)?;
        let claimed = session.clear_for_restore();
        if claimed != copied + 1 || session.generation() != claimed || !session.restore(saved) {
            return Err(RESTORE.into());
        }
        sent?;
        let (tsv, html) = result?;
        if !sheet(&tsv, &html) {
            return Err(INVALID.into());
        }
        Ok((tsv, html))
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{
        Result,
        transfer::{CopySession, FRONT, HTML_LIMIT, INVALID, TSV_LIMIT},
    };
    use objc2::{msg_send, rc::Retained, runtime::ProtocolObject};
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardContentsOptions, NSPasteboardItem, NSPasteboardWriting,
        NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSString, ns_string};

    const SAVE: &str = "剪贴板内容过大或无法完整暂存，未发送复制指令";

    pub(super) struct Session {
        pid: i32,
        pub(super) marker: String,
        board: Retained<NSPasteboard>,
    }

    impl Session {
        pub(super) fn prepare(pid: u32) -> Result<Self> {
            let pid = i32::try_from(pid).ok().filter(|p| *p > 0).ok_or(FRONT)?;
            use std::io::Read;
            let mut bytes = [0u8; 16];
            std::fs::File::open("/dev/urandom")
                .and_then(|mut f| f.read_exact(&mut bytes))
                .map_err(|_| "无法创建本次复制标识")?;
            Ok(Self {
                pid,
                marker: format!("todo-grid-{:032x}", u128::from_le_bytes(bytes)),
                board: NSPasteboard::generalPasteboard(),
            })
        }
    }

    impl CopySession for Session {
        type Saved = Retained<NSArray<ProtocolObject<dyn NSPasteboardWriting>>>;

        fn front(&self) -> bool {
            let Some(app) = NSWorkspace::sharedWorkspace().frontmostApplication() else {
                return false;
            };
            // SAFETY: NSRunningApplication.processIdentifier returns Darwin
            // pid_t (i32). The generated accessor requires objc2-app-kit's
            // optional libc dependency, which is not in its locked dependencies.
            let pid: i32 = unsafe { msg_send![&*app, processIdentifier] };
            pid == self.pid
                && app.bundleIdentifier().as_deref() == Some(ns_string!("com.google.Chrome"))
        }

        fn generation(&self) -> isize {
            self.board.changeCount()
        }

        fn save(&self) -> Result<Self::Saved> {
            let items = self.board.pasteboardItems().ok_or(SAVE)?;
            if items.len() > 16 {
                return Err(SAVE.into());
            }
            let mut remaining: usize = 16 * 1024 * 1024;
            let mut saved = Vec::with_capacity(items.len());
            for item in items.to_vec() {
                let types = item.types();
                if !(1..=32).contains(&types.len()) {
                    return Err(SAVE.into());
                }
                let detached = NSPasteboardItem::new();
                for kind in types.to_vec() {
                    remaining = remaining.checked_sub(kind.len()).ok_or(SAVE)?;
                    let data = item.dataForType(&kind).ok_or(SAVE)?;
                    remaining = remaining.checked_sub(data.len()).ok_or(SAVE)?;
                    if !detached.setData_forType(&data, &kind) {
                        return Err(SAVE.into());
                    }
                }
                saved.push(ProtocolObject::<dyn NSPasteboardWriting>::from_retained(
                    detached,
                ));
            }
            Ok(NSArray::from_retained_slice(&saved))
        }

        fn read(&self) -> Result<Option<(String, String)>> {
            let items = self.board.pasteboardItems().ok_or(INVALID)?;
            if items.is_empty() {
                return Ok(None);
            }
            if items.len() != 1 {
                return Err(INVALID.into());
            }
            let item = items.objectAtIndex(0);
            let html_type = ns_string!("public.html");
            let text_type = ns_string!("public.utf8-plain-text");
            let types = item.types();
            if !types.containsObject(html_type) || !types.containsObject(text_type) {
                return Ok(None);
            }
            let text = |kind: &NSString, limit: usize| {
                item.stringForType(kind)
                    .filter(|s| s.len() <= limit)
                    .map(|s| s.to_string())
                    .ok_or(INVALID)
            };
            let html = text(html_type, HTML_LIMIT)?;
            let tsv = text(text_type, TSV_LIMIT)?;
            Ok(Some((tsv, html)))
        }

        fn marked(&self) -> bool {
            // Chromium stores custom data as pairs of UTF-16 strings. The
            // marker is fresh for each copy and never placed in plain text.
            let kind = ns_string!("org.chromium.web-custom-data");
            let Some(data) = self.board.dataForType(kind) else {
                return false;
            };
            if data.len() > HTML_LIMIT {
                return false;
            }
            let bytes = data.to_vec();
            let marker = self
                .marker
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>();
            bytes.windows(marker.len()).any(|s| s == marker)
        }

        fn clear_for_restore(&self) -> isize {
            self.board
                .prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly)
        }

        fn restore(&self, saved: Self::Saved) -> bool {
            saved.is_empty() || self.board.writeObjects(&saved)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Result, transfer::*};
    use std::cell::{Cell, RefCell};

    const TSV: &str = "\t项目\r\n本周\t";
    const ROOT: &str = concat!(
        r#"<byte-sheet-html-origin data-id="1" data-version="4" data-is-embed="true" "#,
        r#"data-grid-line-hidden="false" data-lark-html-role="root" data-copy-type="col">"#,
        r#"<table style="border-collapse: collapse;"><colgroup><col width="72"><col width="143"></colgroup>"#,
        r#"<tbody><tr height="27"><td></td><td>项目</td></tr>"#,
        r#"<tr height="32"><td>本周</td><td></td></tr></tbody></table></byte-sheet-html-origin>"#,
    );
    const START: &str = concat!(
        "<meta charset='utf-8'><!--StartFragment-->",
        r#"<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta>"#,
        "<style><!--br {mso-data-placement:same-cell;}--> td {white-space:nowrap;",
        "border:0.5pt solid #dee0e3;font-size:10pt;font-style:normal;font-weight:normal;",
        "vertical-align:middle;word-break:normal;word-wrap:normal;}</style>",
    );

    fn framed() -> String {
        format!("{START}{ROOT}<!--EndFragment-->")
    }

    #[test]
    fn requires_both_formats_and_a_complete_envelope_within_byte_limits() {
        assert!(sheet(TSV, ROOT));
        assert!(sheet(TSV, &framed()));
        for invalid in ["", "项目", "a\t\0b"] {
            assert!(!sheet(invalid, ROOT));
        }
        for invalid in [
            format!("{START}{ROOT}"),
            format!("{ROOT}<!--EndFragment-->"),
            format!("{ROOT}{ROOT}"),
            format!("<p>{ROOT}</p>"),
            ROOT.replace("origin ", "origin-fake "),
            ROOT.replace("data-id", "\0"),
        ] {
            assert!(!sheet(TSV, &invalid));
        }
        let tsv = "\t".repeat(TSV_LIMIT);
        let html = format!("{}{ROOT}", " ".repeat(HTML_LIMIT - ROOT.len()));
        assert!(sheet(&tsv, &html));
        assert!(!sheet(&(tsv + "x"), ROOT));
        assert!(!sheet(TSV, &(html + " ")));
    }

    #[derive(PartialEq)]
    enum Fault {
        None,
        Save,
        DuringSave,
        DoubleCopy,
        Pending,
        Foreign,
        OtherSheet,
        DuringRead,
        AfterClear,
        Write,
    }

    struct Fake {
        fault: Fault,
        front: Cell<bool>,
        count: Cell<isize>,
        events: RefCell<Vec<&'static str>>,
    }

    impl Fake {
        fn new(fault: Fault) -> Self {
            Self {
                fault,
                front: Cell::new(true),
                count: Cell::new(0),
                events: RefCell::default(),
            }
        }

        fn record(&self, event: &'static str) {
            self.events.borrow_mut().push(event);
        }
    }

    impl Fake {
        fn post_copy(&self) {
            self.record("copy");
            let delta = if self.fault == Fault::DoubleCopy {
                2
            } else {
                1
            };
            self.count.set(self.count.get() + delta);
        }
    }
    fn run(session: &Fake, verify: impl FnOnce() -> Result<()>) -> Result<(String, String)> {
        super::transfer::run(session, verify, |_| {
            session.post_copy();
            Ok(())
        })
    }
    impl CopySession for Fake {
        type Saved = &'static str;
        fn front(&self) -> bool {
            self.front.get()
        }
        fn generation(&self) -> isize {
            self.count.get()
        }
        fn save(&self) -> Result<Self::Saved> {
            self.record("save");
            if self.fault == Fault::Save {
                return Err("unavailable".into());
            }
            if self.fault == Fault::DuringSave {
                self.count.set(1);
            }
            Ok("original")
        }
        fn read(&self) -> Result<Option<(String, String)>> {
            let retry = self.events.borrow().contains(&"read");
            self.record("read");
            match self.fault {
                Fault::Pending if !retry => return Ok(None),
                Fault::DuringRead => self.count.set(2),
                Fault::Foreign => return Ok(Some((TSV.into(), "<p>external</p>".into()))),
                _ => {}
            }
            Ok(Some((TSV.into(), framed())))
        }
        fn marked(&self) -> bool {
            self.fault != Fault::OtherSheet
        }
        fn clear_for_restore(&self) -> isize {
            self.record("clear");
            let claimed = self.count.get() + 1;
            self.count.set(if self.fault == Fault::AfterClear {
                claimed + 1
            } else {
                claimed
            });
            claimed
        }
        fn restore(&self, saved: Self::Saved) -> bool {
            assert_eq!(saved, "original");
            self.record("restore");
            self.fault != Fault::Write
        }
    }

    #[test]
    fn one_verified_copy_returns_the_original_fragment_and_restores_once() {
        let session = Fake::new(Fault::Pending);
        session.count.set(isize::MAX - 2);
        let pair = run(&session, || {
            session.record("verify");
            Ok(())
        })
        .unwrap();
        assert_eq!(pair, (TSV.to_owned(), framed()));
        assert_eq!(
            *session.events.borrow(),
            ["save", "verify", "copy", "read", "read", "clear", "restore"]
        );
    }

    #[test]
    fn not_ready_never_verifies_and_failed_verification_never_posts() {
        for fault in [Fault::Save, Fault::DuringSave] {
            let session = Fake::new(fault);
            assert!(run(&session, || panic!()).is_err());
            assert_eq!(*session.events.borrow(), ["save"]);
        }
        let session = Fake::new(Fault::None);
        for count in [-1, isize::MAX - 1, isize::MAX] {
            session.count.set(count);
            assert!(run(&session, || panic!()).is_err());
        }
        assert!(session.events.borrow().is_empty());
        session.count.set(0);
        assert_eq!(
            run(&session, || Err("selection".into())).unwrap_err(),
            "selection"
        );
        assert!(
            run(&session, || {
                session.count.set(1);
                Ok(())
            })
            .is_err()
        );
        assert!(
            run(&session, || {
                session.front.set(false);
                Ok(())
            })
            .is_err()
        );
        assert!(run(&session, || panic!()).is_err());
        assert_eq!(*session.events.borrow(), ["save", "save", "save"]);
    }

    #[test]
    fn ambiguous_changes_do_not_clear_or_retry_the_clipboard() {
        for fault in [
            Fault::DoubleCopy,
            Fault::Foreign,
            Fault::OtherSheet,
            Fault::DuringRead,
            Fault::AfterClear,
            Fault::Write,
        ] {
            let session = Fake::new(fault);
            assert!(run(&session, || Ok(())).is_err());
            let expected: &[&str] = match session.fault {
                Fault::DoubleCopy => &["save", "copy"],
                Fault::AfterClear => &["save", "copy", "read", "clear"],
                Fault::Foreign | Fault::Write => &["save", "copy", "read", "clear", "restore"],
                _ => &["save", "copy", "read"],
            };
            assert_eq!(session.events.borrow().as_slice(), expected);
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn unsupported_platform_never_verifies() {
        assert!(super::copy(1, |_, _| panic!()).is_err());
    }
}
