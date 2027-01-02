//! One explicit approval associates one task with one Yunxiao defect.
//! The first completion is recorded by SQLite, including during the initial update.
//! In-flight writes are never re-issued after a crash or an ambiguous receipt.
use super::{
    Mutation, Result, Store, apply_mutation, db, record_daily_snapshot, serialized_hash,
    valid_date, validate_id, validate_title,
};
use crate::{
    Database,
    browser::chrome::BrowserTarget,
    integrations::{self, BugAction, BugPreview, BugReceipt, yunxiao_chrome as chrome},
};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

const EXPIRED: &str = "确认已失效或日期、连接已变更，请重新读取云效缺陷";
const CHANGED: &str = "原云效缺陷、工作流或计划日期已变化，请在云效中核对";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub task_id: String,
    pub number: String,
    pub title: String,
    pub url: String,
    pub status: String,
    pub detail: String,
}

// A committed receipt remains authoritative after the preview expires,
// the user switches accounts or the task is removed.
fn pending_hash(
    connection: &rusqlite::Connection,
    operation_id: &str,
    token: &str,
    id: &str,
    day: &str,
) -> Result<Option<String>> {
    validate_id(operation_id)?;
    validate_id(id)?;
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) || !valid_date(day) {
        return Err(EXPIRED.into());
    }
    let hash = serialized_hash(&("start-yunxiao-bug-v1", token, id, day))?;
    let prior: Option<String> = db(connection
        .query_row(
            "SELECT operation_hash FROM receipts WHERE id=?1",
            [operation_id],
            |r| r.get(0),
        )
        .optional())?;
    match prior {
        None => Ok(Some(hash)),
        Some(existing) if existing == hash => Ok(None),
        Some(_) => Err("重复请求与原操作不一致".into()),
    }
}

// The completion trigger schedules remote writes. A local automation step
// cannot grant the user's manual completion of a linked defect.
pub(super) fn automatic_completion_blocked(
    tx: &rusqlite::Transaction<'_>,
    task: &str,
) -> Result<bool> {
    db(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM bug_links WHERE task_id=?1 AND finished IS NULL
         AND status IN ('等待开始','正在开始','处理中'))",
        [task],
        |row| row.get(0),
    ))
}

impl Store {
    pub fn init_bug_links(&self) -> Result<()> {
        db(self.connection.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS bug_previews(
                token TEXT PRIMARY KEY, url TEXT NOT NULL, revision TEXT NOT NULL,
                preview TEXT NOT NULL, issued INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS bug_links(
                task_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE,
                url TEXT NOT NULL UNIQUE, revision TEXT NOT NULL, preview TEXT NOT NULL CHECK(json_valid(preview)),
                started INTEGER NOT NULL, finished INTEGER, finished_day TEXT,
                status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
             );
             CREATE TRIGGER IF NOT EXISTS bug_deleted AFTER DELETE ON tasks BEGIN
                DELETE FROM bug_links WHERE task_id=OLD.id;
             END;
             CREATE TRIGGER IF NOT EXISTS bug_completed AFTER UPDATE OF completed ON tasks
             WHEN OLD.completed=0 AND NEW.completed=1 BEGIN
                UPDATE bug_links SET finished=round(unixepoch('subsec')*1000),
                    finished_day=date('now','localtime'),
                    status=CASE WHEN status='处理中' THEN '等待完成' ELSE status END
                WHERE task_id=NEW.id AND finished IS NULL AND status IN ('等待开始','正在开始','处理中');
             END;
             CREATE TRIGGER IF NOT EXISTS bug_reopened AFTER UPDATE OF completed ON tasks
             WHEN OLD.completed=1 AND NEW.completed=0 BEGIN
                UPDATE bug_links SET status='已停止',
                    detail='已撤销完成，后续不再同步。已发出的请求无法撤回，请核对云效。'
                WHERE task_id=NEW.id AND status IN ('等待开始','正在开始','等待完成','正在完成');
             END;",
        ))?;
        self.recover_bug_jobs()
    }

    // Only call between jobs on the single dispatcher, never during a remote request.
    pub(crate) fn recover_bug_jobs(&self) -> Result<()> {
        db(self.connection.execute_batch(
            "UPDATE bug_links SET status='待核对',
                detail='上次同步中断，请核对云效状态、计划日期和工时，勿重复操作。'
             WHERE status IN ('正在开始','正在完成');",
        ))
    }

    pub fn bug_links(&self) -> Result<Vec<Link>> {
        let mut statement = db(self.connection.prepare(
            "SELECT task_id, coalesce(nullif(preview->>'$.item.number',''),preview->>'$.item.id'),preview->>'$.item.title',url,status,detail
             FROM bug_links ORDER BY started DESC,task_id",
        ))?;
        let links = db(statement.query_map([], |row| {
            Ok(Link {
                task_id: row.get(0)?,
                number: row.get(1)?,
                title: row.get(2)?,
                url: row.get(3)?,
                status: row.get(4)?,
                detail: row.get(5)?,
            })
        }))?;
        db(links.collect())
    }

    pub fn unlink_bug(&mut self, task_id: &str, url: &str) -> Result<()> {
        if db(self.connection.execute(
            "DELETE FROM bug_links WHERE task_id=?1 AND url=?2 AND status IN ('等待开始','处理中')",
            params![task_id, url],
        ))? != 1
        {
            return Err("云效关联已变化或正在同步，请刷新后核对".into());
        }
        Ok(())
    }

    pub fn issue_bug(&mut self, url: &str, revision: &str, preview: &BugPreview) -> Result<String> {
        check_start(url, revision, preview)?;
        self.issue_preview(url, revision, &preview.date, preview)
    }

    pub fn issue_browser_bug(&mut self, url: &str, preview: &chrome::Preview) -> Result<String> {
        if let Some(reason) = &preview.blocked {
            return Err(reason.clone());
        }
        preview.plan.validate(url)?;
        self.issue_preview(url, chrome::REVISION, &preview.plan.date, &preview.plan)
    }

    // Resolve the channel from the short-lived native approval. The renderer
    // cannot redirect an approved action to a different connection.
    pub fn browser_bug_token(&self, token: &str) -> Result<Option<BrowserTarget>> {
        let approval: Option<String> = db(self
            .connection
            .query_row(
                "SELECT CASE WHEN revision=?2 THEN preview END FROM bug_previews
             WHERE token=?1 AND unixepoch()-issued BETWEEN 0 AND 299",
                params![token, chrome::REVISION],
                |row| row.get(0),
            )
            .optional())?
        .ok_or(EXPIRED)?;
        approval
            .map(|value| {
                serde_json::from_str::<chrome::Approval>(&value)
                    .map(|plan| plan.browser)
                    .map_err(|_| EXPIRED.to_owned())
            })
            .transpose()
    }

    fn issue_preview(
        &mut self,
        url: &str,
        revision: &str,
        date: &str,
        preview: &impl Serialize,
    ) -> Result<String> {
        if date != &self.local_minute()?[..10] {
            return Err(EXPIRED.into());
        }
        let value = serde_json::to_string(preview).map_err(|_| EXPIRED)?;
        let tx = db(self.connection.transaction())?;
        db(tx.execute(
            "DELETE FROM bug_previews WHERE issued<=unixepoch()-300 OR (url=?1 AND revision=?2)",
            params![url, revision],
        ))?;
        let token = db(tx.query_row(
            "INSERT INTO bug_previews VALUES(lower(hex(randomblob(16))),?1,?2,?3,unixepoch()) RETURNING token",
            params![url, revision, value], |row| row.get(0),
        ))?;
        db(tx.commit())?;
        Ok(token)
    }

    pub fn bug_started(
        &self,
        operation_id: &str,
        token: &str,
        id: &str,
        day: &str,
    ) -> Result<bool> {
        Ok(pending_hash(&self.connection, operation_id, token, id, day)?.is_none())
    }

    pub fn start_bug(
        &mut self,
        token: &str,
        operation_id: &str,
        id: &str,
        day: &str,
        revision: &str,
    ) -> Result<()> {
        let tx = db(self.connection.transaction())?;
        let Some(hash) = pending_hash(&tx, operation_id, token, id, day)? else {
            return Ok(());
        };
        let (url, value): (String, String) = db(tx
            .query_row(
                "DELETE FROM bug_previews WHERE token=?1 AND revision=?2
              AND date('now','localtime')=?3 AND unixepoch()-issued BETWEEN 0 AND 299
             RETURNING url,preview",
                params![token, revision, day],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional())?
        .ok_or(EXPIRED)?;
        let (item, date) = if revision == chrome::REVISION {
            let plan: chrome::Approval = serde_json::from_str(&value).map_err(|_| EXPIRED)?;
            plan.validate(&url)?;
            (plan.item, plan.date)
        } else {
            let preview: BugPreview = serde_json::from_str(&value).map_err(|_| EXPIRED)?;
            check_start(&url, revision, &preview)?;
            (preview.item, preview.date)
        };
        if date != day {
            return Err(EXPIRED.into());
        }
        let create = Mutation::Create {
            id: id.into(),
            title: item.title,
            due_date: None,
            due_time: None,
        };
        apply_mutation(&tx, day, &create)?;
        if db(tx.execute(
            "INSERT INTO bug_links(task_id,operation_id,url,revision,preview,started,status)
             VALUES(?1,?2,?3,?4,?5,round(unixepoch('subsec')*1000),'等待开始')
             ON CONFLICT(url) DO NOTHING",
            params![id, operation_id, url, revision, value],
        ))? != 1
        {
            return Err("此云效工作项已关联待办，请查看原关联".into());
        }
        db(tx.execute("DELETE FROM bug_previews WHERE url=?1", [&url]))?;
        db(tx.execute(
            "INSERT INTO receipts(id,operation_hash) VALUES(?1,?2)",
            params![operation_id, hash],
        ))?;
        record_daily_snapshot(&tx, day)?;
        db(tx.commit())
    }

    // The claim commits before any connection or network access.
    fn claim_bug(&mut self) -> Result<Option<Job>> {
        db(self.connection.query_row(
            "UPDATE bug_links SET status=CASE status WHEN '等待开始' THEN '正在开始' ELSE '正在完成' END
             WHERE operation_id=(SELECT operation_id FROM bug_links WHERE status IN ('等待开始','等待完成')
                 ORDER BY started,task_id LIMIT 1)
             RETURNING operation_id,status,url,revision,preview,started,finished,finished_day",
            [], |r| Ok(Job {
                operation: r.get(0)?, status: r.get(1)?, url: r.get(2)?, revision: r.get(3)?,
                preview: r.get(4)?, started: r.get(5)?, finished: r.get(6)?, day: r.get(7)?,
            }),
        ).optional())
    }

    fn confirm_job(&self, job: &Job) -> Result<()> {
        let current: bool = db(self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM bug_links b JOIN tasks t ON t.id=b.task_id
             WHERE b.operation_id=?1 AND b.status=?2 AND b.revision=?3 AND b.preview=?4 AND b.url=?5
               AND b.started=?6 AND (b.status='正在开始' OR
                 (b.status='正在完成' AND t.completed=1 AND b.finished=?7 AND b.finished_day=?8)))",
            params![
                job.operation,
                job.status,
                job.revision,
                job.preview,
                job.url,
                job.started,
                job.finished,
                job.day
            ],
            |row| row.get(0),
        ))?;
        if !current {
            return Err("本地关联已取消或更改，已停止同步".into());
        }
        Ok(())
    }

    fn record_bug(&self, job: &Job, result: Result<BugReceipt>) -> Result<()> {
        let (status, detail) = match result {
            Err(reason) => ("同步失败", reason),
            Ok(receipt) => {
                let status = match (job.status.as_str(), receipt.updated, &receipt.effort_id) {
                    ("正在开始", true, None) => "处理中",
                    // Chrome verifies the exact change in the displayed total.
                    // Only the API returns a worklog ID.
                    ("正在完成", true, None) if job.revision == chrome::REVISION => "已完成",
                    ("正在完成", true, Some(id)) if integrations::check_id(id).is_ok() => {
                        "已完成"
                    }
                    _ => "待核对",
                };
                (status, receipt.message)
            }
        };
        // Re-read completion inside the update. A cancellation always wins,
        // even if the task was deleted and created again under its old ID.
        db(self.connection.execute(
            "UPDATE bug_links SET status=CASE WHEN ?1='处理中' AND finished IS NOT NULL
               THEN '等待完成' ELSE ?1 END,detail=?2 WHERE operation_id=?3 AND status=?4",
            params![status, detail, job.operation, job.status],
        ))?;
        Ok(())
    }
}

fn check_start(url: &str, revision: &str, start: &BugPreview) -> Result<()> {
    validate_title(&start.item.title)?;
    if revision.is_empty()
        || revision == chrome::REVISION
        || start.revision() != revision
        || !start.matches_url(url)?
        || start.action != BugAction::Start
        || start.minutes.is_some()
        || !valid_date(&start.date)
        || start.start_id == start.done_id
        || start.target_status != start.start_status
    {
        return Err(EXPIRED.into());
    }
    Ok(())
}

fn check_finish(start: &BugPreview, finish: &BugPreview, day: &str, minutes: u32) -> Result<()> {
    if !start.same_binding(finish)
        || finish.action != BugAction::Finish
        || finish.date != day
        || finish.minutes != Some(minutes)
        || finish.current_id != start.start_id
        || finish.target_status != start.done_status
        || finish.planned_start.as_deref() != Some(start.effective_start())
        || day < start.date.as_str()
        || day < start.effective_start()
        || finish.planned_finish != start.planned_finish
    {
        return Err(CHANGED.into());
    }
    Ok(())
}

#[derive(Clone)]
struct Job {
    operation: String,
    status: String,
    url: String,
    revision: String,
    preview: String,
    started: i64,
    finished: Option<i64>,
    day: Option<String>,
}

impl Job {
    fn completion(&self) -> Result<(&str, u32)> {
        let day = self
            .day
            .as_deref()
            .filter(|d| valid_date(d))
            .ok_or(CHANGED)?;
        let elapsed = self
            .finished
            .and_then(|v| v.checked_sub(self.started))
            .filter(|v| *v >= 0)
            .ok_or("完成时间早于开始时间，请人工核对工时")?;
        let minutes =
            u32::try_from((elapsed as u64).div_ceil(60_000).max(1)).map_err(|_| CHANGED)?;
        Ok((day, minutes))
    }

    async fn dispatch(&self, database: &Database) -> Result<BugReceipt> {
        if self.revision == chrome::REVISION {
            let job = self.clone();
            let db = database.clone();
            let plan: chrome::Approval = serde_json::from_str(&job.preview).map_err(|_| CHANGED)?;
            let browser = plan.browser;
            return tokio::task::spawn_blocking(move || {
                let finish = match job.status.as_str() {
                    "正在开始" => None,
                    "正在完成" => Some(job.completion()?),
                    _ => return Err(CHANGED.into()),
                };
                chrome::apply(&job.url, &plan, finish, || db.with(|s| s.confirm_job(&job)))
            })
            .await
            .map_err(|_| browser.message("Chrome 同步中断，请核对云效，勿重复操作"))?;
        }
        let start: BugPreview = serde_json::from_str(&self.preview).map_err(|_| CHANGED)?;
        check_start(&self.url, &self.revision, &start)?;
        let connection = integrations::load()?;
        if connection.revision() != self.revision {
            return Err("云效连接已变更，已停止同步".into());
        }
        let preview = if self.status == "正在开始" {
            start
        } else {
            let (day, minutes) = self.completion()?;
            let finish = connection
                .preview_bug(&self.url, BugAction::Finish, day, Some(minutes))
                .await?;
            check_finish(&start, &finish, day, minutes)?;
            finish
        };
        connection
            .apply_current_bug(&preview, || database.with(|s| s.confirm_job(self)))
            .await
    }
}

pub(crate) async fn process(database: &Database) -> Result<bool> {
    let Some(job) = database.with(Store::claim_bug)? else {
        return Ok(false);
    };
    let result = job.dispatch(database).await;
    database.with(|s| s.record_bug(&job, result))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    const URL: &str = "https://devops.aliyun.com/projex/project/project/bug/defect";

    fn setup() -> Result<(Store, BugPreview)> {
        let store = Store::open(Path::new(":memory:"))?;
        let preview = serde_json::from_value(serde_json::json!({
            "item":{"id":"defect","number":"BUG-42","title":"关联测试","status":"待处理"},
            "projectId":"project","action":"start","date":&store.local_minute()?[..10],
            "targetStatus":"处理中","startStatus":"处理中","doneStatus":"已完成",
            "startId":"doing","doneId":"done","currentId":"todo","detail":"测试联动",
            "organizationId":"organization","revision":"v1","typeId":"type",
            "startField":"start","finishField":"finish"
        }))
        .unwrap();
        Ok((store, preview))
    }

    fn linked() -> Result<(Store, String)> {
        let (mut store, preview) = setup()?;
        let token = store.issue_bug(URL, "v1", &preview)?;
        store.start_bug(&token, "op", "task", &preview.date, "v1")?;
        Ok((store, preview.date))
    }

    fn complete(store: &mut Store, operation: &str, day: &str, completed: bool) -> Result<()> {
        store.apply(
            operation,
            day,
            &Mutation::Complete {
                id: "task".into(),
                completed,
                expected: store.tasks()?.pop(),
            },
        )?;
        Ok(())
    }

    fn receipt(id: Option<&str>) -> BugReceipt {
        BugReceipt {
            updated: true,
            effort_id: id.map(String::from),
            message: "已核对".into(),
        }
    }

    #[test]
    fn browser_approval_is_bound_to_preview_and_records_verified_total_without_api_id() -> Result<()>
    {
        let (mut store, api) = setup()?;
        let day = &api.date;
        let api_token = store.issue_bug(URL, "v1", &api)?;
        assert_eq!(store.browser_bug_token(&api_token)?, None);
        let plan = serde_json::from_value(serde_json::json!({
            "item":{"id":"defect","number":"","title":"测试","status":"再次打开"},
            "projectId":"project","date":day,"plannedStart":null,"plannedFinish":null,
            "effortMinutes":0,"workflow":"bug","tab":"1/2/3","stamp":"123"
        }))
        .unwrap();
        let mut preview = chrome::Preview {
            plan,
            blocked: Some("只读".into()),
        };
        assert!(store.issue_browser_bug(URL, &preview).is_err());
        preview.blocked = None;
        let token = store.issue_browser_bug(URL, &preview)?;
        // An out-of-order API preview must not evict a newer Chrome approval.
        assert_eq!(store.browser_bug_token(&api_token)?, None);
        let _late_api = store.issue_bug(URL, "v1", &api)?;
        assert!(store.browser_bug_token(&api_token).is_err());
        assert_eq!(
            store.browser_bug_token(&token)?,
            Some(BrowserTarget::Chrome)
        );
        assert!(store.start_bug(&token, "op", "task", day, "v1").is_err());
        store.start_bug(&token, "op", "task", day, chrome::REVISION)?;
        assert!(store.browser_bug_token(&token).is_err());
        assert!(store.bug_started("op", &token, "task", day)?);
        let start = store.claim_bug()?.unwrap();
        assert_eq!(start.revision, chrome::REVISION);
        assert_eq!(store.bug_links()?[0].number, "defect");
        store.record_bug(&start, Ok(receipt(None)))?;
        complete(&mut store, "done", day, true)?;
        let finish = store.claim_bug()?.unwrap();
        assert_eq!(finish.status, "正在完成");
        store.record_bug(&finish, Ok(receipt(None)))?;
        assert_eq!(store.bug_links()?[0].status, "已完成");
        complete(&mut store, "undo", day, false)?;
        complete(&mut store, "again", day, true)?;
        assert!(store.claim_bug()?.is_none());
        Ok(())
    }

    #[test]
    fn browser_binding_survives_restart_and_a_new_preview_revokes_the_old_token() -> Result<()> {
        let path = super::super::tests::fresh_path();
        let mut store = Store::open(&path)?;
        let day = &store.local_minute()?[..10];
        let mut preview = chrome::Preview {
            plan: serde_json::from_value(serde_json::json!({
                "item":{"id":"defect","number":"BUG-42","title":"示例","status":"待处理"},
                "projectId":"project","date":day,"plannedStart":null,"plannedFinish":null,
                "tab":"1/2/3","stamp":"123"
            }))
            .unwrap(),
            blocked: None,
        };
        let old = store.issue_browser_bug(URL, &preview)?;
        preview.plan.browser = BrowserTarget::Brave;
        let token = store.issue_browser_bug(URL, &preview)?;
        assert_eq!(store.browser_bug_token(&token)?, Some(BrowserTarget::Brave));
        assert!(
            store
                .start_bug(&old, "op", "task", day, chrome::REVISION)
                .is_err()
        );
        assert!(store.tasks()?.is_empty());
        store.start_bug(&token, "op", "task", day, chrome::REVISION)?;
        drop(store);
        let mut store = Store::open(&path)?;
        let start = store.claim_bug()?.unwrap();
        let plan: chrome::Approval = serde_json::from_str(&start.preview).unwrap();
        assert_eq!(plan.browser, BrowserTarget::Brave);
        store.record_bug(&start, Ok(receipt(None)))?;
        complete(&mut store, "done", day, true)?;
        assert_eq!(store.claim_bug()?.unwrap().preview, start.preview);
        drop(store);
        std::fs::remove_file(path).unwrap();
        Ok(())
    }

    #[test]
    fn paste_worklog_is_fixed_when_linking_and_consumed_once_after_restart() -> Result<()> {
        for (kind, workflow) in [("task", "task"), ("bug", "bug")] {
            let path = super::super::tests::fresh_path();
            let mut store = Store::open(&path)?;
            let day = &store.local_minute()?[..10];
            let url = URL.replace("/bug/", &format!("/{kind}/"));
            let mut preview = chrome::Preview {
                plan: serde_json::from_value(serde_json::json!({
                    "item":{"id":"defect","number":"T1","title":"测试","status":"待处理"},
                    "projectId":"project","date":day,"workflow":workflow,"effortMinutes":0,
                    "datesOnly":true,"tab":"1/2/3","stamp":"123"
                }))
                .unwrap(),
                blocked: None,
            };
            preview.plan.enable_paste_worklog()?;
            let token = store.issue_browser_bug(&url, &preview)?;
            store.start_bug(&token, "op", "task", day, chrome::REVISION)?;
            let start = store.claim_bug()?.unwrap();
            store.record_bug(&start, Ok(receipt(None)))?;
            drop(store);
            let mut store = Store::open(&path)?;
            complete(&mut store, "done", day, true)?;
            let finish = store.claim_bug()?.unwrap();
            assert_eq!(finish.preview, start.preview);
            assert!(
                serde_json::from_str::<chrome::Approval>(&finish.preview)
                    .unwrap()
                    .paste_worklog()
            );
            assert!(finish.completion()?.1 >= 1);
            store.record_bug(&finish, Ok(receipt(None)))?;
            complete(&mut store, "undo", day, false)?;
            complete(&mut store, "again", day, true)?;
            assert!(store.claim_bug()?.is_none());
            drop(store);
            std::fs::remove_file(path).unwrap();
        }
        Ok(())
    }

    #[test]
    fn chrome_paste_can_start_without_account_fields_but_never_from_read_only_preview() -> Result<()>
    {
        let (mut store, api) = setup()?;
        let day = &api.date;
        let plan = serde_json::from_value(serde_json::json!({
            "item":{"id":"defect","number":"BUG-42","title":"示例","status":"待处理"},
            "projectId":"project","date":day,"plannedStart":null,"plannedFinish":null,
            "datesOnly":true,"tab":"1/2/3","stamp":"123"
        }))
        .unwrap();
        let mut preview = chrome::Preview {
            plan,
            blocked: Some("只读".into()),
        };
        assert!(store.issue_browser_bug(URL, &preview).is_err());
        assert!(store.claim_bug()?.is_none());
        preview.blocked = None;
        let token = store.issue_browser_bug(URL, &preview)?;
        store.start_bug(&token, "op", "task", day, chrome::REVISION)?;
        let start = store.claim_bug()?.unwrap();
        let stored: serde_json::Value = serde_json::from_str(&start.preview).unwrap();
        assert_eq!(stored["datesOnly"], true);
        assert!(stored.get("accountHash").is_none());
        Ok(())
    }

    #[test]
    fn single_use_approval_is_bound_to_defect_connection_day_and_operation() -> Result<()> {
        let (mut store, preview) = setup()?;
        let day = &preview.date;
        assert!(
            store
                .issue_bug(&URL.replace("defect", "other"), "v1", &preview)
                .is_err()
        );
        let token = store.issue_bug(URL, "v1", &preview)?;
        assert_eq!(token.len(), 32);
        assert!(store.start_bug(&token, "op", "task", day, "v2").is_err());
        assert!(
            store
                .start_bug(&token, "op", "task", "2001-01-01", "v1")
                .is_err()
        );
        db(store
            .connection
            .execute("UPDATE bug_previews SET issued=unixepoch()-300", []))?;
        assert!(store.start_bug(&token, "op", "task", day, "v1").is_err());
        assert!(store.tasks()?.is_empty());
        let token = store.issue_bug(URL, "v1", &preview)?;
        assert!(!store.bug_started("op", &token, "task", day)?);
        store.start_bug(&token, "op", "task", day, "v1")?;
        assert!(store.bug_started("op", &token, "task", day)?);
        assert!(store.bug_started("op", &token, "other", day).is_err());
        store.start_bug(&token, "op", "task", day, "v1")?;
        assert!(store.start_bug(&token, "op", "other", day, "v1").is_err());
        assert!(
            store
                .start_bug(&token, "another", "other", day, "v1")
                .is_err()
        );
        let duplicate = store.issue_bug(URL, "v1", &preview)?;
        assert!(
            store
                .start_bug(&duplicate, "another", "other", day, "v1")
                .is_err()
        );
        assert_eq!(store.tasks()?.len(), 1);
        assert_eq!(store.tasks()?[0].title, preview.item.title);
        assert_eq!(store.bug_links()?[0].number, "BUG-42");
        assert!(store.unlink_bug("task", "another").is_err());
        store.unlink_bug("task", URL)?;
        assert!(store.claim_bug()?.is_none());
        store.start_bug(&duplicate, "another", "other", day, "v1")?;
        Ok(())
    }

    #[test]
    fn restart_drops_unapproved_tokens_and_recovers_only_unclaimed_jobs() -> Result<()> {
        let path = super::super::tests::fresh_path();
        let (_, preview) = setup()?;
        let day = &preview.date;
        let mut store = Store::open(&path)?;
        let old = store.issue_bug(URL, "v1", &preview)?;
        drop(store);
        let mut store = Store::open(&path)?;
        assert!(store.start_bug(&old, "op", "task", day, "v1").is_err());
        let token = store.issue_bug(URL, "v1", &preview)?;
        store.start_bug(&token, "op", "task", day, "v1")?;
        drop(store);
        let mut store = Store::open(&path)?;
        assert!(store.bug_started("op", &token, "task", day)?);
        let start = store.claim_bug()?.unwrap();
        store.confirm_job(&start)?;
        drop(store);
        let mut store = Store::open(&path)?;
        assert!(store.confirm_job(&start).is_err());
        assert!(store.claim_bug()?.is_none());
        assert_eq!(store.bug_links()?[0].status, "待核对");
        drop(store);
        std::fs::remove_file(path).unwrap();
        Ok(())
    }

    #[test]
    fn first_completion_survives_slow_start_and_no_second_effort_is_claimed() -> Result<()> {
        for before_claim in [true, false] {
            let (mut store, day) = linked()?;
            if before_claim {
                complete(&mut store, "early", &day, true)?;
            }
            let start = store.claim_bug()?.unwrap();
            assert!(store.unlink_bug("task", URL).is_err());
            if !before_claim {
                let edit = Mutation::QuickEdit {
                    expected: store.tasks()?.remove(0),
                    title: "修改标题并完成".into(),
                    due_date: None,
                    due_time: None,
                    completed: true,
                };
                store.apply("editing", &day, &edit)?;
            }
            store.confirm_job(&start)?;
            store.record_bug(&start, Ok(receipt(None)))?;
            assert_eq!(store.bug_links()?[0].status, "等待完成");
            let finish = store.claim_bug()?.unwrap();
            store.confirm_job(&finish)?;
            assert!(store.claim_bug()?.is_none());
            assert_eq!(finish.completion()?, (day.as_str(), 1));
            store.record_bug(&finish, Ok(receipt(Some("effort"))))?;
            complete(&mut store, "undo", &day, false)?;
            complete(&mut store, "repeat", &day, true)?;
            assert!(store.claim_bug()?.is_none());
            assert_eq!(store.bug_links()?[0].status, "已完成");
        }
        Ok(())
    }

    #[test]
    fn recheck_after_undo_or_deletion_does_not_resurrect_work() -> Result<()> {
        for operation in ["reopen", "delete", "restore"] {
            let (mut store, day) = linked()?;
            let start = store.claim_bug()?.unwrap();
            store.record_bug(&start, Ok(receipt(None)))?;
            complete(&mut store, "finish", &day, true)?;
            let finish = store.claim_bug()?.unwrap();
            match operation {
                "reopen" => {
                    complete(&mut store, "undo", &day, false)?;
                    complete(&mut store, "repeat", &day, true)?;
                    assert_eq!(store.bug_links()?[0].status, "已停止");
                }
                "delete" => {
                    let task = store.tasks()?.remove(0);
                    store.apply(
                        "delete",
                        &day,
                        &Mutation::Delete {
                            id: task.id.clone(),
                            expected: None,
                        },
                    )?;
                    store.apply("undo", &day, &Mutation::UndoDelete { task })?;
                    assert!(store.bug_links()?.is_empty());
                }
                _ => {
                    let backup = store.backup()?;
                    store.apply("restore", &day, &Mutation::Restore { backup })?;
                    assert!(store.bug_links()?.is_empty());
                }
            }
            assert!(store.confirm_job(&finish).is_err());
            store.record_bug(&finish, Ok(receipt(Some("delayed"))))?;
            assert!(store.claim_bug()?.is_none());
            assert!(
                store
                    .bug_links()?
                    .iter()
                    .all(|link| link.status == "已停止")
            );
        }
        Ok(())
    }

    #[test]
    fn lost_local_receipt_is_recovered_without_replaying_the_remote_job() -> Result<()> {
        for finishing in [false, true] {
            let (mut store, day) = linked()?;
            let mut job = store.claim_bug()?.unwrap();
            if finishing {
                store.record_bug(&job, Ok(receipt(None)))?;
                complete(&mut store, "complete", &day, true)?;
                job = store.claim_bug()?.unwrap();
            }
            db(store.connection.execute_batch(
                "CREATE TEMP TRIGGER fail_receipt BEFORE UPDATE ON bug_links
                BEGIN SELECT RAISE(ABORT, 'mock disk failure'); END;",
            ))?;
            assert!(
                store
                    .record_bug(&job, Ok(receipt(finishing.then_some("effort"))))
                    .is_err()
            );
            assert!(store.recover_bug_jobs().is_err());
            db(store.connection.execute_batch("DROP TRIGGER fail_receipt;"))?;
            store.recover_bug_jobs()?;
            assert_eq!(store.bug_links()?[0].status, "待核对");
            assert!(store.claim_bug()?.is_none());
        }
        Ok(())
    }

    #[test]
    fn uncertain_or_interrupted_jobs_require_manual_review() -> Result<()> {
        for phase in ["start", "finish", "missing-effort", "unverified"] {
            let (mut store, day) = linked()?;
            let start = store.claim_bug()?.unwrap();
            let job = if phase == "start" {
                start
            } else {
                store.record_bug(&start, Ok(receipt(None)))?;
                complete(&mut store, "done", &day, true)?;
                store.claim_bug()?.unwrap()
            };
            if phase == "missing-effort" {
                store.record_bug(&job, Ok(receipt(None)))?;
            }
            if phase == "unverified" {
                store.record_bug(
                    &job,
                    Ok(BugReceipt {
                        updated: false,
                        ..receipt(None)
                    }),
                )?;
            }
            store.init_bug_links()?;
            assert!(store.confirm_job(&job).is_err());
            assert!(store.claim_bug()?.is_none());
            assert_eq!(store.bug_links()?[0].status, "待核对");
        }
        Ok(())
    }

    #[test]
    fn completion_preserves_the_original_start_and_uses_first_completion_time() -> Result<()> {
        let (mut store, initial) = setup()?;
        assert!(
            store
                .issue_bug(&URL.replace("/bug/", "/task/"), "v1", &initial)
                .is_err()
        );
        let mut value = serde_json::to_value(initial).unwrap();
        value["category"] = serde_json::json!("Bug");
        value["plannedStart"] = serde_json::json!("2001-01-02");
        let start: BugPreview = serde_json::from_value(value).unwrap();
        let day = start.date.clone();
        let token = store.issue_bug(URL, "v1", &start)?;
        store.start_bug(&token, "op", "task", &day, "v1")?;
        let job = store.claim_bug()?.unwrap();
        store.record_bug(&job, Ok(receipt(None)))?;
        complete(&mut store, "first", &day, true)?;
        let job = store.claim_bug()?.unwrap();
        let (end, minutes) = job.completion()?;
        assert_eq!(end, day);
        assert!(job.finished.unwrap() >= job.started);
        let mut finish = start.clone();
        finish.action = BugAction::Finish;
        finish.current_id = start.start_id.clone();
        finish.target_status = start.done_status.clone();
        finish.minutes = Some(minutes);
        check_finish(&start, &finish, end, minutes)?;
        finish.planned_start = Some(day);
        assert!(check_finish(&start, &finish, end, minutes).is_err());
        Ok(())
    }

    #[test]
    fn minutes_round_up_and_changed_workflows_or_dates_are_rejected() -> Result<()> {
        let (mut store, day) = linked()?;
        let mut job = store.claim_bug()?.unwrap();
        job.day = Some(day.clone());
        for (millis, expected) in [(0, 1), (60_000, 1), (60_001, 2), (3_600_000, 60)] {
            job.finished = Some(job.started + millis);
            assert_eq!(job.completion()?, (day.as_str(), expected));
        }
        job.finished = Some(job.started - 1);
        assert!(job.completion().is_err());
        let start: BugPreview = serde_json::from_str(&job.preview).unwrap();
        let mut finish = start.clone();
        finish.action = BugAction::Finish;
        finish.current_id = start.start_id.clone();
        finish.target_status = start.done_status.clone();
        finish.minutes = Some(2);
        finish.planned_start = Some(day.clone());
        check_finish(&start, &finish, &day, 2)?;
        assert!(check_finish(&start, &finish, &day, 3).is_err());
        for field in [
            "doneId",
            "startId",
            "organizationId",
            "projectId",
            "revision",
            "startField",
            "finishField",
            "plannedFinish",
            "plannedStart",
            "currentId",
        ] {
            let mut changed = serde_json::to_value(&finish).unwrap();
            changed[field] = "changed".into();
            assert!(
                check_finish(&start, &serde_json::from_value(changed).unwrap(), &day, 2).is_err(),
                "{field}"
            );
        }
        store.record_bug(&job, Ok(receipt(None)))?;
        store.unlink_bug("task", URL)?;
        assert!(store.bug_links()?.is_empty());
        Ok(())
    }
}
