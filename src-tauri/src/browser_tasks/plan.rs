//! The browser extension receives a closed set of operations. Web content
//! never supplies URLs, selectors, script, or authorizations.
use crate::{
    automation_plan::{Step, valid_label},
    storage::Result,
};

const INVALID_SITE: &str = "请使用不含凭据的 HTTPS 网站链接，使用默认端口，最长 2048 字节";

fn risky_route(route: &str) -> bool {
    let normalized = route
        .to_ascii_lowercase()
        .replace("sign-off", "logout")
        .replace("log-out", "logout")
        .replace("sign-out", "logout");
    normalized.split(['/', '.', '-', '_']).any(|part| {
        matches!(
            part,
            "logout"
                | "signout"
                | "delete"
                | "remove"
                | "destroy"
                | "cancel"
                | "unsubscribe"
                | "confirm"
                | "send"
                | "submit"
                | "pay"
                | "purchase"
                | "transfer"
                | "checkout"
                | "authorize"
                | "revoke"
                | "buy"
                | "支付"
                | "删除"
                | "发送"
                | "提交"
                | "注销"
                | "付款"
                | "转账"
                | "购买"
                | "退出"
                | "授权"
        )
    })
}

pub(crate) fn destination(raw: &str) -> Result<String> {
    crate::browser::validate_url(raw)?;
    let parsed = url::Url::parse(raw).map_err(|_| INVALID_SITE)?;
    let domain = parsed.domain().ok_or(INVALID_SITE)?;
    let reserved = [
        "localhost",
        "internal",
        "local",
        "home",
        "lan",
        "test",
        "invalid",
        "onion",
        "arpa",
    ];
    if !raw.starts_with("https://")
        || raw.len() > 2048
        || parsed.as_str().len() > 2048
        || parsed.port().is_some()
        || !domain.contains('.')
        || domain.len() > 253
        || !domain.ends_with(|c: char| c.is_ascii_alphabetic())
        || domain.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        || reserved.contains(&domain.rsplit('.').next().unwrap_or_default())
        || raw.contains(['{', '}'])
        || private_prompt(raw)
    {
        return Err(INVALID_SITE.into());
    }
    for raw_path in [
        Some(parsed.path()),
        parsed.fragment().and_then(|v| v.split('?').next()),
    ]
    .into_iter()
    .flatten()
    {
        let path = percent_encoding::percent_decode_str(raw_path)
            .decode_utf8()
            .map_err(|_| INVALID_SITE)?;
        if risky_route(&path) {
            return Err("请勿使用可直接更改数据或登录状态的链接".into());
        }
    }
    for part in [
        parsed.query(),
        parsed.fragment().and_then(|h| h.rsplit('?').next()),
    ]
    .into_iter()
    .flatten()
    {
        for (key, value) in url::form_urlencoded::parse(part.as_bytes()) {
            let key = key.to_ascii_lowercase();
            if ["auth", "credential", "session", "signature", "ticket"]
                .iter()
                .any(|word| key.contains(word))
                || key
                    .split(['-', '_', '.'])
                    .any(|k| matches!(k, "key" | "code" | "jwt" | "cookie" | "sig"))
                || sensitive(&key)
                || sensitive(&value)
                || risky_route(&key)
                || matches!(
                    key.as_str(),
                    "action" | "do" | "cmd" | "op" | "operation" | "method"
                ) && risky_route(&value)
            {
                return Err(INVALID_SITE.into());
            }
        }
    }
    Ok(parsed.into())
}

fn bidi(c: char) -> bool {
    matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn sensitive(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    [
        "密码",
        "验证码",
        "校验码",
        "verification code",
        "verification-code",
        "verification_code",
        "verificationcode",
        "one time code",
        "one-time-code",
        "one_time_code",
        "onetimecode",
        "私钥",
        "口令",
        "助记词",
        "密钥",
        "信用卡",
        "token",
        "secret",
        "password",
        "passwd",
        "api_key",
        "api key",
        "bearer ",
        "apikey",
        "api-key",
        "ghp_",
        "private key",
    ]
    .iter()
    .any(|word| lower.contains(word))
        || lower
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(|part| part == "otp")
        || lower
            .split("sk-")
            .skip(1)
            .any(|suffix| suffix.bytes().take_while(u8::is_ascii_alphanumeric).count() >= 12)
}

// Check the complete description, including scheme-less URLs and Chinese
// punctuation. Decoding only the apparent link would miss trailing parameters.
pub(crate) fn private_prompt(text: &str) -> bool {
    fn suspect(text: &str) -> bool {
        if sensitive(text) || text.chars().any(bidi) {
            return true;
        }
        for part in text.split(['?', '#', '&', ';', '？', '＆']) {
            let Some((key, _)) = part.split_once('=') else {
                continue;
            };
            let key = key.trim().to_ascii_lowercase();
            if ["auth", "credential", "session", "signature", "ticket"]
                .iter()
                .any(|s| key.contains(s))
                || key
                    .split(['-', '_', '.'])
                    .any(|s| matches!(s, "key" | "code" | "cookie" | "sig" | "jwt" | "otp" | "pin"))
            {
                return true;
            }
        }
        text.split("://").skip(1).any(|s| {
            s.split(|c: char| c.is_whitespace() || matches!(c, '/' | '?' | '#'))
                .next()
                .is_some_and(|authority| authority.contains('@'))
        })
    }
    if suspect(text) {
        return true;
    }
    let mut raw = text.to_owned();
    for _ in 0..2 {
        if !raw.contains('%') {
            return false;
        }
        let Ok(decoded) = percent_encoding::percent_decode_str(&raw).decode_utf8() else {
            return true;
        };
        if suspect(&decoded) {
            return true;
        }
        if decoded == raw {
            return false;
        }
        raw = decoded.into_owned();
    }
    raw.as_bytes()
        .windows(3)
        .any(|s| s[0] == b'%' && s[1..].iter().all(u8::is_ascii_hexdigit))
}

#[test]
fn prompt_check_precedes_ai_even_without_a_well_formed_link() {
    for sample in [
        "在 example.org 填入验证码「示例」",
        "读取 https://example.org/简报，草稿?ticket=example-only",
        "example.org/?a=1&code=abc",
        "https://example.org/?%2574icket=demo",
        "https://example.org/#session=demo",
        "https://test:fixture@example.org/",
    ] {
        assert!(private_prompt(sample), "{sample}");
    }
    assert!(!private_prompt(
        "https://example.org/简报，草稿?date=2027 读取网页"
    ));
    assert!(!private_prompt("完成 50% 的任务"));
}

fn validate_content(action: &str, text: &str) -> Result<()> {
    match action {
        "read" | "click" if text.is_empty() => Ok(()),
        "search" | "fill"
            if !text.trim().is_empty()
                && text.chars().count() <= 1000
                && !text
                    .chars()
                    .any(|c| bidi(c) || c.is_control() && !(action == "fill" && c == '\n'))
                && !sensitive(text) =>
        {
            Ok(())
        }
        _ => Err("读取或点击无需正文。搜索和填写需提供 1 至 1000 字的非敏感内容".into()),
    }
}

// All pages must be named up front. No templates, page-supplied links or
// redirects can extend the scope of one approval.
pub(super) fn batch(step: &Step, text: &str) -> Result<String> {
    const INVALID: &str = "连续读取仅限 2 至 4 个不同的同站 HTTPS 地址，每行一个，不可使用变量";
    if !step.target.is_empty()
        || text != step.text
        || text.len() > 1000
        || text.contains('\r')
        || sensitive(text)
    {
        return Err(INVALID.into());
    }
    let first = destination(&step.url)?;
    let origin = url::Url::parse(&first).map_err(|_| INVALID)?.origin();
    let mut urls = Vec::new();
    for value in text.split('\n') {
        let url = destination(value)?;
        if urls.len() == 3
            || url == first
            || urls.contains(&url)
            || url::Url::parse(&url).map_err(|_| INVALID)?.origin() != origin
        {
            return Err(INVALID.into());
        }
        urls.push(url);
    }
    let normalized = urls.join("\n");
    if normalized.len() > 1000 {
        return Err(INVALID.into());
    }
    Ok(normalized)
}

pub(crate) fn validate(step: &Step) -> Result<()> {
    if !step.confirm
        || step.via.is_some()
        || step.source.is_some()
        || step.source_ids.is_some()
        || [
            &step.material,
            &step.app,
            &step.project_id,
            &step.type_id,
            &step.assignee,
            &step.pipeline_id,
            &step.repo,
            &step.tag,
        ]
        .iter()
        .any(|s| !s.is_empty())
    {
        return Err("浏览器步骤必须逐步确认，不能附带其他操作参数".into());
    }
    if step.field == "readBatch" {
        return batch(step, &step.text).map(drop);
    }
    destination(&step.url)?;
    if (!step.target.is_empty() || matches!(step.field.as_str(), "fill" | "click"))
        && (!valid_label(&step.target, 100)
            || step.target.contains(['{', '}'])
            || sensitive(&step.target))
    {
        return Err("请指定唯一的非敏感控件名称，最多 100 字".into());
    }
    if step.field == "click"
        && [
            "发送",
            "删除",
            "付款",
            "支付",
            "下单",
            "提交",
            "确认购买",
            "转账",
            "授权",
            "登录",
            "注销",
            "移除",
            "购买",
            "submit",
            "send",
            "delete",
            "buy",
            "pay",
            "transfer",
        ]
        .iter()
        .any(|s| step.target.to_lowercase().contains(s))
    {
        return Err("该按钮可能执行敏感操作，请手动核对并处理".into());
    }
    if step
        .text
        .replace("{{待办.标题}}", "")
        .replace("{{上一步.结果}}", "")
        .contains(['{', '}'])
    {
        return Err("仅支持待办标题或上一步结果".into());
    }
    validate_content(&step.field, &step.text)
}

pub(crate) fn rendered(step: &Step, text: &str) -> Result<()> {
    if step.field == "readBatch" {
        return batch(step, text).map(drop);
    }
    validate_content(&step.field, text)
}

pub(crate) fn describe(step: &Step, text: &str) -> String {
    let action = match step.field.as_str() {
        "read" => "读取网页，正文最多 4000 字，将保存在本机执行记录",
        "readBatch" => "同站连续读取，本次仅访问列出的页面，合计最多 4000 字",
        "search" => "站内搜索，搜索词将发送至此网站",
        "fill" => "填写空白文本框，网站可能自动保存，不自动提交",
        "click" => "点击页面控件，网站可能立即执行操作",
        _ => "无效操作",
    };
    let mut detail = format!(
        "Chrome · {action}\n{}\n使用当前已连接的 Chrome 登录态，仅在后台标签操作。首次访问请点击扩展授权。",
        step.url
    );
    if !step.target.is_empty() {
        detail.push_str(&format!("\n控件 · {}", step.target));
    }
    if step.field == "readBatch" {
        detail.push_str(&format!(
            "\n其余页面（共 {} 页）\n{text}",
            text.lines().count() + 1
        ));
    } else if !text.is_empty() {
        detail.push_str(&format!("\n内容 · {text}"));
    }
    detail
}

#[test]
fn batch_reads_only_exact_explicit_same_site_pages() {
    let description = "https://example.org/a 连续读取 https://example.org https://example.org/c";
    let draft = crate::automation_language::parse(description).unwrap();
    let mut step = draft.steps[0].clone();
    assert_eq!(step.field, "readBatch");
    let expected = "https://example.org/\nhttps://example.org/c";
    assert_eq!(batch(&step, &step.text).unwrap(), expected);
    assert!(describe(&step, &step.text).contains("共 3 页"));
    assert!(rendered(&step, "https://example.org/b").is_err());
    for bad in [
        "",
        "https://example.org/a",
        "https://example.org\nhttps://example.org/",
        "https://example.org/b\n",
        "https://example.org/b\nhttps://other.org/b",
        "https://example.org/{{待办.标题}}",
        "https://example.org/?ticket=demo",
        "https://example.org/b\nhttps://example.org/c\nhttps://example.org/d\nhttps://example.org/e",
    ] {
        step.text = bad.to_string();
        assert!(step.validate().is_err(), "{bad}");
    }
}
