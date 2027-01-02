use crate::{Database, storage::WindowSettings};
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};

use crate::geometry::{Bounds, clamp_window, intersect, nearest_corner, nearest_edge};
use crate::preferences::{DisplayPreferences, SnapCorner, ViewMode};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
pub mod idle;
pub use idle::expand_if_collapsed;

#[derive(Default)]
pub struct WindowRuntime {
    folded: std::sync::Mutex<Option<idle::Frame>>,
    settings_expanded: AtomicBool,
    auto_snap: AtomicBool,
    watching_drag: AtomicBool,
}

// On macOS, setting resizability rewrites the style mask even when the
// flag is unchanged. Tao then makes its own view the first responder. Give
// keyboard input back to WKWebView without activating a background window.
pub(crate) fn set_main_resizable(window: &WebviewWindow, enabled: bool) -> tauri::Result<()> {
    window.set_resizable(enabled)?;
    #[cfg(target_os = "macos")]
    if window.label() == "main" {
        window.as_ref().set_focus()?;
    }
    Ok(())
}

pub fn set_auto_snap(window: &WebviewWindow, enabled: bool) {
    window
        .state::<WindowRuntime>()
        .auto_snap
        .store(enabled, Ordering::Release);
}

pub fn set_settings_expanded(window: &WebviewWindow, expanded: bool) {
    window
        .state::<WindowRuntime>()
        .settings_expanded
        .store(expanded, Ordering::Release);
}
pub fn settings_expanded(window: &WebviewWindow) -> bool {
    window
        .state::<WindowRuntime>()
        .settings_expanded
        .load(Ordering::Acquire)
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct FloatingGeometry {
    x: Option<i32>,
    y: Option<i32>,
    logical_width: Option<f64>,
    logical_height: Option<f64>,
    count: Option<u8>,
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
    snap(&window, SnapCorner::Nearest).map_err(|_| "无法贴边")?;
    persist_geometry(&window);
    Ok(())
}

fn snap(window: &WebviewWindow, corner: SnapCorner) -> tauri::Result<()> {
    if let Some(monitor) = chosen_monitor(window)? {
        snap_on_monitor(window, &monitor, corner)?;
    }
    Ok(())
}

fn snap_on_monitor(
    window: &WebviewWindow,
    monitor: &tauri::Monitor,
    corner: SnapCorner,
) -> tauri::Result<()> {
    let pos = window.outer_position()?;
    let size = window.outer_size()?;
    let target = snap_target(
        Bounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
        work_area(monitor),
        (8.0 * monitor.scale_factor()).round() as u32,
        corner,
    );
    window.set_position(PhysicalPosition::new(target.x, target.y))?;
    recover_geometry(window)
}

fn snap_target(bounds: Bounds, area: Bounds, inset: u32, corner: SnapCorner) -> Bounds {
    // Fixed corners use the same inset and small-screen clamping as nearest.
    let (x, y) = match corner {
        SnapCorner::Nearest => return nearest_edge(bounds, area, inset),
        SnapCorner::TopLeft => (area.x, area.y),
        SnapCorner::TopRight => (area.x.saturating_add_unsigned(area.width), area.y),
        SnapCorner::BottomLeft => (area.x, area.y.saturating_add_unsigned(area.height)),
        SnapCorner::BottomRight => (
            area.x.saturating_add_unsigned(area.width),
            area.y.saturating_add_unsigned(area.height),
        ),
    };
    nearest_corner(Bounds { x, y, ..bounds }, area, inset)
}

fn snap_after_drag(window: &WebviewWindow) -> crate::storage::Result<()> {
    let display: DisplayPreferences = window.state::<Database>().with(|s| s.setting("display"))?;
    if let Some(corner) = display.auto_snap_corner() {
        snap(window, corner).map_err(|_| "无法贴边")?;
        persist_geometry(window);
    }
    Ok(())
}
#[tauri::command]
pub fn drag_window(window: WebviewWindow) -> crate::storage::Result<()> {
    if window.state::<Database>().installing() {
        return Err("正在安装更新".into());
    }
    let origin = auto_snap_enabled(&window)
        .then(|| window.outer_position().ok())
        .flatten();
    window.start_dragging().map_err(|_| "无法移动窗口")?;
    if let Some(position) = origin {
        watch_drag_end(&window, Some(position));
    }
    Ok(())
}

fn auto_snap_enabled(window: &WebviewWindow) -> bool {
    // Quick entry can move independently. Only the main window owns saved geometry.
    if window.label() != "main" {
        return false;
    }
    // Initial platform move events can precede registration of app state.
    window.try_state::<WindowRuntime>().is_some_and(|runtime| {
        runtime.auto_snap.load(Ordering::Acquire)
            && !runtime.settings_expanded.load(Ordering::Acquire)
            && !idle::is_collapsed(window)
    })
}

#[cfg(target_os = "macos")]
fn primary_button_down() -> bool {
    objc2_app_kit::NSEvent::pressedMouseButtons() & 1 != 0
}

#[cfg(target_os = "windows")]
fn primary_button_down() -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
        fn GetSystemMetrics(index: i32) -> i32;
    }
    // SAFETY: SM_SWAPBUTTON, VK_LBUTTON and VK_RBUTTON are scalar Win32 constants.
    unsafe { GetAsyncKeyState(if GetSystemMetrics(23) == 0 { 1 } else { 2 }) < 0 }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn primary_button_down() -> bool {
    false
}

// Native dragging may return before mouse-up, and the webview loses pointer
// capture. Only observe one active gesture, off the UI thread and with a cap.
fn watch_drag_end(window: &WebviewWindow, origin: Option<PhysicalPosition<i32>>) {
    let runtime = window.state::<WindowRuntime>();
    if runtime.watching_drag.swap(true, Ordering::AcqRel) {
        return;
    }
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(16)).await;
            if !auto_snap_enabled(&window) {
                break;
            }
            if !primary_button_down() {
                let target = window.clone();
                let _ = window.run_on_main_thread(move || {
                    if !auto_snap_enabled(&target)
                        || primary_button_down()
                        || !target.is_visible().unwrap_or(false)
                        || !target.outer_position().is_ok_and(|end| Some(end) != origin)
                    {
                        return;
                    }
                    if let Err(error) = snap_after_drag(&target) {
                        eprintln!("自动吸附失败：{error}");
                    }
                });
                break;
            }
        }
        window
            .state::<WindowRuntime>()
            .watching_drag
            .store(false, Ordering::Release);
    });
}

pub fn min_height(display: DisplayPreferences) -> f64 {
    match display.mode {
        // Reserve 90 points for the header, completed toggle and insets.
        ViewMode::Compact => (90.0 + 42.0 * f64::from(display.count.clamp(1, 3))).max(148.0),
        ViewMode::Edge => 148.0,
        _ => 340.0,
    }
}

impl FloatingGeometry {
    fn position(&self, origin: Option<PhysicalPosition<i32>>) -> Option<PhysicalPosition<i32>> {
        origin.or_else(|| Some(PhysicalPosition::new(self.x?, self.y?)))
    }

    fn size(&self, display: DisplayPreferences) -> LogicalSize<f64> {
        let natural = min_height(display);
        if display.mode == ViewMode::Edge {
            return LogicalSize::new(320.0, natural);
        }
        let width = self
            .logical_width
            .filter(|w| w.is_finite())
            .unwrap_or(320.0);
        let height = self
            .logical_height
            .filter(|h| h.is_finite())
            .filter(|&h| {
                match self.count {
                    Some(saved) => saved == display.count,
                    // Legacy frames have no count. Discard the old default (240)
                    // and stale full/settings frames (minimum height 340).
                    None => display.count == 3 && h != 240.0 && h < 340.0,
                }
            })
            .unwrap_or(natural);
        LogicalSize::new(width.clamp(320.0, 1920.0), height.clamp(natural, 1080.0))
    }
}

// Use the live frame for nearest-edge entry, not an old floating position
// that may have been saved on another monitor.
pub fn floating_origin(
    window: &WebviewWindow,
    from: ViewMode,
    display: DisplayPreferences,
) -> crate::storage::Result<Option<PhysicalPosition<i32>>> {
    if from == display.mode || geometry_key(display.mode).is_none() {
        return Ok(None);
    }
    if geometry_key(from).is_none() && display.auto_snap_corner() != Some(SnapCorner::Nearest) {
        return Ok(None);
    }
    if settings_expanded(window)
        && let Some(key) = geometry_key(from)
    {
        // Opening settings saved the floating frame before expanding it.
        return window
            .state::<Database>()
            .with(|s| Ok(s.setting::<FloatingGeometry>(key)?.position(None)));
    }
    window
        .outer_position()
        .map(Some)
        .map_err(|_| "无法读取悬浮位置".into())
}

pub fn restore_floating(
    window: &WebviewWindow,
    display: DisplayPreferences,
    origin: Option<PhysicalPosition<i32>>,
) -> tauri::Result<()> {
    let Some(key) = geometry_key(display.mode) else {
        return Ok(());
    };
    let saved = window
        .state::<Database>()
        .with(|s| s.setting::<FloatingGeometry>(key))
        .unwrap_or_default();
    // A fixed corner belongs to the source display, even if the previous
    // floating session was on a different monitor.
    if let Some(corner) = display.auto_snap_corner()
        && corner != SnapCorner::Nearest
        && let Some(monitor) = chosen_monitor(window)?
    {
        window.set_size(saved.size(display))?;
        return snap_on_monitor(window, &monitor, corner);
    }
    // AppKit can shift the top edge when resizing. Apply the final size
    // once, then anchor its top left before work-area and snap adjustments.
    window.set_size(saved.size(display))?;
    if let Some(position) = saved.position(origin) {
        window.set_position(position)?;
    }
    recover_geometry(window)?;
    if let Some(corner) = display.auto_snap_corner() {
        snap(window, corner)?;
    }
    Ok(())
}

pub fn recover_geometry(window: &WebviewWindow) -> tauri::Result<()> {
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
    if settings_expanded(window) || idle::is_collapsed(window) {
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
                count: (display.mode == ViewMode::Compact).then_some(display.count),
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
        if !idle::is_collapsed(&window)
            && let Err(error) = recover_geometry(&window)
        {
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
        // Windows also exposes a system title bar independent of drag_window.
        #[cfg(target_os = "windows")]
        WindowEvent::Moved(_) if auto_snap_enabled(&webview) && primary_button_down() => {
            watch_drag_end(&webview, None);
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearest_snaps_only_the_closest_edge() {
        let area = Bounds {
            x: -1440,
            y: 30,
            width: 1440,
            height: 900,
        };
        for (x, y, expected_x, expected_y) in [
            (-340, 270, -328, 270),
            (-480, 39, -480, 38),
            (-1430, 390, -1432, 390),
            (-680, 707, -680, 706),
            (-319, 33, -328, 33),
        ] {
            let start = Bounds {
                x,
                y,
                width: 320,
                height: 216,
            };
            let target = snap_target(start, area, 8, SnapCorner::Nearest);
            assert_eq!((target.x, target.y), (expected_x, expected_y));
        }
    }

    #[test]
    fn fixed_corners_use_work_area_even_when_window_started_in_opposite_corner() {
        let area = Bounds {
            x: -1920,
            y: 42,
            width: 1920,
            height: 1020,
        };
        let start = Bounds {
            x: -1830,
            y: 830,
            width: 480,
            height: 220,
        };
        for (corner, x, y) in [
            (SnapCorner::Nearest, -1830, 826),
            (SnapCorner::TopLeft, -1904, 58),
            (SnapCorner::TopRight, -496, 58),
            (SnapCorner::BottomLeft, -1904, 826),
            (SnapCorner::BottomRight, -496, 826),
        ] {
            assert_eq!(
                snap_target(start, area, 16, corner),
                Bounds { x, y, ..start }
            );
        }
    }

    fn compact(count: u8) -> DisplayPreferences {
        DisplayPreferences {
            mode: ViewMode::Compact,
            count,
            ..Default::default()
        }
    }

    #[test]
    fn floating_switch_uses_live_position_and_destination_size() {
        let saved = FloatingGeometry {
            x: Some(460),
            y: Some(266),
            logical_width: Some(418.0),
            logical_height: Some(318.0),
            count: Some(3),
        };
        let live = PhysicalPosition::new(-925, 388);
        assert_eq!(saved.position(Some(live)), Some(live));
        assert_eq!(
            saved.size(DisplayPreferences {
                mode: ViewMode::Edge,
                ..Default::default()
            }),
            LogicalSize::new(320.0, 148.0)
        );
        assert_eq!(saved.size(compact(3)), LogicalSize::new(418.0, 318.0));
        assert_eq!(saved.size(compact(1)), LogicalSize::new(418.0, 148.0));
        assert_eq!(saved.position(None), Some(PhysicalPosition::new(460, 266)));
        let first = FloatingGeometry::default();
        assert_eq!(first.position(Some(live)), Some(live));
        assert_eq!(first.position(None), None);
        for (count, height) in [(1, 148.0), (2, 174.0), (3, 216.0)] {
            assert_eq!(first.size(compact(count)), LogicalSize::new(320.0, height));
        }
    }

    #[test]
    fn compact_ignores_legacy_full_window_and_default_height() {
        let mut saved: FloatingGeometry =
            serde_json::from_str(r#"{"logicalWidth":360,"logicalHeight":460}"#).unwrap();
        assert_eq!(saved.size(compact(3)), LogicalSize::new(360.0, 216.0));
        saved.logical_height = Some(240.0);
        assert_eq!(saved.size(compact(3)).height, 216.0);
        saved.logical_height = Some(318.0);
        assert_eq!(saved.size(compact(3)).height, 318.0);
        saved.count = Some(3);
        saved.logical_height = Some(460.0);
        assert_eq!(saved.size(compact(3)).height, 460.0);
        assert_eq!(saved.size(compact(2)).height, 174.0);
    }
}
