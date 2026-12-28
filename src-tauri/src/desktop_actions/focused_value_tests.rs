use super::*;
use std::cell::Cell;

const TEXT: &str = "TL-080";
struct WebField {
    app: Fixture,
    change: &'static str,
    focused: Cell<bool>,
    confirmed_focus: Cell<bool>,
    verified_original: Cell<bool>,
    sent: Cell<bool>,
}

impl WebField {
    fn new(change: &'static str) -> Self {
        let mut app = Fixture::new("测试工具");
        app.snapshot["tree"]["children"] = json!([{"role":"webarea","name":"文档","children":[
            {"role":"textfield","ref_id":"@s123:e2","native_id":{"kind":"ax_dom_identifier","value":"entry"},
            "available_actions":["TypeText","SetValue","SetFocus"]},
            {"role":"textfield","ref_id":"@s123:e3","name":"其他","available_actions":["SetFocus"]}
        ]}]);
        app.snapshot["tree"]["children"].as_array_mut().unwrap().push(json!({
            "role":"toolbar",
            "children":[
                {"role":"button","name":"上一页","available_actions":["Click"],"ref_id":"@s123:e8"},
                {"role":"button","name":"下一页","available_actions":["Click"],"ref_id":"@s123:e9"},
                {"role":"tab","name":"私人标签","states":["selected"]},
                {"role":"statictext","name":"私人账号"}
            ]
        }));
        Self {
            app,
            change,
            focused: Cell::new(false),
            confirmed_focus: Cell::new(false),
            verified_original: Cell::new(false),
            sent: Cell::new(false),
        }
    }

    fn receipt(&self, action: &str, label: &str) -> Value {
        json!({"action":action,"steps":[{"outcome":"succeeded","mechanism":"semantic_api","label":label}],
            "disposition":{"delivery":"delivered_verified","retry":"unsafe"}})
    }
}

impl Driver for WebField {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], text: Option<&str>) -> native::Reply<T> {
        assert!(!args.contains(&"--headed") && !args.contains(&TEXT));
        let focused = self.focused.get();
        if args[0] != "set-value" {
            assert!(text.is_none());
        }
        let value = match args[0] {
            "list-windows" if args.len() == 1 => {
                let stolen = focused && matches!(self.change, "front" | "front-layout")
                    || self.change == "layout-late-front" && self.verified_original.get();
                let mut result = json!([{"id":"w-56","pid":12,"process_instance":"current","is_focused":!stolen}]);
                if self.change != "missing" {
                    let mut window = self.app.windows[0].clone();
                    window["is_focused"] = json!(stolen);
                    result.as_array_mut().unwrap().push(window);
                }
                result
            }
            "snapshot" if focused => {
                let mut view = self.app.snapshot.clone();
                view["snapshot_id"] = json!("new");
                let page = &mut view["tree"]["children"][0];
                page["children"][0]["ref_id"] = json!("@new:e5");
                page["children"][1]["ref_id"] = json!("@new:e6");
                page["children"][0]["states"] = json!(["focused"]);
                match self.change {
                    "duplicate" => page["children"][1]["states"] = json!(["focused"]),
                    "page" => page["name"] = json!("另一个文档"),
                    "lost-value" => {
                        page["children"][0]["available_actions"] = json!(["TypeText", "SetFocus"])
                    }
                    _ => {}
                }
                let toolbar = &mut view["tree"]["children"][1];
                let items = toolbar["children"].as_array_mut().unwrap();
                items[0]["ref_id"] = json!("@new:e10");
                items[1]["ref_id"] = json!("@new:e11");
                if self.change.starts_with("layout") || self.change == "front-layout" {
                    match self.change {
                        "layout-account" => items[3]["name"] = json!("其他账号"),
                        "layout-tab" => items[2]["name"] = json!("其他标签"),
                        "layout-selection" => items[2]["states"] = json!([]),
                        "layout-label" => items[0]["name"] = json!("其他人"),
                        "layout-sheet" => items.push(json!({"role":"sheet"})),
                        "layout-recipient" => items.push(json!({"role":"statictext","name":"收件人"})),
                        "layout-action" => items.push(json!({"role":"button","name":"新操作","available_actions":["Click"]})),
                        "layout-id" => items.push(json!({"role":"image","native_id":{"kind":"ax_identifier","value":"sensitive"}})),
                        "layout-modal" => items.push(json!({"role":"group","states":["modal"]})),
                        "layout-state" => items[1]["states"] = json!(["checked"]),
                        "layout-reorder" => items.swap(0, 1),
                        _ => {}
                    }
                    let buttons: Vec<_> = items.drain(..2).collect();
                    items.insert(0, json!({"role":"group","children":buttons}));
                    items.push(json!({"role":"image"}));
                    if self.change == "layout-inside" {
                        view["tree"]["children"][0]["children"]
                            .as_array_mut()
                            .unwrap()
                            .push(json!({"role":"image"}));
                    }
                }
                view
            }
            "wait" if args[4] == "value" => {
                let empty = !(focused && self.change == "autofill"
                    || self.confirmed_focus.get() && self.change == "late");
                json!({"ref":args[2],"found":empty,"predicate":"value","observed":{
                    "matched":empty,"value_present":true,"value_chars":if empty{0}else{6},"expected_chars":0}})
            }
            "focus" => {
                assert_eq!(args, ["focus", "@s123:e2"]);
                assert!(!self.focused.replace(true));
                let mut receipt = self.receipt(
                    "focus",
                    if self.change == "wrong-focus" {
                        "other"
                    } else {
                        "AXFocused"
                    },
                );
                if matches!(self.change, "delayed" | "blur") {
                    receipt["disposition"]["delivery"] = json!("delivered_unverified");
                }
                receipt
            }
            "is" => {
                assert!(matches!(
                    args,
                    ["is", "@new:e5" | "@s123:e2", "--property", "focused"]
                ));
                let original = args[1] == "@s123:e2";
                if original {
                    assert!(!self.confirmed_focus.get());
                    self.verified_original.set(true);
                } else {
                    self.confirmed_focus.set(true);
                }
                let result = match self.change {
                    "layout-lost" => !original,
                    "layout-stale-new" => original,
                    "blur" => false,
                    _ => true,
                };
                json!({"ref":args[1],"property":"focused","applicable":true,"result":result})
            }
            "set-value" => {
                assert!(self.confirmed_focus.get() && !self.sent.replace(true));
                assert_eq!(args, ["set-value", "@new:e5", "--stdin"]);
                assert_eq!(text, Some(TEXT));
                self.receipt(
                    "set-value",
                    if self.change == "wrong-value" {
                        "AXSelectedText"
                    } else {
                        "AXValue"
                    },
                )
            }
            "get" => {
                assert_eq!(args, ["get", "@new:e5", "--property", "value"]);
                assert!(self.sent.get());
                json!({"ref":args[1],"property":"value","value":if self.change=="partial"{"TL-08"}else{TEXT}})
            }
            "type" | "click" => panic!("unexpected fallback {args:?}"),
            _ => return self.app.invoke(args, text),
        };
        let response = json!({"version":"2.7","command":args[0],"ok":true,"data":value});
        native::decode(args[0], true, &serde_json::to_vec(&response).unwrap())
    }
}

#[test]
fn web_field_requires_a_fresh_empty_focused_ref_and_never_retries() {
    for change in [
        "none",
        "missing",
        "front",
        "duplicate",
        "page",
        "lost-value",
        "autofill",
        "late",
        "delayed",
        "wrong-focus",
        "blur",
        "wrong-value",
        "partial",
    ] {
        let d = WebField::new(change);
        let step = d.app.step(Kind::AppFill, "#entry");
        let report = preflight::check(&d, &[probe(&step.app, step.kind, "#entry")]).remove(0);
        assert!(report.ready && report.detail.contains("应用内焦点"));
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        assert_eq!(preview.fill, Some(FillMethod::FocusedValue));
        assert!(preview.foreground_available && !d.focused.get() && !d.sent.get());
        let result = focused_value::write(&d, &step, TEXT, &preview.detail);
        match change {
            "none" | "delayed" => result.unwrap(),
            "partial" | "wrong-value" => assert!(
                matches!(result, Err(DispatchError::Uncertain(_))),
                "{change}"
            ),
            _ => assert!(matches!(result, Err(DispatchError::Blocked(_))), "{change}"),
        }
        assert_eq!(
            d.sent.get(),
            matches!(change, "none" | "delayed" | "partial" | "wrong-value"),
            "{change}"
        );
    }
}

#[test]
fn post_focus_layout_does_not_invalidate_the_same_web_target() {
    for change in ["layout", "layout-reorder"] {
        let d = WebField::new(change);
        let step = d.app.step(Kind::AppFill, "#entry");
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        focused_value::write(&d, &step, TEXT, &preview.detail).unwrap();
        assert!(
            d.sent.get() && d.focused.get() && d.verified_original.get() && d.confirmed_focus.get()
        );
    }
}

#[test]
fn front_window_change_takes_priority_over_simultaneous_toolbar_changes() {
    let d = WebField::new("front-layout");
    let step = d.app.step(Kind::AppFill, "#entry");
    let preview = prepare_preview(&d, &step, TEXT).unwrap();
    let Err(DispatchError::Blocked(message)) =
        focused_value::write(&d, &step, TEXT, &preview.detail)
    else {
        panic!("expected rejection")
    };
    assert!(message.contains("FRONT_WINDOW_CHANGED"), "{message}");
    assert!(!d.sent.get());
}

#[test]
fn post_focus_layout_never_excuses_semantic_changes_or_a_stale_original_ref() {
    for change in [
        "layout-account",
        "layout-tab",
        "layout-selection",
        "layout-label",
        "layout-sheet",
        "layout-recipient",
        "layout-action",
        "layout-id",
        "layout-modal",
        "layout-state",
        "layout-inside",
        "layout-lost",
        "layout-stale-new",
        "layout-late-front",
    ] {
        let d = WebField::new(change);
        let step = d.app.step(Kind::AppFill, "#entry");
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        let Err(DispatchError::Blocked(message)) =
            focused_value::write(&d, &step, TEXT, &preview.detail)
        else {
            panic!("allowed {change}")
        };
        assert!(!message.contains("私人") && !message.contains("其他"));
        assert!(!d.sent.get(), "{change}");
    }
}

#[test]
fn the_same_toolbar_layout_change_before_our_focus_request_still_blocks() {
    let mut d = WebField::new("none");
    let step = d.app.step(Kind::AppFill, "#entry");
    let preview = prepare_preview(&d, &step, TEXT).unwrap();
    d.app.snapshot["tree"]["children"][1]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!({"role":"image"}));
    let Err(DispatchError::Blocked(message)) =
        focused_value::write(&d, &step, TEXT, &preview.detail)
    else {
        panic!("unexpected permission");
    };
    assert!(message.contains("发送指令前") && message.contains("OUTER_CONTEXT_CHANGED"));
    assert!(!d.focused.get() && !d.sent.get());
}
