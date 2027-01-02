import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";

const workflow = name => readFileSync(".github/workflows/" + name + ".yml", "utf8");
const ci = workflow("ci");
const [preflight, frontend, native, required] = ci.split(/^  (?:frontend|native|required):$/m);

function temporaryDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), "desktop-ci-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only text edits to existing guides in the tested PR merge select docs", t => {
  const cwd = temporaryDirectory(t);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(cwd, "empty") };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "CI fixture");
  git("config", "user.email", "fixture@example.invalid");
  const blob = text => execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd, env, input: text, encoding: "utf8" }).trim();
  const put = (path, text, mode = "100644") => git("update-index", "--add", "--cacheinfo", [mode, blob(text), path].join(","));
  put("README.md", "before");
  put("docs/verification.md", "before");
  put("docs/release-notes/v1.0.0.md", "before");
  const base = git("commit-tree", git("write-tree"), "-m", "base");
  const plan = (override = {}) => {
    const tree = git("write-tree");
    const head = git("commit-tree", tree, "-p", base, "-m", "branch");
    const merge = git("commit-tree", tree, "-p", base, "-p", head, "-m", "merge");
    git("update-ref", "HEAD", merge);
    return execFileSync(process.execPath, [resolve("scripts/desktop-ci-scope.mjs")], {
      cwd, encoding: "utf8",
      env: { ...env, GITHUB_EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: head, ...override },
    }).trim();
  };
  assert.equal(plan(), "scope=full");
  put("README.md", "after");
  put("docs/verification.md", "after");
  assert.equal(plan(), "scope=docs");
  for (const override of [{ BASE_SHA: "" }, { HEAD_SHA: base }, { BASE_SHA: "f".repeat(40) },
    { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }]) {
    assert.equal(plan(override), "scope=full");
  }
  put("README.md", "binary\0data");
  assert.equal(plan(), "scope=full");
  put("README.md", "target", "120000");
  assert.equal(plan(), "scope=full");
  git("update-index", "--force-remove", "README.md");
  assert.equal(plan(), "scope=full");
  put("docs/new.md", "before");
  assert.equal(plan(), "scope=full");
  git("read-tree", base);
  put("docs/release-notes/v1.0.0.md", "after");
  assert.equal(plan(), "scope=full");
  git("read-tree", base);
  put("README.md", "after");
  put("src/file\nREADME.md", "code");
  assert.equal(plan(), "scope=full");
});

test("draft events allocate no jobs and full CI fans out after version, policy and format checks", () => {
  const draftGuard = /github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.draft == false/;
  assert.match(preflight, draftGuard);
  assert.match(required, draftGuard);
  assert.match(preflight, /ready_for_review, converted_to_draft/);
  assert.match(preflight, /cancel-in-progress: true/);
  assert.ok(preflight.includes("group: desktop-ci-${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}"));
  assert.match(preflight, /cargo fmt .*--all -- --check/);
  for (const job of [frontend, native]) {
    assert.match(job, /needs: preflight\n    if: needs.preflight.outputs.scope == 'full'/);
    assert.match(job, /uses: .\/.github\/actions\/setup-node-pnpm/);
  }
  assert.match(frontend, /pnpm build[\s\S]+pnpm test:ui/);
  assert.ok(native.includes("matrix: ${{ fromJSON(needs.preflight.outputs.matrix) }}"));
  assert.match(native, /cargo test .*--locked --release --target/);
  assert.match(native, /git diff --exit-code -- pnpm-lock.yaml src-tauri\/Cargo.lock/);
  assert.match(required, /needs: \[preflight, frontend, native\]/);
  assert.match(required, /if: always\(\)/);
  assert.match(required, /name: Desktop verification complete/);
});

test("manual feature branch builds can select a platform without narrowing required checks", t => {
  assert.match(preflight, /workflow_dispatch:\n    inputs:\n      branch_platform:[\s\S]+default: all\n        options: \[all, macos, windows\]\n  workflow_call:/);
  assert.ok(preflight.includes("BRANCH_PLATFORM: ${{ inputs.branch_platform }}"));
  for (const input of ["platform", "version"]) {
    assert.ok(preflight.includes(`      ${input}:\n        required: true\n        type: string`));
  }
  assert.match(preflight, /permissions:\n  contents: read/);
  assert.doesNotMatch(ci, /contents: write|secrets\.|environment:/);
  assert.ok(preflight.includes("matrix: ${{ steps.targets.outputs.matrix }}"));
  const step = preflight.split("id: targets\n")[1].split("run: |\n")[1].split("\n      - ")[0];
  const output = join(temporaryDirectory(t), "matrix");
  const run = changes => spawnSync("bash", ["-eo", "pipefail", "-c", step], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH, GITHUB_OUTPUT: output,
      GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
      VERSION: "0.6.0", REQUESTED_VERSION: "0.6.0", PLATFORM: "all", ...changes,
    },
  });
  const matrix = changes => {
    writeFileSync(output, "");
    const result = run(changes);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const data = readFileSync(output, "utf8");
    assert.match(data, /^matrix=.+\n$/);
    return JSON.parse(data.slice("matrix=".length)).include;
  };
  const mac = { os: "macos-15", target: "aarch64-apple-darwin", slug: "macos-arm64" };
  const windows = { os: "windows-2025", target: "x86_64-pc-windows-msvc", slug: "windows-x64" };
  assert.deepEqual(matrix({}), [mac, windows]);
  assert.deepEqual(matrix({ PLATFORM: "macos", REQUESTED_VERSION: "v0.6.0" }), [mac]);
  assert.deepEqual(matrix({ PLATFORM: "windows" }), [windows]);
  for (const event of ["pull_request", "push"]) {
    assert.deepEqual(matrix({ GITHUB_EVENT_NAME: event, PLATFORM: "macos" }), [mac, windows]);
  }
  const direct = { PLATFORM: "", REQUESTED_VERSION: "", GITHUB_REF: "refs/heads/topic" };
  assert.deepEqual(matrix(direct), [mac, windows]);
  assert.deepEqual(matrix({ ...direct, BRANCH_PLATFORM: "macos" }), [mac]);
  assert.deepEqual(matrix({ ...direct, BRANCH_PLATFORM: "windows" }), [windows]);
  assert.deepEqual(matrix({ ...direct, GITHUB_REF: "refs/heads/main", BRANCH_PLATFORM: "all" }), [mac, windows]);
  for (const event of ["pull_request", "push"]) {
    assert.deepEqual(matrix({ ...direct, GITHUB_EVENT_NAME: event, BRANCH_PLATFORM: "macos" }), [mac, windows]);
  }
  for (const ref of ["refs/heads/main", "refs/tags/v0.6.0"]) {
    assert.notEqual(run({ ...direct, GITHUB_REF: ref, BRANCH_PLATFORM: "macos" }).status, 0);
  }
  assert.notEqual(run({ ...direct, BRANCH_PLATFORM: "bad" }).status, 0);
  assert.notEqual(run({ BRANCH_PLATFORM: "macos" }).status, 0);
  for (const changes of [
    { GITHUB_REF: "refs/heads/topic" }, { GITHUB_REF: "refs/tags/main" },
    { PLATFORM: "" }, { PLATFORM: "linux" }, { PLATFORM: "macos\nwindows" },
    { REQUESTED_VERSION: "" }, { REQUESTED_VERSION: "0.7.0" }, { REQUESTED_VERSION: "v0.6.0-rc" },
  ]) assert.notEqual(run(changes).status, 0, JSON.stringify(changes));
});

test("version lookup cannot succeed with a missing lockfile or a failed command", t => {
  const cwd = temporaryDirectory(t);
  mkdirSync(join(cwd, "scripts"));
  mkdirSync(join(cwd, "src-tauri"));
  for (const path of ["scripts/ci-release.mjs", "package.json", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json"]) {
    copyFileSync(path, join(cwd, path));
  }
  const step = preflight.split("id: version\n")[1].split("run: |\n")[1].split("\n      - ")[0];
  const env = { ...process.env, GITHUB_OUTPUT: join(cwd, "output") };
  const run = () => spawnSync("bash", ["-eo", "pipefail", "-c", step], { cwd, env, encoding: "utf8" });
  const missing = run();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Cargo\.lock/);
  copyFileSync("src-tauri/Cargo.lock", join(cwd, "src-tauri/Cargo.lock"));
  assert.equal(run().status, 0);
  assert.match(readFileSync(env.GITHUB_OUTPUT, "utf8"), /^version=\d+\.\d+\.\d+\n$/);
});

test("the required job rejects failed, missing or unexpected results", () => {
  const gate = required.split("run: |\n")[1];
  const accepts = changes => spawnSync("bash", ["-eo", "pipefail", "-c", gate], {
    env: { GITHUB_EVENT_NAME: "pull_request", PREFLIGHT: "success", SCOPE: "full", FRONTEND: "success", NATIVE: "success", ...changes },
  }).status === 0;
  assert(accepts({}));
  for (const job of ["PREFLIGHT", "FRONTEND", "NATIVE"]) {
    for (const result of ["", "skipped", "cancelled", "failure"]) assert(!accepts({ [job]: result }));
  }
  assert(!accepts({ SCOPE: "" }));
  assert(!accepts({ SCOPE: "unknown" }));
  const docs = { SCOPE: "docs", FRONTEND: "skipped", NATIVE: "skipped" };
  assert(accepts(docs));
  for (const changes of [{ PREFLIGHT: "failure" }, { NATIVE: "failure" }, { FRONTEND: "cancelled" },
    { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }]) {
    assert(!accepts({ ...docs, ...changes }));
  }
});

const nativeSteps = native.split("\n      - ");
const cacheIndex = nativeSteps.findIndex(step => step.includes("uses: Swatinem/rust-cache@"));
const [install, restore, report, nativeTests] = nativeSteps.slice(cacheIndex - 1, cacheIndex + 3);

test("only a Cargo cache failure may be ignored before native tests", () => {
  assert.match(native, /timeout-minutes: 40\n/);
  assert.match(native, /RESTORE_TIMEOUT_MINUTES: '3'/);
  assert.match(install, /id: toolchain[\s\S]+rustc --version\n +echo "cache_start=\$\(date \+%s\)" >> "\$GITHUB_OUTPUT"/);
  assert.match(restore, /id: cargo_cache\n/);
  assert.ok(restore.includes("timeout-minutes: ${{ fromJSON(env.RESTORE_TIMEOUT_MINUTES) }}"));
  assert.match(restore, /continue-on-error: true\n +uses: Swatinem\/rust-cache@/);
  assert.doesNotMatch(ci.replace(restore, ""), /continue-on-error/);
  assert.ok(report.includes("CACHE_START: ${{ steps.toolchain.outputs.cache_start }}"));
  assert.ok(report.includes("CACHE_OUTCOME: ${{ steps.cargo_cache.outcome }}"));
  assert.ok(report.includes("CACHE_HIT: ${{ steps.cargo_cache.outputs.cache-hit }}"));
  assert.doesNotMatch(report + nativeTests, /\bif:|always\(\)|\|\| true/);
  assert.match(nativeTests, /run: cargo test .*--locked --release --target/);
  const packaging = nativeSteps.slice(cacheIndex + 3).join("\n");
  assert.deepEqual(packaging.match(/\bif: .*/g), ["if: runner.os == 'macOS'", "if: runner.os == 'Windows'"]);
  assert.match(packaging, /pnpm tauri build .*--locked[\s\S]+node scripts\/build-windows.mjs ci/);
  assert.match(packaging, /git diff --exit-code[\s\S]+ci-release.mjs stage ci[\s\S]+actions\/upload-artifact@/);
});

test("Cargo cache failures isolate partial files, while exact and partial restores remain usable", t => {
  const step = report.split("run: |\n")[1];
  for (const [outcome, hit, seconds, message, expected, blockMove] of [
    ["success", "true", 23, "exact hit", "keep"],
    ["success", "false", 8, "no exact hit", "keep"],
    ["failure", "", 5, "restore failed", "cold"],
    ["failure", "true", 180, "restore failed at or beyond timeout threshold", "cold"],
    ["success", "", 2, "missing result", "cold"],
    ["cancelled", "", 10, "", "stop"],
    ["skipped", "", 0, "", "stop"],
    ["failure", "", 181, "", "stop", true],
  ]) {
    const cwd = temporaryDirectory(t);
    const target = join(cwd, "src-tauri", "target");
    const runner = join(cwd, "runner temp");
    const envFile = join(cwd, "env");
    const summary = join(cwd, "summary");
    mkdirSync(target, { recursive: true });
    mkdirSync(runner);
    if (blockMove) writeFileSync(join(runner, "incomplete-target"), "occupied");
    writeFileSync(join(target, "artifact"), "cached");
    writeFileSync(envFile, "");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", step], {
      cwd, encoding: "utf8", env: {
        PATH: process.env.PATH, RUNNER_TEMP: runner, RUNNER_OS: "Windows",
        GITHUB_ENV: envFile, GITHUB_STEP_SUMMARY: summary, RESTORE_TIMEOUT_MINUTES: "3",
        CACHE_START: String(Math.floor(Date.now() / 1000) - seconds), CACHE_OUTCOME: outcome, CACHE_HIT: hit,
      },
    });
    if (expected === "stop") {
      assert.notEqual(result.status, 0);
      assert.equal(readFileSync(envFile, "utf8"), "");
      assert.equal(readFileSync(join(target, "artifact"), "utf8"), "cached");
      continue;
    }
    assert.equal(result.status, 0, result.stderr);
    assert.ok(readFileSync(summary, "utf8").includes(`— ${message}`), result.stdout);
    if (expected === "cold") {
      assert.equal(readFileSync(envFile, "utf8"), `SKIP_CARGO_CACHE_SAVE=true\nCARGO_HOME=${runner}/cargo-cold\n`);
      assert.deepEqual(readdirSync(join(runner, "cargo-cold")), []);
      assert.equal(existsSync(target), false);
    } else {
      assert.equal(readFileSync(envFile, "utf8"), "");
      assert.equal(readFileSync(join(target, "artifact"), "utf8"), "cached");
    }
  }
});

test("only successful main platform jobs can save Cargo dependencies, never the signing workflows", () => {
  assert.match(native, /uses: Swatinem\/rust-cache@[a-f0-9]{40}/);
  assert.match(native, /key: desktop-ci-\$\{\{ matrix.os \}\}-\$\{\{ matrix.target \}\}/);
  assert.match(native, /cache-bin: false\n +cache-workspace-crates: false\n +cache-on-failure: false/);
  assert.ok(restore.includes("save-if: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && env.SKIP_CARGO_CACHE_SAVE != 'true' }}"));
  for (const name of ["release", "mac-signing-verification"]) {
    const signed = workflow(name).replace("run: bash scripts/prepare-desktop-draft.sh",
      () => readFileSync("scripts/prepare-desktop-draft.sh", "utf8"));
    assert.doesNotMatch(signed, /rust-cache|actions\/cache/);
    const [before, after] = signed.split("environment: desktop-mac-signing");
    assert.match(before, /bash scripts\/verify-main-ci\.sh/);
    assert.match(after.split("secrets.")[0], /bash scripts\/verify-main-ci\.sh/);
    assert.match(signed, /pnpm test:ui/);
    const draft = signed.split("  draft-release:")[1].split("gh release create")[0];
    assert.match(draft, /actions: read/);
    assert.match(draft, /bash scripts\/verify-main-ci\.sh/);
  }
});

test("release requires the latest exact main push across pages, including after approval", t => {
  const cwd = temporaryDirectory(t);
  writeFileSync(join(cwd, "gh"), '#!/bin/bash\nprintf "%s" "$RESPONSE"\nexit "$API_STATUS"\n', { mode: 0o755 });
  const sha = "b".repeat(40);
  const ok = {
    id: 1, created_at: "2026-12-26T00:00:00Z", head_sha: sha, head_branch: "main",
    event: "push", name: "Desktop CI", status: "completed", conclusion: "success",
  };
  const accepts = (runs, apiStatus = 0, totals = []) => spawnSync("bash", ["scripts/verify-main-ci.sh", sha], {
    env: {
      PATH: cwd + delimiter + process.env.PATH, GITHUB_REPOSITORY: "local/fixture",
      RESPONSE: JSON.stringify(runs.map((run, i) => ({ total_count: totals[i] ?? runs.length, workflow_runs: [run] }))), API_STATUS: String(apiStatus),
    },
  }).status === 0;
  assert(accepts([ok]));
  assert(!accepts([]));
  assert(!accepts([ok], 1));
  assert(!accepts([ok], 0, [2]), "truncated response");
  assert(!accepts([ok, { ...ok, id: 2 }], 0, [2, 3]), "page counts disagree");
  assert(!accepts([{ ...ok, conclusion: "failure" }, ok]), "duplicate run ID");
  assert(!accepts([{ ...ok, id: 2, created_at: "", conclusion: "failure" }, ok]), "invalid ordering");
  assert(accepts([ok, { ...ok, id: 2, created_at: "2026-12-25T23:59:59Z", conclusion: "failure" }]));
  for (const change of [
    { status: "in_progress", conclusion: null }, { status: "queued", conclusion: null },
    { conclusion: "failure" }, { conclusion: "skipped" }, { conclusion: "cancelled" },
    { event: "pull_request" }, { event: "workflow_dispatch" }, { head_branch: "feature" },
    { head_sha: "a".repeat(40) }, { name: "Other CI" }, { id: null }, { id: -2 }, { id: 1.1 }, { created_at: "2026-14-99" },
  ]) assert(!accepts([{ ...ok, id: 2, ...change }, ok]), JSON.stringify(change));
});
