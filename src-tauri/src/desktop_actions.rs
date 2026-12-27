//! Only exact, accessible names in an already open application are eligible.
//! A confirmation binds the process, window and control, never an expiring ref.
use crate::{
    automation_plan::{Kind, Step},
    storage::Result,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[path = "desktop_actions/native.rs"]
mod native;
pub use native::init;
use native::{Driver, Session};

const CHANGED: &str = "应用、窗口或控件已变化，请重新核对后执行";
const UNSUPPORTED: &str = "请选择检查、点击或填写应用控件";

#[derive(Serialize)]
pub struct DesktopInfo {
    available: bool,
    detail: String,
    apps: Vec<String>,
}

#[derive(Deserialize, Serialize, PartialEq)]
struct Window {
    app_name: String,
    pid: u32,
    process_instance: Option<String>,
    id: String,
    title: String,
    accessible: bool,
    minimized: Option<bool>,
    visible: Option<bool>,
}

impl Window {
    fn usable(&self) -> bool {
        self.pid != 0
            && self.pid != std::process::id()
            && self
                .process_instance
                .as_ref()
                .is_some_and(|v| !v.is_empty())
            && self.accessible
            && self.minimized != Some(true)
            && self.visible != Some(false)
            && self
                .id
                .strip_prefix("w-")
                .is_some_and(|v| v.parse::<u64>().is_ok_and(|n| n > 0))
            && Step::validate_app(&self.app_name).is_ok()
    }
}

fn ready(driver: &impl Driver) -> Result<()> {
    let data: serde_json::Value = driver.call(&["status"], None)?;
    if data["version"] != "1.4.1" || data["state_root_privacy"]["ok"] != true {
        return Err("请检查内置 agent-desktop 版本或临时目录权限".into());
    }
    if data["session"]["state"]
        .as_str()
        .is_some_and(|s| s != "unlocked")
    {
        return Err("请解锁电脑，并使用当前登录的桌面".into());
    }
    if data["permissions"]["accessibility"]["state"] != "granted" {
        return Err(native::PERMISSION.into());
    }
    Ok(())
}

fn applications(driver: &impl Driver) -> Result<Vec<String>> {
    ready(driver)?;
    let windows: Vec<Window> = driver.call(&["list-windows"], None)?;
    let mut apps: Vec<_> = windows
        .into_iter()
        .filter(Window::usable)
        .map(|w| w.app_name)
        .collect();
    apps.sort();
    apps.dedup();
    Ok(apps)
}

pub fn info() -> Result<DesktopInfo> {
    Ok(match Session::new().and_then(|s| applications(&s)) {
        Ok(apps) => DesktopInfo {
            available: true,
            detail: "请保留一个目标应用窗口，并确保控件可见".into(),
            apps,
        },
        Err(detail) => DesktopInfo {
            available: false,
            detail,
            apps: vec![],
        },
    })
}

fn window(driver: &impl Driver, app: &str) -> Result<Window> {
    let windows: Vec<Window> = driver.call(&["list-windows", "--app", app], None)?;
    let mut matches = windows.into_iter().filter(|w| w.app_name == app);
    let found = matches
        .next()
        .ok_or("未找到同名应用，请先打开目标窗口并核对应用名")?;
    if matches.next().is_some() {
        return Err("目标应用有多个窗口，请仅保留一个窗口".into());
    }
    if !found.usable() {
        return Err("窗口不可操作，请还原并检查权限，不能操作待办清单自身".into());
    }
    Ok(found)
}

#[derive(Deserialize)]
struct Snapshot {
    app: String,
    snapshot_id: String,
    complete: bool,
    window: WindowRef,
    tree: Node,
}

#[derive(Deserialize)]
struct WindowRef {
    id: String,
    title: String,
}

// Do not ingest values, descriptions, screenshots or other desktop content.
#[derive(Deserialize)]
struct Node {
    role: String,
    subrole: Option<String>,
    name: Option<String>,
    native_id: Option<serde_json::Value>,
    ref_id: Option<String>,
    #[serde(default)]
    states: Vec<String>,
    #[serde(default)]
    available_actions: Vec<String>,
    #[serde(default)]
    children: Vec<Node>,
}

impl Node {
    fn eligible(&self, kind: Kind) -> bool {
        let has = |action: &str| self.available_actions.iter().any(|a| a == action);
        let state = |token: &str| self.states.iter().any(|s| s == token);
        match kind {
            Kind::AppCheck => !matches!(self.role.as_str(), "application" | "window"),
            Kind::AppClick => has("Click") && !state("disabled"),
            Kind::AppFill => {
                matches!(self.role.as_str(), "textfield" | "combobox")
                    && has("SetValue")
                    && !state("readonly")
                    && !state("disabled")
            }
            _ => false,
        }
    }

    fn control(&self, kind: Kind, snapshot: &str) -> Option<Control> {
        if self.role.is_empty()
            || self.role.len() > 40
            || !self
                .role
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            return None;
        }
        let reference = if kind == Kind::AppCheck {
            // A label can be observed even when it has no actionable ref.
            String::new()
        } else {
            let id = self.ref_id.as_deref()?;
            let number = id.strip_prefix(&format!("@{snapshot}:e"))?;
            if !number.bytes().all(|b| b.is_ascii_digit()) || number.parse::<u32>().ok()? == 0 {
                return None;
            }
            id.into()
        };
        Some(Control {
            reference,
            role: self.role.clone(),
        })
    }

    fn collect(&self, kind: Kind, snapshot: &str, controls: &mut Controls) {
        if self
            .states
            .iter()
            .any(|s| matches!(s.as_str(), "hidden" | "secure" | "offscreen"))
            || self
                .subrole
                .as_ref()
                .is_some_and(|v| v.to_ascii_lowercase().contains("secure"))
        {
            return;
        }
        // The same input may survive a switch to a different conversation or
        // document. Bind the whole visible context, including sibling selection.
        // Focus normally changes when the user approves in Todo List.
        let states: Vec<_> = self
            .states
            .iter()
            .filter(|s| !matches!(s.as_str(), "focused" | "busy"))
            .collect();
        controls
            .identity
            .update(serde_json::json!([self.role, self.name, self.native_id, states]).to_string());
        if let Some(name) = &self.name
            && Step::validate_target(name).is_ok()
            && self.eligible(kind)
        {
            controls
                .entries
                .entry(name.clone())
                .and_modify(|slot| *slot = None)
                .or_insert_with(|| self.control(kind, snapshot));
        }
        for child in &self.children {
            child.collect(kind, snapshot, controls);
        }
        controls.identity.update(b"/"); // Preserve the tree structure.
    }
}

struct Control {
    reference: String,
    role: String,
}

#[derive(Default)]
struct Controls {
    identity: Sha256,
    // Duplicates and controls with invalid refs remain unselectable.
    entries: BTreeMap<String, Option<Control>>,
}

fn inspect(driver: &impl Driver, app: &str, kind: Kind) -> Result<Controls> {
    Step::validate_app(app)?;
    if !kind.is_desktop() {
        return Err(UNSUPPORTED.into());
    }
    ready(driver)?;
    let owner = window(driver, app)?;
    let snapshot: Snapshot = driver.call(
        &[
            "snapshot",
            "--app",
            app,
            "--window-id",
            &owner.id,
            "--max-depth",
            "32",
            "--timeout-ms",
            "6000",
        ],
        None,
    )?;
    if !snapshot.complete {
        return Err("应用界面读取不完整，请缩小列表范围或改用更简单的窗口".into());
    }
    if snapshot.app != app
        || snapshot.window.id != owner.id
        || snapshot.window.title != owner.title
        || !(3..=64).contains(&snapshot.snapshot_id.len())
        || !snapshot
            .snapshot_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        || window(driver, app)? != owner
    {
        return Err(CHANGED.into());
    }
    let mut controls = Controls::default();
    controls
        .identity
        .update(serde_json::to_vec(&(owner, kind)).map_err(|_| CHANGED)?);
    snapshot
        .tree
        .collect(kind, &snapshot.snapshot_id, &mut controls);
    Ok(controls)
}

pub fn targets(app: &str, kind: Kind) -> Result<Vec<String>> {
    Ok(inspect(&Session::new()?, app, kind)?
        .entries
        .into_iter()
        .filter_map(|(name, control)| control.map(|_| name))
        .take(100)
        .collect())
}

fn locate(driver: &impl Driver, step: &Step) -> Result<(String, Control)> {
    step.validate()?;
    let mut controls = inspect(driver, &step.app, step.kind)?;
    let control = controls
        .entries
        .remove(&step.target)
        .ok_or("未找到可操作的同名控件，请检查名称、可见性和权限。密码框不可用")?
        .ok_or("无法唯一定位控件，请核对同名控件或重新选择")?;
    let fingerprint: String = controls.identity.finalize()[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let description = format!(
        "「{}」中的「{}」 · {}\n窗口与控件校验码 {}",
        step.app, step.target, control.role, fingerprint
    );
    Ok((description, control))
}

pub fn preview(step: &Step) -> Result<String> {
    locate(&Session::new()?, step).map(|(detail, _)| detail)
}

#[derive(Deserialize)]
struct Receipt {
    disposition: Disposition,
}

#[derive(Deserialize)]
struct Disposition {
    delivery: String,
}

fn dispatch(driver: &impl Driver, step: &Step, text: &str, preview: &str) -> Result<()> {
    let (observed, control) = locate(driver, step)?;
    if observed != preview {
        return Err(CHANGED.into());
    }
    let receipt: Receipt = match step.kind {
        Kind::AppCheck => return Ok(()),
        Kind::AppClick => driver.call(&["click", &control.reference], None)?,
        Kind::AppFill => {
            if text.trim().is_empty() || text.chars().count() > 2000 || text.contains('\0') {
                return Err("请检查待填写的内容".into());
            }
            driver.call(&["set-value", &control.reference, "--stdin"], Some(text))?
        }
        _ => return Err(UNSUPPORTED.into()),
    };
    match receipt.disposition.delivery.as_str() {
        "delivered_verified" => Ok(()),
        // A click only promises delivery of the event, never business success.
        "delivered_unverified" if step.kind == Kind::AppClick => Ok(()),
        _ => Err("应用未能证实操作结果，请手动核对，切勿重复执行".into()),
    }
}

pub fn perform(step: &Step, text: &str, preview: &str) -> Result<()> {
    dispatch(&Session::new()?, step, text, preview)
}

#[cfg(test)]
#[path = "desktop_actions/tests.rs"]
mod tests;
