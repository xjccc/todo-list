//! Exercise both sides of the approval boundary with the real queue and a
//! synthetic desktop. No window, OS permission or user data is required.
use super::*;
use crate::{automation_language, automation_plan::Rule, storage::Store};
use std::path::Path;

fn show_page(d: &mut Fixture, document: &str, id_kind: &str, snapshot: &str, loading: bool) {
    let mut children = vec![
        json!({"role":"toolbar","children":[
            {"role":"button","name":"刷新",
             "states":if loading {vec!["disabled"]} else {vec![]},
             "available_actions":["Click"],"ref_id":format!("@{snapshot}:e1")}
        ]}),
        json!({"role":document,"name":"本地验收页","children":[
            {"role":"textfield","name":"待办验收框","available_actions":["SetValue"],
             "native_id":{"kind":id_kind,"value":"entry"},"ref_id":format!("@{snapshot}:e2")},
            {"role":"button","name":"核对验收码","available_actions":["Click"],
             "native_id":{"kind":id_kind,"value":"check"},"ref_id":format!("@{snapshot}:e3")}
        ]}),
    ];
    if loading {
        children.push(json!({"role":"tooltip","name":"停止加载"}));
        children.push(json!({"role":"progressbar","name":"正在同步"}));
    }
    d.snapshot["snapshot_id"] = json!(snapshot);
    d.snapshot["tree"]["children"] = json!(children);
}

#[test]
fn web_form_approvals_survive_unrelated_toolbar_updates_and_use_fresh_refs_once() -> Result<()> {
    const NOW: &str = "2026-12-28 10:00";
    for (app, document, id_kind) in [
        ("浏览器", "webarea", "ax_dom_identifier"),
        ("Viewer.exe", "document", "automation_id"),
    ] {
        let mut d = Fixture::new(app);
        let draft = automation_language::parse(&format!(
            "在「{app}」的「#entry」填入「TL-080」，点击「#check」"
        ))?;
        let rule = Rule {
            id: "flow".into(),
            task_id: "case".into(),
            name: draft.name,
            enabled: true,
            trigger: draft.trigger,
            offset_minutes: draft.offset_minutes,
            workitem_id: String::new(),
            require_status: String::new(),
            steps: draft.steps,
        };
        let probes: Vec<_> = rule
            .steps
            .iter()
            .map(|s| probe(&s.app, s.kind, &s.target))
            .collect();
        show_page(&mut d, document, id_kind, "s00", false);
        let reports = preflight::check(&d, &probes);
        assert_eq!(reports.len(), 2);
        assert!(reports.iter().all(|r| r.ready));
        assert!(d.writes.borrow().is_empty());

        let mut store = Store::open(Path::new(":memory:"))?;
        let create = serde_json::from_value(json!({
            "type":"createBatch","items":[{"id":"case","title":"本地验收","dueDate":null}]
        }))
        .unwrap();
        store.apply("add", &NOW[..10], &create)?;
        store.change_rule(None, Some(&rule), "")?;
        store.queue_checked(&rule.id, &rule)?;
        for index in 0..2 {
            let queued = store.next_work()?.unwrap();
            assert_eq!(queued.run.step_index, index);
            show_page(&mut d, document, id_kind, &format!("s{index}1"), false);
            let text = queued.step().render(&queued.task, None, &queued.previous)?;
            let detail = |stamp: &str| {
                format!(
                    "{} · 第 {}/2 步\n{stamp}\n{}",
                    queued.task.title,
                    index + 1,
                    queued.step().describe(&text)
                )
            };
            let preview = detail(&locate(&d, queued.step())?.0);
            assert!(!store.authorize(&queued, &preview, NOW)?);
            assert!(store.next_work()?.is_none());
            store.decide(queued.run.id, true)?;
            assert!(store.decide(queued.run.id, true).is_err());

            let approved = store.next_work()?.unwrap();
            assert_eq!(approved.run.detail, preview);
            let step = approved.step();
            show_page(&mut d, document, id_kind, &format!("s{index}2"), true);
            let current = locate(&d, step)?.0;
            assert!(
                store.authorize(&approved, &detail(&current), NOW)?,
                "{app}, {index}"
            );
            assert!(!store.authorize(&approved, &detail(&current), NOW)?);
            assert_eq!(d.writes.borrow().len(), index);

            show_page(&mut d, document, id_kind, &format!("s{index}3"), false);
            dispatch(&d, step, &text, &current).unwrap();
            store.succeed(&approved, "已核对")?;
        }
        assert!(store.next_work()?.is_none());

        // The same target never grants permission to use a different payload.
        store.queue_checked(&rule.id, &rule)?;
        let queued = store.next_work()?.unwrap();
        let stamp = locate(&d, queued.step())?.0;
        let detail = format!(
            "本地验收 · 第 1/2 步\n{stamp}\n{}",
            queued.step().describe("TL-080")
        );
        assert!(!store.authorize(&queued, &detail, NOW)?);
        store.decide(queued.run.id, true)?;
        let approved = store.next_work()?.unwrap();
        assert!(!store.authorize(&approved, &format!("{detail} \n"), NOW)?);
        let failed = store.automations()?.runs.remove(0);
        assert_eq!(failed.status, "failed");
        assert!(failed.detail.contains("操作内容已变化"));
        assert!(store.next_work()?.is_none());
        assert_eq!(
            &*d.writes.borrow(),
            &[
                (
                    vec!["set-value".into(), "@s03:e2".into(), "--stdin".into()],
                    Some("TL-080".into())
                ),
                (vec!["click".into(), "@s13:e3".into()], None),
            ]
        );
    }
    Ok(())
}
