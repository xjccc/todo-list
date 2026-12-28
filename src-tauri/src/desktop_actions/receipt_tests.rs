use super::{DispatchError, decode};
use serde_json::{Value, json};

fn failure(command: &str, delivery: &str, retry: &str, details: Value) -> DispatchError {
    let response = json!({"version":"2.7","command":command,"ok":false,"error":{
        "code":"ACTION_FAILED","message":"private","platform_detail":"private",
        "disposition":{"delivery":delivery,"retry":retry},"details":details
    }});
    decode::<Value>(command, false, &serde_json::to_vec(&response).unwrap()).unwrap_err()
}

#[test]
fn readback_diagnosis_never_retries_or_uses_the_field_value() {
    for command in ["set-value", "type"] {
        let mut details = json!({
            "kind":"post_action_verification",
            "after_action":{"action":command,
                "disposition":{"delivery":"delivered_unverified","retry":"unsafe"},
                "steps":[{"label":"private"}]}
        });
        let check = |details: &Value, expected: &str| {
            let error = failure(command, "delivered_unverified", "unsafe", details.clone());
            assert!(matches!(error, DispatchError::Uncertain(_)));
            let reason = error.message();
            assert!(
                reason.contains(expected) && reason.contains("ACTION_FAILED"),
                "{reason}"
            );
            assert!(reason.contains("勿重复") && !reason.contains("private"));
        };
        check(&details, "回读控件失败");
        details["post_state"] = json!({"role":"textfield"});
        check(&details, "与预期不符");
        details["post_state"] = json!({"role":"combobox","value":"private"});
        details["after_action"]["disposition"]["delivery"] = json!("delivered_verified");
        check(&details, "内容已变化");
        details["after_action"]["disposition"]["retry"] = json!("safe");
        check(&details, "未能核实");
        details["after_action"]["disposition"]["retry"] = json!("unsafe");
        details["post_state"] = json!({"role":"private"});
        check(&details, "未能核实");
        details["post_state"] = json!({"role":"textfield"});
        details["after_action"]["action"] = json!("click");
        check(&details, "未能核实");
        check(&json!({"kind":"post_action_verification"}), "回读");
    }
}

#[test]
fn focus_cannot_send_text_but_typing_may_have_done_so() {
    let error = failure("focus", "delivered_unverified", "unsafe", json!({}));
    assert!(matches!(error, DispatchError::Blocked(reason) if reason.contains("未发送正文")));
    assert!(matches!(decode::<Value>("focus", false, b"invalid"),
        Err(DispatchError::Blocked(reason)) if reason.contains("未发送正文")));
    let refused = failure("type", "not_delivered", "safe", json!({}));
    assert!(
        matches!(refused, DispatchError::Blocked(reason) if reason.contains("后台插入指令未发出"))
    );
    let unknown = failure("type", "delivery_uncertain", "unsafe", json!({}));
    assert!(matches!(unknown, DispatchError::Uncertain(reason) if reason.contains("勿重复")));
    let inconsistent = failure(
        "type",
        "not_delivered",
        "safe",
        json!({"physical_delivery_started":true}),
    );
    assert!(matches!(inconsistent, DispatchError::Uncertain(_)));
}

#[test]
fn typing_errors_name_only_the_requested_mode() {
    for (headed, expected) in [(true, "前台输入"), (false, "后台插入")] {
        let reply = json!({"version":"2.7","command":"type","ok":false,"error":{
            "code":"ACTION_FAILED","disposition":{"delivery":"delivered_unverified","retry":"unsafe"},
            "details":{"kind":"post_action_verification","post_state":{"role":"textfield","value":"private"},
                "after_action":{"action":"type","disposition":{"delivery":"delivered_unverified","retry":"unsafe"}}}
        }});
        let error = super::decode_reply::<Value>(
            "type",
            headed,
            false,
            &serde_json::to_vec(&reply).unwrap(),
        )
        .unwrap_err();
        let DispatchError::Uncertain(reason) = error else {
            panic!("unverified input must stop")
        };
        assert!(reason.starts_with(expected) && reason.contains("内容与预期不符"));
        assert!(!reason.contains("private"));
    }
}
