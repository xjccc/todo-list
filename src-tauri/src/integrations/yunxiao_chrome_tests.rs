use super::*;
use std::cell::{Cell, RefCell};

fn chrome_preview(
    driver: Driver,
    url: &str,
    day: &str,
    anchor: Option<&windows::Anchor>,
    paste: bool,
) -> Result<PreviewResult> {
    super::preview_with(driver, url, day, anchor, paste, BrowserTarget::Chrome)
}

const URL: &str = "https://devops.aliyun.com/projex/project/project/bug/defect";
const TASK: &str = "https://devops.aliyun.com/projex/project/project/task/defect";
const DAY: &str = "2026-12-29";

struct Browser {
    url: &'static str,
    task_start: Option<&'static str>,
    custom_menu: bool,
    state: RefCell<Value>,
    phases: RefCell<Vec<String>>,
    required_statuses: RefCell<Vec<Value>>,
    lose_submit_receipt: Cell<bool>,
    date_ignored: Cell<bool>,
}

impl Browser {
    fn new() -> Self {
        Self {
            url: URL,
            task_start: None,
            custom_menu: false,
            state: RefCell::new(json!({
                "title":"示例缺陷","number":"BUG-1","status":"再次打开",
                "plannedStart":null,"plannedFinish":null,"effortMinutes":60,"stamp":"1798390623.5"
            })),
            phases: RefCell::default(),
            required_statuses: RefCell::default(),
            lose_submit_receipt: Cell::new(false),
            date_ignored: Cell::new(false),
        }
    }

    fn send(&self, request: Value) -> Result<Reply> {
        assert_eq!(request["url"], self.url);
        assert_eq!(request["site"], "yunxiao");
        let mut reply = Reply {
            tab: "1/2/3".into(),
            opened: false,
            result: None,
            error: None,
        };
        if request["op"] == "open" {
            return Ok(reply);
        }
        assert_eq!(request["tab"], reply.tab);
        let code = request["code"].as_str().unwrap();
        let args: Value = serde_json::from_str(
            code.strip_prefix(&format!("({PAGE}\n)("))
                .unwrap()
                .strip_suffix(')')
                .unwrap(),
        )
        .unwrap();
        assert_eq!(args["url"], self.url);
        let mut state = self.state.borrow_mut();
        if request["op"] == "read" {
            assert_eq!(args["op"], "read");
            let mut snapshot = state.clone();
            if args["preview"] == true
                && let Some(start) = self.task_start
            {
                snapshot["taskStart"] = json!(start);
            }
            reply.result = Some(snapshot.to_string());
            return Ok(reply);
        }
        assert_eq!(request["op"], "write");
        assert_eq!(args["expected"], *state);
        let phase = args["phase"]
            .as_str()
            .unwrap_or_else(|| args["op"].as_str().unwrap());
        self.phases.borrow_mut().push(phase.to_owned());
        let response = match phase {
            "date" => {
                if let Some(status) = args.get("requiredStatus") {
                    self.required_statuses.borrow_mut().push(status.clone());
                    if self.custom_menu {
                        reply.result = Some(json!({"next":"checkStatus"}).to_string());
                        return Ok(reply);
                    }
                }
                json!({"next":"dateOption"})
            }
            "checkStatus" => json!({"next":"dateReady"}),
            "dateReady" => json!({"next":"dateOption"}),
            "dateOption" => {
                if !self.date_ignored.get() {
                    state[args["field"].as_str().unwrap()] = args["date"].clone();
                }
                json!({"sent":true})
            }
            "status" if self.custom_menu => json!({"next":"statusOption"}),
            "status" | "statusOption" => {
                state["status"] = args["status"].clone();
                json!({"sent":true})
            }
            "effort" => json!({"next":"effortForm"}),
            "effortForm" => json!({"next":"effortSubmit"}),
            "effortSubmit" => {
                assert_eq!(args["date"], state["plannedFinish"]);
                state["effortMinutes"] = json!(
                    state["effortMinutes"].as_u64().unwrap() + args["minutes"].as_u64().unwrap()
                );
                if self.lose_submit_receipt.get() {
                    return Err("回执丢失".into());
                }
                json!({"sent":true})
            }
            _ => panic!("unexpected phase"),
        };
        reply.result = Some(response.to_string());
        Ok(reply)
    }

    fn preview(&self) -> Result<Preview> {
        ready(&|r| self.send(r))
    }

    fn paste_plan(&self) -> Result<Approval> {
        let PreviewResult::Ready { preview, .. } =
            chrome_preview(&|r| self.send(r), self.url, DAY, None, true)?
        else {
            panic!("expected paste preview")
        };
        assert!(preview.blocked.is_none());
        Ok(preview.plan)
    }

    fn run(&self, plan: &Approval, finish: Option<(&str, u32)>) -> Result<BugReceipt> {
        apply_with(
            &|r| {
                assert_eq!(r["backgroundOnly"], true);
                assert_ne!(r["op"], "open", "synchronization may never reopen a tab");
                assert_eq!(r["tab"], plan.tab);
                self.send(r)
            },
            self.url,
            plan,
            finish,
            || Ok(()),
        )
    }
}

#[test]
fn previews_and_edits_require_the_original_background_tab_in_the_stored_browser() -> Result<()> {
    for browser in [
        BrowserTarget::Chrome,
        BrowserTarget::Edge,
        BrowserTarget::EdgeDev,
        BrowserTarget::Brave,
        BrowserTarget::Chromium,
    ] {
        for paste in [true, false] {
            let b = Browser::new();
            let opens = Cell::new(0);
            let expected = (!browser.is_chrome()).then(|| json!(browser));
            let driver = |request: Value| {
                assert_eq!(request.get("browser"), expected.as_ref());
                assert_eq!(request["backgroundOnly"], true);
                if request["op"] == "open" {
                    assert_eq!(opens.get(), 0);
                    assert_eq!(request["allowOpen"], false);
                    assert_eq!(request["windowAnchor"], "1/2/9");
                    opens.set(opens.get() + 1);
                } else {
                    assert_eq!(request["tab"], "1/2/3");
                }
                b.send(request)
            };
            let anchor = windows::Anchor::Window("1/2/9".into());
            let PreviewResult::Ready { preview, .. } =
                super::preview_with(&driver, URL, DAY, Some(&anchor), paste, browser)?
            else {
                panic!("expected ready")
            };
            let stored = json!(preview.plan);
            assert_eq!(stored.get("browser"), expected.as_ref());
            let plan: Approval = serde_json::from_value(stored).unwrap();
            assert_eq!(plan.browser, browser);
            for finish in [None, Some((DAY, 10))] {
                let receipt = apply_with(&driver, URL, &plan, finish, || Ok(()))?;
                assert!(receipt.updated && receipt.message.contains(browser.name()));
            }
            assert_eq!(opens.get(), 1);
            assert_eq!(b.state.borrow()["status"], DONE);
        }
    }
    Ok(())
}

#[test]
fn completion_cannot_adopt_a_replacement_tab_or_open_a_missing_one() -> Result<()> {
    for paste in [false, true] {
        let b = Browser::new();
        let plan = if paste {
            b.paste_plan()?
        } else {
            b.preview()?.plan
        };
        assert!(b.run(&plan, None)?.updated);
        b.phases.borrow_mut().clear();
        for missing in [false, true] {
            let calls = Cell::new(0);
            let driver = |request: Value| {
                calls.set(calls.get() + 1);
                assert_eq!(request["op"], "read");
                assert_eq!(request["tab"], plan.tab);
                assert_eq!(request["backgroundOnly"], true);
                if missing {
                    return Err("原标签已关闭".into());
                }
                let mut reply = b.send(request)?;
                reply.tab = "1/2/4".into();
                Ok(reply)
            };
            assert!(apply_with(&driver, URL, &plan, Some((DAY, 10)), || Ok(())).is_err());
            assert_eq!(calls.get(), 1);
            assert!(b.phases.borrow().is_empty());
        }
    }
    Ok(())
}

#[test]
fn failed_browser_reads_never_fall_back_or_report_chrome() {
    let calls = Cell::new(0);
    let driver = |request: Value| {
        assert_eq!(request["browser"], "chromium");
        calls.set(calls.get() + 1);
        Err("Chrome 页面脚本响应超时".into())
    };
    let error = super::preview_with(&driver, URL, DAY, None, false, BrowserTarget::Chromium)
        .err()
        .unwrap();
    assert_eq!(error, "Chromium 页面脚本响应超时");
    assert_eq!(calls.get(), 1);
}

#[test]
fn paste_scope_survives_storage_and_never_opens_or_logs_time() -> Result<()> {
    for total in [json!(60), Value::Null, json!(u32::MAX)] {
        let b = Browser::new();
        let old = serde_json::to_value(b.preview()?.plan).unwrap();
        assert!(old.get("datesOnly").is_none());
        assert!(old.get("pasteWorklog").is_none());
        let mut plan: Approval = serde_json::from_value(old).unwrap();
        assert!(!plan.dates_only);
        plan.dates_only = true;
        let stored = serde_json::to_value(plan).unwrap();
        assert_eq!(stored["datesOnly"], true);
        assert!(stored.get("pasteWorklog").is_none());
        let plan = serde_json::from_value(stored).unwrap();
        assert!(b.run(&plan, None)?.updated);
        assert_eq!(b.state.borrow()["plannedStart"], DAY);
        assert_eq!(b.state.borrow()["status"], START);
        b.state.borrow_mut()["effortMinutes"] = total.clone();
        let result = b.run(&plan, Some(("2026-12-30", 90)))?;
        assert!(result.updated);
        assert_eq!(b.state.borrow()["status"], DONE);
        assert_eq!(b.state.borrow()["plannedFinish"], "2026-12-30");
        assert_eq!(b.state.borrow()["effortMinutes"], total);
        assert_eq!(*b.required_statuses.borrow(), [START, DONE]);
        assert_eq!(
            *b.phases.borrow(),
            [
                "date",
                "dateOption",
                "status",
                "date",
                "dateOption",
                "status"
            ]
        );
    }
    Ok(())
}

#[test]
fn paste_worklog_requires_a_current_paste_with_a_visible_total() -> Result<()> {
    let b = Browser::new();
    let paste = json!(b.paste_plan()?);
    for (key, value) in [
        ("datesOnly", json!(false)),
        ("workflow", json!("legacyBug")),
        ("accountHash", json!("a".repeat(64))),
        ("effortMinutes", Value::Null),
    ] {
        let mut stored = paste.clone();
        stored[key] = value;
        let mut plan: Approval = serde_json::from_value(stored.clone()).unwrap();
        assert_eq!(plan.validate(URL).is_err(), key == "accountHash", "{key}");
        assert!(plan.enable_paste_worklog().is_err());
        assert!(!plan.paste_worklog());
        stored["pasteWorklog"] = json!(true);
        let invalid: Approval = serde_json::from_value(stored).unwrap();
        assert!(invalid.validate(URL).is_err(), "{key}");
    }
    Ok(())
}

#[test]
fn authorized_paste_logs_once_on_the_original_tab_after_status_checks() -> Result<()> {
    for (url, task_start) in [(URL, None), (TASK, Some("进行中")), (TASK, Some(START))] {
        let b = Browser {
            url,
            task_start,
            ..Browser::new()
        };
        b.state.borrow_mut()["effortMinutes"] = json!(0);
        let mut plan = b.paste_plan()?;
        assert!(!plan.paste_worklog());
        plan.enable_paste_worklog()?;
        let stored = json!(plan);
        assert_eq!(stored["datesOnly"], true);
        assert_eq!(stored["pasteWorklog"], true);
        let plan: Approval = serde_json::from_value(stored).unwrap();
        assert!(plan.paste_worklog());
        assert!(b.run(&plan, None)?.updated);
        let start = task_start.unwrap_or(START);
        assert_eq!(b.state.borrow()["status"], start);
        assert_eq!(*b.phases.borrow(), ["date", "dateOption", "status"]);
        b.phases.borrow_mut().clear();
        b.state.borrow_mut()["status"] = json!("已关闭");
        assert!(b.run(&plan, Some((DAY, 15))).is_err());
        assert!(b.phases.borrow().is_empty());
        b.state.borrow_mut()["status"] = json!(start);
        b.state.borrow_mut()["effortMinutes"] = json!(75);
        let receipt = b.run(&plan, Some((DAY, 15)))?;
        assert!(receipt.updated && receipt.message.contains("工时增加 15 分钟"));
        assert_eq!(*b.required_statuses.borrow(), [start, DONE]);
        assert_eq!(b.state.borrow()["status"], DONE);
        assert_eq!(b.state.borrow()["effortMinutes"], 90);
        assert!(b.run(&plan, Some((DAY, 15))).is_err());
        assert_eq!(
            *b.phases.borrow(),
            [
                "date",
                "dateOption",
                "status",
                "effort",
                "effortForm",
                "effortSubmit"
            ]
        );
    }
    Ok(())
}

#[test]
fn authorized_paste_checks_minutes_and_total_before_completion_edits() -> Result<()> {
    let b = Browser::new();
    let mut plan = b.paste_plan()?;
    plan.enable_paste_worklog()?;
    assert!(b.run(&plan, None)?.updated);
    b.phases.borrow_mut().clear();
    for (total, minutes) in [(json!(60), 0), (Value::Null, 1), (json!(u32::MAX), 1)] {
        b.state.borrow_mut()["effortMinutes"] = total;
        assert!(b.run(&plan, Some((DAY, minutes))).is_err());
        assert!(b.phases.borrow().is_empty());
    }
    Ok(())
}

#[test]
fn authorized_paste_never_resubmits_after_receipt_loss_or_wrong_total() -> Result<()> {
    for lost in [true, false] {
        let b = Browser::new();
        let mut plan = b.paste_plan()?;
        plan.enable_paste_worklog()?;
        assert!(b.run(&plan, None)?.updated);
        b.lose_submit_receipt.set(lost);
        let driver = |request: Value| {
            assert_ne!(request["op"], "open");
            let write = request["op"] == "write";
            let reply = b.send(request)?;
            if write
                && b.phases
                    .borrow()
                    .last()
                    .is_some_and(|p| p == "effortSubmit")
            {
                b.state.borrow_mut()["effortMinutes"] = json!(70);
            }
            Ok(reply)
        };
        let receipt = apply_with(&driver, URL, &plan, Some((DAY, 5)), || Ok(()))?;
        assert!(!receipt.updated);
        assert!(receipt.message.contains("工时") && receipt.message.contains("勿重复"));
        assert_eq!(
            b.phases
                .borrow()
                .iter()
                .filter(|p| *p == "effortSubmit")
                .count(),
            1
        );
    }
    Ok(())
}

#[test]
fn paste_skips_unchanged_values_and_never_replays_a_completion() -> Result<()> {
    let b = Browser::new();
    b.state.borrow_mut()["plannedStart"] = json!(DAY);
    b.state.borrow_mut()["plannedFinish"] = json!(DAY);
    b.state.borrow_mut()["status"] = json!(START);
    let mut plan = b.preview()?.plan;
    plan.dates_only = true;
    assert!(b.run(&plan, None)?.updated);
    assert!(b.phases.borrow().is_empty());
    assert!(b.run(&plan, Some(("2026-12-28", 5))).is_err());
    b.state.borrow_mut()["stamp"] = json!("1798399999");
    assert!(b.run(&plan, Some((DAY, 0)))?.updated);
    assert!(b.run(&plan, Some((DAY, 0))).is_err());
    assert_eq!(*b.phases.borrow(), ["status"]);
    Ok(())
}

#[test]
fn task_start_is_bound_to_the_approved_workflow_and_tab() -> Result<()> {
    for start in ["进行中", START] {
        for paste in [true, false] {
            let b = Browser {
                url: TASK,
                task_start: Some(start),
                ..Browser::new()
            };
            b.state.borrow_mut()["status"] = json!("未开始");
            let PreviewResult::Ready { preview, .. } =
                chrome_preview(&|r| b.send(r), TASK, DAY, None, paste)?
            else {
                panic!("expected a preview")
            };
            let plan: Approval = serde_json::from_value(json!(preview.plan)).unwrap();
            assert_eq!(plan.start_status(), start);
            assert!(plan.validate(URL).is_err());
            let receipt = b.run(&plan, None)?;
            assert!(receipt.updated && receipt.message.contains(start));
            assert_eq!(b.state.borrow()["plannedStart"], DAY);
            assert_eq!(b.state.borrow()["status"], start);
            b.phases.borrow_mut().clear();
            b.state.borrow_mut()["status"] =
                json!(if start == START { "进行中" } else { START });
            assert!(b.run(&plan, Some((DAY, 15))).is_err());
            assert!(b.phases.borrow().is_empty());
            b.state.borrow_mut()["status"] = json!(start);
            assert!(b.run(&plan, Some((DAY, 15)))?.updated);
            assert_eq!(b.state.borrow()["plannedFinish"], DAY);
            assert_eq!(b.state.borrow()["status"], DONE);
            assert_eq!(
                b.state.borrow()["effortMinutes"],
                if paste { 60 } else { 75 }
            );
            assert!(b.run(&plan, Some((DAY, 15))).is_err());
        }
    }
    Ok(())
}

#[test]
fn active_menu_task_links_without_writes_and_checks_completion_before_changing_dates() -> Result<()>
{
    for status in ["进行中", START] {
        let b = Browser {
            url: TASK,
            task_start: Some(status),
            custom_menu: true,
            ..Browser::new()
        };
        let original = json!({
            "title":"示例任务","number":"TEST-123","status":status,
            "plannedStart":"2026-12-22","plannedFinish":"2026-12-22",
            "effortMinutes":null,"stamp":"1798390623.5"
        });
        *b.state.borrow_mut() = original.clone();
        let plan = b.paste_plan()?;
        assert!(b.run(&plan, None)?.updated);
        assert!(b.phases.borrow().is_empty());
        assert_eq!(*b.state.borrow(), original);

        let finish = Some((DAY, 0));
        let stopped = apply_with(&|r| b.send(r), TASK, &plan, finish, || {
            if b.phases.borrow().len() == 2 {
                Err("已撤销".into())
            } else {
                Ok(())
            }
        })?;
        assert!(!stopped.updated);
        assert_eq!(*b.phases.borrow(), ["date", "checkStatus"]);
        assert_eq!(*b.state.borrow(), original);
        b.phases.borrow_mut().clear();

        assert!(b.run(&plan, finish)?.updated);
        assert_eq!(
            *b.phases.borrow(),
            [
                "date",
                "checkStatus",
                "dateReady",
                "dateOption",
                "status",
                "statusOption"
            ]
        );
        assert_eq!(b.state.borrow()["status"], DONE);
        assert_eq!(b.state.borrow()["plannedFinish"], DAY);
        assert_eq!(b.state.borrow()["plannedStart"], "2026-12-22");
        assert!(b.state.borrow()["effortMinutes"].is_null());
    }
    Ok(())
}

#[test]
fn task_workflow_is_checked_again_before_any_edit() -> Result<()> {
    for paste in [false, true] {
        let mut b = Browser {
            url: TASK,
            task_start: Some(START),
            ..Browser::new()
        };
        b.state.borrow_mut()["status"] = json!("未开始");
        let PreviewResult::Ready { preview, .. } =
            chrome_preview(&|r| b.send(r), TASK, DAY, None, paste)?
        else {
            panic!("expected a preview")
        };
        for changed in [None, Some("进行中")] {
            b.task_start = changed;
            assert!(b.run(&preview.plan, None).is_err());
            assert!(b.phases.borrow().is_empty());
        }
        b.task_start = Some(START);
        assert!(b.run(&preview.plan, None)?.updated);
        b.phases.borrow_mut().clear();
        b.state.borrow_mut()["blocked"] = json!("TASK_STATUS");
        b.task_start = None;
        assert!(b.run(&preview.plan, Some((DAY, 15))).is_err());
        assert!(b.state.borrow()["plannedFinish"].is_null());
        assert!(b.phases.borrow().is_empty());
        let PreviewResult::Ready { preview, .. } =
            chrome_preview(&|r| b.send(r), TASK, DAY, None, paste)?
        else {
            panic!("expected read-only preview")
        };
        assert!(
            preview
                .blocked
                .as_deref()
                .is_some_and(|reason| reason.contains("任务状态"))
        );
        assert_eq!(preview.plan.start_status(), "未确认");
        assert!(preview.plan.validate(TASK).is_err());
        assert!(serde_json::to_value(&preview.plan).is_err());
        assert!(b.phases.borrow().is_empty());
    }
    Ok(())
}

#[test]
fn task_preview_rejects_unknown_or_conflicting_targets_and_closed_pastes() {
    for (status, target) in [
        ("未开始", None),
        ("未开始", Some("未知")),
        ("进行中", Some(START)),
        ("已关闭", Some(START)),
    ] {
        let b = Browser {
            url: TASK,
            task_start: target,
            ..Browser::new()
        };
        b.state.borrow_mut()["status"] = json!(status);
        assert!(chrome_preview(&|r| b.send(r), TASK, DAY, None, true).is_err());
        assert!(b.phases.borrow().is_empty());
    }
}

#[test]
fn existing_start_survives_storage_and_must_still_match_at_completion() -> Result<()> {
    for paste in [true, false] {
        for (url, task_start) in [(URL, None), (TASK, Some("进行中"))] {
            let b = Browser {
                url,
                task_start,
                ..Browser::new()
            };
            b.state.borrow_mut()["status"] = json!(task_start.unwrap_or(START));
            b.state.borrow_mut()["plannedStart"] = json!("2026-12-20");
            b.state.borrow_mut()["plannedFinish"] = json!("2026-12-28");
            let PreviewResult::Ready { preview, .. } =
                chrome_preview(&|r| b.send(r), url, DAY, None, paste)?
            else {
                panic!("expected a preview")
            };
            let plan: Approval = serde_json::from_value(json!(preview.plan)).unwrap();
            assert!(b.run(&plan, None)?.updated);
            assert!(b.phases.borrow().is_empty());
            b.state.borrow_mut()["plannedStart"] = json!(DAY);
            assert!(b.run(&plan, Some((DAY, 10))).is_err());
            assert!(b.phases.borrow().is_empty());
            b.state.borrow_mut()["plannedStart"] = json!("2026-12-20");
            assert!(b.run(&plan, Some((DAY, 10)))?.updated);
            assert_eq!(b.state.borrow()["plannedStart"], "2026-12-20");
            assert_eq!(b.state.borrow()["plannedFinish"], DAY);
        }
    }
    Ok(())
}

#[test]
fn pending_legacy_jobs_never_replace_an_existing_start() -> Result<()> {
    for paste in [false, true] {
        let b = Browser::new();
        b.state.borrow_mut()["plannedStart"] = json!("2026-12-20");
        let mut stored = json!(b.preview()?.plan);
        stored.as_object_mut().unwrap().remove("workflow");
        stored["datesOnly"] = json!(paste);
        let old: Approval = serde_json::from_value(stored).unwrap();
        assert!(b.run(&old, None).is_err());
        assert_eq!(b.state.borrow()["plannedStart"], "2026-12-20");
        assert!(b.phases.borrow().is_empty());
        // A start dispatched by the old version already wrote the creation day.
        b.state.borrow_mut()["plannedStart"] = json!(DAY);
        b.state.borrow_mut()["status"] = json!(START);
        assert!(b.run(&old, Some((DAY, 10)))?.updated);
        assert_eq!(
            b.state.borrow()["effortMinutes"],
            if paste { 60 } else { 70 }
        );
    }
    Ok(())
}

#[test]
fn future_start_blocks_early_completion_and_legacy_jobs_check_creation_day() -> Result<()> {
    let b = Browser::new();
    b.state.borrow_mut()["plannedStart"] = json!("2026-12-30");
    let plan = b.preview()?.plan;
    assert!(b.run(&plan, None)?.updated);
    assert_eq!(*b.phases.borrow(), ["status"]);
    assert!(b.run(&plan, Some((DAY, 10))).is_err());
    assert_eq!(*b.phases.borrow(), ["status"]);
    let mut old = json!(plan);
    old.as_object_mut().unwrap().remove("workflow");
    old["plannedFinish"] = json!("2026-12-28");
    b.state.borrow_mut()["plannedFinish"] = old["plannedFinish"].clone();
    let legacy: Approval = serde_json::from_value(old).unwrap();
    assert!(legacy.validate(TASK).is_err());
    assert!(b.run(&legacy, Some((DAY, 10))).is_err());
    b.state.borrow_mut()["plannedStart"] = json!(DAY);
    assert!(b.run(&legacy, Some((DAY, 10)))?.updated);
    Ok(())
}

#[test]
fn reversed_planned_dates_block_both_workflows_before_any_edit() -> Result<()> {
    for (url, task_start) in [(URL, None), (TASK, Some("进行中"))] {
        for (start, end) in [(None, "2026-12-28"), (Some("2026-12-31"), "2026-12-30")] {
            let b = Browser {
                url,
                task_start,
                ..Browser::new()
            };
            let PreviewResult::Ready { preview, .. } =
                chrome_preview(&|r| b.send(r), url, DAY, None, false)?
            else {
                panic!("expected a preview")
            };
            let mut plan = preview.plan;
            plan.planned_start = start.map(str::to_owned);
            plan.planned_finish = Some(end.into());
            b.state.borrow_mut()["plannedStart"] = json!(start);
            b.state.borrow_mut()["plannedFinish"] = json!(end);
            for paste in [false, true] {
                plan.dates_only = paste;
                assert!(
                    matches!(chrome_preview(&|r| b.send(r), url, DAY, None, paste), Err(reason) if reason.contains("计划开始日期"))
                );
                assert!(b.run(&plan, None).is_err());
                assert!(b.phases.borrow().is_empty());
            }
        }
    }
    Ok(())
}

#[test]
fn paste_requires_open_defect() -> Result<()> {
    for status in ["已关闭", "已作废", "已解决", "自定义终态"] {
        let b = Browser::new();
        b.state.borrow_mut()["status"] = json!(status);
        let mut plan = b.preview()?.plan;
        plan.validate(URL)?;
        plan.dates_only = true;
        assert!(plan.validate(URL).is_err());
        assert!(b.run(&plan, None).is_err());
        assert!(b.phases.borrow().is_empty());
    }
    Ok(())
}

#[test]
fn paste_finish_refuses_read_only_page_or_tab_changes_before_edit() -> Result<()> {
    let b = Browser::new();
    let mut plan = b.paste_plan()?;
    assert!(b.run(&plan, None)?.updated);
    b.phases.borrow_mut().clear();
    for worklog in [false, true] {
        if worklog {
            plan.enable_paste_worklog()?;
        }
        b.state.borrow_mut()["blocked"] = json!("READ_ONLY");
        assert!(matches!(b.run(&plan, Some((DAY, 5))), Err(reason) if reason.contains("只读")));
        b.state
            .borrow_mut()
            .as_object_mut()
            .unwrap()
            .remove("blocked");
        let result = apply_with(
            &|r| {
                assert_eq!(r["op"], "read");
                let mut reply = b.send(r)?;
                reply.tab = "1/2/4".into();
                Ok(reply)
            },
            URL,
            &plan,
            Some((DAY, 5)),
            || Ok(()),
        );
        assert!(result.is_err());
        assert!(b.phases.borrow().is_empty());
    }
    Ok(())
}

#[test]
fn manual_completion_rechecks_effort_after_original_tab_reloads() -> Result<()> {
    let b = Browser::new();
    let preview = b.preview()?;
    assert!(preview.blocked.is_none());
    let plan = preview.plan;
    assert!(!serde_json::to_string(&plan).unwrap().contains("account"));
    assert!(b.phases.borrow().is_empty());
    assert!(b.run(&plan, None)?.updated);
    b.state.borrow_mut()["stamp"] = json!("1798399999");
    b.state.borrow_mut()["effortMinutes"] = json!(75);
    assert!(b.run(&plan, Some(("2026-12-30", 90)))?.updated);
    assert!(b.required_statuses.borrow().is_empty());
    assert_eq!(
        *b.phases.borrow(),
        [
            "date",
            "dateOption",
            "status",
            "date",
            "dateOption",
            "status",
            "effort",
            "effortForm",
            "effortSubmit"
        ]
    );
    assert_eq!(b.state.borrow()["status"], DONE);
    assert_eq!(b.state.borrow()["effortMinutes"], 165);
    assert!(b.run(&plan, Some(("2026-12-30", 90))).is_err());
    Ok(())
}

#[test]
fn changed_identity_or_document_stops_before_edit() -> Result<()> {
    for (key, value) in [
        ("title", "其他标题"),
        ("stamp", "13"),
        ("status", "已关闭"),
        ("number", "BUG-2"),
        ("plannedFinish", DAY),
    ] {
        let b = Browser::new();
        let plan = b.preview()?.plan;
        b.state.borrow_mut()[key] = json!(value);
        assert!(b.run(&plan, None).is_err());
        assert!(b.phases.borrow().is_empty());
    }
    Ok(())
}

#[test]
fn missing_fields_and_invalid_urls_are_never_authorized() -> Result<()> {
    let b = Browser::new();
    b.state
        .borrow_mut()
        .as_object_mut()
        .unwrap()
        .remove("plannedStart");
    assert!(b.preview().is_err());
    assert!(
        chrome_preview(
            &|_| panic!("invalid URL reached driver"),
            &format!("{URL}?bad"),
            DAY,
            None,
            false
        )
        .is_err()
    );
    Ok(())
}

#[test]
fn cancelled_between_phases_and_unchanged_dates_do_not_advance() -> Result<()> {
    let b = Browser::new();
    let plan = b.preview()?.plan;
    let result = apply_with(&|r| b.send(r), URL, &plan, None, || {
        if b.phases.borrow().is_empty() {
            Ok(())
        } else {
            Err("已撤销".into())
        }
    })?;
    assert!(!result.updated);
    assert_eq!(*b.phases.borrow(), ["date"]);
    b.phases.borrow_mut().clear();
    b.date_ignored.set(true);
    assert!(!b.run(&plan, None)?.updated);
    assert_eq!(*b.phases.borrow(), ["date", "dateOption"]);
    Ok(())
}

#[test]
fn no_effort_resend_on_lost_receipt_and_no_assumed_zero() -> Result<()> {
    for unknown in [true, false] {
        let b = Browser::new();
        b.state.borrow_mut()["plannedStart"] = json!(DAY);
        b.state.borrow_mut()["status"] = json!(START);
        if unknown {
            b.state.borrow_mut()["effortMinutes"] = Value::Null;
        }
        let plan = b.preview()?.plan;
        assert!(b.run(&plan, None)?.updated);
        assert!(b.phases.borrow().is_empty());
        b.lose_submit_receipt.set(true);
        let result = b.run(&plan, Some((DAY, 1)))?;
        assert!(!result.updated);
        assert!(result.message.contains("勿重复"));
        assert_eq!(
            b.phases
                .borrow()
                .iter()
                .filter(|p| *p == "effortSubmit")
                .count(),
            usize::from(!unknown)
        );
    }
    Ok(())
}

#[test]
fn wait_for_loading_widgets_but_stop_if_a_known_total_disappears() -> Result<()> {
    let b = Browser::new();
    let reads = Cell::new(0);
    let preview = ready(&|request| {
        if request["op"] == "read" {
            reads.set(reads.get() + 1);
            if reads.get() < 3 {
                b.state.borrow_mut()["blocked"] = json!("DATES");
            } else {
                b.state
                    .borrow_mut()
                    .as_object_mut()
                    .unwrap()
                    .remove("blocked");
            }
        }
        b.send(request)
    })?;
    assert_eq!(reads.get(), 3);
    assert!(preview.blocked.is_none());
    assert!(b.run(&preview.plan, None)?.updated);
    b.phases.borrow_mut().clear();
    b.state.borrow_mut()["effortMinutes"] = Value::Null;
    assert!(b.run(&preview.plan, Some((DAY, 30))).is_err());
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

fn ready(driver: Driver) -> Result<Preview> {
    match chrome_preview(driver, URL, DAY, None, false)? {
        PreviewResult::Ready { preview, opened } => {
            assert!(!opened);
            Ok(*preview)
        }
        PreviewResult::Choose(_) => panic!("expected a preview"),
    }
}

#[test]
fn window_choice_only_binds_existing_tabs_and_rejects_new_tabs_before_reading() -> Result<()> {
    let prompts = Cell::new(0);
    let list = |request: Value| {
        prompts.set(prompts.get() + 1);
        assert_eq!(request["op"], "open");
        Ok(Reply {
            tab: String::new(),
            opened: false,
            error: None,
            result: Some(
                json!({"windows":[
                    {"anchor":"1/2/3","position":1,"tabs":2,"active":true,"project":true},
                    {"anchor":"2/2/3","position":1,"tabs":3,"active":false,"project":false}
                ]})
                .to_string(),
            ),
        })
    };
    assert!(matches!(
        chrome_preview(&list, URL, DAY, None, false)?,
        PreviewResult::Choose(_)
    ));
    assert_eq!(prompts.get(), 1);
    let chosen = windows::Anchor::Window("1/2/9".into());
    assert!(chrome_preview(&list, URL, DAY, Some(&chosen), false).is_err());
    let b = Browser::new();
    let new_tab = |request: Value| {
        assert_eq!(request["op"], "open", "must stop before reading");
        assert_eq!(request["allowOpen"], false);
        assert_eq!(request["windowAnchor"], "1/2/9");
        assert!(request.get("tabAnchor").is_none());
        let mut reply = b.send(request)?;
        reply.opened = true;
        Ok(reply)
    };
    assert!(chrome_preview(&new_tab, URL, DAY, Some(&chosen), false).is_err());
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn a_selected_duplicate_is_read_only_and_keeps_existing_blockers() -> Result<()> {
    let b = Browser::new();
    let choice = windows::Anchor::Tab("1/2/3".into());
    let selected = |request: Value| {
        if request["op"] == "open" {
            assert_eq!(request["tabAnchor"], "1/2/3");
            assert!(request.get("windowAnchor").is_none());
        } else {
            assert_eq!(request["op"], "read");
            assert!(request.get("tabAnchor").is_none());
            assert_eq!(request["tab"], "1/2/3");
        }
        b.send(request)
    };
    for reason in ["所选标签", "计划日期"] {
        let PreviewResult::Ready { preview, opened } =
            chrome_preview(&selected, URL, DAY, Some(&choice), false)?
        else {
            panic!("expected existing tab preview");
        };
        assert!(!opened);
        assert!(preview.blocked.is_some_and(|text| text.contains(reason)));
        assert_eq!(preview.plan.tab, "1/2/3");
        b.state.borrow_mut()["blocked"] = json!("DATES");
    }
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn one_match_after_a_partial_scan_still_requires_explicit_read_only_confirmation() -> Result<()> {
    let mut picker = windows::Picker::default();
    let (revision, _) = picker.begin(URL, None)?;
    let list = |request: Value| {
        assert_eq!(request["op"], "open");
        Ok(Reply {
            tab: String::new(),
            opened: false,
            error: None,
            result: Some(json!({"partial":true,"windows":[
                {"anchor":"1/2/3","position":1,"tabs":10,"tabIndex":4,"active":false,"project":true}
            ]}).to_string()),
        })
    };
    let PreviewResult::Choose(options) = chrome_preview(&list, URL, DAY, None, false)? else {
        panic!("a partial scan must prompt before reading");
    };
    let prompt = json!(picker.present(revision, URL, options)?);
    assert_eq!(prompt["partial"], true);
    assert_eq!(prompt["windows"][0]["tabIndex"], 4);
    assert!(prompt["windows"][0].get("anchor").is_none());
    let choice = || serde_json::from_value(json!({"requestId":revision, "index":0})).unwrap();
    let (_, anchor) = picker.begin(URL, Some(choice()))?;
    assert!(picker.begin(URL, Some(choice())).is_err());
    let b = Browser::new();
    let selected = |request: Value| {
        assert!(request.get("windowAnchor").is_none());
        if request["op"] == "open" {
            assert_eq!(request["tabAnchor"], "1/2/3");
        } else {
            assert_eq!(request["op"], "read");
            assert_eq!(request["tab"], "1/2/3");
        }
        b.send(request)
    };
    let PreviewResult::Ready { preview, opened } =
        chrome_preview(&selected, URL, DAY, anchor.as_ref(), false)?
    else {
        panic!("expected a read-only preview");
    };
    assert!(!opened);
    assert_eq!(
        preview.blocked.as_deref(),
        Some("部分 Chrome 窗口无法核对，未授权联动。")
    );
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn a_selection_never_follows_a_replacement_or_opens_a_duplicate() {
    for (choice, opened) in [
        (windows::Anchor::Window("1/5/3".into()), false),
        (windows::Anchor::Window("7/2/3".into()), true),
        (windows::Anchor::Tab("1/2/4".into()), false),
        (windows::Anchor::Tab("1/2/3".into()), true),
        (windows::Anchor::PartialTab("1/2/4".into()), false),
        (windows::Anchor::PartialTab("1/2/3".into()), true),
    ] {
        let driver = |request: Value| {
            assert_eq!(request["op"], "open", "must stop before reading a page");
            Ok(Reply {
                tab: "1/2/3".into(),
                opened,
                error: None,
                result: None,
            })
        };
        assert!(chrome_preview(&driver, URL, DAY, Some(&choice), false).is_err());
    }
}

#[test]
fn ambiguous_preview_reports_only_the_known_field_once() {
    for (field, label) in [
        ("DETAIL", "多个工作项详情"),
        ("TYPE", "多个工作项类型字段"),
        ("STATUS", "多个状态字段"),
        ("STATUS_CONTROL", "多个选择框"),
        ("TITLE", "多个工作项标题"),
        ("TITLE_INPUT", "多个标题输入框"),
        ("NUMBER", "多个工作项编号"),
        ("START", "多个计划开始日期字段"),
        ("FINISH", "多个计划完成日期字段"),
        ("EFFORT", "多个实际工时字段"),
    ] {
        let b = Browser::new();
        *b.state.borrow_mut() = json!({
            "error":"AMBIGUOUS","field":field,"count":2,"message":"不应显示的原文"
        });
        let calls = Cell::new(0);
        let result = ready(&|request| {
            calls.set(calls.get() + 1);
            b.send(request)
        });
        let Err(message) = result else {
            panic!("ambiguous {field} must stop preview");
        };
        assert!(message.starts_with("已复用原标签。"));
        assert!(message.contains(label), "{field}: {message}");
        assert!(!message.contains("不应显示的原文"));
        assert_eq!(calls.get(), 2, "one open and one read");
        assert!(b.phases.borrow().is_empty());
    }
}

#[test]
fn unknown_or_write_ambiguity_keeps_the_generic_message() {
    for response in [
        json!({"error":"AMBIGUOUS"}),
        json!({"error":"AMBIGUOUS","field":"TITLE\n不应显示的原文"}),
        json!({"error":"AMBIGUOUS","field":["STATUS"]}),
    ] {
        let b = Browser::new();
        *b.state.borrow_mut() = response;
        assert_eq!(
            b.preview().err(),
            Some(format!("已复用原标签。{AMBIGUOUS}"))
        );
    }
    let page = Page {
        driver: &|request| {
            assert_eq!(request["op"], "write");
            Ok(Reply {
                tab: "1/2/3".into(),
                opened: false,
                result: Some(json!({"error":"AMBIGUOUS","field":"STATUS","count":2}).to_string()),
                error: None,
            })
        },
        url: URL,
        tab: "1/2/3".into(),
    };
    assert_eq!(page.call(json!({"op":"status"})).unwrap_err(), AMBIGUOUS);
}

#[test]
fn failure_after_tab_resolution_reports_origin_once() {
    for opened in [false, true] {
        let calls = std::cell::Cell::new(0);
        let driver = |request: Value| {
            calls.set(calls.get() + 1);
            if request["op"] == "read" {
                return Err("模拟页面读取失败".into());
            }
            Ok(Reply {
                tab: "1/2/3".into(),
                opened,
                result: None,
                error: None,
            })
        };
        let Err(message) = chrome_preview(&driver, URL, DAY, None, false) else {
            panic!("unexpected preview");
        };
        if opened {
            assert_eq!(calls.get(), 1, "unexpected new tabs cannot be read");
            assert!(message.contains("没有返回可核对的页面"));
        } else {
            assert_eq!(message, "已复用原标签。模拟页面读取失败");
            assert_eq!(calls.get(), 2);
        }
    }
}

#[test]
fn legacy_account_bound_jobs_stop_before_any_browser_access() -> Result<()> {
    for paste in [true, false] {
        let b = Browser::new();
        let mut stored = serde_json::to_value(b.preview()?.plan).unwrap();
        assert!(stored.get("browser").is_none());
        for invalid in [json!("firefox"), json!({"edge":null}), Value::Null] {
            let mut corrupt = stored.clone();
            corrupt["browser"] = invalid;
            assert!(serde_json::from_value::<Approval>(corrupt).is_err());
        }
        stored.as_object_mut().unwrap().remove("workflow");
        stored["accountHash"] = json!("a".repeat(64));
        stored["datesOnly"] = json!(paste);
        let plan: Approval = serde_json::from_value(stored.clone()).unwrap();
        for finish in [None, Some((DAY, 5))] {
            let result = apply_with(
                &|_| panic!("legacy grant must not access the browser"),
                URL,
                &plan,
                finish,
                || Ok(()),
            );
            assert!(
                result
                    .err()
                    .is_some_and(|reason| reason.contains("绑定了账号"))
            );
        }
        // The intermediate, unnamed legacy approvals were already revoked.
        stored["accountUnavailable"] = json!(true);
        assert!(serde_json::from_value::<Approval>(stored.clone()).is_err());
        stored.as_object_mut().unwrap().remove("accountUnavailable");
        stored["accountHash"] = json!("malformed");
        let invalid: Approval = serde_json::from_value(stored).unwrap();
        assert!(invalid.validate(URL).is_err());
    }
    Ok(())
}

#[test]
fn paste_does_not_authorize_blocked_pages_or_incomplete_scans() -> Result<()> {
    let b = Browser::new();
    let driver = |r| b.send(r);
    for (reason, hint) in [
        ("READ_ONLY", "无法操作"),
        ("DATES", "计划日期"),
        ("BLOCKED", "无法操作"),
    ] {
        b.state.borrow_mut()["blocked"] = json!(reason);
        let PreviewResult::Ready { preview, .. } = chrome_preview(&driver, URL, DAY, None, true)?
        else {
            panic!()
        };
        assert!(preview.blocked.is_some_and(|text| text.contains(hint)));
    }
    b.state
        .borrow_mut()
        .as_object_mut()
        .unwrap()
        .remove("blocked");
    for anchor in [
        windows::Anchor::PartialTab("1/2/3".into()),
        windows::Anchor::Tab("1/2/3".into()),
    ] {
        let PreviewResult::Ready { preview, .. } =
            chrome_preview(&driver, URL, DAY, Some(&anchor), true)?
        else {
            panic!()
        };
        assert!(preview.blocked.is_some());
    }
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn editable_paste_is_ready_on_the_first_read_without_a_profile() -> Result<()> {
    let b = Browser::new();
    let reads = Cell::new(0);
    let driver = |request: Value| {
        if request["op"] == "read" {
            reads.set(reads.get() + 1);
        }
        b.send(request)
    };
    let PreviewResult::Ready { preview, .. } = chrome_preview(&driver, URL, DAY, None, true)?
    else {
        panic!("expected preview");
    };
    assert_eq!(reads.get(), 1);
    assert!(preview.blocked.is_none());
    assert!(preview.plan.dates_only);
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn date_wait_is_bounded_and_only_for_loading() -> Result<()> {
    let b = Browser::new();
    b.state.borrow_mut()["blocked"] = json!("DATES");
    let reads = Cell::new(0);
    let driver = |request: Value| {
        assert_eq!(request["op"], "read");
        reads.set(reads.get() + 1);
        b.send(request)
    };
    let page = Page {
        driver: &driver,
        tab: "1/2/3".into(),
        url: URL,
    };
    assert_eq!(page.read(true)?.blocked.as_deref(), Some("DATES"));
    assert_eq!(reads.replace(0), 6);
    assert_eq!(page.read(false)?.blocked.as_deref(), Some("DATES"));
    assert_eq!(reads.replace(0), 1);
    b.state.borrow_mut()["blocked"] = json!("READ_ONLY");
    assert_eq!(page.read(true)?.blocked.as_deref(), Some("READ_ONLY"));
    assert_eq!(reads.get(), 1);
    Ok(())
}
