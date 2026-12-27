//! Only the current, unfinished occurrence owns the rule. When it is completed,
//! ownership moves to one new task atomically. Reopening history cannot fork a series.
use super::*;
use time::{Date, Month, format_description::well_known::Iso8601};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Daily,
    Workdays,
    Weekly,
    Monthly,
    MonthEnd,
    Interval,
    AfterCompletion,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Repeat {
    kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    weekdays: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    day: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    every: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    until: Option<String>,
}

impl Repeat {
    pub(super) fn validate(&self, due_date: Option<&str>) -> Result<()> {
        let date = due_date.ok_or("重复任务需要截止日期，请先停止重复再清除日期。")?;
        validate_date(&self.until)?;
        if self.until.as_deref().is_some_and(|end| end < date) {
            return Err("重复结束日不能早于本次截止日期。".into());
        }
        if (self.kind == Kind::Weekly) != self.weekdays.is_some()
            || (self.kind == Kind::Monthly) != self.day.is_some()
            || matches!(self.kind, Kind::Interval | Kind::AfterCompletion) != self.every.is_some()
        {
            return Err("重复方式与设置不匹配。".into());
        }
        if let Some(days) = &self.weekdays
            && (days.is_empty()
                || days.len() > 7
                || !days.iter().all(|d| (1..=7).contains(d))
                || days.iter().collect::<HashSet<_>>().len() != days.len())
        {
            return Err("每周重复需选择不重复的星期。".into());
        }
        if self.day.is_some_and(|d| !(1..=31).contains(&d))
            || self.every.is_some_and(|n| !(1..=365).contains(&n))
        {
            return Err("每月日期应为 1 至 31，间隔应为 1 至 365 天。".into());
        }
        Ok(())
    }

    fn next(&self, due: &str, today: &str, skip: bool) -> Result<Option<String>> {
        self.validate(Some(due))?;
        let origin = calendar_date(due)?;
        let today = calendar_date(today)?;
        Ok(self
            .next_date(origin, today, skip)
            .filter(|d| d.year() <= 9999)
            .map(|d| d.to_string())
            .filter(|d| self.until.as_ref().is_none_or(|end| d <= end)))
    }

    fn next_date(&self, origin: Date, today: Date, skip: bool) -> Option<Date> {
        // Jump over missed periods directly, even for very old imported tasks.
        let first = origin.next_day().map(|date| date.max(today));
        match self.kind {
            Kind::Daily => first,
            Kind::Workdays | Kind::Weekly => (0..7)
                .map_while(|offset| first?.checked_add(time::Duration::days(offset)))
                .find(|date| {
                    let day = date.weekday().number_from_monday();
                    self.weekdays
                        .as_ref()
                        .map_or(day <= 5, |days| days.contains(&day))
                }),
            Kind::Monthly | Kind::MonthEnd => {
                // Compute each month from the requested day, not February's clipped day.
                let first = first?;
                let day = self.day.unwrap_or(31);
                let month = first.month();
                let year = first.year();
                if day.min(month.length(year)) >= first.day() {
                    return Date::from_calendar_date(year, month, day.min(month.length(year))).ok();
                }
                let year = year + i32::from(month == Month::December);
                let month = month.next();
                Date::from_calendar_date(year, month, day.min(month.length(year))).ok()
            }
            Kind::Interval => {
                let first = first?;
                let period = i64::from(self.every?);
                let offset = (first - origin).whole_days();
                let remainder = (-offset).rem_euclid(period);
                first.checked_add(time::Duration::days(remainder))
            }
            Kind::AfterCompletion => {
                // Skipping a future item must still move it forward.
                let base = if skip { today.max(origin) } else { today };
                base.checked_add(time::Duration::days(i64::from(self.every?)))
            }
        }
    }
}

fn calendar_date(date: &str) -> Result<Date> {
    Date::parse(date, &Iso8601::DATE).map_err(|_| "重复日期无效".into())
}

pub(super) fn encode(rule: &Option<Repeat>) -> Result<Option<String>> {
    rule.as_ref()
        .map(|rule| json(serde_json::to_string(rule)))
        .transpose()
}

pub(super) fn current(tx: &Transaction<'_>, id: &str) -> Result<Option<(Repeat, String)>> {
    db(tx
        .query_row(
            "SELECT repeat_rule,due_date FROM tasks WHERE id=?1 AND repeat_rule IS NOT NULL",
            [id],
            |row| Ok(read_json_column(row, "repeat_rule")?.zip(row.get(1)?)),
        )
        .optional())
    .map(Option::flatten)
}

fn next_checklist(mut items: Vec<ChecklistItem>) -> Result<Option<String>> {
    for item in &mut items {
        item.done = false;
    }
    schedule::encode_checklist(&items)
}

pub(super) fn complete(
    tx: &Transaction<'_>,
    id: &str,
    completed: bool,
    day: &str,
) -> Result<usize> {
    if completed
        && let Some((rule, due)) = current(tx, id)?
        && let Some(next) = rule.next(&due, day, false)?
    {
        let checklist = db(
            tx.query_row("SELECT checklist FROM tasks WHERE id=?1", [id], |row| {
                read_json_column(row, "checklist")
            }),
        )?;
        db(tx.execute(
            "INSERT INTO tasks(id,title,due_date,due_time,completed,priority,remind_before,repeat_rule,icon,hint,checklist)
             SELECT lower(hex(randomblob(16))),title,?1,due_time,0,priority,remind_before,repeat_rule,icon,hint,?3
             FROM tasks WHERE id=?2",
            params![next, id, next_checklist(checklist.unwrap_or_default())?],
        ))?;
        automation::inherit(tx, id, tx.last_insert_rowid())?;
    }
    db(tx.execute(
        "UPDATE tasks SET completed=?1,focus_date=NULL,waiting_until=NULL,repeat_rule=NULL
         WHERE id=?2 AND completed<>?1",
        params![completed, id],
    ))
}

pub(super) fn skip(tx: &Transaction<'_>, expected: &Task, day: &str) -> Result<usize> {
    if !task_matches(tx, expected)? {
        return Err("TASK_CONFLICT: 任务已变化，请重新选择。".into());
    }
    let (Some(rule), Some(due)) = (&expected.schedule.repeat, &expected.due_date) else {
        return Err("TASK_CONFLICT: 这项待办没有设置重复。".into());
    };
    let next = rule
        .next(due, day, true)?
        .ok_or("TASK_CONFLICT: 已是最后一次，请完成本次或停止重复。")?;
    db(tx.execute(
        "UPDATE tasks SET due_date=?1,plan_date=NULL,focus_date=NULL,waiting_until=NULL,checklist=?3 WHERE id=?2",
        params![next, expected.id, next_checklist(expected.schedule.checklist.clone())?],
    ))
}

#[test]
fn next_occurrence_follows_calendar_rules_without_drifting_or_replaying_backlog() {
    let next = |rule: &str, due: &str, today: &str, skip| {
        let rule: Repeat = serde_json::from_str(rule).unwrap();
        rule.next(due, today, skip).unwrap()
    };
    for (rule, due, today, expected) in [
        (
            r#"{"kind":"daily"}"#,
            "0001-01-01",
            "2026-12-26",
            "2026-12-26",
        ),
        (
            r#"{"kind":"daily"}"#,
            "2026-12-31",
            "2026-12-26",
            "2027-01-01",
        ),
        (
            r#"{"kind":"workdays"}"#,
            "2026-12-25",
            "2026-12-26",
            "2026-12-28",
        ),
        (
            r#"{"kind":"weekly","weekdays":[7,2,4]}"#,
            "2026-12-24",
            "2026-12-26",
            "2026-12-27",
        ),
        (
            r#"{"kind":"weekly","weekdays":[2]}"#,
            "2026-12-22",
            "2026-12-22",
            "2026-12-29",
        ),
        (
            r#"{"kind":"monthly","day":31}"#,
            "2028-01-31",
            "2028-01-31",
            "2028-02-29",
        ),
        (
            r#"{"kind":"monthly","day":31}"#,
            "2028-02-29",
            "2028-02-29",
            "2028-03-31",
        ),
        (
            r#"{"kind":"monthly","day":1}"#,
            "2020-01-01",
            "2026-12-26",
            "2027-01-01",
        ),
        (
            r#"{"kind":"monthEnd"}"#,
            "2026-01-31",
            "2026-01-31",
            "2026-02-28",
        ),
        (
            r#"{"kind":"interval","every":3}"#,
            "2026-12-01",
            "2026-12-26",
            "2026-12-28",
        ),
        (
            r#"{"kind":"interval","every":5}"#,
            "2026-12-01",
            "2026-12-26",
            "2026-12-26",
        ),
        (
            r#"{"kind":"afterCompletion","every":3}"#,
            "2026-12-01",
            "2026-12-26",
            "2026-12-29",
        ),
        (
            r#"{"kind":"afterCompletion","every":3}"#,
            "2026-12-31",
            "2026-12-26",
            "2026-12-29",
        ),
    ] {
        assert_eq!(
            next(rule, due, today, false).as_deref(),
            Some(expected),
            "{rule}"
        );
    }
    let after = r#"{"kind":"afterCompletion","every":3}"#;
    assert_eq!(
        next(after, "2026-12-31", "2026-12-26", true).as_deref(),
        Some("2027-01-03")
    );
    assert_eq!(next(after, "9999-12-31", "9999-12-31", false), None);
}
