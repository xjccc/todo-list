import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import data

SQL = Path(__file__).resolve().parents[2] / "src-tauri" / "src" / "storage"

# The v0.5.0 initialization statements in 92d58c5, including its original constraints.
OLD = """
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
ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2); PRAGMA user_version=2;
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
"""


class MigrationTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "tasks.sqlite3"
        self.write(OLD)

    def write(self, sql):
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript(sql)

    def migrate(self, schema):
        self.write((SQL / f"v{schema}.sql").read_text(encoding="utf-8"))

    def test_upgrade_and_recovery(self):
        data.verify_empty(self.path, "0.5.0")
        baseline = data.seed(self.path, "standard")
        data.verify(self.path, baseline, "0.5.0")
        backup = shutil.copyfile(self.path, self.path.with_name("backup.sqlite3"))
        self.migrate(4)
        with self.assertRaisesRegex(ValueError, "found v4"):
            data.verify(self.path, baseline, "0.6.0")
        self.migrate(5)
        data.exercise(self.path)
        self.write("INSERT INTO settings VALUES('window','{}')")
        data.verify(self.path, baseline, "0.6.0")
        data.verify_backup(backup, baseline)
        with self.assertRaisesRegex(ValueError, "found v5"):
            data.verify_backup(self.path, baseline)

    def test_rerun_and_data_loss(self):
        baseline = data.seed(self.path, "standard")
        with self.assertRaisesRegex(ValueError, "tasks"):
            data.seed(self.path, "standard")
        self.write("UPDATE tasks SET title='错误' WHERE created_order=1")
        with self.assertRaisesRegex(ValueError, "tasks"):
            data.verify_backup(self.path, baseline)
        self.migrate(4)
        self.migrate(5)
        with self.assertRaisesRegex(ValueError, "tasks"):
            data.verify(self.path, baseline, "0.6.0")

    def test_large_current_schema(self):
        self.migrate(4)
        self.migrate(5)
        data.verify_empty(self.path, "0.6.0")
        baseline = data.seed(self.path, "large")
        self.assertEqual(10000, baseline.count)
        data.verify(self.path, baseline, "0.6.1")
        self.write("DELETE FROM reminder_dismissals")
        with self.assertRaisesRegex(ValueError, "reminder_dismissals"):
            data.verify(self.path, baseline, "0.6.1")

    def test_original_values_and_new_defaults(self):
        self.migrate(4)
        baseline = data.seed(self.path, "standard")
        self.migrate(5)
        data.verify(self.path, baseline, "0.6.0")
        changes = {
            "tasks": "UPDATE tasks SET icon='home'",
            "settings": "UPDATE settings SET value='{}' WHERE name='display'",
            "snapshots": "UPDATE snapshots SET content='{}'",
            "receipts": "UPDATE receipts SET operation_hash='lost'",
            "daily_backup_days": "DELETE FROM daily_backup_days",
        }
        original = shutil.copyfile(self.path, self.path.with_name("original.sqlite3"))
        for table, sql in changes.items():
            with self.subTest(table=table):
                shutil.copyfile(original, self.path)
                self.write(sql)
                with self.assertRaisesRegex(ValueError, table):
                    data.verify(self.path, baseline, "0.6.0")

    def test_missing_file(self):
        self.path.unlink()
        with self.assertRaises(ValueError):
            data.verify_empty(self.path, "0.5.0")
        self.assertFalse(self.path.exists())
