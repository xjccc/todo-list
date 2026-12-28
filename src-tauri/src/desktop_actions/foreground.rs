//! A single, explicitly confirmed keyboard input. Never a fallback after set-value.
use super::{
    Control,
    DispatchError::{Blocked, Uncertain},
    Driver, Kind, Receipt, Step, change_reason, locate,
    native::Reply,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct ValueCheck {
    found: bool,
    #[serde(rename = "ref")]
    reference: String,
    predicate: String,
    observed: Observation,
}

#[derive(Deserialize)]
struct Observation {
    matched: bool,
    value_present: bool,
    value_chars: usize,
    expected_chars: usize,
}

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

#[derive(Deserialize)]
struct ReadBack {
    #[serde(rename = "ref")]
    reference: String,
    property: String,
    value: String,
}

pub(super) fn eligible(driver: &impl Driver, step: &Step, control: &Control, text: &str) -> bool {
    // Keep physical input short within the command deadline. No tabs, returns
    // or other control characters that could navigate or submit a form.
    if step.kind != Kind::AppFill
        || !step.confirm
        || control.role != "textfield"
        || !control.can_focus
        || text.trim().is_empty()
        || text.chars().count() > 128
        || text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return false;
    }
    // A missing value is not an empty string. Only accept a live match for
    // this ref, never an omitted or redacted value in a snapshot.
    let Ok(check) = driver.read::<ValueCheck>(&[
        "wait",
        "--element",
        &control.reference,
        "--predicate",
        "value",
        "--value",
        "",
        "--timeout",
        "1500",
    ]) else {
        return false;
    };
    check.found
        && check.reference == control.reference
        && check.predicate == "value"
        && check.observed.matched
        && check.observed.value_present
        && check.observed.value_chars == 0
        && check.observed.expected_chars == 0
}

fn checked_field(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Reply<Control> {
    let (current, control) = locate(driver, step).map_err(Blocked)?;
    if current != preview {
        return Err(Blocked(change_reason(preview, &current).into()));
    }
    if !eligible(driver, step, &control, text) {
        return Err(Blocked(
            "无法确认目标仍是可聚焦的空文本框，未发送正文".into(),
        ));
    }
    Ok(control)
}

pub(super) fn input(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Reply<()> {
    let field = checked_field(driver, step, text, preview)?;
    let focus: Receipt = driver.invoke(&["focus", &field.reference, "--headed"], None)?;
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
    let fresh = checked_field(driver, step, text, preview)?;
    if !fresh.focused {
        return Err(Blocked("目标窗口或文本框未获得焦点，未发送正文".into()));
    }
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
    // A typing receipt can also verify an insertion into existing text. Check
    // exact equality in memory without exposing the value in args or history.
    let read = driver.read::<ReadBack>(&["get", &fresh.reference, "--property", "value"]);
    match read {
        Ok(back) if back.reference == fresh.reference && back.property == "value" => {
            if back.value == text {
                Ok(())
            } else {
                Err(Uncertain(
                    "前台输入后控件内容与预期不符，请人工核对，勿重复操作".into(),
                ))
            }
        }
        _ => Err(Uncertain(
            "前台输入后无法回读原控件，请人工核对，勿重复操作".into(),
        )),
    }
}
