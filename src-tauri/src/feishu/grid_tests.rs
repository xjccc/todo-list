use super::*;
use std::cell::Cell;

fn plan() -> Preview {
    let request = super::super::from_rows(
        "https://example.feishu.cn/wiki/weekly",
        "报告",
        "成员",
        "项目|日期\n当前|计划",
        r#"[["当前","甲","2026-12-27"],["当前","乙",""],["计划","丙",""]]"#,
    )
    .unwrap();
    let before: Snapshot = serde_json::from_value(json!({
        "title":"报告", "mode":"paste", "stamp":"original", "anchor":"table",
        "cells":[["","项目","日期"],["当前","",""],["","",""],["计划","",""]],
        "writable": [[false,false,false],[false,true,true],[false,true,true],[false,true,true]]
    }))
    .unwrap();
    let (writes, _) = Sheet::page_plan(&request, &before.cells).unwrap();
    let tab = Tab {
        url: request.url.clone(),
        id: "100/2/3".into(),
    };
    Preview {
        detail: String::new(),
        before,
        request,
        writes,
        tab,
        desktop: None,
    }
}

#[test]
fn each_section_is_verified_before_the_next_and_uncertain_delivery_is_never_repeated() {
    for mode in ["lost", "partial", "moved", "revoked", "ok"] {
        let plan = plan();
        let pasted = Cell::new(0);
        let reads = Cell::new(0);
        let driver = |input: Value| -> Result<Reply> {
            assert_eq!(input["tab"], "100/2/3");
            let result = if input["op"] == "select" {
                let code = input["code"].as_str().unwrap();
                let payload: Value = serde_json::from_str(
                    code.strip_prefix(&format!("({PAGE})("))
                        .unwrap()
                        .strip_suffix(')')
                        .unwrap(),
                )
                .unwrap();
                let start = if pasted.get() == 0 { 1 } else { 3 };
                assert_eq!(payload["select"], start);
                if let Some(batch) = payload["batch"].as_array() {
                    assert_eq!(batch.len(), if start == 1 { 2 } else { 1 });
                    if start == 3 {
                        assert!(reads.get() >= 2);
                    }
                    pasted.set(pasted.get() + 1);
                    if mode == "lost" {
                        return Err("lost".into());
                    }
                }
                json!({"selected":start})
            } else {
                assert_eq!(input["op"], "read");
                reads.set(reads.get() + 1);
                let mut snap = json!(plan.before);
                snap["stamp"] = json!(pasted.get().to_string());
                snap["cells"][1] = json!(["当前", "甲", "2026/12/27"]);
                if mode != "partial" {
                    snap["cells"][2] = json!(["", "乙", ""]);
                }
                if mode == "moved" {
                    snap["anchor"] = json!("other");
                }
                if pasted.get() == 2 {
                    snap["cells"][3] = json!(["计划", "丙", ""]);
                }
                snap
            };
            Ok(Reply {
                tab: "100/2/3".into(),
                opened: false,
                result: Some(result.to_string()),
                error: None,
            })
        };
        let outcome = grid_delivery::paste(&driver, &plan, || {
            if mode == "revoked" && pasted.get() > 0 {
                return Err("revoked".into());
            }
            Ok(())
        });
        assert_eq!(outcome.is_ok(), mode == "ok", "{mode} {outcome:?}");
        assert_eq!(pasted.get(), if mode == "ok" { 2 } else { 1 });
    }
}
