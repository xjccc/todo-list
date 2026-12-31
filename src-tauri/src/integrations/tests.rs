use super::*;

fn configured() -> Credentials {
    Credentials::default()
        .updated(
            "org-1".into(),
            Some("pt-private".into()),
            Some("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private".into()),
            Some("https://example.invalid/private?code=abc".into()),
            "",
        )
        .unwrap()
}

#[test]
fn only_non_sensitive_connection_metadata_crosses_ipc() {
    let credentials = configured();
    let json = serde_json::to_value(credentials.profile()).unwrap();
    assert_eq!(
        json,
        json!({
            "organizationId":"org-1",
            "hasToken":true, "hasWecom":true, "hasWebhook":true,
            "revision": credentials.revision
        })
    );
    assert!(!json.to_string().contains("private"));
    let connections = Connections(credentials);
    for kind in ["workitem", "createWorkitem", "pipeline", "wecom", "webhook"] {
        connections.ready(kind).unwrap();
        assert!(Connections(Credentials::default()).ready(kind).is_err());
    }
    assert!(connections.ready("unknown").is_err());
}

#[test]
fn partial_edits_handle_clear_keep_and_stale_confirmations() {
    let prior = configured();
    let kept = prior
        .updated("org-1".into(), None, None, None, &prior.revision)
        .unwrap();
    assert!(prior == kept);
    let next = prior
        .updated(
            "org-2".into(),
            None,
            Some(String::new()),
            None,
            &prior.revision,
        )
        .unwrap();
    assert_ne!(prior.revision, next.revision);
    assert!(next.token.is_empty() && next.wecom.is_empty());
    assert_eq!(next.webhook, prior.webhook);
    assert!(
        next.updated("org-1".into(), None, None, None, &prior.revision)
            .is_err()
    );
    let cleared = next
        .updated("".into(), None, None, Some(String::new()), &next.revision)
        .unwrap();
    assert!(!cleared.revision.is_empty());
    assert!(!cleared.profile().has_webhook);
}

#[test]
fn bad_credentials_and_wecom_destinations_are_rejected_without_echo() {
    let prior = configured();
    for address in [
        "http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private",
        "https://qyapi.weixin.qq.com.example.invalid/cgi-bin/webhook/send?key=private",
        "https://qyapi.weixin.qq.com:8443/cgi-bin/webhook/send?key=private",
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=",
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=a&key=private",
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private#fragment",
    ] {
        let err = prior
            .updated(
                "a".into(),
                None,
                Some(address.into()),
                None,
                &prior.revision,
            )
            .err()
            .unwrap();
        assert!(!err.contains("private"));
    }
    for address in [
        "http://example.invalid/x",
        "https://name:private@example.invalid",
        "https://example.invalid/x y",
        "https://example.invalid/x#y",
        "file:///tmp/x",
    ] {
        assert!(https(address).is_err());
    }
    for (org, token) in [
        ("", "pt-private"),
        ("org", "token\nprivate"),
        ("org/x", "pt-private"),
    ] {
        assert!(
            prior
                .updated(org.into(), Some(token.into()), None, None, &prior.revision)
                .is_err()
        );
    }
}

#[test]
fn wecom_requires_an_explicit_success_code_and_ignores_server_text() {
    wecom_result(br#"{"errcode":0,"errmsg":"ok"}"#).unwrap();
    for response in [
        r#"{"errcode":123,"errmsg":"private"}"#,
        r#"{"errcode":"0"}"#,
        "{}",
        "not-json",
        "",
    ] {
        assert!(
            !wecom_result(response.as_bytes())
                .unwrap_err()
                .contains("private")
        );
    }
}

#[tokio::test]
async fn webhook_accepts_large_success_bodies_but_receipts_remain_bounded() {
    let response: Response = tauri::http::Response::builder()
        .status(202)
        .body(vec![0u8; 1024 * 1024 + 1])
        .unwrap()
        .into();
    check_status(&response).unwrap();
    assert!(
        read_receipt(response)
            .await
            .unwrap_err()
            .contains("大小限制")
    );
}

#[test]
fn webhook_rejects_redirects_and_http_errors_without_echoing_the_body() {
    for (status, hint) in [
        (302, "HTTP 302"),
        (401, "认证"),
        (403, "权限"),
        (503, "HTTP 503"),
    ] {
        let response = tauri::http::Response::builder()
            .status(status)
            .body("private")
            .unwrap();
        let error = check_status(&response.into()).unwrap_err();
        assert!(error.contains(hint) && !error.contains("private"));
    }
}
