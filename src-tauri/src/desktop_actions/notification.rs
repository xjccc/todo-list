//! An index is not an identity. Re-resolve the complete matching set before
//! delivery; use both native guards for a single action. Never persist bodies.
use super::super::{
    CHANGED,
    DispatchError::{Blocked, Uncertain},
    Disposition, Driver, Kind, Step,
    native::Reply,
};
use crate::storage::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Deserialize, Serialize)]
struct Notice {
    index: usize,
    app_name: String,
    title: String,
    // Compare replacements even when the provider reuses the same title and index.
    // Only the digest is included in the approval.
    body: Option<String>,
    #[serde(default)]
    actions: Vec<String>,
}

#[derive(Deserialize)]
struct List {
    count: usize,
    notifications: Vec<Notice>,
}

pub(super) fn count(driver: &impl Driver) -> Result<String> {
    let list: List = driver.read(&["list-notifications"])?;
    if list.count != list.notifications.len() {
        return Err("通知列表不完整".into());
    }
    Ok(format!("共 {} 条通知", list.count))
}

fn resolve(driver: &impl Driver, step: &Step) -> Result<(String, usize, usize)> {
    let list: List = driver.read(&["list-notifications", "--app", &step.app])?;
    if list.count != list.notifications.len()
        || list
            .notifications
            .iter()
            .any(|row| row.app_name != step.app || row.index == 0)
    {
        return Err("请使用通知中心显示的准确应用名".into());
    }
    let all = step.kind == Kind::AppDismissAll;
    let matches: Vec<_> = list
        .notifications
        .iter()
        .filter(|n| all || n.title == step.target)
        .collect();
    let first = matches.first().ok_or("未在打开的通知中心中找到匹配通知")?;
    if !all && matches.len() != 1 {
        return Err("同名通知不唯一，请先核对".into());
    }
    if step.kind == Kind::AppNotificationAction
        && first.actions.iter().filter(|a| *a == &step.text).count() != 1
    {
        return Err("指定的通知按钮不存在或不唯一".into());
    }
    let hash = Sha256::digest(serde_json::to_vec(&matches).map_err(|_| CHANGED)?);
    let name = if all {
        format!("全部 {} 条", matches.len())
    } else {
        format!("「{}」", step.target)
    };
    Ok((
        format!(
            "「{}」通知 · {name}\n通知校验码 {:.24}",
            step.app,
            super::super::fingerprint(&hash)
        ),
        first.index,
        matches.len(),
    ))
}

pub(super) fn preview(driver: &impl Driver, step: &Step) -> Result<String> {
    Ok(resolve(driver, step)?.0)
}

pub(super) fn perform(driver: &impl Driver, step: &Step, expected: &str) -> Reply<String> {
    #[derive(Deserialize)]
    struct Report {
        dismissed: Option<Notice>,
        dismissed_count: Option<usize>,
        failed_count: Option<usize>,
        disposition: Disposition,
    }
    let (current, index, count) = resolve(driver, step).map_err(Blocked)?;
    if expected != current {
        return Err(Blocked("通知列表已变化，未执行".into()));
    }
    let index = index.to_string();
    let mut args = match step.kind {
        Kind::AppDismissAll => vec!["dismiss-all-notifications", "--app", &step.app],
        Kind::AppDismiss => vec!["dismiss-notification", &index],
        Kind::AppNotificationAction => vec!["notification-action", &index, &step.text],
        _ => return Err(Blocked("未知通知操作".into())),
    };
    if step.kind != Kind::AppDismissAll {
        args.extend([
            "--expected-app",
            &step.app,
            "--expected-title",
            &step.target,
        ]);
    }
    args.push("--headed");
    let report: Report = driver.invoke(&args, None)?;
    let disposition = report.disposition.pair();
    if step.kind == Kind::AppNotificationAction
        && matches!(
            disposition,
            ("delivered_verified" | "delivered_unverified", "unsafe")
        )
    {
        return Ok("已投递通知操作，请在原应用内核对".into());
    }
    let removed = match step.kind {
        Kind::AppDismiss => report
            .dismissed
            .is_some_and(|d| d.app_name == step.app && d.title == step.target),
        Kind::AppDismissAll => {
            report.dismissed_count == Some(count) && report.failed_count.unwrap_or_default() == 0
        }
        _ => false,
    };
    if removed && disposition == ("delivered_verified", "unsafe") {
        Ok("已核实通知关闭结果".into())
    } else {
        Err(Uncertain(
            "未能核实全部通知操作，请人工核对，勿重复执行".into(),
        ))
    }
}
