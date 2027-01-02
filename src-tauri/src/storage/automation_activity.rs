// Results are ordered by completion, not by the order in which tasks started.
// Keep only pointers. The main window never needs the contents of an approval,
// captured text, model output or an external receipt to show its status strip.
use super::{Result, Store, db};
use rusqlite::{Transaction, params};
use serde::Serialize;

pub(super) fn init(tx: &Transaction<'_>) -> Result<()> {
    db(tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS automation_results(
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id INTEGER NOT NULL UNIQUE
         );
         CREATE TRIGGER IF NOT EXISTS automation_terminal_result
         AFTER UPDATE OF status ON automation_runs
         WHEN OLD.status != NEW.status AND (
           NEW.status IN ('failed','unknown','skipped','cancelled') OR
           (NEW.status='succeeded' AND (NEW.stopped=1 OR EXISTS(
               SELECT 1 FROM automation_rules r WHERE r.id=NEW.rule_id
               AND json_array_length(r.config,'$.steps')=NEW.step_index+1
           )))
         ) BEGIN
           INSERT OR IGNORE INTO automation_results(run_id) VALUES(NEW.id);
           DELETE FROM automation_results WHERE seq <=
             (SELECT seq FROM automation_results ORDER BY seq DESC LIMIT 1 OFFSET 100);
         END;",
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    seq: i64,
    name: String,
    step_index: u8,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<i64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    login_required: bool,
}

impl Store {
    // The tray only needs a completion cursor, never a title, login state or
    // the contents of a failed request. A later success must not mask a failure.
    pub(crate) fn latest_action_warning(&self) -> Result<i64> {
        db(self.connection.query_row(
            // Bound each poll to the 100 retained pointers, even with years of failures.
            "SELECT coalesce(max(r.seq),0) FROM automation_results r
             WHERE (SELECT status FROM automation_runs WHERE id=r.run_id) IN ('failed','unknown')",
            [],
            |row| row.get(0),
        ))
    }

    pub fn action_results(&self, after: i64) -> Result<Vec<ActionResult>> {
        if after < 0 {
            return Err("无效的执行记录位置".into());
        }
        let mut query = db(self.connection.prepare(
            "SELECT r.seq, a.name, a.step_index,
               CASE WHEN a.stopped AND a.status='succeeded' THEN 'cancelled' ELSE a.status END,
               CASE WHEN a.status='failed' AND a.stopped=0 AND EXISTS(
                 SELECT 1 FROM automation_resume m WHERE m.run_id=a.id AND m.login_required=1 AND m.reconcile=0
               ) THEN a.id END
             FROM automation_results r JOIN automation_runs a ON a.id=r.run_id
             WHERE r.seq>?1 ORDER BY r.seq DESC LIMIT 100",
        ))?;
        let results = db(query.query_map(params![after], |row| {
            Ok(ActionResult {
                seq: row.get(0)?,
                name: row.get(1)?,
                step_index: row.get(2)?,
                status: row.get(3)?,
                run_id: row.get(4)?,
                login_required: false,
            })
        }))?;
        let mut rows = db(results.collect::<rusqlite::Result<Vec<_>>>())?;
        for row in &mut rows {
            if let Some(id) = row.run_id {
                row.login_required = self.login_required(id)?;
                if !row.login_required {
                    row.run_id = None;
                }
            }
        }
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation_plan::Rule;
    use std::path::Path;

    #[test]
    fn only_terminal_results_are_visible_and_in_completion_order() -> Result<()> {
        let mut store = Store::open(Path::new(":memory:"))?;
        let create = serde_json::from_str(
            r#"{"type":"createBatch","items":[{"id":"item","title":"测试"}]}"#,
        )
        .unwrap();
        store.apply("add", "2027-01-02", &create)?;
        let mut rule:Rule = serde_json::from_str(r#"{"id":"two","taskId":"item","name":"整理","enabled":true,"trigger":"manual","offsetMinutes":0,"workitemId":"","requireStatus":"","steps":[{"kind":"draft","text":"第一步","confirm":false},{"kind":"draft","text":"第二步","confirm":false}]}"#).unwrap();
        store.change_rule(None, Some(&rule), "")?;
        store.queue_manual(&rule.id)?;
        rule.id = "another".into();
        rule.name = "更新".into();
        rule.steps.truncate(1);
        store.change_rule(None, Some(&rule), "")?;
        store.queue_manual(&rule.id)?;
        let approve = |store: &mut Store| -> Result<super::super::automation::Work> {
            let queued = store.next_work()?.unwrap();
            let now = &queued.run.scheduled_at;
            assert!(!store.authorize(&queued, "隐私", now)?);
            store.decide_checked(queued.run.id, true, "隐私")?;
            let job = store.next_work()?.unwrap();
            assert!(store.authorize(&job, "隐私", now)?);
            Ok(job)
        };
        let first = approve(&mut store)?;
        store.succeed(&first, "正文")?;
        assert!(store.action_results(0)?.is_empty());
        let second = approve(&mut store)?;
        let last = store.next_work()?.unwrap();
        assert_eq!(last.run.step_index, 1);
        store.end_action(last.run.id, "failed", "不可见的原因", "")?;
        let rows = store.action_results(0)?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].status, "failed");
        assert_eq!(rows[0].step_index, 1);
        store.succeed(&second, "详情")?;
        let next = store.action_results(rows[0].seq)?;
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].name, "更新");
        assert_eq!(next[0].status, "succeeded");
        let visible = serde_json::to_string(&store.action_results(0)?).unwrap();
        for secret in ["隐私", "正文", "详情", "不可见的原因"] {
            assert!(!visible.contains(secret));
        }
        assert!(store.action_results(-1).is_err());
        Ok(())
    }

    #[test]
    fn late_completion_remains_reachable_after_more_than_a_hundred_newer_jobs() -> Result<()> {
        let store = Store::open(Path::new(":memory:"))?;
        for n in 1..=103 {
            db(store.connection.execute(
                "INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence)
                 VALUES('rule','item','后台处理','2027-01-03 10:00',?1)",
                [n],
            ))?;
        }
        for id in 2..=103 {
            store.end_action(id, "failed", "测试", "")?;
        }
        store.end_action(1, "failed", "旧任务刚刚失败", "")?;
        let rows = store.action_results(0)?;
        assert_eq!(rows.len(), 100);
        let listing = store.automations()?;
        let late = listing.runs.iter().find(|r| r.id == 1).unwrap();
        assert_eq!(late.reason.as_deref(), Some("旧任务刚刚失败"));
        assert!(!listing.runs.iter().any(|r| r.id == 2));
        Ok(())
    }
}
