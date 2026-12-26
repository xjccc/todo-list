import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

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
        run.verify_case(self.case, self.desktop, self.temp, lambda _: None, self.fail)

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
        self.desktop.start.assert_called_once_with("0.5.0")
        self.data.verify.assert_not_called()

    def test_recovery_is_only_for_the_060_windows_source(self):
        for bundle, source, target, recovery in [
            ("msi", "0.6.0", "0.6.1", True),
            ("nsis", "0.6.0", "0.6.1", True),
            ("app", "0.6.0", "0.6.1", False),
            ("msi", "0.5.0", "0.6.1", False),
            ("nsis", "0.6.0", "0.7.0", False),
        ]:
            for mode in ("overlay", "live", "fresh"):
                with self.subTest(bundle=bundle, source=source, target=target, mode=mode):
                    self.desktop.reset_mock()
                    self.data.reset_mock()
                    self.case.update(bundle=bundle, source=source, target=target, mode=mode, new={})
                    self.manifest.write_text('{"version":"' + target + '"}')
                    self.desktop.start_060_source.side_effect = lambda verify, warn: verify()
                    self.desktop.update.side_effect = RuntimeError("restart failed")
                    if mode == "live":
                        with self.assertRaisesRegex(RuntimeError, "restart failed"):
                            self.check_case()
                        self.desktop.update.assert_called_once_with(target)
                        self.assertNotIn(call(target), self.desktop.start.call_args_list)
                    else:
                        self.check_case()
                        self.desktop.update.assert_not_called()
                    if recovery and mode != "fresh":
                        self.desktop.start_060_source.assert_called_once()
                        self.data.verify.assert_any_call(self.desktop.db, self.data.seed.return_value, source)
                    else:
                        self.desktop.start_060_source.assert_not_called()

    def create_backup(self, version):
        folder = self.desktop.db.parent / "pre-update-backups"
        folder.mkdir(parents=True)
        (folder / f"pre-update-v0.5.0-to-v{version}-test.sqlite3").touch()

    def test_live_checks_backup_and_persistence_across_a_second_launch(self):
        self.desktop.update.side_effect = self.create_backup
        self.check_case()
        self.assertEqual(self.desktop.method_calls, [
            call.install(self.manifest, "0.5.0"), call.start("0.5.0"),
            call.update("0.6.0"), call.stop(), call.start("0.6.0"), call.stop(),
        ])
        self.data.verify_backup.assert_called_once()
        self.data.exercise.assert_called_once_with(self.desktop.db)
        self.assertEqual(self.data.verify.call_args_list, [
            call(self.desktop.db, self.data.seed.return_value, "0.6.0"),
            call(self.desktop.db, self.data.seed.return_value, "0.6.0"),
        ])

    def test_missing_backup_fails_even_if_the_new_window_opens(self):
        with self.assertRaisesRegex(ValueError, "found 0"):
            self.check_case()
        self.data.exercise.assert_not_called()

    def test_overlay_uses_the_exact_candidate_and_never_calls_the_live_updater(self):
        self.case.update(mode="overlay", artifact="unsigned", source="0.6.1", target="0.7.0")
        package = self.temp / "staged.exe"
        with patch.object(run, "candidate", return_value=package) as staged:
            self.check_case()
        staged.assert_called_once_with(Path("packages").resolve(), "0.7.0", "nsis", "unsigned")
        self.data.create_profile.assert_not_called()
        self.assertEqual(self.desktop.install.call_args_list,
                         [call(self.manifest, "0.6.1"), call(package, "0.7.0")])
        self.desktop.update.assert_not_called()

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
