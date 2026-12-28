//! Write to one explicitly confirmed macOS web field. The foreground window and the focused
//! element inside another application are separate observations.
use super::{
    Control,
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

fn field(driver: &impl Driver, step: &Step, preview: &str) -> Reply<(Control, Window)> {
    step.validate().map_err(Blocked)?;
    let capture = inspect(driver, &step.app, step.kind).map_err(Blocked)?;
    let (current, control) = locate_in(&capture, step).map_err(Blocked)?;
    if current != preview {
        return Err(Blocked(approval::dispatch_reason(preview, &current)));
    }
    if !supported(&control) {
        return Err(Blocked("后台定位填写条件已变化，未发送正文".into()));
    }
    ready(driver, &control).map_err(Blocked)?;
    if focused_inputs(&capture.snapshot.tree) > 1 {
        return Err(Blocked(
            "多个输入框同时报告聚焦，未发送正文（FIELD_FOCUS_AMBIGUOUS）".into(),
        ));
    }
    Ok((control, capture.owner.window))
}

pub(super) fn write(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Reply<()> {
    if step.kind != Kind::AppFill || !step.confirm || !input::single_line(text) {
        return Err(Blocked("后台定位填写条件已变化，未发送正文".into()));
    }
    let (initial, target) = field(driver, step, preview)?;
    let original = active_window(driver, &target).map_err(Blocked)?;
    if !initial.field_focused {
        let focus: input::WriteReceipt = driver.invoke(&["focus", &initial.reference], None)?;
        if !focus.focus_sent() {
            return Err(Blocked(
                "应用内聚焦未核实，未发送正文（FOCUS_UNVERIFIED）".into(),
            ));
        }
    }
    // Focus can replace a field, navigate, cause autofill, or bring a window
    // forward. Never type into the original ref or fall back to keyboard input.
    let (fresh, _) = field(driver, step, preview)?;
    if active_window(driver, &target).map_err(Blocked)? != original {
        return Err(Blocked(
            "前台窗口已变化，未发送正文（FRONT_WINDOW_CHANGED）".into(),
        ));
    }
    let state: ElementFocus = driver
        .read(&["is", &fresh.reference, "--property", "focused"])
        .map_err(Blocked)?;
    if !fresh.field_focused
        || state.reference != fresh.reference
        || state.property != "focused"
        || !state.applicable
        || !state.result
    {
        return Err(Blocked(
            "未能核实原文本框的应用内焦点，未发送正文（FIELD_FOCUS_LOST）".into(),
        ));
    }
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
    if active_window(driver, &target).as_ref() != Ok(&original) {
        return Err(Uncertain(
            "填写后无法核实前台窗口未变，请核对结果，勿重复操作（FRONT_WINDOW_UNVERIFIED）".into(),
        ));
    }
    Ok(())
}
