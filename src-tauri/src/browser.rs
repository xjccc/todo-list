//! Only explicit HTTPS links reach Chrome. Draft contents stay out of URLs
//! and process arguments, and reach the extension via a user-initiated paste.
#[path = "browser/chrome.rs"]
pub(crate) mod chrome;

use crate::storage::Result;
use url::Url;

fn chrome_url(raw: &str) -> Result<Url> {
    const INVALID: &str = "请填写不含账号、密码或空白的完整 HTTPS 地址";
    let (scheme, rest) = raw.split_once("://").ok_or(INVALID)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !scheme.eq_ignore_ascii_case("https")
        || authority.is_empty()
        || authority.contains('@')
        || raw.len() > 4096
        || raw.contains('\\')
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(INVALID.into());
    }
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    if !url.has_host() || url.as_str().len() > 4096 {
        return Err(INVALID.into());
    }
    Ok(url)
}

pub fn validate_url(raw: &str) -> Result<()> {
    chrome_url(raw).map(|_| ())
}

pub fn validate_field(field: &str) -> Result<()> {
    if field.is_empty()
        || field.chars().count() > 128
        || field.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("请填写不含空白的网页字段 name 或 id，最多 128 个字符".into());
    }
    Ok(())
}

pub fn prefill(raw: &str, field: &str, text: &str) -> Result<String> {
    let url = chrome_url(raw)?;
    validate_field(field)?;
    if text.trim().is_empty() || text.chars().count() > 2000 || text.contains('\0') {
        return Err("预填正文需为 1 至 2000 个字符".into());
    }
    Ok(serde_json::json!({
        "type": "todo-list.prefill.v1",
        "url": url.as_str(),
        "field": field,
        "text": text
    })
    .to_string())
}

pub fn open(raw: &str) -> Result<()> {
    let url = chrome_url(raw)?;
    launch(url.as_str())
}

#[cfg(target_os = "macos")]
fn launch(url: &str) -> Result<()> {
    let status = std::process::Command::new("/usr/bin/open")
        .args(["-b", "com.google.Chrome", url])
        .status();
    if status.is_ok_and(|s| s.success()) {
        return Ok(());
    }
    Err("无法启动 Google Chrome，请检查安装及权限".into())
}

#[cfg(target_os = "windows")]
fn launch(url: &str) -> Result<()> {
    // Never interpret the link in cmd.exe or search PATH for the browser.
    let chrome = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(std::path::PathBuf::from)
        .map(|base| base.join(r"Google\Chrome\Application\chrome.exe"))
        .find(|path| path.is_absolute() && path.is_file())
        .ok_or("未在标准安装目录找到 Google Chrome")?;
    std::process::Command::new(chrome)
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法启动 Google Chrome，请检查安装及权限".into())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn launch(_url: &str) -> Result<()> {
    Err("仅 macOS 和 Windows 支持打开 Google Chrome".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    const SITE: &str = "https://example.org/weekly";

    #[test]
    fn rejects_non_https_and_ambiguous_addresses_before_launch() {
        for raw in [
            "http://example.org",
            "https:example.org",
            "https:///example.org",
            "https://user@example.org",
            "https://@example.org",
            "https://example.org\n/path",
            "https://example.org\\path",
            "https://example.org:invalid",
            "file:///tmp/example",
            "javascript:void(0)",
            "--new-window",
        ] {
            assert!(validate_url(raw).is_err());
            assert!(prefill(raw, "body", "draft").is_err());
        }
        assert!(validate_url(&format!("{SITE}?q={}", "界".repeat(500))).is_err());
    }

    #[test]
    fn draft_matches_extension_and_does_not_append_text_to_url() {
        let json = prefill(
            "https://EXAMPLE.org:443/weekly?team=1#report",
            "周报",
            "A\n\"B\"",
        )
        .unwrap();
        let payload: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(
            payload,
            serde_json::json!({
                "type":"todo-list.prefill.v1",
                "url":"https://example.org/weekly?team=1#report",
                "field":"周报",
                "text":"A\n\"B\""
            })
        );
    }

    #[test]
    fn field_and_text_limits_are_in_unicode_characters() {
        assert!(prefill(SITE, &"名".repeat(128), &"字".repeat(2000)).is_ok());
        for field in ["", "two names", "hidden\t", &"a".repeat(129)] {
            assert!(prefill(SITE, field, "draft").is_err());
        }
        for text in [" \n", "a\0b", &"字".repeat(2001)] {
            assert!(prefill(SITE, "report", text).is_err());
        }
    }
}
