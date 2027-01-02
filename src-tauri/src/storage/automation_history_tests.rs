use super::*;
use crate::storage::automation_history::Scope;

fn selected(ids: &[i64]) -> Scope {
    Scope::Selected { ids: ids.to_vec() }
}

fn assert_history_erased(store: &Store) -> Result<()> {
    assert!(store.automations()?.runs.is_empty());
    assert!(store.action_results(0)?.is_empty());
    // Hidden rows would still contain the input preview, output or failure reason.
    for table in [
        "automation_runs",
        "automation_results",
        "automation_failures",
        "automation_resume",
        "flow_grants",
        "edit_grants",
        "input_approvals",
        "grid_approvals",
    ] {
        let count: i64 =
            db(store
                .connection
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                    row.get(0)
                }))?;
        assert_eq!(count, 0, "{table}");
    }
    Ok(())
}

#[test]
fn deletion_forgets_the_whole_login_interruption_but_not_the_edit_request() -> Result<()> {
    let (mut store, mut rule) = fresh();
    let tasks = store.tasks()?;
    rule.trigger = Trigger::Manual;
    rule.offset_minutes = 0;
    rule.steps = crate::automation_language::parse(
        "https://devops.aliyun.com/projex/project/demo/task/one 状态改为「处理中」，添加评论「已接手」",
    )?.steps;
    let request = "a".repeat(32);
    store.save_automation(None, Some(&rule), "", Some(&request))?;
    let first = work(&store);
    store.bind_edit_page(&first, "1/2/3", "page")?;
    assert!(store.authorize(&first, "修改状态", START)?);
    store.succeed(&first, "状态已修改")?;
    let next = work(&store);
    store.wait_for_yunxiao_login(&next)?;
    let paused = store.automations()?.runs.remove(0);
    assert!(paused.login_required);
    assert_eq!(paused.group_id, first.run.id);
    let scope = selected(&[first.run.id]);
    let preview = store.history_preview(&scope)?;
    assert_eq!((preview.count, preview.resumable), (1, 1));
    assert_eq!(store.delete_history(&scope, &preview.token)?, 1);
    assert_history_erased(&store)?;
    assert!(
        store
            .resume_action(paused.id, &paused.detail, false)
            .is_err()
    );
    assert!(store.login_target(paused.id, &paused.detail).is_err());
    assert_eq!(store.tasks()?, tasks);
    assert_eq!(store.automations()?.rules, vec![rule.clone()]);
    assert!(store.run_edits(&rule, &request).is_err());
    store.run_edits(&rule, &"b".repeat(32))?;
    assert!(work(&store).run.id > paused.id);
    Ok(())
}

#[test]
fn retries_and_recovered_approvals_stay_in_one_protected_group() -> Result<()> {
    let (mut store, mut rule) = fresh();
    rule.steps.push(rule.steps[0].clone());
    store.change_rule(None, Some(&rule), "")?;
    store.queue_due(START)?;
    let first = work(&store);
    let scope = selected(&[first.run.id]);
    assert!(store.authorize(&first, "预览", START)?);
    store.succeed(&first, "上一步的输出")?;
    let second = work(&store);
    store.fail_before_dispatch(&second, "等待重试", "")?;
    let failure = store.automations()?.runs.remove(0);
    let preview = store.history_preview(&scope)?;
    store.resume_action(failure.id, &failure.detail, false)?;
    assert!(store.delete_history(&scope, &preview.token).is_err());
    assert_eq!(store.history_preview(&Scope::All {})?.count, 0);
    let retry = work(&store);
    assert_eq!(retry.previous, "上一步的输出");
    assert!(!store.authorize(&retry, "再次确认", START)?);
    store.recover_actions()?;
    let pending = store.automations()?.runs.remove(0);
    assert_eq!(pending.status, "pending");
    assert_ne!(pending.id, retry.run.id);
    assert!(store.history_preview(&scope).is_err());
    store.decide_checked(pending.id, true, "再次确认")?;
    assert!(store.history_preview(&scope).is_err());
    let approved = work(&store);
    assert!(store.authorize(&approved, "再次确认", START)?);
    assert!(store.history_preview(&scope).is_err());
    store.end_action(pending.id, "unknown", "请检查外部结果", "回执")?;
    let rows = store.automations()?.runs;
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|r| r.group_id == first.run.id));
    assert!(store.delete_history(&scope, &preview.token).is_err());
    let updated = store.history_preview(&scope)?;
    assert_eq!(
        (updated.count, updated.unknown, updated.resumable),
        (1, 1, 0)
    );
    assert_eq!(store.delete_history(&scope, &updated.token)?, 1);
    assert_history_erased(&store)?;
    store.queue_due(DUE)?;
    assert!(store.next_work()?.is_none());
    Ok(())
}

#[test]
fn same_minute_manual_runs_are_distinct_and_stale_bulk_confirmation_is_atomic() -> Result<()> {
    let (mut store, mut rule) = fresh();
    rule.trigger = Trigger::Manual;
    rule.offset_minutes = 0;
    store.change_rule(None, Some(&rule), "")?;
    store.queue_manual_at(&rule.id, START)?;
    let first = work(&store).run.id;
    store.end_action(first, "failed", "原因", "第一份输出")?;
    store.queue_manual_at(&rule.id, START)?;
    let second = work(&store).run.id;
    let both = selected(&[first, second]);
    assert!(store.history_preview(&both).is_err());
    let all = Scope::All {};
    let old = store.history_preview(&all)?;
    assert_eq!(old.count, 1);
    store.end_action(second, "failed", "原因", "第二份输出")?;
    assert!(store.delete_history(&all, &old.token).is_err());
    assert_eq!(store.automations()?.runs.len(), 2);
    let preview = store.history_preview(&both)?;
    assert_eq!(preview.count, 2);
    assert!(store.history_preview(&selected(&[])).is_err());
    assert!(store.history_preview(&selected(&[first, first])).is_err());
    let one = selected(&[first]);
    let single = store.history_preview(&one)?;
    assert_eq!(store.delete_history(&one, &single.token)?, 1);
    assert!(store.delete_history(&both, &preview.token).is_err());
    // Same number of records as the original preview, but a different group.
    assert!(store.delete_history(&all, &old.token).is_err());
    let remaining = store.automations()?.runs;
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, second);
    assert_eq!(remaining[0].output, "第二份输出");
    assert_eq!(store.action_results(0)?.len(), 1);

    // A manual execution at the new scheduled minute still requires a fresh
    // confirmation even after its visible history is gone.
    let current = store.history_preview(&all)?;
    assert_eq!(store.delete_history(&all, &current.token)?, 1);
    let mut due = rule.clone();
    due.trigger = Trigger::Due;
    due.offset_minutes = -30;
    store.change_rule(Some(&rule), Some(&due), "")?;
    store.queue_due(START)?;
    assert!(work(&store).force_confirm);
    Ok(())
}

#[test]
fn clearing_a_manual_claim_preserves_the_due_slot_and_allows_a_new_deadline() -> Result<()> {
    let (mut store, rule) = fresh();
    store.change_rule(None, Some(&rule), "")?;
    store.queue_manual_at(&rule.id, START)?;
    let id = work(&store).run.id;
    store.end_action(id, "failed", "未完成", "")?;
    let all = Scope::All {};
    let preview = store.history_preview(&all)?;
    assert_eq!(store.delete_history(&all, &preview.token)?, 1);
    store.queue_due(DUE)?;
    assert!(store.next_work()?.is_none());
    store.apply(
        "delay",
        &DUE[..10],
        &Mutation::Reschedule {
            id: "local".into(),
            due_date: Some("2026-12-28".into()),
            due_time: Some("18:00".into()),
            expected: None,
            remind_before: None,
        },
    )?;
    store.queue_due("2026-12-28 17:30")?;
    let later = work(&store);
    assert_ne!(later.run.group_id, id);
    assert!(!later.force_confirm);
    Ok(())
}

#[test]
fn clearing_history_cannot_rearm_the_completion_trigger() -> Result<()> {
    let (mut store, mut rule) = fresh();
    rule.trigger = Trigger::Complete;
    rule.offset_minutes = 0;
    store.change_rule(None, Some(&rule), "")?;
    // Exercise the completion trigger alone, without creating a daily repeat.
    db(store.connection.execute(
        "UPDATE tasks SET completed=1, repeat_rule=NULL WHERE id='local'",
        [],
    ))?;
    let first = work(&store);
    assert!(store.authorize(&first, "完成", &first.run.scheduled_at)?);
    store.succeed(&first, "已发送")?;
    let scope = selected(&[first.run.id]);
    let preview = store.history_preview(&scope)?;
    assert_eq!(store.delete_history(&scope, &preview.token)?, 1);
    db(store.connection.execute_batch(
        "UPDATE tasks SET completed=0 WHERE id='local';
        UPDATE tasks SET completed=1, repeat_rule=NULL WHERE id='local';",
    ))?;
    assert_history_erased(&store)
}

#[test]
fn older_scope_checks_the_last_step_and_reaches_beyond_the_listing() -> Result<()> {
    let (mut store, _) = fresh();
    db(store.connection.execute_batch(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<105)
         INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,status,finished_at)
         SELECT 'rule','local','测试','2026-01-01 10:00', 'manual/'||i, 'succeeded',unixepoch()-31*86400 FROM n;
         INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,step_index,status,finished_at)
         VALUES('rule','local','测试','2026-01-01 10:00','manual/1',1,'failed',unixepoch()-8*86400),
               ('rule','local','测试','2026-01-01 10:00','manual/2',1,'watching',NULL);
         UPDATE automation_runs SET finished_at=unixepoch() WHERE id=105;",
    ))?;
    let runs = store.automations()?.runs;
    assert_eq!(runs.iter().filter(|r| r.group_id == 1).count(), 2);
    assert_eq!(runs.iter().filter(|r| r.group_id == 2).count(), 2);
    assert!(!runs.iter().any(|r| r.id == 3));
    let older = Scope::Older { days: 30 };
    let week = Scope::Older { days: 7 };
    let preview = store.history_preview(&older)?;
    assert_eq!(preview.count, 102);
    assert_eq!(store.history_preview(&week)?.count, 103);
    assert!(store.delete_history(&week, &preview.token).is_err());
    assert_eq!(store.delete_history(&older, &preview.token)?, 102);
    let remaining = store.automations()?.runs;
    assert_eq!(remaining.len(), 5);
    let next = store.history_preview(&week)?;
    assert_eq!(store.delete_history(&week, &next.token)?, 1);
    assert_eq!(store.automations()?.runs.len(), 3);
    assert!(store.history_preview(&Scope::Older { days: 0 }).is_err());
    assert_eq!(store.history_preview(&Scope::All {})?.count, 1);
    Ok(())
}

#[test]
fn legacy_groups_are_backfilled_once_and_invalid_dates_are_not_expired() -> Result<()> {
    let path = crate::storage::tests::fresh_path();
    {
        let connection = db(Connection::open(&path))?;
        db(connection.execute_batch(
            "CREATE TABLE tasks(id TEXT PRIMARY KEY,completed INTEGER,title TEXT,due_date TEXT,due_time TEXT,waiting_until TEXT);"
        ))?;
        db(connection.execute_batch(include_str!("v6.sql")))?;
        db(connection.execute_batch(
            "INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,step_index,status,output)
             VALUES ('one','local','同名','2000-01-01 12:00','manual/a',0,'succeeded','旧输出'),
                    ('two','local','同名','2000-01-01 12:00','manual/a',0,'succeeded','独立结果'),
                    ('one','local','同名','2000-01-01 12:00','manual/a',1,'failed',''),
                    ('one','local','同名','invalid','archived/4',1,'failed','无法确定时间');"
        ))?;
        let tx = db(connection.unchecked_transaction())?;
        crate::storage::automation_history::init(&tx)?;
        crate::storage::automation_history::init(&tx)?;
        db(tx.commit())?;
        let groups: String=db(connection.query_row(
            "SELECT group_concat(group_id, ',') FROM (SELECT group_id FROM automation_runs ORDER BY id)",[],|row| row.get(0)
        ))?;
        assert_eq!(groups, "1,2,1,4");
        let store = Store {
            connection,
            last_action_scan: None,
        };
        let tx = db(store.connection.unchecked_transaction())?;
        crate::storage::automation::init_resume(&tx)?;
        db(tx.commit())?;
        assert_eq!(store.history_preview(&Scope::Older { days: 7 })?.count, 2);
        assert_eq!(store.history_preview(&Scope::All {})?.count, 3);
    }
    std::fs::remove_file(path).unwrap();
    Ok(())
}

#[test]
fn partial_delete_failure_rolls_back_receipts_and_private_data_together() -> Result<()> {
    let (mut store, rule) = fresh();
    store.change_rule(None, Some(&rule), "")?;
    store.queue_due(START)?;
    let id = work(&store).run.id;
    store.end_action(id, "failed", "原因", "测试输出")?;
    let scope = selected(&[id]);
    let preview = store.history_preview(&scope)?;
    let raw = serde_json::to_value(&preview).unwrap();
    assert_eq!(raw["token"].as_str().unwrap().len(), 64);
    assert_eq!(raw["count"], 1);
    assert!(!raw.to_string().contains("测试输出"));
    db(store.connection.execute_batch(
        "CREATE TEMP TRIGGER refuse_cleanup BEFORE DELETE ON automation_runs BEGIN
             SELECT RAISE(ABORT,'test'); END;",
    ))?;
    assert!(store.delete_history(&scope, &preview.token).is_err());
    let remaining = store.automations()?.runs.remove(0);
    assert_eq!(remaining.output, "测试输出");
    assert_eq!(remaining.reason.as_deref(), Some("原因"));
    assert_eq!(store.action_results(0)?.len(), 1);
    assert_eq!(
        db(store
            .connection
            .query_row("SELECT count(*) FROM automation_fired", [], |r| r
                .get::<_, i64>(0)))?,
        0
    );
    db(store
        .connection
        .execute_batch("DROP TRIGGER refuse_cleanup"))?;
    assert_eq!(store.delete_history(&scope, &preview.token)?, 1);
    assert_history_erased(&store)?;
    assert!(store.delete_history(&scope, &preview.token).is_err());
    Ok(())
}

#[test]
fn clearing_history_survives_reopening_without_leaving_the_output_in_the_database() -> Result<()> {
    let path = crate::storage::tests::fresh_path();
    let marker = "local-output-not-in-any-rule-4e08f7b9";
    let includes_output = || {
        std::fs::read(&path)
            .unwrap()
            .windows(marker.len())
            .any(|bytes| bytes == marker.as_bytes())
    };
    {
        let mut store = Store::open(&path)?;
        let mut rule = fixture(&mut store);
        rule.trigger = Trigger::FollowUp;
        rule.offset_minutes = 0;
        store.change_rule(None, Some(&rule), "")?;
        store.queue_due("2026-12-27 09:00")?;
        let run = work(&store);
        store.end_action(run.run.id, "failed", marker, &marker.repeat(500))?;
        assert!(includes_output());
        let scope: Scope = serde_json::from_str(&format!(
            r#"{{"kind":"selected","ids":[{}]}}"#,
            run.run.group_id
        ))
        .unwrap();
        let preview = store.history_preview(&scope)?;
        assert_eq!(store.delete_history(&scope, &preview.token)?, 1);
    }
    assert!(!includes_output());
    {
        let mut reopened = Store::open(&path)?;
        reopened.recover_actions()?;
        reopened.queue_due(DUE)?;
        assert_history_erased(&reopened)?;
        assert!(reopened.next_work()?.is_none());
        assert_eq!(reopened.tasks()?.len(), 1);
        reopened.queue_manual("rule")?;
        assert!(work(&reopened).run.occurrence.starts_with("manual/"));
    }
    std::fs::remove_file(path).unwrap();
    Ok(())
}

#[test]
fn stopped_execution_retains_the_real_step_receipt_but_no_followup() -> Result<()> {
    let (mut store, mut rule) = fresh();
    rule.steps.push(rule.steps[0].clone());
    store.change_rule(None, Some(&rule), "")?;
    store.queue_due(START)?;
    let first = work(&store);
    assert!(store.authorize(&first, "预览", START)?);
    store.change_rule(Some(&rule), None, "")?;
    assert!(store.history_preview(&selected(&[first.run.id])).is_err());
    store.succeed(&first, "远端已收到")?;
    assert!(store.next_work()?.is_none());
    let runs = store.automations()?.runs;
    assert_eq!(runs.len(), 1);
    let row = serde_json::to_value(&runs[0]).unwrap();
    assert_eq!(row["groupId"], first.run.id);
    assert_eq!(row["status"], "succeeded");
    assert_eq!(row["stopped"], true);
    assert_eq!(row["output"], "远端已收到");
    let alerts = serde_json::to_value(store.action_results(0)?).unwrap();
    assert_eq!(alerts[0]["status"], "cancelled");
    Ok(())
}
