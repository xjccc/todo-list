//! Chrome is a separate delivery channel. Only the native host decides
//! where to write. Neither the site nor the model can supply executable code.
use super::{
    Request, clean, fingerprint,
    grid::{Sheet, Write},
    validate_chrome,
};
use crate::{desktop_actions::GridWindow, storage::Result};

#[path = "grid_delivery.rs"]
mod grid_delivery;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{thread, time::Duration};

const PAGE: &str = include_str!("chrome_page.js");
const CHANGED: &str = "Chrome 页面、标签或表格已变化，未继续填写";
const INVALID: &str = "无法核实 Chrome 返回的表格，请检查页面和浏览器授权";
const UNKNOWN: &str = "Chrome 写入后的页面回读未通过。可能已部分填写，请核对原表，勿重复执行";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    #[serde(default)]
    tab: String,
    #[serde(default)]
    opened: bool,
    result: Option<String>,
    error: Option<String>,
}

#[cfg(target_os = "macos")]
fn invoke(input: Value) -> Result<Reply> {
    use std::process::{Command, Stdio};
    let mut child = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", include_str!("chrome_driver.js")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动系统自动化工具")?;
    let data = crate::local_tool::exchange(
        &mut child,
        Some(&input.to_string()),
        Duration::from_secs(25),
        2_000_000,
    );
    let Ok((true, out)) = data else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Chrome 未正常响应，请检查系统自动化授权及页面状态".into());
    };
    serde_json::from_slice(&out).map_err(|_| INVALID.into())
}

#[cfg(not(target_os = "macos"))]
fn invoke(_: Value) -> Result<Reply> {
    Err("通过 Chrome 填写目前仅支持 macOS，请改用飞书 CLI".into())
}

type Driver<'a> = &'a dyn Fn(Value) -> Result<Reply>;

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
                    "已找到目标标题，画布或内嵌表格未提供完整可核对的单元格。未写入，请在上一步「核对原表空行」按分区处理"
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

fn send(driver: Driver, input: Value) -> Result<Reply> {
    let reply = driver(input)?;
    if let Some(error) = reply.error {
        return Err(error);
    }
    if reply.tab.split('/').count() != 3
        || !reply
            .tab
            .split('/')
            .all(|s| s.parse::<u64>().is_ok_and(|n| n > 0))
    {
        return Err(INVALID.into());
    }
    Ok(reply)
}

impl Tab {
    fn inspect(
        driver: Driver,
        request: &Request,
        url: &str,
        allow_open: bool,
    ) -> Result<(Self, Page)> {
        validate_chrome(url)?;
        let reply = send(
            driver,
            json!({"op":"open","url":url,"allowOpen":allow_open}),
        )?;
        if reply.opened && !allow_open {
            return Err(CHANGED.into());
        }
        let tab = Self {
            url: url.into(),
            id: reply.tab,
        };
        // A newly opened wiki can render its headings asynchronously. Only
        // poll reads on that same tab. Never repeat an open or a write.
        for attempt in 0..=8 {
            if attempt > 0 || reply.opened {
                thread::sleep(Duration::from_millis(450));
            }
            let page = tab.evaluate(driver, request, None)?;
            if matches!(&page, Page::Error {error} if error=="NOT_FOUND")
                && allow_open
                && attempt < 8
            {
                continue;
            }
            return Ok((tab, page));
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
        json!({"url":self.url,"title":request.title,"heading":request.heading,
            "headers":request.layout.headers,"sections":request.layout.sections})
    }

    fn query(&self, driver: Driver, op: &str, payload: Value) -> Result<Page> {
        let code = format!("({PAGE})({payload})");
        let reply = send(
            driver,
            json!({"op":op,"url":self.url,"tab":self.id,"code":code}),
        )?;
        if reply.tab != self.id || reply.opened {
            return Err(CHANGED.into());
        }
        serde_json::from_str(&reply.result.ok_or(INVALID)?).map_err(|_| INVALID.into())
    }
}

pub(crate) struct Preview {
    pub(super) detail: String,
    request: Request,
    tab: Tab,
    before: Snapshot,
    writes: Vec<Write>,
    pub(super) desktop: Option<GridWindow>,
}

pub(super) fn preview(request: Request, allow_open: bool, desktop: bool) -> Result<Preview> {
    inspect(&invoke, request, allow_open, desktop)
}

#[cfg(test)]
fn prepare(driver: Driver, request: Request, allow_open: bool) -> Result<Preview> {
    inspect(driver, request, allow_open, false)
}

fn inspect(
    driver: Driver,
    request: Request,
    allow_open: bool,
    desktop_enabled: bool,
) -> Result<Preview> {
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
                return Err("目标空行包含不可编辑的列，未写入。可复制会话结果".into());
            }
        }
    }
    let desktop = if !writes.is_empty() && before.mode.is_some() {
        if !desktop_enabled {
            return Err(
                "该网格需要桌面操作插件进行分区粘贴，未写入。也可在上一步手动核对空行".into(),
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
        request.heading,
        request.layout.headers.join(" | "),
        lines.join("\n")
    );
    Ok(Preview {
        detail,
        request,
        tab,
        before,
        writes,
        desktop,
    })
}

pub(super) fn apply(plan: Preview, active: impl Fn() -> Result<()>) -> Result<String> {
    if let Some(desktop) = &plan.desktop {
        active()?;
        desktop.activate()?;
        return grid_delivery::paste(&invoke, &plan, active);
    }
    commit(&invoke, plan)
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
            Some("飞书页面请求无效，请检查链接与操作")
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

    fn snapshot(written: bool) -> Value {
        let mut cells = json!([["", "项目", "进度"], ["当前", "", ""], ["计划", "", ""]]);
        if written {
            cells[1] = json!(["当前", "测试", "完成"]);
            cells[2] = json!(["计划", "复核", ""]);
        }
        json!({"title":"周报","cells":cells,"writable":[[false,false,false],[false,true,true],[false,true,true]],"stamp":"version-1"})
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
                let code = input["code"].as_str().unwrap();
                let args: Value = serde_json::from_str(
                    code.strip_prefix(&format!("({PAGE})("))
                        .unwrap()
                        .strip_suffix(')')
                        .unwrap(),
                )
                .unwrap();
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
