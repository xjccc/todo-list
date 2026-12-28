//! Explicit goals never become blind toggles. A requested inversion must
//! still start in the approved state and end in the opposite state.
use super::{
    Control,
    DispatchError::{Blocked, Uncertain},
    Disposition, Driver, Kind, Node,
    native::Reply,
    read_property,
};
use crate::storage::Result;
use serde::Deserialize;

#[derive(Clone, Copy)]
enum Goal {
    Checked(bool),
    Expanded(bool),
}

impl Goal {
    fn command(self) -> &'static str {
        match self {
            Self::Checked(true) => "check",
            Self::Checked(false) => "uncheck",
            Self::Expanded(true) => "expand",
            Self::Expanded(false) => "collapse",
        }
    }

    fn desired(self) -> bool {
        match self {
            Self::Checked(want) | Self::Expanded(want) => want,
        }
    }

    fn observe(self, states: &[String]) -> Option<bool> {
        let has = |name| states.iter().any(|s| s == name);
        if has("indeterminate") || has("mixed") || has("secure") {
            return None;
        }
        match self {
            // Unchecked controls omit "checked". An absent token alone can
            // never prove success, hence the verified driver receipt below.
            Self::Checked(_) => Some(has("checked")),
            Self::Expanded(_) if has("expanded") != has("collapsed") => Some(has("expanded")),
            Self::Expanded(_) => None,
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Target {
    goal: Goal,
    current: bool,
    check_ax_value: bool,
    invert: bool,
}

pub(super) fn resolve(kind: Kind, node: &Node) -> Option<Target> {
    if node
        .states
        .iter()
        .any(|s| matches!(s.as_str(), "disabled" | "readonly"))
    {
        return None;
    }
    let goal = match kind {
        Kind::AppCheckOn | Kind::AppCheckOff | Kind::AppToggle
            if matches!(node.role.as_str(), "checkbox" | "switch") && node.has_action("Toggle") =>
        {
            Goal::Checked(if kind == Kind::AppToggle {
                !node.states.iter().any(|s| s == "checked")
            } else {
                kind == Kind::AppCheckOn
            })
        }
        Kind::AppExpand if node.has_action("Expand") => Goal::Expanded(true),
        Kind::AppCollapse if node.has_action("Collapse") => Goal::Expanded(false),
        _ => return None,
    };
    let ax = cfg!(target_os = "macos")
        || node
            .native_id
            .as_ref()
            .is_some_and(|id| matches!(id.kind.as_str(), "ax_identifier" | "ax_dom_identifier"));
    Some(Target {
        goal,
        invert: kind == Kind::AppToggle,
        check_ax_value: ax && matches!(goal, Goal::Checked(_)),
        current: goal.observe(&node.states)?,
    })
}

fn read(driver: &impl Driver, control: &Control, target: Target) -> Result<bool> {
    let states: Vec<String> = read_property(driver, control, "states")?;
    if states
        .iter()
        .any(|s| matches!(s.as_str(), "hidden" | "offscreen" | "disabled" | "readonly"))
    {
        return Err("当前控件不可见、已停用或只读".into());
    }
    let current = target
        .goal
        .observe(&states)
        .ok_or("无法确定控件当前状态，请核对后再执行")?;
    if target.check_ax_value {
        // v1.4.1 omits the checked token for both an unreadable AXValue and
        // an unchecked control. Windows uses ToggleState, not ValuePattern.
        let value: String = read_property(driver, control, "value")?;
        let checked = match value.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" | "checked" => true,
            "0" | "false" | "no" | "off" | "unchecked" => false,
            _ => return Err("无法确定当前勾选状态（CHECK_STATE_UNKNOWN）".into()),
        };
        if checked != current {
            return Err("两次读取的勾选状态不一致（CONTROL_STATE_CHANGED）".into());
        }
    }
    Ok(current)
}

pub(super) fn check(driver: &impl Driver, control: &Control) -> Result<Target> {
    let target = control.state.ok_or("控件不支持指定操作")?;
    if read(driver, control, target)? != target.current {
        return Err("控件状态已变化，请重新核对（CONTROL_STATE_CHANGED）".into());
    }
    Ok(target)
}

impl Target {
    fn command(self) -> &'static str {
        if self.invert {
            "toggle"
        } else {
            self.goal.command()
        }
    }

    pub(super) fn hint(self) -> &'static str {
        if self.current == self.goal.desired() {
            "控件显示为目标状态，执行时核实，已满足则不重复操作"
        } else {
            "可识别控件状态，执行时会再次核对"
        }
    }
}

#[derive(Deserialize)]
struct Receipt {
    action: String,
    disposition: Disposition,
    details: Verification,
    post_state: State,
    steps: Vec<Delivery>,
}

#[derive(Deserialize)]
struct Verification {
    verification_scope: String,
    verification_reason: Option<String>,
}

#[derive(Deserialize)]
struct State {
    role: String,
    #[serde(default)]
    states: Vec<String>,
}

#[derive(Deserialize)]
struct Delivery {
    outcome: String,
    mechanism: Option<String>,
    verified: Option<bool>,
}

impl Receipt {
    fn verified(&self, control: &Control, target: Target) -> bool {
        let goal = target.goal;
        if self.action != target.command()
            || self.post_state.role != control.role
            || goal.observe(&self.post_state.states) != Some(goal.desired())
            || self.details.verification_scope != "element_state"
            || self.details.verification_reason.is_some()
            || self.steps.is_empty()
            || self
                .steps
                .iter()
                .any(|s| s.mechanism.as_deref().is_some_and(|m| m != "semantic_api"))
        {
            return false;
        }
        match self.disposition.pair() {
            ("delivered_verified", "unsafe") => self.steps.iter().any(|s| s.outcome == "succeeded"),
            ("not_delivered", "safe") if !target.invert => {
                self.steps.iter().all(|s| s.outcome == "skipped")
                    && self.steps.iter().any(|s| s.verified == Some(true))
            }
            _ => false,
        }
    }
}

pub(super) fn apply(driver: &impl Driver, control: &Control) -> Reply<()> {
    let target = check(driver, control).map_err(Blocked)?;
    let goal = target.goal;
    let receipt: Receipt = driver.invoke(&[target.command(), &control.reference], None)?;
    if !receipt.verified(control, target) {
        return Err(Uncertain(
            "未能核实控件状态回执，请人工核对，勿重复操作（STATE_UNVERIFIED）".into(),
        ));
    }
    if read(driver, control, target).ok() != Some(goal.desired()) {
        return Err(Uncertain(
            "操作后未能核实目标状态，请人工核对，勿重复操作（STATE_READBACK_FAILED）".into(),
        ));
    }
    Ok(())
}
