use super::*;

pub(super) const FOCUS_LIMIT: u32 = 3;
const MAX_BATCH: usize = 50;
const MAX_CHECKLIST: usize = 20;
const ICONS: &[&str] = &[
    "people", "video", "route", "phone", "document", "wallet", "activity", "box", "heart",
    "health", "school", "code", "photo", "cart", "home", "meal", "bell",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChecklistItem {
    pub text: String,
    pub done: bool,
}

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub checklist: Vec<ChecklistItem>,
}

fn valid_line(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 160 && !value.contains(char::is_control)
}

impl Schedule {
    pub(crate) fn is_empty(&self) -> bool {
        self == &Self::default()
    }

    pub(super) fn has_details(&self) -> bool {
        self.icon.is_some() || self.hint.is_some() || !self.checklist.is_empty()
    }

    pub(crate) fn validate(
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
        if self
            .icon
            .as_deref()
            .is_some_and(|icon| !ICONS.contains(&icon))
        {
            return Err("请选择内置任务图标".into());
        }
        if self.hint.as_deref().is_some_and(|s| !valid_line(s)) {
            return Err("提醒文案需为 1 至 160 字的单行文字".into());
        }
        if self.checklist.len() > MAX_CHECKLIST
            || self.checklist.iter().any(|item| !valid_line(&item.text))
        {
            return Err("准备清单最多 20 项，每项需为 1 至 160 字的单行文字".into());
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

pub(super) fn encode_checklist(items: &[ChecklistItem]) -> Result<Option<String>> {
    (!items.is_empty())
        .then(|| json(serde_json::to_string(items)))
        .transpose()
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
    fn validate(&self, date: Option<&str>, time: Option<&str>) -> Result<()> {
        validate_id(&self.id)?;
        validate_title(&self.title)?;
        validate_deadline(&self.due_date, &self.due_time)?;
        if self.schedule.focus_date.is_some() {
            return Err("请先添加任务，再选择今日重点".into());
        }
        self.schedule.validate(date, time, false)
    }
}

pub(super) fn create_batch(tx: &Transaction<'_>, items: &[NewTask]) -> Result<usize> {
    if !(1..=MAX_BATCH).contains(&items.len()) {
        return Err("BATCH_REJECTED: 请一次添加 1 至 50 条待办".into());
    }
    let mut insert = db(tx.prepare(
        "INSERT INTO tasks(id,title,due_date,due_time,completed,remind_before,
            plan_date,waiting_until,repeat_rule,icon,hint,checklist)
        VALUES(?1,?2,?3,?4,0,?5,?6,?7,?8,?9,?10,?11) ON CONFLICT(id) DO NOTHING",
    ))?;
    for (index, item) in items.iter().enumerate() {
        item.validate(item.due_date.as_deref(), item.due_time.as_deref())
            .map_err(|s| format!("BATCH_REJECTED: 第 {} 条：{s}", index + 1))?;
        let s = &item.schedule;
        // Multi-row paste currently only previews deadline and lead, so it
        // cannot silently add unreviewed repeat rules or follow-ups.
        if items.len() > 1
            && (s.plan_date.is_some()
                || s.waiting_until.is_some()
                || s.repeat.is_some()
                || s.has_details())
        {
            return Err("BATCH_REJECTED: 批量录入仅允许设置截止日期和提醒".into());
        }
        let inserted = db(insert.execute(params![
            item.id,
            item.title.trim(),
            item.due_date,
            item.due_time,
            s.remind_before,
            s.plan_date,
            s.waiting_until,
            repeat::encode(&s.repeat)?,
            s.icon,
            s.hint,
            encode_checklist(&s.checklist)?,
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
    if next.focus_date != expected.schedule.focus_date
        && next.focus_date.as_deref().is_some_and(|date| date != day)
    {
        return Err("TASK_CONFLICT: 只能指定今天的重点任务。".into());
    }
    persist(
        tx,
        expected,
        next,
        expected.due_date.as_deref(),
        expected.due_time.as_deref(),
    )
}

fn persist(
    tx: &Transaction<'_>,
    expected: &Task,
    next: &Schedule,
    date: Option<&str>,
    time: Option<&str>,
) -> Result<usize> {
    next.validate(date, time, false)
        .map_err(|s| format!("TASK_CONFLICT: {s}"))?;
    if next == &expected.schedule
        && date == expected.due_date.as_deref()
        && time == expected.due_time.as_deref()
    {
        return Ok(0);
    }
    check_focus(tx, &expected.id, next)?;
    db(tx.execute(
        "UPDATE tasks SET plan_date=?1,focus_date=?2,waiting_until=?3,remind_before=?4,repeat_rule=?5,
           icon=?6,hint=?7,checklist=?8,due_date=?9,due_time=?10 WHERE id=?11",
        params![
            next.plan_date,
            next.focus_date,
            next.waiting_until,
            next.remind_before,
            repeat::encode(&next.repeat)?,
            next.icon,
            next.hint,
            encode_checklist(&next.checklist)?,
            date,
            time,
            expected.id
        ],
    ))
}

// Keep search and merge separate: a short, broad match is useful for finding
// a task but should not authorize a narrow quick-entry write.
fn mergeable_title(left: &str, right: &str) -> bool {
    let a = normalize_search(left);
    let b = normalize_search(right);
    if a == b {
        return !a.is_empty();
    }
    let left_len = a.chars().count();
    let right_len = b.chars().count();
    let shorter = left_len.min(right_len);
    if shorter < 2 || 2 * shorter < left_len.max(right_len) {
        return false;
    }
    let (short, long) = if left_len <= right_len {
        (a, b)
    } else {
        (b, a)
    };
    let mut available = long.chars();
    short.chars().all(|wanted| available.any(|c| c == wanted))
}

pub(super) fn merge_draft(tx: &Transaction<'_>, expected: &Task, item: &NewTask) -> Result<usize> {
    let date = item.due_date.as_deref().or(expected.due_date.as_deref());
    let time = item.due_time.as_deref().or(expected.due_time.as_deref());
    item.validate(date, time)
        .map_err(|s| format!("TASK_CONFLICT: {s}"))?;
    if expected.completed
        || !task_matches(tx, expected)?
        || !mergeable_title(&expected.title, &item.title)
    {
        return Err("TASK_CONFLICT: 待办已变化或标题不匹配，请重新选择合并对象。".into());
    }

    // A missing draft value never clears the existing setting. The draft's
    // id and title identify a suggestion, not columns that may be replaced.
    let old = &expected.schedule;
    let incoming = &item.schedule;
    let mut next = Schedule {
        focus_date: old.focus_date.clone(),
        plan_date: incoming.plan_date.clone().or_else(|| old.plan_date.clone()),
        waiting_until: incoming
            .waiting_until
            .clone()
            .or_else(|| old.waiting_until.clone()),
        remind_before: incoming.remind_before.or(old.remind_before),
        repeat: incoming.repeat.as_ref().or(old.repeat.as_ref()).cloned(),
        icon: incoming.icon.as_ref().or(old.icon.as_ref()).cloned(),
        hint: incoming.hint.as_ref().or(old.hint.as_ref()).cloned(),
        checklist: old.checklist.clone(),
    };
    let mut seen: HashSet<_> = old
        .checklist
        .iter()
        .map(|part| normalize_search(&part.text))
        .collect();
    for part in &incoming.checklist {
        if seen.insert(normalize_search(&part.text)) {
            next.checklist.push(part.clone());
        }
    }
    persist(tx, expected, &next, date, time)
}
