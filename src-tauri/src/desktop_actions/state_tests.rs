use super::*;
use std::cell::Cell;

struct ControlTest {
    app: Fixture,
    before: Value,
    after: Value,
    receipt: Value,
    sent: Cell<bool>,
    ax_value: Option<Value>,
}

impl ControlTest {
    fn new(role: &str, command: &str, before: Value, after: Value) -> Self {
        let mut app = Fixture::new("工具");
        app.snapshot["tree"]["children"] = json!([{
            "role":role, "ref_id":"@s123:e1", "name":"筛选",
            "available_actions": if role=="checkbox" || role=="switch" {vec!["Click","Toggle"]} else {vec!["Expand","Collapse"]},
            "states":before
        }]);
        let receipt = json!({
            "action":command,
            "disposition":{"delivery":"delivered_verified","retry":"unsafe"},
            "steps":[{"outcome":"succeeded","mechanism":"semantic_api","verified":true}],
            "post_state":{"role":role,"states":after},
            "details":{"verification_scope":"element_state"}
        });
        Self {
            app,
            before,
            after,
            receipt,
            sent: Cell::new(false),
            ax_value: None,
        }
    }
}

impl Driver for ControlTest {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], text: Option<&str>) -> native::Reply<T> {
        assert!(text.is_none() && !args.contains(&"--headed"));
        let value = match args[0] {
            "get" if args[3] == "value" => {
                assert_eq!(args, ["get", "@s123:e1", "--property", "value"]);
                let states = if self.sent.get() {
                    &self.after
                } else {
                    &self.before
                };
                let checked = states.as_array().unwrap().contains(&json!("checked"));
                let value = self
                    .ax_value
                    .clone()
                    .unwrap_or_else(|| json!(if checked { "1" } else { "0" }));
                json!({"ref":args[1],"property":"value","value":value})
            }
            "get" => {
                assert_eq!(args, ["get", "@s123:e1", "--property", "states"]);
                let data = if self.sent.get() {
                    &self.after
                } else {
                    &self.before
                };
                json!({"ref":args[1],"property":"states","value":data})
            }
            "check" | "uncheck" | "expand" | "collapse" | "toggle" => {
                assert_eq!(args, [self.receipt["action"].as_str().unwrap(), "@s123:e1"]);
                assert!(!self.sent.replace(true));
                self.receipt.clone()
            }
            "click" | "wait" => panic!("unexpected action {args:?}"),
            _ => return self.app.invoke(args, text),
        };
        let reply = json!({"version":"2.7","command":args[0],"ok":true,"data":value});
        native::decode(args[0], true, &serde_json::to_vec(&reply).unwrap())
    }
}

#[test]
fn state_steps_require_every_receipt_and_an_independent_readback() {
    for (role, kind, command, before, after) in [
        (
            "checkbox",
            Kind::AppCheckOn,
            "check",
            json!([]),
            json!(["checked"]),
        ),
        (
            "switch",
            Kind::AppCheckOff,
            "uncheck",
            json!(["checked"]),
            json!([]),
        ),
        (
            "treeitem",
            Kind::AppExpand,
            "expand",
            json!(["collapsed"]),
            json!(["expanded"]),
        ),
        (
            "disclosure",
            Kind::AppCollapse,
            "collapse",
            json!(["expanded"]),
            json!(["collapsed"]),
        ),
    ] {
        for change in [
            "none",
            "skipped",
            "unverified",
            "mismatch",
            "post",
            "mechanism",
            "unknown",
            "stale",
        ] {
            let start = if change == "skipped" {
                after.clone()
            } else {
                before.clone()
            };
            let mut driver = ControlTest::new(role, command, start, after.clone());
            if after == json!([]) {
                driver.receipt["post_state"]
                    .as_object_mut()
                    .unwrap()
                    .remove("states");
            }
            let step = driver.app.step(kind, "筛选");
            let report = preflight::check(&driver, &[probe("工具", kind, "筛选")]).remove(0);
            assert!(report.ready);
            let preview = prepare_preview(&driver, &step, "").unwrap();
            assert!(preview.fill.is_none() && !preview.foreground_available && !driver.sent.get());
            match change {
                "skipped" => {
                    driver.receipt["disposition"] =
                        json!({"delivery":"not_delivered","retry":"safe"});
                    driver.receipt["steps"] =
                        json!([{"outcome":"skipped","verified":true,"label":"AlreadyInState"}]);
                }
                "unverified" => {
                    driver.receipt["disposition"]["delivery"] = json!("delivered_unverified")
                }
                "mismatch" => driver.after = before.clone(),
                "post" => driver.receipt["post_state"]["states"] = before.clone(),
                "mechanism" => {
                    driver.receipt["steps"][0]["mechanism"] = json!("physical_synthetic")
                }
                "unknown" => driver.after = json!(["indeterminate"]),
                "stale" => driver.before = after.clone(),
                _ => {}
            }
            let result = dispatch(&driver, &step, "", &preview.detail);
            match change {
                "none" | "skipped" => result.unwrap(),
                "stale" => assert!(matches!(result, Err(DispatchError::Blocked(_)))),
                _ => assert!(
                    matches!(result, Err(DispatchError::Uncertain(_))),
                    "{command}: {change}"
                ),
            }
            assert_eq!(driver.sent.get(), change != "stale");
        }
    }
}

#[test]
fn mixed_disabled_ambiguous_or_unsupported_controls_never_trigger_a_toggle() {
    for (role, kind, states) in [
        ("switch", Kind::AppCheckOff, json!(["indeterminate"])),
        ("checkbox", Kind::AppCheckOn, json!(["disabled"])),
        ("radiobutton", Kind::AppCheckOn, json!([])),
        ("button", Kind::AppCheckOn, json!([])),
        ("treeitem", Kind::AppExpand, json!([])),
        (
            "treeitem",
            Kind::AppCollapse,
            json!(["collapsed", "expanded"]),
        ),
    ] {
        let mut d = ControlTest::new(role, "check", states, json!([]));
        if matches!(role, "radiobutton" | "button") {
            d.app.snapshot["tree"]["children"][0]["available_actions"] = json!(["Click", "Toggle"]);
        }
        let report = preflight::check(&d, &[probe("工具", kind, "筛选")]).remove(0);
        assert!(!report.ready && !report.deferred);
        assert!(prepare_preview(&d, &d.app.step(kind, "筛选"), "").is_err());
        assert!(!d.sent.get());
    }
}

#[test]
fn ax_missing_or_conflicting_value_cannot_be_treated_as_unchecked() {
    for value in [
        json!(null),
        json!(""),
        json!("2"),
        json!("yes"),
        json!("mixed"),
    ] {
        let mut d = ControlTest::new("checkbox", "check", json!([]), json!(["checked"]));
        d.app.snapshot["tree"]["children"][0]["native_id"] =
            json!({"kind":"ax_identifier","value":"filter"});
        d.ax_value = Some(value);
        let step = d.app.step(Kind::AppCheckOn, "#filter");
        assert!(!preflight::check(&d, &[probe("工具", step.kind, "#filter")])[0].ready);
        assert!(prepare_preview(&d, &step, "").is_err());
        assert!(!d.sent.get());
    }
}

#[test]
fn expansion_can_reveal_hidden_controls_but_never_authorizes_them() {
    let mut d = ControlTest::new(
        "treeitem",
        "expand",
        json!(["collapsed"]),
        json!(["expanded"]),
    );
    d.app.snapshot["tree"]["children"][0]["children"] = json!([
        {"role":"checkbox","name":"仅显示我的任务","states":["hidden"],"ref_id":"@s123:e2","available_actions":["Toggle"]},
        {"role":"checkbox","name":"锁定","states":["secure","hidden"],"ref_id":"@s123:e3","available_actions":["Toggle"]},
        {"role":"checkbox","name":"禁用","states":["hidden","disabled"],"ref_id":"@s123:e4","available_actions":["Toggle"]}
    ]);
    let probes = [
        probe("工具", Kind::AppExpand, "筛选"),
        probe("工具", Kind::AppCheckOn, "仅显示我的任务"),
        probe("工具", Kind::AppCheckOn, "锁定"),
        probe("工具", Kind::AppCheckOn, "禁用"),
        probe("工具", Kind::AppClick, "禁用"),
    ];
    let reports = preflight::check(&d, &probes);
    assert!(reports[0].ready);
    assert!(!reports[1].ready && reports[1].deferred);
    assert!(!reports[2].ready && !reports[2].deferred);
    assert!(!reports[3].ready && !reports[3].deferred);
    assert!(!reports[4].ready && !reports[4].deferred);
    assert!(!preflight::check(&d, &probes[1..])[0].deferred);
    assert!(prepare_preview(&d, &d.app.step(Kind::AppCheckOn, "仅显示我的任务"), "").is_err());
    assert!(!d.sent.get());
}

#[test]
fn only_an_explicit_inversion_uses_toggle_and_requires_a_changed_result() {
    for (before, after) in [
        (json!([]), json!(["checked"])),
        (json!(["checked"]), json!([])),
    ] {
        let d = ControlTest::new("switch", "toggle", before, after);
        let step = d.app.step(Kind::AppToggle, "筛选");
        let p = prepare_preview(&d, &step, "").unwrap();
        assert!(matches!(
            execute(&d, &step, "", &p, false),
            Ok(Outcome::Done(_))
        ));
        assert!(d.sent.get());
    }
    let mut d = ControlTest::new("switch", "toggle", json!([]), json!(["checked"]));
    let step = d.app.step(Kind::AppToggle, "筛选");
    let p = prepare_preview(&d, &step, "").unwrap();
    d.before = json!(["checked"]);
    assert!(matches!(
        execute(&d, &step, "", &p, false),
        Err(DispatchError::Blocked(_))
    ));
    assert!(!d.sent.get());
}
