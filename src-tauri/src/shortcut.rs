//! Register only a user-approved fixed modifier combination on macOS/Windows.
use crate::{
    Database, appearance,
    browser::chrome::BrowserTarget,
    integrations::yunxiao_chrome as chrome,
    preferences::{self, DisplayPreferences, Surface, Theme},
    quick_entry_gate::QuickEntryGate,
    shortcut_policy::{Registration, ShortcutConfig, ShortcutKind, ShortcutPolicy},
    storage::{
        Mutation, NewTask, QUICK_EDIT_CONFLICT, QUICK_EDIT_INVALID_DATE, QUICK_EDIT_INVALID_TIME,
        QUICK_EDIT_INVALID_TITLE, Result, Store, Task,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

const WINDOW: &str = "quick-entry";
const MAIN: &str = "main";

#[derive(Default)]
pub struct ShortcutRuntime {
    pub(crate) gate: Arc<QuickEntryGate>,
    quick: Binding,
    cycle: Binding,
    cycle_events: Mutex<Option<tauri::ipc::Channel<()>>>,
    link_channel: Mutex<Option<tauri::ipc::Channel<String>>>,
    quick_bug_windows: tokio::sync::Mutex<BugWindow>,
    main_bug_windows: tokio::sync::Mutex<BugWindow>,
    chrome_preview: Arc<tokio::sync::Mutex<()>>,
    available: tokio::sync::watch::Sender<Option<bool>>,
    window_warning: Mutex<Option<String>>,
    revision: AtomicU32,
}

#[derive(Default)]
struct Binding {
    policy: Mutex<Option<ShortcutPolicy>>,
    active_id: AtomicU32,
    pressed: AtomicBool,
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

struct NativeRegistration<'a>(&'a AppHandle, ShortcutKind);
impl Registration for NativeRegistration<'_> {
    fn register(&mut self, key: &str) -> Result<()> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            self.0
                .global_shortcut()
                .register(self.1.accelerator(key).as_str())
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
                .unregister(self.1.accelerator(key).as_str())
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
    fn binding(&self, kind: ShortcutKind) -> &Binding {
        match kind {
            ShortcutKind::QuickEntry => &self.quick,
            ShortcutKind::Cycle => &self.cycle,
        }
    }

    // WebView2 can send IPC before setup. Do not cache an inactive binding
    // while the plugin is still being initialized on the UI thread.
    async fn wait_for_plugin(&self) -> Result<()> {
        let mut state = self.available.subscribe();
        state
            .wait_for(Option::is_some)
            .await
            .map_err(|_| "无法读取快捷键支持状态")?;
        Ok(())
    }

    // Startup restoration and the webview's first status read may race. The first
    // caller initializes the binding under its own lock, never in the UI callback.
    fn configure(
        &self,
        app: &AppHandle,
        kind: ShortcutKind,
        change: Option<ShortcutConfig>,
    ) -> Result<ShortcutStatus> {
        let binding = self.binding(kind);
        let mut slot = binding.policy.lock().map_err(|_| "快捷键状态暂不可用")?;
        let supported = self.available.borrow().ok_or("快捷键尚未初始化")?;
        let mut backend = NativeRegistration(app, kind);
        if slot.is_none() {
            let mut policy = ShortcutPolicy::new(kind);
            if let Some(config) = app
                .state::<Database>()
                .with(|store| store.setting::<Option<ShortcutConfig>>(kind.setting()))?
            {
                if !kind.accepts(&config) {
                    return Err("已保存的快捷键无效".into());
                }
                policy.config = config.clone();
                if config.enabled
                    && supported
                    && let Err(error) = policy.change(config, &mut backend, |_| Ok(()))
                {
                    policy.warning = Some(error);
                }
            }
            binding.publish_active(kind, &policy);
            *slot = Some(policy);
        }
        let policy = slot.as_mut().ok_or("快捷键状态暂不可用")?;
        if let Some(config) = change {
            if config.enabled && !supported {
                return Err("当前系统不支持全局快捷键".into());
            }
            binding.active_id.store(0, Ordering::Release);
            let result = policy.change(config, &mut backend, |config| {
                app.state::<Database>()
                    .with(|store| store.save_setting(kind.setting(), config))
            });
            binding.publish_active(kind, policy);
            result?;
        }
        let modifier = match (kind, cfg!(target_os = "macos")) {
            (ShortcutKind::Cycle, true) => "⌘ + Option",
            (ShortcutKind::Cycle, false) => "Ctrl + Alt",
            (ShortcutKind::QuickEntry, true) => "⌘ + Shift",
            (ShortcutKind::QuickEntry, false) => "Ctrl + Shift",
        };
        Ok(ShortcutStatus {
            supported,
            modifier,
            config: policy.config.clone(),
            active: policy.active.is_some(),
            warning: policy.warning.clone().or_else(|| {
                if kind == ShortcutKind::Cycle {
                    return None;
                }
                self.window_warning
                    .lock()
                    .ok()
                    .and_then(|warning| warning.clone())
            }),
        })
    }
}
impl Binding {
    fn publish_active(&self, kind: ShortcutKind, policy: &ShortcutPolicy) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            use tauri_plugin_global_shortcut::Shortcut;
            let id = policy
                .active
                .as_ref()
                .and_then(|key| kind.accelerator(key).parse::<Shortcut>().ok())
                .map(|shortcut| shortcut.id())
                .unwrap_or(0);
            self.active_id.store(id, Ordering::Release);
        }
        self.pressed.store(false, Ordering::Release);
    }
    fn first_press(&self, id: u32, down: bool) -> bool {
        id != 0
            && self.active_id.load(Ordering::Acquire) == id
            && !self.pressed.swap(down, Ordering::AcqRel)
            && down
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
pub async fn shortcut_status(
    app: AppHandle,
    window: WebviewWindow,
    cycle: Option<bool>,
    on_cycle: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<ShortcutStatus> {
    only(&window, MAIN)?;
    let runtime = app.state::<ShortcutRuntime>();
    runtime.wait_for_plugin().await?;
    let kind = if cycle == Some(true) {
        ShortcutKind::Cycle
    } else {
        ShortcutKind::QuickEntry
    };
    if kind == ShortcutKind::Cycle
        && let Some(id) = on_cycle
    {
        let channel = id.channel_on(window.as_ref().clone());
        *runtime
            .cycle_events
            .lock()
            .map_err(|_| "无法连接窗口快捷键")? = Some(channel);
    }
    runtime.configure(&app, kind, None)
}

// Native registration waits for the UI thread. Only call from async commands or a worker.
#[tauri::command]
pub async fn save_shortcut(
    app: AppHandle,
    window: WebviewWindow,
    enabled: bool,
    key: String,
    cycle: Option<bool>,
) -> Result<ShortcutStatus> {
    only(&window, MAIN)?;
    let kind = if cycle == Some(true) {
        ShortcutKind::Cycle
    } else {
        ShortcutKind::QuickEntry
    };
    let runtime = app.state::<ShortcutRuntime>();
    runtime.wait_for_plugin().await?;
    runtime.configure(&app, kind, Some(ShortcutConfig { enabled, key }))
}

/// Initialize the optional plugin on the setup/main thread without allowing
/// an unavailable native hotkey manager to abort the offline todo app.
pub fn initialize(app: &AppHandle) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let supported = match app.plugin(plugin()) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("系统快捷键不可用：{error}");
            false
        }
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let supported = false;
    app.state::<ShortcutRuntime>()
        .available
        .send_replace(Some(supported));
}

/// Setup starts on the native main thread. Restore after it yields to the
/// event loop; never block the UI while registration dispatches back to it.
pub fn restore_on_startup(app: AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<ShortcutRuntime>();
        for kind in [ShortcutKind::Cycle, ShortcutKind::QuickEntry] {
            if let Err(error) = runtime.configure(&app, kind, None) {
                eprintln!("恢复快捷键失败：{error}");
            }
        }
    });
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_global_shortcut::{Builder, ShortcutState};
    Builder::new()
        .with_handler(|app, shortcut, event| {
            let runtime = app.state::<ShortcutRuntime>();
            let down = event.state == ShortcutState::Pressed;
            if runtime.cycle.first_press(shortcut.id(), down) {
                let channel = runtime.cycle_events.lock().ok().and_then(|ch| ch.clone());
                if let Some(main) = app.get_webview_window(MAIN)
                    && main.is_visible().unwrap_or(false)
                    && !main.is_minimized().unwrap_or(true)
                    && let Some(channel) = channel
                {
                    let _ = channel.send(());
                }
                return;
            }
            if !runtime.quick.first_press(shortcut.id(), down) {
                return;
            }
            if let Err(reason) = present_quick_entry(app) {
                eprintln!("快速录入显示失败：{reason}");
            }
        })
        .build()
}

// Register the destination before accepting any link. A focus event alone
// cannot tell the sender whether the other WebView is ready.
#[tauri::command]
pub fn quick_listen_links(
    app: AppHandle,
    window: WebviewWindow,
    on_link: tauri::ipc::JavaScriptChannelId,
) -> Result<()> {
    only(&window, WINDOW)?;
    let channel = on_link.channel_on(window.as_ref().clone());
    *app.state::<ShortcutRuntime>()
        .link_channel
        .lock()
        .map_err(|_| "未能建立快速录入连接")? = Some(channel);
    Ok(())
}

// Opening is independent of the user's hotkey settings. Both entry points
// refocus the existing WebView, including any pending input or write receipt.
#[tauri::command]
pub fn show_quick_entry(app: AppHandle, window: WebviewWindow, link: Option<String>) -> Result<()> {
    only(&window, MAIN)?;
    let Some(raw) = link else {
        return present_quick_entry(&app);
    };
    validate_quick_link(&raw)?;
    let channel = app
        .state::<ShortcutRuntime>()
        .link_channel
        .lock()
        .ok()
        .and_then(|channel| channel.clone())
        .ok_or("快速录入尚未就绪，请稍后重试")?;
    present_quick_entry(&app)?;
    channel
        .send(raw)
        .map_err(|_| "未能将链接带入快速录入，请保留原文".into())
}

fn validate_quick_link(raw: &str) -> Result<()> {
    if raw.chars().count() > 2000 {
        return Err("链接过长，请核对地址".into());
    }
    if crate::integrations::parse_bug_url(raw).is_ok() {
        return Ok(());
    }
    crate::link_preview::parse(raw).map(|_| ())
}

fn present_quick_entry(app: &AppHandle) -> Result<()> {
    let runtime = app.state::<ShortcutRuntime>();
    let quick = app
        .get_webview_window(WINDOW)
        .ok_or("快速录入窗口不可用，请稍后重试。")?;
    // Share one reservation with submit, hide and installation.
    let showing = runtime
        .gate
        .begin_show()
        .ok_or("快速录入或安装正在进行，请稍后重试。")?;
    let shown = quick.show();
    let visible = shown.is_ok() || !matches!(quick.is_visible(), Ok(false));
    let result = shown
        .and_then(|_| quick.set_focus())
        .map_err(|_| String::from("系统未能显示或聚焦快速录入，请检查系统窗口权限。"));
    // A failed show restores the prior reservation, which can include a
    // hidden uncertain receipt. If visibility is unknown, block installation.
    if visible {
        showing.shown();
    }
    if let Ok(mut warning) = runtime.window_warning.lock() {
        *warning = result.as_ref().err().cloned();
    }
    result?;
    // Native focus covers first paint. Refocus the existing editor as well.
    let _ = quick.emit_to(WINDOW, "quick-entry-focus", ());
    Ok(())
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
    open_connections: Option<bool>,
    automation_command: Option<String>,
) -> Result<()> {
    only(&window, WINDOW)?;
    let runtime = app.state::<ShortcutRuntime>();
    let hiding = runtime
        .gate
        .begin_hide()
        .ok_or("快速输入窗正在处理，请稍后重试")?;
    let connect = open_connections == Some(true);
    let intent = app.state::<preferences::MenuIntent>();
    if let Some(command) = &automation_command {
        if connect || pending_receipt {
            return Err("请先核对快速录入结果，再打开指令".into());
        }
        intent.check_command(command)?;
        if app.get_webview_window(MAIN).is_none() {
            return Err("主窗口暂不可用，指令已保留".into());
        }
        crate::window::show(&app).map_err(|_| "无法打开主窗口，指令已保留")?;
    } else if connect {
        crate::window::show(&app).map_err(|_| "无法打开主窗口，请从执行中心的「连接」配置云效")?;
    }
    window.hide().map_err(|_| "无法关闭快速输入窗")?;
    // Wry can enqueue the window operation off the UI thread. The visibility
    // read confirms it reached the native window before admitting installation.
    if !matches!(window.is_visible(), Ok(false)) {
        return Err("无法确认快速输入窗已关闭，请重试".into());
    }
    if let Some(command) = automation_command {
        intent.send_command(command);
    } else if connect {
        intent.request(preferences::TrayAction::Connections);
    }
    // A connection detour retains the draft in this WebView. A command
    // belongs to the main window only after hiding was verified.
    hiding.hidden(pending_receipt || connect);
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

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BugChannel {
    Chrome,
    Api,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickBug {
    via: BugChannel,
    #[serde(skip_serializing_if = "Option::is_none")]
    opened: Option<bool>,
    blocked: Option<String>,
    effort_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    paste_worklog: Option<bool>,
    token: String,
    title: String,
    number: String,
    status: String,
    start_status: String,
    done_status: String,
    planned_start: Option<String>,
    planned_finish: Option<String>,
}

// Option<T> in Tauri also accepts null. Only an absent key means Chrome.
fn requested_browser(body: &tauri::ipc::InvokeBody, via: BugChannel) -> Result<BrowserTarget> {
    let tauri::ipc::InvokeBody::Json(serde_json::Value::Object(args)) = body else {
        return Err("浏览器请求无效".into());
    };
    match args.get("browser") {
        None => Ok(BrowserTarget::Chrome),
        Some(_) if matches!(via, BugChannel::Api) => Err("API 通道不能指定浏览器".into()),
        Some(value) => BrowserTarget::deserialize(value).map_err(|_| "不支持的浏览器".into()),
    }
}

// Only a fixed browser target can be selected, never a script or Apple event.
#[tauri::command]
pub async fn quick_check_chrome(
    app: AppHandle,
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    only(&window, WINDOW)?;
    let browser = requested_browser(request.body(), BugChannel::Chrome)?;
    app.state::<ShortcutRuntime>()
        .quick_bug_windows
        .try_lock()
        .map_err(|_| "正在读取云效工作项，请等待本次预览完成")?
        .select_browser(browser)?;
    tokio::task::spawn_blocking(move || crate::browser::chrome::check_access(browser))
        .await
        .map_err(|_| browser.message("Chrome 权限检测中断"))?
}

// The caller cannot supply an application, a settings URL or any arguments.
#[tauri::command]
pub async fn quick_open_automation_settings(window: WebviewWindow) -> Result<()> {
    only(&window, WINDOW)?;
    #[cfg(target_os = "macos")]
    {
        const PANE: &str =
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation";
        let opened = tokio::task::spawn_blocking(|| {
            std::process::Command::new("/usr/bin/open")
                .args(["-b", "com.apple.systempreferences", PANE])
                .status()
                .is_ok_and(|status| status.success())
        })
        .await;
        if matches!(opened, Ok(true)) {
            return Ok(());
        }
        Err("请手动打开系统设置 → 隐私与安全性 → 自动化".into())
    }
    #[cfg(not(target_os = "macos"))]
    Err("此设置仅适用于 macOS".into())
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum QuickPreview {
    Ready(Box<QuickBug>),
    Choose(chrome::windows::Prompt),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MainBugRequest {
    url: String,
    #[serde(default)]
    browser: BrowserTarget,
    window_choice: Option<chrome::windows::Choice>,
}

impl MainBugRequest {
    fn parse(body: &tauri::ipc::InvokeBody) -> Result<Self> {
        const INVALID: &str = "云效预览请求无效";
        let tauri::ipc::InvokeBody::Json(value) = body else {
            return Err(INVALID.into());
        };
        if !value.is_object() || value.get("windowChoice").is_some_and(|v| !v.is_object()) {
            return Err(INVALID.into());
        }
        let request = Self::deserialize(value).map_err(|_| INVALID)?;
        crate::integrations::parse_bug_url(&request.url)?;
        Ok(request)
    }
}

const WORKLOG_SETTING: &str = "yunxiaoPasteWorklog";
const WORKLOG_CHANGED: &str = "粘贴工时设置已变化，请重新读取云效工作项";

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PasteWorklog {
    enabled: bool,
    revision: u32,
}

impl PasteWorklog {
    fn update(store: &Store, enabled: bool, expected_revision: u32) -> Result<Self> {
        let current: Self = store.setting(WORKLOG_SETTING)?;
        if current.revision != expected_revision {
            return Err("工时设置已变化，请重新打开连接页面".into());
        }
        let next = Self {
            enabled,
            revision: current.revision.checked_add(1).ok_or("无法更新工时设置")?,
        };
        store.save_setting(WORKLOG_SETTING, &next)?;
        Ok(next)
    }
}

#[tauri::command]
pub fn read_paste_worklog(
    window: WebviewWindow,
    db: tauri::State<'_, Database>,
) -> Result<PasteWorklog> {
    only(&window, MAIN)?;
    db.with(|store| store.setting(WORKLOG_SETTING))
}

#[tauri::command]
pub fn set_paste_worklog(
    window: WebviewWindow,
    db: tauri::State<'_, Database>,
    enabled: bool,
    expected_revision: u32,
) -> Result<PasteWorklog> {
    only(&window, MAIN)?;
    db.with(|store| PasteWorklog::update(store, enabled, expected_revision))
}

// A choice and its eventual native approval belong to the same window
// and the same scope. SQLite still enforces expiry and single consumption.
#[derive(Default)]
struct BugWindow {
    picker: chrome::windows::Picker,
    browser: BrowserTarget,
    paste: bool,
    worklog: PasteWorklog,
    token: Option<String>,
}

impl BugWindow {
    fn check_worklog(&self, store: &Store) -> Result<()> {
        if self.paste && self.worklog != store.setting::<PasteWorklog>(WORKLOG_SETTING)? {
            return Err(WORKLOG_CHANGED.into());
        }
        Ok(())
    }

    fn issue(&self, store: &mut Store, url: &str, preview: &mut chrome::Preview) -> Result<String> {
        self.check_worklog(store)?;
        if self.paste && self.worklog.enabled && preview.plan.effort_minutes.is_some() {
            preview.plan.enable_paste_worklog()?;
        }
        store.issue_browser_bug(url, preview)
    }

    fn select_browser(&mut self, browser: BrowserTarget) -> Result<()> {
        if self.browser != browser {
            // A permission check can switch targets without starting a preview.
            // Advance the picker revision so old request IDs cannot be reused.
            self.picker.begin("", None)?;
            self.browser = browser;
            self.token = None;
        }
        Ok(())
    }

    fn begin(
        &mut self,
        url: &str,
        choice: Option<chrome::windows::Choice>,
        paste: bool,
        browser: BrowserTarget,
    ) -> Result<(u32, Option<chrome::windows::Anchor>)> {
        if choice.is_some() && self.browser != browser {
            self.select_browser(browser)?;
            return Err("浏览器已变化，请重新读取云效工作项".into());
        }
        if choice.is_some() && self.paste != paste {
            return Err("云效预览范围已变化，请重新读取".into());
        }
        let selection = self.picker.begin(url, choice)?;
        self.browser = browser;
        self.paste = paste;
        self.token = None;
        Ok(selection)
    }
}

fn paste_scope(via: BugChannel, paste: Option<bool>) -> Result<bool> {
    match (via, paste) {
        (_, None) => Ok(false),
        (BugChannel::Chrome, Some(true)) => Ok(true),
        _ => Err("仅支持通过浏览器粘贴云效工作项".into()),
    }
}

impl ShortcutRuntime {
    fn reserve_preview(&self) -> Result<tokio::sync::OwnedMutexGuard<()>> {
        self.chrome_preview
            .clone()
            .try_lock_owned()
            .map_err(|_| "正在读取云效工作项，请等待本次预览完成".into())
    }

    async fn read_chrome_bug(
        &self,
        db: &Database,
        windows: &tokio::sync::Mutex<BugWindow>,
        url: &str,
        choice: Option<chrome::windows::Choice>,
        paste: bool,
        browser: BrowserTarget,
    ) -> Result<QuickPreview> {
        // Discovery may open a tab. Do not queue concurrent reads from either
        // window, or release the reservation if an IPC future is cancelled.
        let reservation = self.reserve_preview()?;
        let mut window = windows.try_lock().map_err(|_| "无法核对浏览器窗口")?;
        let choosing = choice.is_some();
        let (revision, anchor) = window.begin(url, choice, paste, browser)?;
        let now = db.with(|store| {
            if paste && !choosing {
                window.worklog = store.setting(WORKLOG_SETTING)?;
            } else if choosing {
                window.check_worklog(store)?;
            }
            store.local_minute()
        })?;
        let target = url.to_owned();
        let (outcome, _reservation) = tokio::task::spawn_blocking(move || {
            (
                chrome::preview(&target, &now[..10], anchor.as_ref(), paste, browser),
                reservation,
            )
        })
        .await
        .map_err(|_| browser.message("无法读取 Chrome 中的云效工作项"))?;
        match outcome? {
            chrome::PreviewResult::Choose(options) => window
                .picker
                .present(revision, url, options)
                .map(QuickPreview::Choose),
            chrome::PreviewResult::Ready {
                mut preview,
                opened,
            } => {
                let token = if preview.blocked.is_none() {
                    let token = db.with(|s| window.issue(s, url, &mut preview))?;
                    window.token = Some(token.clone());
                    token
                } else {
                    String::new()
                };
                let plan = preview.plan;
                Ok(QuickPreview::Ready(Box::new(QuickBug {
                    token,
                    via: BugChannel::Chrome,
                    opened: Some(opened),
                    blocked: preview.blocked,
                    effort_minutes: plan.effort_minutes,
                    paste_worklog: paste.then_some(plan.paste_worklog()),
                    start_status: plan.start_status().into(),
                    title: plan.item.title,
                    number: if plan.item.number.is_empty() {
                        plan.item.id
                    } else {
                        plan.item.number
                    },
                    status: plan.item.status,
                    done_status: chrome::DONE.into(),
                    planned_start: plan.planned_start,
                    planned_finish: plan.planned_finish,
                })))
            }
        }
    }

    fn check_bug_token(
        &self,
        label: &str,
        token: &str,
        browser: Option<BrowserTarget>,
    ) -> Result<Option<tokio::sync::MutexGuard<'_, BugWindow>>> {
        const INVALID: &str = "此窗口的云效预览已失效，请重新读取";
        let windows = match (label, browser) {
            (WINDOW, None) => return Ok(None),
            (MAIN, Some(_)) => &self.main_bug_windows,
            (WINDOW, Some(_)) => &self.quick_bug_windows,
            _ => return Err(INVALID.into()),
        };
        let window = windows.try_lock().map_err(|_| INVALID)?;
        if Some(window.browser) != browser
            || window.token.as_deref() != Some(token)
            || (label == MAIN && !window.paste)
        {
            return Err(INVALID.into());
        }
        Ok(Some(window))
    }
}

// The main window only supports browser paste. Reject unexpected fields,
// including alternate channels, scripts or scope overrides.
#[tauri::command]
pub async fn main_yunxiao_preview(
    app: AppHandle,
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<QuickPreview> {
    only(&window, MAIN)?;
    let args = MainBugRequest::parse(request.body())?;
    let runtime = app.state::<ShortcutRuntime>();
    runtime
        .read_chrome_bug(
            &app.state::<Database>(),
            &runtime.main_bug_windows,
            &args.url,
            args.window_choice,
            true,
            args.browser,
        )
        .await
}

#[tauri::command]
pub async fn quick_yunxiao_preview(
    app: AppHandle,
    window: WebviewWindow,
    url: String,
    via: BugChannel,
    request: tauri::ipc::Request<'_>,
    window_choice: Option<chrome::windows::Choice>,
    paste: Option<bool>,
) -> Result<QuickPreview> {
    only(&window, WINDOW)?;
    crate::integrations::parse_bug_url(&url)?;
    let browser = requested_browser(request.body(), via)?;
    let paste = paste_scope(via, paste)?;
    if window_choice.is_some() && !matches!(via, BugChannel::Chrome) {
        return Err("只有浏览器预览可以选择窗口".into());
    }
    let runtime = app.state::<ShortcutRuntime>();
    let db = app.state::<Database>();
    if matches!(via, BugChannel::Chrome) {
        return runtime
            .read_chrome_bug(
                &db,
                &runtime.quick_bug_windows,
                &url,
                window_choice,
                paste,
                browser,
            )
            .await;
    }
    // Switching to the API invalidates only quick entry's pending choice.
    runtime
        .quick_bug_windows
        .try_lock()
        .map_err(|_| "无法核对浏览器窗口")?
        .begin(&url, None, false, browser)?;
    let now = db.with(|s| s.local_minute())?;
    let client = crate::integrations::load()?;
    client
        .ready("workitem")
        .map_err(|_| "YUNXIAO_NOT_CONFIGURED")?;
    let preview = client
        .preview_bug(
            &url,
            crate::integrations::BugAction::Start,
            &now[..10],
            None,
        )
        .await?;
    if crate::integrations::load()?.revision() != client.revision() {
        return Err("云效连接已更改，请重新读取".into());
    }
    let token = db.with(|s| s.issue_bug(&url, client.revision(), &preview))?;
    Ok(QuickPreview::Ready(Box::new(QuickBug {
        via,
        opened: None,
        blocked: None,
        effort_minutes: None,
        paste_worklog: None,
        token,
        title: preview.item.title,
        number: preview.item.number,
        status: preview.item.status,
        start_status: preview.start_status,
        done_status: preview.done_status,
        planned_start: preview.planned_start,
        planned_finish: preview.planned_finish,
    })))
}

#[tauri::command]
pub fn quick_yunxiao_start(
    app: AppHandle,
    window: WebviewWindow,
    operation_id: String,
    id: String,
    day: String,
    token: String,
) -> Result<()> {
    only(&window, WINDOW)?;
    let runtime = app.state::<ShortcutRuntime>();
    let _submitting = runtime
        .gate
        .begin_submit()
        .ok_or("快速输入窗正在处理，请重试原请求")?;
    start_bug(&app, WINDOW, &operation_id, &id, &day, &token)
}

#[tauri::command]
pub fn main_yunxiao_start(
    app: AppHandle,
    window: WebviewWindow,
    operation_id: String,
    id: String,
    day: String,
    token: String,
) -> Result<()> {
    only(&window, MAIN)?;
    start_bug(&app, MAIN, &operation_id, &id, &day, &token)
}

fn start_bug(
    app: &AppHandle,
    label: &str,
    operation_id: &str,
    id: &str,
    day: &str,
    token: &str,
) -> Result<()> {
    let db = app.state::<Database>();
    // Check the receipt and approval together so a concurrent commit cannot
    // consume the token between these checks. start_bug rechecks in its transaction.
    let runtime = app.state::<ShortcutRuntime>();
    let Some(browser_started) = db.with(|store| {
        if store.bug_started(operation_id, token, id, day)? {
            return Ok(None);
        }
        let browser = store
            .browser_bug_token(token)
            .map_err(|reason| format!("YUNXIAO_REJECTED:{reason}"))?;
        // Keep the window binding until SQLite consumes the approval. The
        // nonblocking lock cannot deadlock a preview awaiting this database.
        let binding = runtime
            .check_bug_token(label, token, browser)
            .map_err(|reason| format!("YUNXIAO_REJECTED:{reason}"))?;
        if let Some(window) = &binding {
            window
                .check_worklog(store)
                .map_err(|reason| format!("YUNXIAO_REJECTED:{reason}"))?;
            store
                .start_bug(token, operation_id, id, day, chrome::REVISION)
                .map_err(|reason| format!("YUNXIAO_REJECTED:{reason}"))?;
        }
        Ok(Some(binding.is_some()))
    })?
    else {
        return Ok(());
    };
    if !browser_started {
        let revision = crate::integrations::load()
            .map_err(|reason| format!("YUNXIAO_REJECTED:{reason}"))?
            .revision()
            .to_owned();
        db.with(|store| store.start_bug(token, operation_id, id, day, &revision))
            .map_err(|reason| format!("YUNXIAO_REJECTED:{reason}"))?;
    }
    notify_task_change(app);
    Ok(())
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
    use super::{BrowserTarget, create_request, quick_create, quick_entry_height};
    use crate::storage::Store;

    #[test]
    fn main_preview_rejects_extra_channels_scripts_and_untrusted_choices() {
        use serde_json::json;
        use tauri::ipc::InvokeBody;
        let url = "https://devops.aliyun.com/projex/project/demo/bug/BMS-123";
        let parse = |body| super::MainBugRequest::parse(&InvokeBody::Json(body));
        assert!(parse(json!({ "url": url })).is_ok());
        assert!(
            parse(json!({ "url": url, "windowChoice": { "requestId": 1, "index": 0 } })).is_ok()
        );
        for invalid in [
            json!([url, null]),
            json!({ "url": format!("{url}?foo=1") }),
            json!({ "url": url, "via": "api" }),
            json!({ "url": url, "paste": false }),
            json!({ "url": url, "pasteWorklog": true }),
            json!({ "url": url, "code": "unexpected" }),
            json!({ "url": url, "windowChoice": [1, 0] }),
            json!({ "url": url, "windowChoice": { "requestId": 1, "index": 0, "tab": "1/2/3" } }),
        ] {
            assert!(parse(invalid).is_err());
        }
    }

    #[test]
    fn preview_and_check_accept_only_explicit_browser_names_or_omission() {
        use super::{BugChannel, MainBugRequest, requested_browser};
        use serde_json::json;
        use tauri::ipc::InvokeBody;
        let url = "https://devops.aliyun.com/projex/project/demo/bug/BMS-123";
        let default = InvokeBody::Json(json!({"url":url}));
        assert_eq!(
            MainBugRequest::parse(&default).unwrap().browser,
            BrowserTarget::Chrome
        );
        assert!(requested_browser(&default, BugChannel::Api).is_ok());
        assert_eq!(
            requested_browser(&InvokeBody::Json(json!({})), BugChannel::Chrome).unwrap(),
            BrowserTarget::Chrome
        );
        for name in ["chrome", "edge", "edgeDev", "brave", "chromium"] {
            let body = InvokeBody::Json(json!({"url":url,"browser":name}));
            let target = requested_browser(&body, BugChannel::Chrome).unwrap();
            assert_eq!(json!(target), name);
            assert_eq!(MainBugRequest::parse(&body).unwrap().browser, target);
            assert!(requested_browser(&body, BugChannel::Api).is_err());
        }
        for bad in [
            json!(null),
            json!(""),
            json!("Edge"),
            json!("safari"),
            json!({"edge":null}),
            json!(["brave"]),
            json!(0),
        ] {
            let body = InvokeBody::Json(json!({"url":url,"browser":bad}));
            assert!(MainBugRequest::parse(&body).is_err());
            assert!(requested_browser(&body, BugChannel::Chrome).is_err());
            assert!(requested_browser(&body, BugChannel::Api).is_err());
        }
    }

    #[test]
    fn paste_worklog_is_native_opt_in_and_bound_until_consumed() -> super::Result<()> {
        use super::{BugWindow, PasteWorklog, Store, WORKLOG_SETTING, chrome};
        let mut store = Store::open(std::path::Path::new(":memory:"))?;
        let url = "https://devops.aliyun.com/projex/project/demo/task/item";
        let day = &store.local_minute()?[..10];
        let preview = |total: Option<u32>| chrome::Preview {
            plan: serde_json::from_value(serde_json::json!({
                "workflow":"task", "datesOnly":true, "effortMinutes":total,
                "item":{"id":"item","number":"T1","title":"测试","status":"待办"},
                "projectId":"demo","date":day,"tab":"1/2/3","stamp":"123"
            }))
            .unwrap(),
            blocked: None,
        };
        let mut window = BugWindow {
            paste: true,
            ..Default::default()
        };
        let mut first = preview(Some(0));
        window.issue(&mut store, url, &mut first)?;
        assert!(!first.plan.paste_worklog());
        let enabled = PasteWorklog::update(&store, true, 0)?;
        assert!(PasteWorklog::update(&store, false, 0).is_err());
        assert!(window.issue(&mut store, url, &mut first).is_err());
        window.worklog = enabled;
        let mut missing = preview(None);
        window.issue(&mut store, url, &mut missing)?;
        assert!(!missing.plan.paste_worklog());
        window.issue(&mut store, url, &mut first)?;
        assert!(first.plan.paste_worklog());
        let disabled = PasteWorklog::update(&store, false, enabled.revision)?;
        assert!(window.check_worklog(&store).is_err());
        PasteWorklog::update(&store, true, disabled.revision)?;
        assert!(window.check_worklog(&store).is_err());
        window.worklog = store.setting(WORKLOG_SETTING)?;
        window.check_worklog(&store)?;
        store.save_setting(WORKLOG_SETTING, &true)?;
        assert!(window.check_worklog(&store).is_err());
        window.paste = false;
        window.check_worklog(&store)
    }

    #[test]
    fn only_chrome_accepts_pasted_defects() {
        use super::{
            BugChannel::{Api, Chrome},
            paste_scope,
        };
        assert_eq!(paste_scope(Chrome, None), Ok(false));
        assert_eq!(paste_scope(Api, None), Ok(false));
        assert_eq!(paste_scope(Chrome, Some(true)), Ok(true));
        assert!(paste_scope(Api, Some(true)).is_err());
        assert!(paste_scope(Chrome, Some(false)).is_err());
    }

    #[test]
    fn start_requires_own_chrome_preview_and_main_rejects_api_or_manual_scope() {
        use super::{MAIN, WINDOW};
        let runtime = super::ShortcutRuntime::default();
        {
            let mut main = runtime.main_bug_windows.try_lock().unwrap();
            main.token = Some("main".into());
            main.paste = true;
        }
        runtime.quick_bug_windows.try_lock().unwrap().token = Some("quick".into());
        assert!(
            runtime
                .check_bug_token(MAIN, "main", Some(BrowserTarget::Chrome))
                .is_ok()
        );
        assert!(
            runtime
                .check_bug_token(WINDOW, "quick", Some(BrowserTarget::Chrome))
                .is_ok()
        );
        assert!(runtime.check_bug_token(WINDOW, "api", None).is_ok());
        assert!(runtime.check_bug_token(MAIN, "api", None).is_err());
        assert!(
            runtime
                .check_bug_token(MAIN, "quick", Some(BrowserTarget::Chrome))
                .is_err()
        );
        assert!(
            runtime
                .check_bug_token(WINDOW, "main", Some(BrowserTarget::Chrome))
                .is_err()
        );
        runtime.main_bug_windows.try_lock().unwrap().paste = false;
        assert!(
            runtime
                .check_bug_token(MAIN, "main", Some(BrowserTarget::Chrome))
                .is_err()
        );
        runtime
            .quick_bug_windows
            .try_lock()
            .unwrap()
            .begin("url", None, true, BrowserTarget::Chrome)
            .unwrap();
        assert!(
            runtime
                .check_bug_token(WINDOW, "quick", Some(BrowserTarget::Chrome))
                .is_err()
        );
    }

    #[test]
    fn switching_browser_invalidates_choices_even_after_switching_back() {
        use super::chrome::windows::Candidates;
        use serde_json::json;
        let mut window = super::BugWindow::default();
        let (id, _) = window
            .begin("url", None, true, BrowserTarget::Edge)
            .unwrap();
        let candidates = Candidates::parse(
            &json!({
                "partial":true,"windows":[{
                    "anchor":"1/2/3","position":1,"tabs":1,"tabIndex":1,"active":true,"project":true
                }]
            })
            .to_string(),
        )
        .unwrap();
        window.picker.present(id, "url", candidates).unwrap();
        let select = || serde_json::from_value(json!({"requestId":id,"index":0})).unwrap();
        assert!(
            window
                .begin("url", Some(select()), true, BrowserTarget::EdgeDev)
                .is_err()
        );
        window.select_browser(BrowserTarget::Edge).unwrap();
        assert!(
            window
                .begin("url", Some(select()), true, BrowserTarget::Edge)
                .is_err()
        );
    }

    #[test]
    fn browser_approval_cannot_be_redirected_or_switched_during_consumption() {
        let runtime = super::ShortcutRuntime::default();
        let label = super::WINDOW;
        let windows = &runtime.quick_bug_windows;
        {
            let mut window = windows.try_lock().unwrap();
            window
                .begin("url", None, false, BrowserTarget::Brave)
                .unwrap();
            window.token = Some("approval".into());
            window.select_browser(BrowserTarget::Brave).unwrap();
        }
        let check = |browser| runtime.check_bug_token(label, "approval", Some(browser));
        assert!(check(BrowserTarget::Chrome).is_err());
        let guard = check(BrowserTarget::Brave).unwrap().unwrap();
        assert!(windows.try_lock().is_err());
        drop(guard);
        windows
            .try_lock()
            .unwrap()
            .select_browser(BrowserTarget::Chrome)
            .unwrap();
        windows
            .try_lock()
            .unwrap()
            .select_browser(BrowserTarget::Brave)
            .unwrap();
        assert!(check(BrowserTarget::Brave).is_err());
    }

    #[test]
    fn previews_share_one_reservation_but_not_their_window_choices() {
        use super::chrome::windows::Candidates;
        use serde_json::json;
        let runtime = super::ShortcutRuntime::default();
        let active = runtime.reserve_preview().unwrap();
        assert!(runtime.reserve_preview().is_err());
        drop(active);
        assert!(runtime.reserve_preview().is_ok());

        let mut main = runtime.main_bug_windows.try_lock().unwrap();
        let (id, _) = main
            .begin("url", None, true, BrowserTarget::Chrome)
            .unwrap();
        let candidates = Candidates::parse(&json!({
            "partial": true, "windows": [{
                "anchor":"42/10/1", "position":1, "tabs":1, "tabIndex":1, "active":true, "project":true
            }]
        }).to_string()).unwrap();
        let prompt = json!(super::QuickPreview::Choose(
            main.picker.present(id, "url", candidates).unwrap()
        ));
        assert_eq!(prompt["partial"], true);
        assert!(prompt["windows"][0].get("anchor").is_none());
        let select = || serde_json::from_value(json!({"requestId":id, "index":0})).unwrap();
        let mut quick = runtime.quick_bug_windows.try_lock().unwrap();
        assert!(
            quick
                .begin("url", Some(select()), false, BrowserTarget::Chrome)
                .is_err()
        );
        assert!(
            main.begin("url", Some(select()), false, BrowserTarget::Chrome)
                .is_err()
        );
        assert!(
            main.begin("url", Some(select()), true, BrowserTarget::Chrome)
                .is_ok()
        );
    }

    #[test]
    fn handoff_accepts_only_valid_public_or_exact_defect_links() {
        let defect = "https://devops.aliyun.com/projex/project/demo/bug/BMS-123";
        assert!(super::validate_quick_link(defect).is_ok());
        assert!(super::validate_quick_link("https://www.baidu.com").is_ok());
        for bad in [
            "https://user@www.example.org",
            "http://www.baidu.com",
            "x-apple.systempreferences:other",
            "https://127.0.0.1",
            "https://work.internal",
            &format!("{defect}?other=1"),
            &format!("https://example.org/{}", "a".repeat(2000)),
        ] {
            assert!(super::validate_quick_link(bad).is_err());
        }
    }

    #[tokio::test]
    async fn early_status_waits_for_plugin_success_or_failure() {
        for supported in [true, false] {
            let runtime = super::ShortcutRuntime::default();
            let mut early = std::pin::pin!(runtime.wait_for_plugin());
            tokio::select! {
                biased;
                _ = &mut early => panic!("status resolved before setup"),
                _ = std::future::ready(()) => {}
            }
            runtime.available.send_replace(Some(supported));
            early.await.unwrap();
            runtime.wait_for_plugin().await.unwrap();
            assert_eq!(*runtime.available.borrow(), Some(supported));
        }
    }

    #[test]
    fn cycle_binding_ignores_auto_repeat_and_other_releases() {
        let binding = super::Binding::default();
        binding.active_id.store(21, super::Ordering::Release);
        assert!(binding.first_press(21, true));
        assert!(!binding.first_press(22, false));
        assert!(!binding.first_press(21, true));
        assert!(!binding.first_press(21, false));
        assert!(binding.first_press(21, true));
    }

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
