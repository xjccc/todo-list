use crate::{Database, storage::WindowSettings};
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};

use crate::geometry::{Bounds, clamp_window, intersect, nearest_corner};
use crate::preferences::{DisplayPreferences, ViewMode};
use std::sync::atomic::{AtomicBool, Ordering};
#[derive(Default)]
pub struct WindowRuntime(pub AtomicBool);
pub fn set_settings_expanded(window: &WebviewWindow, expanded: bool) {
    window
        .state::<WindowRuntime>()
        .0
        .store(expanded, Ordering::Release);
}
pub fn settings_expanded(window: &WebviewWindow) -> bool {
    window.state::<WindowRuntime>().0.load(Ordering::Acquire)
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct FloatingGeometry {
    x: Option<i32>,
    y: Option<i32>,
    logical_width: Option<f64>,
    logical_height: Option<f64>,
}
fn geometry_key(mode: ViewMode) -> Option<&'static str> {
    match mode {
        ViewMode::Compact => Some("compact_geometry"),
        ViewMode::Edge => Some("edge_geometry"),
        _ => None,
    }
}
fn work_area(monitor: &tauri::Monitor) -> Bounds {
    let area = monitor.work_area();
    Bounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    }
}
fn chosen_monitor(window: &WebviewWindow) -> tauri::Result<Option<tauri::Monitor>> {
    // Current-monitor API uses the platform's assignment, including DPI.
    if let Some(monitor) = window.current_monitor()? {
        return Ok(Some(monitor));
    }
    let position = window.outer_position()?;
    let outer = window.outer_size()?;
    Ok(window
        .available_monitors()?
        .into_iter()
        .find(|monitor| {
            intersect(
                outer.width,
                outer.height,
                position.x,
                position.y,
                work_area(monitor),
            )
        })
        .or(window.primary_monitor()?))
}
#[tauri::command]
pub fn snap_window(window: WebviewWindow) -> crate::storage::Result<()> {
    let display: DisplayPreferences = window.state::<Database>().with(|s| s.setting("display"))?;
    if !matches!(display.mode, ViewMode::Edge | ViewMode::Compact) || settings_expanded(&window) {
        return Err("仅可在悬浮窗中贴边".into());
    }
    snap(&window).map_err(|_| "无法贴边")?;
    persist_geometry(&window);
    Ok(())
}
fn snap(window: &WebviewWindow) -> tauri::Result<()> {
    if let Some(monitor) = chosen_monitor(window)? {
        let pos = window.outer_position()?;
        let size = window.outer_size()?;
        let target = nearest_corner(
            Bounds {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
            },
            work_area(&monitor),
            (8.0 * monitor.scale_factor()).round() as u32,
        );
        window.set_position(PhysicalPosition::new(target.x, target.y))?;
        recover_geometry(window)?;
    }
    Ok(())
}
#[tauri::command]
pub fn drag_window(window: WebviewWindow) -> crate::storage::Result<()> {
    if window.state::<Database>().installing() {
        return Err("正在安装更新".into());
    }
    window.start_dragging().map_err(|_| "无法移动窗口".into())
}
pub fn restore_floating(window: &WebviewWindow, mode: ViewMode) -> tauri::Result<()> {
    if let Some(key) = geometry_key(mode) {
        let result = window
            .state::<Database>()
            .with(|s| s.setting::<FloatingGeometry>(key));
        if let Ok(settings) = result {
            if let (Some(x), Some(y)) = (settings.x, settings.y) {
                window.set_position(PhysicalPosition::new(x, y))?;
            }
            if mode == ViewMode::Compact {
                if let (Some(width), Some(height)) =
                    (settings.logical_width, settings.logical_height)
                {
                    if width.is_finite() && height.is_finite() {
                        window.set_size(LogicalSize::new(
                            width.clamp(320.0, 1920.0),
                            height.clamp(180.0, 1080.0),
                        ))?;
                    }
                }
            }
        }
    }
    recover_geometry(window)?;
    let display = window
        .state::<Database>()
        .with(|s| s.setting::<DisplayPreferences>("display"))
        .unwrap_or_default();
    if mode == ViewMode::Edge && display.snap_edge {
        snap(window)?;
    }
    Ok(())
}

fn recover_geometry(window: &WebviewWindow) -> tauri::Result<()> {
    let position = window.outer_position()?;
    let outer = window.outer_size()?;
    let inner = window.inner_size()?;
    let decoration_width = outer.width.saturating_sub(inner.width);
    let decoration_height = outer.height.saturating_sub(inner.height);
    let bounds = Bounds {
        x: position.x,
        y: position.y,
        width: outer.width,
        height: outer.height,
    };
    let to_bounds = |monitor: &tauri::Monitor| {
        let area = monitor.work_area();
        Bounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        }
    };
    let monitors = window.available_monitors()?;
    let selected = monitors
        .iter()
        .map(to_bounds)
        .find(|area| intersect(bounds.width, bounds.height, bounds.x, bounds.y, *area))
        .or_else(|| {
            window
                .primary_monitor()
                .ok()
                .flatten()
                .as_ref()
                .map(to_bounds)
        })
        .or_else(|| monitors.first().map(to_bounds));
    if let Some(monitor) = selected {
        let fitted = clamp_window(bounds, monitor);
        if fitted.width != bounds.width || fitted.height != bounds.height {
            window.set_size(PhysicalSize::new(
                fitted.width.saturating_sub(decoration_width).max(1),
                fitted.height.saturating_sub(decoration_height).max(1),
            ))?;
        }
        if fitted.x != bounds.x || fitted.y != bounds.y {
            window.set_position(PhysicalPosition::new(fitted.x, fitted.y))?;
        }
    }
    Ok(())
}

fn saved_geometry(window: &WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    if window.is_minimized().ok()? || window.is_maximized().ok()? {
        return None;
    }
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    if size.width == 0 || size.height == 0 {
        return None;
    }
    Some((position.x, position.y, size.width, size.height))
}

pub fn persist_geometry(window: &WebviewWindow) {
    if settings_expanded(window) {
        return;
    }
    let Some((x, y, width, height)) = saved_geometry(window) else {
        return;
    };
    let Some(database) = window.try_state::<Database>() else {
        return;
    };
    if let Err(error) = database.with(|store| {
        let display: DisplayPreferences = store.setting("display")?;
        if let Some(key) = geometry_key(display.mode) {
            let scale = window
                .scale_factor()
                .ok()
                .filter(|value| value.is_finite() && *value > 0.0)
                .unwrap_or(1.0);
            let geometry = FloatingGeometry {
                x: Some(x),
                y: Some(y),
                logical_width: (display.mode == ViewMode::Compact)
                    .then_some(f64::from(width) / scale),
                logical_height: (display.mode == ViewMode::Compact)
                    .then_some(f64::from(height) / scale),
            };
            return store.save_setting(key, &geometry);
        }
        if display.mode != ViewMode::Full {
            return Ok(());
        }
        let mut settings = store.window_settings()?;
        (settings.x, settings.y, settings.width, settings.height) =
            (Some(x), Some(y), Some(width), Some(height));
        store.save_window_settings(settings)
    }) {
        eprintln!("窗口位置保存失败：{error}");
    }
}

pub fn restore(window: &WebviewWindow, settings: WindowSettings) -> tauri::Result<()> {
    window.set_always_on_top(settings.always_on_top)?;
    if let (Some(width), Some(height)) = (settings.width, settings.height) {
        if width > 0 && height > 0 {
            window.set_size(PhysicalSize::new(width, height))?;
        }
    }
    if let (Some(x), Some(y)) = (settings.x, settings.y) {
        window.set_position(PhysicalPosition::new(x, y))?;
    }
    recover_geometry(window)
}

pub fn show(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.unminimize() {
            eprintln!("解除最小化失败：{error}");
        }
        if let Err(error) = recover_geometry(&window) {
            eprintln!("检查窗口位置失败：{error}");
            let _ = window.center();
        }
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

pub fn handle_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let Some(webview) = window.app_handle().get_webview_window("main") else {
        return;
    };
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            persist_geometry(&webview);
            api.prevent_close();
            if let Err(error) = window.hide() {
                eprintln!("隐藏小窗失败：{error}");
            }
        }
        // A mode transition emits asynchronous move/resize events. Persist only
        // on explicit mode changes, snap, close or quit to avoid saving the
        // transient settings rectangle under a different mode.
        _ => {}
    }
}
