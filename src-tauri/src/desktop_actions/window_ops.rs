//! Named applications and windows. A step never receives a free-form CLI
//! command, a process id, or an unscoped click/keyboard fallback.
use super::{
    CHANGED,
    DispatchError::Blocked,
    Disposition, Driver, Kind, Node, Owner, Step, approval, capture,
    discovery::{self, Window},
    native::Reply,
};
use crate::storage::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[path = "window_ops/command.rs"]
mod command;
use command::Action;
#[path = "window_ops/receipt.rs"]
mod receipt;

#[path = "window_ops/grid_paste.rs"]
pub(crate) mod grid_paste;

pub(crate) fn validate(kind: Kind, app: &str, text: &str) -> Result<()> {
    Step::validate_app(app)?;
    Action::parse(kind, app, text).map(|_| ())
}

fn hint(kind: Kind, minimized: bool) -> &'static str {
    match kind {
        Kind::AppLaunch => "按应用名称后台启动或复用。安装情况在确认后核实",
        Kind::AppClose => "将退出整个应用。请先保存所有文档，不强制退出",
        Kind::AppFocusWindow => "将切到目标窗口",
        Kind::AppRestore if minimized => "从最小化还原，将窗口切到前台",
        Kind::AppMouseMove | Kind::AppMouseWheel => {
            "将激活目标窗口并移动真实指针，请勿遮挡窗口或操作鼠标"
        }
        Kind::AppMouseClick => "按窗口左上角相对坐标单击，可能提交内容，请核对位置",
        Kind::AppForegroundPress => "将切到目标窗口并发送按键，可能提交内容",
        Kind::AppPress => "不切换窗口，目标需已持有键盘焦点，按键可能提交内容",
        _ => "已定位唯一窗口，执行前将重新核对",
    }
}

fn resolve(driver: &impl Driver, kind: Kind, app: &str) -> Result<Owner> {
    discovery::resolve_window(driver, app, kind == Kind::AppRestore).map_err(|p| p.detail)
}

pub(super) fn probe(driver: &impl Driver, kind: Kind, app: &str) -> Result<String> {
    if kind == Kind::AppLaunch {
        validate(kind, app, "")?;
        return Ok(hint(kind, false).into());
    }
    let owner = resolve(driver, kind, app)?;
    Ok(hint(kind, owner.window.minimized == Some(true)).into())
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
pub(super) struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Frame {
    fn contains(self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

#[derive(Deserialize)]
struct Located {
    #[serde(flatten)]
    window: Window,
    bounds: Option<Frame>,
}

fn frame(driver: &impl Driver, app: &str, expected: &Window) -> Result<Frame> {
    let listed: Vec<Located> = driver.read(&["list-windows", "--app", app])?;
    let [single] = listed.as_slice() else {
        return Err(CHANGED.into());
    };
    if single.window != *expected {
        return Err(CHANGED.into());
    }
    single
        .bounds
        .ok_or_else(|| "无法读取窗口位置，不能使用坐标操作".into())
}

// Bind the focused control for a key press even if another element in this
// window has exactly the same title. Never forward input to a password field.
fn bind_input(node: &Node, digest: &mut Sha256, pointer: bool, hidden_parent: bool) -> Result<()> {
    let hidden = hidden_parent || node.hidden();
    if pointer && hidden {
        return Ok(());
    }
    if node.sensitive() {
        return Err("窗口包含安全输入框，不能执行按键或指针操作".into());
    }
    // Keyboard input follows the focused control. Pointer gestures follow
    // geometry instead: activating the window itself may change focus flags.
    if pointer {
        digest.update(serde_json::to_vec(&node.bounds).map_err(|_| CHANGED)?);
    } else {
        let focused = node.states.iter().any(|s| s == "focused");
        if hidden && focused {
            return Err("键盘焦点位于不可见控件，请先核对目标".into());
        }
        digest.update([u8::from(focused)]);
    }
    for child in &node.children {
        bind_input(child, digest, pointer, hidden)?;
    }
    Ok(())
}

struct Plan {
    detail: String,
    window: Option<Window>,
    frame: Option<Frame>,
}

fn prepare(driver: &impl Driver, step: &Step, action: &Action) -> Result<Plan> {
    if !step.confirm || !step.target.is_empty() {
        return Err("窗口操作必须逐步确认，只能指定应用".into());
    }
    Step::validate_app(&step.app)?;
    if step.kind == Kind::AppLaunch {
        return Ok(Plan {
            detail: format!("「{}」 · {}", step.app, hint(step.kind, false)),
            window: None,
            frame: None,
        });
    }
    let mut digest = Sha256::new();
    let owner = if action.input() {
        let view = capture(driver, &step.app).map_err(|p| p.detail)?;
        digest.update(approval::stamp(&view, step.kind, false)?);
        bind_input(
            &view.snapshot.tree,
            &mut digest,
            action.point().is_some(),
            false,
        )?;
        view.owner
    } else {
        resolve(driver, step.kind, &step.app)?
    };
    let window = &owner.window;
    let frame = if let Some((x, y)) = action.point() {
        let bounds = frame(driver, &step.app, window)?;
        if !bounds.contains(bounds.x + f64::from(x), bounds.y + f64::from(y)) {
            return Err("坐标超出当前窗口，请以窗口左上角为原点".into());
        }
        Some(bounds)
    } else {
        None
    };
    // Never expose other apps' window titles or their accessibility tree.
    digest.update(
        serde_json::to_vec(&(&owner, step.kind, &step.app, &step.text, frame))
            .map_err(|_| CHANGED)?,
    );
    let code = super::fingerprint(&digest.finalize());
    let detail = format!(
        "「{}」 · {}\n窗口校验码 {}",
        owner.app.name,
        hint(step.kind, window.minimized == Some(true)),
        code
    );
    Ok(Plan {
        detail,
        window: Some(owner.window),
        frame,
    })
}

pub(super) fn preview(driver: &impl Driver, step: &Step) -> Result<String> {
    let action = Action::parse(step.kind, &step.app, &step.text)?;
    prepare(driver, step, &action).map(|p| p.detail)
}

pub(super) fn perform(driver: &impl Driver, step: &Step, preview: &str) -> Reply<String> {
    let action = Action::parse(step.kind, &step.app, &step.text).map_err(Blocked)?;
    let plan = prepare(driver, step, &action).map_err(Blocked)?;
    if plan.detail != preview {
        return Err(Blocked(
            "窗口、应用实例或输入目标已变化，本步未执行（WINDOW_CHANGED）".into(),
        ));
    }
    if let Some(window) = plan.window {
        action.dispatch(driver, step, &window, plan.frame, preview)
    } else {
        receipt::launch(driver, &step.app)
    }
}

#[cfg(test)]
#[path = "window_ops/tests.rs"]
mod tests;
