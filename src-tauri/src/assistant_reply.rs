//! Only local diagnostics may leave the HTTP boundary. A provider can echo
//! credentials, prompts or private task data even in the error code or parameter.
use crate::storage::Result;
use serde_json::Value;

pub(super) async fn read(mut response: reqwest::Response, has_image: bool) -> Result<Value> {
    let status = response.status().as_u16();
    let success = response.status().is_success();
    let limit = if success { 256 * 1024 } else { 16 * 1024 };
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(None) => break,
            Ok(Some(chunk)) if bytes.len().saturating_add(chunk.len()) <= limit => {
                bytes.extend_from_slice(&chunk);
            }
            // Even an unreadable error page still has a useful HTTP status.
            _ if !success => return Err(http_error(status, &[])),
            Ok(Some(_)) => return Err("AI 回复超过安全大小限制".into()),
            Err(_) => return Err("读取 AI 回复失败，不会自动重试".into()),
        }
    }
    if !success {
        return Err(if has_image && rejects_images(status, &bytes) {
            super::image::UNSUPPORTED.into()
        } else {
            http_error(status, &bytes)
        });
    }
    let result: Value =
        serde_json::from_slice(&bytes).map_err(|_| "AI 服务回复格式错误，请检查接口地址")?;
    if has_image && result.get("error").is_some() && rejects_images(400, &bytes) {
        return Err(super::image::UNSUPPORTED.into());
    }
    Ok(result)
}

fn rejects_images(status: u16, bytes: &[u8]) -> bool {
    if !matches!(status, 400 | 415 | 422) {
        return false;
    }
    let body = serde_json::from_slice::<Value>(bytes).unwrap_or_default();
    let error = body.get("error").unwrap_or(&body);
    let code = error["code"].as_str().unwrap_or_default();
    let param = error["param"].as_str().unwrap_or_default();
    let message = error["message"]
        .as_str()
        .or_else(|| error.as_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mentions = |words: &[&str]| words.iter().any(|word| message.contains(word));
    if matches!(
        code,
        "unsupported_image"
            | "vision_not_supported"
            | "image_not_supported"
            | "unsupported_modality"
    ) {
        return true;
    }
    // Only an unsupported input type blocks this model. A malformed or
    // oversized attachment, quota failure or invalid model is a different error.
    if code.starts_with("invalid_image")
        || matches!(
            code,
            "context_length_exceeded" | "model_not_found" | "insufficient_quota"
        )
        || mentions(&[
            "format",
            "too large",
            "too small",
            "size",
            "dimensions",
            "corrupt",
            "invalid image",
            "decode",
            "base64",
            "mime",
            "格式",
            "大小",
            "损坏",
            "分辨率",
            "过大",
        ])
    {
        return false;
    }
    mentions(&[
        "only supports text",
        "only support text",
        "only accepts text",
        "text-only",
        "text only",
        "仅支持文本",
        "只支持文本",
        "只支持纯文本",
    ]) || (param.contains("content") || message.contains("content"))
        && mentions(&[
            "must be a string",
            "must be string",
            "expected a string",
            "should be a string",
            "必须是字符串",
        ])
        || (param.contains("image_url")
            || mentions(&["image", "vision", "multimodal", "图片", "图像", "多模态"]))
            && (matches!(code, "unsupported_parameter" | "unsupported_value")
                || mentions(&[
                    "not support",
                    "unsupported",
                    "not allowed",
                    "not accept",
                    "only supported by",
                    "不支持",
                    "不接受",
                ]))
}

fn http_error(status: u16, bytes: &[u8]) -> String {
    let json = serde_json::from_slice::<Value>(bytes).unwrap_or_default();
    let error = &json["error"];
    let code = error["code"].as_str().or_else(|| error["type"].as_str());
    let param = error["param"].as_str();
    let detail = match (status, code, param) {
        (401, _, _) => "认证失败，请核对当前服务商的 API Key",
        (402, _, _) | (429, Some("insufficient_quota" | "billing_hard_limit_reached"), _) => {
            "服务商额度不足，请查看账户余额或项目预算"
        }
        (429, _, _) => "请求受限，请检查服务商的速率限制或额度",
        (400 | 403 | 404 | 422, Some("model_not_found"), _) => {
            "模型不存在或当前项目无权使用，请核对模型名称与访问权限"
        }
        (403, _, _) => "服务商拒绝访问，请核对项目、模型与密钥权限",
        (404 | 405, _, _) => "未找到接口，请核对服务地址和模型是否支持 Chat Completions",
        (400 | 422, _, Some("model")) => "模型参数无效，请核对模型名称和支持的接口",
        (400 | 422, Some("context_length_exceeded"), _) => "输入超出模型上下文，请缩短内容",
        (400 | 422, _, Some("max_tokens")) => "服务商拒绝 max_tokens，请检查输出上限参数兼容性",
        (400 | 422, _, Some("max_completion_tokens")) => {
            "服务商拒绝 max_completion_tokens，请检查模型与接口是否匹配"
        }
        (400 | 422, _, _) => "请求参数不受支持，请核对模型与 Chat Completions 接口",
        (408 | 504, _, _) => "服务商响应超时，可能产生用量，不会自动重试",
        (413, _, _) => "请求内容过长，请缩短输入",
        (500..=599, _, _) => "服务商暂时无法处理请求，请稍后再试",
        (300..=399, _, _) => "接口要求跳转，请核对服务地址。未向新地址发送密钥",
        _ => "请求未成功，请核对服务地址和模型",
    };
    format!("AI 请求失败（HTTP {status}）。{detail}")
}

// Reconcile usage and recheck the active configuration before accepting text.
// A truncated answer is never a valid plan, even when part of it parses.
pub(super) fn content(json: &Value) -> Result<String> {
    let choice = &json["choices"][0];
    match choice["finish_reason"].as_str() {
        Some("length") => return Err("AI 回复达到输出上限，请精简要求或更换模型".into()),
        Some("content_filter") => return Err("服务商已过滤此次回复，请调整输入".into()),
        _ => {}
    }
    if choice["message"]["refusal"]
        .as_str()
        .is_some_and(|v| !v.is_empty())
    {
        return Err("模型未接受此次请求，请调整输入".into());
    }
    choice["message"]["content"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "AI 未返回有效内容，请检查模型与接口格式".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn image_rejection_does_not_expose_remote_text_or_affect_text_errors() {
        for (status, error) in [
            (
                400,
                json!({"param":"messages[1].content[1].image_url","code":"unsupported_parameter","message":"private"}),
            ),
            (
                422,
                json!({"message":"Model does not support images. private"}),
            ),
            (400, json!({"message":"当前模型不支持多模态输入 private"})),
            (
                400,
                json!({"message":"This model only supports text input"}),
            ),
            (
                422,
                json!({"message":"messages[1].content must be a string"}),
            ),
            (
                400,
                json!({"param":"messages[1].content","message":"Expected a string, but got an array"}),
            ),
            (
                200,
                json!({"code":"unsupported_modality","message":"private"}),
            ),
        ] {
            let response = || {
                tauri::http::Response::builder()
                    .status(status)
                    .body(json!({"error":error}).to_string())
                    .unwrap()
                    .into()
            };
            assert_eq!(
                read(response(), true).await.unwrap_err(),
                super::super::image::UNSUPPORTED
            );
            if status != 200 {
                let text = read(response(), false).await.unwrap_err();
                assert!(text.contains("HTTP") && !text.contains("private"));
            }
        }
        for message in [
            "Unsupported image format",
            "image_url too large",
            "invalid image",
            "image_url is corrupt",
            "图片格式不支持",
        ] {
            let body =
                json!({"error":{"param":"messages[1].content[1].image_url","message":message}});
            assert!(!rejects_images(400, body.to_string().as_bytes()));
        }
        let response = tauri::http::Response::builder()
            .status(401)
            .body(json!({"error":{"param":"image_url"}}).to_string())
            .unwrap();
        assert!(
            read(response.into(), true)
                .await
                .unwrap_err()
                .contains("认证失败")
        );
    }

    #[test]
    fn http_failures_keep_status_without_reflecting_remote_text() {
        for (status, code, param, hint) in [
            (400, "unsupported_parameter", "max_tokens", "max_tokens"),
            (
                400,
                "unsupported_parameter",
                "max_completion_tokens",
                "max_completion_tokens",
            ),
            (400, "context_length_exceeded", "messages", "上下文"),
            (401, "invalid_api_key", "private", "API Key"),
            (403, "private", "private", "权限"),
            (404, "model_not_found", "private", "模型不存在"),
            (404, "private", "private", "Chat Completions"),
            (429, "insufficient_quota", "private", "余额"),
            (429, "rate_limit_exceeded", "private", "速率"),
            (422, "private", "private", "参数"),
            (503, "private", "private", "稍后"),
        ] {
            let body = json!({"error":{"code":code,"message":"private","param":param}});
            let detail = http_error(status, body.to_string().as_bytes());
            assert!(detail.contains(&format!("HTTP {status}")) && detail.contains(hint));
            assert!(!detail.contains("private"));
        }
        for data in ["", "<html>private</html>", r#"{"error":"private"}"#] {
            assert_eq!(http_error(502, data.as_bytes()), http_error(502, &[]));
        }
    }

    #[test]
    fn incomplete_or_refused_content_never_reaches_a_parser_or_repair_request() {
        let mut reply = json!({"choices":[{"message":{"content":"private"}}]});
        assert_eq!(content(&reply).unwrap(), "private");
        for reason in ["length", "content_filter"] {
            reply["choices"][0]["finish_reason"] = json!(reason);
            assert!(!content(&reply).unwrap_err().contains("private"));
        }
        reply["choices"][0]["finish_reason"] = json!("stop");
        reply["choices"][0]["message"]["refusal"] = json!("private");
        assert!(!content(&reply).unwrap_err().contains("private"));
        assert!(content(&json!({})).is_err());
    }
}
