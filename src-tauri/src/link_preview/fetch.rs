use super::{LinkPreview, extract, validate};
use crate::storage::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{Client, Proxy, Response, header, redirect};
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use tokio::{net::lookup_host, time::timeout};
use url::Url;

const NETWORK: &str = "无法连接公开网页，请检查网络或使用已打开的 Chrome 页面";
const PROXY: &str = "无法通过系统代理读取公开网页，请检查 HTTPS 代理设置";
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

// Use the same proxy matcher as reqwest. Make one routing decision per hop
// so a change to the system settings cannot turn a proxy-only URL into a
// direct request. The proxy handles the CONNECT hostname and TLS stays on.
fn route(proxies: &Matcher, host: &str, addresses: &[SocketAddr]) -> Result<Option<Proxy>> {
    let origin = format!("https://{host}/").parse().map_err(|_| NETWORK)?;
    let matched = proxies.intercept(&origin);
    let local_proxy = matched
        .as_ref()
        .and_then(|p| p.uri().host())
        .and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback());
    // Some local proxies return synthetic DNS records in 198.18.0.0/15.
    // Never dial these addresses or accept mixed/private answers.
    let synthetic = local_proxy
        && addresses.iter().all(
            |addr| matches!(addr.ip(), IpAddr::V4(ip) if matches!(ip.octets(), [198, 18..=19, ..])),
        );
    if addresses.is_empty() || (!synthetic && addresses.iter().any(|addr| !public(addr.ip()))) {
        return Err(PRIVATE.into());
    }
    let Some(matched) = matched else {
        return Ok(None);
    };
    if !matches!(matched.uri().scheme_str(), Some("http" | "https")) {
        return Err(PROXY.into());
    }
    let mut proxy = Proxy::https(matched.uri().to_string()).map_err(|_| PROXY)?;
    if let Some(auth) = matched.basic_auth() {
        proxy = proxy.custom_http_auth(auth.clone());
    }
    Ok(Some(proxy))
}

fn client(
    proxies: &Matcher,
    host: &str,
    addresses: &[SocketAddr],
) -> Result<(Client, &'static str)> {
    let builder = Client::builder()
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .connect_timeout(Duration::from_secs(4))
        .user_agent(concat!(
            "Mozilla/5.0 (compatible; TodoList/",
            env!("CARGO_PKG_VERSION"),
            "; Link Preview)"
        ));
    let (builder, error) = match route(proxies, host, addresses)? {
        Some(proxy) => (builder.proxy(proxy), PROXY),
        None => (
            builder.no_proxy().resolve_to_addrs(host, addresses),
            NETWORK,
        ),
    };
    Ok((builder.build().map_err(|_| error)?, error))
}

async fn request(proxies: &Matcher, url: &Url, document: bool) -> Result<Response> {
    validate(url)?;
    let host = url.domain().ok_or(PRIVATE)?;
    let addresses: Vec<_> = lookup_host((host, 443))
        .await
        .map_err(|_| "无法解析网页域名，请检查本机 DNS 或代理的域名解析设置")?
        .collect();
    let (client, error) = client(proxies, host, &addresses)?;
    let mut request = client.get(url.clone());
    if document {
        request = request
            .header(header::ACCEPT, "text/html,application/xhtml+xml;q=0.9")
            .header(header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.6")
            .header(header::ACCEPT_ENCODING, "identity");
    }
    request.send().await.map_err(|_| error.into())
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

async fn html(proxies: &Matcher, mut url: Url) -> Result<(Url, String)> {
    for _ in 0..=3 {
        url.set_fragment(None);
        let response = request(proxies, &url, true).await?;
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

async fn picture(proxies: &Matcher, base: &Url, path: &str, limit: usize) -> String {
    let load = async {
        if path.is_empty() {
            return None;
        }
        let url = base.join(path).ok()?;
        if base.origin() != url.origin() || base == &url {
            return None;
        }
        let response = request(proxies, &url, false).await.ok()?;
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
    let proxies = Matcher::from_system();
    let (base, text) = timeout(Duration::from_secs(7), html(&proxies, url))
        .await
        .map_err(|_| "公开网页读取超时，可直接保留链接")??;
    let origin = base
        .origin()
        .ascii_serialization()
        .parse()
        .map_err(|_| NETWORK)?;
    let via_proxy = proxies.intercept(&origin).is_some();
    let mut page = tokio::task::spawn_blocking(move || extract::extract(&text))
        .await
        .map_err(|_| "网页解析中断，可从 Chrome 读取")?
        .map_err(|reason| {
            let route = if via_proxy {
                "系统代理"
            } else {
                "公开直连"
            };
            format!("{route}已返回网页。{reason}")
        })?;
    page.via_proxy = Some(via_proxy);
    let icon = if page.icon.is_empty() {
        "/favicon.ico"
    } else {
        &page.icon
    };
    (page.icon, page.image) = tokio::join!(
        picture(&proxies, &base, icon, 64 * 1024),
        picture(&proxies, &base, &page.image, 256 * 1024)
    );
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_origin_obeys_its_proxy_and_address_policy() {
        let proxies = Matcher::builder()
            .https("127.0.0.1:7890")
            .no("direct.example.org")
            .build();
        let host = "www.example.org";
        let public = "8.8.8.8:443".parse().unwrap();
        let local = "127.0.0.1:443".parse().unwrap();
        let synthetic = "198.18.0.3:443".parse().unwrap();
        assert!(route(&proxies, host, &[public]).unwrap().is_some());
        assert!(
            route(&proxies, "direct.example.org", &[public])
                .unwrap()
                .is_none()
        );
        assert!(route(&proxies, host, &[synthetic]).unwrap().is_some());
        assert!(route(&proxies, "direct.example.org", &[synthetic]).is_err());
        for addresses in [
            vec![],
            vec![local],
            vec![local, public],
            vec![synthetic, public],
            vec![synthetic, local],
        ] {
            assert_eq!(route(&proxies, host, &addresses).unwrap_err(), PRIVATE);
        }
        let remote = Matcher::builder().https("proxy.example.org:8080").build();
        assert_eq!(route(&remote, host, &[synthetic]).unwrap_err(), PRIVATE);
        let unsupported = Matcher::builder().https("socks5://127.0.0.1:7890").build();
        assert_eq!(route(&unsupported, host, &[public]).unwrap_err(), PROXY);
    }

    #[tokio::test]
    async fn local_https_proxy_receives_only_a_tunnel_request_for_the_hostname() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxies = Matcher::builder()
            .https(listener.local_addr().unwrap().to_string())
            .build();
        let (client, error) = client(
            &proxies,
            "preview.invalid",
            &["198.18.1.1:443".parse().unwrap()],
        )
        .unwrap();
        assert_eq!(error, PROXY);
        let connect = async {
            let (socket, _) = listener.accept().await.unwrap();
            let mut received = [0u8; 2048];
            let mut used = 0;
            while !received[..used].ends_with(b"\r\n\r\n") {
                socket.readable().await.unwrap();
                match socket.try_read(&mut received[used..]) {
                    Ok(0) => panic!("incomplete CONNECT request"),
                    Ok(n) => used += n,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
                    Err(e) => panic!("{e}"),
                }
            }
            let headers = std::str::from_utf8(&received[..used]).unwrap();
            assert!(headers.starts_with("CONNECT preview.invalid:443 HTTP/1.1\r\n"));
            assert!(!headers.contains("198.18.") && !headers.contains("private-path"));
            // End the tunnel here. No request to an external service is made.
        };
        let request = client.get("https://preview.invalid/private-path").send();
        let (result, received) = tokio::join!(request, timeout(Duration::from_secs(3), connect));
        received.unwrap();
        assert!(result.is_err());
    }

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
