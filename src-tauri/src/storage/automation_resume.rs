// A checkpoint can request a fresh preview, never authorize a write. The
// original run and previous step output remain the authoritative history.
use super::*;

pub(in crate::storage) fn init_resume(tx: &Transaction<'_>) -> Result<()> {
    db(tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS automation_failures(
            run_id INTEGER PRIMARY KEY, reason TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS automation_resume(
            rule_id TEXT PRIMARY KEY, run_id INTEGER NOT NULL UNIQUE, task_id TEXT NOT NULL,
            digest TEXT NOT NULL, reconcile INTEGER NOT NULL, needs_desktop INTEGER NOT NULL,
            login_required INTEGER NOT NULL DEFAULT 0 CHECK(login_required IN (0,1))
         );
         CREATE INDEX IF NOT EXISTS resume_task ON automation_resume(task_id);
         CREATE TRIGGER IF NOT EXISTS remember_action_failure AFTER UPDATE OF status ON automation_runs
         WHEN NEW.status IN ('failed','unknown') AND OLD.status<>NEW.status AND OLD.detail<>NEW.detail BEGIN
            INSERT INTO automation_failures(run_id,reason) VALUES(NEW.id,
                CASE WHEN substr(NEW.detail,1,length(OLD.detail)+1)=OLD.detail||char(10)
                   THEN substr(NEW.detail,length(OLD.detail)+2) ELSE NEW.detail END);
         END;
         CREATE TRIGGER IF NOT EXISTS supersede_resume AFTER INSERT ON automation_runs BEGIN
            DELETE FROM automation_resume WHERE rule_id=NEW.rule_id;
         END;
         CREATE TRIGGER IF NOT EXISTS finish_resume AFTER UPDATE OF status,stopped ON automation_runs
         WHEN NEW.stopped OR NEW.status NOT IN ('running','unknown') BEGIN
            DELETE FROM automation_resume WHERE run_id=NEW.id;
         END;
         CREATE TRIGGER IF NOT EXISTS revoke_resume_on_task_edit AFTER UPDATE ON tasks BEGIN
            DELETE FROM automation_resume WHERE task_id=OLD.id;
         END;
         CREATE TRIGGER IF NOT EXISTS revoke_resume_on_task_delete AFTER DELETE ON tasks BEGIN
            DELETE FROM automation_resume WHERE task_id=OLD.id;
         END;
         CREATE TRIGGER IF NOT EXISTS revoke_resume_on_rule_edit AFTER UPDATE ON automation_rules BEGIN
            DELETE FROM automation_resume WHERE rule_id=OLD.id;
         END;
         CREATE TRIGGER IF NOT EXISTS revoke_resume_on_rule_delete AFTER DELETE ON automation_rules BEGIN
            DELETE FROM automation_resume WHERE rule_id=OLD.id;
         END;",
    ))?;
    // Older v6 installations have checkpoints but no login evidence.
    // A migration must not grant that status by inspecting failure text.
    if !db(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('automation_resume') WHERE name='login_required')",
        [], |r| r.get::<_,bool>(0),
    ))? {
        db(tx.execute_batch(
            "ALTER TABLE automation_resume ADD COLUMN login_required INTEGER NOT NULL DEFAULT 0 CHECK(login_required IN (0,1));"
        ))?;
    }
    Ok(())
}

// Only the table adapter can reconcile a possibly issued write. It rereads
// the original destination, skips exact matches and refuses conflicting data.
pub(super) fn reconcilable_table(work: &Work) -> bool {
    let rule = &work.rule;
    let index = work.run.step_index;
    let table = work.step();
    rule.trigger == Trigger::Manual
        && !rule.connected()
        && index + 1 == rule.steps.len()
        && table.kind == Kind::FeishuTable
        && table.confirm
        && if table.text.is_empty() {
            index > 0
                && rule.steps[index - 1].kind == Kind::Session
                && crate::feishu::validate_session_rows(&table.field, &work.previous).is_ok()
        } else {
            index == 0 && table.validate().is_ok()
        }
}

fn fingerprint(work: &Work, reconcile: bool) -> Result<String> {
    let run = &work.run;
    serialized_hash(&(
        run.id,
        &run.occurrence,
        run.step_index,
        &run.scheduled_at,
        reconcile,
        &work.rule,
        &work.task,
        &work.binding,
        &work.previous,
    ))
}

pub(super) fn remember(tx: &Transaction<'_>, work: &Work, reconcile: bool) -> Result<()> {
    db(tx.execute(
        "INSERT INTO automation_resume(rule_id,run_id,task_id,digest,reconcile,needs_desktop)
         SELECT rule_id,id,task_id,?2,?3,EXISTS(SELECT 1 FROM grid_approvals WHERE id=?1)
         FROM automation_runs WHERE id=?1 AND stopped=0
            AND status=CASE WHEN ?3 THEN 'running' ELSE 'failed' END",
        params![work.run.id, fingerprint(work, reconcile)?, reconcile],
    ))?;
    Ok(())
}

impl Store {
    // Called only for failed preparation or a dispatch adapter's explicit
    // 'blocked before issuing' result. Never infer safety from an error string.
    pub(crate) fn fail_before_dispatch(
        &self,
        work: &Work,
        reason: &str,
        output: &str,
    ) -> Result<()> {
        self.fail_unissued(work, reason, output, false)
    }

    pub(crate) fn wait_for_yunxiao_login(&self, work: &Work) -> Result<()> {
        work.step().validate_yunxiao()?;
        self.fail_unissued(
            work,
            "云效登录已失效，本步尚未写入。请在 Chrome 登录后继续，重新核对目标和内容。",
            "",
            true,
        )
    }

    fn fail_unissued(&self, work: &Work, reason: &str, output: &str, login: bool) -> Result<()> {
        let tx = db(self.connection.unchecked_transaction())?;
        // Only explicitly blocked desktop/browser actions and the Yunxiao adapter's
        // pre-write login signal may pause after a claim. Never infer a pause
        // from a poll, a missing receipt, or from the displayed error text.
        let safe = matches!(work.run.status.as_str(), "queued" | "approved")
            && work.grant.as_ref().is_none_or(|grant| {
                work.step().kind == Kind::AppFill && grant.strict_at(work.run.step_index)
            })
            && db(tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM automation_runs WHERE id=?1 AND stopped=0
                 AND (status=?2 OR (status='running' AND ?3)))",
                params![
                    work.run.id,
                    work.run.status,
                    work.step().kind.is_desktop() || work.step().kind == Kind::Browser || login
                ],
                |row| row.get::<_, bool>(0),
            ))?;
        if self.record_end(work.run.id, "failed", reason, output)? == 1 && safe {
            remember(&tx, work, false)?;
            if login {
                db(tx.execute(
                    "UPDATE automation_resume SET login_required=1 WHERE run_id=?1",
                    [work.run.id],
                ))?;
            }
        }
        db(tx.commit())
    }

    // Both the offer and the subsequent click pass through this check. A
    // predecessor must still be the exact successfully delivered occurrence.
    pub(super) fn resumable(&self, id: i64, reconcile: bool) -> Result<Option<Work>> {
        let query = "SELECT a.*,0 AS foreground_available,r.config,r.binding,m.digest,m.needs_desktop,m.login_required,
                         coalesce(p.output,'') AS previous_output
                     FROM automation_resume m
                     JOIN automation_runs a ON a.id=m.run_id AND a.rule_id=m.rule_id AND a.task_id=m.task_id
                     JOIN automation_rules r ON r.id=a.rule_id AND r.task_id=a.task_id
                     LEFT JOIN automation_runs p ON p.rule_id=a.rule_id AND p.task_id=a.task_id
                         AND p.occurrence=a.occurrence AND p.step_index=a.step_index-1
                         AND p.status='succeeded' AND p.stopped=0
                     WHERE m.run_id=?1 AND m.reconcile=?2 AND a.stopped=0
                         AND a.status=CASE WHEN ?2 THEN 'unknown' ELSE 'failed' END
                         AND (a.step_index=0 OR p.id IS NOT NULL)
                         AND NOT EXISTS (SELECT 1 FROM automation_runs n WHERE n.rule_id=a.rule_id
                            AND (n.id>a.id OR n.status IN ('queued','pending','approved','running','watching')))";
        let row = db(self
            .connection
            .query_row(query, params![id, reconcile], |row| {
                let mut run = read_run(row)?;
                run.login_required = row.get("login_required")?;
                Ok((
                    run,
                    row.get::<_, String>("config")?,
                    row.get("binding")?,
                    row.get::<_, String>("digest")?,
                    row.get::<_, bool>("needs_desktop")?,
                    row.get("previous_output")?,
                ))
            })
            .optional())?;
        let Some((run, config, binding, digest, needs_desktop, previous)) = row else {
            return Ok(None);
        };
        let Ok(rule) = serde_json::from_str::<Rule>(&config) else {
            return Ok(None);
        };
        let Some(task) = self.task_for_work(&run, &rule)? else {
            return Ok(None);
        };
        let plugins = Plugins::read(self)?;
        if (run.login_required
            && (reconcile || rule.steps[run.step_index].kind != Kind::YunxiaoEdit))
            || (task.completed && rule.trigger != Trigger::Complete)
            || plugins.check(&rule.steps).is_err()
            || (needs_desktop && !plugins.desktop)
        {
            return Ok(None);
        }
        let work = Work {
            run,
            rule,
            task,
            binding,
            previous,
            force_confirm: true,
            foreground: false,
            grant: None,
        };
        if digest != fingerprint(&work, reconcile)? || (reconcile && !reconcilable_table(&work)) {
            return Ok(None);
        }
        Ok(Some(work))
    }

    pub(crate) fn login_required(&self, id: i64) -> Result<bool> {
        Ok(self
            .resumable(id, false)?
            .is_some_and(|work| work.run.login_required))
    }

    pub(crate) fn login_target(&self, id: i64, expected_detail: &str) -> Result<String> {
        let work = self
            .resumable(id, false)?
            .filter(|work| work.run.login_required && work.run.detail == expected_detail)
            .ok_or("登录提示已失效，请刷新执行记录")?;
        work.step().validate_yunxiao()?;
        Ok(work.step().url.clone())
    }

    pub fn resume_action(&mut self, id: i64, expected_detail: &str, reconcile: bool) -> Result<()> {
        let tx = db(self.connection.unchecked_transaction())?;
        let run = self
            .resumable(id, reconcile)?
            .filter(|work| work.run.detail == expected_detail)
            .ok_or("操作、待办或授权已变化，无法继续，请刷新执行记录")?
            .run;
        // Keep the failed attempt in the expanded history, but the execution
        // is no longer finished. Its next result must replace the old alert.
        db(tx.execute("DELETE FROM automation_results WHERE run_id=?1", [id]))?;
        // Free just this step's UNIQUE slot. Preserve the old ID, reason and
        // outcome. A fresh ID rejects stale decisions even on identical detail.
        db(tx.execute(
            "UPDATE automation_runs SET occurrence='archived/'||id WHERE id=?1",
            [id],
        ))?;
        db(tx.execute(
            "INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,step_index,force_confirm,group_id)
             SELECT rule_id,task_id,name,scheduled_at,?2,step_index,1,group_id FROM automation_runs WHERE id=?1",
            params![id, run.occurrence],
        ))?;
        db(tx.commit())
    }
}
