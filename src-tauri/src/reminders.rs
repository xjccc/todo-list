//! A reminder belongs to one task and one local deadline. Only an explicit
//! dismissal consumes it; merely displaying the window is retryable.
use crate::{
    Database,
    appearance::{ReminderMaterial, WindowMaterial},
    preferences::{DisplayPreferences, Surface, Theme},
    storage::{Result, Store, Task},
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::Notify;

const ENABLED_AT: &str = "reminders_enabled_at";
const WINDOW: &str = "reminder";

#[derive(serde::Serialize)]
pub struct Reminder {
    task: Task,
    theme: Theme,
    surface: Surface,
    material: WindowMaterial,
}

struct Wake(Notify);

fn enabled_at(store: &Store) -> Result<Option<String>> {
    store.setting(ENABLED_AT)
}

fn set_enabled(store: &Store, enabled: bool, now: &str) -> Result<()> {
    if enabled_at(store)?.is_some() != enabled {
        store.save_setting(ENABLED_AT, &enabled.then_some(now))?;
    }
    Ok(())
}

pub(crate) fn current(store: &Store, now: &str) -> Result<Option<Task>> {
    match enabled_at(store)? {
        Some(since) => store.next_reminder(&since, now),
        None => Ok(None),
    }
}

fn dismiss(store: &mut Store, now: &str, id: &str, date: &str, time: &str) -> Result<()> {
    // Under Database::with, a task edit or a delayed second click cannot
    // accidentally consume the next reminder or a rescheduled deadline.
    let matches = current(store, now)?.is_some_and(|task| {
        task.id == id
            && task.due_date.as_deref() == Some(date)
            && task.due_time.as_deref() == Some(time)
    });
    if !matches {
        return Err("提醒已更新，请查看当前提醒".into());
    }
    store.dismiss_reminder(id, &format!("{date} {time}"), now)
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
        .with(|store| Ok(enabled_at(store)?.is_some()))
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
        let Some(task) = current(store, &store.local_minute()?)? else {
            return Ok(None);
        };
        let display: DisplayPreferences = store.setting("display")?;
        Ok(Some(Reminder {
            task,
            theme: display.theme,
            surface: display.surface,
            material,
        }))
    })
}

#[tauri::command]
pub fn reminder_dismiss(
    window: WebviewWindow,
    id: String,
    due_date: String,
    due_time: String,
) -> Result<()> {
    only(&window, WINDOW)?;
    window.state::<Database>().with(|store| {
        let now = store.local_minute()?;
        dismiss(store, &now, &id, &due_date, &due_time)
    })?;
    window.state::<Wake>().0.notify_one();
    Ok(())
}

fn update_window(
    window: &WebviewWindow,
    previous: &mut Option<Task>,
    next: Option<Task>,
    retry_event: bool,
) -> tauri::Result<()> {
    if *previous != next {
        if let Some(task) = previous.as_ref() {
            if next.as_ref().is_none_or(|new| {
                new.id != task.id || new.due_date != task.due_date || new.due_time != task.due_time
            }) {
                crate::effect::cancel_due(window.app_handle(), task);
            }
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
                Ok((true, store.next_reminder(&since, &store.local_minute()?)?))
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
        assert_eq!(current(&store, NOW).unwrap().unwrap().id, "yesterday");
        set_enabled(&store, false, NOW).unwrap();
        assert_eq!(current(&store, NOW).unwrap(), None);
        set_enabled(&store, true, NOW).unwrap();
        assert_eq!(current(&store, NOW).unwrap().unwrap().id, "today");
        dismiss(&mut store, NOW, "today", DAY, "10:00").unwrap();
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
                    title: "changed".into(),
                },
            )
            .unwrap();
        assert_eq!(current(&store, NOW).unwrap().unwrap().title, "changed");
        store
            .apply(
                "move",
                DAY,
                &Mutation::Reschedule {
                    id: "edited".into(),
                    due_date: Some(DAY.into()),
                    due_time: Some("10:01".into()),
                    expected: None,
                },
            )
            .unwrap();
        assert!(dismiss(&mut store, NOW, "edited", DAY, "10:00").is_err());
        let deleted = current(&store, NOW).unwrap().unwrap();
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
        assert_eq!(current(&store, NOW).unwrap().unwrap().id, "done");
        store
            .apply(
                "complete",
                DAY,
                &Mutation::Complete {
                    id: "done".into(),
                    completed: true,
                },
            )
            .unwrap();
        assert_eq!(current(&store, NOW).unwrap(), None);
        let later = "2026-12-24 10:01";
        assert_eq!(current(&store, later).unwrap().unwrap().id, "edited");
        assert!(dismiss(&mut store, later, "edited", DAY, "10:00").is_err());
        dismiss(&mut store, later, "edited", DAY, "10:01").unwrap();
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
        database
            .with(|store| {
                assert_eq!(store.local_minute()?.len(), 16);
                set_enabled(store, true, NOW)?;
                add(store, "one", DAY, Some("10:00"));
                add(store, "two", DAY, Some("10:00"));
                Ok(())
            })
            .unwrap();
        let start = Barrier::new(2);
        std::thread::scope(|scope| {
            let attempt = || {
                start.wait();
                database.with(|store| dismiss(store, NOW, "one", DAY, "10:00"))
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
        assert_eq!(current(&store, NOW).unwrap().unwrap().id, "two");
        assert!(store.tasks().unwrap().iter().all(|t| !t.completed));
        drop(store);
        std::fs::remove_file(path).unwrap();
    }
}
