"""Synthetic SQLite checks for fresh, isolated, stopped desktop installations."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4


@dataclass(frozen=True)
class Baseline:
    schema: int
    rows: dict[str, list[tuple]]

    @property
    def count(self) -> int:
        return len(self.rows["tasks"])


def _connect(path: Path, *, write=False):
    # Never let SQLite create a replacement for a missing database.
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular database file: {path.name}")
    mode = "rw" if write else "ro"
    return closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode={mode}", uri=True))


def _schema(version: str) -> int:
    # No stable release shipped the intermediate v4 schema.
    release = tuple(map(int, version.split(".")))
    if release < (0, 6, 0):
        return 3
    return 5 if release < (0, 7, 0) else 6


def create_profile(path: Path, version: str) -> None:
    """Model a returning Windows user without a disposable first launch."""
    migrations = Path(__file__).resolve().parents[2] / "src-tauri" / "src" / "storage"
    scripts = [Path(__file__).with_name("v3.sql")]
    scripts.extend(migrations / f"v{number}.sql" for number in range(4, _schema(version) + 1))
    path.parent.mkdir()
    with closing(sqlite3.connect(path)) as db:
        for script in scripts:
            db.executescript(script.read_text(encoding="utf-8"))


def _read(db: sqlite3.Connection) -> Baseline:
    schema, = db.execute("PRAGMA user_version").fetchone()
    if schema not in (3, 4, 5, 6):
        raise ValueError(f"Unsupported SQLite schema v{schema}")
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite integrity_check failed")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("SQLite foreign_key_check failed")

    # Project missing columns to their expected post-migration defaults.
    plans = ("plan_date,focus_date,waiting_until,repeat_rule,remind_before"
             if schema >= 4 else "NULL,NULL,NULL,NULL,NULL")
    details = "icon,hint,checklist" if schema >= 5 else "NULL,NULL,NULL"
    snooze = "snooze_at" if schema >= 4 else "NULL"
    queries = {
        "tasks": f"""SELECT created_order,id,title,due_date,due_time,completed,priority,
                     {plans},{details} FROM tasks ORDER BY created_order""",
        "receipts": "SELECT id,operation_hash FROM receipts ORDER BY id",
        "snapshots": "SELECT id,day,kind,content FROM snapshots ORDER BY id",
        "daily_backup_days": "SELECT day FROM daily_backup_days ORDER BY day",
        "reminder_dismissals": f"SELECT deadline,task_id,{snooze} FROM reminder_dismissals ORDER BY 1,2",
        "settings": "SELECT name,value FROM settings WHERE name != 'window' ORDER BY name",
    }
    if schema >= 6:
        queries["automation_rules"] = "SELECT id,task_id,config,binding FROM automation_rules ORDER BY id"
        queries["automation_runs"] = """SELECT id,rule_id,task_id,name,scheduled_at,occurrence,
            step_index,status,detail,output,force_confirm,stopped,next_poll FROM automation_runs ORDER BY id"""
    rows = {table: db.execute(sql).fetchall() for table, sql in queries.items()}
    if schema < 6:
        # An upgrade from an older release must not invent any actions or runs.
        rows.update(automation_rules=[], automation_runs=[])
    # Native window placement can change on exit. The saved pin is user data.
    window = db.execute("SELECT value FROM settings WHERE name='window'").fetchone()
    if window:
        settings = json.loads(window[0])
        if not isinstance(settings, dict) or not isinstance(settings.get("alwaysOnTop"), bool):
            raise ValueError("Invalid window settings")
        if settings["alwaysOnTop"]:
            rows["settings"].append(("window", True))
    return Baseline(schema, rows)


def _compare(db: sqlite3.Connection, schema: int, baseline: Baseline | None) -> None:
    actual = _read(db)
    if actual.schema != schema:
        raise ValueError(f"Expected SQLite v{schema}, found v{actual.schema}")
    for table, rows in actual.rows.items():
        expected = baseline.rows[table] if baseline else []
        if rows != expected:
            raise ValueError(f"{table} content mismatch, expected {len(expected)} rows, found {len(rows)}")


def verify_empty(path: Path, version: str) -> None:
    with _connect(path) as db:
        _compare(db, _schema(version), None)


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def seed(path: Path, scale: str) -> Baseline:
    count = {"standard": 6, "large": 10000}[scale]
    prefix = f"ci-{uuid4().hex}-"
    tasks = [
        ("预约体检 🩺", "2032-02-29", "09:30", 0, 2),
        ("归档", "2024-12-31", None, 1, 0),
        ("买牛奶", None, None, 0, 1),
        ("买牛奶", None, None, 0, 2),
        ("核对清单" * 500, None, None, 0, 0),
        ("读书", "2032-03-01", "00:00", 0, 1),
    ]
    tasks.extend((f"事项 {i}", None, None, i % 2, i % 3) for i in range(len(tasks), count))
    with _connect(path, write=True) as db, db:
        db.execute("BEGIN IMMEDIATE")
        schema, = db.execute("PRAGMA user_version").fetchone()
        _compare(db, schema, None)
        db.executemany(
            "INSERT INTO tasks(id,title,due_date,due_time,completed,priority) VALUES(?,?,?,?,?,?)",
            ((prefix + str(i), *row) for i, row in enumerate(tasks)),
        )
        first = prefix + "0"
        db.execute("INSERT INTO reminder_dismissals(deadline,task_id) VALUES('2032-02-29 09:30',?)", (first,))
        if schema >= 4:
            db.execute("UPDATE tasks SET plan_date='2032-02-28',remind_before=15 WHERE id=?", (prefix + "5",))
        if schema >= 5:
            db.execute("UPDATE tasks SET icon='document',hint='带上笔记本',checklist=? WHERE id=?",
                       (_json([{"text": "翻书", "done": False}]), prefix + "5"))
        if schema >= 6:
            # Exercise retention without scheduling work or contacting any service.
            rule_id = prefix + "rule"
            rule = dict(id=rule_id, taskId=first, name="核对草稿", enabled=False, trigger="manual",
                        offsetMinutes=0, workitemId="", requireStatus="",
                        steps=[dict(kind="draft", confirm=False, text="{{待办.标题}}")])
            db.execute("INSERT INTO automation_rules(id,task_id,config,binding) VALUES(?,?,?,'')",
                       (rule_id, first, _json(rule)))
            db.execute("""INSERT INTO automation_runs(rule_id,task_id,name,scheduled_at,occurrence,status,output)
                          VALUES(?,?,?,'2024-12-30 09:30','manual/ci','succeeded',?)""",
                       (rule_id, first, rule["name"], tasks[0][0]))

        # A v3 daily snapshot after the first create, before changing its priority.
        task = dict(id=first, title=tasks[0][0], dueDate=tasks[0][1], dueTime=tasks[0][2])
        digest = hashlib.sha256(_json({"type": "create", **task}).encode()).hexdigest()
        db.execute("INSERT INTO receipts(id,operation_hash) VALUES(?,?)", (prefix + "op", digest))
        snapshot = {"version": 3, "tasks": [dict(task, completed=False, priority="normal", createdOrder=1)]}
        db.execute("INSERT INTO snapshots(day,kind,content) VALUES('2024-12-30','daily',?)", (_json(snapshot),))
        db.execute("INSERT INTO daily_backup_days(day) VALUES('2024-12-30')")
        db.execute("""INSERT INTO settings(name,value) VALUES('window','{"alwaysOnTop":true}')
                      ON CONFLICT(name) DO UPDATE SET value=excluded.value""")
        settings = {
            "display": dict(mode="full", theme="dark", focus="deadline", count=2, snapCorner="topRight"),
            "ai-profiles-v1": dict(activeId="legacy", revision=1, profiles=[
                dict(profileId="legacy", profileName="离线测试", enabled=False,
                     provider="compatible", baseUrl="https://example.invalid", model="offline"),
            ]),
            "update-auto-check": False,
        }
        db.executemany("INSERT INTO settings(name,value) VALUES(?,?)",
                       ((key, _json(value)) for key, value in settings.items()))
        return _read(db)


def verify(path: Path, baseline: Baseline, version: str) -> None:
    with _connect(path) as db:
        _compare(db, _schema(version), baseline)


def verify_backup(path: Path, baseline: Baseline) -> None:
    # Actually restore into a separate DB. Never migrate or alter the original backup.
    with _connect(path) as source, closing(sqlite3.connect(":memory:")) as restored:
        source.backup(restored)
        _compare(restored, baseline.schema, baseline)


def exercise(path: Path) -> None:
    """SQL-level CRUD. Reopen between steps to check persistence outside the client."""
    task_id = f"ci-probe-{uuid4().hex}"
    steps = [
        ("INSERT INTO tasks(title,completed,id) VALUES('测试',0,?)", ("测试", 0)),
        ("UPDATE tasks SET title='已修改' WHERE id=?", ("已修改", 0)),
        ("UPDATE tasks SET completed=1 WHERE id=?", ("已修改", 1)),
        ("DELETE FROM tasks WHERE id=?", None),
    ]
    for sql, expected in steps:
        with _connect(path, write=True) as db, db:
            db.execute(sql, (task_id,))
        with _connect(path) as db:
            actual = db.execute("SELECT title,completed FROM tasks WHERE id=?", (task_id,)).fetchone()
            if actual != expected:
                raise ValueError(f"SQLite {sql.split()[0]} did not persist")
