"""Run one case on a disposable desktop VM, with no signing or write credentials."""
import hashlib
import json
import os
import platform
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import data
from plan import REPO, installers, stable


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def download(temp, asset, version, bundle):
    name = asset["name"]
    if name == "latest.json":
        route = "latest/download/latest.json"
    elif name in installers(version, bundle):
        route = f"download/v{stable(version)}/{name}"
    else:
        raise ValueError("Unexpected public installer")
    path = temp / name
    subprocess.run(["curl", "-q", "-fsSL", "--proto", "=https", "--retry", "2",
                    "--max-time", "120", "--max-filesize", "268435456", "-o", str(path),
                    f"https://github.com/{REPO}/releases/{route}"], check=True, timeout=375)
    if digest(path) != asset["digest"]:
        raise ValueError(f"Public digest mismatch for {name}")
    return path


def candidate(folder, version, bundle, policy):
    names = installers(version, bundle)
    if bundle != "app":
        names = [name for name in names if f"-{policy}" in name]
    name, = names
    package = folder / name
    checksum = folder / (name + ".sha256")
    if package.is_symlink() or checksum.is_symlink() or not package.stat().st_size:
        raise ValueError("Expected a nonempty staged installer and its digest")
    if checksum.read_bytes() != f"{digest(package)}  {name}\n".encode():
        raise ValueError(f"Staged digest mismatch for {name}")
    return package


def verify_case(case, desktop, temp, record):
    target, bundle, mode = case["target"], case["bundle"], case["mode"]
    db = desktop.db
    if db.parent.exists() or db.parent.is_symlink():
        raise RuntimeError("Expected an unused application data directory")
    if mode == "live":
        manifest = download(temp, case["manifest"], target, bundle)
        if json.loads(manifest.read_bytes())["version"] != target:
            raise ValueError("Live endpoint changed version")
        record("Public latest.json verified")
    elif "artifact" in case:
        package = candidate(Path("packages").resolve(), target, bundle, case["artifact"])
        record("Same-attempt release artifact verified")
    else:
        package = download(temp, case["new"], target, bundle)
        record("Public target installer verified")
    if mode == "fresh":
        desktop.install(package, target)
        desktop.start(target)
        desktop.stop()
        data.verify_empty(db, target)
        record("Clean install, launch and initial database")
        return

    source = case["source"]
    desktop.install(download(temp, case["old"], source, bundle), source)
    desktop.start(source)
    desktop.stop()
    data.verify_empty(db, source)
    baseline = data.seed(db, case["scale"])
    record(f"Installed {source}, seeded {baseline.count} tasks on SQLite v{baseline.schema}")
    desktop.start(source)
    if mode == "live":
        # Only the real updater may start the new process during this transition.
        desktop.update(target)
        record(f"UI update and automatic restart into {target}")
        desktop.stop()
        backups = db.parent / "pre-update-backups"
        backup, = backups.glob(f"pre-update-v{source}-to-v{target}-*.sqlite3")
        data.verify_backup(backup, baseline)
        record("Restored the updater's backup independently and verified all sample rows")
    else:
        desktop.stop()
        data.verify(db, baseline, source)
        desktop.install(package, target)
        desktop.start(target)
        desktop.stop()
        record(f"Overlay installation and explicit launch of {target}")
    data.verify(db, baseline, target)
    record("Schema, integrity and original data verified")
    data.exercise(db)
    desktop.start(target)
    desktop.stop()
    data.verify(db, baseline, target)
    record("SQLite CRUD, second application launch and persistence verified")


def main():
    case = json.loads(os.environ["UPGRADE_CASE"])
    if (os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.environ.get("GITHUB_REPOSITORY") != REPO
            or platform.machine().lower() != case["arch"].lower()):
        raise RuntimeError("Requires the matching architecture on a fresh GitHub-hosted runner")
    if sys.platform == "darwin":
        from macos import Desktop
    elif sys.platform == "win32":
        from windows import Desktop
    else:
        raise RuntimeError("Unsupported runner")
    heading = f"{case['arch']} {case['bundle']} · {case['mode']} · {case.get('source', 'clean')} → {case['target']}"

    def log(message):
        print(message, flush=True)
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as report:
            print(message, file=report)

    log(f"### {heading}\n")
    try:
        with TemporaryDirectory(dir=os.environ["RUNNER_TEMP"]) as folder:
            temp = Path(folder)
            desktop = Desktop(case["bundle"], temp)
            verify_case(case, desktop, temp, lambda step: log(f"- ✅ {step}"))
    except Exception:
        log("- ❌ Verification incomplete. See the failing step in the job log.")
        raise


if __name__ == "__main__":
    main()
