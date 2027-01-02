//! A single, explicitly confirmed keyboard input. Never a fallback after set-value.
use super::{
    Control,
    DispatchError::{Blocked, Uncertain},
    Driver, Kind, Receipt, Step, discovery,
    focused_value::{self, Field},
    front_window::FrontWindow,
    native::Reply,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct TypingReceipt {
    action: String,
    disposition: super::Disposition,
    details: Option<Verification>,
}

#[derive(Deserialize)]
struct Verification {
    verification_reason: Option<String>,
}

pub(super) fn eligible(driver: &impl Driver, step: &Step, control: &Control, text: &str) -> bool {
    step.kind == Kind::AppFill
        && step.confirm
        && super::input::can_focus_for_typing(control, text)
        && super::input::empty(driver, control)
}

pub(super) fn input(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Reply<()> {
    let field = Field::approved(driver, step, preview).map_err(Blocked)?;
    if !eligible(driver, step, &field.control, text) {
        return Err(Blocked(
            "无法确认目标仍是可聚焦的空文本框，未发送正文".into(),
        ));
    }
    let focus: Receipt = driver
        .invoke(&["focus", &field.control.reference, "--headed"], None)
        .map_err(|e| Blocked(format!("未能确认控件已聚焦，未发送正文\n{}", e.message())))?;
    if focus.action != "focus"
        || !matches!(
            focus.disposition.pair(),
            ("delivered_verified" | "delivered_unverified", "unsafe")
        )
    {
        return Err(Blocked("无法核实聚焦回执，未发送正文".into()));
    }

    // Focusing can navigate, auto-fill, or replace the field. Re-resolve the
    // approved window, document and target before handing off any text.
    let owner = discovery::resolve(driver, &step.app).map_err(|e| Blocked(e.detail))?;
    let target = &owner.window;
    let front = FrontWindow::read(driver, target).map_err(Blocked)?;
    if !front.is_target(target) || target.is_focused != Some(true) {
        return Err(Blocked(
            "目标窗口未在前台，未发送正文（FRONT_WINDOW_CHANGED）".into(),
        ));
    }
    let fresh = field.after_focus(driver, step, false).map_err(Blocked)?;
    if !fresh.field_focused || !fresh.window_focused {
        return Err(Blocked(
            "目标窗口或文本框未获得焦点，未发送正文（FIELD_FOCUS_LOST）".into(),
        ));
    }
    if fresh.web_field && fresh.in_document {
        focused_value::live_focus(driver, &fresh).map_err(Blocked)?;
    }
    if !eligible(driver, step, &fresh, text) {
        return Err(Blocked(
            "无法确认目标仍是可聚焦的空文本框，未发送正文".into(),
        ));
    }
    // The live empty-field check can wait while another window takes focus.
    discovery::verify(driver, &step.app, &owner).map_err(Blocked)?;
    front.recheck(driver, target).map_err(Blocked)?;
    // 1.4.1's default echo pacing may resend a missing suffix. Fixed interval
    // delivers each keystroke once and rechecks the target for each unit.
    let typed: TypingReceipt = driver.invoke(
        &[
            "type",
            &fresh.reference,
            "--stdin",
            "--headed",
            "--interval-ms",
            "5",
        ],
        Some(text),
    )?;
    if typed.action != "type" {
        return Err(Uncertain(
            "前台输入回执与请求不符，请人工核对，勿重复操作".into(),
        ));
    }
    let reason = typed.details.and_then(|d| d.verification_reason);
    if typed.disposition.pair() != ("delivered_verified", "unsafe") || reason.is_some() {
        let detail = match reason.as_deref() {
            Some("postcondition_mismatch") => "控件内容与预期不符（postcondition_mismatch）",
            Some("final_read_failed") => "无法回读控件（final_read_failed）",
            Some("insufficient_evidence") => "无法核实全部输入（insufficient_evidence）",
            _ => "未能核实全部按键",
        };
        return Err(Uncertain(format!(
            "前台输入后{detail}，请人工核对，勿重复操作"
        )));
    }
    super::input::verify_value(driver, &fresh, text, "前台输入")
}
