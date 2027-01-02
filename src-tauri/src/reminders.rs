//! The popup acts only on its currently visible card. The center may
//! act on a specific pending occurrence. Silence never acknowledges it.
use crate::{
    Database,
    appearance::{ReminderMaterial, WindowMaterial},
    preferences::{DisplayPreferences, Surface, Theme},
    storage::{ReminderAction, ReminderEvent, ReminderScope, Result, Store, valid_time},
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

const QUIET_HOURS: &str = "quiet_hours";

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QuietPeriod {
    enabled: bool,
    start: String,
    end: String,
}

impl QuietPeriod {
    fn new(start: &str, end: &str) -> Self {
        Self {
            enabled: false,
            start: start.into(),
            end: end.into(),
        }
    }

    fn contains(&self, time: &str) -> bool {
        let (start, end) = (self.start.as_str(), self.end.as_str());
        self.enabled
            && if start > end {
                time >= start || time < end
            } else {
                time >= start && time < end
            }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuietHours {
    night: QuietPeriod,
    lunch: QuietPeriod,
    pass_high: bool,
    pause_until: Option<String>,
}

impl Default for QuietHours {
    fn default() -> Self {
        Self {
            night: QuietPeriod::new("22:00", "07:00"),
            lunch: QuietPeriod::new("12:00", "13:30"),
            pass_high: false,
            pause_until: None,
        }
    }
}

impl QuietHours {
    fn validate(&self) -> Result<()> {
        for period in [&self.night, &self.lunch] {
            if !valid_time(&period.start) || !valid_time(&period.end) || period.start == period.end
            {
                return Err("请设置不同的开始和结束时间".into());
            }
        }
        Ok(())
    }

    fn muted(&self, now: &str) -> bool {
        let time = now.split_once(' ').map(|(_, t)| t).unwrap_or_default();
        self.night.contains(time)
            || self.lunch.contains(time)
            || self.pause_until.as_deref().is_some_and(|until| now < until)
    }

    /// Filtering happens before selecting the next card. An older silenced
    /// reminder must never block a high-priority exception.
    fn scope(&self, now: &str) -> Option<ReminderScope> {
        if !self.muted(now) {
            Some(ReminderScope::Front)
        } else {
            self.pass_high.then_some(ReminderScope::Important)
        }
    }
}

pub(crate) fn allow_attention(store: &Store) -> Result<bool> {
    Ok(!store
        .setting::<QuietHours>(QUIET_HOURS)?
        .muted(&store.local_minute()?))
}

fn card_scope(store: &Store, now: &str) -> Result<Option<ReminderScope>> {
    Ok(store.setting::<QuietHours>(QUIET_HOURS)?.scope(now))
}

fn save_hours(store: &Store, mut hours: QuietHours, pause_minutes: Option<u8>) -> Result<()> {
    hours.validate()?;
    hours.pause_until = match pause_minutes {
        None => store.setting::<QuietHours>(QUIET_HOURS)?.pause_until,
        Some(0) => None,
        Some(duration @ (30 | 60 | 120)) => Some(store.local_after_minutes(duration)?),
        _ => return Err("请选择 30、60 或 120 分钟".into()),
    };
    store.save_setting(QUIET_HOURS, &hours)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderCenter {
    now: String,
    enabled: bool,
    muted: bool,
    hours: QuietHours,
    entries: Vec<ReminderEvent>,
}

fn center(store: &Store, now: String, listing: bool) -> Result<ReminderCenter> {
    let hours: QuietHours = store.setting(QUIET_HOURS)?;
    let since = enabled_at(store)?;
    let entries = match since.as_deref() {
        Some(since) if listing => store.reminder_events(since, &now, ReminderScope::Center)?,
        _ => Vec::new(),
    };
    Ok(ReminderCenter {
        muted: hours.muted(&now),
        enabled: since.is_some(),
        now,
        hours,
        entries,
    })
}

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
        Some(since) => current_since(store, &since, now),
        None => Ok(None),
    }
}

fn current_since(store: &Store, since: &str, now: &str) -> Result<Option<ReminderEvent>> {
    match card_scope(store, now)? {
        None => Ok(None),
        Some(ReminderScope::Front) => store.next_event(since, now),
        Some(scope) => Ok(store.reminder_events(since, now, scope)?.pop()),
    }
}

fn answer(store: &mut Store, now: &str, token: &str, action: ReminderAction) -> Result<()> {
    let since = enabled_at(store)?.ok_or("提醒已关闭")?;
    match card_scope(store, now)? {
        None => Err("提醒已静音".into()),
        Some(ReminderScope::Front) => store.answer_event(&since, now, token, action),
        Some(scope) => store.answer_in_scope(&since, now, scope, token, action),
    }
}

fn only(window: &WebviewWindow, label: &str) -> Result<()> {
    if window.label() != label {
        return Err("此窗口不允许该操作".into());
    }
    Ok(())
}

#[tauri::command]
pub fn reminder_center(window: WebviewWindow, listing: bool) -> Result<ReminderCenter> {
    only(&window, "main")?;
    window
        .state::<Database>()
        .with(|store| center(store, store.local_minute()?, listing))
}

#[tauri::command]
pub fn save_quiet_hours(
    window: WebviewWindow,
    hours: QuietHours,
    pause_minutes: Option<u8>,
) -> Result<()> {
    only(&window, "main")?;
    window
        .state::<Database>()
        .with(|store| save_hours(store, hours, pause_minutes))?;
    window.state::<Wake>().0.notify_one();
    Ok(())
}

fn changed(window: &WebviewWindow) {
    crate::shortcut::notify_task_change(window.app_handle());
    window.state::<Wake>().0.notify_one();
}

#[tauri::command]
pub fn answer_center(window: WebviewWindow, token: String, action: ReminderAction) -> Result<()> {
    only(&window, "main")?;
    window.state::<Database>().with(|store| {
        let since = enabled_at(store)?.ok_or("提醒已关闭")?;
        let now = store.local_minute()?;
        store.answer_in_scope(&since, &now, ReminderScope::Center, &token, action)
    })?;
    changed(&window);
    Ok(())
}

#[tauri::command]
pub fn reminder_check(
    window: WebviewWindow,
    token: String,
    index: usize,
    done: bool,
) -> Result<()> {
    only(&window, WINDOW)?;
    window.state::<Database>().with(|store| {
        let since = enabled_at(store)?.ok_or("提醒已关闭")?;
        let now = store.local_minute()?;
        let scope = card_scope(store, &now)?.ok_or("提醒已静音")?;
        store.check_reminder_step(&since, &now, scope, &token, index, done)
    })?;
    changed(&window);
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
    changed(&window);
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
                Ok((true, current_since(store, &since, &store.local_minute()?)?))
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

    #[test]
    fn quiet_windows_are_half_open_and_interrupt_only_for_high_priority() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let mut hours = QuietHours::default();
        hours.night.enabled = true;
        hours.lunch.enabled = true;
        for time in ["22:00", "23:59", "00:00", "06:59", "12:00", "13:29"] {
            assert!(hours.muted(&format!("{DAY} {time}")));
        }
        for time in ["21:59", "07:00", "11:59", "13:30"] {
            assert!(!hours.muted(&format!("{DAY} {time}")));
        }
        let now = "2026-12-24 22:15";
        set_enabled(&store, true, NOW).unwrap();
        add(&mut store, "first", DAY, Some("22:00"));
        add(&mut store, "urgent", DAY, Some("22:15"));
        store
            .apply(
                "high",
                DAY,
                &Mutation::SetPriority {
                    id: "urgent".into(),
                    priority: crate::storage::Priority::High,
                },
            )
            .unwrap();
        let first = current(&store, now).unwrap().unwrap();
        save_hours(&store, hours.clone(), None).unwrap();
        assert!(current(&store, now).unwrap().is_none());
        assert!(answer(&mut store, now, &first.token, ReminderAction::Dismiss).is_err());
        let waiting = center(&store, now.into(), true).unwrap();
        assert!(waiting.muted);
        assert_eq!(waiting.entries.len(), 2);
        hours.pass_high = true;
        save_hours(&store, hours, None).unwrap();
        let urgent = current(&store, now).unwrap().unwrap();
        assert_eq!(urgent.task.id, "urgent");
        answer(&mut store, now, &urgent.token, ReminderAction::Dismiss).unwrap();
        assert!(current(&store, now).unwrap().is_none());
        let morning = "2026-12-25 07:00";
        assert_eq!(current(&store, morning).unwrap(), Some(first.clone()));
        answer(&mut store, morning, &first.token, ReminderAction::Dismiss).unwrap();
        assert!(current(&store, morning).unwrap().is_none());
    }

    #[test]
    fn meeting_pause_survives_reopen_and_rejects_invalid_edits() {
        let path = std::env::temp_dir().join(format!(
            "todo-quiet-{}-{}.sqlite",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let store = Store::open(&path).unwrap();
        let mut hours = QuietHours::default();
        assert!(save_hours(&store, hours.clone(), Some(31)).is_err());
        save_hours(&store, hours.clone(), Some(60)).unwrap();
        hours.night.enabled = true;
        save_hours(&store, hours.clone(), None).unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        let state = center(&store, store.local_minute().unwrap(), false).unwrap();
        assert!(state.muted && state.hours.night.enabled);
        assert!(state.hours.pause_until.as_deref().unwrap() > state.now.as_str());
        hours.lunch.start = hours.lunch.end.clone();
        assert!(save_hours(&store, hours.clone(), Some(0)).is_err());
        hours.lunch.start = "24:30".into();
        assert!(save_hours(&store, hours, Some(0)).is_err());
        assert_eq!(
            store.setting::<QuietHours>(QUIET_HOURS).unwrap(),
            state.hours
        );
        save_hours(&store, state.hours, Some(0)).unwrap();
        assert!(
            store
                .setting::<QuietHours>(QUIET_HOURS)
                .unwrap()
                .pause_until
                .is_none()
        );
        drop(store);
        std::fs::remove_file(path).unwrap();
    }
}
