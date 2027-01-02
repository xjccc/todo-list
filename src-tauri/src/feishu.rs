//! A session supplies data, never a sheet address or an executable expression.
//! The confirmed rule selects either a Chrome tab or the user's lark-cli account.
mod api;
mod chrome;
pub(crate) mod document;
mod document_chrome;
pub(crate) mod edit;
mod grid;
mod sheet_edit;
#[cfg(test)]
mod tests;

use crate::automation_plan::{Step, TableChannel};
use crate::browser::chrome::Driver;
use crate::storage::Result;
use api::{Api, Live, Target};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use grid::{Layout, Write};
use serde_json::json;
use sha2::{Digest, Sha256};

pub(crate) enum Delivery {
    BrowserEdit(Box<chrome::EditPreview>),
    SheetEdit(Box<sheet_edit::Plan>),
    Document(Box<document::Plan>),
    BrowserDocument(Box<document_chrome::Plan>),
    Direct(Box<Plan>),
    Chrome(Box<chrome::Preview>),
    Canvas(Box<chrome::canvas::Plan>),
}

impl Delivery {
    pub(crate) fn needs_desktop(&self) -> bool {
        matches!(self, Self::Canvas(_))
            || matches!(self, Self::Chrome(plan) if plan.desktop.is_some())
    }

    pub fn detail(&self) -> &str {
        match self {
            Self::BrowserEdit(plan) => &plan.detail,
            Self::SheetEdit(plan) => &plan.detail,
            Self::Document(plan) => &plan.detail,
            Self::BrowserDocument(plan) => &plan.detail,
            Self::Direct(plan) => &plan.detail,
            Self::Chrome(plan) => &plan.detail,
            Self::Canvas(plan) => &plan.detail,
        }
    }
}

pub(crate) fn validate_chrome(url: &str) -> Result<()> {
    api::address(url)?;
    let tenant = url
        .strip_prefix("https://")
        .and_then(|s| s.split_once(".feishu.cn/wiki/"))
        .map(|s| s.0);
    if !tenant.is_some_and(|s| s.len() <= 63 && !s.starts_with('-') && !s.ends_with('-')) {
        return Err("Chrome 方式仅支持飞书知识库页面的纯链接".into());
    }
    Ok(())
}

pub(crate) struct Plan {
    pub detail: String,
    request: Request,
    target: Target,
    writes: Vec<Write>,
    ranges: Vec<serde_json::Value>,
    protected: String,
}

struct Request {
    url: String,
    title: String,
    heading: String,
    layout: Layout,
    rows: Vec<Vec<String>>,
}

impl Request {
    fn location_label(&self) -> &str {
        if self.heading.is_empty() {
            "页面唯一表格"
        } else {
            &self.heading
        }
    }
}

fn clean(s: &str, length: usize) -> bool {
    !s.is_empty()
        && s.trim() == s
        && s.chars().count() <= length
        && !s.chars().any(|c| c.is_control() || matches!(c,'\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}' | '\u{200b}'))
}

pub(crate) fn validate(url: &str, title: &str, heading: &str, layout: &str) -> Result<()> {
    checked_layout(url, title, heading, layout).map(drop)
}

// Keep empty cells (including the last one) and whitespace for parse_rows to check.
pub(crate) fn fixed_rows(text: &str) -> Result<String> {
    if text.contains("{{") {
        return Err("固定填表内容不支持变量".into());
    }
    let rows: Vec<Vec<_>> = text.lines().map(|line| line.split('|').collect()).collect();
    serde_json::to_string(&rows).map_err(|_| "无法转换飞书表格内容".into())
}

pub(crate) fn validate_fixed_rows(layout: &str, text: &str) -> Result<()> {
    validate_session_rows(layout, &fixed_rows(text)?)
}

pub(crate) fn validate_session_rows(layout: &str, rows: &str) -> Result<()> {
    Layout::parse(layout)?.parse_rows(rows).map(drop)
}

fn checked_layout(url: &str, title: &str, heading: &str, layout: &str) -> Result<Layout> {
    api::address(url)?;
    if (!title.is_empty() && !clean(title, 120)) || (!heading.is_empty() && !clean(heading, 80)) {
        return Err("请核对飞书页面名、文档内标题或工作表名".into());
    }
    let literal = title.replace("{{周日}}", "");
    if literal.contains("{{") || literal.contains("}}") || heading.contains("{{") {
        return Err("页面名只支持周日变量，定位标题请填写原文".into());
    }
    Layout::parse(layout)
}

// Resolve the exact destination before a potentially billable model call.
// None of the location, cell contents or identifiers are part of its prompt.
pub(crate) fn locate(url: String, title: String, heading: String, layout: &str) -> Result<String> {
    let layout = checked_layout(&url, &title, &heading, layout)?;
    let request = Request {
        url,
        title,
        heading,
        layout,
        rows: vec![],
    };
    let target = api::resolve(&Live, &request)?;
    let sheet = grid::read(&Live, &target, request.layout.headers.len())?;
    sheet.plan(&request, &target)?;
    let digest = fingerprint(json!([target, request.heading, request.layout]));
    Ok(format!(
        "已定位飞书 · 入口域名 {} · 账号 {} · {} → {} → {}\n目标标识 {digest}（填写前另行核对）\n",
        target.tenant,
        target.account.label,
        target.title,
        request.location_label(),
        target.tab
    ))
}

pub(crate) fn preview_edit(step: &Step, driver: Driver) -> Result<Delivery> {
    edit::validate(step)?;
    match step.via {
        Some(TableChannel::Chrome) => match chrome::preview_edit(step, driver) {
            Ok(plan) => Ok(Delivery::BrowserEdit(Box::new(plan))),
            Err(message) if message == "FEISHU_EDIT_CANVAS" => Err("此表格由画布绘制，Chrome 无法核对原值。未写入，请在编辑页改选飞书 CLI 并重新预览。".into()),
            Err(message) => Err(message),
        },
        None => sheet_edit::preview(step).map(|plan| Delivery::SheetEdit(Box::new(plan))),
    }
}

pub(crate) fn preview_document(step: &Step, text: &str, driver: Driver) -> Result<Delivery> {
    match step.via {
        Some(TableChannel::Chrome) => document_chrome::preview(&step.url, &step.app, text, driver)
            .map(|plan| Delivery::BrowserDocument(Box::new(plan))),
        None => document::preview(&step.url, &step.app, text)
            .map(|plan| Delivery::Document(Box::new(plan))),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum PastePolicy {
    BackgroundOnly,
    DesktopDisabled,
    Grid,
    GridAndCanvas,
}

pub(crate) fn preview(
    step: &Step,
    title: &str,
    rows: &str,
    driver: Driver,
    paste: PastePolicy,
) -> Result<Delivery> {
    if !step.confirm {
        return Err("填写飞书表格需要本次确认".into());
    }
    let request = from_rows(&step.url, title, &step.app, &step.field, rows)?;
    match step.via {
        Some(TableChannel::Chrome) => chrome::preview(request, driver, paste),
        None => inspect(&Live, request).map(|p| Delivery::Direct(Box::new(p))),
    }
}

#[cfg(test)]
fn prepare(
    api: &impl Api,
    url: &str,
    title: &str,
    heading: &str,
    layout: &str,
    rows: &str,
) -> Result<Plan> {
    inspect(api, from_rows(url, title, heading, layout, rows)?)
}

fn from_rows(url: &str, title: &str, heading: &str, layout: &str, rows: &str) -> Result<Request> {
    let layout = checked_layout(url, title, heading, layout)?;
    if title.contains("{{") || title.contains("}}") {
        return Err("飞书页面标题含有未解析的变量".into());
    }
    let rows = layout.parse_rows(rows)?;
    Ok(Request {
        url: url.into(),
        title: title.into(),
        heading: heading.into(),
        layout,
        rows,
    })
}

fn fingerprint(mut value: serde_json::Value) -> String {
    value.sort_all_objects();
    URL_SAFE_NO_PAD.encode(Sha256::digest(value.to_string().as_bytes()))
}

fn inspect(api: &impl Api, request: Request) -> Result<Plan> {
    let target = api::resolve(api, &request)?;
    let sheet = grid::read(api, &target, request.layout.headers.len())?;
    let (writes, lines) = sheet.plan(&request, &target)?;
    if api.account()? != target.account {
        return Err("飞书账号已变化，本次未写入".into());
    }
    let mut ranges = Vec::new();
    for write in &writes {
        write.append_ranges(&target.id, &mut ranges);
    }
    if ranges.len() > 100 {
        return Err("一次填写超出 100 个单元格区域，请分批核对".into());
    }
    let digest = fingerprint(json!([
        target,
        sheet,
        request.heading,
        request.layout,
        request.rows
    ]));
    let protected = sheet.protected(&writes);
    let detail = format!(
        "飞书入口域名 {} · 账号 {}\n{} → {} · {} · 工作表 {} ({})\n{} · 仅填空行，已有内容不覆盖\n{}\n核对标识 {digest}",
        target.tenant,
        target.account.label,
        request.url,
        target.title,
        request.location_label(),
        target.tab,
        target.id,
        request.layout.headers.join(" | "),
        lines.join("\n")
    );
    Ok(Plan {
        detail,
        request,
        target,
        writes,
        protected,
        ranges,
    })
}

pub(crate) fn apply(
    plan: Delivery,
    driver: Driver,
    grid_active: impl Fn() -> Result<()>,
) -> Result<String> {
    match plan {
        Delivery::SheetEdit(plan) => sheet_edit::apply(*plan),
        Delivery::BrowserEdit(plan) => chrome::apply_edit(*plan, driver),
        Delivery::Document(plan) => document::apply(*plan),
        Delivery::BrowserDocument(plan) => document_chrome::apply(*plan, driver),
        Delivery::Direct(plan) => commit(&Live, *plan),
        Delivery::Chrome(plan) => chrome::apply(*plan, driver, grid_active),
        Delivery::Canvas(plan) => plan.apply(grid_active),
    }
}

// The worker runs inspect again on approval, comparing the entire detail
// before the SQLite claim. Do not insert more CLI reads between that claim
// and dispatch. An intervening plugin revocation must cancel the claim.
fn commit(api: &impl Api, fresh: Plan) -> Result<String> {
    if fresh.writes.is_empty() {
        return Ok("飞书已存在全部相同记录，未重复写入".into());
    }
    let target = &fresh.target;
    let ranges = &fresh.ranges;
    // The values endpoint has no conditional write. Keep the pre-write check
    // adjacent to this single batch. An ambiguous acknowledgement is never retried.
    let receipt = api::send_ranges(api, target, ranges);
    let verified = verify(api, &fresh);
    if !receipt || verified.is_err() {
        return Err("飞书提交后的回执或回读不一致，请核对原表，勿重复写入".into());
    }
    Ok(format!(
        "飞书已回读核对 {} 行，保留已有 {} 行",
        fresh.writes.len(),
        fresh.request.rows.len() - fresh.writes.len()
    ))
}

fn verify(api: &impl Api, plan: &Plan) -> Result<()> {
    let target = api::resolve(api, &plan.request)?;
    if target != plan.target {
        return Err("飞书目标发生变化".into());
    }
    let sheet = grid::read(api, &target, plan.request.layout.headers.len())?;
    sheet.verify(&plan.writes)?;
    if sheet.protected(&plan.writes) != plan.protected {
        return Err("表格其他内容或下拉选项已变化".into());
    }
    Ok(())
}
