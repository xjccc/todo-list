import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import data

SQL = Path(__file__).resolve().parents[2] / "src-tauri" / "src" / "storage"



class MigrationTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "tasks.sqlite3"
        self.write(Path(__file__).with_name("v3.sql").read_text(encoding="utf-8"))

    def write(self, sql):
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript(sql)

    def migrate(self, schema):
        self.write((SQL / f"v{schema}.sql").read_text(encoding="utf-8"))

    def test_preexisting_windows_profiles(self):
        for version in ("0.5.0", "0.6.0", "0.6.1", "0.7.0", "0.8.0"):
            with self.subTest(version=version):
                path = self.path.parent / version / "tasks.sqlite3"
                data.create_profile(path, version)
                data.verify_empty(path, version)
                baseline = data.seed(path, "standard")
                with self.assertRaises(FileExistsError):
                    data.create_profile(path, version)
                data.verify(path, baseline, version)

    def test_automation_migration_starts_empty_and_preserves_v5_backup(self):
        self.migrate(4)
        self.migrate(5)
        data.verify_empty(self.path, "0.6.1")
        baseline = data.seed(self.path, "large")
        backup = shutil.copyfile(self.path, self.path.with_name("v5.sqlite3"))
        with self.assertRaisesRegex(ValueError, "found v5"):
            data.verify(self.path, baseline, "0.7.0")
        self.migrate(6)
        data.verify(self.path, baseline, "0.7.0")
        data.exercise(self.path)
        data.verify(self.path, baseline, "0.7.0")
        data.verify_backup(backup, baseline)
        self.write("""INSERT INTO automation_rules(id,task_id,config,binding)
                      VALUES('unexpected','','{}','')""")
        with self.assertRaisesRegex(ValueError, "automation_rules"):
            data.verify(self.path, baseline, "0.7.0")

    def test_v6_checks_both_automation_tables_and_their_contents(self):
        self.migrate(4)
        self.migrate(5)
        self.migrate(6)
        data.verify_empty(self.path, "0.7.0")
        data.verify_empty(self.path, "0.8.0")
        baseline = data.seed(self.path, "standard")
        data.verify(self.path, baseline, "0.8.0")
        original = shutil.copyfile(self.path, self.path.with_name("v6.sqlite3"))
        data.verify_backup(original, baseline)
        for table, change in (
            ("automation_rules", "UPDATE automation_rules SET config='{}'"),
            ("automation_runs", "UPDATE automation_runs SET output='已丢失'"),
        ):
            with self.subTest(table=table):
                shutil.copyfile(original, self.path)
                self.write(change)
                with self.assertRaisesRegex(ValueError, table):
                    data.verify(self.path, baseline, "0.7.0")
                self.write(f"DROP TABLE {table}")
                with self.assertRaisesRegex(sqlite3.OperationalError, table):
                    data.verify(self.path, baseline, "0.7.0")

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
        self.write("""UPDATE settings SET value='{"alwaysOnTop":true,"width":440}' WHERE name='window'""")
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

    def test_upgrade_retains_pin_but_allows_window_geometry_to_change(self):
        self.migrate(4)
        self.migrate(5)
        self.write("""INSERT INTO settings VALUES('window','{"alwaysOnTop":false,"x":0}')""")
        data.verify_empty(self.path, "0.6.0")
        baseline = data.seed(self.path, "standard")
        self.write("""UPDATE settings SET value='{"x":20,"alwaysOnTop":true}' WHERE name='window'""")
        data.verify(self.path, baseline, "0.6.1")
        self.write("""UPDATE settings SET value='{"x":20,"alwaysOnTop":false}' WHERE name='window'""")
        with self.assertRaisesRegex(ValueError, "settings"):
            data.verify(self.path, baseline, "0.6.1")
        self.write("DELETE FROM settings WHERE name='window'")
        with self.assertRaisesRegex(ValueError, "settings"):
            data.verify_backup(self.path, baseline)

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
