-- Deadline and planned work are independent. No v3 task gains a schedule.
ALTER TABLE tasks ADD COLUMN plan_date TEXT;
ALTER TABLE tasks ADD COLUMN focus_date TEXT;
ALTER TABLE tasks ADD COLUMN waiting_until TEXT;
ALTER TABLE tasks ADD COLUMN repeat_rule TEXT
    CHECK(repeat_rule IS NULL OR (due_date IS NOT NULL AND completed=0));
ALTER TABLE tasks ADD COLUMN remind_before INTEGER
    CHECK (remind_before IS NULL OR (due_time IS NOT NULL AND remind_before BETWEEN 1 AND 10080));
CREATE INDEX task_focus ON tasks(focus_date) WHERE focus_date IS NOT NULL;

-- Index the local minute of the alert, rather than scanning every deadline each second.
ALTER TABLE tasks ADD COLUMN alert_at TEXT AS (
    CASE WHEN remind_before IS NULL THEN due_date || ' ' || due_time
    ELSE strftime('%Y-%m-%d %H:%M',due_date || ' ' || due_time,'-' || remind_before || ' minutes') END
) VIRTUAL;
DROP INDEX IF EXISTS timed_tasks;
CREATE INDEX alert_tasks ON tasks(alert_at, created_order) WHERE completed=0;
CREATE INDEX lead_deadlines ON tasks(due_date || ' ' || due_time, created_order)
    WHERE completed=0 AND remind_before IS NOT NULL;
CREATE INDEX follow_up_tasks ON tasks(waiting_until, created_order) WHERE completed=0;

-- Keep existing v3 acknowledgements. Changes to the lead time and follow-ups
-- get separate keys, even if they happen to have the same wall-clock time.
CREATE TABLE IF NOT EXISTS reminder_dismissals (
    deadline TEXT NOT NULL,
    task_id TEXT NOT NULL,
    PRIMARY KEY (deadline, task_id)
) WITHOUT ROWID;
ALTER TABLE reminder_dismissals ADD COLUMN snooze_at TEXT;
CREATE INDEX snoozed_tasks ON reminder_dismissals(snooze_at) WHERE snooze_at IS NOT NULL;
CREATE INDEX snooze_owner ON reminder_dismissals(task_id) WHERE snooze_at IS NOT NULL;

-- Waiting supersedes a reminder at or before the follow-up minute.
-- A later deadline stays independent of the follow-up.
CREATE VIEW scheduled_alerts(task_id, deadline, fire_at, follow_up) AS
    SELECT id, due_date || ' ' || due_time || coalesce('/' || remind_before, ''), alert_at, 0
    FROM tasks
    WHERE completed=0 AND alert_at IS NOT NULL
        AND (waiting_until IS NULL OR alert_at > waiting_until)
    UNION ALL
    SELECT id, waiting_until || '/follow', waiting_until, 1
    FROM tasks WHERE completed=0 AND waiting_until IS NOT NULL;

-- Resolve snoozes against current task state so rescheduled or completed
-- items cannot be revived by a stale snooze row.
CREATE VIEW snoozed_alerts(task_id, deadline, fire_at, follow_up) AS
    SELECT a.task_id, a.deadline, d.snooze_at, a.follow_up
    FROM reminder_dismissals d JOIN scheduled_alerts a USING (task_id, deadline)
    WHERE d.snooze_at IS NOT NULL;

-- Retire postponed occurrences when their owner or schedule disappears.
-- A later restore of the old task must not reactivate an obsolete snooze.
CREATE TRIGGER retire_deleted_snooze AFTER DELETE ON tasks
BEGIN
    UPDATE reminder_dismissals SET snooze_at=NULL
    WHERE task_id=OLD.id AND snooze_at IS NOT NULL;
END;
CREATE TRIGGER retire_edited_snooze
AFTER UPDATE OF completed, due_date, due_time, remind_before, waiting_until ON tasks
BEGIN
    UPDATE reminder_dismissals SET snooze_at=NULL
    WHERE task_id=NEW.id AND snooze_at IS NOT NULL
      AND deadline NOT IN (SELECT deadline FROM scheduled_alerts WHERE task_id=NEW.id);
END;

PRAGMA user_version=4;
