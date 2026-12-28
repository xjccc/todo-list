//! Write to one explicitly confirmed macOS web field. The foreground window and the focused
//! element inside another application are separate observations.
use super::{
    Capture, Control,
    DispatchError::{Blocked, Uncertain},
    Driver, Kind, Node, Step, approval,
    discovery::Window,
    input, inspect, locate_in,
    native::Reply,
    preflight,
};
use crate::storage::Result;
use serde::Deserialize;

#[derive(Deserialize, PartialEq)]
struct ActiveWindow {
    id: String,
    pid: u32,
    process_instance: Option<String>,
    is_focused: bool,
}

#[derive(Deserialize)]
struct ElementFocus {
    #[serde(rename = "ref")]
    reference: String,
    property: String,
    applicable: bool,
    result: bool,
}

fn active_window(driver: &impl Driver, target: &Window) -> Result<ActiveWindow> {
    // Unscoped inventory observes the desktop, not just the target application.
    let windows: Vec<ActiveWindow> = driver.read(&["list-windows"])?;
    if windows
        .iter()
        .filter(|w| target.matches_instance(&w.id, w.pid, w.process_instance.as_deref()))
        .count()
        != 1
    {
        return Err("当前桌面无法核实目标窗口（TARGET_WINDOW_UNKNOWN）".into());
    }
    let mut active = windows.into_iter().filter(|window| window.is_focused);
    let valid = active.next().filter(|w| {
        w.pid > 0
            && w.id.starts_with("w-")
            && w.process_instance.as_ref().is_some_and(|id| !id.is_empty())
    });
    valid
        .filter(|_| active.next().is_none())
        .ok_or_else(|| "无法核实唯一的前台窗口（FRONT_WINDOW_UNKNOWN）".into())
}

pub(super) fn supported(control: &Control) -> bool {
    control.web_field && control.in_document && control.can_focus && control.can_replace
}

pub(super) fn ready(driver: &impl Driver, field: &Control) -> Result<()> {
    if !supported(field) {
        return Err("后台定位填写条件已变化，未发送正文".into());
    }
    preflight::actionable(driver, "set-value", &field.reference)?;
    if !input::empty(driver, field) {
        return Err("无法确认网页文本框为空，已停止后台定位填写（FIELD_NOT_EMPTY）".into());
    }
    Ok(())
}

fn focused_inputs(node: &Node) -> usize {
    let focused = matches!(
        node.role.as_str(),
        "textfield" | "combobox" | "textarea" | "searchfield"
    ) && node.states.iter().any(|state| state == "focused");
    usize::from(focused) + node.children.iter().map(focused_inputs).sum::<usize>()
}

pub(super) fn live_focus(driver: &impl Driver, field: &Control) -> Result<()> {
    let state: ElementFocus = driver.read(&["is", &field.reference, "--property", "focused"])?;
    if state.reference != field.reference
        || state.property != "focused"
        || !state.applicable
        || !state.result
    {
        return Err("未能核实原文本框的应用内焦点，未发送正文（FIELD_FOCUS_LOST）".into());
    }
    Ok(())
}

// Keep the approved snapshot only for this invocation. Never write through
// the pre-focus ref; use it only as a second live witness when chrome changes.
pub(super) struct Field {
    pub(super) control: Control,
    view: Capture,
    detail: String,
}

impl Field {
    fn observe(driver: &impl Driver, step: &Step) -> Result<Self> {
        let view = inspect(driver, &step.app, step.kind)?;
        let (detail, control) = locate_in(&view, step)?;
        if focused_inputs(&view.snapshot.tree) > 1 {
            return Err("多个输入框同时报告聚焦，未发送正文（FIELD_FOCUS_AMBIGUOUS）".into());
        }
        Ok(Self {
            control,
            view,
            detail,
        })
    }

    pub(super) fn approved(driver: &impl Driver, step: &Step, preview: &str) -> Result<Self> {
        step.validate()?;
        let field = Self::observe(driver, step)?;
        if field.detail != preview {
            return Err(approval::dispatch_reason(preview, &field.detail));
        }
        Ok(field)
    }

    pub(super) fn after_focus(&self, driver: &impl Driver, step: &Step) -> Result<Control> {
        let fresh = Self::observe(driver, step)?;
        if fresh.detail != self.detail {
            if !self.control.web_field
                || !self.control.in_document
                || !fresh.control.web_field
                || !fresh.control.in_document
            {
                return Err(approval::focus_reason(&self.detail, &fresh.detail));
            }
            approval::check_after_focus(&self.view, &fresh.view)?;
            live_focus(driver, &self.control).map_err(
                |_| "工具栏布局变化后无法核实原控件焦点，未发送正文（FOCUS_TARGET_CHANGED）",
            )?;
        }
        Ok(fresh.control)
    }
}

fn check_front(driver: &impl Driver, target: &Window, original: &ActiveWindow) -> Result<()> {
    if &active_window(driver, target)? != original {
        return Err("聚焦后前台窗口已变化，未发送正文（FRONT_WINDOW_CHANGED）".into());
    }
    Ok(())
}

pub(super) fn write(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Reply<()> {
    if step.kind != Kind::AppFill || !step.confirm || !input::single_line(text) {
        return Err(Blocked("后台定位填写条件已变化，未发送正文".into()));
    }
    let initial = Field::approved(driver, step, preview).map_err(Blocked)?;
    ready(driver, &initial.control).map_err(Blocked)?;
    let target = &initial.view.owner.window;
    let original = active_window(driver, target).map_err(Blocked)?;
    let fresh = if initial.control.field_focused {
        // No focus request was sent. Require the original strict binding.
        Field::approved(driver, step, preview)
            .map_err(Blocked)?
            .control
    } else {
        let focus: input::WriteReceipt =
            driver.invoke(&["focus", &initial.control.reference], None)?;
        if !focus.focus_sent() {
            return Err(Blocked(
                "应用内聚焦未核实，未发送正文（FOCUS_UNVERIFIED）".into(),
            ));
        }
        // An application bringing itself forward can also rebuild its toolbar.
        // Report the foreground change first, before comparing that toolbar.
        check_front(driver, target, &original).map_err(Blocked)?;
        initial.after_focus(driver, step).map_err(Blocked)?
    };
    ready(driver, &fresh).map_err(Blocked)?;
    check_front(driver, target, &original).map_err(Blocked)?;
    if !fresh.field_focused {
        return Err(Blocked(
            "聚焦后未能核实原文本框焦点，未发送正文（FIELD_FOCUS_LOST）".into(),
        ));
    }
    live_focus(driver, &fresh).map_err(Blocked)?;
    // Autofill may finish while the new snapshot and focus are being checked.
    // Keep this live zero-length test immediately adjacent to the only write.
    if !input::empty(driver, &fresh) {
        return Err(Blocked(
            "发送前无法确认网页文本框为空，未发送正文（FIELD_NOT_EMPTY）".into(),
        ));
    }
    let receipt: input::WriteReceipt =
        driver.invoke(&["set-value", &fresh.reference, "--stdin"], Some(text))?;
    if !receipt.verified("set-value", Some("AXValue")) {
        return Err(Uncertain(
            "填写回执未核实，请人工核对，勿重复操作（VALUE_UNVERIFIED）".into(),
        ));
    }
    input::verify_value(driver, &fresh, text, "后台定位填写")?;
    if active_window(driver, target).as_ref() != Ok(&original) {
        return Err(Uncertain(
            "填写后无法核实前台窗口未变，请核对结果，勿重复操作（FRONT_WINDOW_UNVERIFIED）".into(),
        ));
    }
    Ok(())
}
