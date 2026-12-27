-- Rules belong to one local installation. An empty task_id denotes a template.
CREATE TABLE IF NOT EXISTS automation_rules(
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    config TEXT NOT NULL CHECK(json_valid(config)),
    binding TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_owner ON automation_rules(task_id);

CREATE TABLE IF NOT EXISTS automation_runs(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    name TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    occurrence TEXT NOT NULL,
    step_index INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued',
    detail TEXT NOT NULL DEFAULT '',
    output TEXT NOT NULL DEFAULT '',
    force_confirm INTEGER NOT NULL DEFAULT 0,
    stopped INTEGER NOT NULL DEFAULT 0,
    next_poll INTEGER,
    UNIQUE(rule_id, occurrence, step_index)
);
CREATE INDEX IF NOT EXISTS automation_queue ON automation_runs(status, next_poll, id);
CREATE INDEX IF NOT EXISTS automation_task ON automation_runs(task_id, status);

-- Keep alert snoozes and quiet hours completely independent from action times.
CREATE VIEW IF NOT EXISTS automation_schedule AS
WITH anchors AS (
    SELECT r.id, r.task_id, r.config,
           CASE r.config->>'trigger'
             WHEN 'due' THEN t.due_date || ' ' || t.due_time
             WHEN 'followUp' THEN t.waiting_until
           END AS anchor
    FROM automation_rules r JOIN tasks t ON t.id=r.task_id
    WHERE t.completed=0 AND r.config->>'enabled'=1
)
SELECT id, task_id, config->>'name' AS name,
       (config->>'trigger') || '/' || anchor AS occurrence,
       strftime('%Y-%m-%d %H:%M', anchor, (config->>'offsetMinutes') || ' minutes') AS fire_at
FROM anchors WHERE anchor IS NOT NULL;

-- A cancelled first step was never dispatched. Retain its audit record
-- and reject old approvals, but allow the revised schedule to take its place.
CREATE TRIGGER IF NOT EXISTS automation_rearm AFTER UPDATE OF status ON automation_runs
WHEN NEW.status='cancelled' AND NEW.step_index=0 AND OLD.status IN ('queued','approved','pending')
BEGIN
    UPDATE automation_runs SET occurrence='cancelled/'||NEW.id WHERE id=NEW.id;
END;

-- Invalidate stale approvals from ALL mutation paths, including quick entry,
-- reminder completion and restore. An issued request can only report its result.
CREATE TRIGGER IF NOT EXISTS automation_deleted AFTER DELETE ON tasks
BEGIN
    UPDATE automation_runs SET stopped=1,
        status=CASE WHEN status='running' THEN status WHEN status='watching' THEN 'unknown' ELSE 'cancelled' END
    WHERE task_id=OLD.id AND status IN ('queued','approved','pending','running','watching');
    UPDATE automation_rules SET config=json_set(config,'$.enabled',json('false'))
    WHERE task_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS automation_edited
AFTER UPDATE OF completed, title, due_date, due_time, waiting_until ON tasks
WHEN OLD.completed<>NEW.completed OR OLD.title<>NEW.title
    OR OLD.due_date IS NOT NEW.due_date OR OLD.due_time IS NOT NEW.due_time
    OR OLD.waiting_until IS NOT NEW.waiting_until
BEGIN
    UPDATE automation_runs SET stopped=1,
        status=CASE WHEN status='running' THEN status WHEN status='watching' THEN 'unknown' ELSE 'cancelled' END
    WHERE task_id=OLD.id AND status IN ('queued','approved','pending','running','watching');
    INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence)
        SELECT id, task_id, config->>'name', strftime('%Y-%m-%d %H:%M','now','localtime'), 'complete'
        FROM automation_rules
        WHERE task_id=NEW.id AND OLD.completed=0 AND NEW.completed=1
            AND config->>'enabled'=1 AND config->>'trigger'='complete'
        ON CONFLICT(rule_id,occurrence,step_index) DO NOTHING;
END;
PRAGMA user_version=6;
