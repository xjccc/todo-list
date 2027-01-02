//! Exercise both sides of the approval boundary with the real queue and a
//! synthetic desktop. No window, OS permission or user data is required.
use super::*;
use crate::{automation_language, automation_plan::Rule, storage::Store};
use std::path::Path;

fn show_page(d: &mut Fixture, document: &str, id_kind: &str, snapshot: &str, loading: bool) {
    let mut children = vec![
        json!({"role":"toolbar","children":[
            {"role":"button","name":"刷新",
             "states":if loading {vec!["disabled"]} else {vec![]},
             "available_actions":["Click"],"ref_id":format!("@{snapshot}:e1")}
        ]}),
        json!({"role":document,"name":"本地验收页","children":[
            {"role":"textfield","name":"待办验收框","available_actions":["SetValue"],
             "native_id":{"kind":id_kind,"value":"entry"},"ref_id":format!("@{snapshot}:e2")},
            {"role":"button","name":"核对验收码","available_actions":["Click"],
             "native_id":{"kind":id_kind,"value":"check"},"ref_id":format!("@{snapshot}:e3")}
        ]}),
    ];
    if loading {
        children.push(json!({"role":"tooltip","name":"停止加载"}));
        children.push(json!({"role":"progressbar","name":"正在同步"}));
    }
    d.snapshot["snapshot_id"] = json!(snapshot);
    d.snapshot["tree"]["children"] = json!(children);
}

#[test]
fn web_form_approvals_survive_unrelated_toolbar_updates_and_use_fresh_refs_once() -> Result<()> {
    const NOW: &str = "2026-12-28 10:00";
    for (app, document, id_kind) in [
        ("浏览器", "webarea", "ax_dom_identifier"),
        ("Viewer.exe", "document", "automation_id"),
    ] {
        let mut d = Fixture::new(app);
        let draft = automation_language::parse(&format!(
            "在「{app}」的「#entry」填入「TL-080」，点击「#check」"
        ))?;
        let rule = Rule {
            id: "flow".into(),
            task_id: "case".into(),
            name: draft.name,
            enabled: true,
            background_only: false,
            trigger: draft.trigger,
            offset_minutes: draft.offset_minutes,
            workitem_id: String::new(),
            require_status: String::new(),
            steps: draft.steps,
        };
        let probes: Vec<_> = rule
            .steps
            .iter()
            .map(|s| probe(&s.app, s.kind, &s.target))
            .collect();
        show_page(&mut d, document, id_kind, "s00", false);
        let reports = preflight::check(&d, &probes);
        assert_eq!(reports.len(), 2);
        assert!(reports.iter().all(|r| r.ready));
        assert!(d.writes.borrow().is_empty());

        let mut store = Store::open(Path::new(":memory:"))?;
        let create = serde_json::from_value(json!({
            "type":"createBatch","items":[{"id":"case","title":"本地验收","dueDate":null}]
        }))
        .unwrap();
        store.apply("add", &NOW[..10], &create)?;
        store.change_rule(None, Some(&rule), "")?;
        store.queue_checked(&rule.id, &rule)?;
        for index in 0..2 {
            let queued = store.next_work()?.unwrap();
            assert_eq!(queued.run.step_index, index);
            show_page(&mut d, document, id_kind, &format!("s{index}1"), false);
            let text = queued.step().render(&queued.task, None, &queued.previous)?;
            let detail = |stamp: &str| {
                format!(
                    "{} · 第 {}/2 步\n{stamp}\n{}",
                    queued.task.title,
                    index + 1,
                    queued.step().describe(&text)
                )
            };
            let preview = detail(&locate(&d, queued.step())?.0);
            assert!(!store.authorize(&queued, &preview, NOW)?);
            assert!(store.next_work()?.is_none());
            store.decide(queued.run.id, true)?;
            assert!(store.decide(queued.run.id, true).is_err());

            let approved = store.next_work()?.unwrap();
            assert_eq!(approved.run.detail, preview);
            let step = approved.step();
            show_page(&mut d, document, id_kind, &format!("s{index}2"), true);
            let current = locate(&d, step)?.0;
            assert!(
                store.authorize(&approved, &detail(&current), NOW)?,
                "{app}, {index}"
            );
            assert!(!store.authorize(&approved, &detail(&current), NOW)?);
            assert_eq!(d.writes.borrow().len(), index);

            show_page(&mut d, document, id_kind, &format!("s{index}3"), false);
            dispatch(&d, step, &text, &current).unwrap();
            store.succeed(&approved, "已核对")?;
        }
        assert!(store.next_work()?.is_none());

        // The same target never grants permission to use a different payload.
        store.queue_checked(&rule.id, &rule)?;
        let queued = store.next_work()?.unwrap();
        let stamp = locate(&d, queued.step())?.0;
        let detail = format!(
            "本地验收 · 第 1/2 步\n{stamp}\n{}",
            queued.step().describe("TL-080")
        );
        assert!(!store.authorize(&queued, &detail, NOW)?);
        store.decide(queued.run.id, true)?;
        let approved = store.next_work()?.unwrap();
        assert!(!store.authorize(&approved, &format!("{detail} \n"), NOW)?);
        let failed = store.automations()?.runs.remove(0);
        assert_eq!(failed.status, "failed");
        assert!(failed.detail.contains("操作内容已变化"));
        assert!(store.next_work()?.is_none());
        assert_eq!(
            &*d.writes.borrow(),
            &[
                (
                    vec!["set-value".into(), "@s03:e2".into(), "--stdin".into()],
                    Some("TL-080".into())
                ),
                (vec!["click".into(), "@s13:e3".into()], None),
            ]
        );
    }
    Ok(())
}

#[test]
fn passive_chrome_never_breaks_an_approval_or_exempts_real_changes() {
    for (app, document, identifier) in [
        ("应用", "webarea", "ax_dom_identifier"),
        ("Test.exe", "document", "automation_id"),
    ] {
        let mut fixture = Fixture::new(app);
        for (kind, target) in [(Kind::AppFill, "#entry"), (Kind::AppClick, "#check")] {
            let step = fixture.step(kind, target);
            show_page(&mut fixture, document, identifier, "s01", false);
            let initial = locate(&fixture, &step).unwrap().0;
            let nodes = fixture.snapshot["tree"]["children"].clone();
            for passive in [
                json!({"role":"group"}),
                json!({"role":"scrollbar","states":["disabled"]}),
                json!({"role":"separator","available_actions":["RightClick"]}),
                json!({"role":"tooltip","name":"临时提示","available_actions":["ScrollTo"]}),
                json!({"role":"helptag","available_actions":["RightClick","SetFocus"]}),
                json!({"role":"group","children":[{"role":"progressbar","name":"50%","available_actions":["SetFocus"]}]}),
            ] {
                fixture.snapshot["tree"]["children"] = json!([
                    nodes[0],passive,{"role":"group","available_actions":["ScrollTo"],"children":[nodes[1]]}
                ]);
                assert_eq!(initial, locate(&fixture, &step).unwrap().0, "{passive}");
            }
            for protected in [
                json!({"role":"tooltip","states":["selected"]}),
                json!({"role":"progressbar","ref_id":"@s01:e6"}),
                json!({"role":"tooltip","available_actions":["Click"]}),
                json!({"role":"group","states":["modal"]}),
                json!({"role":"group","name":"本人"}),
                json!({"role":"group","description":"收件人"}),
                json!({"role":"group","value":"重要内容"}),
                json!({"role":"group","hint":"标签页"}),
                json!({"role":"group","subrole":"AXTabButton"}),
                json!({"role":"group","native_id":{"kind":identifier,"value":"me"}}),
                json!({"role":"group","available_actions":["SetValue"]}),
                json!({"role":"scrollbar","available_actions":["Scroll"]}),
                json!({"role":"separator","name":"工作空间"}),
                json!({"role":"group","children":[{"role":"tab","states":["selected"]}]}),
                json!({"role":"group","children":[{"role":"status","name":"接收人"}]}),
                json!({"role":"group","children":[nodes[1]["children"][0].clone()]}),
            ] {
                fixture.snapshot["tree"]["children"] = json!([nodes[0], protected, nodes[1]]);
                assert!(
                    dispatch(&fixture, &step, "TL-080", &initial).is_err(),
                    "{protected}"
                );
            }
            // Identical presentation changes inside the document stay bound.
            fixture.snapshot["tree"]["children"] = nodes;
            fixture.snapshot["tree"]["children"][1]["children"]
                .as_array_mut()
                .unwrap()
                .push(json!({"role":"group"}));
            let changed = locate(&fixture, &step).unwrap().0;
            assert!(change_reason(&initial, &changed).contains("DOCUMENT_CHANGED"));
        }
        assert!(fixture.writes.borrow().is_empty());
    }
}

#[test]
fn rejected_cards_report_the_boundary_and_only_redacted_change_categories() {
    let mut d = Fixture::new("Browser");
    let step = d.step(Kind::AppFill, "#entry");
    show_page(&mut d, "webarea", "ax_dom_identifier", "s123", false);
    d.snapshot["tree"]["children"][0]["children"][0]["name"] = json!("private-toolbar");
    let children = d.snapshot["tree"]["children"].as_array_mut().unwrap();
    children.push(json!({"role":"statictext","name":"private-recipient","states":[]}));
    children.push(json!({"role":"tab","name":"private-tab","states":["selected"]}));
    let original = d.snapshot.clone();
    let before = locate(&d, &step).unwrap().0;
    for (path, replacement, clue) in [
        (
            "/0/children/0/name",
            json!("other-account"),
            "工具栏控件的名称或标识",
        ),
        (
            "/0/children/0/states",
            json!(["expanded"]),
            "工具栏控件的状态",
        ),
        ("/2/name", json!("other-person"), "文档外的名称或标识"),
        ("/2/role", json!("status"), "文档外的控件结构"),
        ("/2/states", json!(["disabled"]), "控件状态或操作能力"),
        ("/3/states", json!([]), "选中项"),
        ("/3/states", json!(["modal"]), "对话框或弹层"),
    ] {
        d.snapshot = original.clone();
        *d.snapshot["tree"]["children"].pointer_mut(path).unwrap() = replacement;
        let after = locate(&d, &step).unwrap().0;
        let Err(DispatchError::Blocked(at_send)) = dispatch(&d, &step, "TL-080", &before) else {
            panic!("stale control was not blocked");
        };
        for (message, phase) in [
            (recheck_reason(&before, &after), "重新核对"),
            (change_reason(&before, &after), "确认后复核"),
            (at_send, "发送指令前"),
        ] {
            assert!(
                message.contains(clue) && message.contains(phase),
                "{message}"
            );
            assert!(message.contains("OUTER_CONTEXT_CHANGED"));
            assert!(!message.contains("private") && !message.contains("other-"));
        }
    }
    let (prefix, rest) = before.split_once(".v2.").unwrap();
    let legacy = format!("{prefix} {}", rest.split_once(' ').unwrap().1);
    assert!(recheck_reason(&legacy, &before).contains("APPROVAL_EXPIRED"));
    let different = format!("changed {before}\nother input method");
    assert!(recheck_reason(&legacy, &different).contains("APPROVAL_EXPIRED"));
    let window = "\n窗口与控件校验码 owner context -";
    let changed = window.replace("context", "changed");
    assert!(recheck_reason(window, &changed).contains("WINDOW_CONTEXT_CHANGED"));
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn offscreen_scroll_target_and_its_parent_remain_bound_to_the_approval() {
    let mut d = Fixture::new("应用");
    let step = d.step(Kind::AppScrollTo, "详情");
    d.snapshot["tree"]["children"] = json!([{
        "role":"group","name":"某个条目","states":["offscreen"],"children":[{
            "role":"button","name":"详情","ref_id":"@s123:e1","states":["offscreen"],
            "available_actions":["ScrollTo"],"native_id":{"kind":"ax_identifier","value":"details"}
        }]
    }]);
    let original = locate(&d, &step).unwrap().0;
    for path in ["/name", "/children/0/native_id/value"] {
        let mut changed = d.snapshot.clone();
        *changed["tree"]["children"][0].pointer_mut(path).unwrap() = json!("new");
        std::mem::swap(&mut changed, &mut d.snapshot);
        assert_ne!(original, locate(&d, &step).unwrap().0);
        d.snapshot = changed;
    }
    d.snapshot["tree"]["children"][0]["states"] = json!(["hidden", "offscreen"]);
    assert!(locate(&d, &step).is_err());
}

struct BackgroundDesktop {
    app: Fixture,
    active_at: usize,
    reads: std::cell::Cell<usize>,
}

impl BackgroundDesktop {
    fn new(app: &str, active_at: usize) -> Self {
        let mut app = Fixture::new(app);
        app.snapshot["tree"]["children"][1]["value"] = json!("");
        Self {
            app,
            active_at,
            reads: std::cell::Cell::new(0),
        }
    }
}

impl Driver for BackgroundDesktop {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> native::Reply<T> {
        if let [
            "wait",
            "--element",
            reference,
            "--predicate",
            "value",
            "--value",
            "",
            "--timeout",
            "1500",
        ] = args
        {
            assert!(input.is_none());
            let value = self.app.snapshot["tree"]["children"][1]["value"].as_str();
            let blank = value == Some("");
            let response = json!({"found":blank, "ref":reference, "predicate":"value",
                "observed":{"matched":blank,"value_present":value.is_some(),
                "value_chars":value.unwrap_or_default().chars().count(),"expected_chars":0}});
            return Ok(serde_json::from_value(response).unwrap());
        }
        if args != ["list-windows"] {
            return self.app.invoke(args, input);
        }
        self.reads.set(self.reads.get() + 1);
        let active = self.reads.get() >= self.active_at;
        let mut target = self.app.windows[0].clone();
        target["is_focused"] = json!(active);
        let windows = json!([target, {
            "id":"w-42", "pid":13, "process_instance":"editor", "is_focused":!active
        }]);
        Ok(serde_json::from_value(windows).unwrap())
    }
}

#[test]
fn background_only_checks_the_native_window_immediately_before_and_after_writing() -> Result<()> {
    for app in ["笔记", "Editor.exe"] {
        for active_at in 1..=4 {
            let d = BackgroundDesktop::new(app, active_at);
            let step = d.app.step(Kind::AppFill, "标题");
            let preview = prepare_scope(&d, &step, "测试", 0, &[], None, true)?;
            let result = background::fill(&d, &step, "测试", &preview);
            match active_at {
                1 | 2 => assert!(matches!(result, Err(DispatchError::Blocked(_)))),
                3 => assert!(matches!(result, Err(DispatchError::Uncertain(_)))),
                _ => assert!(matches!(result, Ok(Outcome::Done(_)))),
            }
            assert_eq!(d.app.writes.borrow().len(), usize::from(active_at > 2));
            assert!(
                d.app
                    .commands
                    .borrow()
                    .iter()
                    .flatten()
                    .all(|arg| !matches!(arg.as_str(), "--headed" | "focus" | "click"))
            );
        }
    }
    Ok(())
}

#[test]
fn background_set_value_only_fills_a_proven_empty_field_even_after_approval() -> Result<()> {
    for app in ["笔记", "Editor.exe"] {
        for value in [json!("用户新写的内容"), json!(" "), Value::Null] {
            let mut d = BackgroundDesktop::new(app, usize::MAX);
            let step = d.app.step(Kind::AppFill, "标题");
            let preview = prepare_scope(&d, &step, "测试", 0, &[], None, true)?;
            assert_eq!(preview.fill, Some(FillMethod::Replace));
            assert!(!preview.foreground_available);
            d.app.snapshot["tree"]["children"][1]["value"] = value;
            let refusal = prepare_scope(&d, &step, "测试", 0, &[], None, true);
            assert_eq!(refusal.err().as_deref(), Some(input::NOT_EMPTY));
            // A change after the last preview must be caught at the write boundary too.
            assert!(matches!(background::fill(&d, &step, "测试", &preview),
                Err(DispatchError::Blocked(reason)) if reason == input::NOT_EMPTY));
            assert!(d.app.writes.borrow().is_empty());
            // Explicitly opting out of background-only still allows the reviewed replacement.
            let unrestricted = prepare_preview(&d, &step, "测试")?;
            assert_eq!(unrestricted.fill, Some(FillMethod::Replace));
            assert!(matches!(
                execute(&d, &step, "测试", &unrestricted, false),
                Ok(Outcome::Done(_))
            ));
            assert_eq!(d.app.writes.borrow().len(), 1);
        }
    }
    Ok(())
}
