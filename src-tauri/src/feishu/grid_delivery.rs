//! The host alone chooses the section range and clipboard payload. One
//! confirmed rectangle at a time, with complete readback before advancing.
use super::super::grid::date;
use super::{CHANGED, Driver, Duration, Page, Preview, Result, UNKNOWN, Write, json, thread};

pub(super) fn validate(writes: &[Write]) -> Result<()> {
    for cell in writes.iter().flat_map(|w| &w.cells) {
        // Clipboard parsers can interpret leading quotes as multi-cell TSV
        // syntax and normalize compatibility forms of formula prefixes.
        if cell.starts_with([
            '"', '\'', '＂', '＇', '﹦', '﹢', '﹣', '﹫', '⁺', '⁻', '⁼', '₊', '₋', '₌',
        ]) || cell
            .chars()
            .any(|c| matches!(c, '\u{ad}' | '\u{200c}'..='\u{200f}' | '\u{2060}'..='\u{206f}'))
        {
            return Err("含引号前缀、公式或不可见字符，无法安全分区粘贴".into());
        }
    }
    Ok(())
}

fn group_size(writes: &[Write], cells: &[Vec<String>]) -> usize {
    writes
        .windows(2)
        .take_while(|pair| pair[1].index == pair[0].index + 1 && cells[pair[1].index][0].is_empty())
        .count()
        + 1
}

pub(super) fn paste(
    driver: Driver,
    plan: &Preview,
    active: impl Fn() -> Result<()>,
) -> Result<String> {
    let mut remaining = plan.writes.as_slice();
    let mut expected = plan.before.cells.clone();
    let mut stamp = plan.before.stamp.clone();
    let mut groups = 0;
    while !remaining.is_empty() {
        let count = group_size(remaining, &expected);
        let (batch, next) = remaining.split_at(count);
        let start = batch[0].index;
        let mut payload = plan.tab.payload(&plan.request);
        payload["expected"] = json!(stamp);
        payload["select"] = json!(start);
        // Selection and delivery are separate renderer calls. Revalidate the
        // complete range and the current selection after focus handlers ran.
        for deliver in [false, true] {
            if deliver {
                payload["batch"] = json!(batch);
            }
            active()?;
            let reply = plan.tab.query(driver, "select", payload.clone());
            if !matches!(reply, Ok(Page::Selected { selected }) if selected == start) {
                if groups == 0 && !deliver {
                    return Err("未核实网格起始单元格的选中状态，未发送粘贴。请检查原表".into());
                }
                return Err(UNKNOWN.into());
            }
        }
        let read = || {
            let current = plan.tab.evaluate(driver, &plan.request, None)?.grid()?;
            if current.mode != plan.before.mode
                || current.anchor != plan.before.anchor
                || current.title != plan.before.title
                || current.writable != plan.before.writable
                || current.stamp.is_empty()
                || current.stamp.len() > 512_000
            {
                return Err(CHANGED.to_owned());
            }
            Ok(current)
        };
        thread::sleep(Duration::from_millis(300));
        let after = read().map_err(|_| UNKNOWN)?;
        for write in batch {
            // Only this batch may acquire display formatting. Freeze the
            // observed spelling for all subsequent readbacks.
            for (col, value) in write.cells.iter().enumerate() {
                let actual = after
                    .cells
                    .get(write.index)
                    .and_then(|r| r.get(col + 1))
                    .ok_or(UNKNOWN)?;
                if value != actual && !(date(value).is_some() && date(value) == date(actual)) {
                    return Err(UNKNOWN.into());
                }
                expected[write.index][col + 1] = actual.clone();
            }
        }
        if after.cells != expected {
            return Err(UNKNOWN.into());
        }
        thread::sleep(Duration::from_millis(400));
        if read().as_ref() != Ok(&after) {
            return Err(UNKNOWN.into());
        }
        stamp = after.stamp;
        groups += 1;
        remaining = next;
    }
    Ok(format!(
        "Chrome 已粘贴并回读核对 {groups} 个区域共 {} 行，请在飞书核实保存状态",
        plan.writes.len()
    ))
}
