use super::*;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::cell::RefCell;

// Fixtures mirror the v1.4.1 envelopes, including a native ID, states,
// optional session fields and the action's delivery disposition.
struct Fixture {
    status: Value,
    windows: Value,
    snapshot: Value,
    delivery: &'static str,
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
            windows: json!([{
                "id":"w-41","app_name":app, "title":"private document", "pid":2147483646,
                "process_instance":"instance-a","is_focused":false,"accessible":true,"visible":true
            }]),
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
            delivery: "delivered_verified",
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
    fn call<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Result<T> {
        let data = match args[0] {
            "status" => self.status.clone(),
            "list-windows" => self.windows.clone(),
            "snapshot" => {
                assert_eq!(args[1], "--app");
                assert_eq!(args[2], self.windows[0]["app_name"].as_str().unwrap());
                assert_eq!(&args[3..5], &["--window-id", "w-41"]);
                self.snapshot.clone()
            }
            "click" | "set-value" => {
                self.writes.borrow_mut().push((
                    args.iter().map(|s| s.to_string()).collect(),
                    input.map(str::to_string),
                ));
                json!({"action":args[0],"disposition":{"delivery":self.delivery,"retry":"unsafe"}})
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
        assert_eq!(applications(&d).unwrap(), [app]);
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
    assert!(dispatch(&d, &click, "", &preview).is_err());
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
    let picker = inspect(&d, &step.app, step.kind).unwrap();
    assert_eq!(picker.entries.keys().collect::<Vec<_>>(), ["标题"]);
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
    assert!(!message.contains("private"));
    let denied =
        br#"{"version":"2.7","ok":false,"command":"click","error":{"code":"POLICY_DENIED"}}"#;
    assert!(
        native::decode::<Receipt>("click", false, denied)
            .err()
            .unwrap()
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
    let mut detail = dispatch(&d, &step, "", &preview).unwrap_err();
    assert!(permission_failure(&mut detail));
    assert!(detail.contains("窗口"));
    assert!(d.writes.borrow().is_empty());
    d.windows[0]["minimized"] = json!(true);
    let mut detail = dispatch(&d, &step, "", &preview).unwrap_err();
    assert!(!permission_failure(&mut detail));
}
