use crate::{Database, storage::WindowSettings};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

use crate::geometry::{Bounds, clamp_window, intersect};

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
    let Some((x, y, width, height)) = saved_geometry(window) else {
        return;
    };
    let Some(database) = window.try_state::<Database>() else {
        return;
    };
    if let Err(error) = database.with(|store| {
        let display: crate::preferences::DisplayPreferences = store.setting("display")?;
        if display.mode != crate::preferences::ViewMode::Full {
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
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => persist_geometry(&webview),
        _ => {}
    }
}
