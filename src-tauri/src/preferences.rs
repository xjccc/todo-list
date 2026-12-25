use crate::{Database, storage::Result};
use serde::{Deserialize, Serialize};
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, LogicalSize, Manager, State, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ViewMode {
    #[default]
    Full,
    Compact,
    Edge,
    Menu,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FocusMode {
    Today,
    #[default]
    Priority,
    Deadline,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Surface {
    #[default]
    System,
    Dense,
    Opaque,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct DisplayPreferences {
    pub mode: ViewMode,
    pub focus: FocusMode,
    pub count: u8,
    pub surface: Surface,
    pub theme: Theme,
    pub snap_edge: bool,
    pub marquee_titles: bool,
}
impl Default for DisplayPreferences {
    fn default() -> Self {
        Self {
            mode: ViewMode::Full,
            focus: FocusMode::Priority,
            count: 3,
            surface: Surface::System,
            theme: Theme::System,
            snap_edge: false,
            marquee_titles: true,
        }
    }
}
impl DisplayPreferences {
    fn changes_geometry(self, prior: Self) -> bool {
        self.mode != prior.mode
            || (self.mode == ViewMode::Compact && self.count != prior.count)
            || (matches!(self.mode, ViewMode::Compact | ViewMode::Edge)
                && self.snap_edge != prior.snap_edge)
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesState {
    pub display: DisplayPreferences,
    pub launch_at_login: Option<bool>,
    pub warning: Option<String>,
}
#[derive(Default)]
pub struct MenuIntent(pub AtomicBool);
#[derive(Default)]
pub struct ModeIntent(pub Mutex<Option<ViewMode>>);
#[tauri::command]
pub fn mode_intent(app: AppHandle) -> Option<ViewMode> {
    app.state::<ModeIntent>()
        .0
        .lock()
        .ok()
        .and_then(|mut value| value.take())
}
pub fn request_mode(app: &AppHandle, mode: ViewMode) {
    if let Ok(mut value) = app.state::<ModeIntent>().0.lock() {
        *value = Some(mode);
    }
}
#[derive(Default)]
pub struct StartupWarning(pub Mutex<Option<String>>);

fn current(app: &AppHandle) -> Option<bool> {
    app.autolaunch().is_enabled().ok()
}
#[tauri::command]
pub fn read_preferences(app: AppHandle, database: State<Database>) -> Result<PreferencesState> {
    Ok(PreferencesState {
        display: database.with(|s| s.setting("display"))?,
        launch_at_login: current(&app),
        warning: app
            .state::<StartupWarning>()
            .0
            .lock()
            .ok()
            .and_then(|warning| warning.clone()),
    })
}
#[tauri::command]
pub fn save_preferences(
    app: AppHandle,
    database: State<Database>,
    window: WebviewWindow,
    display: DisplayPreferences,
    launch_at_login: Option<bool>,
) -> Result<PreferencesState> {
    if !(1..=3).contains(&display.count) {
        return Err("悬浮窗可显示 1–3 项任务".into());
    }
    let prior: DisplayPreferences = database.with(|s| s.setting("display"))?;
    let origin = crate::window::floating_origin(&window, prior.mode, display.mode)?;
    let change_geometry = display.changes_geometry(prior);
    if change_geometry {
        crate::window::persist_geometry(&window);
    }
    let previous_launch = current(&app);
    let launch_changed = launch_at_login != previous_launch && launch_at_login.is_some();
    if launch_changed {
        if previous_launch.is_none() {
            return Err("无法读取开机启动状态，未更改设置".into());
        }
        change_launch(&app, launch_at_login.unwrap())?;
    }
    // Persist mode before applying native geometry. Explicit snapshots
    // preserve the previous mode and do not record in-between dimensions.
    if let Err(error) = database.with(|s| s.save_setting("display", &display)) {
        if launch_changed {
            let _ = change_launch(&app, previous_launch.unwrap());
        }
        return Err(error);
    }
    let expanded = crate::window::settings_expanded(&window);
    crate::window::set_settings_expanded(&window, false);
    let applied = if change_geometry || expanded {
        apply_mode_at(&window, display, origin)
    } else {
        Ok(())
    };
    let result = applied.and_then(|_| {
        if display.theme != prior.theme {
            apply_theme(&window, display.theme)?;
        }
        if display.mode == ViewMode::Menu {
            window.hide().map_err(|_| "无法隐藏窗口".into())
        } else {
            Ok(())
        }
    });
    if let Err(error) = result {
        let _ = database.with(|s| s.save_setting("display", &prior));
        let _ = apply_mode(&window, prior);
        let _ = apply_theme(&window, prior.theme);
        if expanded {
            let _ = settings_window(window.clone(), true);
        }
        if launch_changed {
            let _ = change_launch(&app, previous_launch.unwrap());
        }
        return Err(error);
    }
    if let Ok(mut warning) = app.state::<StartupWarning>().0.lock() {
        *warning = None;
    }
    // The independent quick-entry surface follows saved appearance even
    // when the main window stays in its current geometry.
    crate::shortcut::refresh_appearance(&app);
    Ok(PreferencesState {
        display,
        launch_at_login: current(&app),
        warning: None,
    })
}
#[tauri::command]
pub fn switch_display(
    app: AppHandle,
    database: State<Database>,
    window: WebviewWindow,
    display: DisplayPreferences,
) -> Result<PreferencesState> {
    // A quick window/sort action cannot change the separate system login item.
    save_preferences(app, database, window, display, None)
}
fn change_launch(app: &AppHandle, enabled: bool) -> Result<()> {
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    result.map_err(|_| "系统无法修改开机启动，请在系统设置中检查权限".into())
}
pub fn apply_theme(window: &WebviewWindow, theme: Theme) -> Result<()> {
    let native = match theme {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    };
    if window.label() == "main"
        && let Some(reminder) = window.app_handle().get_webview_window("reminder")
        && let Err(error) = reminder.set_theme(native)
    {
        eprintln!("提醒窗口主题更新失败：{error}");
    }
    window
        .set_theme(native)
        .map_err(|_| "无法应用窗口主题".into())
}

#[cfg(target_os = "macos")]
fn set_window_chrome(window: &WebviewWindow, floating: bool) -> Result<()> {
    // Transparent title bars still reserve a row above the webview. Restore
    // Overlay after decorations, which resets the native style mask.
    window
        .set_decorations(!floating)
        .map_err(|_| "无法切换窗口边框")?;
    if !floating {
        window
            .set_title_bar_style(tauri::TitleBarStyle::Overlay)
            .map_err(|_| "无法恢复窗口标题栏")?;
    }
    Ok(())
}

// The compact view is a real smaller native window, not merely hidden rows.
// Full dimensions remain in SQLite; compact resize events don't overwrite them.
pub fn apply_mode(window: &WebviewWindow, display: DisplayPreferences) -> Result<()> {
    apply_mode_at(window, display, None)
}

fn apply_mode_at(
    window: &WebviewWindow,
    display: DisplayPreferences,
    origin: Option<tauri::PhysicalPosition<i32>>,
) -> Result<()> {
    let mode = display.mode;
    crate::window::set_auto_snap(window, false);
    #[cfg(target_os = "macos")]
    window
        .app_handle()
        .set_dock_visibility(mode != ViewMode::Menu)
        .map_err(|_| "无法设置菜单栏模式")?;
    #[cfg(target_os = "windows")]
    window
        .set_skip_taskbar(mode == ViewMode::Menu)
        .map_err(|_| "无法设置托盘模式")?;
    let floating = matches!(mode, ViewMode::Compact | ViewMode::Edge);
    let db = window.state::<Database>();
    let saved = db.with(|s| s.window_settings())?;
    window
        .set_always_on_top(floating || saved.always_on_top)
        .map_err(|_| "无法恢复置顶设置")?;
    #[cfg(target_os = "macos")]
    set_window_chrome(window, floating)?;
    window
        .set_resizable(mode != ViewMode::Edge)
        .map_err(|_| "无法恢复窗口调整")?;
    let min_height = crate::window::min_height(display);
    window
        .set_min_size(Some(LogicalSize::new(320.0, min_height)))
        .map_err(|_| "无法设置窗口尺寸")?;
    if floating {
        crate::window::restore_floating(window, display, origin)
            .map_err(|_| "无法恢复悬浮位置或尺寸")?;
        crate::window::set_auto_snap(window, display.snap_edge);
    } else {
        if saved.width.is_none() || saved.height.is_none() {
            window
                .set_size(LogicalSize::new(360.0, 460.0))
                .map_err(|_| "无法恢复完整默认尺寸")?;
        }
        crate::window::restore(window, saved).map_err(|_| "无法恢复完整窗口")?;
    }
    Ok(())
}
#[tauri::command]
pub fn menu_intent(app: AppHandle) -> bool {
    app.state::<MenuIntent>().0.swap(false, Ordering::AcqRel)
}
pub fn request_settings(app: &AppHandle) {
    app.state::<MenuIntent>().0.store(true, Ordering::Release);
}
#[tauri::command]
pub fn settings_window(window: WebviewWindow, expanded: bool) -> Result<()> {
    let pref: DisplayPreferences = window.state::<Database>().with(|s| s.setting("display"))?;
    // Saving preferences already restores the target mode. A subsequent
    // close event must not reapply the target's old position.
    if !matches!(pref.mode, ViewMode::Compact | ViewMode::Edge)
        || expanded == crate::window::settings_expanded(&window)
    {
        return Ok(());
    }
    if expanded {
        crate::window::persist_geometry(&window);
        crate::window::set_settings_expanded(&window, true);
        #[cfg(target_os = "macos")]
        set_window_chrome(&window, false)?;
        window.set_resizable(true).map_err(|_| "无法显示完整设置")?;
        window
            .set_min_size(Some(LogicalSize::new(320.0, 340.0)))
            .map_err(|_| "无法显示完整设置")?;
        window
            .set_size(LogicalSize::new(360.0, 460.0))
            .and_then(|_| crate::window::recover_geometry(&window))
            .map_err(|_| "无法显示完整设置".to_owned())
    } else {
        crate::window::set_settings_expanded(&window, false);
        apply_mode(&window, pref)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_affected_modes_reapply_geometry_for_saved_options() {
        for mode in [
            ViewMode::Full,
            ViewMode::Menu,
            ViewMode::Compact,
            ViewMode::Edge,
        ] {
            let prior = DisplayPreferences {
                mode,
                ..Default::default()
            };
            let count = DisplayPreferences { count: 1, ..prior };
            let snap = DisplayPreferences {
                snap_edge: true,
                ..prior
            };
            let sort = DisplayPreferences {
                focus: FocusMode::Deadline,
                ..prior
            };
            assert_eq!(count.changes_geometry(prior), mode == ViewMode::Compact);
            assert_eq!(
                snap.changes_geometry(prior),
                matches!(mode, ViewMode::Compact | ViewMode::Edge)
            );
            assert!(!sort.changes_geometry(prior));
        }
    }
}
