//! Section-relative rows, matched by column name. Preview is read-only. The
//! confirmed operation uses the sheet's own copy formats to validate the
//! actual range, then opens and verifies each individual text editor.
use super::{CHANGED, Driver, Request, Result, Tab, fingerprint, invoke, send};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{thread, time::Duration};

#[path = "canvas_copy.rs"]
mod canvas_copy;
#[path = "canvas_table.rs"]
mod canvas_table;
use canvas_table::{CellFormat, Table};

const PAGE: &str = include_str!("canvas_page.js");
const INVALID: &str = "无法核对画布，请在 Chrome 选中周报，完整显示目标表格并退出编辑";
const UNKNOWN: &str = "飞书可能已部分填写，未重试。请核对原表";
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Surface {
    anchor: String,
    width: u32,
    height: u32,
}

pub(crate) struct Plan {
    pub(crate) detail: String,
    request: Request,
    tab: Tab,
    surface: Surface,
    pid: u32,
}

fn page(driver: Driver, tab: &Tab, request: &Request, action: &str, args: Value) -> Result<Value> {
    let mut payload = tab.payload(request);
    payload["action"] = json!(action);
    for key in [
        "anchor", "text", "box", "jobs", "marker", "context", "format",
    ] {
        if let Some(value) = args.get(key) {
            payload[key] = value.clone();
        }
    }
    let op = match action {
        "inspect" => "grid",
        "focus" => "sheetFocus",
        "verify" => "sheetCopy",
        _ => "sheetSelect",
    };
    let code = format!("({PAGE})({payload})");
    let mut job = json!({"op":op,"tab":tab.id,"url":tab.url,"code":code});
    if action == "verify" {
        job["generation"] = args["generation"].clone();
    }
    let reply = send(driver, job)?;
    if reply.opened || reply.tab != tab.id {
        return Err(CHANGED.into());
    }
    serde_json::from_str(&reply.result.ok_or(INVALID)?).map_err(|_| INVALID.into())
}

pub(super) fn prepare(driver: Driver, request: Request, tab: Tab) -> Result<Plan> {
    let surface: Surface =
        serde_json::from_value(page(driver, &tab, &request, "inspect", json!({}))?)
            .map_err(|_| INVALID)?;
    if surface.anchor.is_empty()
        || surface.anchor.len() > 8192
        || !(140..=2200).contains(&surface.width)
        || !(90..=1400).contains(&surface.height)
    {
        return Err(INVALID.into());
    }
    let mut offsets = std::collections::HashMap::new();
    let mut lines = Vec::new();
    let mut count = 0;
    for row in &request.rows {
        let index = offsets.entry(&row[0]).or_insert(0usize);
        *index += 1;
        let mut fields = vec![];
        for (col, cell) in request.layout.headers.iter().zip(&row[1..]) {
            if cell.is_empty() {
                continue;
            }
            if cell.chars().count() > 80 || cell.starts_with(['"', '\'', '＂', '＇']) {
                return Err("画布仅支持每格 80 字以内的短文本".into());
            }
            fields.push(format!("{col} → {cell}"));
            count += 1;
        }
        lines.push(format!(
            "{} · 第 {} 行 · {}",
            row[0],
            index,
            fields.join("，")
        ));
    }
    if !(1..=40).contains(&count) {
        return Err("一次最多填写 40 个画布单元格".into());
    }
    let pid = tab
        .id
        .split('/')
        .next()
        .and_then(|p| p.parse::<u32>().ok())
        .filter(|p| *p > 0)
        .ok_or(INVALID)?;
    let digest = fingerprint(json!([tab, surface, request.rows, request.layout]));
    let detail = format!(
        "飞书画布 · 确认后激活 Chrome，复制整张表核对，按列名和分区内行号逐格填写。仅写空格，相同值跳过，已有不同内容时停止。请勿切窗或操作剪贴板。\n表格会进入系统剪贴板，可能保留在历史中。待办会尝试恢复原内容。\n{}\n{} → {}\n{}\n核对标识 {digest}",
        tab.url,
        request.title,
        request.heading,
        lines.join("\n")
    );
    Ok(Plan {
        detail,
        request,
        tab,
        surface,
        pid,
    })
}

fn cell_box(table: &Table, row: usize, col: usize) -> [u32; 4] {
    [
        24 + table.widths[..col].iter().sum::<u32>(),
        24 + table.heights[..row].iter().sum::<u32>(),
        table.widths[col],
        table.heights[row],
    ]
}

fn format_tag(format: &CellFormat) -> &'static str {
    match format {
        CellFormat::Text => "text",
        CellFormat::Date => "date",
        CellFormat::Dropdown(_) => "dropdown",
    }
}

fn same_value(format: &CellFormat, desired: &str, actual: &str) -> bool {
    desired == actual
        || (matches!(format, CellFormat::Date)
            && crate::feishu::grid::date(desired)
                .is_some_and(|v| crate::feishu::grid::date(actual) == Some(v)))
}

fn section_start(cells: &[Vec<String>], row: usize) -> Result<usize> {
    (1..=row)
        .rev()
        .find(|&i| !cells[i][0].is_empty())
        .ok_or_else(|| INVALID.to_string())
}

// Never shift an approved value into the next available row. If a previous
// run stopped, only identical values in the same keyed row may be retained.
fn changes(request: &Request, table: &Table) -> Result<Vec<(usize, usize, String)>> {
    let head = table.cells.first().ok_or(INVALID)?;
    let columns = canvas_table::columns(head, &request.layout.headers).ok_or(INVALID)?;
    let key = columns[0];
    let mut changes = vec![];
    let mut offsets = std::collections::HashMap::new();
    for desired in &request.rows {
        if columns
            .iter()
            .zip(&desired[1..])
            .all(|(&col, value)| head[col] == *value)
        {
            return Err("拟填写内容与表头重复，未填写".into());
        }
        let start = table
            .cells
            .iter()
            .position(|r| r[0] == desired[0])
            .ok_or(INVALID)?;
        let offset = offsets.entry(&desired[0]).or_insert(0usize);
        let index = start + *offset;
        *offset += 1;
        let existing = table
            .cells
            .get(index)
            .filter(|_| section_start(&table.cells, index) == Ok(start))
            .ok_or_else(|| format!("「{}」分区行数不足，未填写", desired[0]))?;
        if !table.writable[index][key] {
            return Err("项目名称列必须是普通文本列".into());
        }
        let day = crate::feishu::grid::date(&desired[1]);
        if table.cells[start..]
            .iter()
            .enumerate()
            .take_while(|(position, r)| *position == 0 || r[0].is_empty())
            .filter(|(position, _)| start + position != index)
            .any(|(_, r)| {
                r[key].trim() == desired[1]
                    || day.is_some_and(|d| crate::feishu::grid::date(&r[key]) == Some(d))
            })
            || (existing[key].is_empty() && existing[1..].iter().any(|s| !s.is_empty()))
        {
            return Err("分区已有相同项目或目标行不为空，未填写".into());
        }
        // Keep rule order so a partial run always writes the project key first.
        for (&col, value) in columns.iter().zip(&desired[1..]) {
            let format = &table.formats[index][col];
            let valid = match format {
                CellFormat::Text => table.writable[index][col],
                CellFormat::Dropdown(options) => options.contains(value),
                CellFormat::Date => {
                    crate::feishu::grid::date(value).is_some_and(|day| day.to_string() == *value)
                }
            };
            if !value.is_empty() && !valid {
                return Err(format!(
                    "第 {} 行「{}」的值与单元格格式不符，未填写",
                    index + 1,
                    head[col]
                ));
            }
            if same_value(format, value, &existing[col]) {
                continue;
            }
            if !existing[col].is_empty() {
                return Err(format!("第 {} 行已有不同内容，未填写", index + 1));
            }
            changes.push((index, col, value.clone()));
        }
    }
    // Complete text keys and descriptions before the optional typed cells.
    changes.sort_by_key(|(r, c, _)| match table.formats[*r][*c] {
        CellFormat::Text => 0,
        CellFormat::Date => 1,
        CellFormat::Dropdown(_) => 2,
    });
    Ok(changes)
}

impl Plan {
    fn step(&self, action: &str, mut extra: Value, active: &impl Fn() -> Result<()>) -> Result<()> {
        active()?;
        extra["anchor"] = json!(self.surface.anchor);
        if page(&invoke, &self.tab, &self.request, action, extra)? != json!({"ok":true}) {
            return Err(format!("画布操作 {action} 无法核对选区或编辑器"));
        }
        Ok(())
    }

    fn read(&self, active: &impl Fn() -> Result<()>) -> Result<Table> {
        self.step("range", json!({}), active)?;
        thread::sleep(Duration::from_millis(180));
        let (tsv, html) = canvas_copy::copy(self.pid, |marker, generation| {
            self.step(
                "verify",
                json!({"marker":marker,"generation":generation}),
                active,
            )
        })?;
        self.step("check", json!({}), active)?;
        let layout = &self.request.layout;
        let table = canvas_table::parse(&tsv, &html, &layout.headers, &layout.sections)?;
        if table.widths.iter().sum::<u32>() + 29 != self.surface.width
            || table.heights.iter().sum::<u32>() + 29 != self.surface.height
        {
            return Err(INVALID.into());
        }
        Ok(table)
    }

    pub(crate) fn apply(&self, active: impl Fn() -> Result<()>) -> Result<String> {
        active()?;
        self.step("focus", json!({}), &active)?;
        thread::sleep(Duration::from_millis(350));
        self.step("prime", json!({}), &active)?;
        thread::sleep(Duration::from_millis(250));
        let mut expected = self.read(&active)?;
        let writes = changes(&self.request, &expected)?;
        if writes.is_empty() {
            return Ok("飞书画布已显示全部相同内容，未重复填写".into());
        }
        let project = expected.cells[0]
            .iter()
            .position(|header| header == &self.request.layout.headers[0])
            .ok_or(INVALID)?;
        let jobs: Vec<_> = writes
            .iter()
            .map(|(row, col, text)| -> Result<Value> {
                let section = section_start(&expected.cells, *row)?;
                let mut labels = cell_box(&expected, section, 0);
                labels[3] = expected.heights[section..=*row].iter().sum();
                // Always recheck the header, section and project at their physical
                // locations, even when the user rearranges the data columns.
                let context = [
                    [24, 24, self.surface.width - 29, expected.heights[0]],
                    labels,
                    cell_box(&expected, *row, project),
                ];
                Ok(
                    json!({"box":cell_box(&expected,*row,*col),"context":context,"text":text,
                    "format":format_tag(&expected.formats[*row][*col])}),
                )
            })
            .collect::<Result<_>>()?;
        self.step("preflight", json!({"jobs":jobs}), &active)?;
        for (i, (row, col, text)) in writes.iter().enumerate() {
            let address = format!("{}{}", (b'A' + *col as u8) as char, row + 1);
            let args = &jobs[i];
            let attempt = || -> Result<Table> {
                self.step("edit", args.clone(), &active)?;
                thread::sleep(Duration::from_millis(200));
                self.step("empty", args.clone(), &active)?;
                thread::sleep(Duration::from_millis(220));
                self.step("paste", args.clone(), &active)?;
                thread::sleep(Duration::from_millis(450));
                self.read(&active)
            };
            let actual = attempt()
                .map_err(|reason| format!("{UNKNOWN}（第 {} 格 {address}，{reason}）", i + 1))?;
            let value = actual
                .cells
                .get(*row)
                .and_then(|r| r.get(*col))
                .ok_or_else(|| format!("{UNKNOWN}（{address} 表格结构已变化）"))?;
            if !same_value(&expected.formats[*row][*col], text, value) {
                return Err(format!("{UNKNOWN}（{address} 值与预期不一致）"));
            }
            expected.cells[*row][*col] = value.clone();
            if actual != expected {
                return Err(format!("{UNKNOWN}（{address} 回读与预期不一致）"));
            }
        }
        thread::sleep(Duration::from_millis(650));
        if self
            .read(&active)
            .map_err(|e| format!("{UNKNOWN}（最终核对：{e}）"))?
            != expected
        {
            return Err(UNKNOWN.into());
        }
        Ok(format!(
            "Chrome 已逐格填写并回读核对 {} 个单元格，请在飞书核实保存状态",
            writes.len()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::feishu::from_rows;

    fn template() -> (Request, Table) {
        let request = from_rows(
            "https://example.feishu.cn/wiki/demo",
            "本周报告",
            "成员",
            "项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划",
            r#"[["本周工作","示例甲","","接口联调",""],["下周计划","示例乙","","验证修复",""]]"#,
        )
        .unwrap();
        let mut cells = vec![vec![String::new(); 5]; 11];
        cells[0][1..].clone_from_slice(&request.layout.headers);
        cells[1][0] = "本周工作".into();
        cells[7][0] = "下周计划".into();
        let table = Table {
            cells,
            formats: vec![vec![CellFormat::Text; 5]; 11],
            widths: vec![72, 143, 105, 256, 147],
            heights: vec![27; 11],
            writable: vec![vec![false, true, false, true, false]; 11],
            structure: "grid".into(),
        };
        (request, table)
    }

    fn reordered() -> (Request, Table) {
        let (request, mut table) = template();
        table.cells[0][1..].clone_from_slice(
            &["工作内容/计划", "任务完成时间", "项目阶段", "项目名称"].map(String::from),
        );
        table.writable[1..].fill(vec![false, true, false, false, true]);
        (request, table)
    }

    #[test]
    fn named_sections_preserve_empty_columns_and_skip_exact_matches() {
        let (r, mut t) = template();
        let jobs = changes(&r, &t).unwrap();
        assert_eq!(
            jobs,
            vec![
                (1, 1, "示例甲".into()),
                (1, 3, "接口联调".into()),
                (7, 1, "示例乙".into()),
                (7, 3, "验证修复".into())
            ]
        );
        assert_eq!(cell_box(&t, 1, 1), [96, 51, 143, 27]);
        assert_eq!(cell_box(&t, 7, 3), [344, 213, 256, 27]);
        for (i, (row, col, value)) in jobs.iter().enumerate() {
            t.cells[*row][*col] = value.clone();
            assert_eq!(changes(&r, &t).unwrap(), jobs[i + 1..]);
        }
    }

    #[test]
    fn reordered_jobs_write_the_key_first_and_resume_in_the_same_section() {
        let (r, mut t) = reordered();
        // A key in another section, or the same text outside the key column,
        // must not be mistaken for an existing project in this section.
        t.cells[2][4] = "示例乙".into();
        t.cells[8][1] = "示例乙".into();
        let jobs = changes(&r, &t).unwrap();
        assert_eq!(
            jobs,
            vec![
                (1, 4, "示例甲".into()),
                (1, 1, "接口联调".into()),
                (7, 4, "示例乙".into()),
                (7, 1, "验证修复".into()),
            ]
        );
        assert_eq!(cell_box(&t, 1, 4), [600, 51, 147, 27]);
        assert_eq!(cell_box(&t, 7, 1), [96, 213, 143, 27]);
        for (i, (row, col, value)) in jobs.iter().enumerate() {
            t.cells[*row][*col] = value.clone();
            assert_eq!(changes(&r, &t).unwrap(), jobs[i + 1..]);
        }
    }

    #[test]
    fn reordered_columns_protect_existing_values_and_non_text_cells() {
        for (row, col, value) in [
            (1, 1, "接口联调"),
            (1, 4, "其他"),
            (2, 4, "示例甲"),
            (7, 2, "2026/12/31"),
            (8, 4, "示例乙"),
        ] {
            let (r, mut t) = reordered();
            t.cells[row][col] = value.into();
            assert!(changes(&r, &t).is_err());
        }
        for (field, value) in [(2, "进行中"), (4, "2026/12/31")] {
            let (mut r, t) = reordered();
            r.rows[1][field] = value.into();
            assert!(changes(&r, &t).is_err());
        }
        let (r, mut t) = reordered();
        t.writable[7][1] = false;
        assert!(changes(&r, &t).is_err());
    }

    #[test]
    fn preview_numbers_rows_in_each_section_before_copying() {
        let (mut r, _) = template();
        r.rows[1][0] = "本周工作".into();
        let tab = Tab {
            url: r.url.clone(),
            id: "12/23/34".into(),
        };
        let driver = |input: Value| {
            assert_eq!(input["op"], "grid");
            Ok(crate::browser::chrome::Reply {
                tab: "12/23/34".into(),
                result: Some(json!({"anchor":"sheet","width":752,"height":326}).to_string()),
                opened: false,
                error: None,
            })
        };
        let plan = prepare(&driver, r, tab).unwrap();
        assert!(
            plan.detail
                .contains("本周工作 · 第 2 行 · 项目名称 → 示例乙")
        );
    }

    #[test]
    fn reject_entire_plan_on_collision_misalignment_or_validation() {
        for (row, col, value) in [
            (1, 1, "其他"),
            (1, 2, "处理中"),
            (1, 3, "接口联调"),
            (2, 1, "示例甲"),
            (7, 3, "其他"),
            (9, 1, "示例乙"),
        ] {
            let (r, mut t) = template();
            t.cells[row][col] = value.into();
            assert!(changes(&r, &t).is_err());
        }
        let (r, mut t) = template();
        t.writable[7][3] = false;
        assert!(changes(&r, &t).is_err());
    }
    #[test]
    fn date_equivalent_keys_in_other_rows_are_collisions() {
        for ((mut r, mut t), key) in [(template(), 1), (reordered(), 4)] {
            r.rows[0][1] = "2026-12-31".into();
            t.cells[2][key] = "2026/12/31".into();
            assert!(changes(&r, &t).is_err());
        }
    }
    #[test]
    fn header_shaped_batch_is_rejected_before_first_edit() {
        for (mut r, mut t) in [template(), reordered()] {
            t.writable[7][1..].fill(true);
            r.rows[1][1..].clone_from_slice(&r.layout.headers);
            assert_eq!(changes(&r, &t).unwrap_err(), "拟填写内容与表头重复，未填写");
        }
    }
    #[test]
    fn multiple_rows_validate_capacity_and_types_before_the_first_write() {
        let (mut r, mut table) = template();
        for i in 1..=10 {
            table.formats[i][2] = CellFormat::Dropdown(vec!["待测试".into()]);
            table.formats[i][4] = CellFormat::Date;
        }
        r.rows[0][2] = "待测试".into();
        r.rows[0][4] = "2026-12-30".into();
        r.rows.push(
            ["本周工作", "第三项", "", "事项", ""]
                .map(String::from)
                .to_vec(),
        );
        let jobs = changes(&r, &table).unwrap();
        assert_eq!(jobs.len(), 8);
        assert_eq!(jobs[4].0, 2);
        assert_eq!(section_start(&table.cells, 2).unwrap(), 1);
        assert_eq!(section_start(&table.cells, 8).unwrap(), 7);
        for (i, (row, col, text)) in jobs.iter().enumerate() {
            table.cells[*row][*col] = if *col == 4 {
                text.replace('-', "/")
            } else {
                text.clone()
            };
            assert_eq!(changes(&r, &table).unwrap(), jobs[i + 1..]);
        }
        r.rows[1][2] = "其他".into();
        assert!(changes(&r, &table).is_err());
        r.rows[1][2].clear();
        r.rows[1][4] = "2026-02-31".into();
        assert!(changes(&r, &table).is_err());
        r.rows[1][4].clear();
        for i in 3..=7 {
            r.rows.push(vec![
                "本周工作".into(),
                format!("项目{i}"),
                "".into(),
                "".into(),
                "".into(),
            ]);
        }
        assert!(changes(&r, &table).unwrap_err().contains("行数不足"));
    }
    #[test]
    fn existing_values_still_have_to_match_the_approved_format() {
        let (mut r, mut t) = template();
        t.formats[1][2] = CellFormat::Dropdown(vec!["待测试".into()]);
        t.formats[1][4] = CellFormat::Date;
        t.cells[1][1] = r.rows[0][1].clone();
        for (col, value) in [(2, "失效选项"), (4, "2027-02-29"), (4, "2027/01/03")] {
            r.rows[0][col] = value.to_string();
            t.cells[1][col] = value.to_string();
            assert!(changes(&r, &t).is_err());
            r.rows[0][col].clear();
            t.cells[1][col].clear();
        }
        r.rows[0][4] = "2027-01-03".into();
        t.cells[1][4] = "2027/01/03".into();
        assert!(changes(&r, &t).unwrap().iter().all(|(_, col, _)| *col != 4));
    }
}
