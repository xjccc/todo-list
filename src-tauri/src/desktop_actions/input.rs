//! A background insert is a single semantic write, never recovery from a failed write.
use super::{
    Control,
    DispatchError::{Blocked, Uncertain},
    Driver, FillMethod, Kind, Step, approval, locate,
    native::Reply,
    preflight,
};
use crate::storage::Result;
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

pub(super) fn empty(driver: &impl Driver, control: &Control) -> bool {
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

pub(super) fn single_line(text: &str) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= 2000
        && !text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

pub(super) fn can_focus_for_typing(control: &Control, text: &str) -> bool {
    control.role == "textfield"
        && control.can_focus
        && text.chars().count() <= 128
        && single_line(text)
}

pub(super) struct Choice {
    pub method: FillMethod,
    pub foreground: bool,
}

// Preflight has no payload. The confirmation must use the rendered text and
// must be regenerated identically before the database can authorize a write.
pub(super) fn choice(
    driver: &impl Driver,
    control: &Control,
    text: Option<&str>,
) -> Result<Choice> {
    let focus = text.is_some_and(|value| can_focus_for_typing(control, value));
    // On a web text field AXSelectedText can be advertised but ignored.
    // Authorize focus and one value write together, never as a fallback.
    if super::focused_value::supported(control) && text.is_none_or(single_line) {
        super::focused_value::ready(driver, control)?;
        return Ok(Choice {
            method: FillMethod::FocusedValue,
            foreground: focus,
        });
    }
    let can_insert = control.can_insert
        && text.is_none_or(single_line)
        && preflight::actionable(driver, "type", &control.reference).is_ok();
    let blank = (focus || can_insert) && empty(driver, control);
    let insert = can_insert && blank;
    if !insert && !control.can_replace {
        return Err("无法核实控件支持后台插入且内容为空，不能替换内容".into());
    }
    Ok(Choice {
        method: if insert {
            FillMethod::Insert
        } else {
            FillMethod::Replace
        },
        foreground: focus && blank,
    })
}

#[derive(Deserialize)]
pub(super) struct WriteReceipt {
    action: String,
    disposition: super::Disposition,
    steps: Vec<Delivery>,
    details: Option<Verification>,
}

#[derive(Deserialize)]
struct Delivery {
    label: Option<String>,
    mechanism: String,
    outcome: String,
}

#[derive(Deserialize)]
struct Verification {
    verification_reason: Option<String>,
    verification_scope: Option<String>,
}

impl WriteReceipt {
    fn semantic_step(&self, label: Option<&str>) -> bool {
        let [step] = self.steps.as_slice() else {
            return false;
        };
        step.mechanism == "semantic_api"
            && step.outcome == "succeeded"
            && label.is_none_or(|s| step.label.as_deref() == Some(s))
    }

    // The AXFocused write may settle asynchronously. Its receipt authorizes
    // read-only reinspection only. It can never authorize sending the text.
    pub(super) fn focus_sent(&self) -> bool {
        self.action == "focus"
            && matches!(
                self.disposition.pair(),
                ("delivered_verified" | "delivered_unverified", "unsafe")
            )
            && self.semantic_step(Some("AXFocused"))
            && self
                .details
                .as_ref()
                .is_none_or(|d| d.verification_reason.is_none() && d.verification_scope.is_none())
    }

    pub(super) fn verified(&self, action: &str, label: Option<&str>) -> bool {
        self.action == action
            && self.disposition.pair() == ("delivered_verified", "unsafe")
            && self.semantic_step(label)
            && self.details.as_ref().is_none_or(|d| {
                d.verification_reason.is_none()
                    && d.verification_scope
                        .as_deref()
                        .is_none_or(|scope| scope == "element_value")
            })
    }
}

pub(super) fn insert(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Reply<()> {
    let (current, control) = locate(driver, step).map_err(Blocked)?;
    if current != preview {
        return Err(Blocked(approval::dispatch_reason(preview, &current)));
    }
    if step.kind != Kind::AppFill || !step.confirm || !control.can_insert || !single_line(text) {
        return Err(Blocked("后台插入条件已变化，未发送正文".into()));
    }
    preflight::actionable(driver, "type", &control.reference).map_err(Blocked)?;
    if !empty(driver, &control) {
        return Err(Blocked("无法确认目标仍是空文本框，未发送正文".into()));
    }
    // No --headed or --interval-ms. In v1.4.1 a non-cell text field takes
    // one AXSelectedText, Windows native edit or empty ValuePattern write.
    let receipt: WriteReceipt =
        driver.invoke(&["type", &control.reference, "--stdin"], Some(text))?;
    if !receipt.verified("type", None) {
        return Err(Uncertain(
            "无法核实后台插入回执，请人工核对，勿重复操作".into(),
        ));
    }
    verify_value(driver, &control, text, "后台插入")
}

// Verify the full value, not merely that an insertion was acknowledged.
// Neither process arguments nor the failure record contain the observed text.
pub(super) fn verify_value(
    driver: &impl Driver,
    control: &Control,
    text: &str,
    method: &str,
) -> Reply<()> {
    let read = super::read_property::<String>(driver, control, "value");
    match read {
        Ok(back) => {
            if back == text {
                Ok(())
            } else {
                Err(Uncertain(format!(
                    "{method}后控件内容与预期不符，请人工核对，勿重复操作"
                )))
            }
        }
        _ => Err(Uncertain(format!(
            "{method}后无法回读原控件，请人工核对，勿重复操作"
        ))),
    }
}
