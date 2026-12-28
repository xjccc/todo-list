use super::{
    Bounds, DisplayPreferences, WindowRuntime, chosen_monitor, min_height, persist_geometry,
    primary_button_down, recover_geometry, settings_expanded, work_area,
};
use crate::{Database, geometry::clamp_window, storage::Result};
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Clone, Copy)]
pub(super) struct Frame {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    decorated: bool,
    resizable: bool,
    pinned: bool,
    min_height: f64,
}

pub(super) fn is_collapsed(window: &WebviewWindow) -> bool {
    window
        .state::<WindowRuntime>()
        .folded
        .try_lock()
        .map_or(true, |slot| slot.is_some())
}

// Choose the side from the original frame, then centre the tab along that side.
fn tab_bounds(frame: Bounds, area: Bounds, scale: f64) -> Bounds {
    let frame = clamp_window(frame, area);
    let left = frame.x.abs_diff(area.x);
    let top = frame.y.abs_diff(area.y);
    let right = area.width - frame.width - left;
    let bottom = area.height - frame.height - top;
    let width = (48.0 * scale).round() as u32;
    let height = (64.0 * scale).round() as u32;
    let mut tab = Bounds {
        x: frame
            .x
            .saturating_add_unsigned(frame.width.saturating_sub(width) / 2),
        y: frame
            .y
            .saturating_add_unsigned(frame.height.saturating_sub(height) / 2),
        width,
        height,
    };
    if left.min(right) <= top.min(bottom) {
        tab.x = if left <= right {
            area.x
        } else {
            area.x
                .saturating_add_unsigned(area.width.saturating_sub(width))
        };
    } else {
        tab.y = if top <= bottom {
            area.y
        } else {
            area.y
                .saturating_add_unsigned(area.height.saturating_sub(height))
        };
    }
    clamp_window(tab, area)
}

fn restore(window: &WebviewWindow, frame: Frame) -> Result<()> {
    #[cfg(target_os = "macos")]
    crate::preferences::set_window_chrome(window, !frame.decorated)?;
    #[cfg(not(target_os = "macos"))]
    window
        .set_decorations(frame.decorated)
        .map_err(|_| "无法恢复窗口边框")?;
    super::set_main_resizable(window, frame.resizable)
        .and_then(|_| window.set_min_size(Some(LogicalSize::new(320., frame.min_height))))
        .and_then(|_| window.set_size(frame.size))
        .and_then(|_| window.set_position(frame.position))
        .and_then(|_| window.set_always_on_top(frame.pinned))
        .and_then(|_| recover_geometry(window))
        .map_err(|_| "窗口恢复失败，请点击标签重试".into())
}

pub fn expand_if_collapsed(window: &WebviewWindow) -> Result<()> {
    let runtime = window.state::<WindowRuntime>();
    let mut slot = runtime.folded.try_lock().map_err(|_| "窗口正在调整")?;
    if let Some(frame) = *slot {
        restore(window, frame)?;
        *slot = None;
    }
    Ok(())
}

#[tauri::command]
pub fn set_window_collapsed(window: WebviewWindow, collapsed: bool) -> Result<bool> {
    if window.label() != "main" {
        return Err("仅主窗口可收起".into());
    }
    if !collapsed {
        expand_if_collapsed(&window)?;
        return Ok(false);
    }
    if is_collapsed(&window) {
        return Ok(true);
    }
    let display: DisplayPreferences = window.state::<Database>().with(|s| s.setting("display"))?;
    if !display.auto_hide
        || settings_expanded(&window)
        || primary_button_down()
        || !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(true)
        || window.is_maximized().unwrap_or(true)
        || window.is_fullscreen().unwrap_or(true)
    {
        return Ok(false);
    }
    let monitor = chosen_monitor(&window)
        .ok()
        .flatten()
        .ok_or("无法定位当前屏幕")?;
    let frame = Frame {
        position: window.outer_position().map_err(|_| "无法读取窗口位置")?,
        size: window.inner_size().map_err(|_| "无法读取窗口大小")?,
        decorated: window.is_decorated().map_err(|_| "无法读取窗口边框")?,
        resizable: window.is_resizable().map_err(|_| "无法读取窗口缩放状态")?,
        pinned: window
            .is_always_on_top()
            .map_err(|_| "无法读取窗口置顶状态")?,
        min_height: min_height(display),
    };
    let outer = window.outer_size().map_err(|_| "无法读取窗口外框")?;
    let tab = tab_bounds(
        Bounds {
            x: frame.position.x,
            y: frame.position.y,
            width: outer.width,
            height: outer.height,
        },
        work_area(&monitor),
        monitor.scale_factor(),
    );
    persist_geometry(&window);
    let runtime = window.state::<WindowRuntime>();
    let mut slot = runtime.folded.try_lock().map_err(|_| "窗口正在调整")?;
    *slot = Some(frame);
    let result = window
        .set_min_size(None::<LogicalSize<f64>>)
        .and_then(|_| window.set_decorations(false))
        .and_then(|_| super::set_main_resizable(&window, false))
        .and_then(|_| window.set_size(PhysicalSize::new(tab.width, tab.height)))
        .and_then(|_| window.set_position(PhysicalPosition::new(tab.x, tab.y)))
        .and_then(|_| window.set_always_on_top(true));
    if result.is_err() {
        if restore(&window, frame).is_err() {
            return Ok(true);
        }
        *slot = None;
        return Err("无法收起窗口，已恢复原大小".into());
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tab_uses_original_nearest_edge_and_monitor_scale() {
        let area = Bounds {
            x: -1920,
            y: 40,
            width: 1920,
            height: 1080,
        };
        for (x, y, tx, ty) in [
            (-420, 280, -96, 416),
            (-1200, 65, -1048, 40),
            (-1919, 350, -1920, 486),
            (-1000, 710, -848, 992),
        ] {
            let tab = tab_bounds(
                Bounds {
                    x,
                    y,
                    width: 400,
                    height: 400,
                },
                area,
                2.,
            );
            assert_eq!(
                tab,
                Bounds {
                    x: tx,
                    y: ty,
                    width: 96,
                    height: 128
                }
            );
        }
    }
}
