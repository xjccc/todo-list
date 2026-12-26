-- v0.5.0 initialization statements and constraints from 92d58c5.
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
ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2);
PRAGMA user_version=2;
ALTER TABLE tasks ADD COLUMN due_time TEXT CHECK(
    due_time IS NULL OR (
        due_date IS NOT NULL AND due_time GLOB '[0-2][0-9]:[0-5][0-9]' AND due_time < '24:00'
    )
);
PRAGMA user_version=3;
CREATE INDEX IF NOT EXISTS timed_tasks
    ON tasks(due_date || ' ' || due_time, created_order)
    WHERE completed=0 AND due_time IS NOT NULL;
CREATE TABLE IF NOT EXISTS reminder_dismissals (
    deadline TEXT NOT NULL,
    task_id TEXT NOT NULL,
    PRIMARY KEY (deadline, task_id)
) WITHOUT ROWID;
