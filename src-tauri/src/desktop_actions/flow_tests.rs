//! Endpoints are live refs taken from the same snapshot. These fixtures only
//! emulate the small part of the v1.4.1 wire format used by each adapter.
use super::*;
use std::cell::Cell;

struct Flow {
    d: Fixture,
    value: RefCell<String>,
    events: RefCell<Vec<Vec<String>>>,
    matches: Cell<usize>,
    changed: Cell<bool>,
    stale: Cell<bool>,
}
impl Flow {
    fn new() -> Self {
        let mut d = Fixture::new("看板");
        let nodes = d.snapshot["tree"]["children"].as_array_mut().unwrap();
        nodes[1]["available_actions"] = json!(["SetValue", "SetFocus"]);
        nodes.push(json!({"role":"combobox","ref_id":"@s123:e4","name":"类别","available_actions":["Select"]}));
        nodes.push(json!({"role":"scrollarea","ref_id":"@s123:e5","name":"列表","available_actions":["Scroll"]}));
        nodes.push(json!({"role":"button","ref_id":"@s123:e6","name":"下方","states":["offscreen"],"available_actions":["ScrollTo","Click"]}));
        Self {
            d,
            value: RefCell::new("示例".into()),
            events: RefCell::default(),
            matches: Cell::new(1),
            changed: Cell::new(false),
            stale: Cell::new(false),
        }
    }
    fn run(&self, step: &Step) -> native::Reply<Outcome> {
        let preview = prepare_preview(self, step, &step.text).map_err(DispatchError::Blocked)?;
        assert!(self.events.borrow().is_empty());
        execute(self, step, &step.text, &preview, false)
    }
}
impl Driver for Flow {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> native::Reply<T> {
        let delivered = json!({"delivery":"delivered_verified","retry":"unsafe"});
        let data = match args[0] {
            "status" | "list-apps" | "list-windows" | "snapshot" => {
                return self.d.invoke(args, input);
            }
            "find" => {
                assert!(args.windows(2).any(|s| s == ["--window-id", "w-41"]));
                assert!(args.contains(&"--count") && args.contains(&"--exact"));
                json!({"count":self.matches.get()})
            }
            "get" => json!({"ref":args[1],"property":"value","value":*self.value.borrow()}),
            "wait" => {
                assert_eq!(args[4], "value");
                assert!(self.value.borrow().is_empty());
                json!({"found":true,"ref":args[2],"predicate":"value","observed":{"matched":true,"value_present":true,"value_chars":0,"expected_chars":0}})
            }
            "list-displays" => json!([{"is_primary":true},{"is_primary":false}]),
            "list-surfaces" => json!({"pid":2147483646,"surfaces":[{}]}),
            "list-notifications" => {
                let start = if self.changed.get() { 12 } else { 7 };
                let body = if self.stale.get() {
                    "更新内容"
                } else {
                    "隐私"
                };
                let list: Vec<_> = (0..self.matches.get()).map(|i| json!({
                    "index": i+start, "app_name":"看板","title":"日程","body":body,"actions":["查看"]
                })).collect();
                json!({"count":list.len(),"notifications":list})
            }
            "clipboard-get" => {
                if self.value.borrow().is_empty() {
                    json!({"type":"text","found":false})
                } else {
                    json!({"type":"text","text":*self.value.borrow()})
                }
            }
            command => {
                self.events
                    .borrow_mut()
                    .push(args.iter().map(|s| s.to_string()).collect());
                if !self.stale.get() {
                    match command {
                        "clipboard-set" => self.value.replace(input.unwrap().to_string()),
                        "clear" | "clipboard-clear" => self.value.take(),
                        _ => String::new(),
                    };
                }
                let action = if command == "hover" {
                    "mouse-move"
                } else {
                    command
                };
                json!({"action":action,"disposition":delivered,"surface":args.get(2),"dismissed_count":1,
                    "dismissed":{"index":7,"app_name":"看板","title":"日程"}})
            }
        };
        Ok(serde_json::from_value(data).unwrap())
    }
}

#[test]
fn flow_click_cannot_follow_a_label_to_another_button() {
    let mut d = Fixture::new("看板");
    let steps = [
        d.step(Kind::AppCheck, "草稿"),
        d.step(Kind::AppClick, "核对"),
    ];
    let buttons = d.snapshot["tree"]["children"].as_array_mut().unwrap();
    buttons[0]["name"] = json!("核对");
    buttons[0]["native_id"] = json!({"kind":"automation_id","value":"first"});
    buttons.push(json!({"role":"button","name":"核对","ref_id":"@s123:e4",
        "native_id":{"kind":"automation_id","value":"second"}}));
    let plan = prepare_scope(&d, &steps[0], "", 0, &steps, None, false)
        .unwrap()
        .plan
        .unwrap();
    let next = |d: &Fixture| prepare_scope(d, &steps[1], "", 1, &[], Some(plan.before(1)), false);
    assert!(next(&d).is_ok());

    let buttons = &mut d.snapshot["tree"]["children"];
    buttons[0]["available_actions"] = json!([]);
    buttons[4]["available_actions"] = json!(["Click"]);
    assert_eq!(locate(&d, &steps[1]).unwrap().1.reference, "@s123:e4");
    assert!(next(&d).err().unwrap().contains("FLOW_CONTEXT_CHANGED"));
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn control_routes_keep_physical_input_explicit_and_using_exact_refs() {
    for (sentence, expected) in [
        ("双击「保存」", vec!["double-click", "@s123:e1", "--headed"]),
        (
            "前台双击「保存」",
            vec!["double-click", "@s123:e1", "--headed"],
        ),
        ("前台点击「保存」", vec!["click", "@s123:e1", "--headed"]),
        ("三击「保存」", vec!["triple-click", "@s123:e1", "--headed"]),
        ("右击「保存」", vec!["right-click", "@s123:e1", "--headed"]),
        ("悬停「保存」", vec!["hover", "@s123:e1", "--headed"]),
        (
            "拖动「保存」到「标题」",
            vec!["drag", "--from", "@s123:e1", "--to", "@s123:e2", "--headed"],
        ),
        (
            "滚动「列表」向下3",
            vec!["scroll", "@s123:e5", "--direction", "down", "--amount", "3"],
        ),
        ("滚动到「下方」", vec!["scroll-to", "@s123:e6"]),
        (
            "聚焦「标题」",
            if cfg!(windows) {
                vec!["focus", "@s123:e2", "--headed"]
            } else {
                vec!["focus", "@s123:e2"]
            },
        ),
        ("清空「标题」", vec!["clear", "@s123:e2"]),
        ("选择「类别」为「工作」", vec!["select", "@s123:e4", "工作"]),
        (
            "前台选择「类别」为「紧急」",
            vec!["select", "@s123:e4", "紧急", "--headed"],
        ),
    ] {
        let d = Flow::new();
        let step = &crate::automation_language::parse(&format!("在「看板」中{sentence}"))
            .unwrap()
            .steps[0];
        assert!(matches!(d.run(step), Ok(Outcome::Done(_))), "{sentence}");
        assert_eq!(*d.events.borrow(), [expected]);
    }
}

#[test]
fn read_wait_and_gate_do_not_mutate_or_publish_the_observed_value_in_approval() {
    let d = Flow::new();
    let read = d.d.step(Kind::AppRead, "#title");
    let preview = prepare_preview(&d, &read, "").unwrap();
    assert!(!preview.detail.contains("示例"));
    assert!(matches!(d.run(&read),Ok(Outcome::Done(s)) if s=="示例"));
    assert!(d.run(&d.d.step(Kind::AppRead, "私密")).is_err());
    let wait = d.d.step(Kind::AppWait, "标题");
    assert!(matches!(d.run(&wait), Ok(Outcome::Done(_))));
    d.matches.set(2);
    assert!(d.run(&wait).is_err());
    let mut condition = d.d.step(Kind::AppRequire, "#title");
    condition.text = "示例".into();
    assert!(matches!(d.run(&condition), Ok(Outcome::Done(_))));
    d.value.replace("示例 ".into());
    assert!(matches!(d.run(&condition), Ok(Outcome::Stop(_))));
    assert!(d.events.borrow().is_empty());
}

#[test]
fn erasing_requires_unchanged_contents_and_drag_needs_a_different_destination() {
    let d = Flow::new();
    let clear = d.d.step(Kind::AppClear, "#title");
    let p = prepare_preview(&d, &clear, "").unwrap();
    assert!(!p.detail.contains("示例"));
    d.value.replace("新值".into());
    assert!(matches!(
        execute(&d, &clear, "", &p, false),
        Err(DispatchError::Blocked(_))
    ));
    let mut drag = d.d.step(Kind::AppDrag, "#title");
    for target in ["标题", "私密", "缺失"] {
        drag.text = target.into();
        assert!(d.run(&drag).is_err());
    }
    assert!(d.events.borrow().is_empty());
}

fn step(raw: &str) -> Step {
    crate::automation_language::parse(raw)
        .unwrap()
        .steps
        .remove(0)
}

#[test]
fn system_probes_are_read_only_and_clipboard_is_never_an_implicit_input() {
    for (phrase, result) in [
        ("查看显示器", "已连接 2 台显示器"),
        ("检查剪贴板长度", "剪贴板文本 2 字符"),
        ("在「看板」中查看窗口弹层", "窗口相关界面共 1 个"),
        ("统计通知数量", "共 1 条通知"),
    ] {
        let d = Flow::new();
        assert!(matches!(d.run(&step(phrase)),Ok(Outcome::Done(v)) if v==result));
        assert!(d.events.borrow().is_empty());
    }
    for (phrase, cmd) in [
        ("写入剪贴板「测试正文」", "clipboard-set"),
        ("清空剪贴板", "clipboard-clear"),
        ("打开通知中心", "open-system-surface"),
    ] {
        let d = Flow::new();
        assert!(matches!(d.run(&step(phrase)), Ok(Outcome::Done(_))));
        let calls = d.events.borrow();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0][0], cmd);
        assert!(
            calls[0].iter().any(|s| s == "--headed")
                && !calls[0].iter().any(|s| s.contains("测试正文"))
        );
    }
    let d = Flow::new();
    d.stale.set(true);
    assert!(matches!(
        d.run(&step("清空剪贴板")),
        Err(DispatchError::Uncertain(_))
    ));
    assert_eq!(d.events.borrow().len(), 1);
}

#[test]
fn notification_mutations_guard_the_source_title_and_current_order() {
    for (phrase, cmd) in [
        ("移除全部通知", "dismiss-all-notifications"),
        ("移除通知「日程」", "dismiss-notification"),
        ("点击通知按钮「日程」的「查看」", "notification-action"),
    ] {
        let d = Flow::new();
        let op = step(&format!("在「看板」中{phrase}"));
        let card = prepare_preview(&d, &op, &op.text).unwrap();
        assert!(!card.detail.contains("隐私"));
        d.changed.set(true);
        assert!(matches!(
            execute(&d, &op, &op.text, &card, false),
            Err(DispatchError::Blocked(_))
        ));
        d.changed.set(false);
        d.stale.set(true);
        assert!(matches!(
            execute(&d, &op, &op.text, &card, false),
            Err(DispatchError::Blocked(_))
        ));
        assert!(d.events.borrow().is_empty());
        d.stale.set(false);
        assert!(matches!(d.run(&op), Ok(Outcome::Done(_))));
        let calls = d.events.borrow();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0][0], cmd);
        if op.kind == Kind::AppDismissAll {
            assert_eq!(
                calls[0],
                ["dismiss-all-notifications", "--app", "看板", "--headed"]
            );
        } else {
            assert_eq!(calls[0][1], "7");
            assert!(
                calls[0].ends_with(
                    &[
                        "--expected-app",
                        "看板",
                        "--expected-title",
                        "日程",
                        "--headed"
                    ]
                    .map(String::from)
                )
            );
        }
    }
    let d = Flow::new();
    d.matches.set(2);
    assert!(d.run(&step("在「看板」中移除通知「日程」")).is_err());
    assert!(d.events.borrow().is_empty());
}

#[test]
fn preflight_separates_missing_targets_from_protected_or_ambiguous_ones() {
    let d = Flow::new();
    let mut steps = vec![
        probe("看板", Kind::AppWait, "未出现"),
        probe("看板", Kind::AppClick, "未出现"),
        probe("看板", Kind::AppRead, "私密"),
        probe("看板", Kind::AppWait, "私密"),
        probe("", Kind::AppClipboardClear, ""),
    ];
    let result = preflight::check(&d, &steps);
    assert!(result[0].deferred && result[1].deferred);
    assert!(!result[2].deferred && !result[3].deferred);
    assert!(result[4].ready && d.events.borrow().is_empty());
    steps[4].app = "看板".into();
    assert!(preflight(steps).is_err());
}

#[test]
fn launch_and_wait_allow_a_missing_window_but_not_ambiguous_or_denied_targets() {
    let mut d = Fixture::new("看板");
    let first = d.windows[0].clone();
    let probes = [
        probe("看板", Kind::AppLaunch, ""),
        probe("看板", Kind::AppWait, "保存"),
        probe("看板", Kind::AppClick, "保存"),
    ];
    d.windows = json!([]);
    for steps in [&probes[..], &probes[1..]] {
        let reports = preflight::check(&d, steps);
        assert!(reports.iter().rev().take(2).all(|r| r.deferred && !r.ready));
    }
    assert!(!preflight::check(&d, &probes[2..])[0].deferred);
    d.windows = json!([first, first]);
    let result = preflight::check(&d, &probes);
    assert!(result[0].ready && result[1..].iter().all(|r| !r.ready && !r.deferred));
    d.windows = json!([]);
    d.status["permissions"]["accessibility"]["state"] = json!("denied");
    assert!(
        preflight::check(&d, &probes)
            .iter()
            .all(|r| !r.ready && !r.deferred)
    );
    assert!(d.writes.borrow().is_empty());
}

#[test]
fn clearing_requires_a_live_writable_target_at_preflight() {
    let mut d = Fixture::new("看板");
    let steps = [probe("看板", Kind::AppClear, "标题")];
    assert!(preflight::check(&d, &steps)[0].ready);
    assert!(
        d.commands
            .borrow()
            .iter()
            .any(|call| call[0] == "wait" && call[6] == "clear")
    );
    d.live = Some(
        json!({"found":true,"ref":"@s123:e2","predicate":"actionable","observed":{"actionable":false}}),
    );
    assert!(!preflight::check(&d, &steps)[0].ready);
    assert!(d.writes.borrow().is_empty());
}
