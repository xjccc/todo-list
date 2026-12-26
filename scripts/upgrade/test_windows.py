"""Exercise Windows startup diagnostics without launching an installer."""
import io
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, call, patch

import windows


class WindowsSourceTests(unittest.TestCase):
    def setUp(self):
        temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(temp), APPDATA=str(temp)))
        self.app = windows.Desktop("nsis", temp)
        self.app._drive = Mock()
        self.enterContext(redirect_stdout(io.StringIO()))
        self.launch = self.enterContext(patch("windows.subprocess.Popen"))
        self.verify = Mock()
        self.warn = Mock()

    def process(self, diagnostic=windows.DATABASE_PANIC, code=0xC0000409):
        def launch(*args, stderr, **kwargs):
            stderr.write(f"panic\r\n{diagnostic}\r\n".encode())
            return Mock(pid=123, poll=Mock(return_value=code))
        return launch

    def start_source(self):
        self.app.start_060_source(self.verify, self.warn)

    def test_exact_panic_requires_exit_and_checks_data_before_reopening(self):
        self.launch.side_effect = self.process()
        failure = subprocess.CalledProcessError(1, "ready")
        self.app._drive.side_effect = [failure, 0, None]
        events = Mock()
        events.attach_mock(self.app._drive, "drive")
        events.attach_mock(self.verify, "verify")
        self.start_source()
        self.assertEqual(events.mock_calls, [
            call.drive("ready", "0.6.0"), call.drive("installed", "0.6.0"),
            call.verify(), call.drive("ready", "0.6.0"),
        ])
        self.assertIn("PID 123", self.warn.call_args.args[0])
        self.warn.assert_called_once()
        self.assertEqual(self.app.pid, 123)

    def test_persistent_crash_fails_after_four_logged_attempts(self):
        self.launch.side_effect = self.process()
        self.app._drive.side_effect = [subprocess.CalledProcessError(1, "ready"), 0] * 4
        with self.assertRaises(windows.LegacyDatabaseRace):
            self.start_source()
        self.assertEqual(self.launch.call_count, 4)
        self.assertEqual(self.verify.call_count, 4)
        self.assertEqual(self.warn.call_count, 4)

    def test_failed_preconditions_stop_before_the_next_launch(self):
        for failure in ("installed", "data"):
            with self.subTest(failure=failure):
                self.launch.reset_mock()
                self.launch.side_effect = self.process()
                self.app._drive.side_effect = [subprocess.CalledProcessError(1, "ready"),
                                               ValueError(failure) if failure == "installed" else 0]
                self.verify.side_effect = ValueError(failure) if failure == "data" else None
                with self.assertRaisesRegex(ValueError, failure):
                    self.start_source()
                self.launch.assert_called_once()

    def test_no_retry_on_timeout_different_exit_wrong_message_or_target(self):
        error = subprocess.CalledProcessError(1, "ready")
        truncated = "\n" * (4096 - len("panic\n") - len(windows.DATABASE_PANIC)) + windows.DATABASE_PANIC + "Other"
        for version, process, problem in [
            ("0.6.0", self.process(), subprocess.TimeoutExpired("ready", 65)),
            ("0.6.0", self.process(code=None), error),
            ("0.6.0", self.process(code=1), error),
            ("0.6.0", self.process(windows.DATABASE_PANIC + "Other"), error),
            ("0.6.0", self.process(truncated), error),
            ("0.6.1", self.process(), error),
        ]:
            with self.subTest(version=version, problem=problem):
                self.app.pid = 0
                self.launch.reset_mock()
                self.launch.side_effect = process
                self.app._drive.side_effect = problem
                with self.assertRaises(type(problem)):
                    if version == "0.6.0":
                        self.start_source()
                    else:
                        self.app.start(version)
                self.launch.assert_called_once()
                self.warn.assert_not_called()

    def test_failed_launch_cannot_reuse_the_previous_diagnostic(self):
        self.launch.side_effect = self.process()

        def next_launch():
            self.launch.side_effect = self.process("other error")
        self.verify.side_effect = next_launch
        error = subprocess.CalledProcessError(1, "ready")
        self.app._drive.side_effect = [error, 0, error]
        with self.assertRaises(subprocess.CalledProcessError):
            self.start_source()
        self.warn.assert_called_once()
        self.assertEqual(self.launch.call_count, 2)
