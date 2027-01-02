//! Store just the local event times missing from Task. They are never synthesized
//! from a due date, copied from a previous occurrence, or added to backup JSON.
use super::{Result, Store, Task, db, json, valid_date, validate_id};
use crate::automation_plan::{Step, valid_label};
use rusqlite::{Row, Transaction, params};
use serde::Serialize;
use std::collections::HashSet;

const MAX_SOURCE_CHARS: usize = 4_000;

pub(super) fn init(tx: &Transaction<'_>) -> Result<()> {
    db(tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS task_activity(
             task_id TEXT PRIMARY KEY, entered_at TEXT, changed_at TEXT
         ) WITHOUT ROWID;
         CREATE TRIGGER IF NOT EXISTS activity_insert AFTER INSERT ON tasks BEGIN
             INSERT INTO task_activity(task_id,entered_at)
             VALUES(NEW.id,datetime('now','localtime'));
         END;
         CREATE TRIGGER IF NOT EXISTS activity_status AFTER UPDATE OF completed ON tasks
         WHEN NEW.completed<>OLD.completed BEGIN
             INSERT INTO task_activity(task_id,changed_at)
             VALUES(NEW.id,datetime('now','localtime'))
             ON CONFLICT(task_id) DO UPDATE SET changed_at=excluded.changed_at;
         END;
         CREATE TRIGGER IF NOT EXISTS activity_delete AFTER DELETE ON tasks BEGIN
             DELETE FROM task_activity WHERE task_id=OLD.id;
         END;
         CREATE TEMP TABLE undo_activity(
             task_id TEXT PRIMARY KEY, created_order INTEGER, completed INTEGER,
             entered_at TEXT, changed_at TEXT
         ) WITHOUT ROWID;
         CREATE TEMP TRIGGER remember_activity BEFORE DELETE ON tasks BEGIN
             INSERT OR REPLACE INTO undo_activity
             SELECT OLD.id,OLD.created_order,OLD.completed,entered_at,changed_at
             FROM task_activity WHERE task_id=OLD.id;
         END;",
    ))
}

// An undo in this connection can recover event times. Restore clears the
// temporary records first, leaving times unknown even if IDs are reused.
pub(super) fn recover_activity(tx: &Transaction<'_>, task: &Task) -> Result<()> {
    db(tx.execute(
        "UPDATE task_activity SET (entered_at,changed_at)=(
            SELECT entered_at,changed_at FROM undo_activity
            WHERE task_id=?1 AND created_order=?2 AND completed=?3
         ) WHERE task_id=?1",
        params![task.id, task.created_order, task.completed],
    ))?;
    db(tx.execute("DELETE FROM undo_activity WHERE task_id=?1", [&task.id]))?;
    Ok(())
}

// Explicit scope and a full outgoing preview remain necessary. This only
// screens common links, credentials and opaque strings in otherwise free text.
fn private_title(title: &str) -> bool {
    let folded = title.to_ascii_lowercase();
    title
        .chars()
        .any(|c| c.is_control() || matches!(c,'\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        || [
            "://",
            "www.",
            "@",
            "密码",
            "口令",
            "密钥",
            "令牌",
            "验证码",
            "私钥",
            "token",
            "secret",
            "password",
            "bearer ",
            "api key",
            "apikey",
            "api_key",
            "api-key",
            "ghp_",
            "cookie",
        ]
        .iter()
        .any(|term| folded.contains(term))
        || folded
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
            .any(|part| part.starts_with("sk-"))
        || folded
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|part| part.len() >= 24)
        || folded
            .as_bytes()
            .windows(3)
            .any(|w| w[1] == b'.' && w[0].is_ascii_alphanumeric() && w[2].is_ascii_alphabetic())
}

fn project(row: &Row<'_>, title: &str, week: &[String; 3]) -> Result<String> {
    let [monday, sunday, next_sunday] = week.each_ref().map(String::as_str);
    let checked: bool = db(row.get("completed"))?;
    let mut item = serde_json::json!({"标题":title,"当前勾选":checked});
    let change = if checked {
        "勾选日期"
    } else {
        "重新打开"
    };
    for (column, label, end) in [
        ("entered", "录入", sunday),
        ("changed", change, sunday),
        ("due_date", "截止", next_sunday),
        ("plan_date", "计划", next_sunday),
        ("focus_date", "重点", next_sunday),
        ("follow_up", "跟进", next_sunday),
        ("linked", "云效联动开始", sunday),
        ("finished_day", "云效联动首次勾选", sunday),
    ] {
        if let Some(day) = db(row.get::<_, Option<String>>(column))?
            && valid_date(&day)
            && (monday..=end).contains(&day.as_str())
        {
            item[label] = day.into();
        }
    }
    if let Some(status) = db(row.get::<_, Option<String>>("status"))?
        && matches!(
            status.as_str(),
            "等待开始"
                | "正在开始"
                | "处理中"
                | "等待完成"
                | "正在完成"
                | "已完成"
                | "已停止"
                | "待核对"
                | "同步失败"
        )
    {
        item["云效本机同步状态"] = status.into();
    }
    if let Some(number) = db(row.get::<_, Option<String>>("number"))?
        && !number.is_empty()
        && number.len() <= 40
        && !private_title(&number)
        && number
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        item["云效编号"] = number.into();
    }
    json(serde_json::to_string(&item))
}

#[derive(Serialize)]
struct Candidate {
    id: String,
    title: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    in_range: usize,
    matched: usize,
    excluded: usize,
}

#[derive(Serialize)]
pub(crate) struct Candidates {
    start: String,
    end: String,
    next: String,
    #[serde(flatten)]
    counts: Counts,
    eligible: Vec<Candidate>,
}

fn validate_keyword(keyword: &str) -> Result<()> {
    if !keyword.is_empty() && !valid_label(keyword, 64) {
        return Err("待办筛选词需为明确的单行文字，最多 64 字".into());
    }
    Ok(())
}

pub(crate) fn validate(step: &Step) -> Result<()> {
    validate_keyword(&step.field)?;
    if let Some(ids) = &step.source_ids {
        if step.source.is_none() && step.field.is_empty() {
            return Err("请先明确选择按周选材或标题关键词".into());
        }
        if ids.is_empty() && step.material.is_empty() {
            return Err("请至少勾选一条待办，或补充材料".into());
        }
        if ids.len() > 100 || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
            return Err("请勾选不重复的待办，最多 100 条".into());
        }
        for id in ids {
            validate_id(id)?;
        }
    }
    let extra = &step.material;
    if !extra.is_empty()
        && (extra.trim().is_empty()
            || extra.chars().count() > 2000
            || extra.contains("{{")
            || extra.contains("}}")
            || extra.lines().any(private_title))
    {
        return Err("补充材料最多 2000 字，请移除链接、变量和敏感内容".into());
    }
    Ok(())
}

impl Store {
    pub(crate) fn session_candidates(
        &self,
        task_id: &str,
        date: &str,
        keyword: &str,
    ) -> Result<Candidates> {
        validate_keyword(keyword)?;
        if !task_id.is_empty() {
            validate_id(task_id)?;
        }
        let day = if !date.is_empty() {
            date.to_owned()
        } else {
            let due: Option<String> = db(self.connection.query_row(
                "SELECT (SELECT due_date FROM tasks WHERE id=?1)",
                [task_id],
                |row| row.get(0),
            ))?;
            match due {
                Some(day) => day,
                None => self.local_minute()?[..10].to_owned(),
            }
        };
        let week = crate::session::week(&day)?;
        let mut eligible = Vec::new();
        let counts = self.scan_week(task_id, keyword, &week, |_, candidate| {
            eligible.push(candidate);
            Ok(())
        })?;
        let [start, end, next] = week;
        Ok(Candidates {
            start,
            end,
            next,
            counts,
            eligible,
        })
    }

    // Preview and dispatch use exactly the same date, keyword and privacy rules.
    // Only dispatch projects facts, and only for tasks selected by the user.
    fn scan_week(
        &self,
        exclude_task_id: &str,
        keyword: &str,
        week: &[String; 3],
        mut visit: impl FnMut(&Row<'_>, Candidate) -> Result<()>,
    ) -> Result<Counts> {
        let [monday, sunday, next_sunday] = week;
        let mut query = db(self.connection.prepare(
            "SELECT t.id,t.title,instr(t.title,?2)>0 AS matched,t.completed,substr(a.entered_at,1,10) AS entered,substr(a.changed_at,1,10) AS changed,
                    t.due_date,t.plan_date,t.focus_date,substr(t.waiting_until,1,10) AS follow_up,
                    b.preview->>'$.item.number' AS number,b.status,b.preview->>'$.date' AS linked,b.finished_day
             FROM tasks t LEFT JOIN task_activity a ON a.task_id=t.id
             LEFT JOIN bug_links b ON b.task_id=t.id
             WHERE t.id<>?1 AND (
               substr(a.entered_at,1,10) BETWEEN ?3 AND ?4
               OR substr(a.changed_at,1,10) BETWEEN ?3 AND ?4
               OR b.preview->>'$.date' BETWEEN ?3 AND ?4
               OR b.finished_day BETWEEN ?3 AND ?4
               OR (t.completed=0 AND (
                  t.due_date BETWEEN ?3 AND ?5 OR t.plan_date BETWEEN ?3 AND ?5
                  OR t.focus_date BETWEEN ?3 AND ?5
                  OR substr(t.waiting_until,1,10) BETWEEN ?3 AND ?5)))
             ORDER BY t.created_order",
        ))?;
        let mut rows = db(query.query(params![
            exclude_task_id,
            keyword,
            monday,
            sunday,
            next_sunday
        ]))?;
        let mut counts = Counts::default();
        while let Some(row) = db(rows.next())? {
            counts.in_range += 1;
            if !db(row.get::<_, bool>("matched"))? {
                continue;
            }
            counts.matched += 1;
            let title = db(row.get::<_, String>("title"))?;
            if private_title(&title) {
                counts.excluded += 1;
                continue;
            }
            visit(
                row,
                Candidate {
                    id: db(row.get("id"))?,
                    title,
                },
            )?;
        }
        Ok(counts)
    }

    pub(crate) fn session_source(
        &self,
        step: &Step,
        date: &str,
        exclude_task_id: &str,
    ) -> Result<String> {
        const TOO_LONG: &str = "材料超过 4000 字，请减少勾选或缩小标题关键词范围";
        validate(step)?;
        // No source and no keyword is the original instruction-only mode.
        if step.source.is_none() && step.field.is_empty() {
            return Ok(String::new());
        }
        let mut pending = step
            .source_ids
            .as_ref()
            .map(|ids| ids.iter().collect::<HashSet<_>>());
        if pending.as_ref().is_some_and(HashSet::is_empty) {
            return Ok(String::new());
        }
        let week = crate::session::week(date)?;
        let mut text = String::new();
        let counts = self.scan_week(exclude_task_id, &step.field, &week, |row, candidate| {
            if let Some(ids) = &mut pending
                && !ids.remove(&candidate.id)
            {
                return Ok(());
            }
            text.push_str(&project(row, &candidate.title, &week)?);
            text.push('\n');
            if text.len() > MAX_SOURCE_CHARS * 4 {
                return Err(TOO_LONG.into());
            }
            Ok(())
        })?;
        if pending.is_some_and(|ids| !ids.is_empty()) {
            return Err("已选待办移出当前范围、被删除或含敏感内容，请重新选择材料".into());
        }
        if text.is_empty() {
            if !step.material.is_empty() {
                return Ok(text);
            }
            let [start, end, next] = week;
            return Err(format!(
                "{start} 至 {end}（含截至 {next} 的安排），范围内 {} 条，匹配 {} 条，敏感排除 {} 条。请调整日期、关键词或补充材料",
                counts.in_range, counts.matched, counts.excluded
            ));
        }
        if counts.excluded > 0 && step.source_ids.is_none() {
            text.push_str(&format!(
                "另有 {} 条疑似包含链接或敏感信息，已排除。",
                counts.excluded
            ));
        }
        if text.chars().count() + step.material.chars().count() > MAX_SOURCE_CHARS {
            return Err(TOO_LONG.into());
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Mutation;
    use std::path::Path;

    fn filtered(keyword: &str) -> Step {
        serde_json::from_value(serde_json::json!({"kind":"session","app":"provider","text":"整理","field":keyword.trim()})).unwrap()
    }

    fn fresh() -> Store {
        Store::open(Path::new(":memory:")).unwrap()
    }

    #[test]
    fn dates_are_local_events_not_deadlines_or_new_imports() -> Result<()> {
        let mut store = fresh();
        let day = &store.local_minute()?[..10];
        let new = Mutation::Create {
            id: "t".into(),
            title: "业务进展".into(),
            due_date: None,
            due_time: None,
        };
        let task = store.apply("new", day, &new)?.remove(0);
        let source = |store: &Store| store.session_source(&filtered("业务"), day, "");
        let first = source(&store)?;
        assert!(first.contains("录入") && !first.contains("勾选日期"));
        let complete = Mutation::Complete {
            id: task.id.clone(),
            completed: true,
            expected: Some(task),
        };
        let done = store.apply("done", day, &complete)?.remove(0);
        let actual = source(&store)?;
        assert!(actual.contains(&format!(r#""勾选日期":"{day}""#)));
        let backup = store.backup()?;
        store.apply(
            "drop",
            day,
            &Mutation::ClearCompleted {
                expected: vec![done.clone()],
            },
        )?;
        assert!(source(&store).is_err());
        store.apply(
            "undo",
            day,
            &Mutation::UndoClearCompleted {
                clear_id: "drop".into(),
                tasks: vec![done.clone()],
            },
        )?;
        assert_eq!(source(&store)?, actual);
        store.apply(
            "reopen",
            day,
            &Mutation::Complete {
                id: done.id.clone(),
                completed: false,
                expected: Some(done),
            },
        )?;
        let reopened = source(&store)?;
        assert!(reopened.contains("重新打开") && !reopened.contains("勾选日期"));
        store.apply("restore", day, &Mutation::Restore { backup })?;
        assert!(source(&store).is_err());
        Ok(())
    }

    #[test]
    fn scope_is_literal_and_only_includes_relevant_activity_and_plans() -> Result<()> {
        let store = fresh();
        db(store.connection.execute_batch(
            "INSERT INTO tasks(id,title,completed,due_date,plan_date,hint) VALUES
              ('a','业务 勾选',1,'2026-12-21',NULL,'不应导出'),
              ('b','业务 计划',0,NULL,'2027-01-03',NULL),
              ('c','业务 过远',0,NULL,'2027-01-04',NULL),
              ('d','业务 历史',1,'2026-12-25',NULL,NULL),
              ('mine','业务 本任务',0,'2026-12-27',NULL,NULL),
              ('x','私人',0,'2026-12-26',NULL,NULL);
             DELETE FROM task_activity;
             INSERT INTO task_activity(task_id,changed_at) VALUES('a','2026-12-27 23:59:59');",
        ))?;
        let source = |keyword: &str| store.session_source(&filtered(keyword), "2026-12-27", "mine");
        assert_eq!(source("  ")?, "");
        for pattern in ["%", "_", "*", "本任务", "历史", "过远"] {
            assert!(source(pattern).is_err());
        }
        let text = source("业务")?;
        assert_eq!(text.lines().count(), 2);
        assert!(text.contains(r#""截止":"2026-12-21""#));
        assert!(text.contains(r#""勾选日期":"2026-12-27""#));
        assert!(text.contains(r#""计划":"2027-01-03""#));
        assert!(!text.contains("不应导出"));
        Ok(())
    }

    #[test]
    fn linked_bug_projects_only_its_number_dates_and_sync_state() -> Result<()> {
        let store = fresh();
        db(store.connection.execute_batch(
            r#"INSERT INTO tasks(id,title,completed) VALUES('x','业务 编辑',1);
               DELETE FROM task_activity;
               INSERT INTO bug_links(task_id,operation_id,url,revision,preview,started,finished_day,status,detail)
               VALUES ('x','revision','https://example.invalid','secret','{"item":{"number":"DEMO-23","title":"private"},"date":"2026-12-21"}',
                1,'2026-12-23','已完成','private');"#
        ))?;
        let text = store.session_source(&filtered("业务"), "2026-12-24", "")?;
        for fact in ["DEMO-23", "已完成", "2026-12-21", "2026-12-23"] {
            assert!(text.contains(fact));
        }
        for omitted in ["https", "private", "secret", "revision"] {
            assert!(!text.contains(omitted));
        }
        Ok(())
    }

    #[test]
    fn excludes_private_titles_and_never_silently_truncates_the_set() -> Result<()> {
        let store = fresh();
        for (index, title) in [
            "Task-12 业务",
            "业务 https://example.invalid",
            "业务 Foo.COM",
            "业务 API Key",
            "业务 密码",
            "业务 sk-demo",
            "业务 admin@foo",
            "业务\u{202e}不可见",
        ]
        .iter()
        .enumerate()
        {
            db(store.connection.execute(
                "INSERT INTO tasks(id,title,completed) VALUES(?1,?2,0)",
                params![index as i64, title],
            ))?;
        }
        let day = &store.local_minute()?[..10];
        let text = store.session_source(&filtered("业务"), day, "")?;
        assert!(text.contains("Task-12") && text.contains("7 条"));
        for index in 8..10 {
            db(store.connection.execute(
                "INSERT INTO tasks(id,title,completed) VALUES(?1,?2,0)",
                params![index, "业务".repeat(1000)],
            ))?;
        }
        assert!(
            store
                .session_source(&filtered("业务"), day, "")
                .unwrap_err()
                .contains("4000")
        );
        Ok(())
    }

    #[test]
    fn literal_business_filter_on_a_realistic_title() -> Result<()> {
        let store = fresh();
        db(store.connection.execute_batch(
            "INSERT INTO tasks(id,title,completed,due_date) VALUES
              ('bug','修复列表状态',0,'2026-12-27');
             DELETE FROM task_activity;",
        ))?;
        let message = store
            .session_source(&filtered("业务"), "2026-12-27", "mine")
            .unwrap_err();
        assert!(message.contains("范围内 1 条，匹配 0 条"), "{message}");
        let mut step = filtered("");
        assert!(
            store
                .session_source(&step, "2026-12-27", "mine")?
                .is_empty()
        );
        step.source = Some(crate::automation_plan::SessionSource::Week);
        assert!(
            store
                .session_source(&step, "2026-12-27", "mine")?
                .contains("修复列表状态")
        );
        Ok(())
    }

    #[test]
    fn local_preview_matches_dispatch_without_exposing_excluded_titles() -> Result<()> {
        let store = fresh();
        db(store.connection.execute_batch(
            "INSERT INTO tasks(id,title,completed,due_date) VALUES
              ('mine','周报',0,'2026-12-27'),
              ('a','计划测试',0,'2027-01-03'),
              ('b','修复状态',0,'2026-12-21'),
              ('x','测试密码',0,'2026-12-24'),
              ('outside','过远',0,'2027-01-04');
             DELETE FROM task_activity;",
        ))?;
        let view = store.session_candidates("mine", "", "测试")?;
        assert_eq!(
            serde_json::to_value(view).unwrap(),
            serde_json::json!({
                "start": "2026-12-21", "end":"2026-12-27", "next":"2027-01-03",
                "inRange":3,"matched":2,"excluded":1,"eligible":[{"id":"a","title":"计划测试"}]
            })
        );
        assert!(store.session_candidates("mine", "2026-02-29", "").is_err());
        assert!(store.session_candidates("mine", "", "{{变量}}").is_err());
        assert!(store.session_candidates("", "", "").is_ok());

        let mut step = filtered("");
        step.source = Some(crate::automation_plan::SessionSource::Week);
        step.source_ids = Some(vec!["b".into()]);
        let read = |step: &Step| store.session_source(step, "2026-12-27", "mine");
        let text = read(&step)?;
        assert!(text.contains("修复状态") && !text.contains("测试") && !text.contains("周报"));
        step.material = "补充说明".into();
        for stale in ["mine", "x", "outside", "unknown"] {
            step.source_ids = Some(vec!["b".into(), stale.into()]);
            assert!(read(&step).is_err());
        }
        step.source_ids = Some(vec![]);
        assert!(read(&step)?.is_empty());
        step.material.clear();
        assert!(step.validate().is_err());
        assert!(read(&step).is_err());

        let mut manual = filtered("未匹配");
        manual.material = "补充说明".into();
        assert!(read(&manual)?.is_empty());
        manual.field.clear();
        assert!(read(&manual)?.is_empty());
        Ok(())
    }

    #[test]
    fn selection_and_manual_material_are_validated_before_saving() {
        let mut step = filtered("工作");
        step.material = "回归测试\n下周计划跟进".into();
        assert!(step.validate().is_ok());
        for invalid in [
            "   ",
            "正常\nhttps://example.invalid",
            "{{待办.标题}}",
            "api_key",
            "正文\nBearer demo",
            &"字".repeat(2001),
        ] {
            step.material = invalid.to_owned();
            assert!(step.validate().is_err());
        }
        step.material.clear();
        for ids in [
            vec!["x".into(), "x".into()],
            vec!["x?y".into()],
            (0..101).map(|i| i.to_string()).collect(),
        ] {
            step.source_ids = Some(ids);
            assert!(step.validate().is_err());
        }
        step.source_ids = Some(vec!["task".into()]);
        assert!(step.validate().is_ok());
        step.field.clear();
        assert!(step.validate().is_err());
        let other: Step =
            serde_json::from_str(r#"{"kind":"draft","text":"内容","source":"week"}"#).unwrap();
        assert!(other.validate().is_err());
    }

    #[test]
    fn approved_session_is_blocked_if_selected_material_changes() -> Result<()> {
        use crate::{Database, automation_plan::Rule, plugins::Plugins, session};
        let database = Database::new(":memory:".into());
        let work = database.with(|store| {
            db(store.connection.execute_batch(
                "INSERT INTO tasks(id,title,completed,due_date) VALUES
                  ('mine','周报',0,'2026-12-27'),
                  ('task','回归测试',0,'2026-12-23'),
                  ('x','家庭安排',0,'2026-12-22');",
            ))?;
            store.update_plugins(
                Plugins::default(),
                Plugins {
                    session: true,
                    ..Plugins::default()
                },
            )?;
            let rule: Rule = serde_json::from_value(serde_json::json!({
                "id": "report", "taskId": "mine", "name": "周汇总", "enabled": true,
                "trigger": "manual", "offsetMinutes": 0, "workitemId": "", "requireStatus": "",
                "steps": [{
                    "kind": "session", "app": "provider", "text": "整理", "source": "week",
                    "sourceIds": ["task"], "material": "补充说明"
                }]
            }))
            .unwrap();
            store.change_rule(None, Some(&rule), "")?;
            store.queue_checked("report", &rule)?;
            Ok(store.next_work()?.unwrap())
        })?;
        let prompt = session::request(&database, &work, "整理")?.prompt;
        assert!(
            prompt.contains("回归测试")
                && prompt.contains("补充说明")
                && !prompt.contains("家庭安排")
        );
        let approved = database.with(|store| {
            assert!(!store.authorize(&work, &prompt, &store.local_minute()?)?);
            store.decide_checked(work.run.id, true, &prompt)?;
            db(store
                .connection
                .execute("UPDATE tasks SET title='测试变更' WHERE id='task'", []))?;
            Ok(store.next_work()?.unwrap())
        })?;
        let latest = session::request(&database, &approved, "整理")?.prompt;
        assert!(latest.contains("测试变更") && !latest.contains("回归测试"));
        database.with(|store| {
            assert!(!store.authorize(&approved, &latest, &store.local_minute()?)?);
            assert_eq!(store.automations()?.runs[0].status, "failed");
            assert!(store.next_work()?.is_none());
            Ok(())
        })
    }
}
