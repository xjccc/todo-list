//! One occurrence per task deadline (including lead) or follow-up.
//! Snoozing moves the occurrence; the underlying task deadline is unchanged.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderEvent {
    pub task: Task,
    pub token: String,
    pub occurrence: String,
    pub fire_at: String,
    pub follow_up: bool,
    #[serde(skip)]
    key: String,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReminderAction {
    Dismiss,
    Snooze,
    Complete,
}

/// Window commands may only act on the visible card. The main window can
/// select another live event, including one already scheduled for later.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReminderScope {
    Front,
    Important,
    Center,
}

const EVENTS: &str = "
    WITH eligible AS (
        SELECT * FROM scheduled_alerts
        WHERE fire_at BETWEEN max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day')) AND ?2
        UNION ALL
        -- If the lead was outside the catch-up window, use the deadline once.
        -- Keep the original key so one answer covers both paths.
        SELECT id, due_date || ' ' || due_time || '/' || remind_before,
               due_date || ' ' || due_time, 0
        FROM tasks
        WHERE completed=0 AND remind_before IS NOT NULL
          AND (due_date || ' ' || due_time) BETWEEN max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day')) AND ?2
          AND alert_at < max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day'))
          AND (waiting_until IS NULL OR alert_at > waiting_until)
    ), pending AS (
        SELECT a.* FROM eligible a
        WHERE NOT EXISTS (
            SELECT 1 FROM reminder_dismissals d
            WHERE d.deadline=a.deadline AND d.task_id=a.task_id
              -- An expired snooze outside this window was never acknowledged.
              AND (d.snooze_at IS NULL OR d.snooze_at >= max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day')))
        )
        UNION ALL
        SELECT * FROM snoozed_alerts
        WHERE fire_at BETWEEN max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day')) AND ?2
        UNION ALL
        SELECT * FROM snoozed_alerts WHERE ?3 AND fire_at > ?2
    )
    SELECT t.*, p.fire_at, p.follow_up, p.deadline
    FROM pending p JOIN tasks t ON t.id=p.task_id
    WHERE NOT ?4 OR t.priority = 2
    ORDER BY p.fire_at, t.created_order, p.follow_up LIMIT ?5";

fn events_on(
    db_conn: &Connection,
    enabled_at: &str,
    now: &str,
    scope: ReminderScope,
) -> Result<Vec<ReminderEvent>> {
    if !schedule::valid_minute(enabled_at) || !schedule::valid_minute(now) {
        return Err("提醒时间无效".into());
    }
    let mut query = db(db_conn.prepare_cached(EVENTS))?;
    let center = scope == ReminderScope::Center;
    let mut rows = db(query.query(params![
        enabled_at,
        now,
        center,
        scope == ReminderScope::Important,
        if center { -1 } else { 1 }
    ]))?;
    let mut events = Vec::new();
    while let Some(row) = db(rows.next())? {
        let task = db(read_task(row))?;
        let fire_at: String = db(row.get("fire_at"))?;
        let key: String = db(row.get("deadline"))?;
        // Bind actions to the task, schedule, postponement and activation.
        let token = serialized_hash(&(&task, &fire_at, &key, enabled_at))?;
        events.push(ReminderEvent {
            occurrence: format!("{}|{key}|{fire_at}", task.id),
            task,
            token,
            fire_at,
            follow_up: db(row.get("follow_up"))?,
            key,
        });
    }
    Ok(events)
}

fn selected_event(
    tx: &Transaction<'_>,
    enabled_at: &str,
    now: &str,
    scope: ReminderScope,
    token: &str,
) -> Result<ReminderEvent> {
    events_on(tx, enabled_at, now, scope)?
        .into_iter()
        .find(|event| event.token == token)
        .ok_or_else(|| "提醒已更新，请查看当前提醒".into())
}

fn snooze_time(tx: &Transaction<'_>, event: &ReminderEvent, now: &str) -> Result<String> {
    let next: Option<String> = db(tx.query_row(
        "SELECT strftime('%Y-%m-%d %H:%M',?1,'+10 minutes')",
        [now],
        |r| r.get(0),
    ))?;
    let next = next.ok_or("稍后提醒超出可用日期范围")?;
    if !event.follow_up
        && let (Some(date), Some(time)) = (&event.task.due_date, &event.task.due_time)
    {
        let due = format!("{date} {time}");
        if now < due.as_str() && due < next {
            return Ok(due);
        }
    }
    Ok(next)
}

impl Store {
    pub fn local_after_minutes(&self, duration: u8) -> Result<String> {
        db(self.connection.query_row(
            "SELECT strftime('%Y-%m-%d %H:%M', 'now', '+' || ?1 || ' minutes', 'localtime')",
            [duration],
            |row| row.get(0),
        ))
    }

    pub fn next_event(&self, enabled_at: &str, now: &str) -> Result<Option<ReminderEvent>> {
        Ok(self
            .reminder_events(enabled_at, now, ReminderScope::Front)?
            .pop())
    }

    pub fn reminder_events(
        &self,
        enabled_at: &str,
        now: &str,
        scope: ReminderScope,
    ) -> Result<Vec<ReminderEvent>> {
        events_on(&self.connection, enabled_at, now, scope)
    }

    pub fn check_reminder_step(
        &mut self,
        enabled_at: &str,
        now: &str,
        scope: ReminderScope,
        token: &str,
        index: usize,
        done: bool,
    ) -> Result<()> {
        if scope == ReminderScope::Center {
            return Err("请在当前提醒卡片操作".into());
        }
        let tx = db(self.connection.transaction())?;
        let event = selected_event(&tx, enabled_at, now, scope, token)?;
        let mut next = event.task.schedule.clone();
        next.checklist.get_mut(index).ok_or("准备事项已变化")?.done = done;
        if schedule::save(&tx, &now[..10], &event.task, &next)? > 0 {
            record_daily_snapshot(&tx, &now[..10])?;
        }
        db(tx.commit())
    }

    pub fn snoozes(&self) -> Result<HashMap<String, String>> {
        // Walk only the sparse snooze index, earliest occurrence first.
        let mut query = db(self
            .connection
            .prepare_cached("SELECT task_id, fire_at FROM snoozed_alerts ORDER BY fire_at"))?;
        let rows = db(query.query_map([], |row| Ok((row.get(0)?, row.get(1)?))))?;
        let mut result = HashMap::new();
        for row in rows {
            let (id, minute) = db(row)?;
            result.entry(id).or_insert(minute);
        }
        Ok(result)
    }

    pub fn answer_event(
        &mut self,
        enabled_at: &str,
        now: &str,
        token: &str,
        action: ReminderAction,
    ) -> Result<()> {
        self.answer_in_scope(enabled_at, now, ReminderScope::Front, token, action)
    }

    pub fn answer_in_scope(
        &mut self,
        enabled_at: &str,
        now: &str,
        scope: ReminderScope,
        token: &str,
        action: ReminderAction,
    ) -> Result<()> {
        let tx = db(self.connection.transaction())?;
        let event = selected_event(&tx, enabled_at, now, scope, token)?;
        let snooze = match action {
            ReminderAction::Snooze if event.fire_at.as_str() > now => {
                return Err("已设置稍后提醒".into());
            }
            ReminderAction::Snooze => Some(snooze_time(&tx, &event, now)?),
            ReminderAction::Dismiss | ReminderAction::Complete => None,
        };
        db(tx.execute(
            "DELETE FROM reminder_dismissals
             WHERE deadline < strftime('%Y-%m-%d %H:%M', ?1, '-1 day')
               AND (snooze_at IS NULL OR snooze_at < strftime('%Y-%m-%d %H:%M', ?1, '-1 day'))",
            [now],
        ))?;
        db(tx.execute(
            "INSERT INTO reminder_dismissals(deadline,task_id,snooze_at) VALUES(?1,?2,?3)
             ON CONFLICT(deadline,task_id) DO UPDATE SET snooze_at=excluded.snooze_at",
            params![event.key, event.task.id, snooze],
        ))?;
        if event.follow_up && snooze.is_none() {
            // Ending an acknowledged wait must not replay the reminder it superseded.
            // Use the original follow-up minute, even if the card was snoozed.
            db(tx.execute(
                "INSERT INTO reminder_dismissals(deadline,task_id)
                 SELECT due_date || ' ' || due_time || coalesce('/' || remind_before, ''), id
                 FROM tasks WHERE id=?1 AND alert_at <= waiting_until
                 ON CONFLICT(deadline,task_id) DO NOTHING",
                [&event.task.id],
            ))?;
        }
        if matches!(action, ReminderAction::Complete) {
            // selected_event verified the local minute and the entire task snapshot.
            let day = &now[..10];
            if repeat::complete(&tx, &event.task.id, true, day)? > 0 {
                record_daily_snapshot(&tx, day)?;
            }
        }
        db(tx.commit())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ReminderAction::{Dismiss, Snooze};

    const DAY: &str = "2026-12-26";
    const ENABLED: &str = "2026-12-24 12:00";
    const LEAD: &str = "2026-12-26 14:45";
    const DUE: &str = "2026-12-26 15:00";

    fn meeting(lead: u32) -> Store {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let item = NewTask {
            id: "meeting".into(),
            title: "开会".into(),
            due_date: Some(DAY.into()),
            due_time: Some("15:00".into()),
            schedule: Schedule {
                remind_before: Some(lead),
                ..Schedule::default()
            },
        };
        store
            .apply("add", DAY, &Mutation::CreateBatch { items: vec![item] })
            .unwrap();
        store
    }

    fn follow_at(store: &mut Store, operation: &str, minute: Option<&str>) {
        let expected = store.tasks().unwrap().remove(0);
        let schedule = Schedule {
            waiting_until: minute.map(str::to_owned),
            ..expected.schedule.clone()
        };
        store
            .apply(operation, DAY, &Mutation::Schedule { expected, schedule })
            .unwrap();
    }

    #[test]
    fn missed_snooze_still_allows_one_deadline_after_reactivation_or_long_sleep() {
        for (lead, first, since) in [
            (15, LEAD, "2026-12-26 14:57"),
            (2880, "2026-12-24 15:00", ENABLED),
        ] {
            let mut store = meeting(lead);
            let card = store.next_event(ENABLED, first).unwrap().unwrap();
            store
                .answer_event(ENABLED, first, &card.token, Snooze)
                .unwrap();
            assert!(
                store
                    .next_event(since, "2026-12-26 14:59")
                    .unwrap()
                    .is_none()
            );
            let due = store
                .next_event(since, DUE)
                .unwrap()
                .expect("missed snooze must not silence the deadline");
            assert_eq!(due.fire_at, DUE);
            store.answer_event(since, DUE, &due.token, Dismiss).unwrap();
            assert!(store.next_event(since, DUE).unwrap().is_none());
        }
    }

    #[test]
    fn live_snoozes_and_dismissals_suppress_deadline_fallback() {
        let mut store = meeting(15);
        let first = store.next_event(ENABLED, LEAD).unwrap().unwrap();
        store
            .answer_event(ENABLED, LEAD, &first.token, Snooze)
            .unwrap();
        let since = "2026-12-26 14:55";
        let card = store.next_event(since, DUE).unwrap().unwrap();
        assert_eq!(card.fire_at, since);
        store.answer_event(since, DUE, &card.token, Snooze).unwrap();
        assert!(store.next_event(since, DUE).unwrap().is_none());
        let later = "2026-12-26 15:10";
        let card = store.next_event(since, later).unwrap().unwrap();
        assert_eq!(card.fire_at, later);
        store
            .answer_event(since, later, &card.token, Dismiss)
            .unwrap();
        assert!(store.next_event(since, later).unwrap().is_none());
    }

    #[test]
    fn ending_acknowledged_wait_does_not_revive_a_superseded_deadline() {
        for (follow, keep_lead) in [
            ("2026-12-26 14:40", true),
            (LEAD, false),
            ("2026-12-26 14:50", false),
        ] {
            let mut store = meeting(15);
            follow_at(&mut store, "wait", Some(follow));
            let card = store.next_event(ENABLED, follow).unwrap().unwrap();
            assert!(card.follow_up);
            store
                .answer_event(ENABLED, follow, &card.token, Dismiss)
                .unwrap();
            assert!(store.next_event(ENABLED, follow).unwrap().is_none());
            follow_at(&mut store, "end", None);
            let next = store.next_event(ENABLED, DUE).unwrap();
            assert_eq!(
                next.map(|e| e.fire_at).as_deref(),
                keep_lead.then_some(LEAD),
                "{follow}"
            );
        }
    }

    #[test]
    fn center_can_select_a_specific_pending_or_snoozed_card_without_advancing_others() {
        let mut store = meeting(15);
        follow_at(&mut store, "wait", Some("2026-12-26 14:30"));
        let scope = ReminderScope::Center;
        let entries = store.reminder_events(ENABLED, LEAD, scope).unwrap();
        assert_eq!(entries.len(), 2);
        let first = &entries[0];
        let second = &entries[1];
        assert!(first.follow_up && !second.follow_up);
        assert!(
            store
                .answer_event(ENABLED, LEAD, &second.token, Dismiss)
                .is_err()
        );
        store
            .answer_in_scope(ENABLED, LEAD, scope, &second.token, Snooze)
            .unwrap();
        let updated = store.reminder_events(ENABLED, LEAD, scope).unwrap();
        assert_eq!(updated[0], *first);
        assert_eq!(updated[1].fire_at, "2026-12-26 14:55");
        assert!(
            store
                .answer_in_scope(ENABLED, LEAD, scope, &second.token, Dismiss)
                .is_err()
        );
        assert!(
            store
                .answer_in_scope(ENABLED, LEAD, scope, &updated[1].token, Snooze)
                .is_err()
        );
        store
            .answer_in_scope(ENABLED, LEAD, scope, &updated[1].token, Dismiss)
            .unwrap();
        assert_eq!(
            store.reminder_events(ENABLED, DUE, scope).unwrap(),
            vec![first.clone()]
        );
        store
            .answer_event(ENABLED, DUE, &first.token, Dismiss)
            .unwrap();
        assert!(
            store
                .reminder_events(ENABLED, DUE, scope)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn checking_preparations_invalidates_stale_buttons_without_dismissing_the_card() {
        let mut store = meeting(15);
        let expected = store.tasks().unwrap().remove(0);
        let mut schedule = expected.schedule.clone();
        schedule.checklist.push(ChecklistItem {
            text: "带上合同".into(),
            done: false,
        });
        store
            .apply("items", DAY, &Mutation::Schedule { expected, schedule })
            .unwrap();
        let event = store.next_event(ENABLED, LEAD).unwrap().unwrap();
        let scope = ReminderScope::Front;
        assert!(
            store
                .check_reminder_step(ENABLED, LEAD, scope, &event.token, 1, true)
                .is_err()
        );
        store
            .check_reminder_step(ENABLED, LEAD, scope, &event.token, 0, true)
            .unwrap();
        let updated = store.next_event(ENABLED, LEAD).unwrap().unwrap();
        assert!(updated.task.schedule.checklist[0].done);
        assert_eq!(updated.occurrence, event.occurrence);
        assert_ne!(updated.token, event.token);
        assert!(
            store
                .answer_event(ENABLED, LEAD, &event.token, Dismiss)
                .is_err()
        );
        assert!(
            store
                .check_reminder_step(ENABLED, LEAD, scope, &event.token, 0, false)
                .is_err()
        );
        assert!(
            store
                .check_reminder_step(
                    ENABLED,
                    LEAD,
                    ReminderScope::Important,
                    &updated.token,
                    0,
                    false
                )
                .is_err()
        );
        store
            .answer_event(ENABLED, LEAD, &updated.token, Dismiss)
            .unwrap();
        assert!(store.next_event(ENABLED, LEAD).unwrap().is_none());
        assert!(store.tasks().unwrap()[0].schedule.checklist[0].done);
    }
}
