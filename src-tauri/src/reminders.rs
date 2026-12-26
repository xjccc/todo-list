//! Only the currently visible occurrence can be acted on. Displaying a
//! reminder without answering it remains retryable across sleep and restarts.
use crate::{
    Database,
    appearance::{ReminderMaterial, WindowMaterial},
    preferences::{DisplayPreferences, Surface, Theme},
    storage::{ReminderAction, ReminderEvent, Result, Store},
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::Notify;

const ENABLED_AT: &str = "reminders_enabled_at";
const WINDOW: &str = "reminder";

#[derive(serde::Serialize)]
pub struct Reminder {
    #[serde(flatten)]
    event: ReminderEvent,
    now: String,
    theme: Theme,
    surface: Surface,
    material: WindowMaterial,
}

struct Wake(Notify);

fn enabled_at(store: &Store) -> Result<Option<String>> {
    store.setting(ENABLED_AT)
}

pub(crate) fn reminders_enabled(store: &Store) -> Result<bool> {
    Ok(enabled_at(store)?.is_some())
}

fn set_enabled(store: &Store, enabled: bool, now: &str) -> Result<()> {
    if reminders_enabled(store)? != enabled {
        store.save_setting(ENABLED_AT, &enabled.then_some(now))?;
    }
    Ok(())
}

pub(crate) fn current(store: &Store, now: &str) -> Result<Option<ReminderEvent>> {
    match enabled_at(store)? {
        Some(since) => store.next_event(&since, now),
        None => Ok(None),
    }
}

fn answer(store: &mut Store, now: &str, token: &str, action: ReminderAction) -> Result<()> {
    let since = enabled_at(store)?.ok_or("提醒已关闭")?;
    store.answer_event(&since, now, token, action)
}

fn only(window: &WebviewWindow, label: &str) -> Result<()> {
    if window.label() != label {
        return Err("此窗口不允许该操作".into());
    }
    Ok(())
}

#[tauri::command]
pub fn read_reminders(window: WebviewWindow) -> Result<bool> {
    only(&window, "main")?;
    window
        .state::<Database>()
        .with(|store| reminders_enabled(store))
}

#[tauri::command]
pub fn set_reminders(window: WebviewWindow, enabled: bool) -> Result<()> {
    only(&window, "main")?;
    window
        .state::<Database>()
        .with(|store| set_enabled(store, enabled, &store.local_minute()?))?;
    window.state::<Wake>().0.notify_one();
    Ok(())
}

#[tauri::command]
pub fn focus_reminder(window: WebviewWindow) -> Result<bool> {
    only(&window, "main")?;
    let card = window.get_webview_window(WINDOW).ok_or("提醒窗口不可用")?;
    if !card.is_visible().map_err(|_| "无法读取提醒窗口状态")? {
        return Ok(false);
    }
    card.set_focusable(true)
        .and_then(|_| card.set_focus())
        .map_err(|_| "无法切换到提醒窗口")?;
    Ok(true)
}

#[tauri::command]
pub fn reminder_current(window: WebviewWindow) -> Result<Option<Reminder>> {
    only(&window, WINDOW)?;
    let material = window
        .try_state::<ReminderMaterial>()
        .map(|material| material.0)
        .unwrap_or(WindowMaterial::Opaque);
    window.state::<Database>().with(|store| {
        let now = store.local_minute()?;
        let Some(event) = current(store, &now)? else {
            return Ok(None);
        };
        let display: DisplayPreferences = store.setting("display")?;
        Ok(Some(Reminder {
            event,
            now,
            theme: display.theme,
            surface: display.surface,
            material,
        }))
    })
}

#[tauri::command]
pub fn reminder_dismiss(
    window: WebviewWindow,
    token: String,
    action: ReminderAction,
) -> Result<()> {
    only(&window, WINDOW)?;
    window.state::<Database>().with(|store| {
        let now = store.local_minute()?;
        answer(store, &now, &token, action)
    })?;
    crate::shortcut::notify_task_change(window.app_handle());
    window.state::<Wake>().0.notify_one();
    Ok(())
}

fn update_window(
    window: &WebviewWindow,
    previous: &mut Option<ReminderEvent>,
    next: Option<ReminderEvent>,
    retry_event: bool,
) -> tauri::Result<()> {
    if *previous != next {
        if let Some(event) = previous.as_ref()
            && next
                .as_ref()
                .is_none_or(|new| new.occurrence != event.occurrence)
        {
            crate::effect::cancel_due(window.app_handle(), &event.occurrence);
        }
        match (previous.is_some(), next.is_some()) {
            (false, true) => {
                if let Err(error) = crate::effect::position_card(window) {
                    eprintln!("{error}");
                    let _ = window.center();
                }
                // A previous keyboard visit must not let the next popup take focus.
                window.set_focusable(false)?;
                window.show()?;
            }
            (true, false) => window.hide()?,
            _ => {}
        }
        // Keep visibility accurate even if dispatching the follow-up fails.
        *previous = next;
    } else if !retry_event {
        return Ok(());
    }
    window.emit_to(WINDOW, "reminder-changed", ())
}

pub fn start(app: &AppHandle) {
    app.manage(Wake(Notify::new()));
    let Some(window) = app.get_webview_window(WINDOW) else {
        eprintln!("到期提醒窗口不可用");
        return;
    };
    // A single native worker owns visibility even while all webviews are
    // throttled. Never dispatch a window operation under the database lock.
    tauri::async_runtime::spawn(async move {
        let mut previous = None;
        let mut read_failed = false;
        let mut retry_event = false;
        let wake = window.state::<Wake>();
        loop {
            let pending = window.state::<Database>().with(|store| {
                let Some(since) = enabled_at(store)? else {
                    return Ok((false, None));
                };
                Ok((true, store.next_event(&since, &store.local_minute()?)?))
            });
            let (enabled, next) = match pending {
                Ok(result) => {
                    read_failed = false;
                    result
                }
                Err(error) => {
                    if !read_failed {
                        eprintln!("读取到期提醒失败：{error}");
                    }
                    read_failed = true;
                    (true, None)
                }
            };
            let result = update_window(&window, &mut previous, next, retry_event);
            if !retry_event && let Err(error) = &result {
                eprintln!("更新到期提醒窗口失败：{error}");
            }
            retry_event = result.is_err();
            if !retry_event && !enabled {
                // notify_one retains a permit even when enabling races this wait.
                wake.0.notified().await;
                continue;
            }
            let _ = tokio::time::timeout(Duration::from_secs(1), wake.0.notified()).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Mutation;
    use std::{path::Path, sync::Barrier};

    const DAY: &str = "2026-12-24";
    const NOW: &str = "2026-12-24 10:00";

    fn add(store: &mut Store, id: &str, date: &str, time: Option<&str>) {
        store
            .apply(
                id,
                DAY,
                &Mutation::Create {
                    id: id.into(),
                    title: id.into(),
                    due_date: Some(date.into()),
                    due_time: time.map(str::to_owned),
                },
            )
            .unwrap();
    }

    #[test]
    fn activation_is_opt_in_and_catch_up_is_bounded() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        add(&mut store, "date-only", DAY, None);
        add(&mut store, "older", "2026-12-23", Some("09:59"));
        add(&mut store, "yesterday", "2026-12-23", Some("10:00"));
        add(&mut store, "today", DAY, Some("10:00"));
        assert_eq!(current(&store, NOW).unwrap(), None);
        set_enabled(&store, true, "2026-12-22 10:00").unwrap();
        set_enabled(&store, true, NOW).unwrap();
        assert_eq!(current(&store, NOW).unwrap().unwrap().task.id, "yesterday");
        set_enabled(&store, false, NOW).unwrap();
        assert_eq!(current(&store, NOW).unwrap(), None);
        set_enabled(&store, true, NOW).unwrap();
        let today = current(&store, NOW).unwrap().unwrap();
        assert_eq!(today.task.id, "today");
        answer(&mut store, NOW, &today.token, ReminderAction::Dismiss).unwrap();
        assert_eq!(current(&store, NOW).unwrap(), None);
    }

    #[test]
    fn live_mutations_invalidate_stale_reminders() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        set_enabled(&store, true, NOW).unwrap();
        for id in ["edited", "deleted", "done"] {
            add(&mut store, id, DAY, Some("10:00"));
        }
        store
            .apply(
                "rename",
                DAY,
                &Mutation::Rename {
                    id: "edited".into(),
                    expected: Some(current(&store, NOW).unwrap().unwrap().task),
                    title: "changed".into(),
                },
            )
            .unwrap();
        let edited = current(&store, NOW).unwrap().unwrap();
        assert_eq!(edited.task.title, "changed");
        store
            .apply(
                "move",
                DAY,
                &Mutation::Reschedule {
                    id: "edited".into(),
                    due_date: Some(DAY.into()),
                    due_time: Some("10:01".into()),
                    remind_before: None,
                    expected: None,
                },
            )
            .unwrap();
        assert!(answer(&mut store, NOW, &edited.token, ReminderAction::Complete).is_err());
        let deleted = current(&store, NOW).unwrap().unwrap().task;
        assert_eq!(deleted.id, "deleted");
        store
            .apply(
                "delete",
                DAY,
                &Mutation::Delete {
                    id: deleted.id.clone(),
                    expected: Some(deleted),
                },
            )
            .unwrap();
        assert_eq!(current(&store, NOW).unwrap().unwrap().task.id, "done");
        store
            .apply(
                "complete",
                DAY,
                &Mutation::Complete {
                    id: "done".into(),
                    expected: Some(current(&store, NOW).unwrap().unwrap().task),
                    completed: true,
                },
            )
            .unwrap();
        assert_eq!(current(&store, NOW).unwrap(), None);
        let later = "2026-12-24 10:01";
        let changed = current(&store, later).unwrap().unwrap();
        assert_eq!(changed.task.id, "edited");
        assert!(answer(&mut store, later, &edited.token, ReminderAction::Dismiss).is_err());
        answer(&mut store, later, &changed.token, ReminderAction::Dismiss).unwrap();
        assert_eq!(current(&store, later).unwrap(), None);
    }

    #[test]
    fn racing_dismissals_only_consume_one_task_even_across_restart() {
        let path = std::env::temp_dir().join(format!(
            "todo-reminders-{}-{}.sqlite",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let database = Database::new(path.clone());
        let first_token = database
            .with(|store| {
                assert_eq!(store.local_minute()?.len(), 16);
                set_enabled(store, true, NOW)?;
                add(store, "one", DAY, Some("10:00"));
                add(store, "two", DAY, Some("10:00"));
                Ok(current(store, NOW)?.unwrap().token)
            })
            .unwrap();
        let start = Barrier::new(2);
        std::thread::scope(|scope| {
            let attempt = || {
                start.wait();
                database.with(|store| answer(store, NOW, &first_token, ReminderAction::Dismiss))
            };
            let first = scope.spawn(attempt);
            let second = scope.spawn(attempt);
            assert_ne!(
                first.join().unwrap().is_ok(),
                second.join().unwrap().is_ok()
            );
        });
        drop(database);
        let store = Store::open(&path).unwrap();
        assert_eq!(current(&store, NOW).unwrap().unwrap().task.id, "two");
        assert!(store.tasks().unwrap().iter().all(|t| !t.completed));
        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn snooze_reissues_only_the_live_occurrence_and_never_changes_its_deadline() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        set_enabled(&store, true, NOW).unwrap();
        add(&mut store, "meeting", DAY, Some("10:15"));
        let expected = store.tasks().unwrap().pop().unwrap();
        let mut schedule = expected.schedule.clone();
        schedule.remind_before = Some(15);
        store
            .apply("lead", DAY, &Mutation::Schedule { expected, schedule })
            .unwrap();
        let event = current(&store, NOW).unwrap().unwrap();
        assert!(!event.follow_up);
        answer(&mut store, NOW, &event.token, ReminderAction::Snooze).unwrap();
        let later = "2026-12-24 10:10";
        assert!(current(&store, "2026-12-24 10:09").unwrap().is_none());
        let second = current(&store, later).unwrap().unwrap();
        assert_ne!(second.token, event.token);
        assert_eq!(second.task.due_time.as_deref(), Some("10:15"));
        assert!(answer(&mut store, later, &event.token, ReminderAction::Complete).is_err());
        answer(&mut store, later, &second.token, ReminderAction::Snooze).unwrap();
        let final_time = "2026-12-24 10:15";
        let third = current(&store, final_time).unwrap().unwrap();
        assert_eq!(third.fire_at, final_time);
        answer(
            &mut store,
            final_time,
            &third.token,
            ReminderAction::Complete,
        )
        .unwrap();
        assert!(current(&store, final_time).unwrap().is_none());
        assert!(store.tasks().unwrap()[0].completed);
    }
}
