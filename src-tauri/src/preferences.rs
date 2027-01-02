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
    Upcoming,
    Highlights,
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
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SnapCorner {
    #[default]
    Nearest,
    TopRight,
    TopLeft,
    BottomRight,
    BottomLeft,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct DisplayPreferences {
    pub mode: ViewMode,
    pub hide_dock: bool,
    pub focus: FocusMode,
    pub count: u8,
    pub surface: Surface,
    pub theme: Theme,
    pub snap_edge: bool,
    pub snap_corner: SnapCorner,
    pub marquee_titles: bool,
    pub auto_hide: bool,
    pub hide_delay: u16,
    pub idle_opacity: u8,
    pub hover_expand: bool,
}
impl Default for DisplayPreferences {
    fn default() -> Self {
        Self {
            mode: ViewMode::Full,
            hide_dock: cfg!(target_os = "macos"),
            focus: FocusMode::Upcoming,
            count: 3,
            surface: Surface::System,
            theme: Theme::System,
            snap_edge: false,
            snap_corner: SnapCorner::Nearest,
            marquee_titles: true,
            auto_hide: false,
            hide_delay: 1000,
            idle_opacity: 100,
            hover_expand: true,
        }
    }
}
impl DisplayPreferences {
    // Older macOS installs stored Dock visibility as a fourth window mode.
    pub fn for_platform(mut self) -> Self {
        if cfg!(target_os = "macos") && self.mode == ViewMode::Menu {
            self.mode = ViewMode::Full;
            self.hide_dock = true;
        }
        self
    }

    pub fn auto_snap_corner(self) -> Option<SnapCorner> {
        (self.snap_edge && matches!(self.mode, ViewMode::Compact | ViewMode::Edge))
            .then_some(self.snap_corner)
    }

    fn changes_geometry(self, prior: Self) -> bool {
        self.mode != prior.mode
            || (self.mode == ViewMode::Compact && self.count != prior.count)
            || self.auto_snap_corner() != prior.auto_snap_corner()
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesState {
    pub display: DisplayPreferences,
    pub launch_at_login: Option<bool>,
    pub warning: Option<String>,
}
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TrayAction {
    Show,
    Settings,
    Connections,
    Automation { command: String },
    Mode { mode: ViewMode },
}

#[derive(Default)]
pub struct MenuIntent {
    tray: Mutex<Option<TrayAction>>,
    connections: AtomicBool,
    automation: Mutex<Option<String>>,
}

impl MenuIntent {
    pub fn request(&self, action: TrayAction) {
        if matches!(action, TrayAction::Connections) {
            self.connections.store(true, Ordering::Release);
        } else if let Ok(mut pending) = self.tray.lock() {
            *pending = Some(action);
        }
    }

    // Only the quick window's hide lease can produce a draft. A separate
    // slot keeps a subsequent tray selection from replacing typed content.
    pub fn check_command(&self, command: &str) -> Result<()> {
        let name = command.split_once(' ').map_or(command, |(name, _)| name);
        if !matches!(
            name,
            "/周报" | "/云效" | "/填表" | "/整理" | "/监控" | "/后台" | "/浏览器" | "/自定义"
        ) || command.chars().count() > 2000
            || command.chars().any(char::is_control)
        {
            return Err("请核对指令和参数，最多 2000 字".into());
        }
        if self
            .automation
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
        {
            return Err("上条指令仍在等待，请先完成主窗口的操作".into());
        }
        Ok(())
    }

    pub fn send_command(&self, command: String) {
        *self.automation.lock().unwrap_or_else(|e| e.into_inner()) = Some(command);
    }

    // An open execution center can handle a connection request without
    // consuming a tray action that must wait for the dialog to close.
    fn take(&self, connections_only: bool) -> Option<TrayAction> {
        if self.connections.swap(false, Ordering::AcqRel) {
            return Some(TrayAction::Connections);
        }
        if connections_only {
            return None;
        }
        if let Some(command) = self.automation.lock().ok()?.take() {
            return Some(TrayAction::Automation { command });
        }
        self.tray.lock().ok()?.take()
    }
}

#[tauri::command]
pub fn menu_intent(
    intent: State<MenuIntent>,
    connections_only: Option<bool>,
) -> Option<TrayAction> {
    intent.take(connections_only.unwrap_or_default())
}
#[derive(Default)]
pub struct StartupWarning(pub Mutex<Option<String>>);

fn current(app: &AppHandle) -> Option<bool> {
    app.autolaunch().is_enabled().ok()
}
#[tauri::command]
pub fn read_preferences(app: AppHandle, database: State<Database>) -> Result<PreferencesState> {
    Ok(PreferencesState {
        display: database
            .with(|s| s.setting::<DisplayPreferences>("display"))?
            .for_platform(),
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
    if !matches!(display.hide_delay, 500 | 1000 | 2000 | 5000)
        || !(40..=100).contains(&display.idle_opacity)
    {
        return Err("请检查收起延迟和闲置透明度".into());
    }
    crate::window::expand_if_collapsed(&window)?;
    let display = display.for_platform();
    let prior = database
        .with(|s| s.setting::<DisplayPreferences>("display"))?
        .for_platform();
    let origin = crate::window::floating_origin(&window, prior.mode, display)?;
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
        #[cfg(target_os = "macos")]
        if display.hide_dock != prior.hide_dock {
            apply_dock_visibility(&app, display.hide_dock)?;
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
    app.state::<crate::ModeChecks>().sync(display.mode);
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
#[cfg(target_os = "macos")]
pub fn apply_dock_visibility(app: &AppHandle, hidden: bool) -> Result<()> {
    app.set_dock_visibility(!hidden)
        .map_err(|_| "无法设置 Dock 图标显示状态".into())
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
pub(crate) fn set_window_chrome(window: &WebviewWindow, floating: bool) -> Result<()> {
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
    crate::window::set_main_resizable(window, mode != ViewMode::Edge)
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
pub fn settings_window(window: WebviewWindow, expanded: bool) -> Result<()> {
    crate::window::expand_if_collapsed(&window)?;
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
        crate::window::set_main_resizable(&window, true).map_err(|_| "无法显示完整设置")?;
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
    fn slash_drafts_wait_for_the_editor_and_never_replace_another_intent() {
        let intent = MenuIntent::default();
        for invalid in [
            "/云效/目录",
            "打开",
            "/整理 内容\n别的",
            "/其他",
            "/自定义\u{0}",
        ] {
            assert!(intent.check_command(invalid).is_err());
        }
        assert!(
            intent
                .check_command(&format!("/整理 {}", "中".repeat(1997)))
                .is_err()
        );
        assert!(
            intent
                .check_command("/浏览器 https://example.org 读取网页")
                .is_ok()
        );
        let text = "/后台 在「日历」检查「日程」";
        assert!(intent.check_command(text).is_ok());
        intent.send_command(text.into());
        intent.request(TrayAction::Settings);
        assert!(intent.take(true).is_none());
        assert!(intent.check_command("/周报").is_err());
        assert!(
            matches!(intent.take(false), Some(TrayAction::Automation { command }) if command == text)
        );
        assert!(matches!(intent.take(false), Some(TrayAction::Settings)));
        assert!(intent.check_command("/周报").is_ok());
        assert!(intent.take(false).is_none());
    }

    #[test]
    fn quick_connection_request_does_not_replace_or_consume_tray_navigation() {
        let intent = MenuIntent::default();
        intent.request(TrayAction::Settings);
        intent.request(TrayAction::Connections);
        intent.request(TrayAction::Connections);
        assert!(matches!(intent.take(true), Some(TrayAction::Connections)));
        assert!(intent.take(true).is_none());
        assert!(matches!(intent.take(false), Some(TrayAction::Settings)));
        assert!(intent.take(false).is_none());
    }

    #[test]
    fn dock_defaults_to_hidden_on_macos_and_respects_saved_choices() {
        let store = crate::storage::Store::open(std::path::Path::new(":memory:")).unwrap();
        let read = || {
            store
                .setting::<DisplayPreferences>("display")
                .unwrap()
                .for_platform()
        };
        assert_eq!(read().hide_dock, cfg!(target_os = "macos"));
        store
            .save_setting("display", &serde_json::json!({"mode":"compact"}))
            .unwrap();
        assert_eq!(read().hide_dock, cfg!(target_os = "macos"));
        assert_eq!(read().mode, ViewMode::Compact);
        for hidden in [false, true] {
            let mut display = read();
            display.hide_dock = hidden;
            store.save_setting("display", &display).unwrap();
            assert_eq!(read().hide_dock, hidden);
        }
    }

    #[test]
    fn dock_visibility_is_independent_of_window_geometry() {
        let old: DisplayPreferences = serde_json::from_str(r#"{"mode":"menu","count":2}"#).unwrap();
        let migrated = old.for_platform();
        assert_eq!(migrated.count, 2);
        if cfg!(target_os = "macos") {
            assert_eq!(migrated.mode, ViewMode::Full);
            assert!(migrated.hide_dock);
        } else {
            assert_eq!(migrated.mode, ViewMode::Menu);
        }
        for mode in [ViewMode::Full, ViewMode::Compact, ViewMode::Edge] {
            let before = DisplayPreferences {
                mode,
                hide_dock: false,
                ..Default::default()
            };
            let after = DisplayPreferences {
                hide_dock: true,
                ..before
            };
            assert!(!after.changes_geometry(before));
            let saved = serde_json::to_value(after).unwrap();
            assert_eq!(saved["hideDock"], true);
            let restored: DisplayPreferences = serde_json::from_value(saved).unwrap();
            assert_eq!(restored.for_platform().mode, mode);
            assert!(restored.for_platform().hide_dock);
        }
    }

    #[test]
    fn snap_corner_accepts_old_preferences_and_validates_new_values() {
        let old: DisplayPreferences =
            serde_json::from_str(r#"{"mode":"compact","snapEdge":true}"#).unwrap();
        assert_eq!(old.auto_snap_corner(), Some(SnapCorner::Nearest));
        assert!(!old.auto_hide);
        assert_eq!(old.hide_delay, 1000);
        assert_eq!(old.idle_opacity, 100);
        assert!(old.hover_expand);
        for (value, corner) in [
            ("nearest", SnapCorner::Nearest),
            ("topRight", SnapCorner::TopRight),
            ("topLeft", SnapCorner::TopLeft),
            ("bottomRight", SnapCorner::BottomRight),
            ("bottomLeft", SnapCorner::BottomLeft),
        ] {
            let display: DisplayPreferences =
                serde_json::from_value(serde_json::json!({"snapCorner": value})).unwrap();
            assert_eq!(display.snap_corner, corner);
            assert_eq!(serde_json::to_value(display).unwrap()["snapCorner"], value);
        }
        assert!(serde_json::from_str::<DisplayPreferences>(r#"{"snapCorner":"center"}"#).is_err());
    }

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
            let fixed = DisplayPreferences {
                snap_corner: SnapCorner::TopRight,
                ..snap
            };
            let disabled = DisplayPreferences {
                snap_edge: false,
                ..fixed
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
            assert_eq!(
                fixed.changes_geometry(snap),
                matches!(mode, ViewMode::Compact | ViewMode::Edge)
            );
            assert!(!disabled.changes_geometry(prior));
            assert!(!sort.changes_geometry(prior));
        }
    }
}
