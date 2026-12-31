use super::*;
use std::cell::Cell;

const TEXT: &str = "示例-080";

struct Keyboard {
    initial: Fixture,
    focused: Fixture,
    active: Cell<bool>,
    global: Option<Value>,
    after_wait: Cell<bool>,
    lose_focus_after_wait: bool,
    empty: Value,
    focus: Value,
    typed: Value,
    value: Value,
    sent: Cell<usize>,
}

fn receipt(action: &str) -> Value {
    json!({"action":action,"disposition":{"delivery":"delivered_verified","retry":"unsafe"}})
}

impl Keyboard {
    fn new(app: &str) -> Self {
        let mut initial = Fixture::new(app);
        let field = &mut initial.snapshot["tree"]["children"][1];
        field["available_actions"] = json!(["SetValue", "SetFocus"]);
        field["value"] = json!("");
        let mut focused = Fixture::new(app);
        focused.windows[0]["is_focused"] = json!(true);
        focused.snapshot = initial.snapshot.clone();
        focused.snapshot["snapshot_id"] = json!("new");
        let field = &mut focused.snapshot["tree"]["children"][1];
        field["states"] = json!(["focused"]);
        field["ref_id"] = json!("@new:e5");
        Self {
            initial,
            focused,
            active: Cell::new(false),
            global: None,
            after_wait: Cell::new(false),
            lose_focus_after_wait: false,
            empty: json!({"found":true,"predicate":"value","observed":{
                "matched":true,"value_present":true,"value_chars":0,"expected_chars":0
            }}),
            focus: receipt("focus"),
            typed: receipt("type"),
            value: json!({"ref":"@new:e5","property":"value","value":TEXT}),
            sent: Cell::new(0),
        }
    }

    fn input(&self, text: &str) -> native::Reply<()> {
        let step = self.initial.step(Kind::AppFill, "#title");
        let (preview, _) = locate(self, &step).unwrap();
        foreground::input(self, &step, text, &preview)
    }
}

impl Driver for Keyboard {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> native::Reply<T> {
        let current = if self.active.get() {
            &self.focused
        } else {
            &self.initial
        };
        if args[0] != "type" {
            assert_eq!(input, None);
        }
        let data = match args[0] {
            "list-windows" if args.len() == 1 => {
                assert!(self.active.get());
                if self.lose_focus_after_wait && self.after_wait.get() {
                    self.initial.windows.clone()
                } else {
                    self.global
                        .clone()
                        .unwrap_or_else(|| self.focused.windows.clone())
                }
            }
            "wait" => {
                let reference = if self.active.get() {
                    "@new:e5"
                } else {
                    "@s123:e2"
                };
                assert_eq!(
                    args,
                    [
                        "wait",
                        "--element",
                        reference,
                        "--predicate",
                        "value",
                        "--value",
                        "",
                        "--timeout",
                        "1500"
                    ]
                );
                let mut check = self.empty.clone();
                check
                    .as_object_mut()
                    .unwrap()
                    .entry("ref")
                    .or_insert(json!(reference));
                if self.active.get() {
                    self.after_wait.set(true);
                    self.focused.live.clone().unwrap_or(check)
                } else {
                    check
                }
            }
            "focus" => {
                assert_eq!(args, ["focus", "@s123:e2", "--headed"]);
                assert!(!self.active.replace(true));
                self.focus.clone()
            }
            "is" => {
                assert!(self.active.get());
                assert!(matches!(
                    args,
                    ["is", "@s123:e2" | "@new:e5", "--property", "focused"]
                ));
                json!({"ref":args[1],"property":"focused","applicable":true,"result":true})
            }
            "type" => {
                assert!(self.active.get());
                assert_eq!(
                    args,
                    [
                        "type",
                        "@new:e5",
                        "--stdin",
                        "--headed",
                        "--interval-ms",
                        "5"
                    ]
                );
                assert_eq!(input, Some(TEXT));
                assert_eq!(self.sent.replace(1), 0);
                self.typed.clone()
            }
            "get" => {
                assert_eq!(args, ["get", "@new:e5", "--property", "value"]);
                assert_eq!(self.sent.get(), 1);
                self.value.clone()
            }
            "click" | "set-value" => panic!("unexpected fallback"),
            _ => return current.invoke(args, input),
        };
        let envelope = json!({"version":"2.7","command":args[0],"ok":true,"data":data});
        native::decode(args[0], true, &serde_json::to_vec(&envelope).unwrap())
    }
}

#[test]
fn foreground_uses_only_the_fresh_ref_and_piped_text_on_both_platforms() {
    for app in ["写作", "Editor.exe"] {
        let driver = Keyboard::new(app);
        driver.input(TEXT).unwrap();
        assert_eq!(driver.sent.get(), 1);
    }
}

#[test]
fn foreground_rejects_navigation_and_nonordinary_fields_before_focus() {
    for text in [
        "",
        " ",
        "a\nb",
        "a\rb",
        "a\tb",
        "\x1b",
        "a\u{2028}b",
        &"字".repeat(129),
    ] {
        let driver = Keyboard::new("写作");
        assert!(matches!(driver.input(text), Err(DispatchError::Blocked(_))));
        assert!(!driver.active.get());
    }
    let driver = Keyboard::new("写作");
    let mut step = driver.initial.step(Kind::AppFill, "#title");
    let (_, mut control) = locate(&driver, &step).unwrap();
    assert!(foreground::eligible(
        &driver,
        &step,
        &control,
        &"字".repeat(128)
    ));
    step.confirm = false;
    assert!(!foreground::eligible(&driver, &step, &control, TEXT));
    step.confirm = true;
    control.can_focus = false;
    assert!(!foreground::eligible(&driver, &step, &control, TEXT));
    control.can_focus = true;
    control.role = "combobox".into();
    assert!(!foreground::eligible(&driver, &step, &control, TEXT));
    let secure = driver.initial.step(Kind::AppFill, "私密");
    assert!(locate(&driver, &secure).is_err());
}

#[test]
fn foreground_requires_positive_live_evidence_of_an_empty_field() {
    for (path, value) in [
        ("/found", json!(false)),
        ("/predicate", json!("exists")),
        ("/observed/matched", json!(false)),
        ("/observed/value_present", json!(false)),
        ("/observed/value_chars", json!(1)),
        ("/observed/value_chars", Value::Null),
        ("/observed/expected_chars", json!(1)),
        ("/ref", json!("@other:e2")),
    ] {
        let mut driver = Keyboard::new("Editor.exe");
        driver.empty["ref"] = json!("@s123:e2");
        *driver.empty.pointer_mut(path).unwrap() = value;
        assert!(matches!(driver.input(TEXT), Err(DispatchError::Blocked(_))));
        assert!(!driver.active.get());
    }
}

#[test]
fn foreground_rechecks_focus_target_and_live_contents_before_typing() {
    for change in [
        "window", "field", "page", "owner", "filled", "receipt", "secure",
    ] {
        let mut driver = Keyboard::new("写作");
        let field = &mut driver.focused.snapshot["tree"]["children"][1];
        match change {
            "window" => driver.focused.windows[0]["is_focused"] = json!(false),
            "field" => field["states"] = json!([]),
            "page" => driver.focused.snapshot["tree"]["children"][3]["name"] = json!("other"),
            "owner" => driver.focused.windows[0]["process_instance"] = json!("other"),
            "filled" => driver.focused.live = Some(json!({"found":false})),
            "receipt" => driver.focus["action"] = json!("click"),
            "secure" => field["states"] = json!(["focused", "secure"]),
            _ => unreachable!(),
        }
        assert!(matches!(driver.input(TEXT), Err(DispatchError::Blocked(_))));
        assert!(driver.active.get());
        assert_eq!(driver.sent.get(), 0);
    }
}

#[test]
fn foreground_needs_the_approved_window_to_have_unique_global_focus_until_typing() {
    for change in ["other", "ambiguous", "instance", "missing", "late"] {
        let mut driver = Keyboard::new("写作");
        let mut target = driver.focused.windows[0].clone();
        let mut other = target.clone();
        other["id"] = json!("w-42");
        driver.global = match change {
            "other" => {
                target["is_focused"] = json!(false);
                Some(json!([target, other]))
            }
            "ambiguous" => Some(json!([target, other])),
            "instance" => {
                target["process_instance"] = json!("new");
                Some(json!([target]))
            }
            "missing" => Some(json!([other])),
            "late" => {
                driver.lose_focus_after_wait = true;
                None
            }
            _ => unreachable!(),
        };
        assert!(
            matches!(driver.input(TEXT), Err(DispatchError::Blocked(_))),
            "{change}"
        );
        assert!(driver.active.get());
        assert_eq!(driver.sent.get(), 0);
    }
}

#[test]
fn lost_focus_receipt_stops_before_the_text_is_sent() {
    let mut driver = Keyboard::new("写作");
    driver.focus = Value::Null;
    assert!(
        matches!(driver.input(TEXT), Err(DispatchError::Blocked(reason)) if reason.contains("未发送正文"))
    );
    assert!(driver.active.get());
    assert_eq!(driver.sent.get(), 0);
}

#[test]
fn foreground_requires_the_complete_value_and_never_retries_uncertain_delivery() {
    for change in [
        "partial",
        "extra",
        "missing",
        "ref",
        "receipt",
        "unverified",
        "contradiction",
    ] {
        let mut driver = Keyboard::new("写作");
        match change {
            "partial" => driver.value["value"] = json!("示例"),
            "extra" => driver.value["value"] = json!(format!("private{TEXT}")),
            "missing" => driver.value["value"] = Value::Null,
            "ref" => driver.value["ref"] = json!("@s123:e2"),
            "receipt" => driver.typed["action"] = json!("set-value"),
            "unverified" => driver.typed["disposition"]["delivery"] = json!("delivered_unverified"),
            "contradiction" => {
                driver.typed["details"] = json!({"verification_reason":"final_read_failed"})
            }
            _ => unreachable!(),
        }
        let Err(DispatchError::Uncertain(reason)) = driver.input(TEXT) else {
            panic!("{change}")
        };
        assert!(reason.contains("勿重复") && !reason.contains("private") && !reason.contains(TEXT));
        if change == "contradiction" {
            assert!(reason.contains("final_read_failed"));
        }
        assert_eq!(driver.sent.get(), 1);
    }
}

#[test]
fn explicit_foreground_input_rechecks_the_same_web_field_after_activation() {
    for change in ["layout", "recipient", "selection", "unfocused", "ambiguous"] {
        let mut driver = Keyboard::new("测试工具");
        for (snapshot, after_focus) in [(&mut driver.initial, false), (&mut driver.focused, true)] {
            let mut field = snapshot.snapshot["tree"]["children"][1].clone();
            field["native_id"]["kind"] = json!("ax_dom_identifier");
            let mut toolbar = json!({"role":"toolbar","children":[
                {"role":"tab","states":["selected"],"name":"联系人"},
                {"role":"statictext","name":"原收件人"}
            ]});
            if after_focus {
                toolbar["children"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"role":"image"}));
                match change {
                    "recipient" => toolbar["children"][1]["name"] = json!("其他人"),
                    "selection" => toolbar["children"][0]["states"] = json!([]),
                    "unfocused" => snapshot.windows[0]["is_focused"] = json!(false),
                    "ambiguous" => toolbar["children"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!({"role":"textfield","name":"搜索","states":["focused"]})),
                    _ => {}
                }
            }
            snapshot.snapshot["tree"]["children"] =
                json!([toolbar,{"role":"webarea","children":[field]}]);
        }
        let result = driver.input(TEXT);
        assert!(driver.active.get());
        assert_eq!(
            driver.sent.get(),
            usize::from(change == "layout"),
            "{change}"
        );
        if change == "layout" {
            result.unwrap();
        } else {
            assert!(matches!(result, Err(DispatchError::Blocked(_))), "{change}");
        }
    }
}
