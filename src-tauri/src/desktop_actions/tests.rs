use super::*;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::cell::RefCell;

// Fixtures mirror the v1.4.1 envelopes, including a native ID, states,
// optional session fields and the action's delivery disposition.
struct Fixture {
    status: Value,
    apps: Value,
    windows: Value,
    snapshot: Value,
    deeper: Option<Value>,
    commands: RefCell<Vec<Vec<String>>>,
    live: Option<Value>,
    returned_action: Option<&'static str>,
    delivery: &'static str,
    retry: &'static str,
    writes: RefCell<Vec<(Vec<String>, Option<String>)>>,
}

impl Fixture {
    fn new(app: &str) -> Self {
        let mut status = json!({
            "version":"1.4.1", "state_root_privacy":{"ok":true},
            "permissions":{"accessibility":{"state":"granted"}}
        });
        if !app.ends_with(".exe") {
            status["session"] = json!({"state":"unlocked"});
        }
        Self {
            status,
            apps: json!({"apps":[{"name":app,"pid":2147483646,"process_instance":"instance-a"}]}),
            windows: json!([{
                "id":"w-41","app_name":app, "title":"private document", "pid":2147483646,
                "process_instance":"instance-a","is_focused":false,"accessible":true,"visible":true
            }]),
            deeper: None,
            commands: RefCell::default(),
            snapshot: json!({
                "app":app, "window":{"id":"w-41","title":"private document"},
                "snapshot_id":"s123", "complete":true, "tree":{
                    "role":"window", "children":[
                        {"role":"button", "name":"保存", "ref_id":"@s123:e1", "available_actions":["Click"]},
                        {"role":"textfield", "name":"标题", "ref_id":"@s123:e2", "available_actions":["SetValue"],
                         "value":"sensitive", "native_id":{"kind":"automation_id","value":"title"}},
                        {"role":"textfield", "name":"私密", "ref_id":"@s123:e3", "states":["secure"], "available_actions":["SetValue"]},
                        {"role":"statictext", "name":"草稿"}
                    ]
                }
            }),
            live: None,
            returned_action: None,
            delivery: "delivered_verified",
            retry: "unsafe",
            writes: RefCell::default(),
        }
    }

    fn step(&self, kind: Kind, name: &str) -> Step {
        serde_json::from_value(json!({
            "app":self.snapshot["app"],"target":name,"kind":kind,"confirm":true,
            "text":if kind==Kind::AppFill { "{{待办.标题}}" } else { "" }
        }))
        .unwrap()
    }
}

impl Driver for Fixture {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> native::Reply<T> {
        self.commands
            .borrow_mut()
            .push(args.iter().map(|v| v.to_string()).collect());
        let data = match args[0] {
            "status" => self.status.clone(),
            "list-apps" => self.apps.clone(),
            "list-windows" => self.windows.clone(),
            "snapshot" => {
                assert_eq!(args[1], "--app");
                assert!(!args[2].is_empty());
                assert_eq!(&args[3..5], &["--window-id", "w-41"]);
                assert_eq!(args[5], "--max-depth");
                match args[6] {
                    "32" => self.snapshot.clone(),
                    "48" => self.deeper.as_ref().unwrap_or(&self.snapshot).clone(),
                    other => panic!("unexpected depth {other}"),
                }
            }
            "wait" => {
                assert!(input.is_none());
                assert_eq!(args[1], "--element");
                assert_eq!(&args[3..6], &["--predicate", "actionable", "--action"]);
                assert!(matches!(args[6], "click" | "set-value" | "type" | "clear"));
                assert_eq!(&args[7..], &["--timeout", "2000"]);
                self.live.clone().unwrap_or_else(|| {
                    json!({
                        "found":true, "ref":args[2], "predicate":"actionable",
                        "observed":{"actionable":true}
                    })
                })
            }
            "click" | "set-value" => {
                self.writes.borrow_mut().push((
                    args.iter().map(|s| s.to_string()).collect(),
                    input.map(str::to_string),
                ));
                json!({"action":self.returned_action.unwrap_or(args[0]),"disposition":{"delivery":self.delivery,"retry":self.retry}})
            }
            command => panic!("unexpected command {command}"),
        };
        let output = json!({"version":"2.7", "command":args[0], "ok":true, "data":data});
        native::decode(args[0], true, &serde_json::to_vec(&output).unwrap())
    }
}

#[test]
fn fill_resolves_a_new_ref_and_pipes_only_rendered_text() {
    for app in ["写作", "Editor.exe"] {
        let mut d = Fixture::new(app);
        let step = d.step(Kind::AppFill, "标题");
        assert_eq!(discovery::applications(&d).unwrap()[0].identifier, app);
        let (description, _) = locate(&d, &step).unwrap();
        for hidden in ["sensitive", "private document", "@s123", "instance-a"] {
            assert!(!description.contains(hidden));
        }
        assert!(d.writes.borrow().is_empty());
        d.snapshot["snapshot_id"] = json!("s456");
        let field = &mut d.snapshot["tree"]["children"][1];
        field["ref_id"] = json!("@s456:e4");
        field["states"] = json!(["focused"]);
        let text = "--headed\n样例";
        dispatch(&d, &step, text, &description).unwrap();
        assert_eq!(
            &*d.writes.borrow(),
            &[(
                vec!["set-value".into(), "@s456:e4".into(), "--stdin".into()],
                Some(text.into())
            )]
        );
    }
}

#[test]
fn default_native_replacement_uses_only_the_bound_value_api() {
    for app in ["写作", "Editor.exe"] {
        let d = Fixture::new(app);
        let step = d.step(Kind::AppFill, "#title");
        let preview = prepare_preview(&d, &step, "正文").unwrap();
        assert_eq!(preview.fill, Some(FillMethod::Replace));
        assert!(matches!(
            execute(&d, &step, "正文", &preview, false),
            Ok(Outcome::Done(_))
        ));
        assert_eq!(
            &*d.writes.borrow(),
            &[(
                vec!["set-value".into(), "@s123:e2".into(), "--stdin".into()],
                Some("正文".into())
            )]
        );
        assert!(d.commands.borrow().iter().all(|args| {
            !args
                .iter()
                .any(|arg| matches!(arg.as_str(), "--headed" | "focus" | "focus-window"))
        }));
    }
}

#[test]
fn check_is_read_only_click_reports_delivery_and_unknown_is_not_retried() {
    let mut d = Fixture::new("写作");
    let check = d.step(Kind::AppCheck, "草稿");
    dispatch(&d, &check, "", &locate(&d, &check).unwrap().0).unwrap();
    assert!(d.writes.borrow().is_empty());
    let click = d.step(Kind::AppClick, "保存");
    let preview = locate(&d, &click).unwrap().0;
    d.delivery = "delivered_unverified";
    dispatch(&d, &click, "", &preview).unwrap();
    assert_eq!(
        d.writes.borrow()[0],
        (vec!["click".into(), "@s123:e1".into()], None)
    );
    d.delivery = "delivery_uncertain";
    assert!(matches!(
        dispatch(&d, &click, "", &preview),
        Err(DispatchError::Uncertain(_))
    ));
    assert_eq!(d.writes.borrow().len(), 2);
    let fill = d.step(Kind::AppFill, "标题");
    d.delivery = "delivered_unverified";
    assert!(dispatch(&d, &fill, "样例", &locate(&d, &fill).unwrap().0).is_err());
    assert_eq!(d.writes.borrow().len(), 3);
}

#[test]
fn refuses_other_windows_processes_permissions_and_partial_trees() {
    let d = Fixture::new("写作");
    let step = d.step(Kind::AppClick, "保存");
    let preview = locate(&d, &step).unwrap().0;
    for i in 0..11 {
        let mut d = Fixture::new("写作");
        match i {
            0 => d.windows[0]["pid"] = json!(std::process::id()),
            1 => d.windows[0]["minimized"] = json!(true),
            2 => d.windows[0]["process_instance"] = json!("new-process"),
            3 => d.windows = json!([d.windows[0], d.windows[0]]),
            4 => d.snapshot["complete"] = json!(false),
            5 => d.snapshot["window"]["id"] = json!("w-2"),
            6 => d.snapshot["app"] = json!("写作 Beta"),
            7 => d.status["permissions"]["accessibility"]["state"] = json!("denied"),
            8 => d.status["session"]["state"] = json!("screen_locked"),
            9 => d.snapshot["tree"]["children"][0]["native_id"] = json!({"value":"changed"}),
            _ => {
                d.snapshot["window"]["title"] = json!("other document");
                d.windows[0]["title"] = json!("other document");
            }
        }
        assert!(dispatch(&d, &step, "", &preview).is_err(), "case {i}");
        assert!(d.writes.borrow().is_empty());
    }
}

#[test]
fn picker_and_execution_reject_the_same_ineligible_controls() {
    let mut d = Fixture::new("Editor.exe");
    let step = d.step(Kind::AppFill, "标题");
    let picker = inspect(&d, &step.app, step.kind)
        .unwrap()
        .controls(step.kind);
    assert_eq!(
        picker.entries.keys().collect::<Vec<_>>(),
        ["#title", "标题"]
    );
    for state in ["secure", "offscreen", "hidden", "readonly", "disabled"] {
        d.snapshot["tree"]["children"][1]["states"] = json!([state]);
        assert!(locate(&d, &step).is_err());
    }
    let field = &mut d.snapshot["tree"]["children"][1];
    field["states"] = json!([]);
    field["ref_id"] = json!("@s999:e2");
    assert!(locate(&d, &step).is_err());
    let field = &d.snapshot["tree"]["children"][1];
    d.snapshot["tree"]["children"] = json!([field, field]);
    d.snapshot["tree"]["children"][0]["ref_id"] = json!("@s123:e1");
    d.snapshot["tree"]["children"][1]["ref_id"] = json!("@s123:e2");
    assert!(locate(&d, &step).is_err());
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn malformed_responses_are_rejected_without_exposing_output() {
    let raw = br#"{"version":"2.7","ok":false,"command":"click","error":{"code":"STALE_REF","message":"private content"}}"#;
    let message = native::decode::<Receipt>("click", false, raw)
        .err()
        .unwrap();
    assert!(!message.message().contains("private"));
    let denied =
        br#"{"version":"2.7","ok":false,"command":"click","error":{"code":"POLICY_DENIED"}}"#;
    assert!(
        native::decode::<Receipt>("click", false, denied)
            .err()
            .unwrap()
            .message()
            .contains("后台操作")
    );
    let ok = br#"{"version":"2.7","ok":true,"command":"status","data":{}}"#;
    assert!(native::decode::<Value>("click", true, ok).is_err());
    assert!(native::decode::<Value>("status", false, ok).is_err());
    assert!(native::decode::<Value>("status", true, b"{}").is_err());
}

#[test]
fn switched_document_or_selection_invalidates_approval_but_focus_and_hidden_content_do_not() {
    let mut d = Fixture::new("Editor.exe");
    let step = d.step(Kind::AppFill, "标题");
    let items = d.snapshot["tree"]["children"].as_array_mut().unwrap();
    items.push(json!({"role":"tab","name":"文档 A","states":["selected"]}));
    items.push(json!({"role":"tab","name":"文档 B"}));
    let approved = locate(&d, &step).unwrap().0;

    d.windows[0]["is_focused"] = json!(true);
    let items = &mut d.snapshot["tree"]["children"];
    items[1]["states"] = json!(["focused"]);
    items[1]["value"] = json!("another value");
    items[2]["name"] = json!("other secure label");
    items
        .as_array_mut()
        .unwrap()
        .push(json!({"role":"button","name":"隐藏","states":["hidden"]}));
    assert_eq!(locate(&d, &step).unwrap().0, approved);

    d.snapshot["tree"]["children"][4]["states"] = json!([]);
    d.snapshot["tree"]["children"][5]["states"] = json!(["selected"]);
    assert!(dispatch(&d, &step, "样例", &approved).is_err());

    let updated = locate(&d, &step).unwrap().0;
    assert!(change_reason(&approved, &updated).contains("WINDOW_CONTEXT_CHANGED"));
    d.snapshot["tree"]["children"][3]["name"] = json!("已归档");
    assert!(dispatch(&d, &step, "样例", &updated).is_err());
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn a_granted_session_with_an_inaccessible_window_still_offers_recovery() {
    let mut d = Fixture::new("Safari");
    let step = d.step(Kind::AppClick, "保存");
    let preview = locate(&d, &step).unwrap().0;
    d.windows[0]["accessible"] = json!(false);
    let DispatchError::Blocked(mut detail) = dispatch(&d, &step, "", &preview).unwrap_err() else {
        panic!("no action should have been sent")
    };
    assert!(permission_failure(&mut detail));
    assert!(detail.contains("窗口"));
    assert!(d.writes.borrow().is_empty());
    d.windows[0]["minimized"] = json!(true);
    let DispatchError::Blocked(mut detail) = dispatch(&d, &step, "", &preview).unwrap_err() else {
        panic!("no action should have been sent")
    };
    assert!(!permission_failure(&mut detail));
}

fn probe(app: &str, kind: Kind, target: &str) -> Probe {
    Probe {
        app: app.into(),
        kind,
        target: target.into(),
    }
}

#[test]
fn scoped_window_joins_the_same_process_even_when_all_names_differ() {
    // The v1.4.1 CLI matches a verified executable alias, but its window
    // owner comes from CoreGraphics and its inventory name from NSWorkspace.
    for (query, display, owner, bundle) in [
        (
            "Safari",
            "Safari浏览器",
            "Safari浏览器",
            Some("com.apple.Safari"),
        ),
        ("studio", "绘图工作室", "工具窗口", Some("org.fixture.draw")),
        (
            "org.fixture.draw",
            "绘图工作室",
            "工具窗口",
            Some("org.fixture.draw"),
        ),
        ("EDITOR", "Editor.exe", "editor.exe", None),
    ] {
        let mut d = Fixture::new(owner);
        d.apps["apps"][0]["name"] = json!(display);
        d.apps["apps"][0]["bundle_id"] = json!(bundle);
        let mut step = d.step(Kind::AppFill, "标题");
        step.app = query.into();
        let preview = locate(&d, &step).unwrap().0;
        assert!(preview.contains(display));
        assert_eq!(
            d.commands
                .borrow()
                .iter()
                .map(|args| args[0].as_str())
                .collect::<Vec<_>>(),
            [
                "status",
                "list-apps",
                "list-windows",
                "snapshot",
                "list-windows"
            ]
        );
        for args in &d.commands.borrow()[1..] {
            assert_eq!(&args[1..3], &["--app", query]);
        }
        assert_eq!(
            discovery::applications(&d).unwrap()[0].identifier,
            bundle.unwrap_or(display)
        );
        dispatch(&d, &step, "test", &preview).unwrap();
        assert_eq!(d.writes.borrow().len(), 1);
        d.apps["apps"][0]["bundle_id"] = json!("org.other.new");
        assert!(dispatch(&d, &step, "test", &preview).is_err());
        assert_eq!(d.writes.borrow().len(), 1);
    }
}

#[test]
fn windows_must_match_process_lifetime_and_partial_names_are_suggestions_only() {
    let probe = probe("Notes", Kind::AppFill, "标题");
    for (key, value) in [
        ("pid", json!(44)),
        ("process_instance", json!("restarted")),
        ("process_instance", Value::Null),
    ] {
        let mut d = Fixture::new("Notes");
        d.apps["apps"][0][key] = value;
        assert!(discovery::applications(&d).unwrap().is_empty());
        assert!(!preflight::check(&d, std::slice::from_ref(&probe))[0].ready);
        assert!(!d.commands.borrow().iter().any(|a| a[0] == "snapshot"));
    }
    let mut d = Fixture::new("Notes Beta");
    d.windows = json!([]);
    let report = preflight::check(&d, std::slice::from_ref(&probe)).remove(0);
    assert!(!report.ready);
    assert_eq!(report.choices[0].identifier, "Notes Beta");
    d.apps["apps"][0]["name"] = json!("Notes");
    let report = preflight::check(&d, std::slice::from_ref(&probe)).remove(0);
    assert!(!report.ready && report.detail.contains("窗口") && report.choices.is_empty());
    d.apps = json!({"apps":[]});
    let report = preflight::check(&d, &[probe]).remove(0);
    assert!(!report.ready && report.detail == native::NO_APP);
    assert!(!d.commands.borrow().iter().any(|a| a[0] == "snapshot"));
}

#[test]
fn ambiguous_apps_require_explicit_identity_and_never_select_the_first_window() {
    let mut d = Fixture::new("记事");
    let mut app = d.apps["apps"][0].clone();
    app["pid"] = json!(41);
    app["bundle_id"] = json!("org.fixture.b");
    d.apps["apps"][0]["bundle_id"] = json!("org.fixture.a");
    d.apps["apps"].as_array_mut().unwrap().push(app);
    let mut w = d.windows[0].clone();
    w["pid"] = json!(41);
    w["id"] = json!("w-42");
    d.windows.as_array_mut().unwrap().push(w);
    let steps = [probe("记事", Kind::AppFill, "标题")];
    let report = preflight::check(&d, &steps).remove(0);
    assert!(!report.ready);
    assert_eq!(report.choices.len(), 2);
    assert_ne!(report.choices[0].identifier, report.choices[1].identifier);
    d.windows[1]["pid"] = d.windows[0]["pid"].clone();
    let report = preflight::check(&d, &steps).remove(0);
    assert!(!report.ready && report.choices.is_empty() && report.detail.contains("多个窗口"));
    assert!(!d.commands.borrow().iter().any(|a| a[0] == "snapshot"));
}

#[test]
fn localized_web_controls_use_one_read_only_capture_and_do_not_fall_back_to_toolbar() {
    let mut d = Fixture::new("Safari浏览器");
    let draft = crate::automation_language::parse(
        "在「Safari」的「待办验收框」填入「TL-080」，点击「核对验收码」",
    )
    .unwrap();
    let probes = draft
        .steps
        .iter()
        .map(|s| probe(&s.app, s.kind, &s.target))
        .collect::<Vec<_>>();
    let toolbar = json!({"name":"智能搜索栏","role":"textfield","available_actions":["SetValue"],"ref_id":"@s123:e1"});
    d.snapshot["tree"]["children"] = json!([toolbar]);
    let reports = preflight::check(&d, &probes);
    assert!(
        reports
            .iter()
            .all(|r| !r.ready && r.detail.contains("未读到页面"))
    );
    assert!(locate(&d, &draft.steps[0]).is_err());
    let page = json!({"role":"webarea","children":[
        {"role":"textfield","name":"待办验收框","ref_id":"@s123:e2","native_id":{"kind":"ax_dom_identifier","value":"entry"},"available_actions":["SetValue"],"value":"private content"},
        {"role":"button","name":"核对验收码","ref_id":"@s123:e3","native_id":{"kind":"ax_dom_identifier","value":"check"},"available_actions":["Click"]}
    ]});
    d.snapshot["tree"]["children"] = json!([toolbar, page]);
    d.commands.borrow_mut().clear();
    let reports = preflight::check(&d, &probes);
    assert!(reports.iter().all(|r| r.ready && r.app == "Safari浏览器"));
    let public = serde_json::to_string(&reports).unwrap();
    for term in ["@s123", "private", "TL-080", "智能搜索栏", "instance-a"] {
        assert!(!public.contains(term));
    }
    assert_eq!(
        d.commands
            .borrow()
            .iter()
            .filter(|a| a[0] == "snapshot")
            .count(),
        1
    );
    assert_eq!(locate(&d, &draft.steps[0]).unwrap().1.reference, "@s123:e2");
    let field = &mut d.snapshot["tree"]["children"][1]["children"][0];
    field["name"] = Value::Null;
    assert!(!preflight::check(&d, &probes)[0].ready);
    let selectors = [
        probe("Safari", Kind::AppFill, "#entry"),
        probe("Safari", Kind::AppClick, "#check"),
    ];
    assert!(preflight::check(&d, &selectors).iter().all(|r| r.ready));
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn native_identifiers_do_not_override_visibility_capability_or_ambiguity() {
    let mut d = Fixture::new("forms.exe");
    let probes = [probe("forms", Kind::AppFill, "#title")];
    let field = d.snapshot["tree"]["children"][1].clone();
    let doc = json!({"role":"document","children":[field]});
    for state in ["readonly", "disabled", "offscreen", "hidden", "secure"] {
        d.snapshot["tree"]["children"] = json!([doc]);
        d.snapshot["tree"]["children"][0]["children"][0]["states"] = json!([state]);
        let report = preflight::check(&d, &probes).remove(0);
        assert!(!report.ready);
        if state == "offscreen" {
            assert!(report.detail.contains("滚动"));
        }
        if state == "readonly" {
            assert!(report.detail.contains("只读"));
        }
    }
    d.snapshot["tree"]["children"] = json!([field, field]);
    assert!(!preflight::check(&d, &probes)[0].ready);
    d.snapshot["tree"]["children"] = json!([field]);
    d.snapshot["tree"]["children"][0]["available_actions"] = json!(["TypeText"]);
    // A snapshot alone cannot authorize live insertion into this control.
    d.live = Some(
        json!({"found":false,"ref":"@s123:e2","predicate":"actionable",
        "observed":{"actionable":false}}),
    );
    assert!(!preflight::check(&d, &probes)[0].ready);
    assert!(
        d.commands
            .borrow()
            .iter()
            .any(|args| args[0] == "wait" && args[6] == "type")
    );
    d.live = None;
    d.snapshot["tree"]["children"][0] = field;
    d.snapshot["tree"]["children"][0]["native_id"]["kind"] = json!("runtime_id");
    assert!(!preflight::check(&d, &probes)[0].ready);
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn depth_boundary_consumes_only_fresh_refs_and_never_approves_a_partial_view() {
    let mut d = Fixture::new("文档");
    let step = d.step(Kind::AppClick, "保存");
    let mut deep = d.snapshot.clone();
    deep["snapshot_id"] = json!("s987");
    deep["tree"]["children"][0]["ref_id"] = json!("@s987:e8");
    d.deeper = Some(deep);
    d.snapshot["tree"]["children"][3]["children_count"] = json!(2);
    assert_eq!(locate(&d, &step).unwrap().1.reference, "@s987:e8");
    d.deeper = None;
    assert!(locate(&d, &step).is_err());
    d.snapshot["tree"]["children"][3]["children_count"] = json!(0);
    d.snapshot["tree"]["children"][3]["subtree_truncated"] = json!(true);
    assert!(locate(&d, &step).is_err());
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn preflight_bounds_privacy_and_permission_failures_are_checked_before_reading_windows() {
    assert!(
        serde_json::from_value::<Probe>(
            json!({"kind":"appFill","app":"App","target":"Input","text":"secret"})
        )
        .is_err()
    );
    for probes in [
        vec![],
        vec![probe("App", Kind::Webhook, "Input")],
        vec![probe("--invalid", Kind::AppFill, "Input")],
        vec![probe("App", Kind::AppFill, "")],
        (0..9)
            .map(|_| probe("App", Kind::AppFill, "Input"))
            .collect(),
    ] {
        assert!(preflight(probes).is_err());
    }
    let mut d = Fixture::new("Editor");
    d.status["permissions"]["accessibility"]["state"] = json!("denied");
    let reports = preflight::check(
        &d,
        &[
            probe("Editor", Kind::AppFill, "标题"),
            probe("Editor", Kind::AppClick, "保存"),
        ],
    );
    assert!(
        reports
            .iter()
            .all(|r| !r.ready && r.detail == native::PERMISSION)
    );
    assert_eq!(*d.commands.borrow(), [vec!["status"]]);
}

#[test]
fn a_later_missing_control_may_appear_after_a_confirmed_action_but_is_not_ready() {
    let d = Fixture::new("Editor.exe");
    let reports = preflight::check(
        &d,
        &[
            probe("Editor", Kind::AppFill, "下一页"),
            probe("Editor", Kind::AppClick, "保存"),
            probe("editor.exe", Kind::AppFill, "下一页"),
            probe("Editor", Kind::AppFill, "私密"),
        ],
    );
    assert!(!reports[0].deferred);
    assert!(reports[1].ready && !reports[1].deferred);
    assert!(!reports[2].ready && reports[2].deferred);
    assert!(!reports[3].ready && !reports[3].deferred);
    assert!(locate(&d, &d.step(Kind::AppFill, "下一页")).is_err());
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn an_identifier_never_matches_an_unrelated_field_named_like_a_selector() {
    let mut d = Fixture::new("Editor");
    let step = d.step(Kind::AppFill, "#title");
    let mut field = d.snapshot["tree"]["children"][1].clone();
    let mut other = field.clone();
    other["name"] = json!("#title");
    other["ref_id"] = json!("@s123:e9");
    other["native_id"]["value"] = json!("other");
    d.snapshot["tree"]["children"] = json!([other, field]);
    let (preview, control) = locate(&d, &step).unwrap();
    assert_eq!(control.reference, "@s123:e2");
    field["states"] = json!(["readonly"]);
    for children in [json!([other, field]), json!([other])] {
        d.snapshot["tree"]["children"] = children;
        assert!(locate(&d, &step).is_err());
        assert!(dispatch(&d, &step, "abc", &preview).is_err());
    }
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn approval_is_invalid_after_same_name_fields_exchange_write_capabilities() {
    let mut d = Fixture::new("Editor");
    let field = d.snapshot["tree"]["children"][1].clone();
    let mut other = field.clone();
    other["ref_id"] = json!("@s123:e9");
    for name in ["标题", "#title"] {
        let step = d.step(Kind::AppFill, name);
        d.snapshot["tree"]["children"] = json!([field, other]);
        d.snapshot["tree"]["children"][1]["available_actions"] = json!([]);
        let preview = locate(&d, &step).unwrap().0;
        d.snapshot["tree"]["children"][0]["available_actions"] = json!([]);
        d.snapshot["tree"]["children"][1]["available_actions"] = json!(["SetValue"]);
        assert!(matches!(
            dispatch(&d, &step, "abc", &preview),
            Err(DispatchError::Blocked(_))
        ));
    }
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn document_target_survives_only_unrelated_window_activity() {
    for (app, role, id) in [
        ("测试应用", "webarea", "ax_dom_identifier"),
        ("Sample.exe", "document", "automation_id"),
    ] {
        let mut d = Fixture::new(app);
        let step = d.step(Kind::AppFill, "#entry");
        let widgets = json!([
            {"role":"toolbar","children":[
                {"role":"button","name":"账户甲","native_id":{"kind":id,"value":"accountA"}},
                {"role":"tab","name":"工作区","states":["selected"]},
                {"role":"tab","name":"副本"}
            ]},
            {"role":"group","children":[
                {"role":"statictext","name":"收件人甲"},
                {"role":role,"name":"编辑器","children":[
                    {"role":"heading","name":"消息"},
                    {"role":"textfield","name":"正文","ref_id":"@s123:e1",
                     "native_id":{"kind":id,"value":"entry"},"available_actions":["SetValue"]}
                ]}
            ]}
        ]);
        d.snapshot["tree"]["children"] = widgets.clone();
        let approved = locate(&d, &step).unwrap().0;
        let siblings = &mut d.snapshot["tree"]["children"];
        siblings[0]["children"][0]["states"] = json!(["disabled"]);
        siblings
            .as_array_mut()
            .unwrap()
            .push(json!({"role":"tooltip","name":"返回"}));
        assert_eq!(locate(&d, &step).unwrap().0, approved);
        for changed in [
            ("/0/children/0/name", json!("账户乙")),
            ("/0/children/0/native_id/value", json!("accountB")),
            ("/0/children/1/states", json!([])),
            ("/0/children/1/name", json!("新标签页")),
            ("/1/children/0/name", json!("收件人乙")),
            ("/1/children/1/name", json!("新文档")),
            ("/1/children/1/children/0/name", json!("收款")),
            ("/1/children/1/children/1/name", json!("署名")),
        ] {
            let mut next = widgets.clone();
            *next.pointer_mut(changed.0).unwrap() = changed.1;
            d.snapshot["tree"]["children"] = next;
            let observed = locate(&d, &step).unwrap().0;
            let reason = change_reason(&approved, &observed);
            let expected = if changed.0.starts_with("/1/children/1/") {
                "DOCUMENT_CHANGED"
            } else {
                "OUTER_CONTEXT_CHANGED"
            };
            assert!(reason.contains(expected), "{reason}");
            assert!(
                dispatch(&d, &step, "TL-080", &approved).is_err(),
                "{}",
                changed.0
            );
        }
        for extra in [
            json!({"role":"status","name":"当前接收人乙"}),
            json!({"role":"dialog","name":"核对身份"}),
            json!({"role":"group","states":["modal"]}),
            json!({"role":"radiobutton","states":["selected"]}),
            widgets[1]["children"][1]["children"][1].clone(),
        ] {
            let mut next = widgets.clone();
            next[0]["children"].as_array_mut().unwrap().push(extra);
            d.snapshot["tree"]["children"] = next;
            assert!(dispatch(&d, &step, "TL-080", &approved).is_err());
        }
        assert!(d.writes.borrow().is_empty());
    }
}

#[test]
fn ambiguous_document_or_native_target_keeps_strict_window_binding() {
    let mut d = Fixture::new("Editor");
    let step = d.step(Kind::AppFill, "#title");
    let field = d.snapshot["tree"]["children"][1].clone();
    for mut contents in [
        json!([field, {"role":"document"}]),
        json!([{"role":"document","children":[field]}, {"role":"document"}]),
    ] {
        contents
            .as_array_mut()
            .unwrap()
            .push(json!({"role":"toolbar","children":[{"role":"button","name":"One"}]}));
        d.snapshot["tree"]["children"] = contents;
        let approved = locate(&d, &step).unwrap().0;
        d.snapshot["tree"]["children"][2]["children"][0]["name"] = json!("Two");
        assert!(dispatch(&d, &step, "TL-080", &approved).is_err());
    }
    assert!(d.writes.borrow().is_empty());
}

#[path = "approval_tests.rs"]
mod approval_tests;

#[test]
fn rejected_desktop_approval_reports_scope_without_echoing_a_snapshot() {
    let mut d = Fixture::new("Editor");
    let step = d.step(Kind::AppFill, "#title");
    let old = locate(&d, &step).unwrap().0;
    let before_upgrade = format!("{}\n窗口与控件校验码 abcd", old.lines().next().unwrap());
    assert!(change_reason(&before_upgrade, &old).contains("旧版"));
    d.windows[0]["title"] = json!("private document B");
    d.snapshot["window"]["title"] = json!("private document B");
    let updated = locate(&d, &step).unwrap().0;
    let reason = change_reason(&old, &updated);
    assert!(
        reason.contains("应用或窗口")
            && reason.contains("WINDOW_CHANGED")
            && !reason.contains("private")
    );
    assert!(change_reason(&format!("{old}\nA"), &format!("{updated}\nB")).contains("操作内容"));
    assert!(
        matches!(dispatch(&d, &step, "TL-080", &old), Err(DispatchError::Blocked(detail)) if detail.contains("发送指令前") && detail.contains("WINDOW_CHANGED"))
    );
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn preflight_checks_live_background_capability_of_each_ref_without_sending_text() {
    let mut d = Fixture::new("Writer");
    let plan = [
        probe("Writer", Kind::AppFill, "#title"),
        probe("Writer", Kind::AppClick, "保存"),
        probe("Writer", Kind::AppCheck, "草稿"),
    ];
    assert!(
        preflight::check(&d, &plan)
            .iter()
            .all(|report| report.ready)
    );
    assert_eq!(
        d.commands
            .borrow()
            .iter()
            .filter(|args| args[0] == "wait")
            .map(|args| (args[2].as_str(), args[6].as_str()))
            .collect::<Vec<_>>(),
        [("@s123:e2", "set-value"), ("@s123:e1", "click")]
    );
    for report in [
        json!({"found":true,"ref":"@s123:e2","predicate":"actionable","observed":{"actionable":false}}),
        json!({"found":true,"ref":"@s123:e1","predicate":"actionable","observed":{"actionable":true}}),
        json!({"found":true,"ref":"@s123:e2","predicate":"visible","observed":{"actionable":true}}),
        json!({"found":false,"ref":"@s123:e2","predicate":"actionable","observed":{"actionable":true}}),
        json!({"found":true,"ref":"@s123:e2","predicate":"actionable","observed":{}}),
    ] {
        d.live = Some(report);
        let result = preflight::check(&d, &plan[..1]).remove(0);
        assert!(!result.ready && !result.deferred && !result.detail.is_empty());
    }
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn distinguishes_a_refused_action_from_an_uncertain_write_without_echoing_app_data() {
    for command in ["set-value", "click"] {
        for (code, kind, delivery, retry, blocked, label) in [
            (
                "ACTION_FAILED",
                "live_read_incomplete",
                "not_delivered",
                "safe",
                true,
                "实时状态",
            ),
            (
                "APP_UNRESPONSIVE",
                "live_identity_evidence",
                "not_delivered",
                "safe",
                true,
                "控件身份",
            ),
            (
                "ACTION_FAILED",
                "target_disabled_app_inactive",
                "not_delivered",
                "safe",
                true,
                "后台",
            ),
            (
                "ACTION_FAILED",
                "post_action_verification",
                "delivered_unverified",
                "unsafe",
                false,
                "回读",
            ),
            (
                "SNAPSHOT_NOT_FOUND",
                "",
                "not_delivered",
                "safe",
                true,
                "快照",
            ),
            (
                "INVALID_ARGS",
                "",
                "not_delivered",
                "safe",
                true,
                "控件参数",
            ),
            (
                "ACTION_FAILED",
                "private-kind",
                "delivery_uncertain",
                "unsafe",
                false,
                "ACTION_FAILED",
            ),
            (
                "ACTION_FAILED",
                "",
                "not_delivered",
                "unsafe",
                false,
                "无法确定",
            ),
            (
                "ACTION_FAILED",
                "post_action_verification",
                "not_delivered",
                "safe",
                false,
                "无法确定",
            ),
            (
                "private-code",
                "private-kind",
                "unknown",
                "unknown",
                false,
                "无法确定",
            ),
        ] {
            let error = json!({"version":"2.7","command":command,"ok":false,"error":{
                "code":code,"message":"private text","platform_detail":"private info",
                "disposition":{"delivery":delivery,"retry":retry},
                "details":{"kind":kind,"value":"private value"}
            }});
            let bytes = serde_json::to_vec(&error).unwrap();
            let result = native::decode::<Receipt>(command, false, &bytes)
                .err()
                .unwrap();
            assert_eq!(matches!(result, DispatchError::Blocked(_)), blocked);
            let reason = result.message();
            assert!(
                reason.contains(label) && !reason.contains("private"),
                "{reason}"
            );
            assert!(matches!(
                native::decode::<Receipt>(command, true, &bytes),
                Err(DispatchError::Uncertain(_))
            ));
        }
    }
}

#[test]
fn contradictory_success_never_confirms_a_write() {
    let mut d = Fixture::new("Editor");
    d.retry = "safe";
    for (kind, target) in [(Kind::AppFill, "标题"), (Kind::AppClick, "保存")] {
        let step = d.step(kind, target);
        let preview = locate(&d, &step).unwrap().0;
        assert!(matches!(
            dispatch(&d, &step, "样例", &preview),
            Err(DispatchError::Uncertain(_))
        ));
    }
    d.retry = "unsafe";
    d.returned_action = Some("click");
    let fill = d.step(Kind::AppFill, "标题");
    assert!(matches!(
        dispatch(&d, &fill, "样例", &locate(&d, &fill).unwrap().0),
        Err(DispatchError::Uncertain(reason)) if reason.contains("不符")
    ));
    assert_eq!(d.writes.borrow().len(), 3);
}

#[test]
fn wait_timeout_reports_only_the_known_failed_check_and_ax_names_stay_private() {
    let wait = br#"{"version":"2.7","command":"wait","ok":false,"error":{
        "code":"TIMEOUT","details":{"kind":"wait_timeout","last_observed":{"checks":[
            {"check":"visible","status":"pass"},
            {"check":"editable","status":"fail","reason":"private"}
        ]}}
    }}"#;
    let detail = native::decode::<Value>("wait", false, wait)
        .unwrap_err()
        .message();
    assert!(detail.contains("不可编辑") && !detail.contains("private"));

    let stale = br#"{"version":"2.7","command":"set-value","ok":false,"error":{
        "code":"STALE_REF","details":{"ax_error":"kAXErrorInvalidUIElement"},
        "disposition":{"delivery":"not_delivered","retry":"safe"}
    }}"#;
    assert!(matches!(
        native::decode::<Value>("set-value", false, stale),
        Err(DispatchError::Blocked(reason)) if reason.contains("已变化") && !reason.contains("kAX")
    ));
}

#[test]
fn action_timeout_only_exposes_known_checks_and_never_overrules_dispatch() {
    let mut response = json!({"version":"2.7","command":"click","ok":false,"error":{
        "code":"TIMEOUT","disposition":{"delivery":"not_delivered","retry":"safe"},
        "details":{"kind":"actionability_timeout","last_report":{"report":{"checks":[
            {"check":"enabled","status":"fail","reason":"private"}
        ]}}}
    }});
    let failure = |reply: &Value| {
        native::decode::<Value>("click", false, &serde_json::to_vec(reply).unwrap()).unwrap_err()
    };
    assert!(matches!(failure(&response),
        DispatchError::Blocked(reason) if reason.contains("未启用") && !reason.contains("private")));
    response["error"]["details"]["physical_delivery_started"] = json!(true);
    assert!(matches!(failure(&response), DispatchError::Uncertain(_)));
}

#[path = "foreground_tests.rs"]
mod foreground_tests;

#[path = "input_tests.rs"]
mod input_tests;

#[path = "state_tests.rs"]
mod state_tests;

#[path = "focused_value_tests.rs"]
mod focused_value_tests;

#[path = "flow_tests.rs"]
mod flow_tests;

#[test]
fn suggestions_never_resolve_implicitly_or_expose_private_duplicate_or_hidden_targets() {
    let mut d = Fixture::new("测试");
    let button = |name: &str, id: u32| {
        json!({"role":"button","name":name,
        "available_actions":["Click"],"ref_id":format!("@s123:e{id}")})
    };
    let mut secure = button("核对密码", 4);
    secure["states"] = json!(["secure"]);
    let mut hidden = button("核对隐藏", 5);
    hidden["states"] = json!(["hidden"]);
    d.snapshot["tree"]["children"] = json!([button("核对工具栏",6),{"role":"webarea","children":[
        button("核对验收码",1),button("核对重复",2),button("核对重复",3),secure,hidden,
        button("核对内容",7),button("查看",8)
    ]}]);
    let report = preflight::check(&d, &[probe("测试", Kind::AppClick, "核对按钮")]).remove(0);
    assert!(!report.ready && !report.deferred);
    assert_eq!(report.targets, ["核对内容", "核对验收码"]);
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn a_small_untranslated_button_set_is_a_choice_not_an_implicit_execution() {
    let mut d = Fixture::new("应用");
    let mut controls = vec![
        json!({"role":"button","ref_id":"@s123:e1","native_id":{"kind":"ax_dom_identifier","value":"check"},"available_actions":["Click"]}),
    ];
    for n in 1..=5 {
        d.snapshot["tree"]["children"] = json!([{"role":"webarea","children":controls}]);
        let result = preflight::check(&d, &[probe("应用", Kind::AppClick, "核对")]).remove(0);
        assert!(!result.ready && !result.deferred && d.writes.borrow().is_empty());
        if n <= 4 {
            assert_eq!(result.targets.len(), n);
            assert!(result.targets.contains(&"#check".to_string()));
        } else {
            assert!(result.targets.is_empty());
        }
        controls.push(json!({"role":"button","name":format!("Test{n}"),"ref_id":format!("@s123:e{}",n+1),
            "native_id":{"kind":"ax_dom_identifier","value":format!("btn{n}")},"available_actions":["Click"]}));
    }
}
