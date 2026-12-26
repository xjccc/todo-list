"""One-off PR-only check of freshly built internal clients. No signing configuration."""
import os
import sqlite3
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import data
from test_data import OLD

if sys.platform == "win32":
    from windows import Desktop
else:
    from macos import Desktop

kind = sys.argv[1]
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
with TemporaryDirectory(dir=os.environ["RUNNER_TEMP"]) as temp:
    app = Desktop(kind, Path(temp))
    assert not app.db.parent.exists()
    if kind == "app":
        app.app, = Path("src-tauri/target/aarch64-apple-darwin/release/bundle/macos").resolve().glob("*.app")
    else:
        suffix = {"nsis": ".exe", "msi": ".msi"}[kind]
        installer, = Path("installers").resolve().rglob("*" + suffix)
        app.install(installer, "0.6.0")
    app.start("0.6.0")
    app.stop()
    data.verify_empty(app.db, "0.6.0")
    print("New internal build initialized empty v5 successfully")
    app.db.rename(app.db.with_suffix(".fresh"))
    with sqlite3.connect(app.db) as db:
        db.executescript(OLD)
    db.close()
    baseline = data.seed(app.db, "standard")
    for turn in range(5):
        app.start("0.6.0")
        app.stop()
        data.verify(app.db, baseline, "0.6.0")
        print("Successful startup and sample migration/persistence", turn + 1)
