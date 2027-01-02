use super::{Blocked, Driver, Frame, Kind, Located, Reply, Result, Step, Window, prepare, receipt};

pub(super) enum Action {
    Launch,
    Focus,
    Close,
    Window(&'static str),
    Resize(i32, i32),
    Move(i32, i32),
    Key(String, bool),
    Click(i32, i32),
    Pointer(i32, i32, Option<i32>),
}

fn shortcut(raw: &str) -> Result<String> {
    let compact = raw.replace(' ', "").to_ascii_lowercase();
    let (prefix, key) = compact.rsplit_once('+').unwrap_or(("", &compact));
    let key = match key {
        "enter" => "return",
        "esc" => "escape",
        _ => key,
    };
    let modifier = match prefix {
        "" if !compact.contains('+')
            && matches!(
                key,
                "return" | "tab" | "escape" | "space" | "up" | "down" | "left" | "right"
            ) =>
        {
            return Ok(key.into());
        }
        "shift" if matches!(key, "return" | "tab") => "shift",
        "ctrl" | "cmd" if matches!(key, "a" | "f" | "g" | "s" | "z" | "return") => prefix,
        "ctrl+shift" | "cmd+shift" if key == "z" => prefix,
        _ => return Err("仅支持常用导航、查找、选择、保存、撤销或确认按键".into()),
    };
    if cfg!(windows) && modifier.starts_with("cmd") {
        return Err("Windows 请使用 Ctrl 组合键".into());
    }
    Ok(format!("{modifier}+{key}"))
}

fn numbers(raw: &str) -> Result<Vec<i32>> {
    raw.split([',', '，'])
        .map(|value| {
            value
                .trim()
                .parse::<i32>()
                .map_err(|_| "坐标、尺寸和滚动行数请使用整数".into())
        })
        .collect()
}

impl Action {
    pub(super) fn parse(kind: Kind, app: &str, text: &str) -> Result<Self> {
        if text.len() > 64
            || text.chars().any(char::is_control)
            || (!kind.uses_text() && !text.is_empty())
        {
            return Err("请核对窗口操作参数，不能附加正文或命令".into());
        }
        Ok(match kind {
            Kind::AppLaunch => {
                if !app.starts_with(char::is_alphanumeric)
                    || app.contains("..")
                    || app.contains(" --")
                    || !app
                        .chars()
                        .all(|c| c.is_alphanumeric() || " ._-()".contains(c))
                    || matches!(
                        app.to_ascii_lowercase().as_str(),
                        "wang.xjccc.todolist"
                            | "todo-list"
                            | "todo-list.exe"
                            | "待办清单"
                            | "待办清单.app"
                    )
                {
                    return Err(
                        "请指定其他已安装应用的名称或标识，不支持路径、网址或附加参数".into(),
                    );
                }
                Self::Launch
            }
            Kind::AppClose => Self::Close,
            Kind::AppFocusWindow => Self::Focus,
            Kind::AppMinimize => Self::Window("minimize"),
            Kind::AppMaximize => Self::Window("maximize"),
            Kind::AppRestore => Self::Window("restore"),
            Kind::AppPress | Kind::AppForegroundPress => {
                Self::Key(shortcut(text)?, kind == Kind::AppForegroundPress)
            }
            Kind::AppResizeWindow => match numbers(&text.replace(['x', 'X', '×'], ","))?[..] {
                [w @ 1..=32768, h @ 1..=32768] => Self::Resize(w, h),
                _ => return Err("窗口尺寸请使用宽,高，例如 1024,768".into()),
            },
            Kind::AppMoveWindow => match numbers(text)?[..] {
                [x @ -65535..=65535, y @ -65535..=65535] => Self::Move(x, y),
                _ => return Err("窗口位置请使用屏幕坐标，例如 100,80".into()),
            },
            Kind::AppMouseMove | Kind::AppMouseClick | Kind::AppMouseWheel => {
                match numbers(text)?[..] {
                    [x, y, dy]
                        if kind == Kind::AppMouseWheel
                            && x >= 0
                            && y >= 0
                            && (1..=100).contains(&dy.unsigned_abs()) =>
                    {
                        Self::Pointer(x, y, Some(dy))
                    }
                    [x, y] if kind == Kind::AppMouseMove && x >= 0 && y >= 0 => {
                        Self::Pointer(x, y, None)
                    }
                    [x, y] if kind == Kind::AppMouseClick && x >= 0 && y >= 0 => Self::Click(x, y),
                    _ => {
                        return Err(
                            "请输入窗口内坐标 x,y，滚轮还需输入 1 至 100 行，向下为负数".into()
                        );
                    }
                }
            }
            _ => return Err("不支持的窗口操作".into()),
        })
    }

    pub(super) fn input(&self) -> bool {
        matches!(self, Self::Key(..) | Self::Click(..) | Self::Pointer(..))
    }

    pub(super) fn point(&self) -> Option<(i32, i32)> {
        match *self {
            Self::Click(x, y) | Self::Pointer(x, y, _) => Some((x, y)),
            _ => None,
        }
    }

    pub(super) fn dispatch(
        &self,
        driver: &impl Driver,
        step: &Step,
        window: &Window,
        frame: Option<Frame>,
        approved: &str,
    ) -> Reply<String> {
        let id = window.id.as_str();
        let app = step.app.as_str();
        // Only the explicitly foreground variants may activate a window.
        // Never silently retry a background action with --headed.
        if matches!(self, Self::Pointer(..) | Self::Key(..))
            && !frontmost(driver, window).map_err(Blocked)?
        {
            if matches!(self, Self::Key(_, false)) {
                return Err(Blocked(
                    "目标窗口未持有键盘焦点，未发送按键。需要切窗时请明确选择前台按键（KEY_FOCUS）"
                        .into(),
                ));
            }
            receipt::focus(driver, app, window)?;
            let active = prepare(driver, step, self).map_err(Blocked)?;
            if active.detail != approved
                || !active.window.is_some_and(|w| w.is_focused == Some(true))
                || (matches!(self, Self::Key(..)) && !frontmost(driver, window).map_err(Blocked)?)
            {
                return Err(Blocked(
                    "激活后窗口、焦点或内容已变化，未发送后续输入".into(),
                ));
            }
        }
        match self {
            Self::Launch => Err(Blocked("启动操作的目标类型错误".into())),
            Self::Focus => receipt::focus(driver, app, window),
            Self::Key(combo, headed) => {
                let mut args = vec!["press", combo, "--app", app, "--window-id", id];
                if *headed {
                    args.push("--headed");
                }
                receipt::key(driver, &args)
            }
            Self::Click(x, y) => receipt::click(driver, window, *x, *y),
            Self::Pointer(x, y, dy) => {
                let Some(frame) = frame else {
                    return Err(Blocked("目标窗口位置不明".into()));
                };
                let (x, y) = (frame.x + f64::from(*x), frame.y + f64::from(*y));
                guard_point(driver, window, frame, x, y).map_err(Blocked)?;
                receipt::pointer(driver, x, y, *dy)
            }
            Self::Close => receipt::close(driver, app, window),
            Self::Resize(w, h) => receipt::window(
                driver,
                window,
                &[
                    "resize-window",
                    "--app",
                    app,
                    "--window-id",
                    id,
                    "--width",
                    &w.to_string(),
                    "--height",
                    &h.to_string(),
                ],
            ),
            Self::Move(x, y) => receipt::window(
                driver,
                window,
                &[
                    "move-window",
                    "--app",
                    app,
                    "--window-id",
                    id,
                    &format!("--x={x}"),
                    &format!("--y={y}"),
                ],
            ),
            Self::Window(command) => {
                let mut args = vec![*command, "--app", app, "--window-id", id];
                if *command == "restore" && window.minimized == Some(true) {
                    args.push("--headed");
                }
                receipt::window(driver, window, &args)
            }
        }
    }
}

// --app on macOS can mark an app's last focused window as focused even
// while another application is in front. Check the desktop-wide inventory.
pub(super) fn frontmost(driver: &impl Driver, window: &Window) -> Result<bool> {
    let all: Vec<Window> = driver.read(&["list-windows"])?;
    let mut focused = all.iter().filter(|w| w.is_focused == Some(true));
    Ok(focused
        .next()
        .is_some_and(|w| window.same_owner(w) && window.title == w.title)
        && focused.next().is_none())
}

// An unscoped physical wheel event cannot be safely guessed through overlapping
// windows. Check the global inventory immediately before posting the gesture.
fn guard_point(driver: &impl Driver, window: &Window, frame: Frame, x: f64, y: f64) -> Result<()> {
    let all: Vec<Located> = driver.read(&["list-windows"])?;
    let mut focused = all
        .iter()
        .filter(|entry| entry.window.is_focused == Some(true));
    let active = focused.next().filter(|entry| {
        entry.window.same_owner(window)
            && entry.window.title == window.title
            && entry.bounds == Some(frame)
    });
    if active.is_none()
        || focused.next().is_some()
        || all.iter().any(|w| {
            w.window.id != window.id
                && w.window.minimized != Some(true)
                && w.window.visible != Some(false)
                && w.bounds.is_none_or(|bounds| bounds.contains(x, y))
        })
    {
        return Err("请确认目标窗口已在前台，坐标处无其他窗口重叠".into());
    }
    Ok(())
}
