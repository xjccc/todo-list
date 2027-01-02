use crate::{
    Database,
    assistant::Requests,
    automation_plan::{Kind, Rule, Step},
    automation_worker, desktop_actions,
    plugins::Plugins,
    storage::{
        Result, Task,
        automation::Listing,
        automation_activity::ActionResult,
        automation_history::{Preview, Scope},
    },
};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, tray::TrayIcon};

mod attention;

#[tauri::command]
pub fn automation_list(database: State<Database>) -> Result<Listing> {
    database.with(|s| s.automations())
}

#[tauri::command]
pub fn automation_pending(database: State<Database>) -> Result<i64> {
    database.with(|s| s.pending_actions())
}

#[tauri::command]
pub fn automation_results(database: State<Database>, after: i64) -> Result<Vec<ActionResult>> {
    database.with(|s| s.action_results(after))
}

#[tauri::command]
pub fn automation_history_preview(database: State<Database>, scope: Scope) -> Result<Preview> {
    database.with(|s| s.history_preview(&scope))
}

#[tauri::command]
pub fn automation_history_delete(
    database: State<Database>,
    scope: Scope,
    token: String,
) -> Result<usize> {
    database.with(|s| s.delete_history(&scope, &token))
}

#[tauri::command]
pub async fn automation_login(
    database: State<'_, Database>,
    id: i64,
    expected_detail: String,
) -> Result<()> {
    let db = database.inner().clone();
    tokio::task::spawn_blocking(move || {
        let url = db.with(|s| s.login_target(id, &expected_detail))?;
        crate::browser::chrome::send(
            &crate::browser::chrome::invoke,
            serde_json::json!({"site":"yunxiao","op":"login","url":url}),
        )?;
        Ok(())
    })
    .await
    .map_err(|_| "无法定位云效登录页面，请在原标签登录")?
}

#[tauri::command]
pub fn automation_resume(
    database: State<Database>,
    id: i64,
    expected_detail: String,
    reconcile: Option<bool>,
) -> Result<()> {
    database.with(|s| s.resume_action(id, &expected_detail, reconcile.unwrap_or(false)))
}

#[tauri::command]
pub fn automation_plugins(database: State<Database>) -> Result<Plugins> {
    database.with(|s| Plugins::read(s))
}

#[tauri::command]
pub fn automation_set_plugins(
    database: State<Database>,
    expected: Plugins,
    plugins: Plugins,
) -> Result<Plugins> {
    database.with(|s| s.update_plugins(expected, plugins))
}

// Stored rules predate this setting. Default only a *new* submission to
// background operation, never reinterpret an existing rule or a queued job.
fn submitted_rule(mut input: serde_json::Value, expected: Option<&Rule>) -> Result<Rule> {
    let invalid = || "请重新核对操作配置和执行方式".to_owned();
    let fields = input.as_object_mut().ok_or_else(invalid)?;
    fields
        .entry("backgroundOnly")
        .or_insert_with(|| expected.is_none_or(|old| old.background_only).into());
    serde_json::from_value(input).map_err(|_| invalid())
}

#[test]
fn default_background_is_applied_at_creation_not_when_reading_old_rules() {
    let legacy = serde_json::json!({
        "id":"rule", "taskId":"task", "name":"旧操作", "enabled":true, "trigger":"manual",
        "offsetMinutes":0,"workitemId":"","requireStatus":"",
        "steps":[{"kind":"openUrl","url":"https://example.org","confirm":true}]
    });
    let old: Rule = serde_json::from_value(legacy.clone()).unwrap();
    let new = submitted_rule(legacy.clone(), None).unwrap();
    assert!(new.background_only && new.validate().is_err());
    assert_eq!(submitted_rule(legacy.clone(), Some(&old)).unwrap(), old);
    assert_eq!(submitted_rule(legacy.clone(), Some(&new)).unwrap(), new);
    let mut explicit = legacy;
    explicit["backgroundOnly"] = false.into();
    assert_eq!(submitted_rule(explicit.clone(), None).unwrap(), old);
    explicit["backgroundOnly"] = "false".into();
    assert!(submitted_rule(explicit, None).is_err());
}

#[tauri::command]
pub async fn automation_save(
    database: State<'_, Database>,
    rule: serde_json::Value,
    expected: Option<Rule>,
    expected_revision: Option<String>,
    expected_task: Option<Task>,
    execution_id: Option<String>,
) -> Result<()> {
    let rule = submitted_rule(rule, expected.as_ref())?;
    let binding = automation_worker::validate_binding(&rule, expected_revision.as_deref())?;
    database.with(|s| {
        if rule.enabled {
            s.verify_owner(&rule, expected_task.as_ref())?;
        }
        s.save_automation(
            expected.as_ref(),
            Some(&rule),
            &binding,
            execution_id.as_deref(),
        )
    })
}

#[tauri::command]
pub fn automation_delete(database: State<Database>, expected: Rule) -> Result<()> {
    database.with(|s| s.change_rule(Some(&expected), None, ""))
}

#[tauri::command]
pub fn automation_start(
    database: State<Database>,
    rule_id: String,
    expected: Rule,
    execution_id: Option<String>,
) -> Result<()> {
    database.with(|s| {
        Plugins::read(s)?.check(&expected.steps)?;
        if let Some(request) = execution_id {
            if rule_id != expected.id {
                return Err("操作标识已变化".into());
            }
            return s.run_edits(&expected, &request);
        }
        s.queue_checked(&rule_id, &expected)
    })
}

#[tauri::command]
pub async fn automation_recheck(
    database: State<'_, Database>,
    id: i64,
    expected_detail: String,
) -> Result<bool> {
    automation_worker::recheck_pending(&database, id, &expected_detail).await
}

#[tauri::command]
pub fn automation_decide(
    database: State<Database>,
    id: i64,
    approve: bool,
    foreground: Option<bool>,
    expected_detail: String,
    flow_token: Option<String>,
    background_only: Option<bool>,
) -> Result<()> {
    if background_only == Some(true) || flow_token.is_some() {
        if !approve || foreground == Some(true) {
            return Err("流程授权、仅后台与前台输入选择不兼容".into());
        }
        if background_only == Some(true) {
            return database
                .with(|s| s.decide_background(id, &expected_detail, flow_token.as_deref()));
        }
        if let Some(token) = flow_token {
            return database.with(|s| s.decide_flow(id, &expected_detail, &token));
        }
    }
    if foreground == Some(true) {
        if !approve {
            return Err("仅确认执行时可选择前台输入".into());
        }
        return database.with(|s| s.decide_foreground(id, &expected_detail));
    }
    database.with(|s| s.decide_checked(id, approve, &expected_detail))
}

#[tauri::command]
pub fn automation_unlink_bug(
    database: State<Database>,
    task_id: String,
    url: String,
) -> Result<()> {
    database.with(|s| s.unlink_bug(&task_id, &url))
}

#[tauri::command]
pub fn automation_parse(
    database: State<Database>,
    prompt: String,
    background_only: Option<bool>,
) -> Result<crate::automation_ai::Draft> {
    let draft = crate::automation_language::parse(&prompt)?;
    draft.check_mode(background_only.unwrap_or(true))?;
    automation_plugins(database)?.check(&draft.steps)?;
    Ok(draft)
}

#[tauri::command]
pub fn session_candidates(
    database: State<Database>,
    task_id: String,
    date: String,
    keyword: String,
) -> Result<crate::storage::session_sources::Candidates> {
    database.with(|store| {
        if !Plugins::read(store)?.session {
            return Err("新建会话插件已停用".into());
        }
        store.session_candidates(&task_id, &date, &keyword)
    })
}

#[tauri::command]
pub async fn desktop_permission(
    database: State<'_, Database>,
) -> Result<desktop_actions::DesktopPermission> {
    automation_plugins(database)?.require_desktop()?;
    tokio::task::spawn_blocking(desktop_actions::permission)
        .await
        .map_err(|_| "无法检测桌面操作权限".into())
}

#[tauri::command]
pub async fn request_desktop_permission(database: State<'_, Database>) -> Result<()> {
    automation_plugins(database)?.require_desktop()?;
    tokio::task::spawn_blocking(desktop_actions::request_permission)
        .await
        .map_err(|_| "无法打开系统权限设置")?
}

#[tauri::command]
pub async fn desktop_info(database: State<'_, Database>) -> Result<desktop_actions::DesktopInfo> {
    automation_plugins(database)?.require_desktop()?;
    tokio::task::spawn_blocking(desktop_actions::info)
        .await
        .map_err(|_| "读取桌面应用失败")?
}

#[tauri::command]
pub async fn desktop_preflight(
    database: State<'_, Database>,
    steps: Vec<desktop_actions::Probe>,
) -> Result<Vec<desktop_actions::Report>> {
    automation_plugins(database)?.require_desktop()?;
    tokio::task::spawn_blocking(move || desktop_actions::preflight(steps))
        .await
        .map_err(|_| "桌面预检中断，请重新检查")?
}

#[tauri::command]
pub async fn desktop_targets(
    database: State<'_, Database>,
    app: String,
    kind: Kind,
) -> Result<Vec<String>> {
    automation_plugins(database)?.require_desktop()?;
    Step::validate_app(&app)?;
    if !kind.is_desktop() {
        return Err("请选择桌面操作".into());
    }
    tokio::task::spawn_blocking(move || desktop_actions::targets(&app, kind))
        .await
        .map_err(|_| "读取应用控件失败")?
}

pub fn start(app: &AppHandle, tray: TrayIcon) {
    // Subscribe before the first show. Tauri includes focus on the WebView2
    // child in these events, even when the Windows root HWND lacks key focus.
    let (focus_tx, mut focus) = tokio::sync::watch::channel(false);
    if let Some(main) = app.get_webview_window("main") {
        main.on_window_event(move |event| {
            if let tauri::WindowEvent::Focused(active) = event {
                focus_tx.send_replace(*active);
            }
        });
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let database = app.state::<Database>();
        let requests = app.state::<Requests>();
        let browser_tasks = app.state::<crate::browser_tasks::Tasks>();
        let mut initialized = false;
        let mut recover_bugs = false;
        attention::start(&app, tray, focus.clone());
        loop {
            // The watch version also detects leaving and returning during a
            // read. Never hold a watch guard across database or desktop I/O.
            let focused = *focus.borrow_and_update();
            let still_focused = || focused && matches!(focus.has_changed(), Ok(false));
            let browser_busy = browser_tasks.busy();
            let work = database.with(|s| {
                if recover_bugs {
                    s.recover_bug_jobs()?;
                    recover_bugs = false;
                }
                if !initialized && !browser_busy {
                    s.recover_actions()?;
                    initialized = true;
                }
                s.queue_due(&s.local_minute()?)?;
                s.next_dispatch(focused, browser_busy)
            });
            match work {
                Ok(Some(job)) => {
                    let can_complete = job.step().kind == crate::automation_plan::Kind::Finish;
                    if automation_worker::process_next(
                        &database,
                        &requests,
                        job,
                        still_focused,
                        Some(&browser_tasks),
                    )
                    .await
                    .is_ok()
                    {
                        if can_complete {
                            crate::shortcut::notify_task_change(&app);
                        }
                        continue;
                    }
                    // A failed receipt must never leave a job eligible for a second send.
                    initialized = false;
                }
                Ok(None) => {
                    // The same dispatcher owns all writes. Never hold a SQLite
                    // transaction during a cloud request or delay a granted step.
                    match crate::storage::bug_links::process(&database).await {
                        Ok(true) => continue,
                        Ok(false) => {}
                        Err(_) => recover_bugs = true,
                    }
                }
                Err(_) => {}
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}
