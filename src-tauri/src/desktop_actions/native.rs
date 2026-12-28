//! agent-desktop 1.4.1 CLI boundary. Never return raw output, stderr or platform
//! error details, all of which may contain text from other applications.
use crate::storage::Result;
use serde::{Deserialize, de::DeserializeOwned};
use std::{
    env, fs,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

static EXECUTABLE: OnceLock<PathBuf> = OnceLock::new();
pub(super) const NO_APP: &str = "未找到运行中的目标应用，请打开窗口或使用「选应用」";
const UNAVAILABLE: &str = "无法启动内置 agent-desktop，请检查安装包和系统权限";
const INVALID: &str = "无法核实 agent-desktop 返回的数据，请检查安装版本";
const TIMEOUT: &str = "桌面应用响应超时，请核对窗口和操作结果";
const OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(12);
#[cfg(target_os = "macos")]
pub(super) const PERMISSION: &str = "待办清单缺少桌面操作权限，请检查目标应用的授权";
#[cfg(not(target_os = "macos"))]
pub(super) const PERMISSION: &str = "无法访问应用，请解锁桌面并确认应用与待办清单权限级别相同";

pub fn init(dir: PathBuf) {
    if dir.is_absolute() {
        let _ = EXECUTABLE.set(dir.join(format!("agent-desktop{}", env::consts::EXE_SUFFIX)));
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    version: String,
    command: String,
    ok: bool,
    data: Option<T>,
    error: Option<Error>,
}

#[derive(Deserialize)]
struct Error {
    code: String,
}

pub(super) fn decode<T: DeserializeOwned>(command: &str, success: bool, bytes: &[u8]) -> Result<T> {
    let reply: Envelope<T> = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if reply.version != "2.7" || reply.command != command {
        return Err(INVALID.into());
    }
    if !success || !reply.ok || reply.error.is_some() {
        return Err(match reply.error.as_ref().map(|e| e.code.as_str()) {
            Some("PERM_DENIED") => PERMISSION,
            Some("TIMEOUT" | "APP_UNRESPONSIVE") => TIMEOUT,
            Some("AMBIGUOUS_TARGET") => "存在多个目标，请仅保留一个匹配窗口和控件",
            Some("APP_NOT_FOUND") => NO_APP,
            Some("STALE_REF" | "WINDOW_NOT_FOUND") => "应用或控件已变化，请核对后重新执行",
            Some("ACTION_NOT_SUPPORTED" | "POLICY_DENIED") => {
                "该控件不支持后台操作，请在应用中手动处理"
            }
            _ => "桌面操作未能核实，请检查应用窗口、权限和操作结果",
        }
        .into());
    }
    reply.data.ok_or_else(|| INVALID.into())
}

pub(super) trait Driver {
    fn call<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Result<T>;
}

/// An isolated state root allows one snapshot and its action to share refs
/// without reading or overwriting a user's own agent-desktop sessions.
pub(super) struct Session {
    executable: &'static PathBuf,
    scratch: PathBuf,
}

impl Session {
    pub(super) fn new() -> Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let executable = EXECUTABLE
            .get()
            .filter(|p| p.is_file())
            .ok_or(UNAVAILABLE)?;
        let scratch = env::temp_dir().join(format!(
            "todo-desktop-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        #[cfg(unix)]
        let created = {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&scratch)
        };
        #[cfg(not(unix))]
        let created = fs::create_dir(&scratch);
        created.map_err(|_| "无法创建桌面操作临时目录")?;
        Ok(Self {
            executable,
            scratch,
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.scratch);
    }
}

impl Driver for Session {
    fn call<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Result<T> {
        let mut cmd = Command::new(self.executable);
        // Disallow ambient session, tracing and helper overrides.
        for (key, _) in env::vars_os() {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("AGENT_DESKTOP_")
            {
                cmd.env_remove(key);
            }
        }
        cmd.env("AGENT_DESKTOP_HOME", self.scratch.join("state"))
            .args(args)
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|_| UNAVAILABLE)?;
        let result = exchange(&mut child, input, DEADLINE);
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let (success, bytes) = result?;
        decode(args[0], success, &bytes)
    }
}

// The deadline covers blocked stdin, stdout and a child that closes its
// pipes early but never exits. Never put the user's text in process arguments.
fn exchange(
    child: &mut std::process::Child,
    input: Option<&str>,
    timeout: Duration,
) -> Result<(bool, Vec<u8>)> {
    let start = Instant::now();
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().ok_or(INVALID)?;
    let text = input.map(str::to_owned);
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .spawn(move || {
            if let (Some(mut pipe), Some(text)) = (stdin, text)
                && pipe.write_all(text.as_bytes()).is_err()
            {
                return;
            }
            let mut output = Vec::new();
            if stdout
                .take(OUTPUT_LIMIT + 1)
                .read_to_end(&mut output)
                .is_ok()
            {
                let _ = tx.send(output);
            }
        })
        .map_err(|_| UNAVAILABLE)?;
    let bytes = rx.recv_timeout(timeout).map_err(|e| match e {
        mpsc::RecvTimeoutError::Timeout => TIMEOUT,
        mpsc::RecvTimeoutError::Disconnected => INVALID,
    })?;
    if bytes.len() as u64 > OUTPUT_LIMIT {
        return Err("应用界面过大，请缩小操作范围后重试".into());
    }
    while start.elapsed() < timeout {
        if let Some(status) = child.try_wait().map_err(|_| INVALID)? {
            return Ok((status.success(), bytes));
        }
        thread::sleep(Duration::from_millis(10));
    }
    Err(TIMEOUT.into())
}
