//! The CLI receives a closed set of actions, never a generated command line.
use super::{
    Control,
    DispatchError::{Blocked, Uncertain},
    Driver, Kind, Node, Outcome, Receipt, Step, approval, input, inspect, locate_in,
    native::Reply,
    read_property,
};
use crate::storage::Result;

pub(super) fn scroll(text: &str) -> Result<(&'static str, u32)> {
    let s = text.trim().strip_prefix('向').unwrap_or(text.trim());
    let split = s.find(|c: char| c.is_ascii_digit()).unwrap_or(s.len());
    let dir = match s[..split].trim() {
        "上" | "up" => "up",
        "下" | "down" => "down",
        "左" | "left" => "left",
        "右" | "right" => "right",
        _ => return Err("请指定滚动方向，如「向下 3」".into()),
    };
    let n = if split == s.len() {
        3
    } else {
        s[split..]
            .parse()
            .ok()
            .filter(|n| (1..=100).contains(n))
            .ok_or("滚动量需为 1 至 100")?
    };
    Ok((dir, n))
}

pub(super) fn eligible(node: &Node, kind: Kind) -> bool {
    let has = |action| node.has_action(action);
    let readable = matches!(
        node.role.as_str(),
        "textfield" | "textarea" | "combobox" | "searchfield"
    );
    if kind == Kind::AppWait {
        return !matches!(node.role.as_str(), "application" | "window");
    }
    if node.states.iter().any(|s| s == "disabled") {
        return false;
    }
    match kind {
        Kind::AppClear => {
            readable && has("SetValue") && !node.states.iter().any(|s| s == "readonly")
        }
        Kind::AppRead | Kind::AppRequire => readable,
        Kind::AppForegroundDoubleClick | Kind::AppForegroundClick | Kind::AppTripleClick => {
            has("Click")
        }
        Kind::AppRightClick | Kind::AppHover | Kind::AppDrag => node.ref_id.is_some(),
        Kind::AppSelect | Kind::AppMenuSelect => {
            has("Select")
                || (has("Click")
                    && matches!(
                        node.role.as_str(),
                        "combobox" | "popupbutton" | "menubutton" | "listbox"
                    ))
        }
        Kind::AppScroll => has("Scroll"),
        Kind::AppScrollTo => has("ScrollTo"),
        Kind::AppFocus => has("SetFocus"),
        _ => false,
    }
}

fn read_text(driver: &impl Driver, field: &Control) -> Result<String> {
    let value: String = read_property(driver, field, "value")?;
    if value.chars().count() > 2000
        || value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err("控件内容过长或含特殊字符，未保存".into());
    }
    Ok(value)
}

// A changed text value invalidates an approval to erase it. Bind the content
// without echoing it into history. Read and condition steps intentionally
// observe the current value only after confirmation.
pub(super) fn bind_value(
    driver: &impl Driver,
    step: &Step,
    control: &Control,
    detail: &mut String,
) -> Result<()> {
    if step.kind == Kind::AppClear {
        use sha2::{Digest, Sha256};
        let value = read_text(driver, control)?;
        detail.push_str(&format!(
            "\n将清空 {} 个字符 · {:.24}",
            value.chars().count(),
            super::fingerprint(&Sha256::digest(value.as_bytes()))
        ));
    }
    Ok(())
}

pub(super) fn perform(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &str,
) -> Reply<Outcome> {
    let view = inspect(driver, &step.app, step.kind).map_err(Blocked)?;
    let (mut current, control) = locate_in(&view, step).map_err(Blocked)?;
    bind_value(driver, step, &control, &mut current).map_err(Blocked)?;
    if preview != current {
        return Err(Blocked(approval::dispatch_reason(preview, &current)));
    }
    let r = control.reference.as_str();
    let dest;
    let amount;
    let mut args = match step.kind {
        Kind::AppRead => {
            return read_text(driver, &control)
                .map(Outcome::Done)
                .map_err(Blocked);
        }
        Kind::AppRequire => {
            return if read_text(driver, &control).map_err(Blocked)? == text {
                Ok(Outcome::Done("条件符合，继续执行".into()))
            } else {
                Ok(Outcome::Stop("控件内容不符合条件，已跳过后续步骤".into()))
            };
        }
        Kind::AppForegroundClick => vec!["click", r],
        Kind::AppForegroundDoubleClick => vec!["double-click", r],
        Kind::AppTripleClick => vec!["triple-click", r],
        Kind::AppRightClick => vec!["right-click", r],
        Kind::AppHover => vec!["hover", r],
        Kind::AppDrag => {
            dest = view
                .target(Kind::AppDrag, text)
                .map_err(|e| Blocked(e.detail))?;
            if dest.reference == r {
                return Err(Blocked("拖动起点和终点相同".into()));
            }
            vec!["drag", "--from", r, "--to", &dest.reference]
        }
        Kind::AppSelect | Kind::AppMenuSelect => vec!["select", r, text],
        Kind::AppFocus => vec!["focus", r],
        Kind::AppClear => vec!["clear", r],
        Kind::AppScrollTo => vec!["scroll-to", r],
        Kind::AppScroll => {
            let (dir, count) = scroll(text).map_err(Blocked)?;
            amount = count.to_string();
            vec!["scroll", r, "--direction", dir, "--amount", &amount]
        }
        _ => return Err(Blocked(super::UNSUPPORTED.into())),
    };
    if step.kind.activates_window() {
        args.push("--headed");
    }
    let receipt: Receipt = driver.invoke(&args, None)?;
    // Hover uses a mouse-move report; the envelope must still name hover.
    let action = if step.kind == Kind::AppHover {
        "mouse-move"
    } else {
        args[0]
    };
    if receipt.action != action
        || !matches!(
            receipt.disposition.pair(),
            ("delivered_verified" | "delivered_unverified", "unsafe") | ("not_delivered", "safe")
        )
    {
        return Err(Uncertain("无法核对动作回执，请核对应用，勿重试".into()));
    }
    let verified = receipt.disposition.pair() == ("delivered_verified", "unsafe");
    let message = match step.kind {
        Kind::AppClear if input::empty(driver, &control) => "已核对文本框为空",
        Kind::AppFocus if verified => "已聚焦控件",
        Kind::AppFocus if receipt.disposition.pair() == ("not_delivered", "safe") => {
            return Err(Blocked("组件未投递聚焦操作，请核对目标".into()));
        }
        Kind::AppFocus => {
            return Err(Uncertain("无法核实聚焦结果，请核对应用，勿重复操作".into()));
        }
        Kind::AppClear => {
            return Err(Uncertain("无法核实清空结果，请核对应用".into()));
        }
        Kind::AppSelect | Kind::AppMenuSelect if verified => "组件已核实选择结果",
        Kind::AppSelect | Kind::AppMenuSelect
            if read_property::<String>(driver, &control, "value").is_ok_and(|v| v == text) =>
        {
            "已核对选项值"
        }
        Kind::AppSelect | Kind::AppMenuSelect => {
            return Err(Uncertain("选择结果尚未核实，请核对应用，勿重试".into()));
        }
        _ if receipt.disposition.pair() == ("not_delivered", "safe") => {
            return Err(Blocked("组件未投递操作，请核对目标".into()));
        }
        _ => "已投递操作，请核对应用内结果",
    };
    Ok(Outcome::Done(message.into()))
}
