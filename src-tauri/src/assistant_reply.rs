//! Only local diagnostics may leave the HTTP boundary. A provider can echo
//! credentials, prompts or private task data even in the error code or parameter.
use crate::storage::Result;
use serde_json::Value;

pub(super) async fn read(mut response: reqwest::Response) -> Result<Value> {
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
        return Err(http_error(status, &bytes));
    }
    serde_json::from_slice(&bytes).map_err(|_| "AI 服务回复格式错误，请检查接口地址".into())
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
