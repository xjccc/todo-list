//! agent-desktop 1.4.1 CLI boundary. Never return raw output, stderr or platform
//! error details, all of which may contain text from other applications.
use super::{DispatchError, Disposition};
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
    disposition: Option<Disposition>,
    details: Option<Details>,
}

// Do not deserialize arbitrary application messages, field values or suggestions.
#[derive(Deserialize)]
struct Details {
    kind: Option<String>,
    // Depending on the AX API this is a number or a symbolic name.
    ax_error: Option<serde::de::IgnoredAny>,
    physical_delivery_started: Option<bool>,
    after_action: Option<AfterAction>,
    post_state: Option<PostState>,
    last_observed: Option<Observed>,
    last_report: Option<LastReport>,
    #[serde(default)]
    checks: Vec<Check>,
}

#[derive(Deserialize)]
struct AfterAction {
    action: Option<String>,
    disposition: Option<Disposition>,
}

// --stdin strips the field value. The role remains on a successful read.
#[derive(Deserialize)]
struct PostState {
    role: Option<String>,
}

#[derive(Deserialize)]
struct LastReport {
    report: Option<Observed>,
}

#[derive(Deserialize)]
struct Observed {
    #[serde(default)]
    checks: Vec<Check>,
}

#[derive(Deserialize)]
struct Check {
    check: String,
    status: String,
}

impl Details {
    // "wait", an action timeout and a direct refusal nest the same checks differently.
    fn failed_check(&self) -> Option<&'static str> {
        let checks = self
            .last_observed
            .as_ref()
            .or_else(|| self.last_report.as_ref()?.report.as_ref())
            .map_or(&self.checks, |report| &report.checks);
        let failed = checks.iter().find(|c| c.status == "fail")?;
        Some(match failed.check.as_str() {
            "editable" => "控件当前不可编辑，请检查是否只读",
            "enabled" => "控件当前未启用，请检查应用状态",
            "supported_action" => "控件当前不支持此操作",
            "visible" | "receives_events" => "请将目标控件移到可见区域，确保没有遮挡",
            "stable" => "控件位置仍在变化，请等界面稳定后重新预检",
            _ => return None,
        })
    }

    fn may_have_acted(&self) -> bool {
        self.kind.as_deref() == Some("post_action_verification")
            || self.physical_delivery_started == Some(true)
    }
}

impl Error {
    fn verification_reason(&self, command: &str) -> &'static str {
        const UNKNOWN: &str = "未能核实操作后的回读结果（ACTION_FAILED）";
        let Some(details) = &self.details else {
            return UNKNOWN;
        };
        let Some(initial) = &details.after_action else {
            return UNKNOWN;
        };
        if !matches!(command, "set-value" | "type")
            || initial.action.as_deref() != Some(command)
            || self.disposition.as_ref().map(Disposition::pair)
                != Some(("delivered_unverified", "unsafe"))
        {
            return UNKNOWN;
        }
        // agent-desktop 1.4.1 verification_error attaches post_state only
        // when it actually read a state and the requested change did not match.
        let verified = match initial.disposition.as_ref().map(Disposition::pair) {
            Some(("delivered_verified", "unsafe")) => true,
            Some(("delivered_unverified", "unsafe")) => false,
            _ => return UNKNOWN,
        };
        let Some(state) = &details.post_state else {
            return "操作后回读控件失败，无法确认内容（ACTION_FAILED）";
        };
        if !matches!(state.role.as_deref(), Some("textfield" | "combobox")) {
            return UNKNOWN;
        }
        if verified {
            "初次核对一致，随后回读的控件内容已变化（ACTION_FAILED）"
        } else {
            "回读的控件内容与预期不符（ACTION_FAILED）"
        }
    }

    fn reason(&self, command: &str, headed: bool) -> &'static str {
        let kind = self.details.as_ref().and_then(|d| d.kind.as_deref());
        match self.code.as_str() {
            "PERM_DENIED" => PERMISSION,
            "TIMEOUT" if command == "wait" || kind == Some("actionability_timeout") => self
                .details
                .as_ref()
                .and_then(Details::failed_check)
                .unwrap_or("控件尚未通过实时操作检查，请确认窗口可见、控件可用"),
            "APP_UNRESPONSIVE" if kind == Some("live_identity_evidence") => "暂时无法核实控件身份",
            "TIMEOUT" | "APP_UNRESPONSIVE" => TIMEOUT,
            "AMBIGUOUS_TARGET" => "存在多个目标，请仅保留一个匹配窗口和控件",
            "APP_NOT_FOUND" => NO_APP,
            "STALE_REF" | "ELEMENT_NOT_FOUND" | "WINDOW_NOT_FOUND" => "应用窗口或控件已变化",
            "SNAPSHOT_NOT_FOUND" => "找不到本次控件快照（SNAPSHOT_NOT_FOUND）",
            "ACTION_NOT_SUPPORTED" | "POLICY_DENIED"
                if matches!(command, "focus" | "type") && headed =>
            {
                "该控件不支持前台输入"
            }
            "POLICY_DENIED" if kind == Some("background_chord") => {
                "系统不允许向后台应用发送此组合键"
            }
            "ACTION_NOT_SUPPORTED" | "POLICY_DENIED" if headed => {
                "目标不支持此前台操作，未更改执行方式"
            }
            "NOTIFICATION_NOT_FOUND" => "通知已移动或消失，请核对通知中心",
            "PLATFORM_NOT_SUPPORTED" => "当前系统不支持此操作",
            "ACTION_NOT_SUPPORTED" | "POLICY_DENIED" => "该控件不支持后台操作",
            "INVALID_ARGS" => "命令或控件参数被拒绝（INVALID_ARGS）",
            "TEXT_DROPPED" => "应用未完整接收文字（TEXT_DROPPED）",
            "INTERNAL" => "内置组件内部错误（INTERNAL）",
            "ACTION_FAILED" => match kind {
                Some("target_disabled_app_inactive") => "目标应用在后台时禁用了控件",
                Some("live_read_incomplete") => "无法完整读取控件的实时状态",
                Some("post_action_verification") => self.verification_reason(command),
                Some("screen_locked" | "no_console_session") => "桌面已锁定或没有可用的桌面会话",
                _ if self.details.as_ref().is_some_and(|d| d.ax_error.is_some()) => {
                    "系统辅助功能接口返回错误（ACTION_FAILED）"
                }
                _ => self
                    .details
                    .as_ref()
                    .and_then(Details::failed_check)
                    .unwrap_or("应用未完成操作核验（ACTION_FAILED）"),
            },
            _ => "内置组件没有返回可识别的错误类型",
        }
    }

    fn failure(&self, command: &str, headed: bool) -> DispatchError {
        let action = match command {
            "set-value" => "填写",
            "type" if headed => "前台输入",
            "type" => "后台插入",
            "click" | "double-click" | "triple-click" | "right-click" => "点击",
            "clear" => "清空",
            "toggle" => "切换状态",
            "select" => "选择",
            "scroll" | "scroll-to" => "滚动",
            "press" => "按键",
            "hover" | "drag" | "mouse-wheel" | "mouse-move" | "mouse-click" => "指针操作",
            "launch" | "close-app" => "应用操作",
            "maximize" | "minimize" | "resize-window" | "move-window" | "focus-window"
            | "restore" => "窗口操作",
            "clipboard-set" | "clipboard-clear" => "剪贴板操作",
            "screenshot" => "截图",
            "open-system-surface"
            | "notification-action"
            | "dismiss-notification"
            | "dismiss-all-notifications" => "通知操作",
            "check" => "勾选",
            "uncheck" => "取消勾选",
            "expand" => "展开",
            "collapse" => "收起",
            "focus" => return focus_failure(self.reason(command, headed)),
            _ => return DispatchError::Blocked(self.reason(command, headed).into()),
        };
        let reason = self.reason(command, headed);
        let evidence = self.disposition.as_ref().map(Disposition::pair);
        match evidence {
            Some(("not_delivered", "safe"))
                if !self.details.as_ref().is_some_and(Details::may_have_acted) =>
            {
                DispatchError::Blocked(format!("{action}指令未发出\n{reason}"))
            }
            Some(("delivered_unverified" | "delivered_verified", "unsafe")) => {
                DispatchError::Uncertain(format!(
                    "{action}指令已发出，结果请人工核对，勿重复操作\n{reason}"
                ))
            }
            _ => DispatchError::Uncertain(format!(
                "无法确定{action}指令是否送达，请核对，勿重复操作\n{reason}"
            )),
        }
    }
}

// Focus can move the cursor, but its process never receives the user's text.
fn focus_failure(reason: &str) -> DispatchError {
    DispatchError::Blocked(format!("未能确认控件已聚焦，未发送正文\n{reason}"))
}

fn uncertain(command: &str, reason: String) -> DispatchError {
    if command == "focus" {
        focus_failure(&reason)
    } else {
        DispatchError::Uncertain(reason)
    }
}

pub(super) type Reply<T> = std::result::Result<T, DispatchError>;

#[cfg(test)]
pub(super) fn decode<T: DeserializeOwned>(command: &str, success: bool, bytes: &[u8]) -> Reply<T> {
    decode_reply(command, false, success, bytes)
}

fn decode_reply<T: DeserializeOwned>(
    command: &str,
    headed: bool,
    success: bool,
    bytes: &[u8],
) -> Reply<T> {
    let invalid = || uncertain(command, INVALID.into());
    let reply: Envelope<T> = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if reply.version != "2.7" || reply.command != command || success != reply.ok {
        return Err(invalid());
    }
    match (reply.ok, reply.data, reply.error) {
        (true, Some(data), None) => Ok(data),
        (false, None, Some(error)) => Err(error.failure(command, headed)),
        _ => Err(invalid()),
    }
}

pub(super) trait Driver {
    fn place_caret(&self, _window: &super::discovery::Window, _selector: &str) -> Result<()> {
        Err("无法在后台定位光标，未请求聚焦或发送正文（CARET_UNAVAILABLE）".into())
    }
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Reply<T>;
    fn read<T: DeserializeOwned>(&self, args: &[&str]) -> Result<T> {
        self.invoke(args, None).map_err(DispatchError::message)
    }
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

// The Mac driver stores a window's pre-maximize bounds under its state
// root. Share only these commands, never snapshots, approvals or user sessions.
static WINDOW_STATE: std::sync::Mutex<Option<Session>> = std::sync::Mutex::new(None);
pub(crate) fn clear_window_state() {
    if let Ok(mut active) = WINDOW_STATE.lock() {
        active.take();
    }
}

impl Driver for Session {
    #[cfg(target_os = "macos")]
    fn place_caret(&self, window: &super::discovery::Window, selector: &str) -> Result<()> {
        super::mac_caret::place(window, selector)
    }
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Reply<T> {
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
        let root = if matches!(args.first(), Some(&"maximize" | &"restore")) {
            let mut state = WINDOW_STATE
                .lock()
                .map_err(|_| DispatchError::Blocked("无法读取窗口还原记录".into()))?;
            if state.is_none() {
                *state = Some(Session::new().map_err(DispatchError::Blocked)?);
            }
            state
                .as_ref()
                .ok_or_else(|| DispatchError::Blocked(INVALID.into()))?
                .scratch
                .join("frames")
        } else {
            self.scratch.join("state")
        };
        cmd.env("AGENT_DESKTOP_HOME", root)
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
        let mut child = cmd
            .spawn()
            .map_err(|_| DispatchError::Blocked(UNAVAILABLE.into()))?;
        let result = exchange(&mut child, input, DEADLINE);
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let (success, bytes) = result.map_err(|reason| uncertain(args[0], reason))?;
        decode_reply(args[0], args.contains(&"--headed"), success, &bytes)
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

#[cfg(test)]
#[path = "receipt_tests.rs"]
mod receipt_tests;
