#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod appearance;
mod assistant;
mod assistant_contract;
mod automation;
mod automation_ai;
mod automation_language;
mod automation_plan;
mod automation_worker;
mod browser;
mod browser_extension;
mod browser_tasks;
mod database;
mod desktop_actions;
mod effect;
mod feishu;
mod geometry;
mod integrations;
mod link_preview;
mod local_tool;
mod plugins;
mod preferences;
mod quick_entry_gate;
mod reminders;
mod session;
mod shortcut;
mod shortcut_policy;
mod storage;
mod update_contract;
mod updater;
mod window;

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
};
use storage::{Backup, Mutation, Result, SnapshotInfo, Task};
use tauri::{
    AppHandle, Manager, State, WebviewWindow,
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_dialog::DialogExt;

use database::Database;
use preferences::{TrayAction, ViewMode};

struct ModeChecks([(ViewMode, CheckMenuItem<tauri::Wry>); 3]);

impl ModeChecks {
    fn sync(&self, active: ViewMode) {
        for (mode, item) in &self.0 {
            if let Err(error) = item.set_checked(*mode == active) {
                eprintln!("更新窗口模式对勾失败：{error}");
            }
        }
    }
}

#[tauri::command]
fn window_material(app: AppHandle) -> appearance::WindowMaterial {
    app.try_state::<appearance::WindowMaterial>()
        .map(|material| *material)
        .unwrap_or(appearance::WindowMaterial::Opaque)
}

#[tauri::command]
fn list_tasks(database: State<Database>) -> Result<Vec<Task>> {
    database.with(|store| store.tasks())
}

#[tauri::command]
fn read_snoozes(database: State<Database>) -> Result<std::collections::HashMap<String, String>> {
    database.with(|store| store.snoozes())
}

#[tauri::command]
fn mutate_tasks(
    database: State<Database>,
    operation_id: String,
    day: String,
    operation: Mutation,
) -> Result<Vec<Task>> {
    database.with(|store| store.apply(&operation_id, &day, &operation))
}

#[tauri::command]
fn read_pin(window: WebviewWindow) -> Result<bool> {
    window
        .is_always_on_top()
        .map_err(|error| format!("读取置顶状态失败：{error}"))
}

#[tauri::command]
fn set_pin(database: State<Database>, window: WebviewWindow, pinned: bool) -> Result<bool> {
    let prior = read_pin(window.clone())?;
    window
        .set_always_on_top(pinned)
        .map_err(|error| format!("置顶设置失败：{error}"))?;
    if let Err(error) = database.with(|store| {
        let mut settings = store.window_settings()?;
        settings.always_on_top = pinned;
        store.save_window_settings(settings)
    }) {
        let _ = window.set_always_on_top(prior);
        return Err(error);
    }
    Ok(pinned)
}

#[tauri::command]
fn list_snapshots(database: State<Database>) -> Result<Vec<SnapshotInfo>> {
    database.with(|store| store.snapshots())
}

#[tauri::command]
fn read_snapshot(database: State<Database>, id: i64) -> Result<Backup> {
    database.with(|store| store.snapshot(id))
}

#[tauri::command]
async fn pick_backup(app: AppHandle) -> Result<Option<Backup>> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("待办清单备份", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|error| format!("无法读取该文件：{error}"))?;
    let file = File::open(path).map_err(|error| format!("无法打开备份：{error}"))?;
    let mut bytes = Vec::new();
    file.take(10 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取备份失败：{error}"))?;
    Backup::decode(&bytes).map(Some)
}

#[tauri::command]
async fn export_backup(app: AppHandle) -> Result<bool> {
    let content = app
        .state::<Database>()
        .with(|store| store.backup()?.encode())?;
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("待办清单备份", &["json"])
        .set_file_name("todo-backup.json")
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file
        .into_path()
        .map_err(|error| format!("无法访问所选位置：{error}"))?;
    // A failed export must never truncate an earlier backup.
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| format!("导出失败，请选择不存在的文件名：{error}"))?;
    if let Err(error) = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(format!("导出失败：{error}"));
    }
    Ok(true)
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Err(error) = window::show(app) {
                eprintln!("显示窗口失败：{error}");
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(shortcut::ShortcutRuntime::default())
        .manage(preferences::MenuIntent::default())
        .manage(window::WindowRuntime::default())
        .manage(preferences::StartupWarning::default())
        .manage(assistant::Requests::default())
        .manage(effect::Playback::default())
        .setup(|app| {
            if let Ok(resources) = app.path().resource_dir() {
                desktop_actions::init(resources.join("agent-desktop"));
            }
            shortcut::initialize(app.handle());
            let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "显示待办清单", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let full = CheckMenuItem::with_id(app, "full", "完整清单", true, false, None::<&str>)?;
            let compact =
                CheckMenuItem::with_id(app, "compact", "专注悬浮窗", true, false, None::<&str>)?;
            let edge = CheckMenuItem::with_id(app, "edge", "单项贴条", true, false, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &full, &compact, &edge, &settings, &quit])?;
            app.manage(ModeChecks([
                (ViewMode::Full, full),
                (ViewMode::Compact, compact),
                (ViewMode::Edge, edge),
            ]));
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("待办清单")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" | "settings" | "full" | "compact" | "edge" => {
                        let action = match event.id().as_ref() {
                            "show" => TrayAction::Show,
                            "settings" => TrayAction::Settings,
                            id => {
                                // Native check items toggle before the webview can
                                // ask whether to discard unsaved changes.
                                if let Ok(display) = app.state::<Database>().with(|s| {
                                    s.setting::<preferences::DisplayPreferences>("display")
                                }) {
                                    app.state::<ModeChecks>().sync(display.mode);
                                }
                                let mode = match id {
                                    "compact" => ViewMode::Compact,
                                    "edge" => ViewMode::Edge,
                                    _ => ViewMode::Full,
                                };
                                TrayAction::Mode { mode }
                            }
                        };
                        if !app.state::<Database>().installing() {
                            app.state::<preferences::MenuIntent>().request(action);
                        }
                        if let Err(error) = window::show(app) {
                            eprintln!("显示窗口失败：{error}");
                        }
                    }
                    "quit" => {
                        if app.state::<Database>().installing() {
                            return;
                        }
                        if let Some(window) = app.get_webview_window("main") {
                            window::persist_geometry(&window);
                        }
                        app.exit(0);
                    }
                    _ => {}
                });
            #[cfg(target_os = "macos")]
            {
                // The tray scales 44 px to 22 pt. Padding leaves an 18 pt mark
                // that AppKit tints for the current menu bar appearance.
                tray = tray.icon_templated(tauri::include_image!("icons/menu-bar.png"));
            }
            #[cfg(not(target_os = "macos"))]
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            let tray = tray.build(app)?;
            // Native APIs are called once on the setup/main thread, before
            // showing the window. Errors leave the Vue surface opaque.
            let material = app
                .get_webview_window("main")
                .as_ref()
                .map(appearance::apply)
                .unwrap_or(appearance::WindowMaterial::Opaque);
            app.manage(material);
            let quick_material = app
                .get_webview_window("quick-entry")
                .as_ref()
                .map(appearance::apply)
                .unwrap_or(appearance::WindowMaterial::Opaque);
            app.manage(appearance::QuickMaterial(quick_material));
            let reminder_material = app
                .get_webview_window("reminder")
                .as_ref()
                .map(appearance::apply)
                .unwrap_or(appearance::WindowMaterial::Opaque);
            app.manage(appearance::ReminderMaterial(reminder_material));
            reminders::start(app.handle());
            automation::start(app.handle(), tray);
            if let Some(main) = app.get_webview_window("main") {
                if let Ok(settings) = app
                    .state::<Database>()
                    .with(|store| store.window_settings())
                {
                    if let Err(error) = window::restore(&main, settings) {
                        eprintln!("恢复窗口失败：{error}");
                    }
                }
                let stored: preferences::DisplayPreferences = app
                    .state::<Database>()
                    .with(|s| s.setting("display"))
                    .unwrap_or_default();
                let mut display = stored.for_platform();
                if display.mode != stored.mode {
                    app.state::<Database>()
                        .with(|s| s.save_setting("display", &display))?;
                }
                #[cfg(target_os = "macos")]
                if display.hide_dock {
                    if let Err(error) = preferences::apply_dock_visibility(app.handle(), true) {
                        eprintln!("{error}");
                        if let Ok(mut warning) = app.state::<preferences::StartupWarning>().0.lock()
                        {
                            *warning = Some(error);
                        }
                    }
                }
                if let Err(error) = preferences::apply_theme(&main, display.theme) {
                    eprintln!("恢复窗口主题失败：{error}");
                }
                if display.mode != preferences::ViewMode::Full {
                    if let Err(error) = preferences::apply_mode(&main, display) {
                        let text = format!("系统窗口模式暂不可用，已恢复完整清单：{error}");
                        eprintln!("{text}");
                        if let Ok(mut warning) = app.state::<preferences::StartupWarning>().0.lock()
                        {
                            *warning = Some(text);
                        }
                        display.mode = preferences::ViewMode::Full;
                        let _ = app
                            .state::<Database>()
                            .with(|s| s.save_setting("display", &display));
                        let _ = preferences::apply_mode(&main, display);
                    }
                }
                app.state::<ModeChecks>().sync(display.mode);
                if display.mode != preferences::ViewMode::Menu {
                    main.show()?;
                    main.set_focus()?;
                }
            }
            shortcut::refresh_appearance(app.handle());
            shortcut::restore_on_startup(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            window::handle_event(window, event);
            shortcut::handle_event(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            window_material,
            list_tasks,
            read_snoozes,
            mutate_tasks,
            read_pin,
            set_pin,
            list_snapshots,
            read_snapshot,
            pick_backup,
            export_backup,
            preferences::read_preferences,
            preferences::save_preferences,
            preferences::switch_display,
            preferences::menu_intent,
            window::snap_window,
            window::idle::set_window_collapsed,
            window::drag_window,
            preferences::settings_window,
            assistant::read_smart_prefs,
            assistant::recognize_entry,
            assistant::read_smart_settings,
            assistant::save_smart_settings,
            assistant::read_ai_settings,
            assistant::save_ai_settings,
            assistant::add_ai_profile,
            assistant::switch_ai_profile,
            assistant::delete_ai_profile,
            assistant::save_ai_key,
            assistant::clear_ai_key,
            automation::automation_list,
            automation::automation_pending,
            automation::automation_results,
            automation::automation_history_preview,
            automation::automation_history_delete,
            automation::automation_resume,
            automation::automation_login,
            automation::automation_save,
            automation::automation_delete,
            automation::automation_start,
            automation::automation_recheck,
            automation::automation_decide,
            automation::automation_unlink_bug,
            assistant::automation_propose,
            assistant::automation_image_support,
            automation::automation_plugins,
            automation::automation_set_plugins,
            automation::automation_parse,
            automation::session_candidates,
            automation::desktop_permission,
            automation::request_desktop_permission,
            automation::desktop_info,
            automation::desktop_targets,
            automation::desktop_preflight,
            browser_extension::references::browser_reference_take,
            assistant::browser_suggest,
            browser_extension::browser_extension_status,
            browser_extension::browser_extension_prepare,
            browser_extension::browser_extension_open,
            browser_extension::browser_extension_disconnect,
            browser_tasks::browser_task_status,
            browser_tasks::browser_task_cancel,
            integrations::integration_profile,
            integrations::integration_save,
            integrations::integration_search,
            assistant::generate_ai,
            assistant::generate_reminder_effect,
            effect::preview_effect,
            effect::play_due_effect,
            effect::effect_current,
            effect::effect_finished,
            effect::effect_cue,
            reminders::focus_reminder,
            reminders::reminder_center,
            reminders::save_quiet_hours,
            reminders::answer_center,
            reminders::reminder_check,
            reminders::read_reminders,
            reminders::set_reminders,
            reminders::reminder_current,
            reminders::reminder_dismiss,
            updater::update_status,
            updater::set_auto_check,
            updater::check_update,
            updater::download_update,
            updater::cancel_update,
            updater::install_update,
            shortcut::shortcut_status,
            shortcut::save_shortcut,
            shortcut::show_quick_entry,
            shortcut::hide_quick_entry,
            link_preview::quick_link_preview,
            shortcut::quick_check_chrome,
            shortcut::quick_listen_links,
            shortcut::quick_open_automation_settings,
            link_preview::open_task_link,
            shortcut::quick_entry_submit,
            shortcut::read_paste_worklog,
            shortcut::set_paste_worklog,
            shortcut::main_yunxiao_preview,
            shortcut::main_yunxiao_start,
            shortcut::quick_yunxiao_preview,
            shortcut::quick_yunxiao_start,
            shortcut::quick_entry_search,
            shortcut::quick_entry_edit,
            shortcut::quick_entry_expand,
            shortcut::quick_entry_appearance,
            shortcut::quick_entry_revision
        ])
        .build(tauri::generate_context!())
        .expect("无法启动待办清单");

    // Tauri creates configured windows before setup. WebView2 can dispatch IPC
    // from the first window while the remaining windows are still being built.
    let data_directory = app.path().app_data_dir().expect("无法定位待办清单数据目录");
    app.manage(browser_extension::Connections::new(
        app.path()
            .app_local_data_dir()
            .unwrap_or_else(|_| data_directory.clone()),
    ));
    app.manage(browser_tasks::Tasks::new(
        app.state::<browser_extension::Connections>()
            .inner()
            .clone(),
    ));
    app.manage(Database::new(data_directory.join("tasks.sqlite3")));
    app.manage(updater::Updates::new(app.handle()));
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            desktop_actions::clear_window_state();
        }
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = &event
        {
            if app.state::<Database>().installing() {
                api.prevent_exit();
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                window::persist_geometry(&window);
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            if let Err(error) = window::show(app) {
                eprintln!("显示窗口失败：{error}");
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
