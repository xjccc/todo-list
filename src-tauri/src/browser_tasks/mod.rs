//! Only the SQLite worker can submit a reviewed operation. The webview can
//! observe or cancel that exact step; it cannot send commands to Chrome.
pub(crate) mod language;
pub(crate) mod plan;
#[cfg(test)]
mod tests;

use crate::{
    Database,
    automation_plan::Kind,
    browser_extension::{BrowserError, BrowserJob, Connections},
    storage::{Result, Store, automation::Work},
};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{State, WebviewWindow};

#[derive(Clone)]
pub struct Tasks {
    links: Connections,
    session: Option<u64>,
    running: Arc<Mutex<Option<Active>>>,
}

struct Active {
    id: i64,
    run: String,
    cancelled: bool,
}

impl Tasks {
    pub(crate) fn new(links: Connections) -> Self {
        Self {
            links,
            session: getrandom::u64().ok(),
            running: Arc::default(),
        }
    }

    pub(crate) fn binding(&self) -> Option<String> {
        self.links.binding()
    }

    pub(crate) fn waiting_job(&self) -> Option<String> {
        self.links.waiting_job()
    }

    pub(crate) fn busy(&self) -> bool {
        self.running.lock().is_ok_and(|s| s.is_some())
    }

    fn cancel(&self, id: i64) -> bool {
        let Ok(mut active) = self.running.lock() else {
            return false;
        };
        let Some(entry) = active.as_mut().filter(|e| e.id == id) else {
            return false;
        };
        entry.cancelled = true;
        self.links.cancel(&entry.run);
        true
    }

    fn status(&self, id: i64) -> Option<String> {
        let active = self.running.lock().ok()?;
        let entry = active.as_ref().filter(|e| e.id == id)?;
        if entry.cancelled {
            return Some("正在停止，请核对已执行的步骤".into());
        }
        self.links
            .progress(&entry.run)
            .or_else(|| Some("正在连接 Chrome 扩展".into()))
    }

    fn job(&self, work: &Work, text: String) -> Result<BrowserJob> {
        let step = work.step();
        if work.run.status != "approved"
            || !work.rule.background_only
            || step.kind != Kind::Browser
            || work.grant.is_some()
            || work.foreground
            || work.run.group_id <= 0
        {
            return Err("缺少本次仅后台授权，请重新核对".into());
        }
        plan::validate(step)?;
        plan::rendered(step, &text)?;
        let session = self.session.ok_or("无法创建浏览器任务编号")?;
        Ok(BrowserJob {
            run: format!("{session:016x}{:016x}", work.run.group_id),
            action: step.field.clone(),
            url: plan::destination(&step.url)?,
            target: step.target.clone(),
            text: if step.field == "readBatch" {
                plan::batch(step, &text)?
            } else {
                text
            },
            continued: work.rule.steps[..work.run.step_index]
                .iter()
                .any(|s| s.kind == Kind::Browser),
            last: !work.rule.steps[work.run.step_index + 1..]
                .iter()
                .any(|s| s.kind == Kind::Browser),
        })
    }

    // The rest of the queue must keep running while Chrome waits for a site
    // grant. At most one extension dispatch is in flight for this app.
    pub(crate) fn start(
        &self,
        store: &mut Store,
        db: &Database,
        work: Work,
        text: String,
        binding: Option<String>,
    ) -> Result<()> {
        let job = match self.job(&work, text) {
            Ok(job) => job,
            Err(reason) => return store.fail_before_dispatch(&work, &reason, ""),
        };
        let id = work.run.id;
        {
            let mut active = self.running.lock().map_err(|_| "浏览器任务状态不可用")?;
            if active.is_some() {
                drop(active);
                return store.fail_before_dispatch(
                    &work,
                    "Chrome 正在处理其他任务，请稍后确认",
                    "",
                );
            }
            *active = Some(Active {
                id,
                run: job.run.clone(),
                cancelled: false,
            });
        }
        let this = self.clone();
        let db = db.clone();
        tauri::async_runtime::spawn(async move {
            let result = this.execute(&db, &work, job, binding.as_deref()).await;
            // After this point cancellation cannot be acknowledged. The
            // terminal receipt and its next approval are committed together.
            if db
                .with(|s| {
                    let live = this.running.lock().is_ok_and(|mut state| {
                        state
                            .take()
                            .is_some_and(|entry| entry.id == id && !entry.cancelled)
                    });
                    match result {
                        Ok(output) if live && s.browser_task_active(&work)? => {
                            s.succeed(&work, &output)
                        }
                        Ok(_) => s.end_action(
                            id,
                            "unknown",
                            "操作已停止或待办已变化，网页可能已更新，请核对结果",
                            "",
                        ),
                        Err(BrowserError::Blocked(message)) => {
                            s.fail_before_dispatch(&work, &message, "")
                        }
                        Err(BrowserError::Unknown(message)) => {
                            s.end_action(id, "unknown", &message, "")
                        }
                    }
                })
                .is_err()
            {
                if let Ok(mut active) = this.running.lock() {
                    active.take_if(|entry| entry.id == id);
                }
                // No resubmission after a lost write receipt. Crash recovery
                // also turns a leftover running row into an unknown result.
                let _ = db
                    .with(|s| s.end_action(id, "unknown", "无法保存 Chrome 回执，请核对网页", ""));
            }
        });
        Ok(())
    }

    fn is_live(&self, id: i64) -> bool {
        self.running
            .lock()
            .is_ok_and(|v| v.as_ref().is_some_and(|e| e.id == id && !e.cancelled))
    }

    async fn execute(
        &self,
        db: &Database,
        work: &Work,
        job: BrowserJob,
        binding: Option<&str>,
    ) -> std::result::Result<String, BrowserError> {
        let id = work.run.id;
        let current =
            || db.with(|s| s.browser_task_active(work)).unwrap_or(false) && self.is_live(id);
        if !current() {
            return Err(BrowserError::Blocked(
                "待办或操作已变化，未开始浏览器任务".into(),
            ));
        }
        let delivery = self.links.dispatch_bound(job, binding);
        tokio::pin!(delivery);
        // The first interval tick runs immediately after registration. A
        // cancellation racing dispatch must also reach a newly queued job.
        let mut check = tokio::time::interval(Duration::from_millis(500));
        loop {
            tokio::select! {
                biased;
                result=&mut delivery=>return result,
                _=check.tick()=>{
                    if !current(){self.cancel(id);}
                }
            }
        }
    }
}

#[tauri::command]
pub fn browser_task_status(
    window: WebviewWindow,
    state: State<Tasks>,
    id: i64,
) -> Result<Option<String>> {
    if window.label() != "main" {
        return Err("请从主窗口查看浏览器任务".into());
    }
    Ok(state.status(id))
}

#[tauri::command]
pub fn browser_task_cancel(
    window: WebviewWindow,
    state: State<Tasks>,
    database: State<Database>,
    id: i64,
) -> Result<bool> {
    if window.label() != "main" {
        return Err("请从主窗口管理浏览器任务".into());
    }
    // Stop live work even if the database is unavailable. If the approval
    // transitioned while waiting for SQLite, check the live handle again.
    if state.cancel(id) {
        return Ok(true);
    }
    Ok(database.with(|s| s.withdraw_browser_approval(id))? || state.cancel(id))
}
