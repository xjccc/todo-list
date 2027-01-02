//! One manually confirmed change, independent of the start/finish workflow.
use super::{CHANGED, Driver, INVALID, Page, Snapshot, invoke, send};
use crate::{automation_plan::Step, storage::Result};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(crate) struct Plan {
    pub(crate) detail: String,
    url: String,
    tab: String,
    before: Snapshot,
    after: Snapshot,
    request: Value,
    change: String,
}

impl Plan {
    pub(crate) fn page_binding(&self) -> (&str, &str) {
        (&self.tab, &self.before.stamp)
    }
}

pub(crate) fn preview(step: &Step, allow_open: bool) -> Result<Plan> {
    inspect(&invoke, step, allow_open)
}

fn inspect(driver: Driver, step: &Step, allow_open: bool) -> Result<Plan> {
    step.validate_yunxiao()?;
    if matches!(step.field.as_str(), "description" | "comment") {
        return Err("请使用云效描述或评论操作".into());
    }
    let reply = send(
        driver,
        json!({"site":"yunxiao","op":"open","url":step.url,"allowOpen":allow_open}),
    )?;
    if reply.result.is_some() {
        return Err(INVALID.into());
    }
    let page = Page::from_reply(driver, &step.url, reply);
    // Read the ordinary snapshot. A closed task menu cannot attest to a
    // lifecycle transition, but its exact label can be checked after approval.
    let before = page.read_before_edit(true)?;
    if before.blocked.is_some() || before.task_start.is_some() {
        return Err(before.blocker().unwrap_or(INVALID).into());
    }
    let mut after = before.clone();
    let text = step.text.as_str();
    let (mut request, change) = match step.field.as_str() {
        "status" => {
            after.status = text.into();
            (
                json!({"op":"status","status":text}),
                format!("状态「{}」→「{text}」", before.status),
            )
        }
        "plannedStart" | "plannedFinish" => {
            let (label, date) = if step.field == "plannedStart" {
                ("计划开始日期", &mut after.planned_start)
            } else {
                ("计划完成日期", &mut after.planned_finish)
            };
            let old = date.replace(text.into());
            if let (Some(start), Some(end)) = (&after.planned_start, &after.planned_finish)
                && start > end
            {
                return Err("计划开始日期不能晚于计划完成日期".into());
            }
            (
                json!({"op":"date","field":step.field,"date":text}),
                format!("{label} {} → {text}", old.as_deref().unwrap_or("未设置")),
            )
        }
        "effort" => {
            let minutes = text.parse::<u32>().map_err(|_| "工时必须为正整数分钟")?;
            let old = before
                .effort_minutes
                .ok_or("无法核实实际工时合计，未登记工时")?;
            let total = old.checked_add(minutes).ok_or("工时超出可登记范围")?;
            after.effort_minutes = Some(total);
            (
                json!({"op":"effort","date":step.target,"minutes":minutes}),
                format!(
                    "{} 为表单默认成员登记 {text} 分钟，合计 {old} → {total} 分钟",
                    step.target
                ),
            )
        }
        _ => return Err("云效字段值无效".into()),
    };
    request["singleField"] = json!(true);
    // The worker compares the entire detail on the second preview. Whether
    // this tab was newly opened on the first pass must not affect the binding.
    let binding = json!([step.url, page.tab, before, request, text]);
    let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(binding.to_string().as_bytes()));
    let detail = format!(
        "Chrome · 云效 {} {}\n{}\n{change}\n请核对当前登录身份 · 核对标识 {digest}",
        before.number, before.title, step.url
    );
    Ok(Plan {
        detail,
        url: step.url.clone(),
        tab: page.tab,
        before,
        after,
        request,
        change,
    })
}

pub(crate) fn apply(plan: Plan, guard: impl Fn() -> Result<()>) -> Result<String> {
    commit(&invoke, plan, guard)
}

fn commit(driver: Driver, plan: Plan, guard: impl Fn() -> Result<()>) -> Result<String> {
    guard()?;
    let page = Page {
        driver,
        url: &plan.url,
        tab: plan.tab,
    };
    if page.read_before_edit(false)? != plan.before {
        return Err(CHANGED.into());
    }
    if plan.before == plan.after {
        return Ok("云效当前值已与目标一致，未写入".into());
    }
    // Login detected by the page before the submit click can be resumed.
    // Once a write was sent, a missing verification is always uncertain.
    let uncertain = |reason: String| format!("{reason}。请核对云效页面，勿重复操作");
    page.edit(plan.request, &plan.before, &guard)
        .map_err(|reason| {
            if reason == super::LOGIN_REQUIRED {
                reason
            } else {
                uncertain(reason)
            }
        })?;
    page.verify(&plan.before, &plan.after).map_err(uncertain)?;
    Ok(format!("Chrome 页面已核对云效{}", plan.change))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::chrome::Reply;
    use std::cell::Cell;

    fn step() -> Step {
        serde_json::from_value(json!({
            "kind":"yunxiaoEdit", "confirm":true, "field":"effort", "text":"90",
            "target":"2026-12-29", "url":"https://devops.aliyun.com/projex/project/demo/task/item"
        }))
        .unwrap()
    }

    fn read(request: &Value, tab: &str, stamp: &str) -> Reply {
        let opening = request["op"] == "open";
        if !opening {
            assert_eq!(request["op"], "read");
            assert_eq!(request["tab"], tab);
        }
        Reply {
            tab: tab.into(),
            opened: opening && request["allowOpen"] == true,
            error: None,
            result: (!opening).then(|| {
                json!({
                    "number":"TEST-1", "title":"验收", "status":"待办", "stamp":stamp,
                    "plannedStart":null, "plannedFinish":null, "effortMinutes":30
                })
                .to_string()
            }),
        }
    }

    #[test]
    fn approval_binds_the_original_tab_snapshot_and_target() -> Result<()> {
        let mut step = step();
        let tab = Cell::new("1/2/3");
        let stamp = Cell::new("123");
        let driver = |r| Ok(read(&r, tab.get(), stamp.get()));
        let plan = inspect(&driver, &step, true)?;
        assert_eq!(plan.detail, inspect(&driver, &step, false)?.detail);
        assert_eq!(plan.after.effort_minutes, Some(120));
        assert_eq!(plan.after.status, "待办");
        assert!(plan.after.planned_finish.is_none());
        tab.set("1/2/4");
        assert_ne!(plan.detail, inspect(&driver, &step, false)?.detail);
        tab.set("1/2/3");
        step.target = "2026-12-30".into();
        assert_ne!(plan.detail, inspect(&driver, &step, false)?.detail);
        step.target = "2026-12-29".into();
        step.text = "91".into();
        assert_ne!(plan.detail, inspect(&driver, &step, false)?.detail);
        step.text = "90".into();
        stamp.set("124");
        assert_ne!(plan.detail, inspect(&driver, &step, false)?.detail);
        assert_eq!(commit(&driver, plan, || Ok(())).unwrap_err(), CHANGED);
        Ok(())
    }

    #[test]
    fn only_a_pre_write_login_failure_can_offer_recovery() -> Result<()> {
        let mut change = step();
        change.field = "status".into();
        change.text = "待开发".into();
        change.target.clear();
        change.url = change.url.replace("/task/", "/req/");
        for phase in ["initial", "menu", "verify"] {
            let attempted = Cell::new(false);
            let driver = |request: Value| {
                let expired = json!({"error":"LOGIN_REQUIRED"});
                let result = if request["op"] == "write" {
                    attempted.set(true);
                    if phase == "menu" {
                        expired
                    } else {
                        json!({"sent":true})
                    }
                } else if request["op"] == "read" && (phase == "initial" || attempted.get()) {
                    expired
                } else {
                    return Ok(read(&request, "1/2/3", "123"));
                };
                Ok(Reply {
                    tab: "1/2/3".into(),
                    opened: false,
                    error: None,
                    result: Some(result.to_string()),
                })
            };
            let error = inspect(&driver, &change, false)
                .and_then(|plan| commit(&driver, plan, || Ok(())))
                .unwrap_err();
            assert_eq!(error == super::super::LOGIN_REQUIRED, phase != "verify");
            assert_eq!(attempted.get(), phase != "initial");
        }
        Ok(())
    }

    #[test]
    fn rechecks_before_submit_and_never_repeats_a_lost_receipt() -> Result<()> {
        for cancel in [true, false] {
            let calls = Cell::new(0);
            let driver = |r: Value| {
                if r["op"] != "write" {
                    return Ok(read(&r, "1/2/3", "123"));
                }
                assert_eq!(r["tab"], "1/2/3");
                let code = r["code"].as_str().unwrap();
                let args: Value = serde_json::from_str(
                    code.strip_prefix(&format!("({}\n)(", super::super::PAGE))
                        .unwrap()
                        .strip_suffix(')')
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(args["singleField"], true);
                assert_eq!(args["op"], "effort");
                assert_eq!(args["date"], "2026-12-29");
                calls.set(calls.get() + 1);
                let next = match args["phase"].as_str() {
                    None => "effortForm",
                    Some("effortForm") => "effortSubmit",
                    Some("effortSubmit") => return Err("回执丢失".into()),
                    _ => panic!(),
                };
                Ok(Reply {
                    tab: "1/2/3".into(),
                    opened: false,
                    error: None,
                    result: Some(json!({"next":next}).to_string()),
                })
            };
            let plan = inspect(&driver, &step(), false)?;
            let error = commit(&driver, plan, || {
                if cancel && calls.get() == 2 {
                    Err("已取消".into())
                } else {
                    Ok(())
                }
            })
            .unwrap_err();
            assert!(error.contains(if cancel { "已取消" } else { "回执丢失" }));
            assert_eq!(calls.get(), if cancel { 2 } else { 3 });
        }
        Ok(())
    }
}
