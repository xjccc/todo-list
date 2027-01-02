//! The app inventory also returns substring matches. Only the CLI's exact
//! window query can authorize a match. Join these two views by process lifetime,
//! never by a localized window-owner string or a bare PID.
use super::{CHANGED, Driver, Session, Step, native, permission, ready};
use crate::storage::Result;
use serde::{Deserialize, Serialize};

const NO_WINDOW: &str = "应用已运行，但没有可见窗口，请打开或还原目标窗口";
const HIDDEN_WINDOW: &str = "窗口已最小化或不可见，请还原到当前桌面";

pub(super) fn awaiting_window(detail: &str) -> bool {
    matches!(detail, native::NO_APP | NO_WINDOW | HIDDEN_WINDOW)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Choice {
    pub name: String,
    pub identifier: String,
}

#[derive(Serialize)]
pub struct DesktopInfo {
    available: bool,
    detail: String,
    apps: Vec<String>,
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Inventory {
    apps: Vec<Application>,
}

#[derive(Deserialize)]
struct Application {
    name: String,
    pid: u32,
    process_instance: Option<String>,
    bundle_id: Option<String>,
    presentation: Option<String>,
}

impl Application {
    fn choice(&self) -> Option<Choice> {
        if self.pid == 0
            || self.pid == std::process::id()
            || self.process_instance.as_deref().is_none_or(str::is_empty)
            || Step::validate_app(&self.name).is_err()
        {
            return None;
        }
        let identifier = self.bundle_id.as_deref().unwrap_or(&self.name);
        Step::validate_app(identifier).ok()?;
        Some(Choice {
            name: self.name.clone(),
            identifier: identifier.to_owned(),
        })
    }

    fn owns(&self, window: &Window) -> bool {
        self.pid == window.pid && self.process_instance == window.process_instance
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
pub(super) struct Window {
    pub app_name: String,
    pub(super) pid: u32,
    process_instance: Option<String>,
    pub id: String,
    pub title: String,
    // Focus must be checked after activation, never bound into a pending approval.
    #[serde(skip_serializing)]
    pub is_focused: Option<bool>,
    accessible: bool,
    pub(super) minimized: Option<bool>,
    pub(super) visible: Option<bool>,
}

impl Window {
    pub(super) fn same_owner(&self, other: &Window) -> bool {
        self.matches_instance(&other.id, other.pid, other.process_instance.as_deref())
    }
    pub(super) fn matches_instance(&self, id: &str, pid: u32, instance: Option<&str>) -> bool {
        self.id == id && self.pid == pid && self.process_instance.as_deref() == instance
    }

    fn check(&self, restoring: bool) -> Result<()> {
        if self.pid == 0
            || self.pid == std::process::id()
            || self.process_instance.as_deref().is_none_or(str::is_empty)
            || !self
                .id
                .strip_prefix("w-")
                .is_some_and(|s| s.parse::<u64>().is_ok_and(|id| id > 0))
            || Step::validate_app(&self.app_name).is_err()
        {
            return Err("无法核实窗口身份，不能操作待办清单自身".into());
        }
        if (self.minimized == Some(true) || self.visible == Some(false))
            && !(restoring && self.minimized == Some(true))
        {
            return Err(HIDDEN_WINDOW.into());
        }
        if !self.accessible {
            return Err(permission::INACCESSIBLE.into());
        }
        Ok(())
    }
}

fn choices<'a>(apps: impl Iterator<Item = &'a Application>) -> Vec<Choice> {
    let mut items: Vec<_> = apps.filter_map(Application::choice).collect();
    items.sort_by(|a, b| a.identifier.cmp(&b.identifier));
    items.dedup_by(|a, b| a.identifier == b.identifier);
    items.sort();
    items
}

pub(super) fn applications(driver: &impl Driver) -> Result<Vec<Choice>> {
    ready(driver)?;
    let inventory: Inventory = driver.read(&["list-apps"])?;
    let windows: Vec<Window> = driver.read(&["list-windows"])?;
    Ok(choices(inventory.apps.iter().filter(|app| {
        windows
            .iter()
            .any(|w| app.owns(w) && w.check(false).is_ok())
    })))
}

pub fn info() -> Result<DesktopInfo> {
    let result = Session::new().and_then(|s| applications(&s));
    let available = result.is_ok();
    let (choices, detail) = match result {
        Ok(items) if items.is_empty() => (items, "未找到可访问的窗口，请打开或还原目标应用".into()),
        Ok(items) => (items, "选择已打开的应用，请仅保留一个目标窗口".into()),
        Err(detail) => (Vec::new(), detail),
    };
    let mut apps: Vec<_> = choices.iter().map(|c| c.name.clone()).collect();
    apps.dedup();
    Ok(DesktopInfo {
        available,
        detail,
        apps,
        choices,
    })
}

#[derive(Serialize)]
pub(super) struct Owner {
    pub app: Choice,
    pub window: Window,
}

#[derive(Clone, Debug)]
pub(super) struct Problem {
    pub detail: String,
    pub choices: Vec<Choice>,
}

impl From<String> for Problem {
    fn from(detail: String) -> Self {
        Self {
            detail,
            choices: vec![],
        }
    }
}

fn scoped(driver: &impl Driver, query: &str) -> Result<Vec<Window>> {
    driver.read(&["list-windows", "--app", query])
}

pub(super) fn resolve(driver: &impl Driver, query: &str) -> std::result::Result<Owner, Problem> {
    resolve_window(driver, query, false)
}

// Only restore may act on a positively identified minimized window. It still
// needs a unique instance, live process token and accessibility permission.
pub(super) fn resolve_window(
    driver: &impl Driver,
    query: &str,
    restoring: bool,
) -> std::result::Result<Owner, Problem> {
    Step::validate_app(query)?;
    let inventory: Inventory = driver.read(&["list-apps", "--app", query])?;
    let windows = match scoped(driver, query) {
        Ok(windows) => windows,
        Err(error) if error == native::NO_APP => vec![],
        Err(error) => return Err(error.into()),
    };
    if windows.is_empty() {
        let candidates = choices(
            inventory
                .apps
                .iter()
                .filter(|a| a.presentation.as_deref() != Some("background")),
        );
        let running = candidates.iter().any(|c| {
            c.name.eq_ignore_ascii_case(query) || c.identifier.eq_ignore_ascii_case(query)
        });
        let detail = if running {
            NO_WINDOW
        } else if !candidates.is_empty() {
            "没有精确匹配的窗口，请选择应用或还原窗口后再预检"
        } else {
            native::NO_APP
        };
        return Err(Problem {
            detail: detail.into(),
            choices: if running { vec![] } else { candidates },
        });
    }
    if windows.len() > 1 {
        let candidates = choices(
            inventory
                .apps
                .iter()
                .filter(|a| windows.iter().any(|w| a.owns(w))),
        );
        return Err(if candidates.len() > 1 {
            Problem {
                detail: "找到多个应用，请明确选择目标".into(),
                choices: candidates,
            }
        } else {
            Problem::from("同一应用有多个窗口或实例，请仅保留一个目标窗口".to_string())
        });
    }
    let window = windows
        .into_iter()
        .next()
        .ok_or_else(|| CHANGED.to_string())?;
    window.check(restoring)?;
    let mut owners = inventory.apps.iter().filter(|a| a.owns(&window));
    let app = owners
        .next()
        .and_then(Application::choice)
        .ok_or_else(|| CHANGED.to_string())?;
    if owners.next().is_some() {
        return Err(CHANGED.to_string().into());
    }
    Ok(Owner { app, window })
}

#[derive(PartialEq)]
pub(super) enum WindowCheck {
    Stable,
    GainedFocus,
}

// Distinguish one positive focus edge from any identity, visibility, title,
// accessibility, or other change. No caller may write through a moving snapshot.
pub(super) fn verify(driver: &impl Driver, query: &str, owner: &Owner) -> Result<WindowCheck> {
    let windows = scoped(driver, query)?;
    let [current] = windows.as_slice() else {
        return Err(CHANGED.into());
    };
    if *current == owner.window {
        return Ok(WindowCheck::Stable);
    }
    if owner.window.is_focused == Some(false) && current.is_focused == Some(true) {
        let mut activated = owner.window.clone();
        activated.is_focused = Some(true);
        if *current == activated {
            return Ok(WindowCheck::GainedFocus);
        }
    }
    Err(CHANGED.into())
}

// The launch command can report a localized display name instead of the
// requested bundle id. Verify the returned lifetime against that scoped list.
pub(super) fn running(driver: &impl Driver, query: &str, pid: u32, instance: &str) -> Result<bool> {
    let inventory: Inventory = driver.read(&["list-apps", "--app", query])?;
    Ok(inventory
        .apps
        .iter()
        .filter(|a| a.pid == pid && a.process_instance.as_deref() == Some(instance))
        .count()
        == 1)
}
