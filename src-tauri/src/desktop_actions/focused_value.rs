//! Write to one explicitly confirmed macOS web field. The foreground window and the focused
//! element inside another application are separate observations.
use super::{
    Capture, Control,
    DispatchError::{Blocked, Uncertain},
    Driver, Kind, Node, Outcome, Step, approval,
    front_window::FrontWindow,
    input, inspect, locate_in,
    native::Reply,
    preflight,
};
use crate::storage::Result;
use serde::Deserialize;

#[derive(Deserialize)]
struct ElementFocus {
    #[serde(rename = "ref")]
    reference: String,
    property: String,
    applicable: bool,
    result: bool,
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

fn has_focus(driver: &impl Driver, field: &Control) -> Result<bool> {
    let state: ElementFocus = driver.read(&["is", &field.reference, "--property", "focused"])?;
    if state.reference != field.reference || state.property != "focused" || !state.applicable {
        return Err("应用无法核实焦点，未发送正文（FIELD_FOCUS_UNKNOWN）".into());
    }
    Ok(state.result)
}

pub(super) fn live_focus(driver: &impl Driver, field: &Control) -> Result<()> {
    if !has_focus(driver, field)? {
        return Err("未能核实原文本框的应用内焦点，未发送正文（FIELD_FOCUS_LOST）".into());
    }
    Ok(())
}

// Keep the approved snapshot only for this invocation. Never write through
// the pre-focus ref; it can only witness the identity of the re-located field.
pub(super) struct Field {
    pub(super) control: Control,
    view: Capture,
    detail: String,
}

impl Field {
    fn observe(driver: &impl Driver, step: &Step) -> Result<Self> {
        Self::from_view(inspect(driver, &step.app, step.kind)?, step)
    }

    fn from_view(view: Capture, step: &Step) -> Result<Self> {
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

    pub(super) fn after_focus(
        &self,
        driver: &impl Driver,
        step: &Step,
        raised: bool,
    ) -> Result<Control> {
        self.checked(driver, Self::observe(driver, step)?, raised)
    }

    fn checked(&self, driver: &impl Driver, fresh: Self, raised: bool) -> Result<Control> {
        if fresh.detail != self.detail {
            if !self.control.web_field
                || !self.control.in_document
                || !fresh.control.web_field
                || !fresh.control.in_document
            {
                return Err(approval::focus_reason(&self.detail, &fresh.detail));
            }
            approval::check_after_focus(&self.view, &fresh.view)?;
        }
        if raised && !fresh.control.window_focused {
            return Err("前台与目标窗口的焦点不一致，未发送正文（FRONT_WINDOW_UNVERIFIED）".into());
        }
        if raised || fresh.detail != self.detail {
            live_focus(driver, &self.control)
                .map_err(|_| "聚焦后无法核实原控件焦点，未发送正文（FOCUS_TARGET_CHANGED）")?;
        }
        Ok(fresh.control)
    }

    // AXFocused can be processed asynchronously. If Todo was still in front
    // at the first observation, bracket the fresh snapshot with a second read.
    // A late activation invalidates that snapshot, never the one-write limit.
    fn resolve_focused(
        &self,
        driver: &impl Driver,
        step: &Step,
        original: &FrontWindow,
    ) -> Result<(Control, FrontWindow)> {
        let target = &self.view.owner.window;
        let current = original.after_focus(driver, target)?;
        if !current.is_todo() {
            return Ok((
                self.after_focus(driver, step, current != *original)?,
                current,
            ));
        }
        super::ready(driver)?;
        let (view, check) = super::capture_once(driver, &step.app).map_err(|e| e.detail)?;
        let fresh = self.checked(driver, Self::from_view(view, step)?, false)?;
        let settled = current.after_focus(driver, target)?;
        if settled != current {
            return Ok((self.after_focus(driver, step, true)?, settled));
        }
        // Stable app-scoped focus alone cannot establish a global activation.
        // A transition *during* the snapshot still invalidates its references.
        if check == super::discovery::WindowCheck::GainedFocus {
            return Err("前台与目标窗口的焦点不一致，未发送正文（FRONT_WINDOW_UNVERIFIED）".into());
        }
        Ok((fresh, current))
    }
}

#[cfg(test)]
pub(super) fn write(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &str,
) -> Reply<Outcome> {
    write_mode(driver, step, text, preview, false)
}

pub(super) fn write_mode(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &str,
    background_only: bool,
) -> Reply<Outcome> {
    if step.kind != Kind::AppFill || !step.confirm || !input::single_line(text) {
        return Err(Blocked("后台定位填写条件已变化，未发送正文".into()));
    }
    let initial = Field::approved(driver, step, preview).map_err(Blocked)?;
    ready(driver, &initial.control).map_err(Blocked)?;
    let target = &initial.view.owner.window;
    let original = FrontWindow::read(driver, target).map_err(Blocked)?;
    let (fresh, pinned) =
        if initial.control.field_focused || has_focus(driver, &initial.control).map_err(Blocked)? {
            // No focus request was sent. Require the original strict binding.
            (
                Field::approved(driver, step, preview)
                    .map_err(Blocked)?
                    .control,
                original,
            )
        } else if background_only {
            // A zero-length selection does not request AXFocused or send input.
            // Its effect is provider-dependent, so re-check both focus scopes.
            original.recheck(driver, target).map_err(Blocked)?;
            let selector = super::flow::field_selector(&initial.view, &initial.control)
                .ok_or_else(|| {
                    Blocked("无法确认输入框标识，未发送正文（CARET_TARGET_CHANGED）".into())
                })?;
            driver.place_caret(target, &selector).map_err(Blocked)?;
            original.recheck(driver, target).map_err(Blocked)?;
            let fresh = initial.after_focus(driver, step, false).map_err(Blocked)?;
            live_focus(driver, &initial.control).map_err(Blocked)?;
            (fresh, original)
        } else {
            let focus: input::WriteReceipt = driver
                .invoke(&["focus", &initial.control.reference], None)
                .map_err(|e| Blocked(format!("未能确认控件已聚焦，未发送正文\n{}", e.message())))?;
            if !focus.focus_sent() {
                return Err(Blocked(
                    "应用内聚焦未核实，未发送正文（FOCUS_UNVERIFIED）".into(),
                ));
            }
            initial
                .resolve_focused(driver, step, &original)
                .map_err(Blocked)?
        };
    ready(driver, &fresh).map_err(Blocked)?;
    if !fresh.field_focused {
        return Err(Blocked(
            "聚焦后未能核实原文本框焦点，未发送正文（FIELD_FOCUS_LOST）".into(),
        ));
    }
    live_focus(driver, &fresh).map_err(Blocked)?;
    pinned.recheck(driver, target).map_err(Blocked)?;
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
    if FrontWindow::read(driver, target).as_ref() != Ok(&pinned) {
        return Err(Uncertain(
            "填写后无法核实前台窗口未变，请核对结果，勿重复操作（FRONT_WINDOW_UNVERIFIED）".into(),
        ));
    }
    if pinned.is_target(target) {
        Ok(Outcome::TargetActive(
            "已核对输入内容，原目标窗口在前台，未模拟按键".into(),
        ))
    } else {
        Ok(Outcome::Done("已核对输入内容".into()))
    }
}
