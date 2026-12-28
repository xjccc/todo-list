//! The request excludes message text, credentials and trigger data. A probe
//! neither queues work nor issues an approval, even when every control exists.
use super::{Driver, Kind, Node, Session, Step, UNSUPPORTED, capture, discovery::Choice, ready};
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
}

fn validate(steps: &[Probe]) -> Result<()> {
    if !(1..=8).contains(&steps.len()) {
        return Err("请选择 1 至 8 个桌面步骤".into());
    }
    for step in steps {
        if !step.kind.is_desktop() {
            return Err(UNSUPPORTED.into());
        }
        Step::validate_app(&step.app)?;
        Step::validate_target(&step.target)?;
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
fn actionable(driver: &impl Driver, kind: Kind, reference: &str) -> Result<()> {
    let action = match kind {
        Kind::AppCheck => return Ok(()),
        Kind::AppFill => "set-value",
        Kind::AppClick => "click",
        _ => return Err(UNSUPPORTED.into()),
    };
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

pub(super) fn check(driver: &impl Driver, steps: &[Probe]) -> Vec<Report> {
    if let Err(detail) = ready(driver) {
        return vec![
            Report {
                detail,
                ..Report::default()
            };
            steps.len()
        ];
    }
    // Inspect each app once, then drop its whole tree before reading the next.
    let mut reports = vec![Report::default(); steps.len()];
    let mut windows = vec![None; steps.len()];
    for (i, step) in steps.iter().enumerate() {
        if steps[..i].iter().any(|s| s.app == step.app) {
            continue;
        }
        let view = capture(driver, &step.app);
        for (index, probe) in steps.iter().enumerate().filter(|(_, s)| s.app == step.app) {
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
                        Ok(control) => match actionable(driver, probe.kind, &control.reference) {
                            Ok(()) => {
                                report.ready = true;
                                report.detail = match probe.kind {
                                    Kind::AppFill => "控件当前可填写，执行时会再次核对",
                                    Kind::AppClick => "控件当前可点击，执行时会再次核对",
                                    _ => "窗口和控件可用",
                                }
                                .into();
                            }
                            Err(detail) => report.detail = detail,
                        },
                        Err(issue) => {
                            report.detail = issue.detail;
                            report.deferred = issue.missing;
                        }
                    }
                }
            }
        }
    }
    // Different aliases can resolve to the same window. Only an earlier,
    // ready edit or click in that exact window could reveal a missing control.
    for i in 0..steps.len() {
        if reports[i].deferred {
            reports[i].deferred = (0..i).any(|j| {
                reports[j].ready
                    && matches!(steps[j].kind, Kind::AppFill | Kind::AppClick)
                    && windows[j] == windows[i]
            });
        }
    }
    reports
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
        } else if !clipped && matches!(node.role.as_str(), "textfield" | "combobox" | "button") {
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
}

impl From<String> for TargetIssue {
    fn from(detail: String) -> Self {
        Self {
            detail,
            missing: false,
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
    }
}
