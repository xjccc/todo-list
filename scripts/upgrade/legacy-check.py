"""PR-only failure analysis. Never turn a known crash into a passing job."""
import json
import os
import sqlite3
import subprocess
import tempfile
from pathlib import Path

import data
from run import download
from test_data import OLD
from windows import Desktop

case = json.loads(os.environ["UPGRADE_CASE"])
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
assert case["mode"] == "live" and case["source"] == "0.5.0" and case["target"] == "0.6.0"
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    temp = Path(tmp)
    d = Desktop(case['bundle'], temp)
    path = d.db
    assert not path.parent.exists()
    d.install(download(temp, case["old"], "0.5.0", case["bundle"]), "0.5.0")
    path.parent.mkdir()
    db = sqlite3.connect(path)
    db.executescript(OLD)
    db.close()
    baseline = data.seed(path, 'standard')
    print('Prepared real v3 schema and synthetic rows for installed 0.5.0')
    for attempt in range(1, 5):
        os.environ["WEBVIEW2_USER_DATA_FOLDER"] = str(temp / f"cold-profile-{attempt}")
        print('Cold launch trial', attempt)
        try:
            d.start("0.5.0")
            break
        except subprocess.SubprocessError:
            if 'state() called before manage() for todo_list::database::Database' not in (temp / "app.log").read_text(errors="replace"):
                raise
            print("::error::Historical client failed startup. This diagnostic will remain failed.")
            d.pid = 0
    else:
        raise RuntimeError("Unable to open the historical client")
    try:
        d.update("0.6.0")
        print("Observed automatic restart")
        d.stop()
    finally:
        for backup in (path.parent / "pre-update-backups").glob("pre-update-v0.5.0-to-v0.6.0-*.sqlite3"):
            data.verify_backup(backup, baseline)
            print("Upgrader backup restored and matched")
        d._verify_bundle()
        d._drive("installed", "0.6.0")
        print("Target executable verified on disk")
    data.verify(path, baseline, "0.6.0")
    print("Migrated data matches")
    if attempt > 1:
        raise RuntimeError("Startup race reproduced. Do not accept this as a passing run.")
