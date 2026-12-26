import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import run


class RunTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.temp = Path(root.name)
        self.desktop = Mock()
        self.desktop.db = self.temp / "app" / "tasks.sqlite3"
        self.case = dict(bundle="nsis", mode="live", scale="standard", source="0.5.0", target="0.6.0",
                         old={}, manifest={})
        self.manifest = self.temp / "latest.json"
        self.manifest.write_text('{"version":"0.6.0"}')
        self.data = self.enterContext(patch.object(run, "data"))
        self.enterContext(patch.object(run, "download", return_value=self.manifest))

    def check_case(self):
        run.verify_case(self.case, self.desktop, self.temp, lambda _: None)

    def test_refuses_existing_application_data(self):
        self.desktop.db.parent.mkdir()
        with self.assertRaisesRegex(RuntimeError, "unused"):
            self.check_case()
        self.desktop.install.assert_not_called()

    def test_rejects_changed_latest_before_install(self):
        self.manifest.write_text('{"version":"0.7.0"}')
        with self.assertRaisesRegex(ValueError, "changed"):
            self.check_case()
        self.desktop.install.assert_not_called()

    def test_restart_failure_cannot_fall_back_to_manual_launch(self):
        self.desktop.update.side_effect = RuntimeError("No new process")
        with self.assertRaisesRegex(RuntimeError, "No new process"):
            self.check_case()
        self.assertEqual([call.args for call in self.desktop.start.call_args_list],
                         [("0.5.0",)])
        self.data.verify.assert_not_called()

    def create_backup(self, version):
        folder = self.desktop.db.parent / "pre-update-backups"
        folder.mkdir(parents=True)
        (folder / f"pre-update-v0.5.0-to-v{version}-test.sqlite3").touch()

    def test_backup_checked_on_failed_restart_without_hiding_failure(self):
        def fail_restart(version):
            self.create_backup(version)
            raise RuntimeError("No new process")

        self.desktop.update.side_effect = fail_restart
        with self.assertRaisesRegex(RuntimeError, "No new process"):
            self.check_case()
        self.data.verify_backup.assert_called_once()
        self.data.exercise.assert_not_called()

    def test_failed_backup_verification_stops_before_crud_and_relaunch(self):
        self.desktop.update.side_effect = self.create_backup
        self.data.verify_backup.side_effect = ValueError("invalid backup")
        with self.assertRaisesRegex(ValueError, "invalid backup"):
            self.check_case()
        self.data.exercise.assert_not_called()
        self.assertEqual(self.desktop.start.call_count, 1)
