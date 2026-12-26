"""Resolve public assets once, before allocating any desktop runner."""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

REPO = "xjccc/todo-list"
STABLE = re.compile(r"v?((?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2})")
TARGETS = (
    ("macos", "macos-15", "arm64", "app"),
    ("macos", "macos-15-intel", "x86_64", "app"),
    ("windows", "windows-2025", "AMD64", "nsis"),
    ("windows", "windows-2025", "AMD64", "msi"),
)


def stable(value):
    match = STABLE.fullmatch(value)
    if not match:
        raise ValueError("Expected a stable X.Y.Z version")
    return match[1]


def order(version):
    return tuple(map(int, version.split(".")))


def installers(version, bundle):
    prefix = f"todo-list-{stable(version)}-"
    if bundle == "app":
        return [prefix + "macos-universal-notarized.dmg"]
    suffix = {"nsis": "-setup.exe", "msi": ".msi"}[bundle]
    return [prefix + f"windows-x64-{mode}{suffix}" for mode in ("signed", "unsigned")]


def public_asset(release, names):
    assets = [a for a in release["assets"] if a["name"] in names]
    if len(assets) != 1:
        raise ValueError(f"Missing or ambiguous asset for {release['tag_name']} {names}")
    asset = assets[0]
    if (asset["state"] != "uploaded" or not 0 < asset["size"] <= 256 * 1024**2
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", asset.get("digest") or "")):
        raise ValueError(f"Invalid asset metadata for {asset['name']}")
    return {"name": asset["name"], "digest": asset["digest"][7:]}


def has_windows(release):
    return any("-windows-" in a["name"] for a in release["assets"])


def verify_layout(release, version, raw):
    # A missing Windows upload must never silently turn a two-platform release
    # into a passing Mac-only run. Match the public manifest and the actual assets.
    manifest = public_asset(release, ["latest.json"])
    if hashlib.sha256(raw).hexdigest() != manifest["digest"]:
        raise ValueError("Manifest digest does not match the release")
    payload = json.loads(raw)
    archive = f"todo-list-{version}-macos-universal-notarized.app.tar.gz"
    expected = {"darwin-aarch64": archive, "darwin-x86_64": archive}
    if has_windows(release):
        for kind in ("nsis", "msi"):
            installer = public_asset(release, installers(version, kind))
            expected["windows-x86_64-" + kind] = installer["name"]
    if payload["version"] != version or set(payload["platforms"]) != set(expected):
        raise ValueError("Published platform set or version differs from the manifest")
    for key, name in expected.items():
        entry = payload["platforms"][key]
        public_asset(release, [name])
        signature = public_asset(release, [name + ".sig"])
        if (entry["url"] != f"https://github.com/{REPO}/releases/download/v{version}/{name}"
                or hashlib.sha256(entry["signature"].encode()).hexdigest() != signature["digest"]):
            raise ValueError(f"Wrong updater URL or detached signature for {key}")


def build_matrix(releases, target, source="", platform="all", mode="all",
                 scale="standard", candidate=""):
    target = stable(target)
    if source:
        source = stable(source)
    if platform not in ("macos", "windows", "all") or scale not in ("standard", "large"):
        raise ValueError("Invalid platform or data scale")
    if mode not in ("fresh", "overlay", "live", "all"):
        raise ValueError("Invalid upgrade mode")
    if candidate and (mode != "overlay" or candidate not in ("signed", "unsigned", "legacy-mac")
                      or (candidate == "legacy-mac" and platform != "macos")):
        raise ValueError("Invalid pre-release artifact policy")
    published = {r["tag_name"][1:]: r for r in releases
                 if not r["draft"] and not r["prerelease"] and r["tag_name"].startswith("v")
                 and STABLE.fullmatch(r["tag_name"])}
    if not candidate and target not in published:
        raise ValueError(f"v{target} must be a published stable release")
    if source and (source not in published or order(source) >= order(target)):
        raise ValueError("Source must be an earlier published stable release")
    if not candidate and platform == "all" and not has_windows(published[target]):
        platform = "macos"  # Stable Mac-only releases have no Windows update.
    cases = []
    for family, runner, arch, bundle in TARGETS:
        if platform not in ("all", family):
            continue
        case = dict(runner=runner, arch=arch, bundle=bundle, target=target, scale=scale)
        if candidate:
            case["artifact"] = candidate
        else:
            case["new"] = public_asset(published[target], installers(target, bundle))
        if mode in ("fresh", "all"):
            cases.append(dict(case, mode="fresh"))
        if mode == "fresh":
            continue
        previous = source or max((v for v, r in published.items()
                                  if order(v) < order(target) and (bundle == "app" or has_windows(r))),
                                 key=order, default=None)
        if not previous:
            raise ValueError(f"No previous stable release for {bundle}")
        old = public_asset(published[previous], installers(previous, bundle))
        case.update(source=previous, old=old)
        if mode in ("overlay", "all"):
            cases.append(dict(case, mode="overlay"))
        if mode in ("live", "all"):
            manifest = public_asset(published[target], ["latest.json"])
            cases.append(dict(case, mode="live", manifest=manifest))
    return {"include": cases}


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"]))


def main():
    env = os.environ
    target = stable(env["TARGET"])
    mode = env["MODE"]
    if mode in ("live", "all") and api("releases/latest")["tag_name"] != "v" + target:
        raise ValueError("The installed updater only follows the current latest stable release")
    # Never select drafts as the source, even with a maintainer's token.
    pages = subprocess.check_output(["gh", "api", f"repos/{REPO}/releases?per_page=100",
                                     "--paginate", "--slurp"])
    releases = [release for page in json.loads(pages) for release in page]
    if not env.get("CANDIDATE"):
        release, = [r for r in releases if r["tag_name"] == "v" + target
                    and not r["draft"] and not r["prerelease"]]
        manifest = subprocess.check_output([
            "curl", "-q", "-fsSL", "--proto", "=https", "--max-time", "30", "--retry", "2",
            "--max-filesize", "131072",
            f"https://github.com/{REPO}/releases/download/v{target}/latest.json",
        ])
        verify_layout(release, target, manifest)
    matrix = build_matrix(releases, target, env.get("SOURCE", ""), env["PLATFORM"], mode,
                          env["SCALE"], env.get("CANDIDATE", ""))
    for case in matrix["include"]:
        print(case["runner"], case["bundle"], case["mode"], case.get("source", "clean"), "->", target)
    with Path(env["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        print("matrix=" + json.dumps(matrix, separators=(",", ":")), file=output)


if __name__ == "__main__":
    main()
