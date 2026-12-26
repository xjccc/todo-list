//! Register only a user-approved fixed modifier combination on macOS/Windows.
use crate::{
    Database, appearance,
    preferences::{self, DisplayPreferences, Surface, Theme},
    quick_entry_gate::QuickEntryGate,
    shortcut_policy::{Registration, ShortcutConfig, ShortcutPolicy, accelerator},
    storage::{
        Mutation, NewTask, QUICK_EDIT_CONFLICT, QUICK_EDIT_INVALID_DATE, QUICK_EDIT_INVALID_TIME,
        QUICK_EDIT_INVALID_TITLE, Result, Task,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

const SETTING: &str = "quick_entry_shortcut";
const WINDOW: &str = "quick-entry";
const MAIN: &str = "main";

#[derive(Default)]
pub struct ShortcutRuntime {
    pub(crate) gate: Arc<QuickEntryGate>,
    policy: Mutex<ShortcutPolicy>,
    available: AtomicBool,
    window_warning: Mutex<Option<String>>,
    active_id: AtomicU32,
    pressed: AtomicBool,
    revision: AtomicU32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub supported: bool,
    pub modifier: &'static str,
    pub config: ShortcutConfig,
    pub active: bool,
    pub warning: Option<String>,
}

struct NativeRegistration<'a>(&'a AppHandle);
impl Registration for NativeRegistration<'_> {
    fn register(&mut self, key: &str) -> Result<()> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            self.0
                .global_shortcut()
                .register(accelerator(key).as_str())
                .map_err(|_| "系统无法登记快捷键，可能已被占用。原设置保留。".into())
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (self.0, key);
            Err("当前系统不支持全局快捷键".into())
        }
    }
    fn unregister(&mut self, key: &str) -> Result<()> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            self.0
                .global_shortcut()
                .unregister(accelerator(key).as_str())
                .map_err(|_| "系统无法注销快捷键".into())
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (self.0, key);
            Err("当前系统不支持全局快捷键".into())
        }
    }
}
impl ShortcutRuntime {
    fn status(&self) -> Result<ShortcutStatus> {
        let policy = self.policy.lock().map_err(|_| "快捷键状态暂不可用")?;
        Ok(ShortcutStatus {
            supported: self.available.load(Ordering::Acquire),
            modifier: if cfg!(target_os = "macos") {
                "⌘ + Shift"
            } else {
                "Ctrl + Shift"
            },
            config: policy.config.clone(),
            active: policy.active.is_some(),
            warning: policy.warning.clone().or_else(|| {
                self.window_warning
                    .lock()
                    .ok()
                    .and_then(|warning| warning.clone())
            }),
        })
    }
    fn publish_active(&self, policy: &ShortcutPolicy) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            use tauri_plugin_global_shortcut::Shortcut;
            let id = policy
                .active
                .as_ref()
                .and_then(|key| accelerator(key).parse::<Shortcut>().ok())
                .map(|shortcut| shortcut.id())
                .unwrap_or(0);
            self.active_id.store(id, Ordering::Release);
        }
        self.pressed.store(false, Ordering::Release);
    }
}
fn only(window: &WebviewWindow, label: &str) -> Result<()> {
    if window.label() == label {
        Ok(())
    } else {
        Err("此窗口不允许该操作".into())
    }
}
#[tauri::command]
pub async fn shortcut_status(app: AppHandle, window: WebviewWindow) -> Result<ShortcutStatus> {
    only(&window, MAIN)?;
    app.state::<ShortcutRuntime>().status()
}

/// Plugin register/unregister dispatch to the UI thread and wait for it;
/// perform these operations in an asynchronous command, never from a
/// synchronous window event handler.
#[tauri::command]
pub async fn save_shortcut(
    app: AppHandle,
    window: WebviewWindow,
    enabled: bool,
    key: String,
) -> Result<ShortcutStatus> {
    only(&window, MAIN)?;
    let runtime = app.state::<ShortcutRuntime>();
    if enabled && !runtime.available.load(Ordering::Acquire) {
        return Err("当前系统不支持全局快捷键".into());
    }
    {
        let mut policy = runtime.policy.lock().map_err(|_| "快捷键状态暂不可用")?;
        runtime.active_id.store(0, Ordering::Release);
        let result = policy.change(
            ShortcutConfig { enabled, key },
            &mut NativeRegistration(&app),
            |config| {
                app.state::<Database>()
                    .with(|store| store.save_setting(SETTING, config))
            },
        );
        runtime.publish_active(&policy);
        result?;
    }
    runtime.status()
}

/// Initialize the optional plugin on the setup/main thread without allowing
/// an unavailable native hotkey manager to abort the offline todo app.
pub fn initialize(app: &AppHandle) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let runtime = app.state::<ShortcutRuntime>();
        match app.plugin(plugin()) {
            Ok(()) => runtime.available.store(true, Ordering::Release),
            Err(error) => {
                if let Ok(mut policy) = runtime.policy.lock() {
                    policy.warning = Some(format!("系统快捷键不可用：{error}"));
                }
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = app;
}

/// Setup starts on the native main thread. Restore after it yields to the
/// event loop; never block the UI while registration dispatches back to it.
pub fn restore_on_startup(app: AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<ShortcutRuntime>();
        let Ok(mut policy) = runtime.policy.lock() else {
            return;
        };
        match app
            .state::<Database>()
            .with(|store| store.setting::<ShortcutConfig>(SETTING))
        {
            Ok(config) => {
                policy.config = config.clone();
                if config.enabled && runtime.available.load(Ordering::Acquire) {
                    if let Err(error) =
                        policy.change(config, &mut NativeRegistration(&app), |_| Ok(()))
                    {
                        policy.warning = Some(error);
                    }
                }
                runtime.publish_active(&policy);
            }
            Err(error) => policy.warning = Some(format!("读取快捷键设置失败：{error}")),
        }
    });
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_global_shortcut::{Builder, ShortcutState};
    Builder::new()
        .with_handler(|app, shortcut, event| {
            let runtime = app.state::<ShortcutRuntime>();
            if runtime.active_id.load(Ordering::Acquire) != shortcut.id() {
                return;
            }
            if event.state == ShortcutState::Released {
                runtime.pressed.store(false, Ordering::Release);
                return;
            }
            if runtime.pressed.swap(true, Ordering::AcqRel) {
                return;
            }
            let Some(quick) = app.get_webview_window(WINDOW) else {
                return;
            };
            // The installer and quick-entry lifecycle reserve the same gate.
            // Even an empty visible editor can receive new input immediately.
            let Some(showing) = runtime.gate.begin_show() else {
                return;
            };
            let shown = quick.show();
            let visible = shown.is_ok() || !matches!(quick.is_visible(), Ok(false));
            let result = shown.and_then(|_| quick.set_focus());
            if visible {
                showing.shown();
            }
            // A definite failed show restores the original reservation (which
            // may represent a hidden uncertain receipt), not an unconditional idle.
            if let Ok(mut warning) = runtime.window_warning.lock() {
                *warning = result
                    .as_ref()
                    .err()
                    .map(|_| "系统未能显示或聚焦快速输入窗，请检查系统窗口权限。".into());
            }
            if let Err(error) = result {
                eprintln!("快速输入窗口显示失败：{error}");
                return;
            }
            // Window focus listener also covers first paint; this event refocuses
            // the input if the quick-entry window was already visible.
            let _ = quick.emit_to(WINDOW, "quick-entry-focus", ());
        })
        .build()
}

pub fn handle_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() == WINDOW {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            // Vue guards pending writes and preserves an uncertain receipt.
            let _ = window.emit_to(WINDOW, "quick-entry-close-requested", ());
        }
    }
}

/// A narrow, non-sensitive presentation contract for the independent window.
/// It exposes no task, AI, account, or arbitrary preference read access.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAppearance {
    material: appearance::WindowMaterial,
    theme: Theme,
    surface: Surface,
    reminders_enabled: bool,
}

#[tauri::command]
pub fn quick_entry_appearance(app: AppHandle, window: WebviewWindow) -> Result<QuickAppearance> {
    only(&window, WINDOW)?;
    let (display, reminders_enabled) = app.state::<Database>().with(|store| {
        Ok((
            store.setting::<DisplayPreferences>("display")?,
            crate::reminders::reminders_enabled(store)?,
        ))
    })?;
    let material = app
        .try_state::<appearance::QuickMaterial>()
        .map(|material| material.0)
        .unwrap_or(appearance::WindowMaterial::Opaque);
    Ok(QuickAppearance {
        material,
        theme: display.theme,
        surface: display.surface,
        reminders_enabled,
    })
}

/// Keep OS appearance in sync while the quick window is hidden or open.
/// A failed OS theme update is reported but never blocks saving local tasks.
/// The webview reads its own presentation contract again after every focus.
pub fn refresh_appearance(app: &AppHandle) {
    if let Some(quick) = app.get_webview_window(WINDOW) {
        match app
            .state::<Database>()
            .with(|store| store.setting::<DisplayPreferences>("display"))
        {
            Ok(display) => {
                if let Err(error) = preferences::apply_theme(&quick, display.theme) {
                    eprintln!("快速输入窗口主题更新失败：{error}");
                }
            }
            Err(error) => eprintln!("快速输入窗口主题读取失败：{error}"),
        }
        let _ = quick.emit_to(WINDOW, "quick-entry-appearance-changed", ());
    }
}

#[tauri::command]
pub fn hide_quick_entry(
    app: AppHandle,
    window: WebviewWindow,
    pending_receipt: bool,
) -> Result<()> {
    only(&window, WINDOW)?;
    let runtime = app.state::<ShortcutRuntime>();
    let hiding = runtime
        .gate
        .begin_hide()
        .ok_or("快速输入窗正在处理，请稍后重试")?;
    window.hide().map_err(|_| "无法关闭快速输入窗")?;
    // Wry can enqueue the window operation off the UI thread. The visibility
    // read confirms it reached the native window before admitting installation.
    if !matches!(window.is_visible(), Ok(false)) {
        return Err("无法确认快速输入窗已关闭，请重试".into());
    }
    hiding.hidden(pending_receipt);
    Ok(())
}
fn quick_create(
    day: &str,
    id: String,
    title: String,
    due_date: Option<String>,
    due_time: Option<String>,
) -> Mutation {
    // Older clients send only the local day used for the daily snapshot.
    // Store::apply validates the deadline before creating the task.
    Mutation::Create {
        id,
        title,
        due_date: Some(due_date.unwrap_or_else(|| day.to_owned())),
        due_time,
    }
}

// Only this payload is allowed to update details through the submit command.
// The storage transaction also requires a current, matching unfinished task.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QuickMerge {
    expected: Task,
    item: NewTask,
}

fn create_request(
    day: &str,
    id: Option<String>,
    title: Option<String>,
    due_date: Option<String>,
    due_time: Option<String>,
    items: Option<Vec<NewTask>>,
    merge: Option<QuickMerge>,
) -> Result<Mutation> {
    let no_deadline = due_date.is_none() && due_time.is_none();
    match (merge, items, id, title) {
        (Some(QuickMerge { expected, item }), None, None, None) if no_deadline => {
            Ok(Mutation::MergeDraft { expected, item })
        }
        (None, Some(items), None, None) if no_deadline => Ok(Mutation::CreateBatch { items }),
        (None, None, Some(id), Some(title)) => Ok(quick_create(day, id, title, due_date, due_time)),
        _ => Err("快速录入内容不完整或混用了不同操作的字段".into()),
    }
}

/// Other windows notify the main window only after the durable write.
pub(crate) fn notify_task_change(app: &AppHandle) {
    app.state::<ShortcutRuntime>()
        .revision
        .fetch_add(1, Ordering::AcqRel);
}

#[tauri::command]
pub fn quick_entry_submit(
    app: AppHandle,
    window: WebviewWindow,
    operation_id: String,
    id: Option<String>,
    day: String,
    title: Option<String>,
    due_date: Option<String>,
    due_time: Option<String>,
    items: Option<Vec<NewTask>>,
    merge: Option<QuickMerge>,
) -> Result<()> {
    only(&window, WINDOW)?;
    let runtime = app.state::<ShortcutRuntime>();
    let _submitting = runtime
        .gate
        .begin_submit()
        .ok_or("快速输入窗正在处理，请重试原待办")?;
    let operation = create_request(&day, id, title, due_date, due_time, items, merge)?;
    app.state::<Database>()
        .with(|store| store.apply(&operation_id, &day, &operation).map(|_| ()))?;
    notify_task_change(&app);
    Ok(())
}
#[tauri::command]
pub fn quick_entry_revision(app: AppHandle, window: WebviewWindow) -> Result<u32> {
    only(&window, MAIN)?;
    Ok(app
        .state::<ShortcutRuntime>()
        .revision
        .load(Ordering::Acquire))
}

#[tauri::command]
pub fn quick_entry_search(
    app: AppHandle,
    window: WebviewWindow,
    query: String,
) -> Result<Vec<Task>> {
    only(&window, WINDOW)?;
    app.state::<Database>()
        .with(|store| store.quick_search(&query))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QuickEditResult {
    Saved,
    Conflict,
    InvalidDate,
    InvalidTime,
    InvalidTitle,
}

#[tauri::command]
pub fn quick_entry_edit(
    app: AppHandle,
    window: WebviewWindow,
    operation_id: String,
    day: String,
    query: String,
    expected: Task,
    title: String,
    due_date: Option<String>,
    due_time: Option<String>,
    completed: bool,
) -> Result<QuickEditResult> {
    only(&window, WINDOW)?;
    if query.chars().count() > 2000
        || crate::storage::quick_match(&query, &expected.title).is_none()
    {
        return Err("请先搜索并选择待办".into());
    }
    let runtime = app.state::<ShortcutRuntime>();
    let _submitting = runtime
        .gate
        .begin_submit()
        .ok_or("快速输入窗正在处理，请重试原待办")?;
    let result = app.state::<Database>().with(|store| {
        store
            .apply(
                &operation_id,
                &day,
                &Mutation::QuickEdit {
                    expected,
                    title,
                    due_date,
                    due_time,
                    completed,
                },
            )
            .map(|_| ())
    });
    match result {
        Ok(()) => {
            notify_task_change(&app);
            Ok(QuickEditResult::Saved)
        }
        Err(error) if error == QUICK_EDIT_CONFLICT => Ok(QuickEditResult::Conflict),
        Err(error) if error == QUICK_EDIT_INVALID_DATE => Ok(QuickEditResult::InvalidDate),
        Err(error) if error == QUICK_EDIT_INVALID_TIME => Ok(QuickEditResult::InvalidTime),
        Err(error) if error == QUICK_EDIT_INVALID_TITLE => Ok(QuickEditResult::InvalidTitle),
        Err(error) => Err(error),
    }
}

fn quick_entry_height(expanded: bool, content_height: Option<u32>) -> u32 {
    if expanded {
        content_height.unwrap_or(366).clamp(112, 366)
    } else {
        112
    }
}

#[tauri::command]
pub fn quick_entry_expand(
    window: WebviewWindow,
    expanded: bool,
    content_height: Option<u32>,
) -> Result<()> {
    only(&window, WINDOW)?;
    let position = window.outer_position().map_err(|_| "无法读取窗口位置")?;
    let size = window.inner_size().map_err(|_| "无法读取窗口尺寸")?;
    let Some(monitor) = window.current_monitor().map_err(|_| "无法读取屏幕")? else {
        return Err("无法读取屏幕".into());
    };
    let area = monitor.work_area();
    let height = f64::from(quick_entry_height(expanded, content_height));
    let target = crate::geometry::clamp_window(
        crate::geometry::Bounds {
            x: position.x,
            y: position.y,
            width: size.width,
            height: (height * monitor.scale_factor()).round() as u32,
        },
        crate::geometry::Bounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
    );
    window
        .set_size(tauri::PhysicalSize::new(target.width, target.height))
        .map_err(|_| "无法调整快速输入窗")?;
    window
        .set_position(tauri::PhysicalPosition::new(target.x, target.y))
        .map_err(|_| "无法调整快速输入窗位置".into())
}

#[cfg(test)]
mod tests {
    use super::{create_request, quick_create, quick_entry_height};
    use crate::storage::Store;

    #[test]
    fn quick_create_validates_deadlines_and_retries_the_same_receipt() {
        let day = "2026-12-23";
        let mut store = Store::open(std::path::Path::new(":memory:")).unwrap();
        let create = |date: Option<&str>, time: Option<&str>| {
            quick_create(
                day,
                "task".into(),
                "喝水".into(),
                date.map(str::to_owned),
                time.map(str::to_owned),
            )
        };
        for invalid in [
            create(Some("2026-02-29"), None),
            create(None, Some("24:00")),
        ] {
            assert!(store.apply("create", day, &invalid).is_err());
        }
        let scheduled = create(Some("2026-12-24"), Some("09:00"));
        let saved = store.apply("create", day, &scheduled).unwrap();
        assert_eq!(saved[0].due_date.as_deref(), Some("2026-12-24"));
        assert_eq!(saved[0].due_time.as_deref(), Some("09:00"));
        assert_eq!(store.apply("create", day, &scheduled).unwrap(), saved);
        assert!(store.apply("create", day, &create(None, None)).is_err());

        let mut legacy = Store::open(std::path::Path::new(":memory:")).unwrap();
        let saved = legacy.apply("old", day, &create(None, None)).unwrap();
        assert_eq!(saved[0].due_date.as_deref(), Some(day));
        assert_eq!(saved[0].due_time, None);
    }

    #[test]
    fn quick_entry_batch_is_exclusive_and_has_one_receipt() {
        let day = "2026-12-25";
        let mut store = Store::open(std::path::Path::new(":memory:")).unwrap();
        let items = serde_json::from_value(serde_json::json!([
            {"id":"one", "title":"开会","dueDate":day,"dueTime":"15:00","schedule":{"remindBefore":15}},
            {"id":"two", "title":"提交材料","dueDate":"2026-12-26"}
        ])).unwrap();
        let request = create_request(day, None, None, None, None, Some(items), None).unwrap();
        let saved = store.apply("tasks", day, &request).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(
            saved
                .iter()
                .find(|t| t.id == "one")
                .unwrap()
                .schedule
                .remind_before,
            Some(15)
        );
        assert_eq!(store.apply("tasks", day, &request).unwrap(), saved);
        assert!(create_request(day, None, None, None, None, None, None).is_err());
        assert!(
            create_request(
                day,
                Some("a".into()),
                Some("b".into()),
                None,
                None,
                Some(vec![]),
                None
            )
            .is_err()
        );
        assert!(
            create_request(day, None, None, Some(day.into()), None, Some(vec![]), None).is_err()
        );
    }

    #[test]
    fn quick_merge_requires_one_explicit_snapshot_and_never_creates_a_duplicate() {
        let day = "2026-12-25";
        let mut store = Store::open(std::path::Path::new(":memory:")).unwrap();
        let create = quick_create(
            day,
            "id".into(),
            "交周报".into(),
            None,
            Some("16:00".into()),
        );
        let task = store.apply("add", day, &create).unwrap().remove(0);
        let merge = || {
            serde_json::from_value(serde_json::json!({
            "expected":task,
            "item":{"id":"draft","title":"提交周报","dueDate":null,"dueTime":null,"schedule":{"hint":"别忘了附件"}}
        })).unwrap()
        };
        assert!(create_request(day, None, None, None, None, Some(vec![]), Some(merge())).is_err());
        assert!(
            create_request(day, None, None, Some(day.into()), None, None, Some(merge())).is_err()
        );
        let request = create_request(day, None, None, None, None, None, Some(merge())).unwrap();
        let saved = store.apply("merge", day, &request).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].id, task.id);
        assert_eq!(saved[0].title, task.title);
        assert_eq!(saved[0].due_time, task.due_time);
        assert_eq!(saved[0].schedule.hint.as_deref(), Some("别忘了附件"));
        assert_eq!(store.apply("merge", day, &request).unwrap(), saved);
        assert!(
            store
                .apply("stale", day, &request)
                .unwrap_err()
                .starts_with("TASK_CONFLICT:")
        );
    }

    #[test]
    fn quick_entry_layout_stays_within_window_limits() {
        assert_eq!(quick_entry_height(false, Some(240)), 112);
        assert_eq!(quick_entry_height(true, None), 366);
        assert_eq!(quick_entry_height(true, Some(168)), 168);
        assert_eq!(quick_entry_height(true, Some(0)), 112);
        assert_eq!(quick_entry_height(true, Some(u32::MAX)), 366);
    }
}
