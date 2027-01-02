//! The browser polls a one-slot, in-memory mailbox. A delivered job is
//! consumed even if the socket closes before Chrome acknowledges receipt.
use super::package;
use ring::{aead, hmac};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

const DEADLINE: Duration = Duration::from_secs(150);
const FRESH: Duration = Duration::from_secs(95);
const TIME_WINDOW_MS: u64 = 15_000;
const OFFLINE: &str = "未连接可执行后台任务的 Chrome 扩展，请检查版本、用户配置和连接状态";
pub(super) const RECONFIRM: &str = "未能核对本次授权，请检查 Chrome 配置和连接后重新确认";
const UNAVAILABLE: &str = "浏览器任务连接暂不可用";
const UNCERTAIN: &str = "Chrome 已领取任务，未收到完整回执。请核对页面结果，勿重复操作";

#[derive(Debug)]
pub(crate) enum BrowserError {
    Blocked(String),
    Unknown(String),
}
type Result = std::result::Result<String, BrowserError>;

#[derive(Serialize)]
pub(crate) struct BrowserJob {
    pub run: String,
    pub action: String,
    pub url: String,
    pub target: String,
    pub text: String,
    pub last: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Packet {
    version: String,
    profile: String,
    timestamp: u64,
    message: Message,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase", tag = "kind", deny_unknown_fields)]
enum Message {
    Poll,
    Progress {
        id: String,
        message: String,
    },
    Finish {
        id: String,
        status: Status,
        output: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Ok,
    Blocked,
    Unknown,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase", tag = "state")]
enum Reply {
    Idle,
    Start { id: String, job: BrowserJob },
    Stop,
    Continue,
    Received,
}

struct Pending {
    run: String,
    id: String,
    read: bool,
    unsent: Option<BrowserJob>,
    detail: String,
    expires: Instant,
    tx: oneshot::Sender<Result>,
}

impl Pending {
    fn interrupt(self, reason: &str) {
        let failure = if self.unsent.is_some() || self.read {
            BrowserError::Blocked(reason.to_owned())
        } else {
            BrowserError::Unknown(UNCERTAIN.into())
        };
        let _ = self.tx.send(Err(failure));
    }
}

#[derive(Default)]
struct State {
    profile: Option<String>,
    other_profile: Option<Instant>,
    ready: Option<Instant>,
    recent: VecDeque<([u8; 12], Instant)>,
    pending: Option<Pending>,
    closed: bool,
}

pub(super) struct Mailbox {
    profile_path: PathBuf,
    state: Mutex<State>,
    version: String,
    binding_key: hmac::Key,
    incoming: aead::LessSafeKey,
    outgoing: aead::LessSafeKey,
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn job_id() -> std::result::Result<String, BrowserError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| BrowserError::Blocked(UNAVAILABLE.into()))?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

impl Mailbox {
    pub(super) fn new(
        home: &Path,
        secret: &hmac::Key,
        fresh: bool,
    ) -> std::result::Result<Self, String> {
        let profile_path = home.join("paired-profile");
        let invalid = "无法核对扩展用户配置，请断开连接后重新准备";
        let profile = match profile_path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Ok(meta) if fresh && meta.is_file() => {
                fs::remove_file(&profile_path).map_err(|_| invalid)?;
                None
            }
            Ok(meta) if meta.is_file() && meta.len() == 32 => {
                let id = fs::read_to_string(&profile_path).map_err(|_| invalid)?;
                if !valid_id(&id) {
                    return Err(invalid.into());
                }
                Some(id)
            }
            _ => return Err(invalid.into()),
        };
        // Separate traffic keys for requests and replies. No task or page
        // contents are sent in a URL or readable by a stale loopback server.
        let key = |purpose: &[u8]| {
            let material = hmac::sign(secret, purpose);
            aead::LessSafeKey::new(
                aead::UnboundKey::new(&aead::AES_256_GCM, material.as_ref())
                    .expect("HMAC-SHA256 is 32 bytes"),
            )
        };
        Ok(Self {
            profile_path,
            state: Mutex::new(State {
                profile,
                ..State::default()
            }),
            version: package::version(),
            binding_key: hmac::Key::new(
                hmac::HMAC_SHA256,
                hmac::sign(secret, b"todo-browser-approval-v1").as_ref(),
            ),
            incoming: key(b"todo-browser-request-v1"),
            outgoing: key(b"todo-browser-response-v1"),
        })
    }

    // A preview may outlive the active connection. Bind it to both the
    // installation and its pinned profile, without exposing either identifier.
    fn binding_for(&self, state: &State) -> Option<String> {
        if state.closed {
            return None;
        }
        let profile = state.profile.as_ref()?;
        let tag = hmac::sign(&self.binding_key, profile.as_bytes());
        let short = u128::from_be_bytes(tag.as_ref()[..16].try_into().ok()?);
        Some(format!("{short:032x}"))
    }

    pub(super) fn binding(&self) -> Option<String> {
        let state = self.state.lock().ok()?;
        self.binding_for(&state)
    }

    pub(super) fn mismatch(&self) -> bool {
        self.state
            .lock()
            .ok()
            .and_then(|s| s.other_profile)
            .is_some_and(|at| at.elapsed() <= FRESH)
    }

    pub(super) fn close(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.closed = true;
            if let Some(pending) = state.pending.take() {
                pending.interrupt("扩展已断开，浏览器任务已停止");
            }
        }
    }

    pub(super) fn progress(&self, run: &str) -> Option<String> {
        let state = self.state.lock().ok()?;
        let pending = state.pending.as_ref().filter(|p| p.run == run)?;
        Some(pending.detail.clone())
    }

    pub(super) fn cancel(&self, run: &str) -> bool {
        if let Ok(mut state) = self.state.lock()
            && state.pending.as_ref().is_some_and(|p| p.run == run)
            && let Some(pending) = state.pending.take()
        {
            pending.interrupt("已取消浏览器任务");
            return true;
        }
        false
    }

    pub(super) async fn dispatch(&self, job: BrowserJob, binding: Option<&str>) -> Result {
        let id = job_id()?;
        let (tx, mut rx) = oneshot::channel();
        {
            let mut s = self
                .state
                .lock()
                .map_err(|_| BrowserError::Blocked(UNAVAILABLE.into()))?;
            // This is the same lock and instance as the enqueue operation.
            if binding.is_none() || self.binding_for(&s).as_deref() != binding {
                return Err(BrowserError::Blocked(RECONFIRM.into()));
            }
            if s.ready.is_none_or(|at| at.elapsed() > FRESH) {
                return Err(BrowserError::Blocked(OFFLINE.into()));
            }
            if s.pending.is_some() {
                return Err(BrowserError::Blocked("请等待当前 Chrome 任务结束".into()));
            }
            s.pending = Some(Pending {
                run: job.run.clone(),
                id: id.clone(),
                read: job.action == "read",
                unsent: Some(job),
                detail: "等待 Chrome 领取任务".into(),
                expires: Instant::now() + DEADLINE,
                tx,
            });
        }
        // Cancelling the Rust future must revoke an unclaimed task too.
        let ticket = Ticket { mailbox: self, id };
        if let Ok(result) = tokio::time::timeout(DEADLINE, &mut rx).await {
            return result.unwrap_or_else(|_| Err(BrowserError::Unknown(UNCERTAIN.into())));
        }
        drop(ticket);
        rx.try_recv()
            .unwrap_or_else(|_| Err(BrowserError::Unknown(UNCERTAIN.into())))
    }

    pub(super) fn exchange(&self, data: &mut [u8], now: u64) -> Option<Vec<u8>> {
        let (nonce, encrypted) = data.split_at_mut_checked(12)?;
        let iv: [u8; 12] = nonce.try_into().ok()?;
        let plain = self
            .incoming
            .open_in_place(
                aead::Nonce::assume_unique_for_key(iv),
                aead::Aad::empty(),
                encrypted,
            )
            .ok()?;
        let packet: Packet = serde_json::from_slice(plain).ok()?;
        if packet.version != self.version
            || !valid_id(&packet.profile)
            || packet.timestamp.abs_diff(now) > TIME_WINDOW_MS
        {
            return None;
        }
        let reply = {
            let mut state = self.state.lock().ok()?;
            if state.closed || !self.authenticate(&mut state, &packet, iv) {
                return None;
            }
            state.ready = Some(Instant::now());
            state.apply(packet.message)
        };
        let mut ciphertext = serde_json::to_vec(&reply).ok()?;
        let mut response_iv = [0; 12];
        getrandom::fill(&mut response_iv).ok()?;
        self.outgoing
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(response_iv),
                aead::Aad::from(iv),
                &mut ciphertext,
            )
            .ok()?;
        let mut frame = response_iv.to_vec();
        frame.extend_from_slice(&ciphertext);
        Some(frame)
    }

    fn authenticate(&self, state: &mut State, packet: &Packet, nonce: [u8; 12]) -> bool {
        if let Some(bound) = &state.profile {
            if bound != &packet.profile {
                state.other_profile = Some(Instant::now());
                return false;
            }
        } else {
            // The extension stores a random identifier in chrome.storage.local,
            // never in the copied extension bundle or synced browser storage.
            if !matches!(packet.message, Message::Poll)
                || fs::File::create_new(&self.profile_path)
                    .and_then(|mut f| {
                        f.write_all(packet.profile.as_bytes())
                            .and_then(|_| f.sync_all())
                    })
                    .is_err()
            {
                return false;
            }
            state.profile = Some(packet.profile.clone());
        }
        while state
            .recent
            .front()
            .is_some_and(|(_, at)| at.elapsed().as_millis() > u128::from(2 * TIME_WINDOW_MS))
        {
            state.recent.pop_front();
        }
        if state.recent.len() >= 128 || state.recent.iter().any(|(previous, _)| *previous == nonce)
        {
            return false;
        }
        state.recent.push_back((nonce, Instant::now()));
        true
    }
}

struct Ticket<'a> {
    mailbox: &'a Mailbox,
    id: String,
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.mailbox.state.lock()
            && state.pending.as_ref().is_some_and(|p| p.id == self.id)
            && let Some(pending) = state.pending.take()
        {
            pending.interrupt("Chrome 任务超时或已中断，请核对授权和连接");
        }
    }
}

impl State {
    fn apply(&mut self, message: Message) -> Reply {
        if self
            .pending
            .as_ref()
            .is_some_and(|p| Instant::now() >= p.expires || p.tx.is_closed())
            && let Some(pending) = self.pending.take()
        {
            pending.interrupt("浏览器任务已过期");
        }
        let Some(task) = self.pending.as_mut() else {
            return if matches!(message, Message::Poll) {
                Reply::Idle
            } else {
                Reply::Stop
            };
        };
        match message {
            Message::Poll => {
                let Some(job) = task.unsent.take() else {
                    return Reply::Idle;
                };
                task.detail = "已发送到 Chrome，等待网页核对".into();
                Reply::Start {
                    id: task.id.clone(),
                    job,
                }
            }
            Message::Progress { id, message } if id == task.id && task.unsent.is_none() => {
                if message.chars().count() <= 128
                    && !message.is_empty()
                    && !message.chars().any(char::is_control)
                {
                    task.detail = message;
                }
                Reply::Continue
            }
            Message::Finish { id, status, output } if id == task.id && task.unsent.is_none() => {
                let Some(task) = self.pending.take() else {
                    return Reply::Stop;
                };
                let answer = if output.trim().is_empty()
                    || output.chars().count() > 4000
                    || output.contains('\0')
                {
                    Err(BrowserError::Unknown(
                        "浏览器回执内容异常，请核对执行结果".into(),
                    ))
                } else {
                    match status {
                        Status::Ok => Ok(output),
                        Status::Blocked => Err(BrowserError::Blocked(output)),
                        Status::Unknown => Err(BrowserError::Unknown(output)),
                    }
                };
                let _ = task.tx.send(answer);
                Reply::Received
            }
            _ => Reply::Stop,
        }
    }
}
