"""Real Tauri NSIS/MSI installs on a fresh Windows runner."""

import os
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile


DATABASE_PANIC = "state() called before manage() for todo_list::database::Database"


class LegacyDatabaseRace(RuntimeError):
    """The installed 0.6.0 process aborted before the first window was ready."""


class Desktop:
    def __init__(self, bundle: str, temp: Path):
        folder = {"nsis": "LOCALAPPDATA", "msi": "ProgramFiles"}[bundle]
        self.exe = Path(os.environ[folder]) / "待办清单" / "todo-list.exe"
        self.db = Path(os.environ["APPDATA"]) / "wang.xjccc.todolist" / "tasks.sqlite3"
        if self.exe.exists():
            raise RuntimeError("Expected a fresh Windows runner without Todo List")
        self.bundle = bundle
        self.temp = temp
        self.pid = 0

    def _drive(self, action: str, version: str = "0.0.0") -> None:
        # Windows PowerShell includes the .NET Framework UI Automation assemblies.
        script = Path(__file__).with_name("windows-ui.ps1")
        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-File",
             str(script), action, str(self.exe), str(self.pid), version],
            check=True, stdout=subprocess.PIPE, timeout=600 if action == "update" else 65,
        )
        self.pid = int(result.stdout.strip())

    def _verify_bundle(self) -> None:
        marker = b"NSS" if self.bundle == "nsis" else b"MSI"
        if b"__TAURI_BUNDLE_TYPE_VAR_" + marker not in self.exe.read_bytes():
            raise RuntimeError(f"Incorrect Tauri bundle type for {self.exe}")

    def install(self, package: Path, version: str) -> None:
        if self.pid:
            raise RuntimeError("Stop the test application before installing")
        print(f"Installing {self.bundle} {version}", flush=True)
        command = [str(package), "/S"]
        if self.bundle == "msi":
            command = ["msiexec.exe", "/i", str(package), "/qn", "/norestart",
                       "/log", str(self.temp / f"install-{version}.log")]
        subprocess.run(command, check=True, timeout=240)
        self._verify_bundle()
        self._drive("installed", version)

    def start(self, version: str) -> None:
        if self.pid:
            raise RuntimeError("Test application is already running")
        # GUI executables have no console. Supply explicit standard handles to
        # retain startup diagnostics while keeping the runner's checkout untouched.
        with NamedTemporaryFile(dir=self.temp, suffix=".log", delete=False) as output:
            trace = Path(output.name)
            process = subprocess.Popen([str(self.exe)], stdout=output, stderr=output,
                                       stdin=subprocess.DEVNULL, env=dict(os.environ, RUST_BACKTRACE="1"))
        self.pid = process.pid
        try:
            self._drive("ready", version)
        except subprocess.SubprocessError as error:
            code = process.poll()
            reason = f"0x{code:08X}" if code is not None else "still running"
            print(f"App {self.pid} {reason}, database present: {self.db.is_file()}", flush=True)
            with trace.open(encoding="utf-8", errors="replace") as stream:
                diagnostic = stream.read(4096)
            print(diagnostic, flush=True)
            # The last fragment may have been cut off by the diagnostic limit.
            complete_lines = diagnostic.split("\n")[:-1]
            if (version == "0.6.0" and isinstance(error, subprocess.CalledProcessError)
                    and code == 0xC0000409 and DATABASE_PANIC in complete_lines):
                self.pid = 0
                raise LegacyDatabaseRace(f"Windows 0.6.0 PID {process.pid} {reason}: {DATABASE_PANIC}") from error
            raise

    def start_060_source(self, verify_data, warn) -> None:
        # Never wrap update(), the installed target or the persistence relaunch.
        limit = 4
        for attempt in range(1, limit + 1):
            try:
                return self.start("0.6.0")
            except LegacyDatabaseRace as error:
                warn(f"Source launch {attempt}/{limit} failed: {error}")
                self._drive("installed", "0.6.0")  # Same version, no running instance.
                verify_data()
                if attempt == limit:
                    raise

    def stop(self) -> None:
        if self.pid:
            self._drive("stop")

    def update(self, version: str) -> None:
        self._drive("update", version)
        self._verify_bundle()
