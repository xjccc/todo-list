//! Plain Feishu spreadsheets. Resolve the target and read every physical
//! column before matching. Only the shared planner can choose write addresses.
use super::{
    api::{self, Api, Live, Target},
    edit::{self, CellWrite},
    fingerprint, grid,
};
use crate::{
    automation_plan::{Kind, Step},
    storage::Result,
};
use serde_json::{Value, json};

pub(crate) struct Plan {
    pub(super) detail: String,
    target: Target,
    url: String,
    heading: String,
    width: usize,
    writes: Vec<CellWrite>,
    protected: String,
}

pub(super) fn preview(step: &Step) -> Result<Plan> {
    inspect(&Live, step)
}

pub(super) fn apply(plan: Plan) -> Result<String> {
    commit(&Live, plan)
}

fn plain(value: &Value) -> Result<String> {
    match value {
        Value::Null => Ok(String::new()),
        Value::String(s) if !s.trim_start().starts_with(['=', '＝']) => Ok(s.clone()),
        Value::Number(_) | Value::Bool(_) => Ok(value.to_string()),
        _ => Err("飞书工作表含公式、富文本或无法核对的单元格，未写入".into()),
    }
}

// Sheets commonly have many entirely unused trailing columns. Keep the full
// snapshot for comparison, dropping only wholly vacant columns for matching.
fn table(sheet: &grid::Sheet) -> Result<Vec<Vec<String>>> {
    let end = sheet
        .cells
        .iter()
        .filter_map(|row| {
            row.iter()
                .rposition(|v| !v.is_null() && v.as_str() != Some(""))
        })
        .max()
        .ok_or("飞书工作表为空，无法核对表头")?;
    sheet
        .cells
        .iter()
        .map(|row| row[..=end].iter().map(plain).collect())
        .collect()
}

fn inspect(api: &impl Api, step: &Step) -> Result<Plan> {
    edit::validate(step)?;
    if step.via.is_some() {
        return Err("浏览器操作不能切换为飞书 CLI".into());
    }
    let (target, width) = api::resolve_table(api, &step.url, "", &step.app)?;
    if !(1..=64).contains(&width) || !target.merges.is_empty() {
        return Err("按内容编辑需要 1 至 64 列且无合并单元格的飞书工作表".into());
    }
    let mut sheet = grid::read_range(api, &target, 0, width - 1)?;
    let changes = edit::plan(step, &table(&sheet)?)?;
    // The first supplied field is the record key. Sheets can coerce an ISO
    // date into a serial number, or a numeric label into a number. An older
    // record with a coerced key must not become a second physical row.
    if step.kind == Kind::FeishuAddRow
        && let Some(key) = changes.writes.first()
    {
        let number = key.after.parse::<f64>().ok();
        if sheet.cells.iter().skip(1).any(|row| {
            let original = &row[key.col];
            grid::matches(original, &key.after)
                || original.as_f64().is_some_and(|n| Some(n) == number)
        }) {
            return Err("可能已有相同日期或数字标识的记录，请核对原表，未新增".into());
        }
    }
    if api.account()? != target.account {
        return Err("飞书账号已变化，本次未写入".into());
    }
    // Bind approval to the *whole* view (including revision, options and the
    // original value). The worker compares this detail again before dispatch.
    let digest = fingerprint(json!([target, sheet, step, changes.writes]));
    let heading = if step.app.is_empty() {
        "唯一表格"
    } else {
        &step.app
    };
    let detail = format!(
        "飞书 CLI · 账号 {}\n{} → {} · {} · 工作表 {} ({})\n按整张表定位，包含筛选范围外的行，请核对实际行号。\n{}\n核对标识 {digest}",
        target.account.label,
        step.url,
        target.title,
        heading,
        target.tab,
        target.id,
        changes.detail
    );
    for w in &changes.writes {
        sheet.validate_values(&target.id, w.row, w.col, std::slice::from_ref(&w.after))?;
        sheet.cells[w.row][w.col] = Value::Null;
    }
    Ok(Plan {
        detail,
        target,
        url: step.url.clone(),
        heading: step.app.clone(),
        width,
        writes: changes.writes,
        protected: sheet.contents_hash(),
    })
}

fn commit(api: &impl Api, plan: Plan) -> Result<String> {
    if plan.writes.is_empty() {
        return Ok("飞书已有相同内容，未重复写入".into());
    }
    let ranges = plan
        .writes
        .iter()
        .map(|w| {
            let cell = format!("{}{}", grid::column(w.col), w.row + 1);
            json!({"range":format!("{}!{cell}:{cell}",plan.target.id),"values":[[w.after]]})
        })
        .collect::<Vec<_>>();
    // No conditional write endpoint. Send exactly once following the worker's
    // second inspection and claim. Never retry after an uncertain response.
    let receipt = api::send_ranges(api, &plan.target, &ranges);
    let verified = verify(api, &plan);
    if !receipt || verified.is_err() {
        return Err("飞书提交后的回执或回读不一致，请核对原表，勿重复写入".into());
    }
    Ok(format!(
        "飞书已写入并回读核对 {} 个单元格",
        plan.writes.len()
    ))
}

fn verify(api: &impl Api, plan: &Plan) -> Result<()> {
    let (target, width) = api::resolve_table(api, &plan.url, "", &plan.heading)?;
    if target != plan.target || width != plan.width {
        return Err("飞书工作表已变化".into());
    }
    let mut sheet = grid::read_range(api, &target, 0, width - 1)?;
    for w in &plan.writes {
        let value = &mut sheet.cells[w.row][w.col];
        if !grid::matches(value, &w.after) && !(value.is_number() && value.to_string() == w.after) {
            return Err("飞书写入后的内容与预览不符".into());
        }
        *value = Value::Null;
    }
    if sheet.contents_hash() != plan.protected || api.account()? != target.account {
        return Err("其他单元格、下拉选项或账号已变化".into());
    }
    Ok(())
}

#[cfg(test)]
#[path = "sheet_edit_tests.rs"]
mod tests;
