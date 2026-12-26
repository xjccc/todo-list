"""Real Tauri NSIS/MSI installs on a fresh Windows runner."""

import os
from pathlib import Path
import subprocess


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
        process = subprocess.Popen([str(self.exe)])
        self.pid = process.pid
        try:
            self._drive("ready", version)
        except subprocess.SubprocessError:
            code = process.poll()
            reason = f"0x{code:08X}" if code is not None else "still running"
            print(f"App {self.pid} {reason}, database present: {self.db.is_file()}", flush=True)
            subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                            "Get-WinEvent -FilterHashtable @{LogName='Application';Id=1000,1001;"
                            "StartTime=(Get-Date).AddMinutes(-3)} -ErrorAction SilentlyContinue | "
                            "Where-Object Message -match 'todo-list|msedgewebview2' | "
                            "Select-Object -First 3 -ExpandProperty Message"], timeout=30)
            raise

    def stop(self) -> None:
        if self.pid:
            self._drive("stop")

    def update(self, version: str) -> None:
        self._drive("update", version)
        self._verify_bundle()
