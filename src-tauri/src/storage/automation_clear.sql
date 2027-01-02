-- Preserve the same schedule and completion uniqueness as the original rows.
-- Cancelled first steps were already rearmed and must not mark their old time.
INSERT OR IGNORE INTO automation_fired(rule_id,occurrence)
    SELECT rule_id,occurrence FROM automation_runs WHERE id IN clearing_runs
    AND step_index=0 AND (occurrence='complete' OR occurrence LIKE 'due/%' OR occurrence LIKE 'followUp/%');

-- The latest manual time alone controls whether a later scheduled run
-- needs confirmation. Explicit Yunxiao edit ids remain in receipts.
INSERT INTO automation_fired(rule_id,occurrence,last_manual)
    SELECT rule_id,'manual',max(scheduled_at) FROM automation_runs
    WHERE id IN clearing_runs AND occurrence LIKE 'manual/%'
    GROUP BY rule_id
    ON CONFLICT(rule_id,occurrence) DO UPDATE SET last_manual=max(last_manual,excluded.last_manual);

DELETE FROM automation_failures WHERE run_id IN clearing_runs;
DELETE FROM automation_results WHERE run_id IN clearing_runs;
DELETE FROM automation_resume WHERE run_id IN clearing_runs;
DELETE FROM flow_grants WHERE id IN clearing_runs;
DELETE FROM grid_approvals WHERE id IN clearing_runs;
DELETE FROM input_approvals WHERE id IN clearing_runs;
DELETE FROM edit_grants WHERE (rule_id,occurrence) IN (
    SELECT rule_id,occurrence FROM automation_runs WHERE id IN clearing_runs
);
