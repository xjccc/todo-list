use super::*;
use std::cell::Cell;

const TEXT: &str = "TL-080";

struct Field {
    fixture: Fixture,
    blank: bool,
    receipt: Value,
    read: Value,
    calls: Cell<usize>,
}

impl Field {
    fn new(app: &str) -> Self {
        let mut fixture = Fixture::new(app);
        fixture.snapshot["tree"]["children"][1]["available_actions"] =
            json!(["SetValue", "TypeText", "SetFocus"]);
        Self {
            fixture,
            blank: true,
            receipt: json!({"action":"type","disposition":{"delivery":"delivered_verified","retry":"unsafe"},
                "steps":[{"label":if app.ends_with(".exe") {"Win32.EM_REPLACESEL.insert"} else {"AXSelectedText"},
                    "outcome":"succeeded","mechanism":"semantic_api","verified":false}],
                "details":{"verification_scope":"element_value"}}),
            read: json!({"ref":"@s123:e2","property":"value","value":TEXT}),
            calls: Cell::new(0),
        }
    }

    fn step(&self) -> Step {
        self.fixture.step(Kind::AppFill, "#title")
    }

    fn current_ref(&self) -> &str {
        self.fixture.snapshot["tree"]["children"][1]["ref_id"]
            .as_str()
            .unwrap()
    }
}

impl Driver for Field {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], text: Option<&str>) -> native::Reply<T> {
        assert!(!args.contains(&"--headed"));
        assert!(!args.contains(&TEXT));
        if args[0] != "type" {
            assert!(text.is_none());
        }
        let data = match args[0] {
            "wait" if args[4] == "value" => {
                assert_eq!(&args[5..7], ["--value", ""]);
                json!({"found":self.blank,"ref":args[2],"predicate":"value","observed":{
                    "matched":self.blank,"value_present":true,"value_chars":if self.blank{0}else{7},"expected_chars":0}})
            }
            "type" => {
                assert_eq!(args, ["type", self.current_ref(), "--stdin"]);
                assert_eq!(text, Some(TEXT));
                assert_eq!(self.calls.replace(1), 0);
                self.receipt.clone()
            }
            "get" => {
                assert_eq!(args, ["get", self.current_ref(), "--property", "value"]);
                assert_eq!(self.calls.get(), 1);
                self.read.clone()
            }
            "focus" | "set-value" | "click" => panic!("unexpected write {args:?}"),
            _ => return self.fixture.invoke(args, text),
        };
        let envelope = json!({"version":"2.7","command":args[0],"ok":true,"data":data});
        native::decode(args[0], true, &serde_json::to_vec(&envelope).unwrap())
    }
}

#[test]
fn empty_field_prefers_verified_single_insert_with_a_fresh_ref() {
    for app in ["编辑器", "Writer.exe"] {
        let mut field = Field::new(app);
        let step = field.step();
        let report = preflight::check(&field, &[probe(app, Kind::AppFill, "#title")]).remove(0);
        assert!(report.ready && report.detail.contains("后台插入"));
        let preview = prepare_preview(&field, &step, TEXT).unwrap();
        assert!(preview.fill == Some(FillMethod::Insert) && preview.foreground_available);
        assert_eq!(field.calls.get(), 0);
        assert!(
            field
                .fixture
                .commands
                .borrow()
                .iter()
                .any(|args| args[0] == "wait" && args[6] == "type")
        );
        field.fixture.snapshot["snapshot_id"] = json!("new");
        field.fixture.snapshot["tree"]["children"][1]["ref_id"] = json!("@new:e2");
        field.read["ref"] = json!("@new:e2");
        assert!(matches!(
            execute(&field, &step, TEXT, &preview, false),
            Ok(Outcome::Done(_))
        ));
        assert_eq!(field.calls.get(), 1);
    }
}

#[test]
fn insertion_only_fields_never_become_replacement_targets() {
    let mut field = Field::new("编辑器");
    field.fixture.snapshot["tree"]["children"][1]["available_actions"] = json!(["TypeText"]);
    let step = field.step();
    let preview = prepare_preview(&field, &step, TEXT).unwrap();
    assert!(preview.fill == Some(FillMethod::Insert) && !preview.foreground_available);
    assert!(dispatch(&field, &step, TEXT, &preview.detail).is_err());
    assert!(prepare_preview(&field, &step, "换\n行").is_err());
    field.blank = false;
    assert!(prepare_preview(&field, &step, TEXT).is_err());
    assert!(!preflight::check(&field, &[probe("编辑器", Kind::AppFill, "#title")])[0].ready);
    assert_eq!(field.calls.get(), 0);
}

#[test]
fn lost_capability_or_new_contents_cannot_change_an_accepted_insert_to_a_replace() {
    for change in [
        "filled", "lost", "live", "cell", "combobox", "secure", "tab",
    ] {
        let mut field = Field::new("编辑器");
        let step = field.step();
        let preview = prepare_preview(&field, &step, TEXT).unwrap();
        let tree = &mut field.fixture.snapshot["tree"];
        let target = &mut tree["children"][1];
        match change {
            "filled" => field.blank = false,
            "lost" => target["available_actions"] = json!(["SetValue"]),
            "live" => {
                field.fixture.live = Some(
                    json!({"ref":"@other:e2","predicate":"actionable","found":true,"observed":{"actionable":true}}),
                )
            }
            "cell" => {
                *target = json!({"role":"cell","children":[{"role":"group","children":[target]}]})
            }
            "combobox" => target["role"] = json!("combobox"),
            "secure" => target["states"] = json!(["secure"]),
            "tab" => tree["children"][0]["states"] = json!(["selected"]),
            _ => unreachable!(),
        }
        if !matches!(change, "tab" | "secure") {
            assert_ne!(
                prepare_preview(&field, &step, TEXT).unwrap().fill,
                Some(FillMethod::Insert)
            );
        }
        assert!(
            matches!(
                input::insert(&field, &step, TEXT, &preview.detail),
                Err(DispatchError::Blocked(_))
            ),
            "{change}"
        );
        assert_eq!(field.calls.get(), 0);
    }
}

#[test]
fn ambiguous_insert_receipts_or_partial_readback_stop_after_one_request() {
    for change in [
        "action", "retry", "delivery", "physical", "missing", "multiple", "scope", "conflict",
        "partial", "property", "stale",
    ] {
        let mut field = Field::new("Writer.exe");
        let step = field.step();
        let preview = prepare_preview(&field, &step, TEXT).unwrap();
        let receipt = &mut field.receipt;
        match change {
            "action" => receipt["action"] = json!("set-value"),
            "retry" => receipt["disposition"]["retry"] = json!("safe"),
            "delivery" => receipt["disposition"]["delivery"] = json!("delivered_unverified"),
            "physical" => receipt["steps"][0]["mechanism"] = json!("physical_synthetic"),
            "missing" => receipt["steps"] = json!([]),
            "multiple" => receipt["steps"] = json!([receipt["steps"][0], receipt["steps"][0]]),
            "scope" => receipt["details"]["verification_scope"] = json!("unavailable"),
            "conflict" => {
                receipt["details"]["verification_reason"] = json!("postcondition_mismatch")
            }
            "partial" => field.read["value"] = json!("private"),
            "property" => field.read["property"] = json!("name"),
            "stale" => field.read["ref"] = json!("@other:e2"),
            _ => unreachable!(),
        }
        let Err(DispatchError::Uncertain(detail)) =
            input::insert(&field, &step, TEXT, &preview.detail)
        else {
            panic!("{change}")
        };
        assert!(detail.contains("后台插入") && !detail.contains("private"));
        assert_eq!(field.calls.get(), 1);
    }
}
