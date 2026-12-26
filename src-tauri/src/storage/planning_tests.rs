use super::tests::fresh_path;
use super::*;
use ReminderAction::{Complete, Dismiss, Snooze};

const DAY: &str = "2026-12-26";
const ENABLED: &str = "2026-12-25 14:30";
const EARLY: &str = "2026-12-26 14:45";
const LATER: &str = "2026-12-26 14:55";
const DUE: &str = "2026-12-26 15:00";

fn meeting(id: &str) -> NewTask {
    NewTask {
        id: id.into(),
        title: "开会".into(),
        due_date: Some(DAY.into()),
        due_time: Some("15:00".into()),
        schedule: Schedule {
            remind_before: Some(15),
            ..Schedule::default()
        },
    }
}

fn add(store: &mut Store, ids: &[&str]) -> Vec<Task> {
    let batch = Mutation::CreateBatch {
        items: ids.iter().map(|id| meeting(id)).collect(),
    };
    store.apply("batch", DAY, &batch).unwrap()
}

fn schedule(expected: &Task, change: impl FnOnce(&mut Schedule)) -> Mutation {
    let mut next = expected.schedule.clone();
    change(&mut next);
    Mutation::Schedule {
        expected: expected.clone(),
        schedule: next,
    }
}

fn event(store: &Store, now: &str) -> ReminderEvent {
    store.next_event(ENABLED, now).unwrap().unwrap()
}

#[test]
fn batch_retries_in_order_and_rejects_partial_or_out_of_scope_writes() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    for items in [
        vec![],
        vec![meeting("a"); 51],
        vec![meeting("a"), meeting("a")],
        vec![
            meeting("a"),
            NewTask {
                due_time: None,
                ..meeting("b")
            },
        ],
        vec![
            meeting("a"),
            NewTask {
                title: "  ".into(),
                ..meeting("b")
            },
        ],
        vec![NewTask {
            schedule: Schedule {
                focus_date: Some(DAY.into()),
                ..Schedule::default()
            },
            ..meeting("a")
        }],
    ] {
        let rejected = store.apply("batch", DAY, &Mutation::CreateBatch { items });
        assert!(rejected.unwrap_err().starts_with("BATCH_REJECTED:"));
        assert!(store.tasks().unwrap().is_empty());
        assert!(store.snapshots().unwrap().is_empty());
    }
    let original = add(&mut store, &["a", "b"]);
    assert_eq!(original.len(), 2);
    assert_eq!(original[0].id, "a");
    assert_eq!(original[1].id, "b");
    assert_eq!(add(&mut store, &["a", "b"]), original);
    assert_eq!(
        store
            .snapshot(store.snapshots().unwrap()[0].id)
            .unwrap()
            .tasks,
        original
    );
    let changed = Mutation::CreateBatch {
        items: vec![meeting("a")],
    };
    assert!(store.apply("batch", DAY, &changed).is_err());
    assert_eq!(store.tasks().unwrap(), original);
}

#[test]
fn schedule_contract_round_trips_and_rejects_invalid_input() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let op:Mutation=serde_json::from_str(r#"{"type":"createBatch","items":[{"id":"a","title":"开会","dueDate":"2026-12-26","dueTime":"15:00","schedule":{"remindBefore":15}}]}"#).unwrap();
    let task = store.apply("add", DAY, &op).unwrap().remove(0);
    for bad in [
        r#"{"planDate":"2026-02-29"}"#,
        r#"{"focusDate":"2026-12-27"}"#,
        r#"{"waitingUntil":"2026-12-26 24:00"}"#,
        r#"{"focusDate":"2026-12-26","waitingUntil":"2026-12-26 14:50"}"#,
        r#"{"remindBefore":10081}"#,
        r#"{"remindBefore":0}"#,
    ] {
        let op = Mutation::Schedule {
            expected: task.clone(),
            schedule: serde_json::from_str(bad).unwrap(),
        };
        assert!(
            store
                .apply("set", DAY, &op)
                .unwrap_err()
                .starts_with("TASK_CONFLICT:")
        );
    }
    assert!(serde_json::from_str::<Schedule>(r#"{"unknown":true}"#).is_err());
    assert!(serde_json::from_str::<Schedule>(r#"{"remindBefore":2.5}"#).is_err());
    let op = schedule(&task, |s| s.plan_date = Some("2026-12-25".into()));
    let planned = store.apply("set", DAY, &op).unwrap();
    assert_eq!(store.apply("set", DAY, &op).unwrap(), planned);
    assert_eq!(planned[0].due_date, task.due_date);
    assert_eq!(planned[0].due_time, task.due_time);
    let json = store.backup().unwrap().encode().unwrap();
    assert!(json.contains(r#""schedule":{"planDate":"2026-12-25","remindBefore":15}"#));
    assert!(Backup::decode(json.replace(r#""version":5"#, r#""version":3"#).as_bytes()).is_err());
    let backup = Backup::decode(json.as_bytes()).unwrap();
    store
        .apply(
            "remove",
            DAY,
            &Mutation::Delete {
                id: "a".into(),
                expected: None,
            },
        )
        .unwrap();
    assert_eq!(
        store
            .apply("restore", DAY, &Mutation::Restore { backup })
            .unwrap(),
        planned
    );
}

#[test]
fn stale_rename_delete_and_schedule_conflict_after_concurrent_schedule_change() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let task = add(&mut store, &["a"]).remove(0);
    let op = schedule(&task, |s| s.plan_date = Some("2026-12-24".into()));
    let changed = store.apply("set", DAY, &op).unwrap();
    let stale_quick = Mutation::QuickEdit {
        expected: task.clone(),
        title: "changed".into(),
        due_date: None,
        due_time: None,
        completed: true,
    };
    assert_eq!(
        store.apply("edit", DAY, &stale_quick).unwrap_err(),
        QUICK_EDIT_CONFLICT
    );
    let delete = Mutation::Delete {
        id: task.id.clone(),
        expected: Some(task.clone()),
    };
    let stale_schedule = schedule(&task, |s| s.focus_date = Some(DAY.into()));
    for op in [delete, stale_schedule] {
        assert!(
            store
                .apply("stale", DAY, &op)
                .unwrap_err()
                .starts_with("TASK_CONFLICT:")
        );
    }
    assert_eq!(store.tasks().unwrap(), changed);
}

#[test]
fn focus_limit_applies_to_new_choices_restores_and_undo() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let original = add(&mut store, &["a", "b", "c", "d"]);
    let focus = |task: &Task| schedule(task, |s| s.focus_date = Some(DAY.into()));
    for task in &original[..3] {
        store.apply(&task.id, DAY, &focus(task)).unwrap();
    }
    let fourth = focus(&original[3]);
    assert!(store.apply("d", DAY, &fourth).is_err());
    let mut backup = store.backup().unwrap();
    backup.tasks[3].schedule.focus_date = Some(DAY.into());
    assert!(backup.encode().is_err());
    assert!(
        store
            .apply("bad-restore", DAY, &Mutation::Restore { backup })
            .is_err()
    );
    let first = store.tasks().unwrap().remove(0);
    store
        .apply(
            "remove",
            DAY,
            &Mutation::Delete {
                id: "a".into(),
                expected: Some(first.clone()),
            },
        )
        .unwrap();
    let focused = store.apply("d", DAY, &fourth).unwrap();
    let undo = Mutation::UndoDelete { task: first };
    assert!(store.apply("undo", DAY, &undo).is_err());
    let completed = store
        .apply(
            "done",
            DAY,
            &Mutation::Complete {
                id: "d".into(),
                expected: Some(focused[2].clone()),
                completed: true,
            },
        )
        .unwrap();
    assert!(completed[2].schedule.focus_date.is_none());
    let restored = store.apply("undo", DAY, &undo).unwrap();
    let edit = Mutation::QuickEdit {
        expected: restored[0].clone(),
        title: "a".into(),
        due_date: None,
        due_time: None,
        completed: true,
    };
    let changed = store.apply("edit", DAY, &edit).unwrap();
    assert_eq!(changed[0].schedule, Schedule::default());
}

#[test]
fn missed_lead_falls_back_to_due_once_without_bypassing_follow_up_or_acknowledgement() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let tasks = add(&mut store, &["a", "b"]);
    let delayed = schedule(&tasks[1], |s| {
        s.waiting_until = Some("2026-12-26 16:00".into())
    });
    store.apply("wait", DAY, &delayed).unwrap();
    // Enable after the 14:45 lead. A missed lead must not silence the 15:00 deadline.
    assert!(store.next_event(LATER, LATER).unwrap().is_none());
    let card = store.next_event(LATER, DUE).unwrap().unwrap();
    assert_eq!(card.task.id, "a");
    assert_eq!(card.fire_at, DUE);
    store
        .answer_event(LATER, DUE, &card.token, Dismiss)
        .unwrap();
    assert!(store.next_event(LATER, DUE).unwrap().is_none());
    let follow = store
        .next_event(LATER, "2026-12-26 16:00")
        .unwrap()
        .unwrap();
    assert!(follow.follow_up);
    assert_eq!(follow.task.id, "b");

    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let tasks = add(&mut store, &["a"]);
    let long_lead = schedule(&tasks[0], |s| s.remind_before = Some(3 * 1440));
    store.apply("lead", DAY, &long_lead).unwrap();
    let since = "2026-12-21 14:00";
    assert_eq!(store.next_event(since, DUE).unwrap().unwrap().fire_at, DUE);
    let lead = "2026-12-23 15:00";
    let first = store.next_event(since, lead).unwrap().unwrap();
    store
        .answer_event(since, lead, &first.token, Dismiss)
        .unwrap();
    assert!(store.next_event(since, DUE).unwrap().is_none());
}

#[test]
fn early_snooze_survives_restart_but_does_not_move_the_deadline() {
    let path = fresh_path();
    let mut store = Store::open(&path).unwrap();
    let original = add(&mut store, &["a"]);
    assert!(
        store
            .next_event(ENABLED, "2026-12-26 14:44")
            .unwrap()
            .is_none()
    );
    let first = event(&store, EARLY);
    assert_eq!(first.fire_at, EARLY);
    assert!(!first.follow_up);
    store
        .answer_event(ENABLED, EARLY, &first.token, Snooze)
        .unwrap();
    drop(store);

    let mut store = Store::open(&path).unwrap();
    assert_eq!(store.snoozes().unwrap()["a"], LATER);
    assert!(
        store
            .next_event(ENABLED, "2026-12-26 14:54")
            .unwrap()
            .is_none()
    );
    let second = event(&store, LATER);
    assert_ne!(second.token, first.token);
    assert_ne!(second.occurrence, first.occurrence);
    assert_eq!(second.fire_at, LATER);
    assert!(
        store
            .answer_event(ENABLED, LATER, &first.token, Complete)
            .is_err()
    );
    store
        .answer_event(ENABLED, LATER, &second.token, Snooze)
        .unwrap();
    assert_eq!(store.snoozes().unwrap()["a"], DUE);
    assert_eq!(store.tasks().unwrap(), original);
    store
        .answer_event(ENABLED, DUE, &event(&store, DUE).token, Complete)
        .unwrap();
    assert!(store.snoozes().unwrap().is_empty());
    assert!(store.tasks().unwrap()[0].completed);
    assert!(store.next_event(ENABLED, DUE).unwrap().is_none());
    drop(store);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn follow_up_suppresses_earlier_deadline_and_works_without_a_deadline() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let mut plain = meeting("plain");
    plain.due_date = None;
    plain.due_time = None;
    plain.schedule = Schedule::default();
    let op = Mutation::CreateBatch {
        items: vec![meeting("a"), plain],
    };
    let initial = store.apply("batch", DAY, &op).unwrap();
    let after = "2026-12-26 16:00";
    for t in &initial {
        let wait = schedule(t, |s| s.waiting_until = Some(after.into()));
        store.apply(&t.id, DAY, &wait).unwrap();
    }
    assert!(store.next_event(ENABLED, DUE).unwrap().is_none());
    let first = event(&store, after);
    assert!(first.follow_up);
    store
        .answer_event(ENABLED, after, &first.token, Dismiss)
        .unwrap();
    assert!(!store.tasks().unwrap()[0].completed);
    let second = event(&store, after);
    assert_eq!(second.task.id, "plain");
    assert!(second.follow_up);
    store
        .answer_event(ENABLED, after, &second.token, Complete)
        .unwrap();
    assert!(store.tasks().unwrap()[1].schedule.waiting_until.is_none());
    assert!(store.next_event(ENABLED, after).unwrap().is_none());
}

#[test]
fn follow_up_and_later_deadline_are_separate_occurrences() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let task = add(&mut store, &["a"]).remove(0);
    let before = "2026-12-26 13:30";
    let wait = schedule(&task, |s| s.waiting_until = Some(before.into()));
    store.apply("wait", DAY, &wait).unwrap();
    let first = event(&store, before);
    assert!(first.follow_up);
    store
        .answer_event(ENABLED, before, &first.token, Dismiss)
        .unwrap();
    let later = event(&store, EARLY);
    assert!(!later.follow_up);
    assert_ne!(first.token, later.token);
    store
        .answer_event(ENABLED, EARLY, &later.token, Dismiss)
        .unwrap();
    assert!(store.next_event(ENABLED, DUE).unwrap().is_none());
}

#[test]
fn lost_confirmation_cannot_affect_another_task_or_an_edited_occurrence() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    add(&mut store, &["a", "b"]);
    let first = event(&store, EARLY);
    let rename = Mutation::Rename {
        id: "a".into(),
        expected: Some(first.task.clone()),
        title: "changed".into(),
    };
    store.apply("rename", DAY, &rename).unwrap();
    assert!(
        store
            .answer_event(ENABLED, EARLY, &first.token, Complete)
            .is_err()
    );
    let fresh = event(&store, EARLY);
    assert_eq!(first.occurrence, fresh.occurrence);
    assert_ne!(first.token, fresh.token);
    store
        .answer_event(ENABLED, EARLY, &fresh.token, Complete)
        .unwrap();
    assert!(
        store
            .answer_event(ENABLED, EARLY, &fresh.token, Complete)
            .is_err()
    );
    assert_eq!(event(&store, EARLY).task.id, "b");
    assert!(!store.tasks().unwrap()[1].completed);
}

#[test]
fn crossing_midnight_and_date_edits_do_not_reactivate_snoozes() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let mut next_day = meeting("a");
    next_day.due_date = Some("2026-12-27".into());
    next_day.due_time = Some("00:05".into());
    let batch = Mutation::CreateBatch {
        items: vec![next_day],
    };
    let original = store.apply("add", DAY, &batch).unwrap();
    let now = "2026-12-26 23:50";
    let first = event(&store, now);
    store
        .answer_event(ENABLED, now, &first.token, Snooze)
        .unwrap();
    assert_eq!(store.snoozes().unwrap()["a"], "2026-12-27 00:00");
    let edit = Mutation::Reschedule {
        id: "a".into(),
        remind_before: None,
        due_date: Some(DAY.into()),
        due_time: None,
        expected: None,
    };
    let edited = store.apply("edit", DAY, &edit).unwrap();
    assert!(edited[0].schedule.remind_before.is_none());
    assert!(store.snoozes().unwrap().is_empty());
    let backup = Backup {
        tasks: original,
        version: 4,
    };
    store
        .apply("restore", DAY, &Mutation::Restore { backup })
        .unwrap();
    assert!(store.snoozes().unwrap().is_empty());
}

#[test]
fn v3_migration_preserves_existing_acknowledgements_and_timed_tasks() {
    let path = fresh_path();
    let v3 = Connection::open(&path).unwrap();
    v3.execute_batch(
        "CREATE TABLE tasks(created_order INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
           title TEXT NOT NULL,due_date TEXT,completed INTEGER NOT NULL,priority INTEGER NOT NULL DEFAULT 1,due_time TEXT);
         INSERT INTO tasks(id,title,due_date,due_time,completed)
           VALUES('a','A','2026-12-26','15:00',0), ('b','B','2026-12-26','15:00',0);
         CREATE TABLE reminder_dismissals(deadline TEXT NOT NULL,task_id TEXT NOT NULL,
             PRIMARY KEY (deadline,task_id)) WITHOUT ROWID;
         INSERT INTO reminder_dismissals VALUES('2026-12-26 15:00','a');
         PRAGMA user_version=3;"
    ).unwrap();
    drop(v3);
    let store = Store::open(&path).unwrap();
    assert_eq!(event(&store, DUE).task.id, "b");
    let backup = store.backup().unwrap();
    assert_eq!(backup.version, 5);
    assert_eq!(backup.tasks.len(), 2);
    assert!(!backup.encode().unwrap().contains("schedule"));
    drop(store);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn restoring_a_cleared_deadline_restores_its_lead_but_cannot_override_later_edits() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let original = add(&mut store, &["a"]);
    let clear: Mutation = serde_json::from_str(
        r#"{"type":"reschedule","id":"a","expected":{"dueDate":"2026-12-26","dueTime":"15:00"},"dueDate":null,"dueTime":null}"#).unwrap();
    let undo: Mutation = serde_json::from_str(
        r#"{"type":"reschedule","id":"a","expected":{"dueDate":null,"dueTime":null},"dueDate":"2026-12-26","dueTime":"15:00","remindBefore":15}"#).unwrap();
    let cleared = store.apply("clear", DAY, &clear).unwrap();
    assert!(cleared[0].schedule.remind_before.is_none());
    assert_eq!(store.apply("undo", DAY, &undo).unwrap(), original);
    let edit = schedule(&original[0], |s| s.remind_before = Some(30));
    let changed = store.apply("change", DAY, &edit).unwrap();
    assert_eq!(store.apply("undo", DAY, &undo).unwrap(), changed);
    assert!(
        store
            .apply("stale", DAY, &undo)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
    let invalid:Mutation=serde_json::from_str(
        r#"{"type":"reschedule","id":"a","expected":{"dueDate":"2026-12-26","dueTime":"15:00"},"dueDate":"2026-12-26","dueTime":"15:30","remindBefore":15}"#).unwrap();
    assert!(store.apply("bad", DAY, &invalid).is_err());
    assert_eq!(store.tasks().unwrap(), changed);
}

#[test]
fn completing_a_reminder_rolls_back_its_acknowledgement_if_snapshot_fails() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let op = Mutation::CreateBatch {
        items: vec![meeting("a")],
    };
    let initial = store.apply("batch", "2026-12-25", &op).unwrap();
    let card = event(&store, EARLY);
    store
        .connection
        .execute_batch(
            "CREATE TRIGGER fail_snapshot BEFORE INSERT ON snapshots
         BEGIN SELECT RAISE(ABORT,'simulated failure'); END;",
        )
        .unwrap();
    assert!(
        store
            .answer_event(ENABLED, EARLY, &card.token, Complete)
            .is_err()
    );
    assert_eq!(store.tasks().unwrap(), initial);
    assert_eq!(event(&store, EARLY), card);
    store
        .connection
        .execute_batch("DROP TRIGGER fail_snapshot")
        .unwrap();
    store
        .answer_event(ENABLED, EARLY, &card.token, Complete)
        .unwrap();
    let snapshots = store.snapshots().unwrap();
    assert_eq!(snapshots.len(), 2);
    assert!(store.snapshot(snapshots[0].id).unwrap().tasks[0].completed);
}

fn recurrent_meeting(store: &mut Store, rule: &str) -> Task {
    let task = add(store, &["a"]).remove(0);
    let op = schedule(&task, |s| {
        s.repeat = Some(serde_json::from_str(rule).unwrap());
        s.focus_date = Some(DAY.into());
        s.plan_date = Some("2026-12-25".into());
    });
    store.apply("rule", DAY, &op).unwrap().remove(0)
}

#[test]
fn repeat_is_transferred_once_across_receipt_replay_reopening_and_backup_restore() {
    let path = fresh_path();
    let mut store = Store::open(&path).unwrap();
    let current = recurrent_meeting(&mut store, r#"{"kind":"daily","until":"2026-12-27"}"#);
    let backup = store.backup().unwrap().encode().unwrap();
    assert_eq!(
        Backup::decode(backup.as_bytes()).unwrap().tasks,
        std::slice::from_ref(&current)
    );
    let done = Mutation::Complete {
        id: current.id.clone(),
        expected: Some(current.clone()),
        completed: true,
    };
    let result = store.apply("done", DAY, &done).unwrap();
    assert_eq!(result.len(), 2);
    let (history, next) = (&result[0], &result[1]);
    assert!(history.completed && history.schedule.repeat.is_none());
    assert_eq!(history.id, current.id);
    assert!(history.schedule.focus_date.is_none());
    assert!(next.schedule.focus_date.is_none() && next.schedule.plan_date.is_none());
    assert_eq!(next.schedule.repeat, current.schedule.repeat);
    assert_eq!(next.schedule.remind_before, Some(15));
    assert_eq!(next.due_time, current.due_time);
    assert_eq!(next.due_date.as_deref(), Some("2026-12-27"));
    assert_ne!(next.id, current.id);
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(store.apply("done", "2026-12-28", &done).unwrap(), result);
    let encoded = store.backup().unwrap().encode().unwrap();
    let restore = Mutation::Restore {
        backup: Backup::decode(encoded.as_bytes()).unwrap(),
    };
    assert_eq!(store.apply("restore", DAY, &restore).unwrap(), result);
    let reopen = Mutation::Complete {
        id: current.id.clone(),
        expected: Some(history.clone()),
        completed: false,
    };
    let reopened = store.apply("reopen", DAY, &reopen).unwrap();
    assert!(
        store
            .apply("stale", DAY, &done)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
    let again = Mutation::Complete {
        id: current.id.clone(),
        completed: true,
        expected: Some(reopened[0].clone()),
    };
    assert_eq!(store.apply("again", DAY, &again).unwrap(), result);
    let last = Mutation::Complete {
        id: next.id.clone(),
        expected: Some(next.clone()),
        completed: true,
    };
    let all = store.apply("last", "2026-12-27", &last).unwrap();
    assert_eq!(all.len(), 2);
    assert!(
        all.iter()
            .all(|t| t.completed && t.schedule.repeat.is_none())
    );
    drop(store);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn skip_has_stale_protection_stops_at_end_and_preserves_the_current_id() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let current = recurrent_meeting(&mut store, r#"{"kind":"workdays","until":"2026-12-28"}"#);
    let skip: Mutation = serde_json::from_value(serde_json::json!({
        "type":"skipOccurrence","expected":current
    }))
    .unwrap();
    let changed = store.apply("skip", DAY, &skip).unwrap();
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].id, current.id);
    assert_eq!(changed[0].due_date.as_deref(), Some("2026-12-28"));
    assert_eq!(changed[0].schedule.focus_date, None);
    assert_eq!(changed[0].schedule.plan_date, None);
    assert_eq!(changed[0].schedule.repeat, current.schedule.repeat);
    assert_eq!(store.apply("skip", DAY, &skip).unwrap(), changed);
    assert!(
        store
            .apply("stale", DAY, &skip)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
    let last = Mutation::SkipOccurrence {
        expected: changed[0].clone(),
    };
    assert!(
        store
            .apply("skip-last", DAY, &last)
            .unwrap_err()
            .contains("最后一次")
    );
    assert_eq!(store.tasks().unwrap(), changed);
    let stop = schedule(&changed[0], |s| s.repeat = None);
    let stopped = store.apply("stop", DAY, &stop).unwrap();
    let done = Mutation::Complete {
        id: current.id.clone(),
        expected: Some(stopped[0].clone()),
        completed: true,
    };
    assert_eq!(store.apply("done", DAY, &done).unwrap().len(), 1);
}

#[test]
fn quick_edit_completion_and_reminder_completion_use_the_same_repeat_logic() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let expected = recurrent_meeting(&mut store, r#"{"kind":"afterCompletion","every":2}"#);
    let edit = Mutation::QuickEdit {
        expected,
        title: "周会".into(),
        due_date: Some("2026-12-27".into()),
        due_time: Some("09:00".into()),
        completed: true,
    };
    let changed = store.apply("edit", DAY, &edit).unwrap();
    assert_eq!(store.apply("edit", DAY, &edit).unwrap(), changed);
    assert_eq!(changed.len(), 2);
    assert_eq!(changed[1].title, "周会");
    assert_eq!(changed[1].due_time.as_deref(), Some("09:00"));
    assert_eq!(changed[1].due_date.as_deref(), Some("2026-12-28"));
    let now = "2026-12-28 08:45";
    let card = event(&store, now);
    assert_eq!(card.task, changed[1]);
    store
        .answer_event(ENABLED, now, &card.token, Complete)
        .unwrap();
    assert!(
        store
            .answer_event(ENABLED, now, &card.token, Complete)
            .is_err()
    );
    let all = store.tasks().unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(all[2].due_date.as_deref(), Some("2026-12-30"));
    assert_eq!(all[2].schedule.repeat, changed[1].schedule.repeat);
    assert_eq!(
        store
            .snapshot(store.snapshots().unwrap()[0].id)
            .unwrap()
            .tasks,
        all
    );
}

#[test]
fn repeat_failure_rolls_back_both_the_completion_and_the_new_task() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let expected = recurrent_meeting(&mut store, r#"{"kind":"daily"}"#);
    let done = Mutation::Complete {
        id: expected.id.clone(),
        expected: Some(expected.clone()),
        completed: true,
    };
    store
        .connection
        .execute_batch(
            "CREATE TRIGGER fail_complete BEFORE UPDATE OF completed ON tasks
         BEGIN SELECT RAISE(ABORT,'simulated failure'); END;",
        )
        .unwrap();
    assert!(store.apply("done", DAY, &done).is_err());
    assert_eq!(store.tasks().unwrap(), [expected]);
    store
        .connection
        .execute_batch("DROP TRIGGER fail_complete")
        .unwrap();
    assert_eq!(store.apply("done", DAY, &done).unwrap().len(), 2);
}

#[test]
fn invalid_rules_and_deadline_removals_cannot_break_a_series() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let current = recurrent_meeting(
        &mut store,
        r#"{"kind":"interval","every":5,"until":"2027-01-01"}"#,
    );
    for rule in [
        r#"{"kind":"daily","every":1}"#,
        r#"{"kind":"weekly","weekdays":[]}"#,
        r#"{"kind":"weekly","weekdays":[1,1]}"#,
        r#"{"kind":"weekly","weekdays":[0,7]}"#,
        r#"{"kind":"monthly"}"#,
        r#"{"kind":"monthly","day":32}"#,
        r#"{"kind":"afterCompletion","every":0}"#,
        r#"{"kind":"interval","every":366}"#,
        r#"{"kind":"monthEnd","until":"2026-02-29"}"#,
        r#"{"kind":"workdays","until":"2026-12-25"}"#,
    ] {
        let invalid = schedule(&current, |s| {
            s.repeat = Some(serde_json::from_str(rule).unwrap())
        });
        assert!(
            store
                .apply("bad", DAY, &invalid)
                .unwrap_err()
                .starts_with("TASK_CONFLICT:")
        );
    }
    let mut invalid = store.backup().unwrap();
    invalid.tasks[0].schedule.focus_date = None;
    invalid.tasks[0].completed = true;
    assert!(invalid.encode().is_err());
    invalid.tasks[0].completed = false;
    invalid.tasks[0].due_date = None;
    invalid.tasks[0].due_time = None;
    invalid.tasks[0].schedule.remind_before = None;
    assert!(invalid.encode().is_err());
    for date in [None, Some("2027-01-02".to_owned())] {
        let clear = Mutation::Reschedule {
            id: current.id.clone(),
            due_date: date.clone(),
            due_time: None,
            expected: None,
            remind_before: None,
        };
        let edit = Mutation::QuickEdit {
            expected: current.clone(),
            title: current.title.clone(),
            due_date: date.clone(),
            due_time: None,
            completed: false,
        };
        let ai = Mutation::ApplyAi {
            expected: vec![current.clone()],
            operations: vec![AiAction::Reschedule {
                id: current.id.clone(),
                due_date: date,
                due_time: None,
            }],
        };
        assert!(
            store
                .apply("clear", DAY, &clear)
                .unwrap_err()
                .starts_with("TASK_CONFLICT:")
        );
        assert_eq!(
            store.apply("edit", DAY, &edit).unwrap_err(),
            QUICK_EDIT_INVALID_DATE
        );
        assert!(
            store
                .apply("ai", DAY, &ai)
                .unwrap_err()
                .starts_with("AI_PLAN_REJECTED:")
        );
    }
    assert_eq!(store.tasks().unwrap(), [current]);
}

#[test]
fn a_quick_edit_invalidates_main_window_rename_and_completion_before_recurrence() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let original = recurrent_meeting(&mut store, r#"{"kind":"daily"}"#);
    let edit = Mutation::QuickEdit {
        expected: original.clone(),
        title: "新会议".into(),
        due_date: Some("2026-12-27".into()),
        due_time: Some("08:30".into()),
        completed: false,
    };
    let current = store.apply("edit", DAY, &edit).unwrap();
    let stale = [
        serde_json::json!({"type":"rename","id":original.id,"expected":original,"title":"旧草稿"}),
        serde_json::json!({"type":"complete","id":original.id,"expected":original,"completed":true}),
    ];
    for wire in stale {
        let op: Mutation = serde_json::from_value(wire).unwrap();
        let error = store.apply("stale", DAY, &op).unwrap_err();
        assert!(error.starts_with("TASK_CONFLICT:"));
        assert_eq!(store.tasks().unwrap(), current);
    }
    let complete: Mutation = serde_json::from_value(serde_json::json!({
        "type":"complete","id":original.id,"expected":current[0],"completed":true
    }))
    .unwrap();
    let saved = store.apply("confirmed", DAY, &complete).unwrap();
    assert_eq!(saved.len(), 2);
    assert_eq!(saved[1].title, "新会议");
    assert_eq!(saved[1].due_date.as_deref(), Some("2026-12-28"));
    assert_eq!(store.apply("confirmed", DAY, &complete).unwrap(), saved);
}
