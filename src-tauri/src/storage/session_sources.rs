//! Store just the local event times missing from Task. They are never synthesized
//! from a due date, copied from a previous occurrence, or added to backup JSON.
use super::{Result, Store, Task, db, json, valid_date};
use rusqlite::{Row, Transaction, params};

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

// An explicit filter and a full outgoing preview remain necessary. This only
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

fn project(row: &Row<'_>, monday: &str, sunday: &str, next_sunday: &str) -> Result<Option<String>> {
    let title: String = db(row.get("title"))?;
    if private_title(&title) {
        return Ok(None);
    }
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
    json(serde_json::to_string(&item)).map(Some)
}

impl Store {
    pub(crate) fn session_source(
        &self,
        keyword: &str,
        date: &str,
        exclude_task_id: &str,
    ) -> Result<String> {
        let keyword = keyword.trim();
        if keyword.is_empty() {
            return Ok(String::new());
        }
        let [monday, sunday, next_sunday] = crate::session::week(date)?;
        // Only project the approved fields. The SQL filter is literal, so '*',
        // '%' and '_' cannot turn a restricted query into a whole-list export.
        let mut query = db(self.connection.prepare(
            "SELECT t.title,t.completed,substr(a.entered_at,1,10) AS entered,substr(a.changed_at,1,10) AS changed,
                    t.due_date,t.plan_date,t.focus_date,substr(t.waiting_until,1,10) AS follow_up,
                    b.preview->>'$.item.number' AS number,b.status,b.preview->>'$.date' AS linked,b.finished_day
             FROM tasks t LEFT JOIN task_activity a ON a.task_id=t.id
             LEFT JOIN bug_links b ON b.task_id=t.id
             WHERE t.id<>?1 AND instr(t.title,?2)>0 AND (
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
        let mut text = String::new();
        let mut skipped = 0;
        while let Some(row) = db(rows.next())? {
            if let Some(item) = project(row, &monday, &sunday, &next_sunday)? {
                text.push_str(&item);
                text.push('\n');
                if text.len() > MAX_SOURCE_CHARS * 4 {
                    break;
                }
            } else {
                skipped += 1;
            }
        }
        if text.is_empty() {
            return Err(
                "指定周次没有可用的匹配待办，请核对关键词、日期或标题中的链接与敏感内容".into(),
            );
        }
        if skipped > 0 {
            text.push_str(&format!(
                "另有 {skipped} 条疑似包含链接或敏感信息，已排除。"
            ));
        }
        if text.chars().count() > MAX_SOURCE_CHARS {
            return Err("筛选结果超过 4000 字，请缩小标题关键词范围".into());
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Mutation;
    use std::path::Path;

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
        let source = |store: &Store| store.session_source("业务", day, "");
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
        let source = |keyword: &str| store.session_source(keyword, "2026-12-27", "mine");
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
        let text = store.session_source("业务", "2026-12-24", "")?;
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
        let text = store.session_source("业务", day, "")?;
        assert!(text.contains("Task-12") && text.contains("7 条"));
        for index in 8..10 {
            db(store.connection.execute(
                "INSERT INTO tasks(id,title,completed) VALUES(?1,?2,0)",
                params![index, "业务".repeat(1000)],
            ))?;
        }
        assert!(
            store
                .session_source("业务", day, "")
                .unwrap_err()
                .contains("4000")
        );
        Ok(())
    }
}
