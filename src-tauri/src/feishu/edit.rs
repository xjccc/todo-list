// Direct edits use the sheet's actual header row. Neither the model nor the
// user supplies physical cell addresses. Both delivery channels share this plan.
use super::{api, document};
use crate::{
    automation_plan::{Kind, Step, valid_label},
    storage::Result,
};
use serde::Serialize;
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize)]
pub(super) struct CellWrite {
    pub row: usize,
    pub col: usize,
    pub before: String,
    pub after: String,
}

pub(super) struct Changes {
    pub detail: String,
    pub writes: Vec<CellWrite>,
}

pub(super) fn validate_browser_url(url: &str) -> Result<()> {
    document::validate_url(url)
}

fn literal(value: &str, limit: usize) -> bool {
    valid_label(value, limit) && !value.contains("}}")
        && !value.chars().any(|c| matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2060}'..='\u{206f}'))
}

fn cell_value(value: &str) -> bool {
    literal(value, 1000)
        && !value.starts_with([
            '=', '+', '-', '@', '"', '\'', '＝', '＋', '－', '＠', '＂', '＇', '﹦', '﹢', '﹣',
            '﹫',
        ])
}

pub(crate) fn validate(step: &Step) -> Result<()> {
    if !step.kind.is_feishu_edit()
        || !step.confirm
        || step.source.is_some()
        || step.source_ids.is_some()
        || [
            &step.material,
            &step.project_id,
            &step.type_id,
            &step.assignee,
            &step.pipeline_id,
            &step.repo,
            &step.tag,
        ]
        .iter()
        .any(|s| !s.is_empty())
    {
        return Err("飞书表格修改需要单独确认，不能附带其他参数".into());
    }
    if step.via.is_some() || step.url.contains(".feishu.cn/docx/") {
        validate_browser_url(&step.url)?;
    } else {
        api::address(&step.url)?;
    }
    if !step.app.is_empty() && !literal(&step.app, 80) {
        return Err("请填写文档内标题或工作表名原文，最多 80 字".into());
    }
    if step.field.len() > 512 || step.text.chars().count() > 2000 {
        return Err("列名合计最多 512 字节，内容合计最多 2000 字".into());
    }
    let mut seen = HashSet::new();
    if step
        .field
        .split('|')
        .any(|name| !literal(name, 80) || !seen.insert(name))
        || seen.len() > 12
    {
        return Err("请指定 1 至 12 个不同的列名，每项最多 80 字".into());
    }
    if step.kind == Kind::FeishuAddRow {
        if !step.target.is_empty()
            || step.text.split('|').count() != seen.len()
            || !step.text.split('|').all(cell_value)
        {
            return Err("新增记录的列名与纯文本值需一一对应，请勿指定已有行或填写公式".into());
        }
    } else if !literal(&step.target, 200) || seen.len() != 1 || !cell_value(&step.text) {
        return Err("请填写查找内容、要修改的列名和 1 至 1000 字的纯文本，不支持公式或变量".into());
    }
    Ok(())
}

pub(super) fn plan(step: &Step, cells: &[Vec<String>]) -> Result<Changes> {
    validate(step)?;
    let head = cells.first().ok_or("未读到表头")?;
    if !(2..=5000).contains(&cells.len())
        || !(1..=64).contains(&head.len())
        || cells.iter().any(|r| r.len() != head.len())
    {
        return Err("请核对表格范围，需要完整表头和数据行，最多 5000 行、64 列".into());
    }
    let start = usize::from(head[0].is_empty());
    let mut names = HashSet::new();
    if head[start..]
        .iter()
        .any(|name| !literal(name, 80) || !names.insert(name))
        || cells[1..].iter().any(|row| row[start..] == head[start..])
    {
        return Err("表头不完整、列名重复或表中还有其他表头，未写入".into());
    }
    let column = |name: &str| {
        head.iter()
            .position(|v| v == name)
            .ok_or_else(|| format!("未找到「{name}」列，请使用原表列名"))
    };
    let (row, values, action) = if step.kind == Kind::FeishuAddRow {
        if start != 0 {
            return Err("表格包含无标题的分区列，请使用分区填表并指定分区".into());
        }
        let fields = step
            .field
            .split('|')
            .zip(step.text.split('|'))
            .map(|(key, value)| Ok((column(key)?, value.to_owned())))
            .collect::<Result<Vec<_>>>()?;
        let (key, value) = &fields[0];
        let mut existing = cells
            .iter()
            .enumerate()
            .skip(1)
            .filter(|(_, r)| r[*key].trim() == value);
        let row = if let Some((index, record)) = existing.next() {
            if existing.next().is_some() || !fields.iter().all(|(col, text)| &record[*col] == text)
            {
                return Err(format!(
                    "「{}」中已有「{}」，请核对原记录，未新增",
                    head[*key], value
                ));
            }
            index
        } else {
            // Never fill a spacer between existing records or create new physical rows.
            let next = cells
                .iter()
                .rposition(|r| r.iter().any(|v| !v.is_empty()))
                .unwrap_or(0)
                + 1;
            if next >= cells.len() {
                return Err("最后一条记录下方没有空行，请先在原表留出空间".into());
            }
            next
        };
        (row, fields, "新增记录".to_owned())
    } else {
        let col = column(&step.field)?;
        let mut matches = cells
            .iter()
            .enumerate()
            .skip(1)
            // Select rows, not individual hits. Two equal cells in one row
            // still identify the same record. Preserve case and whitespace.
            .filter_map(|(index, row)| {
                let offset = row[start..]
                    .iter()
                    .position(|value| value == &step.target)?;
                Some((index, row, start + offset))
            });
        let (index, record, matched_col) = matches
            .next()
            .ok_or("没有单元格与查找内容完整匹配，请核对原文和大小写")?;
        if matches.next().is_some() {
            return Err("匹配到多行，请改用能唯一定位该行的编号或文字，未写入".into());
        }
        let old = &record[col];
        if !old.is_empty() && !cell_value(old) {
            return Err("原单元格非可核对的普通文本，未写入".into());
        }
        let append = step.kind == Kind::FeishuAppendCell;
        let next = if !append {
            step.text.clone()
        } else if old.ends_with(&step.text) {
            old.clone()
        } else {
            format!("{old}{}", step.text)
        };
        if !cell_value(&next) {
            return Err("追加后单格内容超过 1000 字或含不支持的字符".into());
        }
        let verb = if append { "追加" } else { "替换" };
        (
            index,
            vec![(col, next)],
            format!(
                "「{}」列完整匹配「{}」 · {verb}",
                head[matched_col], step.target
            ),
        )
    };
    let mut detail = format!("{action} · 第 {} 行", row + 1);
    let mut writes = Vec::new();
    for (col, after) in values {
        let before = &cells[row][col];
        detail.push_str(&format!("\n「{}」：{before:?} → {after:?}", head[col]));
        if before != &after {
            writes.push(CellWrite {
                row,
                col,
                before: before.clone(),
                after,
            });
        }
    }
    if writes.is_empty() {
        detail.push_str("\n已包含相同内容，将跳过写入");
    }
    Ok(Changes { detail, writes })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn step(kind: &str, target: &str, field: &str, text: &str) -> Step {
        serde_json::from_value(
            json!({"kind":kind,"target":target,"field":field,"text":text,
            "url":"https://team.feishu.cn/wiki/demo","confirm":true,"via":"chrome"}),
        )
        .unwrap()
    }

    fn sheet() -> Vec<Vec<String>> {
        [
            ["进度", "编号", "负责人"],
            ["待处理", "X1", "张三"],
            ["", "", ""],
            ["开发中", "X3", "张三"],
            ["", "", ""],
        ]
        .map(|row| row.map(String::from).to_vec())
        .to_vec()
    }

    #[test]
    fn edits_find_unique_rows_and_match_the_actual_column_order() {
        let mut cells = sheet();
        let mut set = step("feishuSetCell", "张三", "进度", "已完成");
        assert!(plan(&set, &cells).is_err());
        set.target = "X".into();
        assert!(plan(&set, &cells).is_err());
        set.target = "X3".into();
        let changes = plan(&set, &cells).unwrap();
        let [w] = &changes.writes[..] else {
            panic!("expected one edit")
        };
        assert_eq!((w.row, w.col), (3, 0));
        assert_eq!((w.before.as_str(), w.after.as_str()), ("开发中", "已完成"));
        assert!(changes.detail.contains("第 4 行"));
        assert!(changes.detail.contains("开发中") && changes.detail.contains("已完成"));
        assert_eq!(cells, sheet());
        cells[w.row][w.col] = w.after.clone();
        assert!(plan(&set, &cells).unwrap().writes.is_empty());
        let append = step("feishuAppendCell", "X3", "进度", "，已核对");
        let added = plan(&append, &cells).unwrap();
        assert_eq!(added.writes[0].after, "已完成，已核对");
        cells[3][0] = "已完成，已核对".into();
        assert!(plan(&append, &cells).unwrap().writes.is_empty());
        cells[3][0] = "长".repeat(999);
        assert!(plan(&append, &cells).is_err());
        cells[3][0] = "=1+1".into();
        assert!(plan(&set, &cells).is_err());
        cells[0][1] = "进度".into();
        assert!(plan(&set, &cells).is_err());
    }

    #[test]
    fn exact_lookup_uses_one_whole_cell_in_any_data_column() {
        let url = "https://team.feishu.cn/wiki/demo";
        let mut cells = [
            ["状态", "项目", "编号"],
            ["待处理", "订单导出优化", "A-1020"],
            ["待处理", "订单导出", "A-102"],
            ["待处理", "订单 导出", "a-102"],
            ["待处理", "订单  导出", " A-102 "],
        ]
        .map(|r| r.map(String::from).to_vec())
        .to_vec();
        for (value, expected, column) in [
            ("A-102", 2, "编号"),
            ("a-102", 3, "编号"),
            ("订单导出", 2, "项目"),
            ("订单 导出", 3, "项目"),
            ("订单  导出", 4, "项目"),
        ] {
            let prompt = format!("{url} 查找内容「{value}」，完整匹配，把「状态」改为「已完成」");
            let draft = crate::automation_language::parse(&prompt).unwrap();
            let action = &draft.steps[0];
            assert_eq!(action.target, value);
            assert!(action.app.is_empty());
            let changes = plan(action, &cells).unwrap();
            assert_eq!(changes.writes.len(), 1);
            assert_eq!(
                (changes.writes[0].row, changes.writes[0].col),
                (expected, 0)
            );
            assert!(
                changes
                    .detail
                    .contains(&format!("「{column}」列完整匹配「{value}」"))
            );
        }
        for bad in ["A-10", "订单", "编号", "A-102 订单导出", "待处理"] {
            assert!(plan(&step("feishuSetCell", bad, "状态", "已完成"), &cells).is_err());
        }
        let request = step("feishuAppendCell", "A-102", "状态", "，已确认");
        cells[2][1] = "A-102".into();
        assert_eq!(plan(&request, &cells).unwrap().writes.len(), 1);
        cells[3][1] = "A-102".into();
        assert!(plan(&request, &cells).is_err());
    }

    #[test]
    fn insertion_uses_a_trailing_empty_row_and_never_updates_a_duplicate() {
        let mut cells = sheet();
        let add = step("feishuAddRow", "", "编号|负责人", "X4|新同事");
        let changes = plan(&add, &cells).unwrap();
        assert_eq!(changes.writes.len(), 2);
        for (i, w) in changes.writes.iter().enumerate() {
            assert_eq!((w.row, w.col), (4, i + 1));
            assert!(w.before.is_empty());
            cells[w.row][w.col] = w.after.clone();
        }
        assert!(plan(&add, &cells).unwrap().writes.is_empty());
        cells[4][2] = "已改名".into();
        assert!(plan(&add, &cells).is_err());
        cells[4][1] = "其他".into();
        assert!(plan(&add, &cells).is_err());
        cells[4].pop();
        assert!(plan(&add, &cells).is_err());
    }

    #[test]
    fn direct_edit_rejects_unknown_targets_hidden_parameters_and_unsafe_values() {
        let base = step("feishuSetCell", "X3", "进度", "已完成");
        for (key, value) in [
            ("confirm", json!(false)),
            ("field", json!("状态|状态")),
            ("target", json!("")),
            ("text", json!("{{待办.标题}}")),
            ("text", json!("＝A1")),
            ("text", json!("\u{2060}=A1")),
            ("text", json!("一\n二")),
            ("text", json!("字".repeat(1001))),
            ("projectId", json!("hidden")),
            ("material", json!("hidden")),
            ("url", json!("https://team.feishu.cn/wiki/doc?redirect=x")),
            (
                "url",
                json!("https://bad.example/https://team.feishu.cn/wiki/demo"),
            ),
            ("url", json!("https://team.feishu.cn/sheets/demo")),
        ] {
            let mut input = serde_json::to_value(&base).unwrap();
            input[key] = value;
            assert!(
                serde_json::from_value::<Step>(input)
                    .unwrap()
                    .validate()
                    .is_err(),
                "{key}"
            );
        }
        for (keys, values) in [
            ("编号|编号", "1|2"),
            ("姓名|状态", "甲"),
            ("编号", ""),
            ("编号|值", "X1|+0"),
        ] {
            assert!(step("feishuAddRow", "", keys, values).validate().is_err());
        }
    }
}
