//! Chrome is a separate delivery channel. Only the native host decides
//! where to write. Neither the site nor the model can supply executable code.
use super::{
    Delivery, PastePolicy, Request, clean,
    edit::{self, CellWrite},
    fingerprint,
    grid::{Sheet, Write},
    validate_chrome,
};
use crate::{
    automation_plan::{Kind, Step},
    desktop_actions::GridWindow,
    storage::Result,
};

#[path = "canvas.rs"]
pub(super) mod canvas;
#[path = "grid_delivery.rs"]
mod grid_delivery;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{thread, time::Duration};

const PAGE: &str = include_str!("chrome_page.js");
const CHANGED: &str = "Chrome 页面、标签或表格已变化，未继续填写";
const INVALID: &str = "无法核实 Chrome 返回的表格，请检查页面和浏览器授权";
const UNKNOWN: &str = "Chrome 写入后的页面回读未通过。可能已部分填写，请核对原表，勿重复执行";

#[cfg(test)]
use crate::browser::chrome::Reply;
use crate::browser::chrome::{Driver, invoke, send};

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    #[serde(default)]
    mode: Option<GridMode>,
    #[serde(default)]
    anchor: Option<String>,
    title: String,
    cells: Vec<Vec<String>>,
    writable: Vec<Vec<bool>>,
    stamp: String,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum GridMode {
    Paste,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Page {
    Grid(Snapshot),
    Selected { selected: usize },
    Link { link: String },
    Error { error: String },
}

impl Page {
    fn grid(self) -> Result<Snapshot> {
        match self {
            Self::Grid(page) => Ok(page),
            Self::Link { .. } | Self::Selected { .. } => Err(CHANGED.into()),
            Self::Error { error } => Err(match error.as_str() {
                "CANVAS" => {
                    "画布或内嵌表格未提供完整可核对的单元格。未写入，请在飞书核对空行并手动填写"
                }
                "AMBIGUOUS" => "网页存在多个同名目标或表格，请核对页面",
                "NOT_FOUND" => "未找到指定页面、标题或表格，请核对链接并等待内容加载",
                "TEXT" => "检测到不适合表格粘贴的公式、引号或控制字符，未写入",
                "OPTION" => "生成的值与网页下拉选项不匹配，未填写",
                "UNWRITABLE" => "目标含非空、只读或无法核实的单元格",
                "CHANGED" => CHANGED,
                _ => INVALID,
            }
            .into()),
        }
    }
}

#[derive(Serialize)]
struct Tab {
    url: String,
    id: String,
}

impl Tab {
    fn inspect(
        driver: Driver,
        request: &Request,
        url: &str,
        allow_open: bool,
    ) -> Result<(Self, Page)> {
        validate_chrome(url)?;
        Self::inspect_page(driver, allow_open, Self::table_payload(url, request))
    }

    fn inspect_page(driver: Driver, allow_open: bool, args: Value) -> Result<(Self, Page)> {
        let url = args["url"].as_str().ok_or(INVALID)?;
        let mut open = json!({"op":"open","url":url,"allowOpen":allow_open});
        if args.get("edit").is_some() {
            open["site"] = json!("feishuDocument");
        }
        let reply = send(driver, open)?;
        if reply.opened && !allow_open {
            return Err(CHANGED.into());
        }
        let tab = Self {
            url: url.into(),
            id: reply.tab,
        };
        // Only the initial preview may reveal an unloaded heading. After one
        // catalogue click, poll the pinned document without clicking again.
        let mut clicked = false;
        for attempt in 0..=8 {
            if attempt > 0 || reply.opened {
                thread::sleep(Duration::from_millis(450));
            }
            let mut payload = args.clone();
            let seek = allow_open && !clicked && payload["heading"] != "" && attempt < 8;
            if seek {
                payload["catalogue"] = json!("seek");
            } else if clicked {
                payload["catalogue"] = json!("wait");
            }
            let page = tab.query(driver, "read", payload)?;
            match &page {
                Page::Error { error } if error == "CATALOGUE_CLICKED" && seek => clicked = true,
                Page::Error { error } if error == "NOT_FOUND" && allow_open && attempt < 8 => {}
                Page::Link { .. } if clicked => return Err(CHANGED.into()),
                _ => return Ok((tab, page)),
            }
        }
        Err(INVALID.into())
    }

    fn evaluate(
        &self,
        driver: Driver,
        request: &Request,
        change: Option<(&[Write], &str, bool)>,
    ) -> Result<Page> {
        let mut payload = self.payload(request);
        let mut op = "read";
        if let Some((writes, expected, dry_run)) = change {
            payload["writes"] = json!(writes);
            payload["expected"] = json!(expected);
            payload["dryRun"] = json!(dry_run);
            if !dry_run {
                op = "write";
            }
        }
        self.query(driver, op, payload)
    }

    fn payload(&self, request: &Request) -> Value {
        Self::table_payload(&self.url, request)
    }

    fn table_payload(url: &str, request: &Request) -> Value {
        json!({"url":url,"title":request.title,"heading":request.heading,
            "headers":request.layout.headers,"sections":request.layout.sections})
    }

    fn query(&self, driver: Driver, op: &str, payload: Value) -> Result<Page> {
        let code = format!("({PAGE})({payload})");
        let mut job = json!({"op":op,"url":self.url,"tab":self.id,"code":code});
        if payload.get("edit").is_some() {
            job["site"] = json!("feishuDocument");
        }
        let reply = send(driver, job)?;
        if reply.tab != self.id || reply.opened {
            return Err(CHANGED.into());
        }
        serde_json::from_str(&reply.result.ok_or(INVALID)?).map_err(|_| INVALID.into())
    }
}

// Direct edits use the linked page, not a computed child page. The tab's
// snapshot binds the reviewed cell values and the identities of the controls.
pub(crate) struct EditPreview {
    pub(super) detail: String,
    tab: Tab,
    args: Value,
    before: Snapshot,
    writes: Vec<CellWrite>,
}

pub(super) fn preview_edit(step: &Step, driver: Driver) -> Result<EditPreview> {
    inspect_edit(driver, step, false)
}

fn inspect_edit(driver: Driver, step: &Step, allow_open: bool) -> Result<EditPreview> {
    if step.via.is_none() {
        return Err(INVALID.into());
    }
    edit::validate(step)?;
    let mode = match step.kind {
        Kind::FeishuSetCell => "set",
        Kind::FeishuAppendCell => "append",
        Kind::FeishuAddRow => "add",
        _ => return Err(INVALID.into()),
    };
    let args = json!({"edit":mode, "url":step.url,"title":"","heading":step.app});
    let (tab, page) = Tab::inspect_page(driver, allow_open, args.clone())?;
    if matches!(&page, Page::Error {error} if error=="CANVAS") {
        return Err("FEISHU_EDIT_CANVAS".into());
    }
    let before = page.grid()?;
    if !clean(&before.title, 180)
        || before.mode.is_some()
        || before.anchor.is_some()
        || before.stamp.is_empty()
        || before.stamp.len() > 512_000
        || !(2..=500).contains(&before.cells.len())
        || before.writable.len() != before.cells.len()
        || before
            .writable
            .iter()
            .zip(&before.cells)
            .any(|(flags, row)| flags.len() != row.len())
    {
        return Err(INVALID.into());
    }
    let changes = edit::plan(step, &before.cells)?;
    for write in &changes.writes {
        if before
            .writable
            .get(write.row)
            .and_then(|r| r.get(write.col))
            != Some(&true)
        {
            return Err("目标单元格不可编辑，请核对表格和权限".into());
        }
    }
    let heading = if step.app.is_empty() {
        "页面唯一表格"
    } else {
        step.app.as_str()
    };
    let digest = fingerprint(json!([tab, before, step, changes.writes]));
    let detail = format!(
        "Google Chrome · 请核对飞书账号和修改内容，页面可能自动保存\n{}\n{} → {}\n{}\n核对标识 {digest}",
        tab.url, before.title, heading, changes.detail
    );
    let plan = EditPreview {
        detail,
        tab,
        args,
        before,
        writes: changes.writes,
    };
    if !plan.writes.is_empty() && plan.dispatch(driver, true)? != plan.before {
        return Err(CHANGED.into());
    }
    Ok(plan)
}

impl EditPreview {
    fn dispatch(&self, driver: Driver, dry_run: bool) -> Result<Snapshot> {
        let mut args = self.args.clone();
        args["writes"] = json!(self.writes);
        args["expected"] = json!(self.before.stamp);
        args["dryRun"] = json!(dry_run);
        self.tab
            .query(driver, if dry_run { "read" } else { "write" }, args)?
            .grid()
    }
}

pub(super) fn apply_edit(plan: EditPreview, driver: Driver) -> Result<String> {
    commit_edit(driver, plan)
}

fn commit_edit(driver: Driver, plan: EditPreview) -> Result<String> {
    if plan.writes.is_empty() {
        return Ok("Chrome 已显示相同内容，未重复写入".into());
    }
    // Never dispatch again after a missing receipt. Read independently, checking
    // the entire table so a changed neighbour cannot be reported as a success.
    let after = plan.dispatch(driver, false).map_err(|_| UNKNOWN)?;
    let mut expected = plan.before.cells;
    for change in &plan.writes {
        expected[change.row][change.col].clone_from(&change.after);
    }
    if after.title != plan.before.title
        || after.cells != expected
        || after.stamp.is_empty()
        || after.stamp == plan.before.stamp
        || after.writable != plan.before.writable
        || after.mode.is_some()
        || after.anchor.is_some()
    {
        return Err(UNKNOWN.into());
    }
    #[cfg(not(test))]
    thread::sleep(Duration::from_millis(450));
    if plan
        .tab
        .query(driver, "read", plan.args)
        .and_then(Page::grid)
        .map_err(|_| UNKNOWN)?
        != after
    {
        return Err(UNKNOWN.into());
    }
    Ok(format!(
        "Chrome 已回读核对 {} 个单元格，请在飞书确认保存状态",
        plan.writes.len()
    ))
}

pub(crate) struct Preview {
    pub(super) detail: String,
    request: Request,
    tab: Tab,
    before: Snapshot,
    writes: Vec<Write>,
    pub(super) desktop: Option<GridWindow>,
}

pub(super) fn preview(request: Request, driver: Driver, paste: PastePolicy) -> Result<Delivery> {
    inspect(driver, request, false, paste)
}

#[cfg(test)]
fn prepare(driver: Driver, request: Request, allow_open: bool) -> Result<Preview> {
    match inspect(driver, request, allow_open, PastePolicy::DesktopDisabled)? {
        Delivery::Chrome(plan) => Ok(*plan),
        _ => Err(INVALID.into()),
    }
}

fn inspect(
    driver: Driver,
    request: Request,
    allow_open: bool,
    paste: PastePolicy,
) -> Result<Delivery> {
    let (entry, page) = Tab::inspect(driver, &request, &request.url, allow_open)?;
    let (entry, tab, page) = if let Page::Link { link } = page {
        if request.title.is_empty()
            || link == request.url
            || link.split_once("/wiki/").map(|s| s.0)
                != request.url.split_once("/wiki/").map(|s| s.0)
        {
            return Err(CHANGED.into());
        }
        let (tab, page) = Tab::inspect(driver, &request, &link, allow_open)?;
        (Some(entry), tab, page)
    } else {
        (None, entry, page)
    };
    // The worker checks the manual plan and its confirmations. Only a
    // directly bound document can be used for a canvas operation.
    if paste == PastePolicy::BackgroundOnly
        && matches!(&page, Page::Error { error } if error == "CANVAS")
    {
        return Err("画布表格需要前台操作。仅后台执行已停止，未写入，请手动核对表格。".into());
    }
    if paste == PastePolicy::GridAndCanvas
        && entry.is_none()
        && !request.title.is_empty()
        && !request.heading.is_empty()
        && matches!(&page,Page::Error {error} if error=="CANVAS")
    {
        return canvas::prepare(driver, request, tab).map(|plan| Delivery::Canvas(Box::new(plan)));
    }
    let before = page.grid()?;
    if !clean(&before.title, 180)
        || (!request.title.is_empty() && request.title != before.title)
        || before.stamp.is_empty()
        || before.stamp.len() > 512_000
        || before.mode.is_some() != before.anchor.is_some()
        || before
            .anchor
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 512_000)
        || before.writable.len() != before.cells.len()
        || before
            .writable
            .iter()
            .any(|r| r.len() != request.layout.headers.len() + 1)
    {
        return Err(INVALID.into());
    }
    let (writes, lines) = Sheet::page_plan(&request, &before.cells)?;
    for write in &writes {
        for (col, value) in write.cells.iter().enumerate() {
            if (before.mode.is_some() || !value.is_empty())
                && !before.writable[write.index][col + 1]
            {
                return Err("目标空行包含不可编辑的列，未写入。请在飞书核对列权限".into());
            }
        }
    }
    let desktop = if !writes.is_empty() && before.mode.is_some() {
        if paste == PastePolicy::BackgroundOnly {
            return Err("该网格需要前台粘贴。仅后台执行已停止，未写入，请手动核对表格。".into());
        }
        if paste == PastePolicy::DesktopDisabled {
            return Err(
                "该网格需要桌面操作插件进行分区粘贴，未写入。请在执行中心启用桌面操作后重新预览"
                    .into(),
            );
        }
        grid_delivery::validate(&writes)?;
        let mut payload = tab.payload(&request);
        payload["check"] = json!(writes);
        if tab.query(driver, "grid", payload)?.grid()? != before {
            return Err(CHANGED.into());
        }
        let pid = tab
            .id
            .split('/')
            .next()
            .and_then(|n| n.parse().ok())
            .ok_or(INVALID)?;
        Some(GridWindow::inspect(pid)?)
    } else {
        None
    };
    if !writes.is_empty()
        && desktop.is_none()
        && tab
            .evaluate(driver, &request, Some((&writes, &before.stamp, true)))?
            .grid()?
            != before
    {
        return Err(CHANGED.into());
    }
    let digest = fingerprint(json!([
        entry,
        tab,
        before,
        request.layout,
        request.rows,
        desktop
    ]));
    let method = if desktop.is_some() {
        "分区粘贴 · 确认后将切到 Chrome，按分区向已选空格发送粘贴事件，不改系统剪贴板。请勿切窗。\n"
    } else {
        ""
    };
    let detail = format!(
        "{method}Google Chrome · 请核对当前登录的飞书账号\n{}\n{} → {}\n{} · 仅填空行，页面可能自动保存\n{}\n核对标识 {digest}",
        tab.url,
        before.title,
        request.location_label(),
        request.layout.headers.join(" | "),
        lines.join("\n")
    );
    Ok(Delivery::Chrome(Box::new(Preview {
        detail,
        request,
        tab,
        before,
        writes,
        desktop,
    })))
}

pub(super) fn apply(
    plan: Preview,
    driver: Driver,
    active: impl Fn() -> Result<()>,
) -> Result<String> {
    if let Some(desktop) = &plan.desktop {
        active()?;
        desktop.activate()?;
        return grid_delivery::paste(driver, &plan, active);
    }
    commit(driver, plan)
}

fn commit(driver: Driver, plan: Preview) -> Result<String> {
    if plan.writes.is_empty() {
        return Ok("Chrome 已显示全部相同记录，未重复写入".into());
    }
    let mut expected = plan.before.cells;
    for write in &plan.writes {
        expected[write.index][1..].clone_from_slice(&write.cells);
    }
    let verify = |change| {
        plan.tab
            .evaluate(driver, &plan.request, change)
            .and_then(Page::grid)
            .ok()
            .filter(|s| s.title == plan.before.title && s.cells == expected && !s.stamp.is_empty())
            .map(|s| s.stamp)
    };
    let stamp = verify(Some((&plan.writes, &plan.before.stamp, false))).ok_or(UNKNOWN)?;
    thread::sleep(Duration::from_millis(450));
    if verify(None) != Some(stamp) {
        return Err(UNKNOWN.into());
    }
    Ok(format!(
        "Chrome 页面已回读核对 {} 行，请在飞书核实保存状态",
        plan.writes.len()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    const ENTRY: &str = "https://example.feishu.cn/wiki/root";
    const CHILD: &str = "https://example.feishu.cn/wiki/child";

    #[cfg(target_os = "macos")]
    #[test]
    fn native_apple_event_bridge_rejects_an_invalid_job_before_opening_chrome() {
        let reply = invoke(json!({"op":"invalid","url":"invalid"})).unwrap();
        assert_eq!(
            reply.error.as_deref(),
            Some("浏览器请求无效，请检查链接与操作")
        );
        assert!(reply.tab.is_empty() && !reply.opened && reply.result.is_none());
    }

    fn request() -> Request {
        super::super::from_rows(
            ENTRY,
            "周报",
            "成员",
            "项目|进度\n当前|计划",
            r#"[["当前","测试","完成"],["计划","复核",""]]"#,
        )
        .unwrap()
    }

    fn reply(value: Value) -> Reply {
        Reply {
            tab: "12/23/34".into(),
            result: Some(value.to_string()),
            opened: false,
            error: None,
        }
    }

    fn page_args(input: &Value) -> Value {
        let code = input["code"].as_str().unwrap();
        let args = code.strip_prefix(&format!("({PAGE})(")).unwrap();
        serde_json::from_str(args.strip_suffix(')').unwrap()).unwrap()
    }

    fn snapshot(written: bool) -> Value {
        let mut cells = json!([["", "项目", "进度"], ["当前", "", ""], ["计划", "", ""]]);
        if written {
            cells[1] = json!(["当前", "测试", "完成"]);
            cells[2] = json!(["计划", "复核", ""]);
        }
        json!({"title":"周报","cells":cells,"writable":[[false,false,false],[false,true,true],[false,true,true]],"stamp":"version-1"})
    }

    #[test]
    fn direct_edits_bind_the_actual_link_row_and_old_value_and_never_replay() {
        let step: Step = serde_json::from_value(json!({
            "kind":"feishuSetCell","via":"chrome","url":"https://team.feishu.cn/docx/demo",
            "app":"项目组","target":"张三","field":"阶段","text":"已完成"
        }))
        .unwrap();
        for failure in ["none", "lost", "changed"] {
            let writes = Cell::new(0);
            let opening = Cell::new(true);
            let driver = |input: Value| -> Result<Reply> {
                assert_eq!(input["site"], "feishuDocument");
                assert_eq!(input["url"], step.url);
                if input["op"] == "open" {
                    assert_eq!(input["allowOpen"], opening.get());
                    return Ok(reply(Value::Null));
                }
                assert_eq!(input["tab"], "12/23/34");
                let args = page_args(&input);
                assert_eq!(args["heading"], "项目组");
                assert_eq!(args["title"], "");
                assert_eq!(args["edit"], "set");
                assert!(args.get("headers").is_none() && args.get("sections").is_none());
                if args.get("writes").is_some() {
                    assert_eq!(args["expected"], "v1");
                    assert_eq!(
                        args["writes"],
                        json!([{"row":1,"col":0,"before":"待处理","after":"已完成"}])
                    );
                    assert_eq!(args["dryRun"], input["op"] == "read");
                }
                if input["op"] == "write" {
                    assert!(!opening.get());
                    writes.set(writes.get() + 1);
                    if failure == "lost" {
                        return Err("lost".into());
                    }
                }
                let changed = writes.get() > 0;
                let value = if changed { "已完成" } else { "待处理" };
                let stamp = if !changed {
                    "v1"
                } else if failure == "changed" && input["op"] == "read" {
                    "v3"
                } else {
                    "v2"
                };
                Ok(reply(
                    json!({"title":"项目清单","cells":[["阶段","姓名"],[value,"张三"]],
                  "writable":[[false,false],[true,false]],"stamp":stamp}),
                ))
            };
            let preview = inspect_edit(&driver, &step, true).unwrap();
            assert!(preview.detail.contains("待处理") && preview.detail.contains("已完成"));
            assert!(preview.detail.contains("项目组") && preview.detail.contains(&step.url));
            opening.set(false);
            let fresh = inspect_edit(&driver, &step, false).unwrap();
            assert_eq!(preview.detail, fresh.detail);
            assert_eq!(writes.get(), 0);
            assert_eq!(commit_edit(&driver, fresh).is_ok(), failure == "none");
            let repeat = inspect_edit(&driver, &step, false).unwrap();
            assert!(repeat.writes.is_empty());
            commit_edit(&driver, repeat).unwrap();
            assert_eq!(writes.get(), 1);
        }
    }

    #[test]
    fn direct_edits_reject_ambiguous_or_incomplete_tables_and_foreign_tabs() {
        let step: Step = serde_json::from_value(json!({
            "kind":"feishuAppendCell","via":"chrome","url":ENTRY,
            "target":"张三","field":"备注","text":"已确认"
        }))
        .unwrap();
        let valid = json!({"title":"项目清单","cells":[["姓名","备注"],["张三","初稿"]],
            "writable":[[false,false],[false,true]],"stamp":"v1"});
        let mut duplicate = valid.clone();
        duplicate["cells"]
            .as_array_mut()
            .unwrap()
            .push(json!(["张三", ""]));
        duplicate["writable"]
            .as_array_mut()
            .unwrap()
            .push(json!([false, true]));
        let mut locked = valid.clone();
        locked["writable"][1][1] = json!(false);
        for value in [
            duplicate,
            locked,
            json!({"link": CHILD}),
            json!({"cells":[]}),
        ] {
            let driver = |args: Value| {
                assert_ne!(args["op"], "write");
                Ok(reply(value.clone()))
            };
            assert!(inspect_edit(&driver, &step, false).is_err());
        }
        let driver = |args: Value| {
            let mut output = reply(valid.clone());
            if args["op"] == "read" {
                output.tab = "1/2/3".into();
            }
            Ok(output)
        };
        assert!(inspect_edit(&driver, &step, false).is_err());
        let original = inspect_edit(&|_| Ok(reply(valid.clone())), &step, false).unwrap();
        let mut changed = valid;
        changed["stamp"] = json!("v2");
        let fresh = inspect_edit(&|_| Ok(reply(changed.clone())), &step, false).unwrap();
        assert_ne!(original.detail, fresh.detail);
    }

    #[test]
    fn chrome_one_write_is_followed_by_a_separate_read_and_never_replayed() {
        for lost in [true, false] {
            let writes = Cell::new(0);
            let opening = Cell::new(true);
            let driver = |input: Value| -> Result<Reply> {
                if input["op"] == "open" {
                    assert_eq!(input["allowOpen"], opening.get());
                    return Ok(reply(Value::Null));
                }
                assert_eq!(input["tab"], "12/23/34");
                if input["url"] == ENTRY {
                    assert_eq!(input["op"], "read");
                    return Ok(reply(json!({"link":CHILD})));
                }
                assert_eq!(input["url"], CHILD);
                let args = page_args(&input);
                assert_eq!(args["heading"], "成员");
                if !args["writes"].is_null() {
                    assert_eq!(args["expected"], "version-1");
                    assert_eq!(
                        args["writes"][0],
                        json!({"index":1,"cells":["测试","完成"]})
                    );
                    assert_eq!(args["dryRun"], input["op"] == "read");
                }
                if input["op"] == "write" {
                    writes.set(writes.get() + 1);
                    if lost {
                        return Err("lost".into());
                    }
                }
                Ok(reply(snapshot(writes.get() == 1)))
            };
            let plan = prepare(&driver, request(), true).unwrap();
            assert!(plan.detail.contains(CHILD) && plan.detail.contains("第 2 行"));
            assert_eq!(writes.get(), 0);
            opening.set(false);
            let fresh = prepare(&driver, request(), false).unwrap();
            assert_eq!(plan.detail, fresh.detail);
            assert_eq!(commit(&driver, fresh).is_err(), lost);
            assert_eq!(writes.get(), 1);
            let repeat = prepare(&driver, request(), false).unwrap();
            assert!(repeat.writes.is_empty());
            commit(&driver, repeat).unwrap();
            assert_eq!(writes.get(), 1);
        }
    }

    #[test]
    fn catalogue_reveal_is_preview_only_and_followed_by_pinned_reads() {
        let reads = Cell::new(0);
        let driver = |input: Value| {
            assert_eq!(input["url"], ENTRY);
            if input["op"] == "open" {
                return Ok(reply(Value::Null));
            }
            assert_eq!(input["tab"], "12/23/34");
            assert_eq!(input["op"], "read");
            let args = page_args(&input);
            let n = reads.get();
            reads.set(n + 1);
            let expected = match n {
                0 | 1 => json!("seek"),
                2 | 3 => json!("wait"),
                _ => Value::Null,
            };
            assert_eq!(args["catalogue"], expected);
            Ok(reply(match n {
                0 | 2 => json!({"error":"NOT_FOUND"}),
                1 => json!({"error":"CATALOGUE_CLICKED"}),
                _ => snapshot(false),
            }))
        };
        let preview = prepare(&driver, request(), true).unwrap();
        let fresh = prepare(&driver, request(), false).unwrap();
        assert_eq!(preview.detail, fresh.detail);
        assert_eq!(reads.get(), 7);
    }

    #[test]
    fn empty_title_and_heading_keep_the_entry_tab_and_require_a_stable_readback() {
        let direct = || Request {
            title: String::new(),
            heading: String::new(),
            ..request()
        };
        let redirect = |_: Value| Ok(reply(json!({"link":CHILD})));
        assert!(prepare(&redirect, direct(), false).is_err());

        let writes = Cell::new(0);
        let driver = |input: Value| {
            assert_eq!(input["url"], ENTRY);
            if input["op"] == "write" {
                writes.set(writes.get() + 1);
                return Ok(reply(snapshot(true)));
            }
            if writes.get() > 0 {
                assert_eq!(input["op"], "read");
                return Ok(reply(json!({"error":"AMBIGUOUS"})));
            }
            Ok(reply(snapshot(false)))
        };
        let preview = prepare(&driver, direct(), true).unwrap();
        assert!(preview.detail.contains("周报 → 页面唯一表格"));
        let fresh = prepare(&driver, direct(), false).unwrap();
        assert_eq!(preview.detail, fresh.detail);
        assert_eq!(writes.get(), 0);
        assert_eq!(commit(&driver, fresh).unwrap_err(), UNKNOWN);
        assert_eq!(writes.get(), 1);
    }

    #[test]
    fn background_only_grid_and_canvas_stop_without_suggesting_frontend_permissions() {
        let mut grid = snapshot(false);
        grid["mode"] = json!("paste");
        grid["anchor"] = json!("stable");
        for result in [grid, json!({"error":"CANVAS"})] {
            let driver = |input: Value| {
                assert!(matches!(input["op"].as_str(), Some("open" | "read")));
                Ok(reply(result.clone()))
            };
            let error = preview(request(), &driver, PastePolicy::BackgroundOnly)
                .err()
                .unwrap();
            assert!(
                error.contains("仅后台执行已停止") && !error.contains("启用桌面"),
                "{error}"
            );
        }
    }

    #[test]
    fn weekly_canvas_preview_is_read_only_and_binds_verified_session_rows() {
        let inspect_calls = Cell::new(0);
        let driver = |input: Value| match input["op"].as_str().unwrap() {
            "open" => Ok(reply(json!({}))),
            "read" => Ok(reply(json!({"error":"CANVAS"}))),
            "grid" => {
                inspect_calls.set(inspect_calls.get() + 1);
                assert!(!input["code"].as_str().unwrap().contains("示例甲"));
                Ok(reply(
                    json!({"anchor":"same-sheet","width":752,"height":326}),
                ))
            }
            _ => panic!("preview must not copy, focus, or write"),
        };
        let weekly = |name: &str| {
            let mut req = request();
            let raw = format!(r#"[["当前","{name}","联调"],["计划","示例乙","复核"]]"#);
            let result = crate::session::result(&raw, true).unwrap();
            req.rows = req.layout.parse_rows(&result).unwrap();
            req
        };
        for paste in [
            PastePolicy::DesktopDisabled,
            PastePolicy::Grid,
            PastePolicy::BackgroundOnly,
        ] {
            assert!(inspect(&driver, weekly("示例甲"), false, paste).is_err());
        }
        assert_eq!(inspect_calls.get(), 0);
        let original =
            inspect(&driver, weekly("示例甲"), false, PastePolicy::GridAndCanvas).unwrap();
        let changed = inspect(&driver, weekly("改变"), false, PastePolicy::GridAndCanvas).unwrap();
        assert!(original.needs_desktop());
        assert!(original.detail().contains("当前 · 第 1 行 · 项目 → 示例甲"));
        assert_ne!(original.detail(), changed.detail());
        assert_eq!(inspect_calls.get(), 2);
    }

    #[test]
    fn chrome_rejects_out_of_scope_links_canvas_partial_grids_and_changed_previews() {
        let mut locked = snapshot(false);
        locked["writable"][1][2] = json!(false);
        for data in [
            json!({"link":"https://other.feishu.cn/wiki/child"}),
            json!({"error":"CANVAS"}),
            json!({"cells":[]}),
            locked,
        ] {
            let driver = |input: Value| {
                assert_eq!(input["url"], ENTRY);
                assert_ne!(input["op"], "write");
                Ok(reply(data.clone()))
            };
            assert!(prepare(&driver, request(), false).is_err());
        }
        let normal = prepare(&|_| Ok(reply(snapshot(false))), request(), false).unwrap();
        let mut moved = snapshot(false);
        moved["stamp"] = json!("version-2");
        let latest = prepare(&|_| Ok(reply(moved.clone())), request(), false).unwrap();
        assert_ne!(normal.detail, latest.detail);
    }
}

#[cfg(test)]
#[path = "grid_tests.rs"]
mod grid_tests;
