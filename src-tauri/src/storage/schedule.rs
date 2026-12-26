use super::*;

pub(super) const FOCUS_LIMIT: u32 = 3;
const MAX_BATCH: usize = 50;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Schedule {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_until: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remind_before: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat: Option<repeat::Repeat>,
}

impl Schedule {
    pub(super) fn is_empty(&self) -> bool {
        self == &Self::default()
    }

    pub(super) fn validate(
        &self,
        date: Option<&str>,
        time: Option<&str>,
        completed: bool,
    ) -> Result<()> {
        validate_date(&self.plan_date)?;
        validate_date(&self.focus_date)?;
        if self
            .waiting_until
            .as_deref()
            .is_some_and(|minute| !valid_minute(minute))
        {
            return Err("跟进时间无效".into());
        }
        if self.focus_date.is_some() && self.waiting_until.is_some() {
            return Err("请先结束等待，再设为今日重点".into());
        }
        if completed && (self.focus_date.is_some() || self.waiting_until.is_some()) {
            return Err("已完成任务不能设为重点或等待跟进".into());
        }
        if let Some(rule) = &self.repeat {
            if completed {
                return Err("已完成记录不能设置重复。".into());
            }
            rule.validate(date)?;
        }
        if self.remind_before.is_some_and(|n| !valid_lead(n, time)) {
            return Err("提前提醒需要截止时间，提前量为 1 至 10080 分钟".into());
        }
        Ok(())
    }
}

pub(super) fn valid_lead(minutes: u32, time: Option<&str>) -> bool {
    time.is_some() && (1..=10080).contains(&minutes)
}

pub(super) fn valid_minute(minute: &str) -> bool {
    minute
        .split_once(' ')
        .is_some_and(|(day, time)| valid_date(day) && valid_time(time))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewTask {
    pub id: String,
    pub title: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    #[serde(default, skip_serializing_if = "Schedule::is_empty")]
    pub schedule: Schedule,
}

impl NewTask {
    fn validate(&self) -> Result<()> {
        validate_id(&self.id)?;
        validate_title(&self.title)?;
        validate_deadline(&self.due_date, &self.due_time)?;
        if self.schedule.plan_date.is_some()
            || self.schedule.focus_date.is_some()
            || self.schedule.waiting_until.is_some()
            || self.schedule.repeat.is_some()
        {
            return Err("批量录入仅允许设置截止日期和提醒".into());
        }
        self.schedule
            .validate(self.due_date.as_deref(), self.due_time.as_deref(), false)
    }
}

pub(super) fn create_batch(tx: &Transaction<'_>, items: &[NewTask]) -> Result<usize> {
    if !(1..=MAX_BATCH).contains(&items.len()) {
        return Err("BATCH_REJECTED: 请一次添加 1 至 50 条待办".into());
    }
    let mut insert = db(tx.prepare(
        "INSERT INTO tasks(id,title,due_date,due_time,completed,remind_before)
        VALUES(?1,?2,?3,?4,0,?5) ON CONFLICT(id) DO NOTHING",
    ))?;
    for (index, item) in items.iter().enumerate() {
        item.validate()
            .map_err(|s| format!("BATCH_REJECTED: 第 {} 条：{s}", index + 1))?;
        let inserted = db(insert.execute(params![
            item.id,
            item.title.trim(),
            item.due_date,
            item.due_time,
            item.schedule.remind_before
        ]))?;
        if inserted != 1 {
            return Err("BATCH_REJECTED: 待办标识重复，请重新添加".into());
        }
    }
    Ok(items.len())
}

// Both undo and schedule editing run in Store's write transaction.
pub(super) fn check_focus(tx: &Transaction<'_>, id: &str, schedule: &Schedule) -> Result<()> {
    if let Some(date) = &schedule.focus_date {
        let count: u32 = db(tx.query_row(
            "SELECT count(*) FROM tasks WHERE focus_date=?1 AND id<>?2",
            params![date, id],
            |row| row.get(0),
        ))?;
        if count >= FOCUS_LIMIT {
            return Err("TASK_CONFLICT: 当天最多设置 3 项重点，请先取消一项。".into());
        }
    }
    Ok(())
}

pub(super) fn save(
    tx: &Transaction<'_>,
    day: &str,
    expected: &Task,
    next: &Schedule,
) -> Result<usize> {
    if expected.completed || !task_matches(tx, expected)? {
        return Err("TASK_CONFLICT: 待办已变化，请重新打开任务安排。".into());
    }
    next.validate(
        expected.due_date.as_deref(),
        expected.due_time.as_deref(),
        false,
    )
    .map_err(|s| format!("TASK_CONFLICT: {s}"))?;
    if next.focus_date != expected.schedule.focus_date
        && next.focus_date.as_deref().is_some_and(|date| date != day)
    {
        return Err("TASK_CONFLICT: 只能指定今天的重点任务。".into());
    }
    if next == &expected.schedule {
        return Ok(0);
    }
    check_focus(tx, &expected.id, next)?;
    db(tx.execute(
        "UPDATE tasks SET plan_date=?1,focus_date=?2,waiting_until=?3,remind_before=?4,repeat_rule=?5 WHERE id=?6",
        params![
            next.plan_date,
            next.focus_date,
            next.waiting_until,
            next.remind_before,
            repeat::encode(&next.repeat)?,
            expected.id
        ],
    ))
}
