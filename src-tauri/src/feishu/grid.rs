use super::{
    Request,
    api::{self, Api, Target},
    clean,
};
use crate::storage::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use time::{Date, Month};

#[derive(Serialize)]
pub(super) struct Layout {
    pub headers: Vec<String>,
    pub sections: Vec<String>,
}

impl Layout {
    pub fn parse(text: &str) -> Result<Self> {
        if text.lines().count() != 2 || text.matches('\n').count() != 1 {
            return Err("请分两行填写列名和分区名".into());
        }
        fn names(line: &str, limit: usize) -> Result<Vec<String>> {
            let names = line.split('|').map(str::trim).collect::<Vec<_>>();
            let mut seen = HashSet::new();
            if names.len() > limit || names.iter().any(|s| !clean(s, 40) || !seen.insert(*s)) {
                return Err(
                    "请用 | 分隔唯一的列名或分区名，每项最多 40 字，最多 12 列、8 个分区".into(),
                );
            }
            Ok(names.into_iter().map(String::from).collect())
        }
        let (headers, sections) = text.split_once('\n').ok_or("请分两行填写列名和分区名")?;
        Ok(Self {
            headers: names(headers, 12)?,
            sections: names(sections, 8)?,
        })
    }

    pub fn parse_rows(&self, rows: &str) -> Result<Vec<Vec<String>>> {
        if rows.len() > 64 * 1024 {
            return Err("飞书填写内容过长".into());
        }
        let parsed: Vec<Vec<String>> = serde_json::from_str(rows)
            .map_err(|_| "请提供二维 JSON 字符串数组，每行依次为分区名和各列值")?;
        let mut keys = HashSet::new();
        if !(1..=50).contains(&parsed.len()) {
            return Err("需要 1 至 50 行待填写内容".into());
        }
        for row in &parsed {
            if row.len() != self.headers.len() + 1
                || !self.sections.contains(&row[0])
                || row[1].is_empty()
            {
                return Err("生成结果的分区、列数或首列项目名与目标表不匹配".into());
            }
            let key = date(&row[1]).map_or_else(|| row[1].clone(), |day| day.to_string());
            if !keys.insert((&row[0], key)) {
                return Err("相同分区内的首列项目名重复，请合并后再核对".into());
            }
            if row[1..].iter().any(|s| {
                !s.is_empty()
                    && (!clean(s, 1000)
                        || s.starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠']))
            }) {
                return Err("请使用不含公式、控制字符和首尾空格的纯文本，每格最多 1000 字".into());
            }
        }
        Ok(parsed)
    }
}

#[derive(Serialize)]
pub(super) struct Sheet {
    revision: u64,
    pub(super) cells: Vec<Vec<Value>>,
    lists: Vec<Dropdown>,
    merged: Vec<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Dropdown {
    #[serde(default)]
    ranges: Vec<String>,
    data_validation_type: String,
    condition_values: Vec<String>,
    #[serde(default)]
    options: Value,
}

#[derive(Serialize)]
pub(super) struct Write {
    pub index: usize,
    pub cells: Vec<String>,
}

pub(super) fn column(mut index: usize) -> String {
    let mut result = String::new();
    loop {
        result.insert(0, (b'A' + (index % 26) as u8) as char);
        if index < 26 {
            return result;
        }
        index = index / 26 - 1;
    }
}

impl Write {
    pub fn append_ranges(&self, id: &str, out: &mut Vec<Value>) {
        // Skip optional empty values completely. No touching A, separators,
        // user formatting, or an empty date column.
        let row = self.index + 1;
        let mut offset = 0;
        while offset < self.cells.len() {
            if self.cells[offset].is_empty() {
                offset += 1;
                continue;
            }
            let start = offset;
            while offset < self.cells.len() && !self.cells[offset].is_empty() {
                offset += 1;
            }
            let range = format!("{id}!{}{row}:{}{row}", column(start + 1), column(offset));
            out.push(json!({"range":range,"values":[&self.cells[start..offset]]}));
        }
    }
}

pub(super) fn read(api: &impl Api, target: &Target, width: usize) -> Result<Sheet> {
    read_range(api, target, 1, width)
}

// In the original section-based layout A is a label, not a writable column.
// An ordinary table may instead have an editable field in A.
pub(super) fn read_range(
    api: &impl Api,
    target: &Target,
    first_data_col: usize,
    last_col: usize,
) -> Result<Sheet> {
    let base = format!("/open-apis/sheets/v2/spreadsheets/{}", target.book);
    let range = format!("{}!A1:{}{}", target.id, column(last_col), target.rows);
    let response = api.call(
        "GET",
        &format!("{base}/values/{range}"),
        json!({"valueRenderOption":"Formula"}),
    )?;
    let payload = &response["valueRange"];
    let revision = response["revision"]
        .as_u64()
        .ok_or("缺少表格版本，无法核对")?;
    if response["spreadsheetToken"] != target.book
        || payload["majorDimension"] != "ROWS"
        || payload["range"] != range
        || (!payload["revision"].is_null() && payload["revision"] != revision)
    {
        return Err("飞书表格范围、版本或下拉设置有变化，请重新核对".into());
    }
    let cells: Vec<Vec<Value>> = serde_json::from_value(payload["values"].clone())
        .map_err(|_| "飞书表格没有可读取的单元格")?;
    if cells.len() != target.rows || cells.iter().any(|r| r.len() != last_col + 1) {
        return Err("飞书返回的单元格不完整，无法核实空行".into());
    }
    let read_lists = |area: &str| -> Result<Vec<Dropdown>> {
        let lists = api.call(
            "GET",
            &format!("{base}/dataValidation"),
            json!({"range":area,"dataValidationType":"list"}),
        )?;
        if lists["spreadsheetToken"] != target.book
            || lists["sheetId"] != target.id
            || lists["revision"] != revision
        {
            return Err("飞书下拉设置与表格版本不符，请重新核对".into());
        }
        if lists["dataValidations"].is_null() {
            return Ok(vec![]);
        }
        serde_json::from_value(lists["dataValidations"].clone())
            .map_err(|_| "无法核实飞书下拉选项".into())
    };
    let mut lists = read_lists(&range)?;
    // The v2 response may omit ranges. Query each data column separately,
    // so an option list for one column never constrains its neighbours. If
    // there are several possible lists, only allow a value valid for all.
    if lists.iter().any(|l| l.ranges.is_empty()) {
        lists.clear();
        for pos in first_data_col..=last_col {
            let col = column(pos);
            let area = format!("{}!{col}1:{col}{}", target.id, target.rows);
            for mut list in read_lists(&area)? {
                if list.ranges.is_empty() {
                    list.ranges.push(area.clone());
                }
                lists.push(list);
            }
        }
    }
    for list in &mut lists {
        list.ranges.sort_unstable();
    }
    lists.sort_unstable_by(|a, b| a.ranges.cmp(&b.ranges));
    let mut merged = vec![false; target.rows];
    for m in &target.merges {
        if m.end_column_index > first_data_col && m.start_column_index <= last_col {
            merged[m.start_row_index..m.end_row_index].fill(true);
        }
    }
    Ok(Sheet {
        revision,
        cells,
        lists,
        merged,
    })
}

fn label(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return Some(text.to_owned());
    }
    let runs = value.as_array()?;
    let mut text = String::new();
    for run in runs {
        if run["type"] != "text" {
            return None;
        }
        text.push_str(run["text"].as_str()?);
    }
    Some(text)
}

fn blank(v: &Value) -> bool {
    v.is_null() || v == ""
}

pub(super) fn date(text: &str) -> Option<Date> {
    let normalized = text.trim_end_matches('日').replace(['/', '年', '月'], "-");
    let mut parts = normalized.split('-');
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if parts.next().is_some() || year.len() != 4 || month.len() > 2 || day.len() > 2 {
        return None;
    }
    Date::from_calendar_date(
        year.parse().ok()?,
        Month::try_from(month.parse::<u8>().ok()?).ok()?,
        day.parse().ok()?,
    )
    .ok()
}

pub(super) fn matches(cell: &Value, expected: &str) -> bool {
    if expected.is_empty() {
        return blank(cell);
    }
    let value = label(cell);
    if value.as_deref() == Some(expected) {
        return true;
    }
    date(expected).is_some_and(|day| matches_day(cell, value.as_deref(), day))
}

fn matches_day(cell: &Value, text: Option<&str>, day: Date) -> bool {
    // Sheets may turn date strings into whole-day serials since 1899-12-30.
    if let Some(serial) = cell.as_f64() {
        let epoch = Date::from_calendar_date(1899, Month::December, 30).unwrap();
        return serial == (day - epoch).whole_days() as f64;
    }
    text.and_then(date) == Some(day)
}

fn cell_address(s: &str) -> Option<(usize, usize)> {
    let len = s.bytes().take_while(u8::is_ascii_uppercase).count();
    if !(1..=3).contains(&len) {
        return None;
    }
    let col = s[..len]
        .bytes()
        .fold(0usize, |v, b| v * 26 + usize::from(b - b'A' + 1));
    let row = s[len..].parse::<usize>().ok()?;
    Some((col, row))
}

impl Dropdown {
    fn validate(&self, tab: &str, index: usize, offset: usize, values: &[String]) -> Result<()> {
        let err = "无法核实飞书下拉选项的适用范围";
        if self.data_validation_type != "list" || self.ranges.is_empty() {
            return Err(err.into());
        }
        for range in &self.ranges {
            let (id, cells) = range.split_once('!').ok_or(err)?;
            let (first, last) = cells.split_once(':').unwrap_or((cells, cells));
            let (start, top) = cell_address(first).ok_or(err)?;
            let (end, bottom) = cell_address(last).ok_or(err)?;
            if id != tab || top == 0 || start > end || top > bottom {
                return Err(err.into());
            }
            if !(top..=bottom).contains(&(index + 1)) {
                continue;
            }
            for (j, value) in values.iter().enumerate() {
                if !value.is_empty()
                    && (start..=end).contains(&(offset + j + 1))
                    && !self.condition_values.contains(value)
                {
                    return Err(format!(
                        "{}{} 的内容不在飞书下拉选项中，未写入",
                        column(offset + j),
                        index + 1
                    ));
                }
            }
        }
        Ok(())
    }
}

impl Sheet {
    pub(super) fn validate_values(
        &self,
        tab: &str,
        row: usize,
        col: usize,
        values: &[String],
    ) -> Result<()> {
        for list in &self.lists {
            list.validate(tab, row, col, values)?;
        }
        Ok(())
    }

    fn sections(&self, layout: &Layout) -> Result<Vec<(usize, usize)>> {
        let mut header = None;
        let mut sections = Vec::new();
        for (i, row) in self.cells.iter().enumerate() {
            if row[1..]
                .iter()
                .zip(&layout.headers)
                .all(|(v, h)| label(v).is_some_and(|s| s.trim() == h))
            {
                if header.replace(i).is_some() {
                    return Err("飞书表头不唯一".into());
                }
                continue;
            }
            if header.is_none() || blank(&row[0]) {
                continue;
            }
            let name = label(&row[0]).ok_or("飞书分区标识不是可核对的文本")?;
            if !layout
                .sections
                .get(sections.len())
                .is_some_and(|s| s == name.trim())
            {
                return Err("飞书首列的分区与配置不符或存在重名，请核对顺序".into());
            }
            sections.push(i);
        }
        if header.is_none() || sections.len() != layout.sections.len() {
            return Err("飞书表头或分区不匹配，请核对列名与分区".into());
        }
        sections.push(self.cells.len());
        Ok(sections.windows(2).map(|s| (s[0], s[1])).collect())
    }

    pub fn plan(&self, request: &Request, target: &Target) -> Result<(Vec<Write>, Vec<String>)> {
        self.plan_rows(request, &target.id, &target.merges)
    }

    pub fn page_plan(request: &Request, rows: &[Vec<String>]) -> Result<(Vec<Write>, Vec<String>)> {
        if !(2..=500).contains(&rows.len())
            || rows
                .iter()
                .any(|r| r.len() != request.layout.headers.len() + 1)
        {
            return Err("Chrome 表格范围不完整或过长，请核对页面".into());
        }
        let sheet = Self {
            revision: 0,
            cells: rows
                .iter()
                .map(|r| r.iter().cloned().map(Value::String).collect())
                .collect(),
            lists: vec![],
            merged: vec![false; rows.len()],
        };
        sheet.plan_rows(request, "", &[])
    }

    fn plan_rows(
        &self,
        request: &Request,
        tab: &str,
        merges: &[api::Merge],
    ) -> Result<(Vec<Write>, Vec<String>)> {
        let mut writes = Vec::new();
        let mut lines = Vec::new();
        for (name, (start, end)) in request
            .layout
            .sections
            .iter()
            .zip(self.sections(&request.layout)?)
        {
            // A vertically merged label explicitly ends its section. Trailing
            // rows outside the merge must not be treated as more empty slots.
            let mut end = end;
            for area in merges {
                if area.start_column_index == 0 && area.start_row_index == start {
                    if area.end_row_index > end || area.end_column_index != 1 {
                        return Err("分区的合并单元格与数据区重叠".into());
                    }
                    end = area.end_row_index;
                }
            }
            // Keep a heading-only divider intact when the section already
            // contains entries. Do not backfill intentional gaps above them.
            let first_free = (start..end)
                .rfind(|&i| self.cells[i][1..].iter().any(|v| !blank(v)))
                .map_or(start, |i| i + 1);
            let mut free = (first_free..end).filter(|&i| !self.merged[i]);
            for row in request.rows.iter().filter(|r| r[0] == *name) {
                let cells = &row[1..];
                let day = date(&cells[0]);
                let mut existing = (start..end).filter(|&i| {
                    let key = &self.cells[i][1];
                    let text = label(key);
                    let trimmed = text.as_deref().map(str::trim);
                    trimmed == Some(cells[0].as_str())
                        || day.is_some_and(|d| matches_day(key, trimmed, d))
                });
                if let Some(i) = existing.next() {
                    if existing.next().is_some()
                        || !self.cells[i][1..]
                            .iter()
                            .zip(cells)
                            .all(|(v, s)| matches(v, s))
                    {
                        return Err(format!(
                            "「{name}」第 {} 行同名项目已存在或内容不同，请核对原表",
                            i + 1
                        ));
                    }
                    lines.push(format!(
                        "{name} · 第 {} 行已存在，保留「{}」",
                        i + 1,
                        cells[0]
                    ));
                    continue;
                }
                let index = free
                    .next()
                    .ok_or_else(|| format!("「{name}」可核实的空行不足，未写入"))?;
                self.validate_values(tab, index, 1, cells)?;
                lines.push(format!(
                    "{name} · 第 {} 行新增 {}",
                    index + 1,
                    serde_json::to_string(cells).map_err(|_| "无法显示填写内容")?
                ));
                writes.push(Write {
                    index,
                    cells: cells.to_vec(),
                });
            }
        }
        Ok((writes, lines))
    }

    // Protect every other cell in the queried columns, including previously
    // empty ones. The revision is expected to change with our batch.
    pub fn protected(mut self, writes: &[Write]) -> String {
        for write in writes {
            for (column, value) in write.cells.iter().enumerate() {
                if !value.is_empty() {
                    self.cells[write.index][column + 1] = Value::Null;
                }
            }
        }
        self.contents_hash()
    }

    pub(super) fn contents_hash(&self) -> String {
        super::fingerprint(json!([self.cells, self.lists]))
    }

    pub fn verify(&self, writes: &[Write]) -> Result<()> {
        for write in writes {
            if self.merged[write.index]
                || !self.cells[write.index][1..]
                    .iter()
                    .zip(&write.cells)
                    .all(|(v, s)| matches(v, s))
            {
                return Err("飞书表格回读不符".into());
            }
        }
        Ok(())
    }
}
