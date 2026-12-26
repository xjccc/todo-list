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

const NEXT_EVENT: &str = "
    WITH eligible AS (
        SELECT * FROM scheduled_alerts
        WHERE fire_at BETWEEN max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day')) AND ?2
        UNION ALL
        -- If the lead was outside the catch-up window, use the deadline once.
        -- Keep the original key: a dismissal or snooze must suppress both paths.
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
        )
        UNION ALL
        SELECT * FROM snoozed_alerts
        WHERE fire_at BETWEEN max(?1, strftime('%Y-%m-%d %H:%M', ?2, '-1 day')) AND ?2
    )
    SELECT t.*, p.fire_at, p.follow_up, p.deadline
    FROM pending p JOIN tasks t ON t.id=p.task_id
    ORDER BY p.fire_at, t.created_order, p.follow_up LIMIT 1";

fn next_on(db_conn: &Connection, enabled_at: &str, now: &str) -> Result<Option<ReminderEvent>> {
    if !schedule::valid_minute(enabled_at) || !schedule::valid_minute(now) {
        return Err("提醒时间无效".into());
    }
    let mut query = db(db_conn.prepare_cached(NEXT_EVENT))?;
    let row = db(query
        .query_row([enabled_at, now], |row| {
            Ok((
                read_task(row)?,
                row.get::<_, String>("fire_at")?,
                row.get::<_, bool>("follow_up")?,
                row.get::<_, String>("deadline")?,
            ))
        })
        .optional())?;
    let Some((task, fire_at, follow_up, key)) = row else {
        return Ok(None);
    };
    // The action must still refer to this exact card after a task edit,
    // snooze, or another enable interval. Never trust a client-supplied task.
    let token = serialized_hash(&(&task, &fire_at, &key, enabled_at))?;
    Ok(Some(ReminderEvent {
        occurrence: format!("{}|{key}|{fire_at}", task.id),
        task,
        token,
        fire_at,
        follow_up,
        key,
    }))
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
    pub fn next_event(&self, enabled_at: &str, now: &str) -> Result<Option<ReminderEvent>> {
        next_on(&self.connection, enabled_at, now)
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
        let tx = db(self.connection.transaction())?;
        let event = next_on(&tx, enabled_at, now)?
            .filter(|current| current.token == token)
            .ok_or("提醒已更新，请查看当前提醒")?;
        let snooze = match action {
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
        if matches!(action, ReminderAction::Complete) {
            // next_on verified the local minute and the entire task snapshot.
            let day = &now[..10];
            let operation = Mutation::Complete {
                id: event.task.id,
                completed: true,
            };
            if apply_mutation(&tx, day, &operation)? {
                record_daily_snapshot(&tx, day)?;
            }
        }
        db(tx.commit())
    }
}
