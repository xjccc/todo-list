//! Per-package loopback listener. Legacy presence never carries browser work.
//! Only the Chrome package has a separate authenticated task exchange.
use super::{Browser, Registration, transport::Mailbox};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::hmac;
use std::{
    io,
    net::{Ipv4Addr, TcpListener},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

#[derive(Default)]
struct Seen {
    timestamp: u64,
    latest: Option<(Instant, String)>,
}

pub(super) struct Link {
    pub(super) registration: Registration,
    seen: Arc<Mutex<Seen>>,
    pub(super) mailbox: Option<Arc<Mailbox>>,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.task.abort();
        if let Some(mail) = &self.mailbox {
            mail.close();
        }
    }
}

pub(super) fn bind(port: u16) -> Result<TcpListener, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
        .map_err(|_| "无法连接本机端口，请重新准备扩展")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "无法初始化本机连接")?;
    Ok(listener)
}

impl Link {
    pub(super) fn start(
        listener: TcpListener,
        registration: Registration,
        browser: Browser,
        home: &Path,
        fresh: bool,
    ) -> Result<Self, String> {
        let verifier = Verifier::new(&registration)?;
        let mailbox = if browser == Browser::Chrome {
            Some(Arc::new(Mailbox::new(home, &verifier.key, fresh)?))
        } else {
            None
        };
        let channel = mailbox.clone();
        let seen = Arc::new(Mutex::new(Seen::default()));
        let state = Arc::clone(&seen);
        let task = tauri::async_runtime::spawn(async move {
            let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
                return;
            };
            // A single bounded request at a time; never spawn work per connection.
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                };
                let _ = tokio::time::timeout(
                    Duration::from_secs(2),
                    verifier.receive(stream, &state, channel.as_deref()),
                )
                .await;
            }
        });
        Ok(Self {
            registration,
            seen,
            mailbox,
            task,
        })
    }

    pub(super) fn version(&self) -> Option<String> {
        let seen = self.seen.lock().ok()?;
        let (at, version) = seen.latest.as_ref()?;
        (at.elapsed() <= Duration::from_secs(95)).then(|| version.clone())
    }
}

struct Verifier {
    host: String,
    origin: String,
    key: hmac::Key,
}

impl Verifier {
    fn new(registration: &Registration) -> Result<Self, String> {
        let secret = STANDARD
            .decode(&registration.secret)
            .map_err(|_| "本机配对信息无效")?;
        if secret.len() != 32
            || registration.port < 1024
            || registration.id.len() != 32
            || !registration.id.bytes().all(|c| (b'a'..=b'p').contains(&c))
        {
            return Err("请重新准备扩展".into());
        }
        Ok(Self {
            host: format!("127.0.0.1:{}", registration.port),
            origin: format!("chrome-extension://{}", registration.id),
            key: hmac::Key::new(hmac::HMAC_SHA256, &secret),
        })
    }

    async fn receive(
        &self,
        mut stream: TcpStream,
        seen: &Mutex<Seen>,
        transport: Option<&Mailbox>,
    ) -> io::Result<()> {
        let mut buf = [0; 4096];
        let mut used = 0;
        let end = loop {
            let n = stream.read(&mut buf[used..]).await?;
            if n == 0 {
                return Ok(());
            }
            used += n;
            if let Some(pos) = buf[..used].windows(4).position(|s| s == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let Some((path, size)) = self.request(&buf[..end]) else {
            return Ok(());
        };
        let now = || {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64
        };
        if path == "/browser/v1" {
            let Some(mail) = transport else {
                return Ok(());
            };
            if !(28..=32768).contains(&size) || used - end > size {
                return Ok(());
            }
            let mut data = vec![0; size];
            data[..used - end].copy_from_slice(&buf[end..used]);
            stream.read_exact(&mut data[used - end..]).await?;
            if let Some(body) = mail.exchange(&mut data, now()) {
                if let Ok(mut state) = seen.lock() {
                    state.latest = Some((Instant::now(), super::package::version()));
                }
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(header.as_bytes()).await?;
                stream.write_all(&body).await?;
            }
        } else if size == 0 && used == end && self.record(path, now(), seen) {
            stream
                .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                .await?;
        }
        Ok(())
    }

    fn request<'a>(&self, data: &'a [u8]) -> Option<(&'a str, usize)> {
        let mut headers = [httparse::EMPTY_HEADER; 48];
        let mut request = httparse::Request::new(&mut headers);
        if request.parse(data).ok() != Some(httparse::Status::Complete(data.len()))
            || request.method != Some("POST")
            || request
                .headers
                .iter()
                .any(|h| h.name.eq_ignore_ascii_case("Transfer-Encoding"))
        {
            return None;
        }
        let header = |name: &str| {
            let mut matches = request
                .headers
                .iter()
                .filter(|h| h.name.eq_ignore_ascii_case(name));
            let value = matches.next()?.value;
            matches.next().is_none().then_some(value)
        };
        if header("Host")? != self.host.as_bytes() || header("Origin")? != self.origin.as_bytes() {
            return None;
        }
        let length = std::str::from_utf8(header("Content-Length")?).ok()?;
        let size = length.parse::<usize>().ok()?;
        (size.to_string() == length).then_some((request.path?, size))
    }

    fn record(&self, path: &str, now: u64, seen: &Mutex<Seen>) -> bool {
        let Some((signed, proof)) = path.rsplit_once('/') else {
            return false;
        };
        let Some((version, millis)) = signed
            .strip_prefix("/presence/")
            .and_then(|p| p.split_once('/'))
        else {
            return false;
        };
        let Ok(timestamp) = millis.parse::<u64>() else {
            return false;
        };
        if timestamp.abs_diff(now) > 15_000
            || version.len() > 23
            || semver::Version::parse(version).is_err()
            || !version.bytes().all(|c| c.is_ascii_digit() || c == b'.')
            || proof.len() != 64
            || !proof.is_ascii()
        {
            return false;
        }
        let mut bytes = [0; 32];
        for (i, byte) in bytes.iter_mut().enumerate() {
            let Ok(value) = u8::from_str_radix(&proof[2 * i..2 * i + 2], 16) else {
                return false;
            };
            *byte = value;
        }
        if hmac::verify(&self.key, signed.as_bytes(), &bytes).is_err() {
            return false;
        }
        let Ok(mut state) = seen.lock() else {
            return false;
        };
        if timestamp <= state.timestamp {
            return false;
        }
        state.timestamp = timestamp;
        state.latest = Some((Instant::now(), version.into()));
        true
    }
}
