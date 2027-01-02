//! Queue operations finish under the application's database lock. Never keep a
//! transaction across an external call. Only the single native worker dispatches.
use super::*;
#[path = "flow_grants.rs"]
mod flow_grants;
#[path = "automation_resume.rs"]
mod resume;
use crate::automation_plan::{Kind, Rule, Step, Trigger};
use crate::plugins::{Plugins, SETTING};
pub(super) use resume::init_resume;

// Keep v6 queued rows cancellable by all existing triggers. Ordinary queued
// work has no next_poll. This wake condition is never a pipeline timestamp.
const ON_MAIN_FOCUS: i64 = -1;
// While approved, browser steps use next_poll as their dispatch deadline.
const BROWSER_APPROVAL_SECONDS: i64 = 120;

#[derive(PartialEq)]
enum Decision {
    Skip,
    Approve,
    Foreground,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: i64,
    pub group_id: i64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
    #[serde(skip)]
    occurrence: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_resume: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub login_required: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_reconcile: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub requires_foreground: bool,
    rule_id: String,
    task_id: String,
    name: String,
    pub scheduled_at: String,
    pub status: String,
    pub step_index: usize,
    pub detail: String,
    pub permission_denied: bool,
    pub foreground_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow_offer: Option<flow_grants::Offer>,
    pub background_only_available: bool,
    pub waiting_for_focus: bool,
    pub output: String,
}

#[derive(Serialize)]
pub struct Listing {
    pub rules: Vec<Rule>,
    pub runs: Vec<Run>,
    pub links: Vec<bug_links::Link>,
}

pub struct Work {
    pub run: Run,
    pub task: Task,
    pub rule: Rule,
    pub binding: String,
    pub previous: String,
    pub force_confirm: bool,
    pub foreground: bool,
    pub(crate) grant: Option<flow_grants::Grant>,
}

impl Work {
    pub fn step(&self) -> &Step {
        &self.rule.steps[self.run.step_index]
    }
}

fn read_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<Run> {
    let status: String = row.get("status")?;
    let mut detail: String = row.get("detail")?;
    let waiting_for_focus =
        status == "queued" && row.get::<_, Option<i64>>("next_poll")? == Some(ON_MAIN_FOCUS);
    // Normalize only terminal receipts for display. Never rewrite the stored
    // detail or the exact preview used for pending / approved comparisons.
    let permission_denied = matches!(status.as_str(), "failed" | "unknown")
        && crate::desktop_actions::permission_failure(&mut detail);
    Ok(Run {
        id: row.get("id")?,
        group_id: row.get("group_id")?,
        stopped: row.get("stopped")?,
        occurrence: row.get("occurrence")?,
        reason: None,
        can_resume: false,
        login_required: false,
        can_reconcile: false,
        requires_foreground: false,
        rule_id: row.get("rule_id")?,
        task_id: row.get("task_id")?,
        name: row.get("name")?,
        scheduled_at: row.get("scheduled_at")?,
        status,
        step_index: row.get::<_, u8>("step_index")? as usize,
        detail,
        permission_denied,
        flow_offer: None,
        background_only_available: false,
        waiting_for_focus,
        foreground_available: row.get("foreground_available")?,
        output: row.get("output")?,
    })
}

pub(super) fn inherit(tx: &Transaction<'_>, from: &str, rowid: i64) -> Result<()> {
    // The next occurrence gets independent rule IDs. A waiting time is never inherited.
    db(tx.execute(
        "WITH copies AS MATERIALIZED (
        SELECT lower(hex(randomblob(16))) AS new_id, t.id AS owner,r.config,r.binding
        FROM automation_rules r JOIN tasks t ON t.created_order=?2
        WHERE r.task_id=?1 AND r.config->>'trigger'!='followUp')
        INSERT INTO automation_rules(id,task_id,config,binding)
        SELECT new_id, owner, json_set(config,'$.id',new_id,'$.taskId',owner),binding FROM copies",
        params![from, rowid],
    ))?;
    Ok(())
}

fn load_rule(c: &Connection, id: &str) -> Result<Option<Rule>> {
    let raw: Option<String> = db(c
        .query_row(
            "SELECT config FROM automation_rules WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional())?;
    raw.map(|s| json(serde_json::from_str(&s))).transpose()
}

impl Store {
    // The choice lives on this connection only. NULL is an offer, 0 and 1 are
    // explicit, one-step decisions. Losing the row can never select a mode.
    pub(super) fn init_input_approvals(&self) -> Result<()> {
        flow_grants::init(&self.connection)?;
        db(self.connection.execute_batch(
            "CREATE TEMP TABLE edit_grants(
                 rule_id TEXT, occurrence TEXT, digest TEXT NOT NULL, expires INTEGER NOT NULL, page TEXT, next_step INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY(rule_id,occurrence));
             CREATE TEMP TRIGGER clear_edit_grants AFTER UPDATE ON main.automation_runs
             WHEN NEW.stopped=1 OR NEW.status IN ('failed','cancelled','skipped','unknown','pending') BEGIN
                 DELETE FROM edit_grants WHERE rule_id=NEW.rule_id AND occurrence=NEW.occurrence;
             END;
             CREATE TEMP TABLE grid_approvals(id INTEGER PRIMARY KEY);
             CREATE TEMP TRIGGER clear_grid_approval AFTER UPDATE ON main.automation_runs
             WHEN NEW.stopped=1 OR NEW.status NOT IN ('pending','approved','running') BEGIN
                 DELETE FROM grid_approvals WHERE id=NEW.id;
             END;
             CREATE TEMP TABLE input_approvals(id INTEGER PRIMARY KEY, detail TEXT NOT NULL, foreground INTEGER);
             CREATE TEMP TRIGGER clear_input_approval AFTER UPDATE OF status ON main.automation_runs
             WHEN NEW.status!='approved' BEGIN
                 DELETE FROM input_approvals WHERE id=NEW.id;
             END;",
        ))
    }

    pub fn automations(&self) -> Result<Listing> {
        let mut statement = db(self
            .connection
            .prepare("SELECT config FROM automation_rules ORDER BY rowid DESC"))?;
        let configs = db(statement.query_map([], |row| row.get::<_, String>(0)))?;
        let rules = configs
            .map(|r| json(serde_json::from_str(&db(r)?)))
            .collect::<Result<Vec<Rule>>>()?;
        let mut recent = db(self.connection.prepare(
            "SELECT automation_runs.*, f.reason, m.reconcile,
                status='pending' AND EXISTS(SELECT 1 FROM grid_approvals g WHERE g.id=automation_runs.id) AS needs_front,
                status='pending' AND EXISTS(
                SELECT 1 FROM input_approvals i WHERE i.id=automation_runs.id
                AND i.detail=automation_runs.detail AND i.foreground IS NULL
            ) AS foreground_available FROM automation_runs
            LEFT JOIN automation_failures f ON f.run_id=automation_runs.id
            LEFT JOIN automation_resume m ON m.run_id=automation_runs.id
            WHERE group_id IN (
                SELECT group_id FROM automation_runs WHERE status IN ('pending','queued','approved','running','watching')
                UNION SELECT group_id FROM (SELECT DISTINCT group_id FROM automation_runs ORDER BY id DESC LIMIT 100)
                UNION SELECT group_id FROM automation_runs JOIN automation_results ON run_id=id
            )
            ORDER BY (status='pending') DESC, id DESC",
        ))?;
        let mut runs: Vec<Run> = db(db(recent.query_map([], |row| {
            let mut run = read_run(row)?;
            run.requires_foreground = row.get("needs_front")?;
            run.reason = row.get("reason")?;
            if let Some(reason) = &mut run.reason {
                crate::desktop_actions::permission_failure(reason);
            }
            match row.get::<_, Option<bool>>("reconcile")? {
                Some(false) => run.can_resume = true,
                Some(true) => run.can_reconcile = true,
                None => {}
            }
            Ok(run)
        }))?
        .collect())?;
        for run in &mut runs {
            if run.status == "pending" {
                flow_grants::describe(&self.connection, run)?;
            }
            if run.can_resume || run.can_reconcile {
                let checked = self
                    .resumable(run.id, run.can_reconcile)?
                    .filter(|work| work.run.detail == run.detail);
                if let Some(work) = checked {
                    run.login_required = work.run.login_required;
                } else {
                    run.can_resume = false;
                    run.can_reconcile = false;
                }
            }
        }
        Ok(Listing {
            rules,
            runs,
            links: self.bug_links()?,
        })
    }

    pub fn pending_actions(&self) -> Result<i64> {
        db(self.connection.query_row(
            "SELECT count(*) FROM automation_runs WHERE status='pending'
             OR (status='queued' AND next_poll=?1)",
            [ON_MAIN_FOCUS],
            |r| r.get(0),
        ))
    }

    // Called under the same Database::with lock as the saving transaction.
    pub fn verify_owner(&self, rule: &Rule, expected: Option<&Task>) -> Result<()> {
        let current = db(self
            .connection
            .query_row(
                "SELECT * FROM tasks WHERE id=?1",
                [&rule.task_id],
                read_task,
            )
            .optional())?;
        if current.is_none() || current.as_ref() != expected {
            return Err("预览后的任务有变动，请返回核对最新待办".into());
        }
        Ok(())
    }

    // The database mutex serializes this CAS with claims. A running request
    // can finish, but it can no longer enqueue its successor after revocation.
    pub fn update_plugins(&mut self, expected: Plugins, plugins: Plugins) -> Result<Plugins> {
        if Plugins::read(self)? != expected {
            return Err("插件已在其他窗口更改，请刷新后重试".into());
        }
        if plugins == expected {
            return Ok(plugins);
        }
        // The dispatcher might be busy during a whole disable/re-enable
        // cycle. Enqueue elapsed dates under the OLD settings before
        // cancelling work that crosses either side of a disabled interval.
        self.queue_due(&self.local_minute()?)?;
        let tx = db(self.connection.transaction())?;
        db(tx.execute(
            "INSERT INTO settings(name,value) VALUES(?1,?2)
             ON CONFLICT(name) DO UPDATE SET value=excluded.value",
            params![SETTING, json(serde_json::to_string(&plugins))?],
        ))?;
        // The page determines the delivery mode only during preparation.
        // Revoke just the grids, leaving direct HTML table writes independent.
        if expected.desktop && !plugins.desktop {
            db(tx.execute("DELETE FROM automation_resume WHERE needs_desktop=1", []))?;
            db(tx.execute(
                "UPDATE automation_runs SET stopped=1,
                status=CASE WHEN status='running' THEN 'running' ELSE 'skipped' END,
                detail=detail||char(10)||'桌面操作插件已停用，不再继续粘贴'
                WHERE id IN (SELECT id FROM grid_approvals) AND stopped=0",
                [],
            ))?;
        }
        {
            let mut active = db(tx.prepare(
                "SELECT DISTINCT r.id,r.config FROM automation_rules r
                 JOIN automation_runs a ON r.id=a.rule_id WHERE a.stopped=0
                 AND (a.status IN ('queued','pending','approved','running','watching')
                   OR a.id IN (SELECT run_id FROM automation_resume))",
            ))?;
            let rules = db(active.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }))?;
            let rules = db(rules.collect::<rusqlite::Result<Vec<_>>>())?;
            for (id, config) in rules {
                let Ok(rule) = serde_json::from_str::<Rule>(&config) else {
                    continue;
                };
                if plugins.check(&rule.steps).is_err() || expected.check(&rule.steps).is_err() {
                    db(tx.execute("DELETE FROM automation_resume WHERE rule_id=?1", [&id]))?;
                    db(tx.execute("UPDATE automation_runs SET stopped=1,
                        status=CASE status WHEN 'running' THEN 'running' WHEN 'watching' THEN 'unknown' ELSE 'skipped' END,
                        detail=detail||char(10)||'插件已停用，已发出的请求无法撤回，不再继续'
                        WHERE rule_id=?1 AND stopped=0 AND status IN ('queued','pending','approved','running','watching')",[id]))?;
                }
            }
        }
        db(tx.commit())?;
        Ok(plugins)
    }

    pub fn change_rule(
        &mut self,
        expected: Option<&Rule>,
        replacement: Option<&Rule>,
        binding: &str,
    ) -> Result<()> {
        self.save_automation(expected, replacement, binding, None)
    }

    pub(crate) fn save_automation(
        &mut self,
        expected: Option<&Rule>,
        replacement: Option<&Rule>,
        binding: &str,
        execution: Option<&str>,
    ) -> Result<()> {
        let target = expected.or(replacement).ok_or("缺少操作信息")?;
        validate_id(&target.id)?;
        if let Some(rule) = replacement.filter(|r| r.enabled) {
            Plugins::read(self)?.check(&rule.steps)?;
        }
        let tx = db(self.connection.transaction())?;
        if load_rule(&tx, &target.id)?.as_ref() != expected {
            return Err("操作已在其他位置更改，请刷新后重试".into());
        }
        if let Some(rule) = replacement {
            rule.validate()?;
            if rule.id != target.id || rule.task_id != target.task_id {
                return Err("不可更换已绑定的任务".into());
            }
            if !rule.task_id.is_empty() {
                validate_id(&rule.task_id)?;
            }
            if rule.enabled {
                let task = db(tx
                    .query_row(
                        "SELECT * FROM tasks WHERE id=?1",
                        [&rule.task_id],
                        read_task,
                    )
                    .optional())?
                .ok_or("请重新选择待办")?;
                if task.completed
                    || (rule.trigger == Trigger::Due && task.due_time.is_none())
                    || (rule.trigger == Trigger::FollowUp && task.schedule.waiting_until.is_none())
                {
                    return Err("请确认待办尚未完成，并已设置对应时间".into());
                }
            }
            db(tx.execute(
                "INSERT INTO automation_rules(id,task_id,config,binding) VALUES(?1,?2,?3,?4)
                ON CONFLICT(id) DO UPDATE SET config=excluded.config, binding=excluded.binding",
                params![
                    rule.id,
                    rule.task_id,
                    json(serde_json::to_string(rule))?,
                    binding
                ],
            ))?;
            if rule.enabled && matches!(rule.trigger, Trigger::Due | Trigger::FollowUp) {
                let at: Option<String> = db(tx.query_row(
                    "SELECT fire_at FROM automation_schedule WHERE id=?1",
                    [&rule.id],
                    |r| r.get(0),
                ))?;
                if !at.as_deref().is_some_and(schedule::valid_minute) {
                    return Err("触发时间超出有效范围".into());
                }
            }
        } else {
            db(tx.execute("DELETE FROM automation_rules WHERE id=?1", [&target.id]))?;
        }
        if expected.is_some() {
            db(tx.execute("UPDATE automation_runs SET stopped=1,
                status=CASE WHEN status='running' THEN status WHEN status='watching' THEN 'unknown' ELSE 'cancelled' END
                WHERE rule_id=?1 AND status IN ('queued','approved','pending','running','watching')",[&target.id]))?;
        }
        if let Some(request) = execution {
            let rule = replacement.ok_or("未指定要执行的操作")?;
            if rule.background_only {
                // A request queues a preview. It never confers permission to
                // perform any step, including the first one.
                Self::enqueue_request(&tx, rule, request, "background")?;
            } else {
                Self::enqueue_edits(&tx, rule, request)?;
            }
        }
        db(tx.commit())
    }

    pub(crate) fn run_edits(&self, rule: &Rule, request: &str) -> Result<()> {
        let tx = db(self.connection.unchecked_transaction())?;
        Self::enqueue_edits(&tx, rule, request)?;
        db(tx.commit())
    }

    // The user has reviewed all literal changes to one item. Never persist a
    // reusable grant or accept one from an AI proposal or portable template.
    fn enqueue_edits(tx: &Transaction<'_>, rule: &Rule, request: &str) -> Result<()> {
        rule.validate()?;
        let mut fields = HashSet::new();
        if rule.background_only
            || rule.connected()
            || !rule.steps.iter().all(|s| {
                s.kind == Kind::YunxiaoEdit
                    && s.confirm
                    && s.url == rule.steps[0].url
                    && fields.insert(&s.field)
            })
            || load_rule(tx, &rule.id)?.as_ref() != Some(rule)
        {
            return Err("仅可一次授权同一云效工作项的明确修改，请重新核对".into());
        }
        let (occurrence, digest) = Self::enqueue_request(tx, rule, request, "edits")?;
        db(tx.execute("DELETE FROM edit_grants WHERE expires<unixepoch()", []))?;
        db(tx.execute(
            "INSERT INTO edit_grants(rule_id,occurrence,digest,expires) VALUES(?1,?2,?3,unixepoch()+300)",
            params![rule.id, occurrence, digest],
        ))?;
        Ok(())
    }

    fn enqueue_request(
        tx: &Transaction<'_>,
        rule: &Rule,
        request: &str,
        scope: &str,
    ) -> Result<(String, String)> {
        if request.len() != 32
            || !request.bytes().all(|b| b.is_ascii_hexdigit())
            || rule.trigger != Trigger::Manual
            || !rule.enabled
        {
            return Err("请使用有效的请求标识并选择已启用的手动操作".into());
        }
        let digest = serialized_hash(rule)?;
        let occurrence = format!("{scope}/{request}");
        if db(tx.execute(
            "INSERT OR IGNORE INTO receipts(id,operation_hash) VALUES(?1,?2)",
            params![occurrence, digest],
        ))? != 1
        {
            return Err("本次请求已处理，请查看执行记录".into());
        }
        if db(tx.execute("INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,force_confirm)
            SELECT ?1,?2,?3,strftime('%Y-%m-%d %H:%M','now','localtime'),?4,1 FROM tasks WHERE id=?2 AND completed=0
            AND NOT EXISTS(SELECT 1 FROM automation_runs WHERE rule_id=?1 AND status IN ('queued','pending','approved','running','watching'))",
            params![rule.id,rule.task_id,rule.name,occurrence]))?!=1 {
            return Err("待办已变化或操作正在执行，请先查看执行记录".into());
        }
        Ok((occurrence, digest))
    }

    // Preflight runs without the database lock. Compare the full rule under
    // Database::with before enqueueing so an edit cannot swap in new actions.
    pub fn queue_checked(&self, rule_id: &str, expected: &Rule) -> Result<()> {
        if expected.id != rule_id
            || load_rule(&self.connection, rule_id)?.as_ref() != Some(expected)
        {
            return Err("操作已变化，请刷新并重新核对后执行".into());
        }
        self.queue_manual(rule_id)
    }

    pub fn queue_manual(&self, rule_id: &str) -> Result<()> {
        self.queue_manual_at(rule_id, &self.local_minute()?)
    }

    fn queue_manual_at(&self, rule_id: &str, now: &str) -> Result<()> {
        let count=db(self.connection.execute("INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,force_confirm)
            SELECT r.id,r.task_id,r.config->>'name',?2,
                COALESCE((SELECT occurrence FROM automation_schedule a WHERE a.id=r.id
                  AND NOT EXISTS(SELECT 1 FROM automation_runs WHERE rule_id=r.id AND occurrence=a.occurrence)
                  AND NOT EXISTS(SELECT 1 FROM automation_fired WHERE rule_id=r.id AND occurrence=a.occurrence)),
                  'manual/'||lower(hex(randomblob(16)))),1
            FROM automation_rules r JOIN tasks t ON t.id=r.task_id
            WHERE r.id=?1 AND r.config->>'enabled'=1 AND t.completed=0
              AND NOT EXISTS (SELECT 1 FROM automation_runs WHERE rule_id=?1 AND status IN ('queued','pending','approved','running','watching'))",
            params![rule_id,now]))?;
        if count == 0 {
            return Err("操作未启用、待办已完成或已有执行等待处理".into());
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn decide(&mut self, id: i64, approve: bool) -> Result<()> {
        let detail: String = db(self.connection.query_row(
            "SELECT detail FROM automation_runs WHERE id=?1",
            [id],
            |row| row.get(0),
        ))?;
        self.decide_checked(id, approve, &detail)
    }

    pub fn decide_checked(&mut self, id: i64, approve: bool, expected_detail: &str) -> Result<()> {
        let decision = if approve {
            Decision::Approve
        } else {
            Decision::Skip
        };
        self.record_decision(id, decision, expected_detail, None, false)
    }

    pub fn decide_foreground(&mut self, id: i64, expected_detail: &str) -> Result<()> {
        self.record_decision(id, Decision::Foreground, expected_detail, None, false)
    }

    pub fn decide_flow(&mut self, id: i64, detail: &str, token: &str) -> Result<()> {
        self.record_decision(id, Decision::Approve, detail, Some(token), false)
    }

    pub fn decide_background(&mut self, id: i64, detail: &str, token: Option<&str>) -> Result<()> {
        self.record_decision(id, Decision::Approve, detail, token, true)
    }

    fn record_decision(
        &mut self,
        id: i64,
        decision: Decision,
        expected_detail: &str,
        token: Option<&str>,
        strict: bool,
    ) -> Result<()> {
        let tx = db(self.connection.transaction())?;
        flow_grants::select(&tx, id, expected_detail, token, strict)?;
        let approve = decision != Decision::Skip;
        let selected = decision == Decision::Foreground;
        let status = if approve { "approved" } else { "skipped" };
        if db(tx.execute(
            "UPDATE automation_runs SET status=?2 WHERE id=?1 AND status='pending' AND stopped=0
             AND detail=?3 AND (NOT ?4 OR EXISTS(
                 SELECT 1 FROM input_approvals WHERE id=?1 AND detail=?3 AND foreground IS NULL
             ))",
            params![id, status, expected_detail, selected],
        ))? != 1
        {
            return Err("该操作已处理或已失效".into());
        }
        if approve {
            db(tx.execute(
                "UPDATE automation_runs AS a SET next_poll=unixepoch()+?2
                 WHERE id=?1 AND EXISTS(SELECT 1 FROM automation_rules r WHERE r.id=a.rule_id
                    AND json_extract(r.config,'$.steps['||a.step_index||'].kind')='browser')",
                params![id, BROWSER_APPROVAL_SECONDS],
            ))?;
            let saved = db(tx.execute(
                "INSERT OR REPLACE INTO input_approvals(id,detail,foreground)
                 SELECT a.id,a.detail,?2 FROM automation_runs a JOIN automation_rules r ON r.id=a.rule_id
                 WHERE a.id=?1 AND json_extract(r.config,'$.steps['||a.step_index||'].kind') IN ('appFill','yunxiaoEdit')
                 AND json_extract(r.config,'$.steps['||a.step_index||'].confirm')=1",
                params![id, selected],
            ))?;
            if selected && saved != 1 {
                return Err("前台输入授权已失效，请重新核对".into());
            }
        }
        db(tx.commit())
    }

    pub fn recover_actions(&mut self) -> Result<()> {
        let tx = db(self.connection.transaction())?;
        // The IPC decision binds (id, detail). Replace unsent cards by the same
        // occurrence and step with a fresh AUTOINCREMENT id, even for identical
        // previews. Reinspect fills and Chrome tables to rebuild session-local
        // input and grid offers without inferring permissions from display text.
        db(tx.execute_batch(
            "DELETE FROM flow_grants;
             DELETE FROM input_approvals;
             DELETE FROM grid_approvals;
             DELETE FROM edit_grants;
             UPDATE automation_runs SET status='unknown',detail=detail||char(10)||'上次执行中断，请核对外部结果，未自动重试'
             WHERE status='running';
             UPDATE automation_runs SET force_confirm=1 WHERE status IN ('queued','watching');
             INSERT OR REPLACE INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,
                 step_index,status,detail,output,force_confirm,stopped,next_poll,group_id)
             SELECT rule_id,task_id,name,scheduled_at,occurrence,step_index,
                 CASE WHEN status='approved' OR EXISTS(
                     SELECT 1 FROM automation_rules r WHERE r.id=a.rule_id
                     AND (json_extract(r.config,'$.steps['||a.step_index||'].kind') IN ('appFill','yunxiaoEdit')
                       OR json_extract(r.config,'$.steps['||a.step_index||'].via')='chrome')
                 ) THEN 'queued' ELSE 'pending' END,
                 detail,output,1,stopped,next_poll,group_id
             FROM automation_runs a WHERE status IN ('approved','pending') AND stopped=0 ORDER BY id;",
        ))?;
        db(tx.commit())
    }

    pub fn queue_due(&mut self, now: &str) -> Result<()> {
        // One connection serves all windows. Manual runs and approvals still
        // drain immediately without rescanning the full schedule on idle ticks.
        if self
            .last_action_scan
            .as_ref()
            .is_some_and(|(minute, writes)| {
                minute == now && *writes == self.connection.total_changes()
            })
        {
            return Ok(());
        }
        if !schedule::valid_minute(now) {
            return Err("当前时间无效".into());
        }
        db(self.connection.execute("INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,force_confirm)
            SELECT id,task_id,name,fire_at,occurrence,fire_at<?1 OR EXISTS(
                SELECT 1 FROM automation_runs WHERE rule_id=a.id AND occurrence LIKE 'manual/%' AND scheduled_at>=a.fire_at)
                OR EXISTS(SELECT 1 FROM automation_fired WHERE rule_id=a.id AND occurrence='manual' AND last_manual>=a.fire_at)
            FROM automation_schedule a
            WHERE fire_at<=?1 AND NOT EXISTS(SELECT 1 FROM automation_runs
              WHERE rule_id=a.id AND occurrence=a.occurrence AND step_index=0)
              AND NOT EXISTS (SELECT 1 FROM automation_fired WHERE rule_id=a.id AND occurrence=a.occurrence)
              AND NOT EXISTS (SELECT 1 FROM automation_runs WHERE rule_id=a.id
                AND occurrence LIKE 'manual/%' AND status IN ('queued','pending','approved','running','watching'))
            ON CONFLICT(rule_id,occurrence,step_index) DO NOTHING",[now]))?;
        self.last_action_scan = Some((now.to_owned(), self.connection.total_changes()));
        Ok(())
    }

    #[cfg(test)]
    pub fn next_work(&self) -> Result<Option<Work>> {
        self.next_work_with_focus(true)
    }

    // Rechecking a displayed card never claims work or records a failure.
    // Read this exact pending step under Database::with, not the queue head.
    pub fn pending_desktop(&self, id: i64, expected_detail: &str) -> Result<Work> {
        const STALE: &str = "待确认步骤已变化，请重新核对";
        let query = "SELECT a.*,r.config,r.binding,coalesce(p.output,'') AS previous_output,
                    EXISTS(SELECT 1 FROM input_approvals i
                           WHERE i.id=a.id AND i.detail=a.detail AND i.foreground IS NULL) AS foreground_available
             FROM automation_runs a JOIN automation_rules r ON r.id=a.rule_id AND r.task_id=a.task_id
             LEFT JOIN automation_runs p ON p.rule_id=a.rule_id AND p.occurrence=a.occurrence
                AND p.step_index=a.step_index-1 AND p.task_id=a.task_id AND p.status='succeeded'
                AND a.step_index>0 AND p.stopped=0
             WHERE a.id=?1 AND a.status='pending' AND a.stopped=0 AND a.detail=?2
                AND (a.step_index=0 OR p.id IS NOT NULL)";
        let (run, config, binding, previous) = db(self
            .connection
            .query_row(query, params![id, expected_detail], |row| {
                Ok((
                    read_run(row)?,
                    row.get::<_, String>("config")?,
                    row.get("binding")?,
                    row.get("previous_output")?,
                ))
            })
            .optional())?
        .ok_or(STALE)?;
        let rule: Rule = serde_json::from_str(&config).map_err(|_| STALE)?;
        if rule.connected()
            || !rule
                .steps
                .get(run.step_index)
                .is_some_and(|step| step.kind.is_desktop() && step.confirm)
        {
            return Err("仅可核对未关联外部连接的桌面步骤".into());
        }
        let task = self.task_for_work(&run, &rule)?.ok_or(STALE)?;
        Ok(Work {
            run,
            task,
            rule,
            binding,
            previous,
            force_confirm: true,
            foreground: false,
            grant: None,
        })
    }

    fn task_for_work(&self, run: &Run, rule: &Rule) -> Result<Option<Task>> {
        if !rule.enabled
            || rule.id != run.rule_id
            || rule.task_id != run.task_id
            || rule.steps.get(run.step_index).is_none()
            || rule.validate().is_err()
        {
            return Ok(None);
        }
        db(self
            .connection
            .query_row("SELECT * FROM tasks WHERE id=?1", [&run.task_id], read_task)
            .optional())
    }

    pub(crate) fn withdraw_browser_approval(&self, id: i64) -> Result<bool> {
        Ok(db(self.connection.execute(
            "UPDATE automation_runs AS a SET status='cancelled',next_poll=NULL,
                detail=detail||char(10)||'已撤回排队授权，未发送到 Chrome'
             WHERE id=?1 AND status='approved' AND stopped=0
             AND EXISTS(SELECT 1 FROM automation_rules r WHERE r.id=a.rule_id
                 AND json_extract(r.config,'$.steps['||a.step_index||'].kind')='browser')",
            [id],
        ))? == 1)
    }

    fn expire_browser_approvals(&self) -> Result<()> {
        // Replace the row just as on startup: old UI confirmations, cancellation
        // requests and worker snapshots must not match an identical new preview.
        db(self.connection.execute(
            "INSERT OR REPLACE INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,
                 step_index,status,force_confirm,group_id)
             SELECT a.rule_id,a.task_id,a.name,a.scheduled_at,a.occurrence,a.step_index,'queued',1,a.group_id
             FROM automation_runs a JOIN automation_rules r ON r.id=a.rule_id
             WHERE a.status='approved' AND a.stopped=0
                 AND (a.next_poll IS NULL OR a.next_poll<=unixepoch() OR a.next_poll>unixepoch()+?1)
                 AND json_extract(r.config,'$.steps['||a.step_index||'].kind')='browser'
             ORDER BY a.id",
            [BROWSER_APPROVAL_SECONDS],
        ))?;
        Ok(())
    }

    pub(crate) fn browser_task_active(&self, work: &Work) -> Result<bool> {
        let current: bool = db(self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_runs WHERE id=?1 AND status='running'
            AND stopped=0 AND detail=?2 AND rule_id=?3 AND task_id=?4 AND step_index=?5)",
            params![
                work.run.id,
                work.run.detail,
                work.rule.id,
                work.task.id,
                work.run.step_index as i64
            ],
            |row| row.get(0),
        ))?;
        Ok(current && self.task_for_work(&work.run, &work.rule)?.as_ref() == Some(&work.task))
    }

    #[cfg(test)]
    pub fn next_work_with_focus(&self, main_focused: bool) -> Result<Option<Work>> {
        self.next_dispatch(main_focused, false)
    }

    // A browser awaiting user consent cannot hold up another rule or pipeline.
    // Keep later approvals in SQLite until the single Chrome channel is free.
    pub(crate) fn next_dispatch(
        &self,
        main_focused: bool,
        browser_busy: bool,
    ) -> Result<Option<Work>> {
        self.expire_browser_approvals()?;
        let row=db(self.connection.query_row("SELECT a.*,0 AS foreground_available,r.config,r.binding,
            (SELECT output FROM automation_runs WHERE rule_id=a.rule_id AND occurrence=a.occurrence AND step_index=a.step_index-1) AS previous_output
            FROM automation_runs a JOIN automation_rules r ON a.rule_id=r.id
            WHERE (a.status='queued' AND (?1 OR a.next_poll IS NOT ?2))
               OR (a.status='approved' AND (NOT ?3 OR CASE WHEN json_valid(r.config)
                   THEN json_extract(r.config,'$.steps[' || a.step_index || '].kind') IS NOT 'browser'
                   ELSE 1 END))
               OR (a.status='watching' AND a.next_poll<=unixepoch())
            ORDER BY EXISTS(SELECT 1 FROM flow_grants WHERE id=a.id AND expires IS NOT NULL) DESC,a.id LIMIT 1",params![main_focused,ON_MAIN_FOCUS,browser_busy],|r| Ok((read_run(r)?,r.get::<_,String>("config")?,
                r.get::<_,String>("binding")?,r.get::<_,bool>("force_confirm")?,r.get::<_,Option<String>>("previous_output")?))).optional())?;
        let Some((run, config, binding, force_confirm, previous)) = row else {
            return Ok(None);
        };
        let Ok(rule) = serde_json::from_str::<Rule>(&config) else {
            self.end_action(run.id, "failed", "本机操作配置格式异常", &run.output)?;
            return Ok(None);
        };
        let Some(task) = self.task_for_work(&run, &rule)? else {
            self.end_action(
                run.id,
                "unknown",
                "任务或规则已失效，请检查历史执行结果",
                &run.output,
            )?;
            return Ok(None);
        };
        let foreground = run.status == "approved" && self.input_decision(&run)? == Some(true);
        Ok(Some(Work {
            grant: flow_grants::active(&self.connection, run.id)?,
            foreground,
            run,
            task,
            rule,
            binding,
            force_confirm,
            previous: previous.unwrap_or_default(),
        }))
    }

    fn input_decision(&self, run: &Run) -> Result<Option<bool>> {
        db(self.connection.query_row(
            "SELECT foreground FROM input_approvals WHERE id=?1 AND detail=?2 AND foreground IS NOT NULL",
            params![run.id, run.detail],
            |row| row.get(0),
        ).optional())
    }

    #[cfg(test)]
    pub fn authorize(&mut self, work: &Work, detail: &str, now: &str) -> Result<bool> {
        self.authorize_with_input(work, detail, now, false)
    }

    // An approval authorizes the displayed content, never a new payload.
    #[cfg(test)]
    pub fn authorize_with_input(
        &mut self,
        work: &Work,
        detail: &str,
        now: &str,
        foreground_available: bool,
    ) -> Result<bool> {
        self.authorize_preview(work, detail, now, foreground_available, None)
    }

    pub fn authorize_grid(&mut self, work: &Work, detail: &str, now: &str) -> Result<bool> {
        let id = work.run.id;
        if work.rule.background_only
            || !Plugins::read(self)?.desktop
            || (work.run.status == "approved"
                && !db(self.connection.query_row(
                    "SELECT EXISTS (SELECT 1 FROM grid_approvals WHERE id=?1)",
                    [id],
                    |r| r.get::<_, bool>(0),
                ))?)
        {
            self.end_action(id, "failed", "桌面粘贴授权已失效，未写入", "")?;
            return Ok(false);
        }
        let dispatch = self.authorize_preview(work, detail, now, false, None)?;
        if work.run.status == "queued" && !dispatch {
            db(self.connection.execute(
                "INSERT INTO grid_approvals
                SELECT id FROM automation_runs WHERE id=?1 AND status='pending' AND stopped=0",
                [id],
            ))?;
        }
        Ok(dispatch)
    }

    // Bind the first live tab before claiming step zero. A replacement tab or
    // navigation cannot inherit permission for any later step in the batch.
    pub(crate) fn bind_edit_page(&self, work: &Work, tab: &str, stamp: &str) -> Result<()> {
        if work.run.status != "queued" {
            return Ok(());
        }
        let id = work.run.id;
        let binding = serialized_hash(&(tab, stamp))?;
        let valid:Option<bool>=db(self.connection.query_row(
            "SELECT g.page=?2 OR (g.page IS NULL AND a.step_index=0) FROM automation_runs a
             JOIN edit_grants g USING(rule_id,occurrence) WHERE a.id=?1 AND a.status='queued' AND a.stopped=0",
            params![id,binding],|r| r.get(0)).optional())?;
        if valid == Some(false) {
            return Err("浏览器标签或页面已变化，已停止后续云效操作".into());
        }
        if valid.is_some() && work.run.step_index == 0 {
            db(self.connection.execute(
                "UPDATE edit_grants SET page=?2 WHERE (rule_id,occurrence) IN
                (SELECT rule_id,occurrence FROM automation_runs WHERE id=?1) AND page IS NULL",
                params![id, binding],
            ))?;
        }
        Ok(())
    }

    pub(crate) fn check_edit(&self, id: i64, batch: bool) -> Result<()> {
        let active: bool = db(self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_runs a WHERE a.id=?1 AND a.status='running' AND a.stopped=0
             AND (NOT ?2 OR EXISTS(SELECT 1 FROM edit_grants g
                WHERE g.rule_id=a.rule_id AND g.occurrence=a.occurrence AND g.next_step=a.step_index+1
                  AND g.page IS NOT NULL AND g.expires>unixepoch())))",
            params![id,batch], |row| row.get(0),
        ))?;
        if !active {
            return Err("云效编辑已停止或授权过期，请检查工作项，勿重复提交".into());
        }
        Ok(())
    }

    pub fn check_grid(&self, id: i64) -> Result<()> {
        let active = db(self.connection.query_row(
            "SELECT EXISTS (
            SELECT 1 FROM automation_runs JOIN grid_approvals USING(id)
            WHERE id=?1 AND status='running' AND stopped=0)",
            [id],
            |row| row.get::<_, bool>(0),
        ))?;
        if active && Plugins::read(self)?.desktop {
            Ok(())
        } else {
            Err("本次粘贴已停止，请核对已填写的行，勿重复操作".into())
        }
    }

    pub fn authorize_preview(
        &mut self,
        work: &Work,
        detail: &str,
        now: &str,
        foreground_available: bool,
        preview: Option<&crate::desktop_actions::Preview>,
    ) -> Result<bool> {
        let run = &work.run;
        let approved = run.status == "approved";
        let late = !approved && run.step_index == 0 && run.scheduled_at.as_str() < now;
        let confirmation =
            work.force_confirm || work.step().confirm || late || work.step().kind == Kind::OpenUrl;
        let fill = work.step().kind == Kind::AppFill && work.step().confirm;
        let available = fill && foreground_available && !work.rule.background_only;
        let refusal = if work.rule.background_only && (work.foreground || work.grant.is_some()) {
            Some("仅后台执行不接受前台输入或连续授权，已停止".into())
        } else if approved && detail != run.detail {
            Some(if work.step().kind.is_desktop() {
                crate::desktop_actions::change_reason(&run.detail, detail)
            } else {
                "确认后内容发生变化，请重新发起并核对".to_string()
            })
        } else if let Some(grant) = &work.grant
            && !grant.valid(&self.connection, work, preview)?
        {
            Some("本次流程授权已过期或目标变化，未执行（FLOW_EXPIRED）".into())
        } else if (work.foreground && (!approved || !available))
            || (approved && fill && self.input_decision(run)? != Some(work.foreground))
            || (work.step().kind == Kind::YunxiaoEdit
                && (work.grant.is_some()
                    || !work.step().confirm
                    || (approved && self.input_decision(run)? != Some(false))))
        {
            Some("本次输入授权已失效或前台输入不可用，未执行，请重新核对".to_string())
        } else {
            None
        };
        if let Some(reason) = refusal {
            db(self.connection.execute(
                "UPDATE automation_runs SET status='failed',detail=detail||char(10)||?1
                 WHERE id=?2 AND status=?3 AND stopped=0",
                params![reason, run.id, run.status],
            ))?;
            return Ok(false);
        }
        let batch = !work.rule.background_only && work.step().kind == Kind::YunxiaoEdit && run.status=="queued" && db(self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_runs a JOIN edit_grants g USING(rule_id,occurrence)
            WHERE a.id=?1 AND g.digest=?2 AND g.expires>unixepoch() AND a.step_index=?3 AND a.stopped=0 AND g.page IS NOT NULL AND g.next_step=a.step_index)",
            params![run.id,serialized_hash(&work.rule)?,i64::try_from(run.step_index).map_err(|_|"无效步骤")?], |row| row.get::<_,bool>(0)))?;
        let dispatch = batch || approved || !confirmation || work.grant.is_some();
        let summary = work.grant.as_ref().map(|g| g.summary(detail));
        let summary = if batch {
            Some(format!("已授权本次云效操作\n{detail}"))
        } else {
            summary
        };
        let new_status = if dispatch { "running" } else { "pending" };
        let tx = db(self.connection.transaction())?;
        let count = db(tx.execute(
            "UPDATE automation_runs SET status=?1,next_poll=NULL,force_confirm=force_confirm OR ?7,
                detail=CASE WHEN ?5 THEN ?2||char(10)||'本次已确认前台输入' ELSE ?2 END
             WHERE id=?3 AND status=?4 AND stopped=0 AND detail=?6 AND force_confirm=?8
             AND (NOT ?9 OR (next_poll>unixepoch() AND next_poll<=unixepoch()+?10))",
            params![
                new_status,
                summary.as_deref().unwrap_or(detail),
                run.id,
                run.status,
                work.foreground,
                run.detail,
                late,
                work.force_confirm,
                approved && work.step().kind == Kind::Browser,
                BROWSER_APPROVAL_SECONDS
            ],
        ))?;
        if count == 1 && dispatch && resume::reconcilable_table(work) {
            resume::remember(&tx, work, true)?;
        }
        if count == 1 && batch {
            db(tx.execute(
                "UPDATE edit_grants SET next_step=next_step+1 WHERE (rule_id,occurrence) IN
                (SELECT rule_id,occurrence FROM automation_runs WHERE id=?1)",
                [run.id],
            ))?;
        }
        if count == 1
            && !dispatch
            && !work.rule.background_only
            && let Some(preview) = preview
        {
            flow_grants::issue(&tx, work, detail, preview)?;
        }
        if count == 1 && !dispatch && available {
            db(tx.execute(
                "INSERT INTO input_approvals(id,detail) VALUES(?1,?2)",
                params![run.id, detail],
            ))?;
        }
        db(tx.commit())?;
        Ok(count == 1 && dispatch)
    }

    pub fn watch_pipeline(&self, id: i64, number: u64) -> Result<()> {
        db(self.connection.execute("UPDATE automation_runs SET status=CASE WHEN stopped=0 THEN 'watching' ELSE 'unknown' END,
            next_poll=unixepoch()+15,output=?1 WHERE id=?2 AND status IN ('running','watching')",
            params![number.to_string(),id]))?;
        Ok(())
    }

    pub fn end_action(&self, id: i64, status: &str, reason: &str, output: &str) -> Result<()> {
        self.record_end(id, status, reason, output).map(drop)
    }

    fn record_end(&self, id: i64, status: &str, reason: &str, output: &str) -> Result<usize> {
        db(self.connection.execute(
            "UPDATE automation_runs SET status=?1,output=?2,
            detail=CASE WHEN detail='' THEN ?3 ELSE detail||char(10)||?3 END
            WHERE id=?4 AND status IN ('queued','approved','running','watching')",
            params![status, output, reason, id],
        ))
    }

    pub fn complete_linked(&mut self, work: &Work) -> Result<()> {
        let now = self.local_minute()?;
        let tx = db(self.connection.transaction())?;
        if work.step().kind != Kind::Finish || work.task.completed {
            return Err("不可完成此任务".into());
        }
        let current = task_matches(&tx, &work.task)?;
        db(tx.execute("UPDATE automation_runs SET status='cancelled',detail=detail||char(10)||'任务或规则已变更，未完成待办'
            WHERE id=?1 AND status='running' AND (stopped=1 OR NOT ?2)",params![work.run.id,current]))?;
        if super::bug_links::automatic_completion_blocked(&tx, &work.task.id)? {
            db(tx.execute(
                "UPDATE automation_runs SET status='failed',
                    detail=detail||char(10)||'该待办关联云效缺陷，请手动勾选完成，或先解除关联'
                 WHERE id=?1 AND status='running' AND stopped=0",
                [work.run.id],
            ))?;
            return db(tx.commit());
        }
        let changed = db(tx.execute(
            "UPDATE automation_runs SET status='succeeded',output='已按云效状态完成待办'
            WHERE id=?1 AND status='running' AND stopped=0",
            [work.run.id],
        ))?;
        if changed == 1 {
            repeat::complete(&tx, &work.task.id, true, &now[..10])?;
            record_daily_snapshot(&tx, &now[..10])?;
        }
        db(tx.commit())
    }

    pub fn succeed(&mut self, work: &Work, output: &str) -> Result<()> {
        self.record_success(
            work,
            output,
            work.foreground || work.step().kind.activates_window(),
            "",
        )
    }

    pub(crate) fn succeed_session(
        &mut self,
        work: &Work,
        output: &str,
        thread: &str,
    ) -> Result<()> {
        self.record_success(work, output, false, &format!("\nCodex 会话 · {thread}"))
    }

    // A headless action can leave the target in front without keyboard consent.
    pub fn succeed_with_target_active(&mut self, work: &Work, output: &str) -> Result<()> {
        self.record_success(work, output, true, "")
    }

    fn record_success(
        &mut self,
        work: &Work,
        output: &str,
        await_return: bool,
        receipt: &str,
    ) -> Result<()> {
        // Keep the original column order with this receipt. Editing a rule
        // must not relabel a previous session's tab-separated output.
        let mut receipt = receipt.to_owned();
        if work.step().kind == Kind::Session
            && let Some(table) = work.rule.steps.get(work.run.step_index + 1)
            && table.kind == Kind::FeishuTable
        {
            receipt.push_str("\n表格列与分区\n");
            receipt.push_str(&table.field);
        }
        let tx = db(self.connection.transaction())?;
        let id = work.run.id;
        let updated=db(tx.execute("UPDATE automation_runs SET status='succeeded',output=?1,detail=detail||?3 WHERE id=?2 AND status IN ('running','watching')",
            params![output,id,receipt]))?;
        // Link the new ID to this rule only if it has no existing source.
        // A stopped rule may have changed while the remote call was in flight.
        if updated == 1
            && work.step().kind == Kind::CreateWorkitem
            && work.rule.workitem_id.is_empty()
        {
            crate::integrations::check_id(output)?;
            db(tx.execute(
                "UPDATE automation_rules SET config=json_set(config,'$.workitemId',?1)
                WHERE id=?2 AND EXISTS(SELECT 1 FROM automation_runs WHERE id=?3 AND stopped=0)",
                params![output, work.rule.id, id],
            ))?;
        }
        let mut child = None;
        if updated == 1
            && let Some(next) = work.rule.steps.get(work.run.step_index + 1)
        {
            // Capture the next desktop approval only once the user has returned to Todo.
            let wake = (await_return && next.kind.is_desktop() && !flow_grants::covers_next(work))
                .then_some(ON_MAIN_FOCUS);
            let inserted=db(tx.execute(
                "INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,step_index,force_confirm,next_poll,group_id)
                 SELECT rule_id,task_id,name,scheduled_at,occurrence,step_index+1,force_confirm OR ?3,?2,group_id
                 FROM automation_runs WHERE id=?1 AND stopped=0",
                params![id, wake,work.grant.is_some()],
            ))?;
            if inserted == 1 {
                child = Some(tx.last_insert_rowid());
            }
        }
        flow_grants::advance(&tx, work, child)?;
        db(tx.commit())
    }
}

#[cfg(test)]
#[path = "automation_tests.rs"]
mod tests;

#[cfg(test)]
impl Store {
    pub(crate) fn expire_test_grant(&self) {
        self.connection
            .execute("UPDATE temp.flow_grants SET expires=unixepoch()-1", [])
            .unwrap();
    }
}
