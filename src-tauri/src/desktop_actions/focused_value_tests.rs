use super::*;
use std::cell::Cell;

const TEXT: &str = "TL-080";
struct WebField {
    app: Fixture,
    change: &'static str,
    focused: Cell<bool>,
    confirmed_focus: Cell<bool>,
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
        Self {
            app,
            change,
            focused: Cell::new(false),
            confirmed_focus: Cell::new(false),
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
                let stolen = focused && self.change == "front";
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
                assert_eq!(args, ["is", "@new:e5", "--property", "focused"]);
                self.confirmed_focus.set(true);
                json!({"ref":args[1],"property":"focused","applicable":true,"result":self.change!="blur"})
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
