use super::tests::fresh_path;
use super::*;

const DAY: &str = "2026-12-26";
const SINCE: &str = "2026-12-26 08:00";
const BEFORE: &str = "2026-12-26 14:45";

fn draft() -> NewTask {
    serde_json::from_str(
        r#"{
        "id":"meeting", "title":"参加会议", "dueDate":"2026-12-26", "dueTime":"15:00",
        "schedule":{
            "planDate":"2026-12-25","waitingUntil":"2026-12-26 09:00",
            "remindBefore":15,"repeat":{"kind":"daily"},
            "icon":"people","hint":"带上打印好的合同",
            "checklist":[{"text":"合同","done":true},{"text":"USB","done":false}]
        }
    }"#,
    )
    .unwrap()
}

fn add(store: &mut Store) -> Task {
    let create = Mutation::CreateBatch {
        items: vec![draft()],
    };
    store.apply("create", DAY, &create).unwrap().remove(0)
}

#[test]
fn upgrade_v4_retains_old_receipts_backups_and_unanswered_reminders() {
    let path = fresh_path();
    let raw = r#"{"type":"createBatch","items":[{"id":"a","title":"开会","dueDate":"2026-12-26","dueTime":"15:00","schedule":{"remindBefore":15}}]}"#;
    let old: Mutation = serde_json::from_str(raw).unwrap();
    assert_eq!(serde_json::to_string(&old).unwrap(), raw);
    let mut store = Store::open(&path).unwrap();
    let tasks = store.apply("original", DAY, &old).unwrap();
    let mut backup = store.backup().unwrap();
    backup.version = 4;
    let old_json = backup.encode().unwrap();
    store
        .connection
        .execute_batch(
            "ALTER TABLE tasks DROP COLUMN checklist;
         ALTER TABLE tasks DROP COLUMN hint;
         ALTER TABLE tasks DROP COLUMN icon;
         PRAGMA user_version=4;",
        )
        .unwrap();
    drop(store);

    let mut store = Store::open(&path).unwrap();
    assert_eq!(store.backup().unwrap().version, 5);
    assert_eq!(Backup::decode(old_json.as_bytes()).unwrap().tasks, tasks);
    assert_eq!(store.apply("original", DAY, &old).unwrap(), tasks);
    assert_eq!(
        store.next_event(SINCE, BEFORE).unwrap().unwrap().task,
        tasks[0]
    );
    drop(store);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn details_survive_reopen_backup_and_restore_and_reset_progress_on_repeat() {
    let path = fresh_path();
    let mut store = Store::open(&path).unwrap();
    let task = add(&mut store);
    drop(store);

    let mut store = Store::open(&path).unwrap();
    assert_eq!(
        store.quick_search("会议").unwrap(),
        std::slice::from_ref(&task)
    );
    let backup = store.backup().unwrap().encode().unwrap();
    assert!(
        Backup::decode(
            backup
                .replace(r#""version":5"#, r#""version":4"#)
                .as_bytes()
        )
        .is_err()
    );
    let restore = Mutation::Restore {
        backup: Backup::decode(backup.as_bytes()).unwrap(),
    };
    assert_eq!(
        store.apply("restore", DAY, &restore).unwrap(),
        std::slice::from_ref(&task)
    );
    let next = store
        .apply(
            "skip",
            DAY,
            &Mutation::SkipOccurrence {
                expected: task.clone(),
            },
        )
        .unwrap()
        .remove(0);
    assert_eq!(next.id, task.id);
    assert!(next.schedule.checklist.iter().all(|i| !i.done));
    assert_eq!(next.schedule.hint, task.schedule.hint);
    let schedule = Mutation::Schedule {
        expected: next.clone(),
        schedule: Schedule {
            checklist: task.schedule.checklist.clone(),
            ..next.schedule
        },
    };
    let checked = store.apply("check", DAY, &schedule).unwrap().remove(0);
    let complete = Mutation::Complete {
        id: checked.id.clone(),
        completed: true,
        expected: Some(checked),
    };
    let after = store.apply("complete", DAY, &complete).unwrap();
    assert_eq!(after.len(), 2);
    assert!(after[0].completed);
    assert_eq!(after[0].schedule.checklist, task.schedule.checklist);
    assert_eq!(after[1].schedule.checklist.len(), 2);
    assert!(after[1].schedule.checklist.iter().all(|i| !i.done));
    assert_eq!(after[1].schedule.icon, task.schedule.icon);
    assert_eq!(after[1].schedule.hint, task.schedule.hint);
    assert_eq!(store.apply("complete", DAY, &complete).unwrap(), after);
    drop(store);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn untrusted_details_and_hidden_multi_row_changes_are_rejected_atomically() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let original = draft();
    let plain = NewTask {
        id: "other".into(),
        schedule: Schedule::default(),
        ..draft()
    };
    for schedule in [
        Schedule {
            icon: Some("data:text/html,anything".into()),
            ..Schedule::default()
        },
        Schedule {
            hint: Some(" \t".into()),
            ..Schedule::default()
        },
        Schedule {
            hint: Some("字".repeat(161)),
            ..Schedule::default()
        },
        Schedule {
            checklist: vec![ChecklistItem {
                text: "x".repeat(161),
                done: false,
            }],
            ..Schedule::default()
        },
        Schedule {
            checklist: vec![original.schedule.checklist[0].clone(); 21],
            ..Schedule::default()
        },
        Schedule {
            focus_date: Some(DAY.into()),
            ..Schedule::default()
        },
    ] {
        let invalid = NewTask {
            schedule,
            ..original.clone()
        };
        let result = store.apply(
            "create",
            DAY,
            &Mutation::CreateBatch {
                items: vec![invalid],
            },
        );
        assert!(result.unwrap_err().starts_with("BATCH_REJECTED:"));
    }
    let batch = Mutation::CreateBatch {
        items: vec![plain, original],
    };
    assert!(
        store
            .apply("create", DAY, &batch)
            .unwrap_err()
            .starts_with("BATCH_REJECTED:")
    );
    assert!(store.tasks().unwrap().is_empty());
    assert!(store.snapshots().unwrap().is_empty());
    add(&mut store);
}

#[test]
fn merge_keeps_timing_identity_and_progress_and_rejects_stale_cards() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let task = add(&mut store);
    let previous = store.next_event(SINCE, BEFORE).unwrap().unwrap();
    let item = serde_json::from_str(
        r#"{
        "id":"draft","title":"参加项目会议","dueDate":null,"dueTime":null,
        "schedule":{"hint":"带上合同和签字笔","checklist":[
            {"text":"合 同","done":false},{"text":"usb","done":true},{"text":"笔","done":false}
        ]}
    }"#,
    )
    .unwrap();
    let merge = Mutation::MergeDraft {
        expected: task.clone(),
        item,
    };
    let merged = store.apply("merge", DAY, &merge).unwrap();
    let mut expected = task.clone();
    expected.schedule.hint = Some("带上合同和签字笔".into());
    expected.schedule.checklist.push(ChecklistItem {
        text: "笔".into(),
        done: false,
    });
    assert_eq!(merged, std::slice::from_ref(&expected));
    assert_eq!(store.apply("merge", DAY, &merge).unwrap(), merged);
    assert!(
        store
            .apply("stale", DAY, &merge)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
    assert!(
        store
            .answer_event(SINCE, BEFORE, &previous.token, ReminderAction::Complete)
            .is_err()
    );

    let move_date = Mutation::MergeDraft {
        expected,
        item: NewTask {
            due_date: Some("2026-12-29".into()),
            due_time: None,
            schedule: Schedule::default(),
            ..draft()
        },
    };
    let latest = store.apply("move", DAY, &move_date).unwrap().remove(0);
    assert_eq!(latest.due_date.as_deref(), Some("2026-12-29"));
    assert_eq!(latest.due_time, task.due_time);
    assert_eq!(latest.schedule, merged[0].schedule);
}

#[test]
fn merge_rejects_unrelated_finished_or_overfull_targets_without_writing() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let task = add(&mut store);
    let mut invalid = draft();
    invalid.schedule.checklist = (0..20)
        .map(|i| ChecklistItem {
            text: i.to_string(),
            done: false,
        })
        .collect();
    let rejected = Mutation::MergeDraft {
        expected: task.clone(),
        item: invalid,
    };
    assert!(
        store
            .apply("merge", DAY, &rejected)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
    for title in ["开会", "参", "参加今天下午很重要的会议", "买菜"] {
        let invalid = NewTask {
            title: title.into(),
            ..draft()
        };
        let op = Mutation::MergeDraft {
            expected: task.clone(),
            item: invalid,
        };
        assert!(
            store
                .apply("merge", DAY, &op)
                .unwrap_err()
                .starts_with("TASK_CONFLICT:")
        );
    }
    assert_eq!(store.tasks().unwrap(), std::slice::from_ref(&task));
    let done = Mutation::Complete {
        id: task.id.clone(),
        completed: true,
        expected: Some(task),
    };
    let after = store.apply("done", DAY, &done).unwrap();
    let op = Mutation::MergeDraft {
        expected: after[0].clone(),
        item: draft(),
    };
    assert!(
        store
            .apply("merge", DAY, &op)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
    assert_eq!(store.tasks().unwrap(), after);
}

#[test]
fn renaming_invalidates_scene_advice_without_losing_steps_or_timing() {
    for quick in [false, true] {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let mut task = add(&mut store);
        let quick_edit = |expected: &Task, title: &str| Mutation::QuickEdit {
            expected: expected.clone(),
            title: title.to_owned(),
            due_date: expected.due_date.clone(),
            due_time: Some("16:00".into()),
            completed: false,
        };
        let later = quick_edit(&task, &task.title);
        let edited = store.apply("replan", DAY, &later).unwrap().remove(0);
        assert_eq!(edited.schedule, task.schedule);
        let title = "不再参加会议";
        let rename = if quick {
            quick_edit(&edited, title)
        } else {
            Mutation::Rename {
                id: edited.id.clone(),
                title: title.into(),
                expected: Some(edited),
            }
        };
        task.title = title.into();
        task.due_time = Some("16:00".into());
        task.schedule.icon = None;
        task.schedule.hint = None;
        assert_eq!(store.apply("rename", DAY, &rename).unwrap(), [task]);
    }
}

#[test]
fn merging_a_lead_validates_the_effective_deadline_and_retires_the_old_alarm() {
    let mut store = Store::open(Path::new(":memory:")).unwrap();
    let task = add(&mut store);
    let follow = store.next_event(SINCE, BEFORE).unwrap().unwrap();
    store
        .answer_event(SINCE, BEFORE, &follow.token, ReminderAction::Dismiss)
        .unwrap();
    let lead = store.next_event(SINCE, BEFORE).unwrap().unwrap();
    store
        .answer_event(SINCE, BEFORE, &lead.token, ReminderAction::Snooze)
        .unwrap();
    assert_eq!(store.snoozes().unwrap()["meeting"], "2026-12-26 14:55");
    let draft: NewTask = serde_json::from_str(
        r#"{"id":"draft","title":"参加会议","dueDate":null,"dueTime":null,"schedule":{"remindBefore":5}}"#,
    ).unwrap();
    let merge = Mutation::MergeDraft {
        expected: task.clone(),
        item: draft.clone(),
    };
    let merged = store.apply("merge", DAY, &merge).unwrap().remove(0);
    assert_eq!(merged.due_date, task.due_date);
    assert_eq!(merged.due_time, task.due_time);
    assert_eq!(merged.schedule.remind_before, Some(5));
    assert!(store.snoozes().unwrap().is_empty());
    assert_eq!(
        store
            .next_event(SINCE, "2026-12-26 14:55")
            .unwrap()
            .unwrap()
            .task,
        merged
    );

    let clear = Mutation::QuickEdit {
        expected: merged.clone(),
        title: merged.title,
        due_date: merged.due_date,
        due_time: None,
        completed: false,
    };
    let untimed = store.apply("clear", DAY, &clear).unwrap().remove(0);
    let invalid = Mutation::MergeDraft {
        expected: untimed,
        item: draft,
    };
    assert!(
        store
            .apply("invalid", DAY, &invalid)
            .unwrap_err()
            .starts_with("TASK_CONFLICT:")
    );
}
