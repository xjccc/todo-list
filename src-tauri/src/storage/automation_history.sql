CREATE INDEX IF NOT EXISTS automation_group ON automation_runs(group_id);

-- A new first step gets its own id. Retrying a step or rebuilding a pending
-- card passes the original group explicitly, even when its occurrence changes.
CREATE TRIGGER IF NOT EXISTS automation_group_start AFTER INSERT ON automation_runs
WHEN NEW.group_id IS NULL BEGIN
    UPDATE automation_runs SET group_id=coalesce(
        (SELECT group_id FROM automation_runs
         WHERE rule_id=NEW.rule_id AND occurrence=NEW.occurrence AND step_index=0),
        NEW.id)
    WHERE id=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS automation_group_finish AFTER UPDATE OF status ON automation_runs
WHEN OLD.status<>NEW.status AND NEW.status IN ('succeeded','failed','cancelled','skipped','unknown')
BEGIN
    UPDATE automation_runs SET finished_at=unixepoch() WHERE id=NEW.id;
END;

CREATE TABLE IF NOT EXISTS automation_fired(
    rule_id TEXT NOT NULL,
    occurrence TEXT NOT NULL,
    last_manual TEXT,
    PRIMARY KEY(rule_id,occurrence)
) WITHOUT ROWID;

-- Completion can come from several task mutation paths, all sharing the v6
-- trigger. A previously dispatched occurrence still counts after cleanup.
CREATE TRIGGER IF NOT EXISTS automation_already_fired BEFORE INSERT ON automation_runs
WHEN NEW.step_index=0 AND EXISTS (
    SELECT 1 FROM automation_fired WHERE rule_id=NEW.rule_id AND occurrence=NEW.occurrence
)
BEGIN
    SELECT RAISE(IGNORE);
END;
