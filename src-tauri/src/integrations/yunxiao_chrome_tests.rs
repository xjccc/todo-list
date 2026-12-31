use super::*;
use std::cell::{Cell, RefCell};

const URL: &str = "https://devops.aliyun.com/projex/project/project/bug/defect";
const DAY: &str = "2026-12-29";

struct Browser {
    state: RefCell<Value>,
    phases: RefCell<Vec<String>>,
    required_statuses: RefCell<Vec<Value>>,
    lose_submit_receipt: Cell<bool>,
    date_ignored: Cell<bool>,
}

impl Browser {
    fn new() -> Self {
        Self {
            state: RefCell::new(json!({
                "title":"示例缺陷","number":"BUG-1","status":"再次打开","account":"测试用户",
                "plannedStart":null,"plannedFinish":null,"effortMinutes":60,"stamp":"1798390623.5"
            })),
            phases: RefCell::default(),
            required_statuses: RefCell::default(),
            lose_submit_receipt: Cell::new(false),
            date_ignored: Cell::new(false),
        }
    }

    fn send(&self, request: Value) -> Result<Reply> {
        assert_eq!(request["url"], URL);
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
        assert_eq!(args["url"], URL);
        let mut state = self.state.borrow_mut();
        if request["op"] == "read" {
            assert_eq!(args["op"], "read");
            reply.result = Some(state.to_string());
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
                }
                json!({"next":"dateOption"})
            }
            "dateOption" => {
                if !self.date_ignored.get() {
                    state[args["field"].as_str().unwrap()] = args["date"].clone();
                }
                json!({"sent":true})
            }
            "status" => {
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

    fn run(&self, plan: &Approval, finish: Option<(&str, u32)>) -> Result<BugReceipt> {
        apply_with(
            &|r| {
                if r["op"] == "open" {
                    assert!(!plan.dates_only, "paste must stay on the original tab");
                    assert!(finish.is_some());
                    assert_eq!(r["previousTab"], plan.tab);
                }
                self.send(r)
            },
            URL,
            plan,
            finish,
            || Ok(()),
        )
    }
}

#[test]
fn paste_scope_survives_storage_and_never_opens_or_logs_time() -> Result<()> {
    for total in [json!(60), Value::Null, json!(u32::MAX)] {
        let b = Browser::new();
        let old = serde_json::to_value(b.preview()?.plan).unwrap();
        assert!(old.get("datesOnly").is_none());
        let mut plan: Approval = serde_json::from_value(old).unwrap();
        assert!(!plan.dates_only);
        plan.dates_only = true;
        let stored = serde_json::to_value(plan).unwrap();
        assert_eq!(stored["datesOnly"], true);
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
fn paste_requires_open_defect_and_ordered_dates() -> Result<()> {
    for (status, start, end) in [
        ("已关闭", None, None),
        ("已作废", None, None),
        ("已解决", None, None),
        ("自定义终态", None, None),
        ("待处理", None, Some("2026-12-28")),
        ("处理中", Some("2026-12-31"), Some("2026-12-30")),
    ] {
        let b = Browser::new();
        b.state.borrow_mut()["status"] = json!(status);
        b.state.borrow_mut()["plannedStart"] = json!(start);
        b.state.borrow_mut()["plannedFinish"] = json!(end);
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
fn paste_finish_refuses_account_or_tab_changes_before_edit() -> Result<()> {
    let b = Browser::new();
    let mut plan = b.preview()?.plan;
    plan.dates_only = true;
    assert!(b.run(&plan, None)?.updated);
    b.phases.borrow_mut().clear();
    b.state.borrow_mut()["account"] = json!("其他用户");
    assert!(b.run(&plan, Some((DAY, 5))).is_err());
    b.state.borrow_mut()["account"] = json!("测试用户");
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
    Ok(())
}

#[test]
fn exact_tab_and_account_then_reopen_with_fresh_effort_baseline() -> Result<()> {
    let b = Browser::new();
    let preview = b.preview()?;
    assert!(preview.blocked.is_none());
    let plan = preview.plan;
    assert!(!serde_json::to_string(&plan).unwrap().contains("测试用户"));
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
        ("account", "其他用户"),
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
fn unverified_identity_and_missing_fields_are_never_authorized() -> Result<()> {
    let b = Browser::new();
    b.state.borrow_mut()["account"] = json!("");
    assert!(b.preview()?.blocked.is_some());
    b.state
        .borrow_mut()
        .as_object_mut()
        .unwrap()
        .remove("plannedStart");
    assert!(b.preview().is_err());
    assert!(
        preview_with(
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
    match preview_with(driver, URL, DAY, None, false)? {
        PreviewResult::Ready { preview, opened } => {
            assert!(!opened);
            Ok(*preview)
        }
        PreviewResult::Choose(_) => panic!("expected a preview"),
    }
}

#[test]
fn window_choice_stops_before_read_and_only_binds_the_next_open() -> Result<()> {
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
        preview_with(&list, URL, DAY, None, false)?,
        PreviewResult::Choose(_)
    ));
    assert_eq!(prompts.get(), 1);
    let chosen = windows::Anchor::Window("1/2/9".into());
    assert!(preview_with(&list, URL, DAY, Some(&chosen), false).is_err());
    let b = Browser::new();
    let selected = |request: Value| {
        if request["op"] == "open" {
            assert_eq!(request["windowAnchor"], "1/2/9");
            assert!(request.get("tabAnchor").is_none());
            let mut reply = b.send(request)?;
            reply.opened = true;
            return Ok(reply);
        } else {
            assert_eq!(request["op"], "read");
            assert!(request.get("windowAnchor").is_none());
        }
        b.send(request)
    };
    let PreviewResult::Ready { preview, opened } =
        preview_with(&selected, URL, DAY, Some(&chosen), false)?
    else {
        panic!("expected new tab preview");
    };
    assert!(opened);
    assert!(preview.blocked.is_none());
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
            preview_with(&selected, URL, DAY, Some(&choice), false)?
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
    let PreviewResult::Choose(options) = preview_with(&list, URL, DAY, None, false)? else {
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
        preview_with(&selected, URL, DAY, anchor.as_ref(), false)?
    else {
        panic!("expected a read-only preview");
    };
    assert!(!opened);
    assert_eq!(
        preview.blocked,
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
        assert!(preview_with(&driver, URL, DAY, Some(&choice), false).is_err());
    }
}

#[test]
fn ambiguous_preview_reports_only_the_known_field_once() {
    for (field, label) in [
        ("DETAIL", "多个缺陷详情"),
        ("TYPE", "多个工作项类型字段"),
        ("STATUS", "多个状态字段"),
        ("STATUS_CONTROL", "多个选择框"),
        ("TITLE", "多个缺陷标题"),
        ("TITLE_INPUT", "多个标题输入框"),
        ("NUMBER", "多个缺陷编号"),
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
    for (opened, label) in [(false, "已复用原标签"), (true, "本次新开标签")] {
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
        let Err(message) = preview_with(&driver, URL, DAY, None, false) else {
            panic!("unexpected preview");
        };
        assert_eq!(message, format!("{label}。模拟页面读取失败"));
        assert_eq!(calls.get(), 2);
    }
}

#[test]
fn unnamed_paste_records_state_without_reopening_or_logging_effort() -> Result<()> {
    let b = Browser::new();
    b.state.borrow_mut()["account"] = json!("");
    b.state.borrow_mut()["accountUnavailable"] = json!(true);
    assert!(b.preview()?.blocked.is_some());
    let PreviewResult::Ready { preview, .. } = preview_with(&|r| b.send(r), URL, DAY, None, true)?
    else {
        panic!("expected preview")
    };
    assert!(preview.blocked.is_none());
    let stored = serde_json::to_value(preview.plan).unwrap();
    assert_eq!(stored["accountUnavailable"], true);
    assert_eq!(stored["datesOnly"], true);
    let mut plan: Approval = serde_json::from_value(stored).unwrap();
    plan.dates_only = false;
    assert!(plan.validate(URL).is_err());
    plan.dates_only = true;
    assert!(b.run(&plan, None)?.message.contains("未显示账号名"));
    b.phases.borrow_mut().clear();
    let finish = Some(("2026-12-30", 90));
    b.state.borrow_mut()["stamp"] = json!("123");
    assert!(b.run(&plan, finish).is_err());
    b.state.borrow_mut()["stamp"] = json!(plan.stamp);
    b.state.borrow_mut()["account"] = json!("测试用户");
    b.state
        .borrow_mut()
        .as_object_mut()
        .unwrap()
        .remove("accountUnavailable");
    assert!(b.run(&plan, finish).is_err());
    assert!(b.phases.borrow().is_empty());
    b.state.borrow_mut()["account"] = json!("");
    b.state.borrow_mut()["accountUnavailable"] = json!(true);
    assert!(b.run(&plan, finish)?.updated);
    assert_eq!(b.state.borrow()["effortMinutes"], 60);
    assert_eq!(b.state.borrow()["status"], DONE);
    Ok(())
}

#[test]
fn unnamed_paste_rejects_missing_marker_conflict_and_incomplete_scan() -> Result<()> {
    let b = Browser::new();
    let driver = |r| b.send(r);
    b.state.borrow_mut()["account"] = json!("");
    for reason in [None, Some("ACCOUNT"), Some("READ_ONLY"), Some("DATES")] {
        if let Some(reason) = reason {
            b.state.borrow_mut()["blocked"] = json!(reason);
        }
        let PreviewResult::Ready { preview, .. } = preview_with(&driver, URL, DAY, None, true)?
        else {
            panic!()
        };
        assert!(preview.blocked.is_some());
    }
    b.state
        .borrow_mut()
        .as_object_mut()
        .unwrap()
        .remove("blocked");
    b.state.borrow_mut()["accountUnavailable"] = json!(true);
    for anchor in [
        windows::Anchor::PartialTab("1/2/3".into()),
        windows::Anchor::Tab("1/2/3".into()),
    ] {
        let PreviewResult::Ready { preview, .. } =
            preview_with(&driver, URL, DAY, Some(&anchor), true)?
        else {
            panic!()
        };
        assert!(preview.blocked.is_some());
    }
    b.state.borrow_mut()["account"] = json!("另一个账号");
    assert!(preview_with(&driver, URL, DAY, None, true).is_err());
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn loading_waits_for_account_name_before_approving_paste() -> Result<()> {
    let b = Browser::new();
    let reads = Cell::new(0);
    let driver = |request: Value| {
        let reading = request["op"] == "read";
        let mut reply = b.send(request)?;
        if reading {
            reads.set(reads.get() + 1);
            if reads.get() == 1 {
                let mut early = b.state.borrow().clone();
                early["account"] = json!("");
                early["accountUnavailable"] = json!(true);
                reply.result = Some(early.to_string());
            }
        }
        Ok(reply)
    };
    let PreviewResult::Ready { preview, .. } = preview_with(&driver, URL, DAY, None, true)? else {
        panic!("expected preview");
    };
    assert_eq!(reads.get(), 2);
    assert_eq!(preview.account, "测试用户");
    assert!(!preview.plan.account_unavailable);
    assert_eq!(preview.plan.account_hash, account_digest("测试用户"));
    assert!(b.phases.borrow().is_empty());
    Ok(())
}

#[test]
fn account_wait_is_bounded_and_only_for_loading() -> Result<()> {
    let b = Browser::new();
    b.state.borrow_mut()["account"] = json!("");
    b.state.borrow_mut()["accountUnavailable"] = json!(true);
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
    assert!(page.read(true)?.account_unavailable);
    assert_eq!(reads.replace(0), 6);
    assert!(page.read(false)?.account_unavailable);
    assert_eq!(reads.replace(0), 1);
    b.state.borrow_mut()["blocked"] = json!("READ_ONLY");
    assert_eq!(page.read(true)?.blocked.as_deref(), Some("READ_ONLY"));
    assert_eq!(reads.get(), 1);
    Ok(())
}
