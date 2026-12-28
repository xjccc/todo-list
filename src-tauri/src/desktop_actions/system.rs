//! Device-level actions have no implicit application or first matching control.
//! Only the window screenshot can create a file. No AI-supplied path is accepted.
use super::{
    CHANGED,
    DispatchError::{Blocked, Uncertain},
    Disposition, Driver, Kind, Receipt, Step, UNSUPPORTED, approval, discovery, inspect,
    native::Reply,
};
use crate::storage::Result;
use serde::Deserialize;
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[path = "notification.rs"]
mod notification;

pub(super) fn probe(driver: &impl Driver, kind: Kind, app: &str) -> Result<String> {
    if matches!(kind, Kind::AppScreenshot | Kind::AppSurfaces) {
        discovery::resolve(driver, app).map_err(|e| e.detail)?;
        return Ok("窗口可定位，执行前将重新核对权限和页面".into());
    }
    if kind.is_notification() || kind == Kind::AppNotifications {
        return Ok("请先打开系统通知中心，执行时核对当前通知".into());
    }
    Ok("内置组件可用，确认时不会预先更改系统状态".into())
}

pub(super) fn preview(driver: &impl Driver, step: &Step) -> Result<String> {
    match step.kind {
        Kind::AppWait => Ok(format!("「{}」中的「{}」", step.app, step.target)),
        Kind::AppScreenshot | Kind::AppSurfaces => {
            let view = inspect(driver, &step.app, step.kind)?;
            Ok(format!(
                "「{}」当前窗口{}",
                view.owner.app.name,
                approval::stamp(&view, step.kind, false)?
            ))
        }
        kind if kind.is_notification() => notification::preview(driver, step),
        kind if kind.is_system() => Ok("当前电脑 · 系统操作".into()),
        _ => Err(UNSUPPORTED.into()),
    }
}

pub(super) fn perform(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    expected: &str,
) -> Reply<String> {
    if step.kind.is_notification() {
        return notification::perform(driver, step, expected);
    }
    if matches!(step.kind, Kind::AppScreenshot | Kind::AppSurfaces) {
        let view = inspect(driver, &step.app, step.kind).map_err(Blocked)?;
        let stamp = approval::stamp(&view, step.kind, false).map_err(Blocked)?;
        if format!("「{}」当前窗口{stamp}", view.owner.app.name) != expected {
            return Err(Blocked(CHANGED.into()));
        }
        let win = &view.owner.window;
        if step.kind == Kind::AppScreenshot {
            return screenshot(driver, win);
        }
        #[derive(Deserialize)]
        struct Surfaces {
            pid: u32,
            surfaces: Vec<serde::de::IgnoredAny>,
        }
        let result: Surfaces = driver
            .read(&["list-surfaces", "--window-id", &win.id])
            .map_err(Blocked)?;
        if result.pid != win.pid {
            return Err(Blocked(CHANGED.into()));
        }
        return Ok(format!("窗口相关界面共 {} 个", result.surfaces.len()));
    }
    if preview(driver, step).map_err(Blocked)? != expected {
        return Err(Blocked(CHANGED.into()));
    }
    match step.kind {
        Kind::AppWait => wait(driver, step).map_err(Blocked),
        Kind::AppDiagnostics => super::diagnostics::run(driver).map_err(Blocked),
        Kind::AppDisplays => {
            #[derive(Deserialize)]
            struct Display {
                is_primary: bool,
            }
            let list: Vec<Display> = driver.read(&["list-displays"]).map_err(Blocked)?;
            if list.iter().filter(|s| s.is_primary).count() != 1 {
                return Err(Blocked("无法确认主显示器".into()));
            }
            Ok(format!("已连接 {} 台显示器", list.len()))
        }
        Kind::AppClipboardRead => Ok(format!(
            "剪贴板文本 {} 字符",
            clipboard(driver)
                .map_err(Blocked)?
                .unwrap_or_default()
                .chars()
                .count()
        )),
        Kind::AppClipboardSet | Kind::AppClipboardClear => write_clipboard(driver, step.kind, text),
        Kind::AppNotifications => notification::count(driver).map_err(Blocked),
        Kind::AppNotificationCenter => open_center(driver),
        _ => Err(Blocked(UNSUPPORTED.into())),
    }
}

fn wait(driver: &impl Driver, step: &Step) -> Result<String> {
    #[derive(Deserialize)]
    struct Count {
        count: usize,
    }
    let (prop, key) = step
        .target
        .strip_prefix('#')
        .map_or(("--name", step.target.as_str()), |id| ("--native-id", id));
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err("等待控件超时（TARGET_TIMEOUT）".into());
        }
        let timeout = left.as_millis().clamp(1, 9000).to_string();
        let owner = match discovery::resolve(driver, &step.app) {
            Ok(owner) => owner,
            Err(p) if discovery::awaiting_window(&p.detail) => {
                std::thread::sleep(
                    Duration::from_millis(200)
                        .min(deadline.saturating_duration_since(Instant::now())),
                );
                continue;
            }
            Err(p) => return Err(p.detail),
        };
        let found: Count = driver.read(&[
            "find",
            "--window-id",
            &owner.window.id,
            prop,
            key,
            "--exact",
            "--count",
            "--timeout-ms",
            &timeout,
        ])?;
        if found.count > 1 {
            return Err("等待目标不唯一，已停止".into());
        }
        if found.count == 1 {
            let view = inspect(driver, &step.app, step.kind)?;
            if view.owner.window != owner.window {
                return Err(CHANGED.into());
            }
            view.target(step.kind, &step.target).map_err(|e| e.detail)?;
            if Instant::now() <= deadline {
                return Ok("已等到唯一可见控件".into());
            }
            return Err("等待控件超时（TARGET_TIMEOUT）".into());
        }
        std::thread::sleep(
            Duration::from_millis(200).min(deadline.saturating_duration_since(Instant::now())),
        );
    }
}

fn clipboard(driver: &impl Driver) -> Result<Option<String>> {
    #[derive(Deserialize)]
    struct Content {
        r#type: String,
        found: Option<bool>,
        text: Option<String>,
    }
    let value: Content = driver.read(&["clipboard-get", "--format", "text"])?;
    match (value.r#type.as_str(), value.found, value.text) {
        ("text", Some(false), None) => Ok(None),
        ("text", Some(true) | None, Some(text)) => Ok(Some(text)),
        _ => Err("剪贴板格式不可核对".into()),
    }
}

fn write_clipboard(driver: &impl Driver, kind: Kind, text: &str) -> Reply<String> {
    let (cmd, input) = if kind == Kind::AppClipboardSet {
        (vec!["clipboard-set", "--headed", "--stdin"], Some(text))
    } else {
        (vec!["clipboard-clear", "--headed"], None)
    };
    let receipt: Receipt = driver.invoke(&cmd, input)?;
    if receipt.action == cmd[0]
        && matches!(
            receipt.disposition.pair(),
            ("delivered_verified" | "delivered_unverified", "unsafe")
        )
        && clipboard(driver).is_ok_and(|v| v.as_deref() == input)
    {
        Ok("已核实剪贴板文本状态".into())
    } else {
        Err(Uncertain("剪贴板结果不明，请人工核对，勿重试".into()))
    }
}

fn open_center(driver: &impl Driver) -> Reply<String> {
    #[derive(Deserialize)]
    struct Surface {
        surface: String,
        disposition: Disposition,
    }
    let name = if cfg!(windows) {
        "action-center"
    } else {
        "notification-center"
    };
    let response: Surface = driver.invoke(
        &["open-system-surface", "--surface", name, "--headed"],
        None,
    )?;
    if response.surface == name
        && matches!(
            response.disposition.pair(),
            ("delivered_verified", "unsafe") | ("not_delivered", "safe")
        )
    {
        Ok("系统通知中心已打开".into())
    } else {
        Err(Uncertain("无法确认通知中心状态".into()))
    }
}

fn screenshot(driver: &impl Driver, win: &discovery::Window) -> Reply<String> {
    #[derive(Deserialize)]
    struct Image {
        path: PathBuf,
        format: String,
        width: u32,
        height: u32,
    }
    let folder = std::env::home_dir()
        .ok_or_else(|| Blocked("未找到本机用户目录".into()))?
        .join("Pictures")
        .join("TodoList");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Blocked("系统时间异常".into()))?
        .as_nanos();
    let name = format!("window-{stamp}.png");
    let path = folder.join(&name);
    fs::create_dir_all(&folder).map_err(|_| Blocked("无法访问本机图片目录".into()))?;
    if !fs::symlink_metadata(&folder).is_ok_and(|s| s.is_dir()) || path.try_exists().unwrap_or(true)
    {
        return Err(Blocked("截图保存目录或文件不可用".into()));
    }
    let filename = path
        .to_str()
        .ok_or_else(|| Blocked("图片路径不可用".into()))?;
    let data: Image = driver.invoke(&["screenshot", filename, "--window-id", &win.id], None)?;
    if data.path != path
        || data.format != "png"
        || data.width == 0
        || data.height == 0
        || !fs::symlink_metadata(&path).is_ok_and(|s| s.is_file() && s.len() > 8)
    {
        return Err(Uncertain("无法核实已保存的截图，请检查图片目录".into()));
    }
    Ok(format!("已保存到 Pictures/TodoList/{name}"))
}
