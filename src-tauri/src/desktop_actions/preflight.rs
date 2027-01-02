//! The request excludes message text, credentials and trigger data. A probe
//! neither queues work nor issues an approval, even when every control exists.
use super::{
    Control, Driver, Kind, Node, Session, Step, UNSUPPORTED, capture, discovery::Choice, ready,
};
use crate::storage::Result;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Probe {
    pub(super) kind: Kind,
    pub(super) app: String,
    pub(super) target: String,
}

#[derive(Default, Serialize, Clone, Debug)]
pub struct Report {
    pub(super) ready: bool,
    pub(super) deferred: bool,
    pub(super) app: String,
    pub(super) detail: String,
    pub(super) choices: Vec<Choice>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) targets: Vec<String>,
}

fn validate(steps: &[Probe]) -> Result<()> {
    if !(1..=8).contains(&steps.len()) {
        return Err("请选择 1 至 8 个桌面步骤".into());
    }
    for step in steps {
        if !step.kind.is_desktop() {
            return Err(UNSUPPORTED.into());
        }
        Step::validate_destination(step.kind, &step.app, &step.target)?;
    }
    Ok(())
}

pub fn preflight(steps: Vec<Probe>) -> Result<Vec<Report>> {
    validate(&steps)?;
    let driver = Session::new()?;
    Ok(check(&driver, &steps))
}

#[derive(Deserialize)]
struct LiveCheck {
    found: bool,
    #[serde(rename = "ref")]
    reference: String,
    predicate: String,
    observed: Observation,
}

#[derive(Deserialize)]
struct Observation {
    actionable: bool,
}

// A snapshot advertises possible actions. Re-resolve that exact ref with
// the same background policy as the action, without passing any user text.
pub(super) fn actionable(driver: &impl Driver, action: &str, reference: &str) -> Result<()> {
    let live: LiveCheck = driver.read(&[
        "wait",
        "--element",
        reference,
        "--predicate",
        "actionable",
        "--action",
        action,
        "--timeout",
        "2000",
    ])?;
    if !live.found
        || live.reference != reference
        || live.predicate != "actionable"
        || !live.observed.actionable
    {
        return Err("无法核实当前控件是否可操作，请重新预检".into());
    }
    Ok(())
}

fn check_control(driver: &impl Driver, kind: Kind, control: &Control) -> Result<&'static str> {
    match kind {
        Kind::AppFill => {
            let choice = super::input::choice(driver, control, None, false)?;
            if choice.method == super::FillMethod::FocusedValue {
                return Ok("后台填写需核对应用内焦点，不主动切换窗口");
            }
            if choice.method == super::FillMethod::Insert {
                return Ok("当前可后台插入，执行时会再次核对");
            }
            actionable(driver, "set-value", &control.reference)?;
            Ok("控件支持填写。仅后台操作要求文本框为空，执行时会再次核对")
        }
        Kind::AppClear => {
            actionable(driver, "clear", &control.reference)?;
            Ok("控件当前可清空，执行前重新核对内容")
        }
        Kind::AppClick => {
            actionable(driver, "click", &control.reference)?;
            Ok("控件当前可点击，执行时会再次核对")
        }
        kind if kind.is_desktop_state() => Ok(super::state::check(driver, control)?.hint()),
        Kind::AppCheck | Kind::AppWait => Ok("窗口和控件可用"),
        kind if kind.is_control() && kind.activates_window() => {
            Ok("控件已定位，确认后需要前台交互")
        }
        kind if kind.is_control() => Ok("已定位控件，执行时核对参数及实际能力"),
        _ => Err(UNSUPPORTED.into()),
    }
}

pub(super) fn check(driver: &impl Driver, steps: &[Probe]) -> Vec<Report> {
    let access = if steps.iter().any(|p| p.kind.needs_access()) {
        ready(driver)
    } else {
        Ok(())
    };
    let mut reports = vec![Report::default(); steps.len()];
    let mut windows = vec![None; steps.len()];
    let mut concealed = vec![false; steps.len()];
    for (i, step) in steps.iter().enumerate() {
        if step.kind.needs_access()
            && let Err(detail) = &access
        {
            reports[i].detail = detail.clone();
            continue;
        }
        if !step.kind.is_control() {
            let result = if step.kind.is_window() {
                super::window_ops::probe(driver, step.kind, &step.app)
            } else {
                super::system::probe(driver, step.kind, &step.app)
            };
            reports[i].app = step.app.clone();
            match result {
                Ok(hint) => {
                    reports[i].ready = true;
                    reports[i].detail = hint;
                }
                Err(error) => {
                    reports[i].detail = error;
                }
            }
            continue;
        }
        // Inspect each application once for all its control steps.
        if steps[..i]
            .iter()
            .any(|s| s.app == step.app && s.kind.is_control())
        {
            continue;
        }
        let view = capture(driver, &step.app);
        for (index, probe) in steps
            .iter()
            .enumerate()
            .filter(|(_, s)| s.app == step.app && s.kind.is_control())
        {
            let report = &mut reports[index];
            match &view {
                Err(problem) => {
                    report.detail = problem.detail.clone();
                    report.choices = problem.choices.clone();
                }
                Ok(view) => {
                    windows[index] = Some(view.owner.window.clone());
                    report.app = view.owner.app.name.clone();
                    match view.target(probe.kind, &probe.target) {
                        Ok(control) => match check_control(driver, probe.kind, &control) {
                            Ok(detail) => {
                                report.ready = true;
                                report.detail = detail.into();
                            }
                            Err(detail) => report.detail = detail,
                        },
                        Err(issue) => {
                            report.detail = issue.detail;
                            if issue.missing {
                                report.targets = suggestions(view, probe);
                            }
                            report.deferred = issue.missing;
                            concealed[index] = issue.concealed;
                        }
                    }
                }
            }
        }
    }
    // Explicit launch and wait steps can precede a window that does not
    // exist yet. Never convert duplicates, secure fields or permission
    // denials into ready reports. Every deferred target is re-resolved.
    for i in 0..steps.len() {
        let step = &steps[i];
        if reports[i].ready || access.is_err() || step.kind.is_system() {
            continue;
        }
        let after_launch = (0..i).any(|j| {
            steps[j].app == step.app
                && reports[j].ready
                && matches!(steps[j].kind, Kind::AppLaunch | Kind::AppRestore)
        });
        let waits_for_target = step.kind == Kind::AppWait
            || (0..i).any(|j| {
                steps[j].kind == Kind::AppWait
                    && steps[j].app == step.app
                    && steps[j].target == step.target
                    && reports[j].deferred
            });
        if (after_launch || waits_for_target)
            && reports[i].choices.is_empty()
            && super::discovery::awaiting_window(&reports[i].detail)
        {
            reports[i].deferred = true;
            reports[i].detail = "等待窗口可用后，执行时重新定位目标".into();
        } else if reports[i].deferred || concealed[i] {
            reports[i].deferred = (step.kind == Kind::AppWait && !concealed[i])
                || (0..i).any(|j| {
                    let prior = &steps[j];
                    let waited = prior.kind == Kind::AppWait
                        && prior.target == step.target
                        && reports[j].deferred;
                    let changed = reports[j].ready
                        && !prior.kind.only_observes()
                        && (!concealed[i]
                            || matches!(
                                prior.kind,
                                Kind::AppExpand | Kind::AppScrollTo | Kind::AppScroll
                            ));
                    windows[i].is_some() && windows[j] == windows[i] && (waited || changed)
                });
        }
    }
    reports
}

// Suggestions never participate in target resolution. Keep them local and
// action-specific. Exclude browser chrome when the page itself is visible.
fn suggestions(view: &super::Capture, probe: &Probe) -> Vec<String> {
    let controls = view.controls(probe.kind);
    let wanted = probe.target.trim().trim_start_matches('#');
    let wanted = ["按钮", "输入框", "文本框", "选项"]
        .iter()
        .find_map(|suffix| wanted.strip_suffix(suffix))
        .unwrap_or(wanted)
        .trim()
        .to_lowercase();
    let allow_shortlist =
        matches!(probe.kind, Kind::AppFill | Kind::AppClick) && controls.documents == 1;
    let mut shortlist = std::collections::BTreeMap::new();
    let mut choices: Vec<_> = controls
        .entries
        .into_iter()
        .filter_map(|(name, control)| {
            let control = control?;
            if controls.documents != 0 && (!control.in_document || controls.documents != 1) {
                return None;
            }
            if allow_shortlist && shortlist.len() <= 4 {
                let display = shortlist
                    .entry(control.reference)
                    .or_insert_with(|| name.clone());
                if display.starts_with('#') && !name.starts_with('#') {
                    *display = name.clone();
                }
            }
            if wanted.chars().count() < 2 {
                return None;
            }
            let actual = name.trim_start_matches('#').to_lowercase();
            let match_rank = if actual == wanted {
                0
            } else if actual.starts_with(&wanted) {
                1
            } else if actual.contains(&wanted) {
                2
            } else {
                return None;
            };
            Some((match_rank, name.chars().count(), name))
        })
        .collect();
    // The label may be in a different language, or the provider may
    // expose only native IDs. Show the whole small choice set, never a
    // guessed first match. For large inventories use the full picker.
    if choices.is_empty() && shortlist.len() <= 4 {
        return shortlist.into_values().collect();
    }
    choices.sort_unstable();
    choices
        .into_iter()
        .take(4)
        .map(|(_, _, name)| name)
        .collect()
}

#[derive(Default)]
struct Evidence {
    document: bool,
    actionable_in_document: bool,
    offscreen: bool,
    unsupported: bool,
    protected: bool,
}

impl Evidence {
    fn observe(&mut self, node: &Node, kind: Kind, target: &str, inside: bool, clipped: bool) {
        if node.sensitive() {
            self.protected |= node.keys().any(|key| key == target);
            return;
        }
        let inside = inside || node.document();
        let clipped = clipped || node.hidden();
        self.document |= inside && !clipped;
        if node.eligible(kind) {
            self.actionable_in_document |= inside && !clipped;
            self.offscreen |= clipped && node.keys().any(|key| key == target);
        } else if clipped
            || kind.is_desktop_state()
            || matches!(node.role.as_str(), "textfield" | "combobox" | "button")
        {
            self.unsupported |= node.keys().any(|key| key == target);
        }
        for child in &node.children {
            self.observe(child, kind, target, inside, clipped);
        }
    }
}

pub(super) struct TargetIssue {
    pub detail: String,
    missing: bool,
    concealed: bool,
}

impl From<String> for TargetIssue {
    fn from(detail: String) -> Self {
        Self {
            detail,
            missing: false,
            concealed: false,
        }
    }
}

pub(super) fn missing(root: &Node, kind: Kind, target: &str) -> TargetIssue {
    let mut evidence = Evidence::default();
    evidence.observe(root, kind, target, false, false);
    let detail = if evidence.offscreen {
        "目标控件不可见，请将它滚动到窗口内再预检"
    } else if evidence.unsupported {
        "控件存在，但已停用、只读或不支持此操作。请检查控件类型"
    } else if evidence.document && !evidence.actionable_in_document {
        "已读取页面，但未找到支持此操作的可见控件。请显示目标区域再预检，勿用地址栏代替"
    } else if !evidence.document {
        "窗口内未找到目标控件。若目标在网页中，当前未读到页面内容，请切到目标标签页再预检"
    } else {
        "未找到可操作的同名控件，请用「选控件」核对名称或唯一标识。密码框不可用"
    };
    TargetIssue {
        detail: detail.into(),
        missing: !evidence.offscreen && !evidence.unsupported && !evidence.protected,
        // An accessibility provider can retain collapsed children as hidden
        // instead of removing them. Only an earlier expansion can defer this.
        concealed: evidence.offscreen && !evidence.unsupported && !evidence.protected,
    }
}
