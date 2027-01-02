//! Observe terminal receipts even when the webview is hidden or the dispatcher
//! is awaiting a model. Request attention once per batch, never show a window.
use crate::{
    Database, reminders,
    storage::{Result, Store},
};
use std::time::Duration;
use tauri::{AppHandle, Manager, UserAttentionType, tray::TrayIcon};
use tokio::sync::watch;

#[derive(Default)]
struct Attention {
    latest: Option<i64>,
    pending: i64,
    marked: bool,
    waiting: Option<String>,
}

impl Attention {
    fn poll(&mut self, store: &Store, focused: bool, waiting: Option<String>) -> Result<bool> {
        let warning = store.latest_action_warning()?;
        let pending = store.pending_actions()?;
        let fresh = self.latest.is_some_and(|seq| warning > seq);
        let allowed = (fresh || self.marked || pending > 0 || waiting.is_some())
            && reminders::allow_attention(store)?;

        // A quiet period consumes the attention signal only. Unread results
        // remain available in the main window. Resuming or clearing a run can
        // remove its receipt, but must never rewind the notification cursor.
        let latest = warning.max(self.latest.unwrap_or_default());
        self.latest = Some(latest);
        self.marked = allowed && !focused && warning == latest && (fresh || self.marked);
        let intervention = waiting.is_some() && waiting != self.waiting;
        let notify = allowed && !focused && (fresh || pending > self.pending || intervention);
        self.pending = if allowed { pending } else { 0 };
        self.waiting = if allowed { waiting } else { None };
        Ok(notify)
    }
}

fn set_marker(tray: &TrayIcon, marked: bool, waiting: bool) -> tauri::Result<()> {
    // The Dock icon is hidden by default. Keep a visible cue in the menu bar.
    #[cfg(target_os = "macos")]
    tray.set_title(if waiting {
        Some("?")
    } else {
        marked.then_some("!")
    })?;
    tray.set_tooltip(Some(if waiting {
        "待办清单 · Chrome 等待授权或继续，请查看扩展"
    } else if marked {
        "待办清单 · 操作失败或结果待核对，请查看执行中心"
    } else {
        "待办清单"
    }))
}

pub(super) fn start(app: &AppHandle, tray: TrayIcon, mut focus: watch::Receiver<bool>) {
    // Take the baseline before recover_actions marks interrupted writes unknown.
    let mut attention = Attention {
        latest: app
            .state::<Database>()
            .with(|s| s.latest_action_warning())
            .ok(),
        ..Attention::default()
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let database = app.state::<Database>();
        let tasks = app.state::<crate::browser_tasks::Tasks>();
        let mut applied_marker = Some((false, false));
        loop {
            // Also clear the marker for a short visit between two polls.
            if focus.has_changed().unwrap_or(false) {
                attention.marked = false;
            }
            let focused = *focus.borrow_and_update();
            let waiting = tasks.waiting_job();
            if let Ok(notify) = database.with(|s| attention.poll(s, focused, waiting)) {
                // All native UI calls run outside the SQLite lock. A tray-only
                // window may have no taskbar button to flash on Windows.
                if notify && let Some(main) = app.get_webview_window("main") {
                    let _ = main.request_user_attention(Some(UserAttentionType::Informational));
                }
                let marker = (attention.marked, attention.waiting.is_some() && !focused);
                if applied_marker != Some(marker) {
                    applied_marker = set_marker(&tray, marker.0, marker.1).ok().map(|_| marker);
                }
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::automation_history::Scope;
    use std::path::Path;

    fn fixture() -> Result<Store> {
        let mut store = Store::open(Path::new(":memory:"))?;
        let create = serde_json::from_str(
            r#"{"type":"createBatch","items":[{"id":"task","title":"私有标题"}]}"#,
        )
        .unwrap();
        store.apply("add", "2027-01-02", &create)?;
        let rule = serde_json::from_str(
            r#"{"id":"rule","taskId":"task","name":"草稿","enabled":true,"trigger":"manual",
                "offsetMinutes":0,"workitemId":"","requireStatus":"",
                "steps":[{"kind":"draft","text":"正文","confirm":false}]}"#,
        )
        .unwrap();
        store.change_rule(None, Some(&rule), "")?;
        Ok(store)
    }

    fn finish(store: &Store, status: &str) -> Result<()> {
        store.queue_manual("rule")?;
        let job = store.next_work()?.unwrap();
        store.end_action(job.run.id, status, "仅执行中心可见", "私有输出")
    }

    #[test]
    fn hidden_worker_batches_alerts_and_never_replays_deleted_or_old_failures() -> Result<()> {
        let mut store = fixture()?;
        finish(&store, "failed")?;
        let mut attention = Attention::default();
        assert!(!attention.poll(&store, false, None)?); // old result on startup
        for status in ["skipped", "cancelled", "succeeded"] {
            finish(&store, status)?;
            assert!(!attention.poll(&store, false, None)?);
        }
        finish(&store, "failed")?;
        finish(&store, "succeeded")?;
        assert!(attention.poll(&store, false, None)? && attention.marked);
        assert!(!attention.poll(&store, false, None)? && attention.marked);
        finish(&store, "unknown")?;
        assert!(attention.poll(&store, false, None)?);
        let scope = Scope::All {};
        let preview = store.history_preview(&scope)?;
        store.delete_history(&scope, &preview.token)?;
        assert!(!attention.poll(&store, false, None)? && !attention.marked);
        finish(&store, "unknown")?;
        assert!(attention.poll(&store, false, None)? && attention.marked);
        assert!(!attention.poll(&store, true, None)? && !attention.marked);
        finish(&store, "failed")?;
        assert!(!attention.poll(&store, true, None)?);
        assert!(!attention.poll(&store, false, None)? && !attention.marked);
        Ok(())
    }

    #[test]
    fn chrome_intervention_alerts_once_without_repeating_during_a_pause() -> Result<()> {
        let store = fixture()?;
        let mut attention = Attention::default();
        let job = || Some("opaque-job".to_owned());
        assert!(attention.poll(&store, false, job())?);
        assert!(!attention.marked && attention.waiting.is_some());
        assert!(!attention.poll(&store, false, job())?);
        assert!(!attention.poll(&store, false, None)?);
        assert!(attention.waiting.is_none());
        assert!(!attention.poll(&store, true, job())?);
        assert!(!attention.poll(&store, false, job())?);
        let mut paused = serde_json::to_value(reminders::QuietHours::default()).unwrap();
        paused["pauseUntil"] = "9999-01-01 12:00".into();
        store.save_setting("quiet_hours", &paused)?;
        assert!(!attention.poll(&store, false, Some("other".into()))?);
        assert!(attention.waiting.is_none());
        Ok(())
    }

    #[test]
    fn quiet_alerts_stay_in_history_and_pending_approvals_still_get_attention() -> Result<()> {
        let mut store = fixture()?;
        let mut attention = Attention::default();
        assert!(!attention.poll(&store, false, None)?);
        let normal = reminders::QuietHours::default();
        let mut paused = serde_json::to_value(&normal).unwrap();
        paused["pauseUntil"] = "9999-01-01 12:00".into();
        store.save_setting("quiet_hours", &paused)?;
        finish(&store, "failed")?;
        assert!(!attention.poll(&store, false, None)? && !attention.marked);
        store.save_setting("quiet_hours", &normal)?;
        assert!(!attention.poll(&store, false, None)? && !attention.marked);
        assert_eq!(store.action_results(0)?.len(), 1);
        store.queue_manual("rule")?;
        let job = store.next_work()?.unwrap();
        let minute = &job.run.scheduled_at;
        assert!(!store.authorize(&job, "预览", minute)?);
        assert!(attention.poll(&store, false, None)? && !attention.marked);
        assert!(!attention.poll(&store, false, None)?);
        store.decide_checked(job.run.id, true, "预览")?;
        assert!(store.authorize(&store.next_work()?.unwrap(), "预览", minute)?);
        store.recover_actions()?;
        assert!(attention.poll(&store, false, None)? && attention.marked);
        assert!(!attention.poll(&store, false, None)? && store.next_work()?.is_none());
        Ok(())
    }
}
