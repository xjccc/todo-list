//! Work through the visible defect page in Chrome. Never load API credentials,
//! forward browser login data, or retry a possibly dispatched edit.
use super::{BugReceipt, Item, parse_bug_url};
use crate::{
    browser::chrome::{Driver, Reply, checked_reply, invoke, send},
    storage::{Result, valid_date},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const REVISION: &str = "chrome:yunxiao:v1";
pub const START: &str = "处理中";
pub const DONE: &str = "已完成";
const PAGE: &str = include_str!("yunxiao_page.js");
const CHANGED: &str = "云效账号、缺陷或页面内容已变化，请重新核对";
const INVALID: &str = "无法核对云效页面返回的字段，请检查缺陷详情";
const LOADING: &str = "未找到完整的云效缺陷，请在 Chrome 登录并打开该缺陷详情后重试";
const BUSY: &str = "云效页面有弹窗或控件不可用，请检查页面";
const AMBIGUOUS: &str = "云效页面有多个匹配项，无法唯一确定目标";
const DUPLICATE_TAB: &str =
    "已读取所选标签。若要授权联动，请仅保留目标账号的同地址详情，再重新读取。";
const PARTIAL_SCAN: &str = "部分 Chrome 窗口无法核对，未授权联动。";

#[path = "yunxiao_windows.rs"]
pub mod windows;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    title: String,
    number: String,
    status: String,
    planned_start: Option<String>,
    planned_finish: Option<String>,
    account: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    account_unavailable: bool,
    effort_minutes: Option<u32>,
    stamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<String>,
}

fn valid_text(text: &str, limit: usize) -> bool {
    !text.is_empty()
        && text.trim() == text
        && text.chars().count() <= limit
        && !text.chars().any(char::is_control)
}

fn account_digest(name: &str) -> String {
    Sha256::digest(name.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Snapshot {
    fn parse(value: Value) -> Result<Self> {
        // Missing and explicitly unset dates must never be interchangeable.
        if ["plannedStart", "plannedFinish", "effortMinutes"]
            .iter()
            .any(|key| value.get(key).is_none())
        {
            return Err(INVALID.into());
        }
        let s: Self = serde_json::from_value(value).map_err(|_| INVALID)?;
        if !valid_text(&s.title, 2000)
            || !valid_text(&s.status, 128)
            || (!s.number.is_empty() && !valid_text(&s.number, 128))
            || (!s.account.is_empty() && !valid_text(&s.account, 128))
            || (s.account_unavailable && !s.account.is_empty())
            || !valid_text(&s.stamp, 32)
            || !s
                .stamp
                .parse::<f64>()
                .is_ok_and(|n| n.is_finite() && n > 0.0)
            || s.planned_start
                .iter()
                .chain(&s.planned_finish)
                .any(|date| !valid_date(date))
        {
            return Err(INVALID.into());
        }
        Ok(s)
    }

    fn blocker(&self, dates_only: bool) -> Option<&'static str> {
        match self.blocked.as_deref() {
            Some("ACCOUNT") => Some("无法核对当前账号，请在 Chrome 中确认登录并显示账号名称"),
            Some("DATES") => Some("无法识别两个计划日期，请展开基础字段后重新读取"),
            Some("READ_ONLY") => Some("状态或计划日期为只读，请核对项目权限"),
            Some(_) => Some(BUSY),
            None if self.account.is_empty() && !(dates_only && self.account_unavailable) => {
                Some("未识别到当前登录账号，不能授权工时联动")
            }
            None if self.status == DONE => Some("该缺陷已完成，无法开始联动"),
            None => None,
        }
    }
}

// Only the account comparison digest is persisted. No raw display name,
// script, page text outside these fields or API connection is stored here.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Approval {
    pub item: Item,
    project_id: String,
    pub date: String,
    pub planned_start: Option<String>,
    pub planned_finish: Option<String>,
    pub effort_minutes: Option<u32>,
    account_hash: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub account_unavailable: bool,
    stamp: String,
    tab: String,
    // Existing, explicitly approved jobs keep their original worklog scope.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    dates_only: bool,
}

impl Approval {
    pub fn validate(&self, url: &str) -> Result<()> {
        let (project, id) = parse_bug_url(url)?;
        if self.project_id != project
            || self.item.id != id
            || !valid_date(&self.date)
            || !valid_text(&self.item.title, 2000)
            || !valid_text(&self.item.status, 128)
            || self.item.status == DONE
            || self.account_hash.len() != 64
            || !self.account_hash.bytes().all(|b| b.is_ascii_hexdigit())
            || self.account_unavailable != (self.account_hash == account_digest(""))
            || (self.account_unavailable
                && (!self.dates_only || !valid_text(&self.item.number, 128)))
            || self
                .planned_start
                .iter()
                .chain(&self.planned_finish)
                .any(|s| !valid_date(s))
        {
            return Err(CHANGED.into());
        }
        if self.dates_only {
            // A custom workflow may name terminal states arbitrarily. Never
            // reopen a defect based on an unfamiliar status label.
            if !matches!(
                self.item.status.as_str(),
                "待处理" | START | "新建" | "打开" | "已打开" | "再次打开" | "重新打开" | "待修复"
            ) {
                return Err("无法确认缺陷处于可开始状态，未自动联动".into());
            }
            if let Some(end) = &self.planned_finish
                && (end < &self.date
                    || self.planned_start.as_ref().is_some_and(|start| start > end))
            {
                return Err("计划开始日期晚于计划完成日期，未自动联动".into());
            }
        }
        Ok(())
    }

    fn matches(&self, s: &Snapshot, finishing: bool) -> bool {
        s.blocker(self.dates_only).is_none()
            && self.account_unavailable == s.account_unavailable
            // Without a name, even completion must stay on the original document.
            && (!self.account_unavailable || s.stamp == self.stamp)
            && self.item.title == s.title
            && self.item.number == s.number
            && self.account_hash == account_digest(&s.account)
            && self.planned_finish == s.planned_finish
            && if finishing {
                s.status == START && s.planned_start.as_ref() == Some(&self.date)
            } else {
                s.stamp == self.stamp
                    && self.item.status == s.status
                    && self.planned_start == s.planned_start
                    && self.effort_minutes == s.effort_minutes
            }
    }
}

pub struct Preview {
    pub plan: Approval,
    pub account: String,
    pub blocked: Option<&'static str>,
}

fn pause() {
    #[cfg(not(test))]
    std::thread::sleep(std::time::Duration::from_millis(300));
}

// The page is untrusted. Only translate known read targets, never echo page text.
fn ambiguous_read(response: &Value) -> &'static str {
    match response["field"].as_str() {
        Some("DETAIL") => "云效页面匹配到多个缺陷详情，无法确定目标",
        Some("TYPE") => "云效详情中有多个工作项类型字段",
        Some("STATUS") => "云效详情中有多个状态字段",
        Some("STATUS_CONTROL") => "云效详情的状态字段中有多个选择框",
        Some("TITLE") => "云效详情中有多个缺陷标题",
        Some("TITLE_INPUT") => "云效详情中有多个标题输入框",
        Some("NUMBER") => "云效详情中有多个缺陷编号",
        Some("START") => "云效详情中有多个计划开始日期字段",
        Some("FINISH") => "云效详情中有多个计划完成日期字段",
        Some("EFFORT") => "云效详情中有多个实际工时字段",
        _ => AMBIGUOUS,
    }
}

struct Page<'a> {
    driver: Driver<'a>,
    url: &'a str,
    tab: String,
}

impl<'a> Page<'a> {
    fn reopen(driver: Driver<'a>, url: &'a str, previous_tab: &str) -> Result<Self> {
        parse_bug_url(url)?;
        let args = json!({"site":"yunxiao","op":"open","url":url,"allowOpen":true,"previousTab":previous_tab});
        let reply = send(driver, args)?;
        Ok(Self::from_reply(driver, url, reply))
    }

    fn from_reply(driver: Driver<'a>, url: &'a str, reply: Reply) -> Self {
        if reply.opened {
            pause();
        }
        Self {
            driver,
            url,
            tab: reply.tab,
        }
    }

    fn call(&self, mut args: Value) -> Result<Value> {
        args["url"] = json!(self.url);
        let op = if args["op"] == "read" {
            "read"
        } else {
            "write"
        };
        let reply = send(
            self.driver,
            json!({
                "site":"yunxiao","op":op,"tab":self.tab,"url":self.url,
                "code":format!("({PAGE}\n)({args})"),
            }),
        )?;
        let data = reply.result.filter(|v| v.len() <= 32_768).ok_or(INVALID)?;
        let response: Value = serde_json::from_str(&data).map_err(|_| INVALID)?;
        if let Some(code) = response.get("error") {
            let reason = match code.as_str() {
                Some("LOGIN_REQUIRED") => "请先在 Chrome 登录云效并打开缺陷详情",
                Some("NOT_FOUND") if op == "read" => return Ok(json!({"wait":true})),
                Some("AMBIGUOUS") if op == "read" => ambiguous_read(&response),
                Some("AMBIGUOUS") => AMBIGUOUS,
                Some("CHANGED") => CHANGED,
                Some("BLOCKED") => BUSY,
                Some("STATUS_UNSUPPORTED") => "未找到可用的目标状态，请核对工作流",
                Some("DATE_UNSUPPORTED") => "无法选择准确的计划日期",
                Some("EFFORT_UNSUPPORTED") => "无法核实工时、登记日期或单位",
                _ => INVALID,
            };
            return Err(reason.into());
        }
        Ok(response)
    }

    fn read(&self, loading: bool) -> Result<Snapshot> {
        for attempt in 0..12 {
            let response = self.call(json!({"op":"read"}))?;
            if response != json!({"wait":true}) {
                let snapshot = Snapshot::parse(response)?;
                // Profile and date widgets often mount after the heading.
                let pending = match snapshot.blocked.as_deref() {
                    Some("ACCOUNT" | "DATES") => true,
                    None => snapshot.account_unavailable,
                    Some(_) => false,
                };
                if !loading || attempt >= 5 || !pending {
                    return Ok(snapshot);
                }
            }
            pause();
        }
        Err(LOADING.into())
    }

    // Recheck the job and the bound DOM at each phase. The adapter only
    // returns wait *before* interacting with a pending popup.
    fn edit(
        &self,
        mut args: Value,
        before: &Snapshot,
        guard: &impl Fn() -> Result<()>,
    ) -> Result<()> {
        args["expected"] = json!(before);
        let phases: &[&str] = match args["op"].as_str() {
            Some("date") => &["dateOption"],
            Some("status") => &["statusOption"],
            Some("effort") => &["effortForm", "effortSubmit"],
            _ => return Err(INVALID.into()),
        };
        let mut stage = 0;
        for _ in 0..12 {
            guard()?;
            let response = self.call(args.clone())?;
            if response == json!({"sent":true}) {
                if args["op"] == "effort" && stage != phases.len() {
                    return Err(INVALID.into());
                }
                return Ok(());
            }
            if let Some(next) = phases
                .get(stage)
                .filter(|next| response == json!({"next":next}))
            {
                args["phase"] = json!(next);
                stage += 1;
            } else if stage == 0 || response != json!({"wait":true}) {
                return Err(INVALID.into());
            }
            pause();
        }
        Err(BUSY.into())
    }

    fn verify(&self, before: &Snapshot, expected: &Snapshot) -> Result<()> {
        let mut matched = false;
        for _ in 0..10 {
            pause();
            let read = self.read(false)?;
            if &read == expected {
                if matched {
                    return Ok(());
                }
                matched = true;
            } else if matched || &read != before {
                return Err(CHANGED.into());
            }
        }
        Err("云效页面未能回读预期值".into())
    }
}

pub enum PreviewResult {
    Ready { preview: Box<Preview>, opened: bool },
    Choose(windows::Candidates),
}

pub fn preview(
    url: &str,
    day: &str,
    anchor: Option<&windows::Anchor>,
    paste: bool,
) -> Result<PreviewResult> {
    preview_with(
        &crate::browser::chrome::preview_driver(),
        url,
        day,
        anchor,
        paste,
    )
}

fn preview_with(
    driver: Driver,
    url: &str,
    day: &str,
    anchor: Option<&windows::Anchor>,
    paste: bool,
) -> Result<PreviewResult> {
    let (project_id, id) = parse_bug_url(url)?;
    let mut args = json!({"site":"yunxiao","op":"open","url":url,"allowOpen":true});
    let selected_tab = match anchor {
        Some(windows::Anchor::Tab(id) | windows::Anchor::PartialTab(id)) => {
            args["tabAnchor"] = json!(id);
            Some(id.as_str())
        }
        Some(windows::Anchor::Window(id)) => {
            args["windowAnchor"] = json!(id);
            None
        }
        None => None,
    };
    let reply = driver(args)?;
    if let Some(text) = &reply.result {
        if anchor.is_some() || reply.opened || !reply.tab.is_empty() || reply.error.is_some() {
            return Err(INVALID.into());
        }
        return windows::Candidates::parse(text).map(PreviewResult::Choose);
    }
    let reply = checked_reply(reply, selected_tab, selected_tab.is_some())?;
    if let Some(windows::Anchor::Window(id)) = anchor
        && id.rsplit_once('/').map(|v| v.0) != reply.tab.rsplit_once('/').map(|v| v.0)
    {
        return Err(CHANGED.into());
    }
    let opened = reply.opened;
    let page = Page::from_reply(driver, url, reply);
    let s = page.read(true).map_err(|reason| {
        let origin = if opened {
            "本次新开标签"
        } else {
            "已复用原标签"
        };
        format!("{origin}。{reason}")
    })?;
    let blocked = s.blocker(paste);
    let plan = Approval {
        item: Item {
            id,
            number: s.number,
            title: s.title,
            status: s.status,
        },
        project_id,
        date: day.into(),
        planned_start: s.planned_start,
        planned_finish: s.planned_finish,
        effort_minutes: s.effort_minutes,
        account_hash: account_digest(&s.account),
        account_unavailable: s.account_unavailable,
        stamp: s.stamp,
        tab: page.tab,
        dates_only: paste,
    };
    // A selected tab is read-only when uniqueness could not be established.
    let blocked = blocked.or(match anchor {
        Some(windows::Anchor::PartialTab(_)) => Some(PARTIAL_SCAN),
        Some(windows::Anchor::Tab(_)) => Some(DUPLICATE_TAB),
        Some(windows::Anchor::Window(_)) | None => None,
    });
    if blocked.is_none() {
        plan.validate(url)?;
    }
    Ok(PreviewResult::Ready {
        preview: Box::new(Preview {
            plan,
            account: s.account,
            blocked,
        }),
        opened,
    })
}

pub fn apply(
    url: &str,
    plan: &Approval,
    finish: Option<(&str, u32)>,
    guard: impl Fn() -> Result<()>,
) -> Result<BugReceipt> {
    apply_with(&invoke, url, plan, finish, guard)
}

fn apply_with(
    driver: Driver,
    url: &str,
    plan: &Approval,
    finish: Option<(&str, u32)>,
    guard: impl Fn() -> Result<()>,
) -> Result<BugReceipt> {
    plan.validate(url)?;
    guard()?;
    let (day, target, field) = if let Some((date, minutes)) = finish {
        if !valid_date(date) || date < plan.date.as_str() || (!plan.dates_only && minutes == 0) {
            return Err(CHANGED.into());
        }
        (date, DONE, "plannedFinish")
    } else {
        (plan.date.as_str(), START, "plannedStart")
    };
    // A paste authorizes only the originally verified tab at both stages.
    // Only a manual completion may reopen a page and register work.
    let worklog = finish.filter(|_| !plan.dates_only);
    let page = if worklog.is_some() {
        Page::reopen(driver, url, &plan.tab)?
    } else {
        Page {
            driver,
            url,
            tab: plan.tab.clone(),
        }
    };
    let mut current = page.read(finish.is_some())?;
    if !plan.matches(&current, finish.is_some()) {
        return Err(CHANGED.into());
    }
    // A partial finish is allowed only when the preview warned about a
    // missing total. Do not silently downgrade an approved full workflow.
    if let Some((_, minutes)) = worklog {
        match current.effort_minutes {
            None if plan.effort_minutes.is_some() => {
                return Err("实际工时合计已不可见，未更新完成日期或状态".into());
            }
            Some(total) if total.checked_add(minutes).is_none() => {
                return Err("工时超出可登记范围".into());
            }
            _ => {}
        }
    }
    // From the first possible interaction onward, an inconclusive outcome
    // is terminal. No second channel, duplicate form submit or implicit retry.
    let mut next = current.clone();
    let mut change = |args: Value, after: Snapshot| -> Result<()> {
        if current != after {
            page.edit(args, &current, &guard)?;
            page.verify(&current, &after)?;
            current = after;
        }
        Ok(())
    };
    let outcome = (|| -> Result<String> {
        if finish.is_some() {
            next.planned_finish = Some(day.into());
        } else {
            next.planned_start = Some(day.into());
        }
        let mut date = json!({"op":"date","field":field,"date":day});
        if plan.dates_only && next.status != target {
            date["requiredStatus"] = json!(target);
        }
        change(date, next.clone())?;
        next.status = target.into();
        change(json!({"op":"status","status":target}), next.clone())?;
        if let Some((_, minutes)) = worklog {
            let total = next
                .effort_minutes
                .and_then(|v| v.checked_add(minutes))
                .ok_or("无法核实实际工时合计，未提交工时")?;
            next.effort_minutes = Some(total);
            change(json!({"op":"effort","minutes":minutes,"date":day}), next)?;
            Ok(format!(
                "Chrome 页面已核对完成日期、已完成状态及工时增加 {minutes} 分钟"
            ))
        } else if finish.is_some() {
            Ok("Chrome 页面已核对计划完成日期和已完成状态，未登记工时".into())
        } else {
            Ok("Chrome 页面已核对计划开始日期和处理中状态".into())
        }
    })();
    let updated = outcome.is_ok();
    let mut message = outcome.unwrap_or_else(|e| {
        if plan.dates_only {
            format!("{e}。请核对云效状态和日期，勿重复操作。")
        } else {
            format!("{e}。请核对云效状态、日期和工时，勿重复操作。")
        }
    });
    if plan.account_unavailable {
        message.push_str("（Chrome 未显示账号名）");
    }
    Ok(BugReceipt {
        updated,
        effort_id: None,
        message,
    })
}

#[cfg(test)]
#[path = "yunxiao_chrome_tests.rs"]
mod tests;
