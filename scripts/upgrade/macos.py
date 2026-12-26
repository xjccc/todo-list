"""Exercise the signed macOS bundle in a disposable runner installation."""
import plistlib
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp


class Desktop:
    def __init__(self, bundle: str, temp: Path):
        if bundle != "app":
            raise ValueError("macOS expects an app bundle")
        self.db = Path.home() / "Library/Application Support/wang.xjccc.todolist/tasks.sqlite3"
        self.root = Path(mkdtemp(dir=temp)).resolve()
        self.app = self.root / "待办清单.app"
        self.driver = self.root / "desktop-ui"
        self.pid = 0
        subprocess.run([
            "xcrun", "clang", "-fobjc-arc", "-framework", "Cocoa",
            "-framework", "ApplicationServices", Path(__file__).with_suffix(".m"),
            "-o", self.driver,
        ], check=True, timeout=90)

    def _verify(self, version: str):
        with (self.app / "Contents/Info.plist").open("rb") as source:
            info = plistlib.load(source)
        if (info["CFBundleIdentifier"] != "wang.xjccc.todolist"
                or info["CFBundleShortVersionString"] != version
                or info["CFBundleExecutable"] != "todo-list"):
            raise RuntimeError(f"Unexpected macOS app identity or version, expected {version}")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", self.app],
                       check=True, timeout=60)
        subprocess.run(["xcrun", "stapler", "validate", self.app], check=True, timeout=60)
        subprocess.run(["lipo", self.app / "Contents/MacOS/todo-list",
                        "-verify_arch", "arm64", "x86_64"], check=True, timeout=15)

    def install(self, package: Path, version: str):
        if self.pid:
            raise RuntimeError("Refusing to replace a running application")
        subprocess.run(["codesign", "--verify", "--strict", package], check=True, timeout=60)
        subprocess.run(["xcrun", "stapler", "validate", package], check=True, timeout=60)
        with TemporaryDirectory(dir=self.root) as mount:
            subprocess.run(["hdiutil", "attach", package, "-readonly", "-nobrowse",
                            "-mountpoint", mount], check=True, timeout=60)
            try:
                source, = Path(mount).glob("*.app")
                if source.is_symlink() or not source.is_dir():
                    raise RuntimeError("Invalid DMG application")
                if self.app.exists():
                    shutil.rmtree(self.app)
                subprocess.run(["ditto", source, self.app], check=True, timeout=60)
            finally:
                subprocess.run(["hdiutil", "detach", mount], check=True, timeout=60)
        self._verify(version)

    def _observe(self, action: str, version: str = ""):
        result = subprocess.run([self.driver, action, self.app, str(self.pid), version],
                                stdout=subprocess.PIPE, text=True, timeout=590, check=True)
        self.pid = int(result.stdout)

    def start(self, version: str):
        subprocess.run(["/usr/bin/open", "-n", self.app], check=True, timeout=30)
        self._observe("ready")
        if not self.db.is_file():
            raise RuntimeError(f"macOS {version} did not open the task store")
        print(f"macOS {version} opened the main window (pid {self.pid})")

    def stop(self):
        if self.pid:
            self._observe("quit")

    def update(self, version: str):
        old = self.pid
        self._observe("update", version)
        self._verify(version)
        print(f"macOS updater relaunched {version} (pid {old} → {self.pid})")
