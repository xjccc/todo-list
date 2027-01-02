//! A user-selected excerpt is a one-use handoff, never a command, an
//! authorization, a saved task or a provider request.
use super::{Connections, State, WebviewWindow};
use crate::{browser_tasks::plan, storage::Result};
use serde::Serialize;
use std::time::{Duration, Instant};

#[derive(Serialize)]
pub struct Excerpt {
    origin: String,
    text: String,
}

#[derive(Default)]
pub(super) struct Inbox(Option<(Instant, Excerpt)>);

impl Inbox {
    pub(super) fn receive(&mut self, origin: String, text: String) -> bool {
        if origin.ends_with('/')
            || plan::destination(&origin).ok() != Some(format!("{origin}/"))
            || text.trim().is_empty()
            || text.chars().count() > 4000
            || text.contains('\0')
            || plan::private_prompt(&text)
        {
            return false;
        }
        self.0 = Some((Instant::now(), Excerpt { origin, text }));
        true
    }

    pub(super) fn take(&mut self) -> Option<Excerpt> {
        let (received, excerpt) = self.0.take()?;
        (received.elapsed() < Duration::from_secs(600)).then_some(excerpt)
    }
}

#[tauri::command]
pub async fn browser_reference_take(
    window: WebviewWindow,
    state: State<'_, Connections>,
) -> Result<Excerpt> {
    state
        .main(&window)?
        .links
        .get(&super::Browser::Chrome)
        .and_then(|link| link.mailbox.as_ref())
        .and_then(|mail| mail.take_reference())
        .ok_or_else(|| {
            "没有可用的引用。请在 Chrome 扩展中选择本页或选中文字，确认后在 10 分钟内取用。".into()
        })
}

#[test]
fn excerpts_are_bounded_ephemeral_data_not_commands() {
    let mut inbox = Inbox::default();
    let origin = "https://example.org";
    for bad in [
        "http://example.org",
        "https://localhost",
        "https://example.org/path",
        "https://example.org?ticket=secret",
    ] {
        assert!(!inbox.receive(bad.into(), "普通".into()));
    }
    assert!(!inbox.receive(origin.into(), "验证码".into()));
    assert!(!inbox.receive(origin.into(), "字".repeat(4001)));
    assert!(inbox.receive(origin.into(), "/浏览器 不执行".into()));
    assert_eq!(inbox.take().unwrap().text, "/浏览器 不执行");
    assert!(inbox.take().is_none());
    assert!(inbox.receive(origin.into(), "旧内容".into()));
    inbox.0.as_mut().unwrap().0 -= Duration::from_secs(601);
    assert!(inbox.take().is_none());
}
