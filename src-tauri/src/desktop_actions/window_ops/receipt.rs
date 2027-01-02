//! Receipts are typed by the target they claim. A verified window operation
//! and a successfully dispatched input event prove different things.
use super::super::DispatchError::Uncertain;
use super::{Deserialize, Disposition, Driver, Reply, Window};

fn checked(ok: bool, message: &str) -> Reply<String> {
    if ok {
        Ok(message.into())
    } else {
        Err(Uncertain(
            "窗口操作回执与请求不一致，请核对结果，勿重复执行（WINDOW_RECEIPT）".into(),
        ))
    }
}

fn delivered(status: &Disposition) -> bool {
    matches!(
        status.pair(),
        ("delivered_verified" | "delivered_unverified", "unsafe")
    )
}

fn settled(status: &Disposition) -> bool {
    matches!(
        status.pair(),
        ("delivered_verified", "unsafe") | ("not_delivered", "safe")
    )
}

#[derive(Deserialize)]
struct Started {
    disposition: Disposition,
    app: String,
    pid: u32,
    process_instance: String,
    focus_returned: Option<bool>,
}

pub(super) fn launch(driver: &impl Driver, app: &str) -> Reply<String> {
    let result: Started = driver.invoke(&["launch", "--app", app, "--timeout", "8000"], None)?;
    checked(
        settled(&result.disposition)
            && !result.app.is_empty()
            && result.pid > 0
            && result.pid != std::process::id()
            && !result.process_instance.is_empty()
            && result.focus_returned != Some(false)
            && super::discovery::running(driver, app, result.pid, &result.process_instance)
                .unwrap_or(false),
        "应用进程已运行，窗口就绪情况需另行检查",
    )
}

#[derive(Deserialize)]
struct Focus {
    disposition: Disposition,
    focused: Window,
}

pub(super) fn focus(driver: &impl Driver, app: &str, window: &Window) -> Reply<String> {
    let result: Focus = driver.invoke(
        &[
            "focus-window",
            "--app",
            app,
            "--window-id",
            &window.id,
            "--headed",
        ],
        None,
    )?;
    checked(
        settled(&result.disposition)
            && window.same_owner(&result.focused)
            && result.focused.is_focused == Some(true),
        "已核对目标窗口位于前台",
    )
}

#[derive(Deserialize)]
struct Process {
    pid: u32,
    instance: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Target {
    Window { id: String, process: Process },
    App { process: Process },
    Pointer { point: Point },
}

#[derive(Deserialize)]
struct Point {
    x: f64,
    y: f64,
}

#[derive(Default, Deserialize)]
struct Details {
    focus_returned: Option<bool>,
    verification_scope: Option<String>,
    evidence: Option<String>,
}

#[derive(Deserialize)]
struct Report {
    disposition: Disposition,
    action: String,
    target: Target,
    #[serde(default)]
    details: Details,
    method: Option<String>,
    window_id: Option<String>,
    window_x: Option<f64>,
    window_y: Option<f64>,
    count: Option<u32>,
    dy: Option<f64>,
}

impl Report {
    fn matches_window(&self, window: &Window) -> bool {
        matches!(&self.target, Target::Window{id,process} if window.matches_instance(id,process.pid,Some(&process.instance)))
            && self.details.focus_returned != Some(false)
    }
}

pub(super) fn close(driver: &impl Driver, app: &str, window: &Window) -> Reply<String> {
    let result: Report = driver.invoke(
        &["close-app", "--app", app, "--window-id", &window.id],
        None,
    )?;
    let exited = matches!(
        (
            result.disposition.pair(),
            result.details.evidence.as_deref()
        ),
        (
            ("delivered_verified", "unsafe"),
            Some("process_instance_exited")
        ) | (
            ("not_delivered", "safe"),
            Some("process_instance_not_running")
        )
    );
    checked(
        result.action == "close-app"
            && result.method.as_deref() == Some("graceful")
            && matches!(&result.target,Target::App{process} if window.matches_instance(&window.id,process.pid,Some(&process.instance)))
            && result.details.focus_returned != Some(false)
            && exited,
        "已核实原应用进程退出",
    )
}

pub(super) fn window(driver: &impl Driver, window: &Window, args: &[&str]) -> Reply<String> {
    let result: Report = driver.invoke(args, None)?;
    // Mac reads back size and position separately. v1.4.1 does not claim
    // the whole maximized frame was observed in a single operation.
    if args[0] == "maximize"
        && result.action == "maximize"
        && result.matches_window(window)
        && result.disposition.pair() == ("delivered_unverified", "unsafe")
    {
        return Err(Uncertain(
            "已请求最大化，未能同时核实窗口大小和位置，请人工核对（MAXIMIZE_UNVERIFIED）".into(),
        ));
    }
    let verified = match result.disposition.pair() {
        ("not_delivered", "safe") => {
            result.details.evidence.as_deref() == Some("window_already_in_requested_state")
        }
        ("delivered_verified", "unsafe") => matches!(
            (args[0], result.details.verification_scope.as_deref()),
            ("move-window", Some("window_position"))
                | ("resize-window", Some("window_size"))
                | ("minimize", Some("window_minimized_state"))
                | ("maximize", Some("window_maximized_state"))
                | ("restore", Some("window_size" | "window_minimized_state"))
        ),
        _ => false,
    };
    checked(
        result.action == args[0] && result.matches_window(window) && verified,
        "桌面组件已核对窗口状态",
    )
}

pub(super) fn key(driver: &impl Driver, args: &[&str]) -> Reply<String> {
    let result: super::super::Receipt = driver.invoke(args, None)?;
    // v1.4.1 scoped dispatch uses press_key on both Mac and Windows.
    checked(
        matches!(result.action.as_str(), "press" | "press_key") && delivered(&result.disposition),
        "已发送按键，请核对应用内结果",
    )
}

pub(super) fn click(driver: &impl Driver, window: &Window, x: i32, y: i32) -> Reply<String> {
    let result: Report = driver.invoke(
        &[
            "mouse-click",
            "--window-id",
            &window.id,
            "--window-xy",
            &format!("{x},{y}"),
        ],
        None,
    )?;
    // Windows invokes the element click; Mac labels its window click directly.
    checked(
        matches!(result.action.as_str(), "click" | "mouse-click")
            && delivered(&result.disposition)
            && result.matches_window(window)
            && result.window_id.as_ref() == Some(&window.id)
            && result.window_x == Some(f64::from(x))
            && result.window_y == Some(f64::from(y))
            && result.count == Some(1),
        "已向指定窗口发送一次点击，请核对应用内结果",
    )
}

pub(super) fn pointer(driver: &impl Driver, x: f64, y: f64, dy: Option<i32>) -> Reply<String> {
    let (command, result): (&str, Report) = match dy {
        Some(lines) => (
            "mouse-wheel",
            driver.invoke(
                &[
                    "mouse-wheel",
                    "--headed",
                    &format!("--x={x}"),
                    &format!("--y={y}"),
                    &format!("--dy={lines}"),
                ],
                None,
            )?,
        ),
        None => (
            "mouse-move",
            driver.invoke(&["mouse-move", "--headed", &format!("--xy={x},{y}")], None)?,
        ),
    };
    checked(
        result.action == command
            && delivered(&result.disposition)
            && matches!(result.target,Target::Pointer{point} if point.x==x && point.y==y)
            && result.dy == dy.map(f64::from),
        "已发送指针操作，请核对应用内结果",
    )
}
