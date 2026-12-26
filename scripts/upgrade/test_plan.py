import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from plan import REPO, build_matrix, installers, verify_layout
from run import candidate, digest


def release(version, windows=True):
    names = ["latest.json", installers(version, "app")[0]]
    if windows:
        names.extend(installers(version, kind)[1] for kind in ("nsis", "msi"))
    return dict(tag_name="v" + version, draft=False, prerelease=False,
                assets=[dict(name=n, state="uploaded", digest="sha256:" + "d"*64, size=200) for n in names])


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.releases = [release("0.5.0"), release("0.6.0")]

    def matrix(self, **kwargs):
        return build_matrix(self.releases, "0.6.0", **kwargs)["include"]

    def test_full_and_platform_selection(self):
        self.assertEqual(len(self.matrix()), 12)
        for mode in ("overlay", "live", "fresh"):
            cases = self.matrix(mode=mode)
            self.assertEqual(len(cases), 4)
            self.assertEqual({(c["arch"], c["bundle"]) for c in cases}, {
                ("arm64", "app"), ("x86_64", "app"), ("AMD64", "nsis"), ("AMD64", "msi")})
            for case in cases:
                self.assertEqual("source" in case, mode != "fresh")
                self.assertEqual("manifest" in case, mode == "live")
        self.assertEqual(len(self.matrix(platform="windows", mode="live")), 2)

    def test_previous_stable_per_platform_and_draft_isolation(self):
        self.releases.extend([release("0.5.1", False), dict(release("0.5.2"), draft=True),
                              dict(release("0.5.3"), prerelease=True)])
        cases = self.matrix(mode="overlay", candidate="unsigned")
        self.assertEqual([c["source"] for c in cases], ["0.5.1", "0.5.1", "0.5.0", "0.5.0"])
        self.assertTrue(all("new" not in c for c in cases))
        self.releases[1] = release("0.6.0", False)
        self.assertEqual(len(self.matrix(mode="live")), 2)
        with self.assertRaises(ValueError):
            self.matrix(mode="live", platform="windows")

    def test_fail_closed(self):
        for options in (dict(mode="live", candidate="unsigned"), dict(platform="other"),
                        dict(source="0.6.0"), dict(source="0.5.0/../../"), dict(mode="other")):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.matrix(**options)
        for change in (dict(state="open"), dict(size=0), dict(digest=None), dict(name="bad.exe")):
            self.releases[1] = release("0.6.0")
            self.releases[1]["assets"][-1].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.matrix()

    def test_public_release_matches_manifest_even_if_all_windows_assets_go_missing(self):
        current = self.releases[1]
        archive = "todo-list-0.6.0-macos-universal-notarized.app.tar.gz"
        platforms = {}
        for key, filename in [("darwin-aarch64", archive), ("darwin-x86_64", archive),
                              ("windows-x86_64-nsis", installers("0.6.0", "nsis")[1]),
                              ("windows-x86_64-msi", installers("0.6.0", "msi")[1])]:
            platforms[key] = dict(url=f"https://github.com/{REPO}/releases/download/v0.6.0/{filename}",
                                  signature="signature")

        def add(name, content):
            current["assets"].append(dict(name=name, state="uploaded", size=len(content),
                                          digest="sha256:" + hashlib.sha256(content).hexdigest()))

        raw = json.dumps(dict(version="0.6.0", platforms=platforms)).encode()
        current["assets"].pop(0)
        add("latest.json", raw)
        add(archive, b"sample")
        for name in {p["url"].split("/")[-1] for p in platforms.values()}:
            add(name + ".sig", b"signature")
        verify_layout(current, "0.6.0", raw)
        with self.assertRaisesRegex(ValueError, "digest"):
            verify_layout(current, "0.6.0", raw + b" ")
        current["assets"] = [a for a in current["assets"] if "-windows-" not in a["name"]]
        with self.assertRaisesRegex(ValueError, "platform set"):
            verify_layout(current, "0.6.0", raw)

    def test_candidate_digest_and_policy(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            package = folder / installers("0.6.0", "nsis")[1]
            package.write_bytes(b"installer")
            (folder / (package.name + ".sha256")).write_text(f"{digest(package)}  {package.name}\n")
            self.assertEqual(candidate(folder, "0.6.0", "nsis", "unsigned"), package)
            with self.assertRaises(FileNotFoundError):
                candidate(folder, "0.6.0", "nsis", "signed")
            package.write_bytes(b"broken")
            with self.assertRaises(ValueError):
                candidate(folder, "0.6.0", "nsis", "unsigned")
