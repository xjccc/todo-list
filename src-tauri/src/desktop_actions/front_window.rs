//! A control can gain focus inside an inactive application. Only the global
//! inventory can tell us which *window* is actually receiving keyboard input.
use super::{Driver, discovery::Window};
use crate::storage::Result;
use serde::Deserialize;

#[derive(Deserialize, PartialEq)]
pub(super) struct FrontWindow {
    id: String,
    pid: u32,
    process_instance: Option<String>,
    is_focused: bool,
}

impl FrontWindow {
    pub(super) fn read(driver: &impl Driver, target: &Window) -> Result<Self> {
        let windows: Vec<Self> = driver.read(&["list-windows"])?;
        let mut scoped = windows.iter().filter(|w| w.id == target.id);
        if !scoped.next().is_some_and(|w| w.is_target(target)) || scoped.next().is_some() {
            return Err("当前桌面无法核实目标窗口（TARGET_WINDOW_UNKNOWN）".into());
        }
        let mut active = windows.into_iter().filter(|window| window.is_focused);
        active
            .next()
            .filter(|w| {
                active.next().is_none()
                    && w.pid > 0
                    && w.id
                        .strip_prefix("w-")
                        .is_some_and(|number| number.parse::<u64>().is_ok_and(|n| n > 0))
                    && w.process_instance
                        .as_deref()
                        .is_some_and(|id| !id.is_empty())
            })
            .ok_or_else(|| "无法核实唯一的前台窗口（FRONT_WINDOW_UNKNOWN）".into())
    }

    pub(super) fn is_target(&self, target: &Window) -> bool {
        target.matches_instance(&self.id, self.pid, self.process_instance.as_deref())
    }

    pub(super) fn is_todo(&self) -> bool {
        self.pid == std::process::id()
    }

    fn label(&self, target: &Window) -> &'static str {
        if self.is_target(target) {
            "已确认的目标窗口"
        } else if self.is_todo() {
            "待办清单"
        } else if self.pid == target.pid {
            "目标应用的另一窗口"
        } else {
            "无关应用"
        }
    }

    // Never include a window title, process identifier or target text in an error.
    fn changed(&self, next: &Self, target: &Window) -> String {
        let from = self.label(target);
        let to = next.label(target);
        let change = if self.pid == next.pid && self.process_instance == next.process_instance {
            format!("{from}的窗口标识已变化")
        } else {
            format!("前台从{from}切换到{to}")
        };
        format!("{change}，未发送正文（FRONT_WINDOW_CHANGED）")
    }

    // Only our own headless focus request can establish a new baseline.
    // A sibling window, a recycled PID or a switch from another app is not it.
    pub(super) fn after_focus(&self, driver: &impl Driver, target: &Window) -> Result<Self> {
        let current = Self::read(driver, target)?;
        if current == *self || (self.is_todo() && current.is_target(target)) {
            return Ok(current);
        }
        Err(self.changed(&current, target))
    }

    pub(super) fn recheck(&self, driver: &impl Driver, target: &Window) -> Result<()> {
        let current = Self::read(driver, target)?;
        if current != *self {
            return Err(self.changed(&current, target));
        }
        Ok(())
    }
}
