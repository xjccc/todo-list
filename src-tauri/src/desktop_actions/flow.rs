//! An offer belongs to one immutable prefix of one run. Only the first
//! field can be filled, and a single, identified button ends the prefix.
//! This is intentionally independent of the source of the rule (AI or manual).
use super::{
    Capture, Control, Driver, FillMethod, Kind, Node, Step, approval, input, read_property,
};
use crate::storage::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct Plan {
    pub steps: Vec<String>,
    context: String,
    checks: Vec<ValueAtStep>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct ValueAtStep {
    index: usize,
    kind: Kind,
    target: String,
    expected: String,
}

fn find<'a>(node: &'a Node, reference: &str) -> Option<&'a Node> {
    if node.ref_id.as_deref() == Some(reference) {
        return Some(node);
    }
    node.children
        .iter()
        .find_map(|child| find(child, reference))
}

// Match the entire live label, not an ID, a substring or a model-supplied
// risk flag. Unknown commands and composite actions require their own card.
fn ordinary_button(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "核对"
            | "核对验收码"
            | "核对内容"
            | "检查"
            | "校验"
            | "校验内容"
            | "搜索"
            | "查找"
            | "筛选"
            | "预览"
            | "刷新"
            | "check"
            | "validate"
            | "find"
            | "search"
            | "filter"
            | "preview"
            | "refresh"
    )
}

fn identified<'a>(view: &'a Capture, kind: Kind, control: &Control) -> Option<&'a Node> {
    let node = find(&view.snapshot.tree, &control.reference)?;
    let selector = node.native_id.as_ref()?.selector()?;
    let resolved = view.target(kind, &selector).ok()?;
    (resolved.reference == control.reference).then_some(node)
}

pub(super) fn field_selector(view: &Capture, field: &Control) -> Option<String> {
    identified(view, Kind::AppFill, field)?
        .native_id
        .as_ref()?
        .selector()
}

fn ordinary_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ![
        "密码",
        "口令",
        "验证码",
        "令牌",
        "支付",
        "密钥",
        "收件人",
        "password",
        "token",
        "secret",
        "otp",
        "recipient",
        "passcode",
        "credit card",
    ]
    .iter()
    .any(|word| lower.contains(word))
}

fn ordinary_field(view: &Capture, step: &Step, control: &Control) -> bool {
    identified(view, step.kind, control).is_some_and(|node| {
        ordinary_text(&step.target)
            && ordinary_text(node.name.as_deref().unwrap_or_default())
            && node
                .native_id
                .as_ref()
                .is_some_and(|id| ordinary_text(&id.value))
    })
}

fn short(text: &str) -> bool {
    input::single_line(text) && text.chars().count() <= 128 && ordinary_text(text)
}

fn documents(node: &Node) -> usize {
    if node.excluded(Kind::AppCheck) {
        return 0;
    }
    usize::from(node.document()) + node.children.iter().map(documents).sum::<usize>()
}

fn label(view: &Capture, step: &Step) -> Option<String> {
    if !step.confirm || step.validate().is_err() {
        return None;
    }
    let control = view.target(step.kind, &step.target).ok()?;
    if !control.in_document && documents(&view.snapshot.tree) > 0 {
        return None;
    }
    let target = &step.target;
    match step.kind {
        Kind::AppCheck => Some(format!("检查「{target}」是否存在")),
        Kind::AppRequire
            if short(&step.text)
                && !step.text.contains("{{")
                && ordinary_field(view, step, &control) =>
        {
            Some(format!("核对「{target}」等于「{}」", step.text))
        }
        Kind::AppClick if control.role == "button" => {
            let node = identified(view, step.kind, &control)?;
            let name = node.name.as_deref()?;
            if !ordinary_button(name) || !ordinary_text(target) {
                return None;
            }
            let id = node.native_id.as_ref()?.value.to_ascii_lowercase();
            if [
                "send", "publish", "submit", "delete", "pay", "transfer", "remove", "confirm",
                "purchase", "approve", "发送", "支付", "删除", "提交", "发布",
            ]
            .iter()
            .any(|word| id.contains(word))
            {
                return None;
            }
            Some(format!("点击「{name}」 · {target}"))
        }
        _ => None,
    }
}

pub(super) fn offer(
    view: &Capture,
    index: usize,
    remaining: &[Step],
    text: &str,
    method: Option<FillMethod>,
) -> Option<Plan> {
    if remaining.len() < 2 {
        return None;
    }
    let count = documents(&view.snapshot.tree);
    if count > 1 {
        return None;
    }
    let first = &remaining[0];
    if !first.confirm {
        return None;
    }
    let mut checks = vec![];
    let mut steps = vec![];
    for (offset, step) in remaining.iter().enumerate() {
        if first.app != step.app {
            break;
        }
        let action = if offset == 0 && step.kind == Kind::AppFill {
            if !matches!(method, Some(FillMethod::FocusedValue | FillMethod::Insert))
                || !short(text)
            {
                return None;
            }
            let control = view.target(step.kind, &step.target).ok()?;
            if count == 1 && !control.in_document {
                return None;
            }
            if !ordinary_field(view, step, &control) {
                return None;
            }
            format!("向空文本框「{}」填入「{text}」", step.target)
        } else if let Some(action) = label(view, step) {
            action
        } else {
            break;
        };
        let summary = format!("第 {} 步 · {action}", index + offset + 1);
        if summary.encode_utf16().count() > 256 || summary.contains(char::is_control) {
            break;
        }
        if matches!(step.kind, Kind::AppFill | Kind::AppRequire) {
            checks.push(ValueAtStep {
                index: index + offset,
                kind: step.kind,
                target: step.target.clone(),
                expected: if step.kind == Kind::AppFill {
                    text.to_owned()
                } else {
                    step.text.clone()
                },
            });
        }
        steps.push(summary);
        if step.kind == Kind::AppClick {
            break;
        }
    }
    if steps.len() < 2 {
        return None;
    }
    Some(Plan {
        steps,
        context: approval::flow_stamp(view).ok()?,
        checks,
    })
}

impl Plan {
    pub(crate) fn before(&self, index: usize) -> Self {
        let mut plan = self.clone();
        plan.checks.retain(|check| check.index < index);
        plan
    }

    // Recompute using fresh references from the same snapshot as the action.
    pub(super) fn verify(&self, driver: &impl Driver, view: &Capture, step: &Step) -> Result<()> {
        if approval::flow_stamp(view)? != self.context || label(view, step).is_none() {
            return Err(
                "本次流程的窗口、标签页或控件已变化，未继续（FLOW_CONTEXT_CHANGED）".into(),
            );
        }
        for check in &self.checks {
            let field = view
                .target(check.kind, &check.target)
                .map_err(|_| "原输入框已变化，未继续（FLOW_FIELD_CHANGED）")?;
            if read_property::<String>(driver, &field, "value").as_ref() != Ok(&check.expected) {
                return Err("已核对的内容变化或无法回读，未继续（FLOW_VALUE_CHANGED）".into());
            }
        }
        Ok(())
    }
}
