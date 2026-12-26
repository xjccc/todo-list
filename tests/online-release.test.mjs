import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const read = path => readFileSync(path, "utf8");
const workflow = read(".github/workflows/release.yml");
const version = JSON.parse(read("package.json")).version;
const tag = "v" + version;
const success = result => assert.equal(result.status, 0, result.stdout + result.stderr);
const failure = result => assert.notEqual(result.status, 0, result.stdout + result.stderr);

test("the dispatch keeps internal builds isolated and only the verified draft job has write access", () => {
  const [preflight, internal, sign, upgrade, draft] = workflow.split(/^  (?:internal|sign|upgrade|draft-release):$/m);
  assert.match(preflight, /workflow_dispatch:[\s\S]+options: \[all, macos, windows\][\s\S]+options: \[draft, internal\]/);
  assert.match(preflight, /node scripts\/desktop-release-plan.mjs >> "\$GITHUB_OUTPUT"/);
  assert.match(internal, /mode == 'internal'[\s\S]*uses: \.\/\.github\/workflows\/ci.yml/);
  assert.doesNotMatch(internal, /secrets|environment:|write/);
  assert.match(sign, /mode == 'draft'/);
  assert.match(sign, /matrix: .*fromJSON\(needs.preflight.outputs.matrix\)/);
  assert.match(upgrade, /needs: \[preflight, sign\]/);
  assert.match(upgrade, /uses: \.\/\.github\/workflows\/upgrade\.yml/);
  assert.doesNotMatch(upgrade, /secrets|environment:|write/);
  assert.match(draft, /needs: \[preflight, sign, upgrade\][\s\S]*contents: write/);
  assert.equal(workflow.match(/contents: write/g).length, 1);
  assert.match(draft, /group: desktop-draft-write/);
  assert.match(read(".github/workflows/mac-signing-verification.yml"), /group: desktop-draft-write/);
});

test("desktop installation checks are read-only and gate both draft writers", () => {
  const mac = read(".github/workflows/mac-signing-verification.yml");
  assert.match(mac, /upgrade:\n    if: inputs.prepare_release_draft[\s\S]*candidate: legacy-mac/);
  assert.match(mac, /draft-release:[\s\S]*needs: \[preflight, sign-mac, upgrade\]/);
  const check = read(".github/workflows/upgrade.yml");
  assert.match(check, /release:\n    types: \[published\]/);
  assert.match(check, /!github.event.release.prerelease/);
  assert.match(check, /workflow_call:/);
  assert.match(check, /workflow_dispatch:/);
  assert.match(check, /github.run_attempt/);
  assert.match(check, /contents: read/);
  assert.doesNotMatch(check, /pull_request:|push:|contents: write|environment:|secrets\.|continue-on-error|cargo |pnpm /);
});

// Simulate only GitHub's API. The job scripts, Git repository, tags and asset digests are real.
const fakeGh = [
  "#!/bin/bash",
  "set -euo pipefail",
  'echo "$*" >> calls',
  'case "$*" in',
  '  *collaborators/viewer/permission) echo \'{"permission":"read"}\' ;;',
  '  *collaborators/admin/permission) echo \'{"permission":"admin"}\' ;;',
  '  *ci.yml/runs*)',
  '    if [[ "$FAULT" == ci || ( "$FAULT" == late-ci && -f uploaded ) ]]; then exit 1; fi',
  '    cat ci.json ;;',
  '  "api repos/test/app/releases --paginate --slurp")',
  '    if [[ -f uploaded || "$FAULT" == duplicate ]]; then cat list.json; else echo "[[]]"; fi ;;',
  '  "release create "*)',
  '    test "$3" = "$RELEASE_TAG"',
  '    test ! -f uploaded',
  '    for arg in "$@"; do if [[ "$arg" == packages/* ]]; then echo "$arg" >> uploaded; fi; done',
  '    node make-receipt.cjs ;;',
  '  "api repos/test/app/releases/12") cat receipt.json ;;',
  '  "api --method POST repos/test/app/git/refs -f ref=refs/tags/$RELEASE_TAG -f sha=$COMMIT")',
  '    if [[ "$FAULT" == denied ]]; then exit 1; fi',
  '    git --git-dir=remote.git update-ref "refs/tags/$RELEASE_TAG" "$COMMIT" "" ;;',
  '  *) echo "Unexpected call: $*" >&2; exit 2 ;;',
  "esac",
].join("\n");

function fixture(t, platform = "all", event = "workflow_dispatch", signing = "unsigned") {
  const dir = mkdtempSync(join(tmpdir(), "desktop-dispatch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = file => join(dir, file);
  const releaseTag = platform === "windows" ? tag + "-windows" : tag;
  const env = {
    PATH: dir + delimiter + process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path("empty"),
    GITHUB_REF: event === "push" ? "refs/tags/" + tag : "refs/heads/main",
    GITHUB_REF_TYPE: event === "push" ? "tag" : "branch", GITHUB_EVENT_NAME: event,
    GITHUB_ACTOR: "admin", GITHUB_TRIGGERING_ACTOR: "admin", GITHUB_REPOSITORY: "test/app",
    GITHUB_STEP_SUMMARY: path("summary"), RUNNER_TEMP: dir, FAULT: "",
    REQUEST_VERSION: version, REQUEST_PLATFORM: platform, REQUEST_MODE: "draft",
    PLATFORM: platform, TAG: tag, RELEASE_TAG: releaseTag, WINDOWS_SIGNING_MODE: signing,
  };
  const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore","pipe","pipe"] }).trim();
  const run = (args, changes = {}) => spawnSync(args[0], args.slice(1), {
    cwd: dir, env: { ...env, ...changes }, encoding: "utf8",
  });
  for (const directory of ["src-tauri", "docs/release-notes", "scripts", "packages"]) mkdirSync(path(directory), { recursive: true });
  const notes = "docs/release-notes/" + tag + ".md";
  const files = ["package.json", "src-tauri/Cargo.lock", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json",
    "scripts/ci-release.mjs", "scripts/desktop-release-plan.mjs", "scripts/verify-main-ci.sh",
    "scripts/verify-release-ref.sh", "scripts/prepare-desktop-draft.sh"];
  for (const file of files) copyFileSync(file, path(file));
  writeFileSync(path(notes), "# " + tag + "\n\nSynthetic online release notes.\n");
  git("init", "--initial-branch=main");
  git("add", "--", notes);
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-m", "candidate");
  const commit = git("rev-parse", "HEAD");
  env.GITHUB_SHA = env.COMMIT = commit;
  git("init", "--bare", "remote.git");
  git("remote", "add", "origin", path("remote.git"));
  git("push", "origin", "main");
  if (event === "push") git("--git-dir=remote.git", "update-ref", "refs/tags/" + tag, commit);
  writeFileSync(path("gh"), fakeGh, { mode: 0o755 });
  writeFileSync(path("make-receipt.cjs"), makeReceipt);
  writeFileSync(path("list.json"), JSON.stringify([[], [{ id: 12, tag_name: releaseTag }]]));
  writeFileSync(path("ci.json"), JSON.stringify([{ total_count: 1, workflow_runs: [{
    id: 1, head_sha: commit, head_branch: "main", event: "push", name: "Desktop CI",
    status: "completed", conclusion: "success", created_at: "2026-12-26T10:00:00Z",
  }] }]));
  const suffixes = [];
  if (platform !== "windows") suffixes.push("macos-universal-notarized.dmg", "macos-universal-notarized.app.tar.gz");
  if (platform !== "macos") suffixes.push("windows-x64-" + signing + "-setup.exe", "windows-x64-" + signing + ".msi");
  for (const suffix of suffixes) {
    for (const ext of suffix.endsWith(".dmg") ? [""] : ["", ".sig"]) {
      const file = "todo-list-" + version + "-" + suffix + ext;
      const digest = createHash("sha256").update(file).digest("hex");
      writeFileSync(path("packages/" + file), file);
      writeFileSync(path("packages/" + file + ".sha256"), digest + "  " + file + "\n");
    }
  }
  return {
    git, path, commit, releaseTag,
    plan: (changes) => run([process.execPath, "scripts/desktop-release-plan.mjs"], changes),
    guard: (changes) => run(["bash", "scripts/verify-release-ref.sh", releaseTag, commit], changes),
    draft: (fault) => run(["bash", "scripts/prepare-desktop-draft.sh"], { FAULT: fault || "" }),
  };
}

const makeReceipt = String.raw`const fs = require("node:fs");
const env = process.env;
const assets = fs.readFileSync("uploaded", "utf8").trim().split("\n").map(file => {
  const bytes = fs.readFileSync(file);
  const hash = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  return { name: file.split("/")[1], state: "uploaded", size: bytes.length, digest: "sha256:" + hash };
});
if (env.FAULT === "hash") assets[0].digest = "bad";
if (env.FAULT === "missing") assets.pop();
fs.writeFileSync("receipt.json", JSON.stringify({
  id: 12, tag_name: env.RELEASE_TAG, draft: true, prerelease: env.PLATFORM === "windows",
  target_commitish: env.FAULT === "target" ? "main" : env.COMMIT, assets,
}));`;

test("internal, dispatch and tag plans accept only exact main revisions, versions and supported choices", t => {
  const f = fixture(t);
  for (const mode of ["internal", "draft"]) {
    for (const platform of ["all", "macos", "windows"]) {
      const result = f.plan({ REQUEST_VERSION: tag, REQUEST_MODE: mode, REQUEST_PLATFORM: platform });
      success(result);
      const plan = Object.fromEntries(result.stdout.trim().split("\n").map(line => line.split("=")));
      assert.equal(plan.version, version);
      assert.equal(plan.release_tag, platform === "windows" ? tag + "-windows" : tag);
      assert.equal(plan.commit, f.commit);
      assert.equal(plan.mode, mode);
      assert.deepEqual(JSON.parse(plan.matrix).include.map(t => t.os),
        platform === "all" ? ["macos-15", "windows-2025"] : [platform === "macos" ? "macos-15" : "windows-2025"]);
    }
  }
  for (const changes of [
    { REQUEST_VERSION: "" }, { REQUEST_VERSION: version + "\nmode=draft" }, { REQUEST_VERSION: "00.1.0" },
    { REQUEST_MODE: "publish" }, { REQUEST_PLATFORM: "constructor" }, { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REF: "refs/heads/dev" }, { GITHUB_SHA: "a".repeat(40) }, { GITHUB_REF_TYPE: "tag" },
  ]) failure(f.plan(changes));
});

test("web releases reject non-admin dispatches and re-runs, existing tags and stale main", t => {
  const f = fixture(t);
  success(f.guard());
  for (const changes of [{ GITHUB_ACTOR: "viewer" }, { GITHUB_TRIGGERING_ACTOR: "viewer" },
    { GITHUB_REF: "refs/heads/dev" }, { GITHUB_SHA: "b".repeat(40) }]) failure(f.guard(changes));
  f.git("--git-dir=remote.git", "update-ref", "refs/tags/" + tag, f.commit);
  failure(f.guard());
  f.git("--git-dir=remote.git", "update-ref", "-d", "refs/tags/" + tag);
  f.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "later");
  f.git("push", "origin", "main");
  f.git("checkout", "--detach", f.commit);
  failure(f.guard());
});

for (const [platform, event, signing] of [
  ["all", "workflow_dispatch", "unsigned"], ["macos", "workflow_dispatch", "unsigned"],
  ["windows", "workflow_dispatch", "signed"], ["all", "push", "signed"],
]) {
  test(event + " " + platform + " prepares a complete private draft and verifies the exact remote tag", t => {
    const f = fixture(t, platform, event, signing);
    success(f.plan());
    success(f.draft());
    assert.equal(f.git("--git-dir=remote.git", "rev-parse", "refs/tags/" + f.releaseTag), f.commit);
    const calls = read(f.path("calls"));
    const create = calls.split("\n").find(line => line.startsWith("release create "));
    assert.match(create, / --draft /);
    assert.equal(create.includes("--prerelease"), platform === "windows");
    assert.equal(create.includes("latest.json"), platform !== "windows");
    assert.equal(create.includes("--verify-tag"), event === "push");
    assert.equal(create.includes("--target " + f.commit), event === "workflow_dispatch");
    assert.equal((calls.match(/--method POST/g) || []).length, event === "push" ? 0 : 1);
    assert.equal(read(f.path("uploaded")).trim().split("\n").length, platform === "all" ? 9 : 5);
    assert.match(read(f.path("summary")), /草稿已核验/);
    if (event === "workflow_dispatch") failure(f.guard());
  });
}

test("failed checks, partial drafts and denied writes never leave a new tag or report success", t => {
  for (const fault of ["ci", "duplicate", "missing", "hash", "target", "late-ci", "denied"]) {
    const f = fixture(t);
    failure(f.draft(fault));
    assert.equal(f.git("ls-remote", "origin", "refs/tags/" + tag), "", fault);
    assert.equal(existsSync(f.path("summary")), false, fault);
    const calls = read(f.path("calls"));
    assert.equal(calls.includes("release create"), !["ci", "duplicate"].includes(fault), fault);
    assert.equal(calls.includes("--method POST"), fault === "denied", fault);
  }
});
