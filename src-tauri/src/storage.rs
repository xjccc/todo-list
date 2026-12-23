use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path, time::Duration};

pub type Result<T> = std::result::Result<T, String>;
pub const QUICK_EDIT_INVALID_DATE: &str = "快速编辑日期无效";
pub const QUICK_EDIT_INVALID_TITLE: &str = "快速编辑标题无效";
pub const QUICK_EDIT_CONFLICT: &str = "该待办已在其他窗口修改或删除，请重新选择。";
const MAX_BACKUP_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub due_date: Option<String>,
    pub completed: bool,
    pub created_order: i64,
    #[serde(default)]
    pub priority: Priority,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Priority {
    Low,
    #[default]
    Normal,
    High,
}
impl Priority {
    fn number(self) -> i64 {
        match self {
            Self::Low => 0,
            Self::Normal => 1,
            Self::High => 2,
        }
    }
    fn from_number(v: i64) -> Self {
        match v {
            0 => Self::Low,
            2 => Self::High,
            _ => Self::Normal,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Backup {
    version: u32,
    pub tasks: Vec<Task>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Mutation {
    SetPriority {
        id: String,
        priority: Priority,
    },
    ApplyAi {
        expected: Vec<Task>,
        operations: Vec<AiAction>,
    },
    Create {
        id: String,
        title: String,
        due_date: Option<String>,
    },
    QuickEdit {
        expected: Task,
        title: String,
        due_date: Option<String>,
        completed: bool,
    },
    Rename {
        id: String,
        title: String,
    },
    Reschedule {
        id: String,
        due_date: Option<String>,
    },
    Complete {
        id: String,
        completed: bool,
    },
    Delete {
        id: String,
    },
    UndoDelete {
        task: Task,
    },
    Restore {
        backup: Backup,
    },
}

// Narrow write contract: the AI has no delete, restore, SQL or shell command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AiAction {
    Create {
        id: String,
        title: String,
        due_date: Option<String>,
        priority: Priority,
    },
    Reschedule {
        id: String,
        due_date: Option<String>,
    },
    SetPriority {
        id: String,
        priority: Priority,
    },
    Split {
        id: String,
        subtasks: Vec<AiSubtask>,
    },
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSubtask {
    pub id: String,
    pub title: String,
    pub due_date: Option<String>,
    pub priority: Priority,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSettings {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub always_on_top: bool,
}

fn db<T>(result: rusqlite::Result<T>) -> Result<T> {
    result.map_err(|error| format!("本机数据库操作失败：{error}"))
}

fn json<T>(result: serde_json::Result<T>) -> Result<T> {
    result.map_err(|error| format!("备份格式无效：{error}"))
}

pub fn valid_date(date: &str) -> bool {
    let bytes = date.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
    {
        return false;
    }
    let (year, month, day) = (
        date[0..4].parse::<u32>().unwrap_or(0),
        date[5..7].parse::<u32>().unwrap_or(0),
        date[8..10].parse::<u32>().unwrap_or(0),
    );
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    year > 0 && day > 0 && day <= days
}

fn validate_date(date: &Option<String>) -> Result<()> {
    if date.as_deref().is_some_and(|value| !valid_date(value)) {
        return Err("日期无效，请重新选择".into());
    }
    Ok(())
}

fn validate_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 100
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("记录标识无效".into());
    }
    Ok(())
}

fn validate_title(title: &str) -> Result<()> {
    if title.trim().is_empty() || title.chars().count() > 2000 {
        return Err("任务不能为空或超过 2000 字".into());
    }
    Ok(())
}

fn validate_task(task: &Task) -> Result<()> {
    validate_id(&task.id)?;
    validate_title(&task.title)?;
    validate_date(&task.due_date)?;
    if task.created_order <= 0 || task.created_order > 1_000_000_000_000 {
        return Err("任务创建顺序无效".into());
    }
    Ok(())
}

impl Backup {
    fn validate(&self) -> Result<()> {
        if !matches!(self.version, 1 | 2) || self.tasks.len() > 100_000 {
            return Err("不支持该备份版本或任务数量过多".into());
        }
        let mut ids = HashSet::new();
        let mut orders = HashSet::new();
        for task in &self.tasks {
            validate_task(task)?;
            if !ids.insert(&task.id) || !orders.insert(task.created_order) {
                return Err("备份包含重复任务或创建顺序".into());
            }
        }
        Ok(())
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > MAX_BACKUP_BYTES {
            return Err("备份超过 10 MB，无法恢复".into());
        }
        let backup: Self = json(serde_json::from_slice(bytes))?;
        backup.validate()?;
        Ok(backup)
    }

    pub fn encode(&self) -> Result<String> {
        self.validate()?;
        let result = json(serde_json::to_string(self))?;
        if result.len() > MAX_BACKUP_BYTES {
            return Err("清单超过备份大小上限".into());
        }
        Ok(result)
    }
}

pub struct Store {
    connection: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let connection = db(Connection::open(path))?;
        db(connection.busy_timeout(Duration::from_secs(3)))?;
        let mut store = Self { connection };
        store.initialize()?;
        Ok(store)
    }

    fn initialize(&mut self) -> Result<()> {
        let version: i64 = db(self
            .connection
            .pragma_query_value(None, "user_version", |row| row.get(0)))?;
        if version > 2 {
            return Err("此数据库由更新版本创建，请先升级应用".into());
        }
        let tx = db(self.connection.transaction())?;
        db(tx.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS tasks (
                created_order INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                due_date TEXT,
                completed INTEGER NOT NULL CHECK(completed IN (0,1))
            );
            CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, operation_hash TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS daily_backup_days (day TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                kind TEXT NOT NULL,
                content TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        ",
        ))?;
        if version < 2 {
            db(tx.execute_batch("ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2); PRAGMA user_version=2;"))?;
        }
        db(tx.commit())
    }

    pub fn quick_search(&self, query: &str) -> Result<Vec<Task>> {
        if query.trim().is_empty() || query.chars().count() > 2000 {
            return Ok(Vec::new());
        }
        let query = normalize_search(query);
        let mut candidates: Vec<_> = self
            .tasks()?
            .into_iter()
            .filter_map(|task| match_normalized(&query, &task.title).map(|rank| (rank, task)))
            .collect();
        candidates.sort_by_key(|(rank, task)| (*rank, task.completed, task.created_order));
        Ok(candidates
            .into_iter()
            .take(8)
            .map(|(_, task)| task)
            .collect())
    }

    pub fn tasks(&self) -> Result<Vec<Task>> {
        read_tasks(&self.connection)
    }

    /// Full SQLite copy (not the existing task-only JSON export), including
    /// settings, receipts, snapshots and schema. A distinct, verified, durable
    /// file is mandatory for every attempt before an installer is invoked.
    pub fn verified_upgrade_backup(&self, path: &Path) -> Result<()> {
        #[cfg(unix)]
        use std::fs::File;
        use std::fs::{self, OpenOptions};
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        drop(options.open(path).map_err(|_| "无法创建唯一升级备份文件")?);
        let result = (|| {
            if !self.connection.is_autocommit() {
                return Err("仍有待完成事务，无法升级".into());
            }
            db(self.connection.backup(
                rusqlite::MAIN_DB,
                path,
                None::<fn(rusqlite::backup::Progress)>,
            ))?;
            let copy = db(Connection::open_with_flags(
                path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            ))?;
            let check: String = db(copy.pragma_query_value(None, "quick_check", |r| r.get(0)))?;
            if check != "ok" || read_tasks(&copy)? != read_tasks(&self.connection)? {
                return Err("升级备份完整性校验失败".into());
            }
            let version = |c: &Connection| {
                db(c.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)))
            };
            if version(&copy)? != version(&self.connection)? {
                return Err("升级备份数据库版本不匹配".into());
            }
            for table in ["receipts", "daily_backup_days", "snapshots", "settings"] {
                let query = format!("SELECT COUNT(*) FROM {table}");
                let count = |c: &Connection| db(c.query_row(&query, [], |r| r.get::<_, i64>(0)));
                if count(&copy)? != count(&self.connection)? {
                    return Err("升级备份内容数量不匹配".into());
                }
            }
            drop(copy);
            OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)
                .and_then(|file| file.sync_all())
                .map_err(|_| "升级备份未能持久化")?;
            #[cfg(unix)]
            File::open(path.parent().ok_or("升级备份目录不存在")?)
                .and_then(|f| f.sync_all())
                .map_err(|_| "升级备份目录未能持久化")?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(path);
        }
        result
    }

    pub fn backup(&self) -> Result<Backup> {
        Ok(Backup {
            version: 2,
            tasks: self.tasks()?,
        })
    }

    pub fn snapshots(&self) -> Result<Vec<SnapshotInfo>> {
        let mut statement = db(self
            .connection
            .prepare("SELECT id, day, kind FROM snapshots ORDER BY id DESC"))?;
        let rows = db(statement.query_map([], |row| {
            Ok(SnapshotInfo {
                id: row.get(0)?,
                day: row.get(1)?,
                kind: row.get(2)?,
            })
        }))?;
        db(rows.collect())
    }

    pub fn snapshot(&self, id: i64) -> Result<Backup> {
        let value: Option<String> = db(self
            .connection
            .query_row("SELECT content FROM snapshots WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional())?;
        let value = value.ok_or("该快照已不存在")?;
        Backup::decode(value.as_bytes())
    }

    pub fn apply(
        &mut self,
        operation_id: &str,
        day: &str,
        operation: &Mutation,
    ) -> Result<Vec<Task>> {
        validate_id(operation_id)?;
        if !valid_date(day) {
            return Err("当前日期无效".into());
        }
        let serialized: String = Sha256::digest(json(serde_json::to_vec(operation))?)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let tx = db(self.connection.transaction())?;
        let previous: Option<String> = db(tx
            .query_row(
                "SELECT operation_hash FROM receipts WHERE id=?1",
                [operation_id],
                |row| row.get(0),
            )
            .optional())?;
        if let Some(previous) = previous {
            if previous != serialized {
                return Err("重复请求与原操作不一致".into());
            }
            return read_tasks(&tx);
        }
        let changed = apply_mutation(&tx, day, operation)?;
        db(tx.execute(
            "INSERT INTO receipts(id,operation_hash) VALUES(?1,?2)",
            params![operation_id, serialized],
        ))?;
        if changed {
            let today_recorded: bool = db(tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM daily_backup_days WHERE day=?1)",
                [day],
                |row| row.get(0),
            ))?;
            if !today_recorded {
                save_snapshot(&tx, day, "daily")?;
                db(tx.execute("INSERT INTO daily_backup_days(day) VALUES(?1)", [day]))?;
            }
            db(tx.execute("DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT 7)", []))?;
        }
        let tasks = read_tasks(&tx)?;
        db(tx.commit())?;
        Ok(tasks)
    }

    pub fn setting<T: serde::de::DeserializeOwned + Default>(&self, name: &str) -> Result<T> {
        let val: Option<String> = db(self
            .connection
            .query_row("SELECT value FROM settings WHERE name=?1", [name], |r| {
                r.get(0)
            })
            .optional())?;
        match val {
            Some(value) => json(serde_json::from_str(&value)),
            None => Ok(T::default()),
        }
    }

    pub fn save_setting<T: Serialize>(&self, name: &str, setting: &T) -> Result<()> {
        let value = json(serde_json::to_string(setting))?;
        db(self.connection.execute("INSERT INTO settings(name,value) VALUES(?1,?2) ON CONFLICT(name) DO UPDATE SET value=excluded.value", params![name,value]))?;
        Ok(())
    }

    pub fn window_settings(&self) -> Result<WindowSettings> {
        let value: Option<String> = db(self
            .connection
            .query_row(
                "SELECT value FROM settings WHERE name='window'",
                [],
                |row| row.get(0),
            )
            .optional())?;
        match value {
            Some(value) => json(serde_json::from_str(&value)),
            None => Ok(WindowSettings::default()),
        }
    }

    pub fn save_window_settings(&self, settings: WindowSettings) -> Result<()> {
        let value = json(serde_json::to_string(&settings))?;
        db(self.connection.execute(
            "INSERT INTO settings(name,value) VALUES('window',?1) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
            [value],
        ))?;
        Ok(())
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    pub id: i64,
    pub day: String,
    pub kind: String,
}

// Local deterministic title search, independent of provider/network settings.
fn normalize_search(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn quick_match(query: &str, title: &str) -> Option<u8> {
    match_normalized(&normalize_search(query), title)
}

fn match_normalized(query: &str, title: &str) -> Option<u8> {
    if query.is_empty() || query.chars().count() > 2000 {
        return None;
    }
    let title = normalize_search(title);
    if title == query {
        return Some(0);
    }
    if title.contains(query) {
        return Some(1);
    }
    if query.chars().count() < 2 {
        return None;
    }
    let mut remaining = title.chars();
    query
        .chars()
        .all(|wanted| remaining.any(|ch| ch == wanted))
        .then_some(2)
}

fn read_tasks(connection: &Connection) -> Result<Vec<Task>> {
    let mut statement = db(connection.prepare(
        "SELECT id,title,due_date,completed,created_order,priority FROM tasks ORDER BY created_order",
    ))?;
    let rows = db(statement.query_map([], |row| {
        Ok(Task {
            id: row.get(0)?,
            title: row.get(1)?,
            due_date: row.get(2)?,
            completed: row.get(3)?,
            created_order: row.get(4)?,
            priority: Priority::from_number(row.get(5)?),
        })
    }))?;
    db(rows.collect())
}

fn save_snapshot(tx: &Transaction<'_>, day: &str, kind: &str) -> Result<()> {
    let content = Backup {
        version: 2,
        tasks: read_tasks(tx)?,
    }
    .encode()?;
    db(tx.execute(
        "INSERT INTO snapshots(day,kind,content) VALUES(?1,?2,?3)",
        params![day, kind, content],
    ))?;
    Ok(())
}

fn insert_task(tx: &Transaction<'_>, task: &Task) -> Result<()> {
    validate_task(task)?;
    db(tx.execute(
        "INSERT INTO tasks(id,title,due_date,completed,created_order,priority) VALUES(?1,?2,?3,?4,?5,?6)",
        params![
            task.id,
            task.title,
            task.due_date,
            task.completed,
            task.created_order, task.priority.number()
        ],
    ))?;
    Ok(())
}

fn apply_mutation(tx: &Transaction<'_>, day: &str, op: &Mutation) -> Result<bool> {
    let changes = match op {
        Mutation::SetPriority { id, priority } => {
            validate_id(id)?;
            db(tx.execute(
                "UPDATE tasks SET priority=?1 WHERE id=?2 AND priority<>?1",
                params![priority.number(), id],
            ))?
        }
        Mutation::ApplyAi {
            expected,
            operations,
        } => apply_ai(tx, expected, operations)?,
        Mutation::Create {
            id,
            title,
            due_date,
        } => {
            validate_id(id)?;
            validate_title(title)?;
            validate_date(due_date)?;
            db(tx.execute(
                "INSERT INTO tasks(id,title,due_date,completed) VALUES(?1,?2,?3,0)",
                params![id, title.trim(), due_date],
            ))?
        }
        Mutation::QuickEdit {
            expected,
            title,
            due_date,
            completed,
        } => {
            validate_task(expected)?;
            // Store::apply has already checked operation receipts. These two
            // explicit rejections prove that this new operation did not write.
            validate_title(title).map_err(|_| QUICK_EDIT_INVALID_TITLE.to_owned())?;
            validate_date(due_date).map_err(|_| QUICK_EDIT_INVALID_DATE.to_owned())?;
            let current = read_tasks(tx)?
                .into_iter()
                .find(|task| task.id == expected.id);
            if current.as_ref() != Some(expected) {
                return Err(QUICK_EDIT_CONFLICT.into());
            }
            db(tx.execute(
                "UPDATE tasks SET title=?1,due_date=?2,completed=?3 WHERE id=?4 AND (title<>?1 OR due_date IS NOT ?2 OR completed<>?3)",
                params![title.trim(), due_date, completed, expected.id],
            ))?
        }
        Mutation::Rename { id, title } => {
            validate_id(id)?;
            validate_title(title)?;
            db(tx.execute(
                "UPDATE tasks SET title=?1 WHERE id=?2 AND title<>?1",
                params![title.trim(), id],
            ))?
        }
        Mutation::Reschedule { id, due_date } => {
            validate_id(id)?;
            validate_date(due_date)?;
            db(tx.execute(
                "UPDATE tasks SET due_date=?1 WHERE id=?2 AND due_date IS NOT ?1",
                params![due_date, id],
            ))?
        }
        Mutation::Complete { id, completed } => {
            validate_id(id)?;
            db(tx.execute(
                "UPDATE tasks SET completed=?1 WHERE id=?2 AND completed<>?1",
                params![completed, id],
            ))?
        }
        Mutation::Delete { id } => {
            validate_id(id)?;
            db(tx.execute("DELETE FROM tasks WHERE id=?1", [id]))?
        }
        Mutation::UndoDelete { task } => {
            insert_task(tx, task)?;
            1
        }
        Mutation::Restore { backup } => {
            backup.validate()?;
            save_snapshot(tx, day, "beforeRestore")?;
            db(tx.execute("DELETE FROM tasks", []))?;
            for task in &backup.tasks {
                insert_task(tx, task)?;
            }
            1
        }
    };
    Ok(changes != 0)
}

pub fn validate_ai(expected: &[Task], operations: &[AiAction]) -> Result<()> {
    if operations.is_empty() || operations.len() > 20 || expected.len() > 20 {
        return Err("操作预览必须包含 1–20 项".into());
    }
    let mut new_ids = HashSet::new();
    let mut edited = HashSet::new();
    let mut created = 0;
    let mut check_new = |id: &str, title: &str, date: &Option<String>| -> Result<()> {
        validate_id(id)?;
        validate_title(title)?;
        validate_date(date)?;
        created += 1;
        if created > 20 || expected.iter().any(|t| t.id == id) || !new_ids.insert(id.to_owned()) {
            return Err("新增任务过多或标识重复".into());
        }
        Ok(())
    };
    let mut check_existing = |id: &str, field: &str| -> Result<()> {
        if !expected.iter().any(|t| t.id == id && !t.completed)
            || !edited.insert((id.to_owned(), field.to_owned()))
        {
            return Err("未授权、已完成或重复的任务操作".into());
        }
        Ok(())
    };
    for op in operations {
        match op {
            AiAction::Create {
                id,
                title,
                due_date,
                ..
            } => check_new(id, title, due_date)?,
            AiAction::Reschedule { id, due_date } => {
                check_existing(id, "date")?;
                validate_date(due_date)?;
            }
            AiAction::SetPriority { id, .. } => check_existing(id, "priority")?,
            AiAction::Split { id, subtasks } => {
                check_existing(id, "split")?;
                if subtasks.is_empty() || subtasks.len() > 10 {
                    return Err("每次拆分应有 1–10 个子任务".into());
                }
                for sub in subtasks {
                    check_new(&sub.id, &sub.title, &sub.due_date)?;
                }
            }
        }
    }
    Ok(())
}

fn apply_ai(tx: &Transaction<'_>, expected: &[Task], operations: &[AiAction]) -> Result<usize> {
    validate_ai(expected, operations).map_err(|message| format!("AI_PLAN_REJECTED: {message}"))?;
    let current = read_tasks(tx)?;
    if expected.iter().any(|before| !current.contains(before)) {
        return Err("AI_PLAN_REJECTED: 预览中的任务已发生变化，请重新生成方案".into());
    }
    for action in operations {
        let occupied = |id: &str| current.iter().any(|t| t.id == id);
        let conflict = match action {
            AiAction::Create { id, .. } => occupied(id),
            AiAction::Split { subtasks, .. } => subtasks.iter().any(|t| occupied(&t.id)),
            _ => false,
        };
        if conflict {
            return Err("AI_PLAN_REJECTED: 新任务标识已存在，请重新生成方案".into());
        }
    }
    // All actions execute under the surrounding receipt transaction. Splitting
    // creates independent subtasks and keeps the original task unchanged.
    let mut changed = 0;
    let insert = |id: &str, title: &str, due_date: &Option<String>, priority: Priority| {
        db(tx.execute(
            "INSERT INTO tasks(id,title,due_date,completed,priority) VALUES(?1,?2,?3,0,?4)",
            params![id, title.trim(), due_date, priority.number()],
        ))
    };
    for op in operations {
        changed += match op {
            AiAction::Create {
                id,
                title,
                due_date,
                priority,
            } => insert(id, title, due_date, *priority)?,
            AiAction::Reschedule { id, due_date } => db(tx.execute(
                "UPDATE tasks SET due_date=?1 WHERE id=?2 AND due_date IS NOT ?1",
                params![due_date, id],
            ))?,
            AiAction::SetPriority { id, priority } => db(tx.execute(
                "UPDATE tasks SET priority=?1 WHERE id=?2 AND priority<>?1",
                params![priority.number(), id],
            ))?,
            AiAction::Split { id: _, subtasks } => {
                let mut n = 0;
                for sub in subtasks {
                    n += insert(&sub.id, &sub.title, &sub.due_date, sub.priority)?;
                }
                n
            }
        };
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicUsize, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    fn fresh_path() -> PathBuf {
        // Parallel backup and migration tests can read the same clock tick.
        static NEXT_DB: AtomicUsize = AtomicUsize::new(0);
        let id = NEXT_DB.fetch_add(1, Ordering::Relaxed);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "todo-store-{}-{now}-{id}.sqlite",
            std::process::id()
        ))
    }

    fn create(id: &str, title: &str, due_date: Option<&str>) -> Mutation {
        Mutation::Create {
            id: id.into(),
            title: title.into(),
            due_date: due_date.map(str::to_owned),
        }
    }

    #[test]
    fn quick_search_orders_exact_substring_and_subsequence_and_bounds() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        for (id, title) in [
            ("a", "写计划报告"),
            ("b", "计 划"),
            ("c", "计今日划"),
            ("d", "Plan Review"),
            ("e", "无关"),
        ] {
            store
                .apply(id, "2026-12-23", &create(id, title, None))
                .unwrap();
        }
        let found = store.quick_search("计划").unwrap();
        assert_eq!(
            found
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            vec!["b", "a", "c"]
        );
        assert_eq!(store.quick_search("planreview").unwrap()[0].id, "d");
        assert!(store.quick_search("").unwrap().is_empty());
        assert!(store.quick_search(&"x".repeat(2001)).unwrap().is_empty());
        for i in 0..10 {
            let id = format!("extra{i}");
            store
                .apply(&id, "2026-12-23", &create(&id, "计划", None))
                .unwrap();
        }
        assert_eq!(store.quick_search("计划").unwrap().len(), 8);
    }

    #[test]
    fn quick_edit_is_atomic_and_retries_receipt_before_stale_check() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let created = store
            .apply("create", "2026-12-23", &create("a", "计划", None))
            .unwrap()[0]
            .clone();
        let edit = Mutation::QuickEdit {
            expected: created.clone(),
            title: "更新计划".into(),
            due_date: Some("2026-12-25".into()),
            completed: true,
        };
        let changed = store.apply("edit", "2026-12-23", &edit).unwrap()[0].clone();
        assert_eq!(changed.title, "更新计划");
        assert_eq!(changed.due_date.as_deref(), Some("2026-12-25"));
        assert!(changed.completed);
        assert_eq!(changed.priority, created.priority);
        assert_eq!(
            store.apply("stale", "2026-12-23", &edit).unwrap_err(),
            QUICK_EDIT_CONFLICT
        );
        assert_eq!(
            store.apply("edit", "2026-12-23", &edit).unwrap(),
            vec![changed.clone()]
        );
        store
            .apply("delete", "2026-12-23", &Mutation::Delete { id: "a".into() })
            .unwrap();
        assert_eq!(
            store.apply("deleted", "2026-12-23", &edit).unwrap_err(),
            QUICK_EDIT_CONFLICT
        );
        assert!(store.apply("edit", "2026-12-23", &edit).unwrap().is_empty());
    }

    #[test]
    fn quick_edit_invalid_fields_are_definite_rejections_and_do_not_consume_receipt() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let expected = store
            .apply("create", "2026-12-23", &create("a", "计划", None))
            .unwrap()[0]
            .clone();
        let edit = |title: &str, date: Option<&str>| Mutation::QuickEdit {
            expected: expected.clone(),
            title: title.into(),
            due_date: date.map(str::to_owned),
            completed: true,
        };
        for date in ["0000-01-01", "10000-01-01", "2026-02-29", "1900-02-29"] {
            assert_eq!(
                store
                    .apply("edit-date", "2026-12-23", &edit("改期", Some(date)))
                    .unwrap_err(),
                QUICK_EDIT_INVALID_DATE
            );
            assert_eq!(store.tasks().unwrap(), vec![expected.clone()]);
        }
        assert_eq!(
            store
                .apply("edit-date", "2026-12-23", &edit("\u{0085}", None))
                .unwrap_err(),
            QUICK_EDIT_INVALID_TITLE
        );
        assert_eq!(store.tasks().unwrap(), vec![expected.clone()]);
        let valid = edit("改期", Some("9999-12-31"));
        let committed = store.apply("edit-date", "2026-12-23", &valid).unwrap();
        assert_eq!(committed[0].due_date.as_deref(), Some("9999-12-31"));
        assert_eq!(
            store.apply("edit-date", "2026-12-23", &valid).unwrap(),
            committed
        );
        // An already committed ID with a different payload must NOT become an
        // editable rejection. The prior receipt still wins before validation.
        let mismatch = store
            .apply(
                "edit-date",
                "2026-12-23",
                &edit("改期", Some("10000-01-01")),
            )
            .unwrap_err();
        assert_ne!(mismatch, QUICK_EDIT_INVALID_DATE);
        assert_ne!(mismatch, QUICK_EDIT_INVALID_TITLE);
    }

    #[test]
    fn durable_receipts_and_original_position_after_undo() {
        let path = fresh_path();
        {
            let mut store = Store::open(&path).unwrap();
            let op = create("a", "工作事项", Some("2026-12-22"));
            assert_eq!(store.apply("op-a", "2026-12-22", &op).unwrap().len(), 1);
            assert_eq!(store.apply("op-a", "2026-12-22", &op).unwrap().len(), 1);
            assert!(
                store
                    .apply("op-a", "2026-12-22", &create("b", "重复", None))
                    .is_err()
            );
            store
                .apply("op-b", "2026-12-22", &create("b", "备用", None))
                .unwrap();
            let completed = store
                .apply(
                    "complete",
                    "2026-12-22",
                    &Mutation::Complete {
                        id: "a".into(),
                        completed: true,
                    },
                )
                .unwrap()[0]
                .clone();
            store
                .apply("delete", "2026-12-22", &Mutation::Delete { id: "a".into() })
                .unwrap();
            store
                .apply(
                    "undo",
                    "2026-12-22",
                    &Mutation::UndoDelete {
                        task: completed.clone(),
                    },
                )
                .unwrap();
            assert_eq!(store.tasks().unwrap()[0], completed);
            assert_eq!(store.snapshots().unwrap().len(), 1);
        }
        assert_eq!(Store::open(&path).unwrap().tasks().unwrap().len(), 2);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn restore_validation_rollback_and_snapshot_retention() {
        let path = fresh_path();
        {
            let mut store = Store::open(&path).unwrap();
            let first = store
                .apply("first", "2026-12-01", &create("a", "原清单", None))
                .unwrap();
            for day in 2..=9 {
                store
                    .apply(
                        &format!("rename-{day}"),
                        &format!("2026-12-{day:02}"),
                        &Mutation::Rename {
                            id: "a".into(),
                            title: format!("修改 {day}"),
                        },
                    )
                    .unwrap();
            }
            let latest = store.tasks().unwrap();
            assert_eq!(store.snapshots().unwrap().len(), 7);
            assert!(Backup::decode(b"{\"version\":1,\"tasks\":[{}]}").is_err());
            let invalid = Backup {
                version: 1,
                tasks: vec![first[0].clone(), first[0].clone()],
            };
            assert!(
                store
                    .apply(
                        "restore",
                        "2026-12-10",
                        &Mutation::Restore { backup: invalid }
                    )
                    .is_err()
            );
            assert_eq!(store.tasks().unwrap(), latest);
            let backup = Backup {
                version: 1,
                tasks: first.clone(),
            };
            let result = store
                .apply(
                    "restore",
                    "2026-12-10",
                    &Mutation::Restore {
                        backup: backup.clone(),
                    },
                )
                .unwrap();
            assert_eq!(result, first);
            let before = store
                .snapshots()
                .unwrap()
                .into_iter()
                .find(|item| item.kind == "beforeRestore")
                .unwrap();
            assert_eq!(store.snapshot(before.id).unwrap().tasks, latest);
            assert_eq!(store.snapshots().unwrap().len(), 7);
            assert_eq!(
                store
                    .apply("restore", "2026-12-10", &Mutation::Restore { backup })
                    .unwrap(),
                first
            );
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn failed_transaction_does_not_write_receipt_or_tasks() {
        let path = fresh_path();
        {
            let mut store = Store::open(&path).unwrap();
            db(store.connection.execute_batch("CREATE TRIGGER fail_insert BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;")).unwrap();
            let op = create("a", "保留输入", None);
            assert!(store.apply("same", "2026-12-22", &op).is_err());
            assert!(store.tasks().unwrap().is_empty());
            db(store.connection.execute_batch("DROP TRIGGER fail_insert")).unwrap();
            assert_eq!(store.apply("same", "2026-12-22", &op).unwrap().len(), 1);
            assert_eq!(store.apply("same", "2026-12-22", &op).unwrap().len(), 1);
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn calendar_and_backup_constraints() {
        assert!(valid_date("2024-02-29"));
        assert!(!valid_date("2026-02-29"));
        assert!(!valid_date("2026-02-31"));
        assert!(!valid_date("💥26-12-22"));
        assert!(Backup::decode(b"{\"version\":3,\"tasks\":[]}").is_err());
        assert!(Backup::decode(b"{\"version\":1,\"tasks\":[],\"extra\":0}").is_err());
    }
    #[test]
    fn restore_write_failure_leaves_original_intact_and_databases_are_isolated() {
        let path = fresh_path();
        let other_path = fresh_path();
        {
            let mut store = Store::open(&path).unwrap();
            let mut other = Store::open(&other_path).unwrap();
            let old = store
                .apply(
                    "original",
                    "2026-12-22",
                    &create("original", "原任务", None),
                )
                .unwrap();
            other
                .apply("other", "2026-12-22", &create("other", "另一台电脑", None))
                .unwrap();
            assert_ne!(store.tasks().unwrap(), other.tasks().unwrap());
            let backup = Backup {
                version: 1,
                tasks: vec![
                    Task {
                        id: "good".into(),
                        title: "新任务".into(),
                        due_date: None,
                        completed: false,
                        created_order: 1,
                        priority: Priority::Normal,
                    },
                    Task {
                        id: "fail".into(),
                        title: "失败".into(),
                        due_date: None,
                        completed: false,
                        created_order: 2,
                        priority: Priority::Normal,
                    },
                ],
            };
            let snapshots_before = store.snapshots().unwrap().len();
            db(store.connection.execute_batch("CREATE TRIGGER fail_restore BEFORE INSERT ON tasks WHEN NEW.id='fail' BEGIN SELECT RAISE(ABORT,'simulated failed restore'); END;")).unwrap();
            let operation = Mutation::Restore {
                backup: backup.clone(),
            };
            assert!(store.apply("restore", "2026-12-22", &operation).is_err());
            assert_eq!(store.tasks().unwrap(), old);
            assert_eq!(store.snapshots().unwrap().len(), snapshots_before);
            db(store.connection.execute_batch("DROP TRIGGER fail_restore")).unwrap();
            assert_eq!(
                store.apply("restore", "2026-12-22", &operation).unwrap(),
                backup.tasks
            );
            assert_eq!(other.tasks().unwrap()[0].title, "另一台电脑");
        }
        fs::remove_file(path).unwrap();
        fs::remove_file(other_path).unwrap();
    }
    #[test]
    fn priority_migration_and_atomic_ai_receipts() {
        let path = fresh_path();
        let old = Connection::open(&path).unwrap();
        old.execute_batch("CREATE TABLE tasks(created_order INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,title TEXT NOT NULL,due_date TEXT,completed INTEGER NOT NULL); INSERT INTO tasks(id,title,due_date,completed) VALUES('old','旧任务',NULL,0); PRAGMA user_version=1;").unwrap();
        drop(old);
        let mut store = Store::open(&path).unwrap();
        let old = store.tasks().unwrap();
        assert_eq!(old[0].priority, Priority::Normal);
        let plan = Mutation::ApplyAi {
            expected: old.clone(),
            operations: vec![
                AiAction::SetPriority {
                    id: "old".into(),
                    priority: Priority::High,
                },
                AiAction::Split {
                    id: "old".into(),
                    subtasks: vec![AiSubtask {
                        id: "a".into(),
                        title: "拆分步骤".into(),
                        due_date: None,
                        priority: Priority::Low,
                    }],
                },
            ],
        };
        let result = store.apply("ai-1", "2026-12-22", &plan).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].priority, Priority::High);
        assert_eq!(store.apply("ai-1", "2026-12-22", &plan).unwrap(), result);
        assert!(store.apply("ai-2", "2026-12-22", &plan).is_err());
        let invalid = Mutation::ApplyAi {
            expected: result.clone(),
            operations: vec![
                AiAction::SetPriority {
                    id: "old".into(),
                    priority: Priority::Low,
                },
                AiAction::Create {
                    id: "a".into(),
                    title: "重复".into(),
                    due_date: None,
                    priority: Priority::Normal,
                },
            ],
        };
        assert!(store.apply("invalid", "2026-12-22", &invalid).is_err());
        assert_eq!(store.tasks().unwrap(), result);
        let v1=Backup::decode(br#"{"version":1,"tasks":[{"id":"old","title":"original","dueDate":null,"completed":false,"createdOrder":1}]}"#).unwrap();
        assert_eq!(v1.tasks[0].priority, Priority::Normal);
        let backup = store.backup().unwrap();
        assert_eq!(
            Backup::decode(backup.encode().unwrap().as_bytes()).unwrap(),
            backup
        );
        drop(store);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn exported_backup_round_trip_and_window_settings_survive_restart() {
        let path = fresh_path();
        {
            let mut store = Store::open(&path).unwrap();
            store
                .apply(
                    "create",
                    "2026-12-22",
                    &create("task", "测试备份", Some("2026-12-22")),
                )
                .unwrap();
            let backup = store.backup().unwrap();
            assert_eq!(
                Backup::decode(backup.encode().unwrap().as_bytes()).unwrap(),
                backup
            );
            store
                .save_window_settings(WindowSettings {
                    x: Some(-600),
                    y: Some(100),
                    width: Some(360),
                    height: Some(460),
                    always_on_top: true,
                })
                .unwrap();
        }
        {
            let store = Store::open(&path).unwrap();
            let settings = store.window_settings().unwrap();
            assert!(settings.always_on_top);
            assert_eq!(
                (settings.x, settings.y, settings.width, settings.height),
                (Some(-600), Some(100), Some(360), Some(460))
            );
            assert_eq!(store.tasks().unwrap()[0].title, "测试备份");
        }
        fs::remove_file(path).unwrap();
    }
}
