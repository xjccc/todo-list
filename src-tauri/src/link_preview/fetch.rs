use super::{LinkPreview, extract, validate};
use crate::storage::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Response, header, redirect};
use std::{net::IpAddr, time::Duration};
use tokio::{net::lookup_host, time::timeout};
use url::Url;

const NETWORK: &str = "无法连接公开网页，请检查网络或使用已打开的 Chrome 页面";
const PRIVATE: &str = "不读取本机或内网地址";
const TOO_LARGE: &str = "网页过大，无法生成预览";

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_documentation()
                && !v.is_multicast()
                && !matches!(
                    v.octets(),
                    [0, ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18..=19, ..]
                        | [240..=255, ..]
                )
        }
        // Only global unicast, excluding special use, documentation and transition ranges.
        IpAddr::V6(v) => {
            matches!(v.segments()[0], 0x2000..=0x3fff)
                && !matches!(
                    v.segments(),
                    [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002, ..] | [0x3fff, 0..=0xfff, ..]
                )
        }
    }
}

// Pin each validated destination, including redirects and images.
async fn request(url: &Url, document: bool) -> Result<Response> {
    validate(url)?;
    let host = url.domain().ok_or(PRIVATE)?;
    let addresses: Vec<_> = lookup_host((host, 443))
        .await
        .map_err(|_| NETWORK)?
        .collect();
    if addresses.is_empty() || addresses.iter().any(|addr| !public(addr.ip())) {
        return Err(PRIVATE.into());
    }
    let client = Client::builder()
        .no_proxy()
        .redirect(redirect::Policy::none())
        .resolve_to_addrs(host, &addresses)
        .timeout(Duration::from_secs(6))
        .connect_timeout(Duration::from_secs(4))
        .user_agent("TodoList (Link Preview)")
        .build()
        .map_err(|_| NETWORK)?;
    let mut request = client.get(url.clone());
    if document {
        request = request
            .header(header::ACCEPT, "text/html,application/xhtml+xml;q=0.9")
            .header(header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.6")
            .header(header::ACCEPT_ENCODING, "identity");
    }
    request.send().await.map_err(|_| NETWORK.into())
}

async fn bounded(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > limit {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn html(mut url: Url) -> Result<(Url, String)> {
    for _ in 0..=3 {
        url.set_fragment(None);
        let response = request(&url, true).await?;
        if response.status().is_redirection() {
            url = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|raw| url.join(raw).ok())
                .ok_or(NETWORK)?;
            continue;
        }
        if !response.status().is_success() {
            return Err("公开网页暂不可读，请核对链接或登录状态".into());
        }
        let kind = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(';').next())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(kind.as_str(), "text/html" | "application/xhtml+xml") {
            return Err("仅支持网页预览，可直接保留链接".into());
        }
        let bytes = bounded(response, 1_048_576).await?;
        let text =
            String::from_utf8(bytes).map_err(|_| "网页编码无法识别，请尝试从 Chrome 读取")?;
        if text.trim().is_empty() {
            return Err("网站返回了空白页面，请打开网页后从 Chrome 读取".into());
        }
        return Ok((url, text));
    }
    Err("网页跳转次数过多".into())
}

fn data_url(bytes: &[u8]) -> Option<String> {
    let kind = match bytes {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => "png",
        [0xff, 0xd8, 0xff, ..] => "jpeg",
        [0, 0, 1, 0, ..] => "x-icon",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "webp",
        _ => return None,
    };
    Some(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(bytes)
    ))
}

async fn picture(base: &Url, path: &str, limit: usize) -> String {
    let load = async {
        if path.is_empty() {
            return None;
        }
        let url = base.join(path).ok()?;
        if base.origin() != url.origin() || base == &url {
            return None;
        }
        let response = request(&url, false).await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        data_url(&bounded(response, limit).await.ok()?)
    };
    timeout(Duration::from_millis(1300), load)
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
}

pub(super) async fn preview(url: Url) -> Result<LinkPreview> {
    let (base, text) = timeout(Duration::from_secs(7), html(url))
        .await
        .map_err(|_| "公开网页读取超时，可直接保留链接")??;
    let mut page = tokio::task::spawn_blocking(move || extract::extract(&text))
        .await
        .map_err(|_| "网页解析中断，可从 Chrome 读取")??;
    let icon = if page.icon.is_empty() {
        "/favicon.ico"
    } else {
        &page.icon
    };
    (page.icon, page.image) = tokio::join!(
        picture(&base, icon, 64 * 1024),
        picture(&base, &page.image, 256 * 1024)
    );
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_public_addresses_and_raster_images_are_accepted() {
        for addr in [
            "127.0.0.1",
            "0.0.0.0",
            "169.254.169.254",
            "10.0.0.5",
            "172.31.2.5",
            "192.168.1.1",
            "100.64.0.1",
            "198.18.0.3",
            "224.0.0.1",
            "::1",
            "fd12::1",
            "fe80::a",
            "::ffff:127.0.0.1",
            "2002:7f00::1",
            "2001:db8::1",
        ] {
            assert!(!public(addr.parse().unwrap()), "{addr}");
        }
        assert!(public("8.8.8.8".parse().unwrap()));
        assert!(public("2606:4700:4700::1111".parse().unwrap()));
        assert!(data_url(b"<svg onload='a()'></svg>").is_none());
        assert!(
            data_url(b"\x89PNG\r\n\x1a\n")
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
    }
}
