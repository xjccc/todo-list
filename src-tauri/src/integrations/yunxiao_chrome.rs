//! Work through the visible work item page in the selected browser. Never load API credentials,
//! forward browser login data, or retry a possibly dispatched edit.
use super::{BugReceipt, Item, parse_bug_url};
use crate::{
    browser::chrome::{BrowserTarget, Driver, Reply, checked_reply, invoke, send},
    storage::{Result, valid_date},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const REVISION: &str = "chrome:yunxiao:v1";
pub const START: &str = "处理中";
pub const DONE: &str = "已完成";
const PAGE: &str = include_str!("yunxiao_page.js");
const CHANGED: &str = "云效工作项或页面内容已变化，请重新核对";
pub(crate) const LOGIN_REQUIRED: &str = "YUNXIAO_LOGIN_REQUIRED";
const INVALID: &str = "无法核对云效页面返回的字段，请检查工作项详情";
const LOADING: &str = "未找到匹配链接类型的完整云效工作项，请在 Chrome 登录并打开对应详情后重试";
const BUSY: &str = "云效页面有弹窗或控件不可用，无法操作";
const AMBIGUOUS: &str = "云效页面有多个匹配项，无法唯一确定目标";
const DUPLICATE_TAB: &str = "已读取所选标签。若要授权联动，请只保留一个该地址的标签后重新读取。";
const PARTIAL_SCAN: &str = "部分 Chrome 窗口无法核对，未授权联动。";

#[path = "yunxiao_fields.rs"]
pub(crate) mod fields;
#[path = "yunxiao_notes.rs"]
pub(crate) mod notes;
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
    effort_minutes: Option<u32>,
    stamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<String>,
    // Only present during the read-only workflow check, never in edit receipts.
    #[serde(skip_serializing_if = "Option::is_none")]
    task_start: Option<String>,
}

fn valid_text(text: &str, limit: usize) -> bool {
    !text.is_empty()
        && text.trim() == text
        && text.chars().count() <= limit
        && !text.chars().any(char::is_control)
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

    fn blocker(&self) -> Option<&'static str> {
        match self.blocked.as_deref() {
            Some("DATES") => Some("无法识别两个计划日期，请展开基础字段后重新读取"),
            Some("READ_ONLY") => Some("状态或计划日期为只读，无法操作"),
            Some("TASK_CANCELLED") => Some("该任务已取消，无法开始联动"),
            Some("TASK_STATUS") => Some("无法唯一确认可用的任务状态选项，请在云效核对工作流"),
            Some(_) => Some(BUSY),
            None if self.status == DONE => Some("该工作项已完成，无法开始联动"),
            None => None,
        }
    }
}

// Legacy jobs overwrote the planned start with the creation date. Keep their
// original completion check separate from the one for newly approved jobs.
#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Workflow {
    #[default]
    LegacyBug,
    Bug,
    Task,
    TaskProcessing,
    #[serde(skip)]
    UnconfirmedTask,
}

impl Workflow {
    fn is_task(self) -> bool {
        matches!(
            self,
            Self::Task | Self::TaskProcessing | Self::UnconfirmedTask
        )
    }
}

// Call only after parse_bug_url has validated the exact path and both IDs.
fn is_task_url(url: &str) -> bool {
    url.rsplit('/').nth(1) == Some("task")
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Approval {
    #[serde(default)]
    workflow: Workflow,
    pub item: Item,
    project_id: String,
    pub date: String,
    pub planned_start: Option<String>,
    pub planned_finish: Option<String>,
    pub effort_minutes: Option<u32>,
    // Recognize older grants that required an account check we no longer perform.
    #[serde(rename = "accountHash", skip_serializing)]
    legacy_hash: Option<String>,
    stamp: String,
    tab: String,
    #[serde(default, skip_serializing_if = "BrowserTarget::is_chrome")]
    pub(crate) browser: BrowserTarget,
    // datesOnly identifies a paste even when it also authorizes a worklog.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    dates_only: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    paste_worklog: bool,
}

impl Approval {
    fn validate_paste_worklog(&self) -> Result<()> {
        if !self.dates_only
            || self.legacy_hash.is_some()
            || !matches!(
                self.workflow,
                Workflow::Bug | Workflow::Task | Workflow::TaskProcessing
            )
        {
            return Err(CHANGED.into());
        }
        if self.effort_minutes.is_none() {
            return Err("无法核实实际工时合计，无法授权粘贴登记工时".into());
        }
        Ok(())
    }

    pub(crate) fn enable_paste_worklog(&mut self) -> Result<()> {
        self.validate_paste_worklog()?;
        self.paste_worklog = true;
        Ok(())
    }

    pub(crate) fn paste_worklog(&self) -> bool {
        self.paste_worklog
    }

    pub fn start_status(&self) -> &'static str {
        match self.workflow {
            Workflow::Task => "进行中",
            Workflow::UnconfirmedTask => "未确认",
            Workflow::TaskProcessing | Workflow::Bug | Workflow::LegacyBug => START,
        }
    }

    fn effective_start(&self) -> &str {
        if self.workflow == Workflow::LegacyBug {
            return &self.date;
        }
        self.planned_start.as_deref().unwrap_or(&self.date)
    }

    pub fn validate(&self, url: &str) -> Result<()> {
        let (project, id) = parse_bug_url(url)?;
        if self.legacy_hash.is_some() {
            return Err("旧版联动绑定了账号，已停止自动同步，请在云效中核对并手动处理".into());
        }
        if self.project_id != project
            || self.item.id != id
            || self.workflow == Workflow::UnconfirmedTask
            || self.workflow.is_task() != is_task_url(url)
            || (self.workflow.is_task()
                && matches!(self.item.status.as_str(), "进行中" | START)
                && self.item.status != self.start_status())
            || !valid_date(&self.date)
            || !valid_text(&self.item.title, 2000)
            || !valid_text(&self.item.status, 128)
            || self.item.status == DONE
            || self
                .planned_start
                .iter()
                .chain(&self.planned_finish)
                .any(|s| !valid_date(s))
        {
            return Err(CHANGED.into());
        }
        if self.paste_worklog {
            self.validate_paste_worklog()?;
        }
        if self.dates_only {
            // A custom workflow may name terminal states arbitrarily. Never
            // reopen a work item based on an unfamiliar status label.
            let open = match self.item.status.as_str() {
                "待处理" | START | "新建" | "打开" | "已打开" | "再次打开" | "重新打开" => {
                    true
                }
                "待修复" => !self.workflow.is_task(),
                "待办" | "未开始" | "待开始" | "进行中" => self.workflow.is_task(),
                _ => false,
            };
            if !open {
                return Err("无法确认工作项处于可开始状态，未自动联动".into());
            }
        }
        // Already-started manual v1 jobs can have a finish before the creation
        // day. Their first completion can still replace it with a valid date.
        if let Some(end) = self.planned_finish.as_deref() {
            let reversed = match self.workflow {
                Workflow::LegacyBug => {
                    self.dates_only
                        && (end < self.date.as_str()
                            || self
                                .planned_start
                                .as_deref()
                                .is_some_and(|start| start > end))
                }
                _ => end < self.effective_start(),
            };
            if reversed {
                return Err("计划开始日期晚于计划完成日期，未联动".into());
            }
        }
        Ok(())
    }

    fn matches(&self, s: &Snapshot, finishing: bool) -> bool {
        self.item.title == s.title
            && self.item.number == s.number
            && self.planned_finish == s.planned_finish
            && if finishing {
                s.status == self.start_status()
                    && s.planned_start.as_deref() == Some(self.effective_start())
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
    pub blocked: Option<String>,
}

fn pause() {
    #[cfg(not(test))]
    std::thread::sleep(std::time::Duration::from_millis(300));
}

// The page is untrusted. Only translate known read targets, never echo page text.
fn ambiguous_read(response: &Value) -> &'static str {
    match response["field"].as_str() {
        Some("DETAIL") => "云效页面匹配到多个工作项详情，无法确定目标",
        Some("TYPE") => "云效详情中有多个工作项类型字段",
        Some("STATUS") => "云效详情中有多个状态字段",
        Some("STATUS_CONTROL") => "云效详情的状态字段中有多个选择框",
        Some("TITLE") => "云效详情中有多个工作项标题",
        Some("TITLE_INPUT") => "云效详情中有多个标题输入框",
        Some("NUMBER") => "云效详情中有多个工作项编号",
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
                Some("LOGIN_REQUIRED")
                    if args["manualEdit"] == true
                        || (args["singleField"] == true
                            && matches!(args["op"].as_str(), Some("status" | "date"))) =>
                {
                    LOGIN_REQUIRED
                }
                Some("LOGIN_REQUIRED") => "请先在 Chrome 登录云效并打开工作项详情",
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

    fn read_before_edit(&self, loading: bool) -> Result<Snapshot> {
        self.read_with(loading, json!({"op":"read","manualEdit":true}))
    }

    fn read(&self, loading: bool) -> Result<Snapshot> {
        self.read_with(loading, json!({"op":"read"}))
    }

    fn read_with(&self, loading: bool, request: Value) -> Result<Snapshot> {
        for attempt in 0..12 {
            let response = self.call(request.clone())?;
            if response != json!({"wait":true}) {
                let snapshot = Snapshot::parse(response)?;
                // Date widgets may mount after the heading.
                if !loading || attempt >= 5 || snapshot.blocked.as_deref() != Some("DATES") {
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
        let mut phases: &[&str] = match args["op"].as_str() {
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
                if (args["op"] == "effort" && stage != phases.len())
                    || args["phase"] == "checkStatus"
                {
                    return Err(INVALID.into());
                }
                return Ok(());
            }
            // A custom task menu must attest to the requested transition
            // before the date picker can open. Native selects need no probe.
            if stage == 0
                && args["op"] == "date"
                && args["requiredStatus"].is_string()
                && is_task_url(self.url)
                && response == json!({"next":"checkStatus"})
            {
                phases = &["checkStatus", "dateReady", "dateOption"];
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
        Err("无法确认云效是否已保存更改".into())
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
    browser: BrowserTarget,
) -> Result<PreviewResult> {
    preview_with(
        &crate::browser::chrome::preview_driver(),
        url,
        day,
        anchor,
        paste,
        browser,
    )
}

fn preview_with(
    driver: Driver,
    url: &str,
    day: &str,
    anchor: Option<&windows::Anchor>,
    paste: bool,
    browser: BrowserTarget,
) -> Result<PreviewResult> {
    let driver = &|input| driver(browser.request(input)?);
    preview_bound(driver, url, day, anchor, paste, browser).map_err(|error| browser.message(&error))
}

fn preview_bound(
    driver: Driver,
    url: &str,
    day: &str,
    anchor: Option<&windows::Anchor>,
    paste: bool,
    browser: BrowserTarget,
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
    // A new tab's visible URL may commit before the extension renderer leaves.
    // Only this preview can wait for the transition, never a later edit.
    let read_preview = |mut input: Value| {
        if opened && input["op"] == "read" {
            input["newTabPreview"] = json!(true);
        }
        driver(input)
    };
    let page = Page::from_reply(&read_preview, url, reply);
    let s = page
        .read_with(true, json!({"op":"read","preview":true}))
        .map_err(|reason| {
            let origin = if opened {
                "本次新开标签"
            } else {
                "已复用原标签"
            };
            format!("{origin}。{reason}")
        })?;
    let blocked = s.blocker();
    let workflow = match (is_task_url(url), s.task_start.as_deref()) {
        (false, None) => Workflow::Bug,
        (true, Some("进行中")) => Workflow::Task,
        (true, Some(START)) => Workflow::TaskProcessing,
        (true, None) if blocked.is_some() => Workflow::UnconfirmedTask,
        _ => return Err(INVALID.into()),
    };
    let plan = Approval {
        workflow,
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
        legacy_hash: None,
        stamp: s.stamp,
        tab: page.tab,
        browser,
        dates_only: paste,
        paste_worklog: false,
    };
    // A selected tab is read-only when uniqueness could not be established.
    let blocked = blocked.or(match anchor {
        Some(windows::Anchor::PartialTab(_)) => Some(PARTIAL_SCAN),
        Some(windows::Anchor::Tab(_)) => Some(DUPLICATE_TAB),
        Some(windows::Anchor::Window(_)) | None => None,
    });
    let blocked = blocked.map(|reason| browser.message(reason));
    if blocked.is_none() {
        plan.validate(url)?;
    }
    Ok(PreviewResult::Ready {
        preview: Box::new(Preview { plan, blocked }),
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
    let driver = &|input| driver(plan.browser.request(input)?);
    apply_bound(driver, url, plan, finish, guard).map_err(|error| plan.browser.message(&error))
}

fn apply_bound(
    driver: Driver,
    url: &str,
    plan: &Approval,
    finish: Option<(&str, u32)>,
    guard: impl Fn() -> Result<()>,
) -> Result<BugReceipt> {
    plan.validate(url)?;
    guard()?;
    let logs_work = !plan.dates_only || plan.paste_worklog();
    let (day, target, field) = if let Some((date, minutes)) = finish {
        if !valid_date(date)
            || date < plan.date.as_str()
            || date < plan.effective_start()
            || (logs_work && minutes == 0)
        {
            return Err(CHANGED.into());
        }
        (date, DONE, "plannedFinish")
    } else {
        // A v1 approval cannot record a different completion baseline. Stop
        // before editing if its original start differs from the creation day.
        if plan.workflow == Workflow::LegacyBug
            && plan
                .planned_start
                .as_ref()
                .is_some_and(|start| start != &plan.date)
        {
            return Err("旧版联动已有计划开始日期，请重新核对后联动".into());
        }
        (plan.effective_start(), plan.start_status(), "plannedStart")
    };
    let worklog = finish.filter(|_| logs_work);
    // Worklog permission never extends a paste beyond its original tab.
    let page = if finish.is_some() && !plan.dates_only {
        Page::reopen(driver, url, &plan.tab)?
    } else {
        Page {
            driver,
            url,
            tab: plan.tab.clone(),
        }
    };
    let mut current = if plan.workflow.is_task() {
        page.read_with(finish.is_some(), json!({"op":"read","preview":true}))?
    } else {
        page.read(finish.is_some())?
    };
    if let Some(reason) = current.blocker() {
        return Err(reason.into());
    }
    if plan.workflow.is_task() && current.task_start.take().as_deref() != Some(plan.start_status())
    {
        return Err(CHANGED.into());
    }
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
        if (plan.dates_only || plan.workflow.is_task()) && next.status != target {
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
            Ok(format!("Chrome 页面已核对计划开始日期和{target}状态"))
        }
    })();
    let updated = outcome.is_ok();
    let message = outcome.unwrap_or_else(|e| {
        if plan.dates_only && worklog.is_none() {
            format!("{e}。请核对云效状态和日期，勿重复操作。")
        } else {
            format!("{e}。请核对云效状态、日期和工时，勿重复操作。")
        }
    });
    Ok(BugReceipt {
        updated,
        effort_id: None,
        message: plan.browser.message(&message),
    })
}

#[cfg(test)]
#[path = "yunxiao_chrome_tests.rs"]
mod tests;
