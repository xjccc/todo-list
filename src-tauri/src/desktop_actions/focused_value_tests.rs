use super::*;
use std::cell::Cell;

const TEXT: &str = "TL-080";
struct WebField {
    app: Fixture,
    change: &'static str,
    from_todo: bool,
    focused: Cell<bool>,
    focused_snapshots: Cell<u8>,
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
            from_todo: false,
            focused: Cell::new(false),
            focused_snapshots: Cell::new(0),
            confirmed_focus: Cell::new(false),
            verified_original: Cell::new(false),
            sent: Cell::new(false),
        }
    }

    fn activated(&self) -> bool {
        self.focused.get() && (!self.change.starts_with("slow") || self.focused_snapshots.get() > 0)
    }

    fn receipt(&self, action: &str, label: &str) -> Value {
        json!({"action":action,"steps":[{"outcome":"succeeded","mechanism":"semantic_api","label":label}],
            "disposition":{"delivery":"delivered_verified","retry":"unsafe"}})
    }
}

impl Driver for WebField {
    fn place_caret(&self, _: &discovery::Window, selector: &str) -> Result<()> {
        assert_eq!(selector, "#entry");
        if self.change == "no-caret" {
            return Err("CARET_UNAVAILABLE".into());
        }
        assert!(!self.focused.replace(true));
        Ok(())
    }
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], text: Option<&str>) -> native::Reply<T> {
        assert!(!args.contains(&"--headed") && !args.contains(&TEXT));
        let focused = self.focused.get();
        if args[0] != "set-value" {
            assert!(text.is_none());
        }
        let value = match args[0] {
            "list-windows" if args.len() == 1 => {
                let activated = self.activated() && self.change != "slow-bounce";
                let moved = self.change == "already-active"
                    || activated
                        && (self.from_todo || matches!(self.change, "front" | "front-layout"))
                    || self.change == "layout-late-front" && self.verified_original.get();
                let returned = self.change == "returned" && self.confirmed_focus.get()
                    || self.change == "after-write" && self.sent.get();
                let pid = if self.from_todo {
                    std::process::id()
                } else {
                    12
                };
                let current = json!({"id":"w-56","pid":pid,"process_instance":"current","is_focused":!moved || returned});
                let mut result = vec![current];
                if self.change != "missing" {
                    let mut window = self.app.windows[0].clone();
                    window["is_focused"] = json!(moved && !returned);
                    if moved {
                        match self.change {
                            "sibling" => {
                                let mut sibling = window.clone();
                                sibling["id"] = json!("w-60");
                                result.push(sibling);
                                window["is_focused"] = json!(false);
                            }
                            "reused" => window["process_instance"] = json!("restarted"),
                            "wrong-pid" => window["pid"] = json!(7),
                            "ambiguous" => result[0]["is_focused"] = json!(true),
                            "collision" => result.push(window.clone()),
                            _ => {}
                        }
                    }
                    result.push(window);
                }
                Value::Array(result)
            }
            "list-windows" if self.from_todo && focused => {
                let mut windows = self.app.windows.clone();
                windows[0]["is_focused"] = json!(self.activated() && self.change != "disagrees");
                if self.activated() && self.change == "slow-title" {
                    windows[0]["title"] = json!("不同窗口标题");
                }
                windows
            }
            "snapshot" if focused => {
                self.focused_snapshots.set(self.focused_snapshots.get() + 1);
                let mut view = self.app.snapshot.clone();
                view["snapshot_id"] = json!("new");
                let page = &mut view["tree"]["children"][0];
                page["children"][0]["ref_id"] = json!("@new:e5");
                page["children"][1]["ref_id"] = json!("@new:e6");
                page["children"][0]["states"] = json!(["focused"]);
                match self.change {
                    "duplicate" => page["children"][1]["states"] = json!(["focused"]),
                    "slow-page" if self.focused_snapshots.get() > 1 => {
                        page["name"] = json!("新文档")
                    }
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
                if self.change == "lost-focus" {
                    return Err(DispatchError::Uncertain("模拟聚焦回执丢失".into()));
                }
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
            "is" if !focused => {
                json!({"ref":args[1],"property":"focused","applicable":true,"result":false})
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
        "lost-focus",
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
            "lost-focus" => assert!(
                matches!(result, Err(DispatchError::Blocked(reason)) if reason.contains("未发送正文"))
            ),
            "none" | "delayed" => assert!(matches!(result, Ok(Outcome::Done(_)))),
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

#[test]
fn headless_focus_can_raise_only_the_confirmed_target_and_never_authorizes_typing() {
    for change in [
        "none",
        "layout",
        "delayed",
        "wrong-focus",
        "sibling",
        "reused",
        "wrong-pid",
        "ambiguous",
        "collision",
        "disagrees",
        "returned",
        "page",
        "duplicate",
        "autofill",
        "late",
        "layout-account",
        "layout-recipient",
        "layout-tab",
        "layout-lost",
        "layout-stale-new",
        "partial",
        "after-write",
    ] {
        let mut d = WebField::new(change);
        d.from_todo = true;
        let step = d.app.step(Kind::AppFill, "#entry");
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        let result = execute(&d, &step, TEXT, &preview, false);
        match change {
            "none" | "layout" | "delayed" => {
                assert!(
                    matches!(result, Ok(Outcome::TargetActive(msg)) if msg.contains("未模拟按键")),
                    "{change}"
                );
            }
            "partial" | "after-write" => assert!(
                matches!(result, Err(DispatchError::Uncertain(_))),
                "{change}"
            ),
            _ => assert!(matches!(result, Err(DispatchError::Blocked(_))), "{change}"),
        }
        let wrote = matches!(
            change,
            "none" | "layout" | "delayed" | "partial" | "after-write"
        );
        assert_eq!(d.sent.get(), wrote, "{change}");
        if wrote {
            assert!(
                d.verified_original.get() && d.confirmed_focus.get(),
                "{change}"
            );
        }
    }
}

#[test]
fn initially_active_target_also_defers_the_next_desktop_approval() {
    for already_focused in [false, true] {
        let mut d = WebField::new("already-active");
        d.app.windows[0]["is_focused"] = json!(true);
        d.focused.set(already_focused);
        let step = d.app.step(Kind::AppFill, "#entry");
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        let result = execute(&d, &step, TEXT, &preview, false);
        assert!(matches!(result, Ok(Outcome::TargetActive(_))));
        assert!(d.sent.get() && d.confirmed_focus.get());
    }
}

#[test]
fn late_activation_requires_a_second_read_of_the_same_document() {
    for change in ["slow", "slow-page", "slow-bounce", "slow-title"] {
        let mut d = WebField::new(change);
        d.from_todo = true;
        let step = d.app.step(Kind::AppFill, "#entry");
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        let result = execute(&d, &step, TEXT, &preview, false);
        let reads = if matches!(change, "slow" | "slow-page") {
            2
        } else {
            1
        };
        assert_eq!(d.focused_snapshots.get(), reads, "{change}");
        if change == "slow" {
            assert!(matches!(result, Ok(Outcome::TargetActive(_))));
            assert!(d.sent.get() && d.verified_original.get() && d.confirmed_focus.get());
        } else {
            assert!(matches!(result, Err(DispatchError::Blocked(_))));
            assert!(!d.sent.get());
        }
    }
}

#[test]
fn unrelated_captures_still_reject_a_focus_edge_with_identical_window_details() {
    let mut d = WebField::new("slow");
    d.from_todo = true;
    d.focused.set(true);
    let step = d.app.step(Kind::AppClick, "#check");
    assert!(matches!(inspect(&d, &step.app, step.kind), Err(reason) if reason == CHANGED));
    assert_eq!(d.focused_snapshots.get(), 1);
    assert!(!d.sent.get());
}

#[test]
fn strict_caret_verifies_both_focus_scopes_and_never_falls_back() {
    for change in [
        "none",
        "no-caret",
        "front",
        "duplicate",
        "autofill",
        "page",
        "blur",
    ] {
        let d = WebField::new(change);
        let step = d.app.step(Kind::AppFill, "#entry");
        let preview = prepare_preview(&d, &step, TEXT).unwrap();
        assert!(preview.background_available);
        let result = focused_value::write_mode(&d, &step, TEXT, &preview.detail, true);
        assert_eq!(result.is_ok(), change == "none", "{change}");
        assert_eq!(d.sent.get(), change == "none");
        if change == "no-caret" {
            assert!(!d.focused.get())
        }
    }
}

fn form(button: &str) -> WebField {
    let mut d = WebField::new("none");
    let page = &mut d.app.snapshot["tree"]["children"][0]["children"];
    page[0]["name"] = json!("待办验收框");
    page[1] = json!({"role":"button","name":button,"ref_id":"@s123:e3",
        "native_id":{"kind":"ax_dom_identifier","value":"check"},"available_actions":["Click"]});
    d
}

fn sequence(d: &WebField) -> Vec<Step> {
    vec![
        d.app.step(Kind::AppFill, "待办验收框"),
        d.app.step(Kind::AppClick, "#check"),
    ]
}

fn offered(d: &WebField, steps: &[Step]) -> Preview {
    prepare_scope(d, &steps[0], TEXT, 0, steps, None).unwrap()
}

#[test]
fn batch_requires_the_real_control_label_and_stops_before_sensitive_actions() {
    for name in [
        "核对",
        "核对验收码",
        "发送",
        "核对并发送",
        "批量删除",
        "同意",
        "转账",
        "",
    ] {
        let d = form(name);
        let mut steps = sequence(&d);
        steps.push(d.app.step(Kind::AppClear, "#entry"));
        let preview = offered(&d, &steps);
        assert!(preview.background_available);
        assert_eq!(
            preview.plan.is_some(),
            matches!(name, "核对" | "核对验收码")
        );
        if let Some(plan) = preview.plan {
            assert_eq!(plan.steps.len(), 2);
            assert!(plan.steps[0].contains(TEXT) && plan.steps[1].contains(name));
        }
        assert!(d.app.writes.borrow().is_empty() && !d.focused.get());
    }
    let mut d = form("核对");
    let mut steps = sequence(&d);
    steps[1].app = "其他应用".into();
    assert!(offered(&d, &steps).plan.is_none());
    d.app.snapshot["tree"]["children"][0]["children"][1]["native_id"]["value"] = json!("send");
    steps[1] = d.app.step(Kind::AppClick, "#send");
    assert!(offered(&d, &steps).plan.is_none());
    let mut d = form("核对");
    d.app.snapshot["tree"]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!({"role":"webarea","name":"另一个文档"}));
    assert!(offered(&d, &sequence(&d)).plan.is_none());
}

#[test]
fn batch_rejects_sensitive_native_ids_even_when_targeted_by_ordinary_names() {
    for id in [
        "快速转账",
        "确认付款",
        "移除",
        "立即购买",
        "审批",
        "授权",
        "验证码",
        "TransferNow",
    ] {
        let mut d = form("核对");
        d.app.snapshot["tree"]["children"][0]["children"][1]["native_id"]["value"] = json!(id);
        for target in ["核对".to_owned(), format!("#{id}")] {
            let mut steps = sequence(&d);
            steps[1].target = target;
            assert!(locate(&d, &steps[1]).is_ok());
            assert!(offered(&d, &steps).plan.is_none(), "{id}");
        }
        assert!(d.app.writes.borrow().is_empty() && !d.focused.get());
    }
    let mut d = form("核对");
    d.app.snapshot["tree"]["children"][0]["children"][0]["native_id"]["value"] = json!("转账金额");
    assert!(offered(&d, &sequence(&d)).plan.is_none());
}

#[test]
fn batch_rejects_a_reused_ref_before_reading_back_the_field() {
    let mut d = form("核对");
    let steps = sequence(&d);
    let plan = offered(&d, &steps).plan.unwrap();
    d.app.snapshot["tree"]["children"][1]["children"][0]["ref_id"] = json!("@s123:e2");
    let preview = offered(&d, &steps);
    assert!(!preview.background_available && preview.plan.is_none());
    let result = prepare_scope(&d, &steps[1], "", 1, &[], Some(plan.before(1)));
    assert!(result.err().unwrap().contains("FLOW_FIELD_CHANGED"));
    assert!(!d.focused.get() && !d.sent.get());
}

#[test]
fn batch_stops_before_reading_a_different_field_with_the_same_name() {
    let mut d = form("核对");
    let steps = sequence(&d);
    d.app.snapshot["tree"]["children"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "role":"textfield","name":"待办验收框","ref_id":"@s123:e4",
            "native_id":{"kind":"ax_dom_identifier","value":"other"}
        }));
    let plan = offered(&d, &steps).plan.unwrap();
    let fields = &mut d.app.snapshot["tree"]["children"][0]["children"];
    fields[2]["available_actions"] = fields[0]["available_actions"].take();
    fields[0]["available_actions"] = json!([]);
    assert_eq!(locate(&d, &steps[0]).unwrap().1.reference, "@s123:e4");
    let result = prepare_scope(&d, &steps[1], "", 1, &[], Some(plan.before(1)));
    assert!(result.err().unwrap().contains("FLOW_CONTEXT_CHANGED"));
    assert!(!d.focused.get() && !d.sent.get());
}

#[test]
fn batch_checks_the_document_and_exact_value_again_after_form_feedback() {
    let mut d = form("核对");
    let steps = sequence(&d);
    d.app.snapshot["tree"]["children"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(
            json!({"role":"group","native_id":{"kind":"ax_dom_identifier","value":"status"},
        "children":[{"role":"statictext","name":"请填写"}]}),
        );
    let plan = offered(&d, &steps).plan.unwrap();
    d.focused.set(true);
    d.sent.set(true);
    d.app.snapshot["tree"]["children"][0]["children"][2]["children"][0]["name"] = json!("已填写");
    let check = |d: &WebField| prepare_scope(d, &steps[1], "", 1, &[], Some(plan.clone()));
    assert!(check(&d).is_ok());
    d.change = "partial";
    assert!(check(&d).err().unwrap().contains("FLOW_VALUE_CHANGED"));
    for change in [
        "page",
        "layout-tab",
        "layout-account",
        "layout-selection",
        "layout-recipient",
    ] {
        d.change = change;
        assert!(check(&d).is_err(), "{change}");
    }
    d.change = "none";
    d.app.snapshot["tree"]["children"][0]["children"][1]["name"] = json!("发送");
    assert!(check(&d).is_err());
}

#[test]
fn grants_are_session_scoped_one_use_and_only_move_to_the_next_confirmed_row() -> Result<()> {
    use crate::{automation_plan::Rule, storage::Store};
    for case in [
        "single", "strict", "both", "expired", "restart", "regular", "stale",
    ] {
        let mut store = Store::open(std::path::Path::new(":memory:"))?;
        let d = form("核对");
        let mut steps = sequence(&d);
        steps.push(d.app.step(Kind::AppClick, "#check"));
        let preview = offered(&d, &steps);
        let operation=serde_json::from_value(json!({"type":"createBatch","items":[{"id":"local","title":TEXT,"dueDate":null,"dueTime":null}]})).unwrap();
        store.apply("add", "2026-12-29", &operation)?;
        let rule: Rule = serde_json::from_value(
            json!({"id":"rule","taskId":"local","name":"验证","enabled":true,
            "trigger":"manual","offsetMinutes":0,"workitemId":"","requireStatus":"","steps":steps}),
        )
        .unwrap();
        store.change_rule(None, Some(&rule), "")?;
        store.queue_manual("rule")?;
        let first = store.next_work()?.unwrap();
        let now = store.local_minute()?;
        let id = first.run.id;
        assert!(!store.authorize_preview(&first, TEXT, &now, true, Some(&preview))?);
        let card = serde_json::to_value(store.automations()?.runs.remove(0)).unwrap();
        let token = card["flowOffer"]["token"].as_str().unwrap();
        assert_eq!(token.len(), 32);
        assert!(store.decide_flow(id, TEXT, "invalid").is_err());
        assert!(store.decide_flow(id, "different", token).is_err());
        match case {
            "single" => store.decide_checked(id, true, TEXT)?,
            "strict" => store.decide_background(id, TEXT, None)?,
            "both" => store.decide_background(id, TEXT, Some(token))?,
            _ => store.decide_flow(id, TEXT, token)?,
        }
        assert!(store.decide_flow(id, TEXT, token).is_err());
        let mut approved = store.next_work()?.unwrap();
        if case == "stale" {
            approved.task.title = "已改动".into();
        }
        if case == "expired" {
            store.expire_test_grant();
        }
        let sent = store.authorize_preview(&approved, TEXT, &now, true, Some(&preview))?;
        if matches!(case, "stale" | "expired") {
            assert!(!sent && store.next_work()?.is_none());
            continue;
        }
        assert!(sent);
        store.succeed_with_target_active(&approved, "完成")?;
        if matches!(case, "single" | "strict") {
            assert!(store.next_work_with_focus(false)?.is_none());
            assert!(store.next_work()?.unwrap().grant.is_none());
            continue;
        }
        if case == "restart" {
            store.recover_actions()?;
        }
        let second = store.next_work_with_focus(false)?.unwrap();
        let continuation = second.grant.as_ref().and_then(|g| g.continuation(1));
        assert_eq!(continuation.is_some(), case != "restart");
        d.focused.set(true);
        d.sent.set(true);
        let next = prepare_scope(&d, &steps[1], "", 1, &[], continuation)?;
        assert_eq!(
            store.authorize_preview(&second, "检查", &now, false, Some(&next))?,
            case != "restart"
        );
        if case != "restart" {
            store.succeed(&second, "检查已发出")?;
            let last = store.next_work()?.unwrap();
            assert!(last.grant.is_none());
            assert!(!store.authorize(&last, "第三步", &now)?);
        }
    }
    Ok(())
}

#[test]
fn every_completed_value_condition_is_read_again_before_a_flow_click() {
    let mut d = form("核对");
    let mut steps = sequence(&d);
    steps[0].kind = Kind::AppRequire;
    steps[0].target = "#entry".into();
    steps[0].text = TEXT.into();
    let plan = offered(&d, &steps).plan.unwrap();
    d.focused.set(true);
    d.sent.set(true);
    let check = |d: &WebField| prepare_scope(d, &steps[1], "", 1, &[], Some(plan.before(1)));
    assert!(check(&d).is_ok());
    d.change = "partial";
    assert!(check(&d).err().unwrap().contains("FLOW_VALUE_CHANGED"));
    d.app.snapshot["tree"]["children"][0]["children"][0]["name"] = json!("收件人");
    assert!(offered(&d, &steps).plan.is_none());
}
