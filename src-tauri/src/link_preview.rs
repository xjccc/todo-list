//! Public HTML and a user-selected Chrome tab are separate read channels.
mod extract;
mod fetch;

use crate::browser::{self, chrome};
use crate::storage::Result;
use serde::Deserialize;
use serde_json::json;
use url::Url;

#[derive(Default, serde::Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct LinkPreview {
    pub title: String,
    pub description: String,
    pub text: String,
    pub author: String,
    pub price: String,
    pub status: String,
    pub icon: String,
    pub image: String,
    // Only the native HTTP client can attest to the final route.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub via_proxy: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Channel {
    Public,
    Chrome,
}

const INVALID: &str = "请使用完整的 HTTPS 公网域名链接";
impl LinkPreview {
    fn has_content(&self) -> bool {
        !self.title.is_empty() || !self.description.is_empty() || !self.text.is_empty()
    }
}

pub(crate) fn parse(raw: &str) -> Result<Url> {
    browser::validate_url(raw)?;
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    validate(&url)?;
    Ok(url)
}

fn validate(url: &Url) -> Result<()> {
    let host = url.domain().ok_or(INVALID)?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 4096
        || !host.contains('.')
        || host.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || [
            "localhost",
            "local",
            "lan",
            "internal",
            "home.arpa",
            "onion",
            "devops.aliyun.com",
        ]
        .iter()
        .any(|name| host == *name || host.ends_with(&format!(".{name}")))
    {
        return Err(INVALID.into());
    }
    Ok(())
}

fn read_tab(url: &Url, driver: chrome::Driver<'_>) -> Result<LinkPreview> {
    let tab = chrome::send(
        driver,
        json!({
            "site": "link", "op": "open", "url": url.as_str(), "allowOpen": false
        }),
    )?
    .tab;
    let result = chrome::send(
        driver,
        json!({
            "site": "link", "op": "read", "url": url.as_str(), "tab": tab, "code": extract::PAGE
        }),
    )?
    .result
    .ok_or("Chrome 未返回页面内容，请核对标签页")?;
    let mut page = extract::from_chrome(&result)?;
    // Do not issue secondary requests for a signed-in page.
    page.icon.clear();
    page.image.clear();
    Ok(page)
}

#[tauri::command]
pub(crate) async fn quick_link_preview(
    window: tauri::WebviewWindow,
    url: String,
    via: Channel,
) -> Result<LinkPreview> {
    if window.label() != "quick-entry" {
        return Err("请从快速录入读取链接".into());
    }
    let url = parse(&url)?;
    match via {
        Channel::Public => fetch::preview(url).await,
        Channel::Chrome => {
            tokio::task::spawn_blocking(move || read_tab(&url, &chrome::preview_driver()))
                .await
                .map_err(|_| "Chrome 读取中断")?
        }
    }
}

#[tauri::command]
pub(crate) async fn open_task_link(window: tauri::WebviewWindow, url: String) -> Result<()> {
    if !matches!(window.label(), "main" | "quick-entry") {
        return Err("无法从此窗口打开网页".into());
    }
    let target = parse(&url)?;
    tokio::task::spawn_blocking(move || browser::open(target.as_str()))
        .await
        .map_err(|_| "无法启动浏览器")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_domain_links_only_and_never_route_yunxiao_through_generic_read() {
        for raw in [
            "file:///a",
            "http://public.org",
            "https://x@y.org",
            "https://user:p@a.org/",
            "https://localhost",
            "https://127.1",
            "https://[::1]/",
            "https://router.local/",
            "https://h.org:123/",
            "https://devops.aliyun.com/projex/project/a/bug/b",
            "https://devops.aliyun.com./",
        ] {
            assert!(parse(raw).is_err(), "{raw}");
        }
        assert_eq!(
            parse("https://www.baidu.com").unwrap().as_str(),
            "https://www.baidu.com/"
        );
        assert!(parse("https://资料.中国/目录").is_ok());
    }

    #[test]
    fn chrome_binds_the_exact_link_then_only_runs_the_bundled_reader() {
        let url = parse("https://a.example.org/docs?k=1#section").unwrap();
        let steps = std::cell::Cell::new(0);
        let _ = read_tab(&url, &|input| {
            assert_eq!(input["url"], url.as_str());
            assert_eq!(input["site"], "link");
            match steps.get() {
                0 => {
                    assert_eq!(input["op"], "open");
                    assert_eq!(input["allowOpen"], false);
                }
                1 => {
                    assert_eq!(input["op"], "read");
                    assert_eq!(input["tab"], "9/1/8");
                    assert_eq!(input["code"], extract::PAGE);
                }
                _ => panic!("unexpected Chrome request"),
            }
            steps.set(steps.get() + 1);
            Ok(chrome::Reply {
                tab: "9/1/8".into(),
                opened: false,
                error: None,
                result: None,
            })
        });
        assert_eq!(steps.get(), 2);
    }
}
