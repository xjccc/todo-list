import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { projectVersion } from "./ci-release.mjs";

const targets = {
  macos: {
    os: "macos-15", test_target: "aarch64-apple-darwin",
    target: "universal-apple-darwin", slug: "macos-universal",
  },
  windows: {
    os: "windows-2025", test_target: "x86_64-pc-windows-msvc",
    target: "x86_64-pc-windows-msvc", slug: "windows-x64",
  },
};

const env = process.env;
const version = await projectVersion(process.cwd());
const tag = "v" + version;
const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.equal(commit, env.GITHUB_SHA, "Checkout must match the triggering commit");

// Use only fixed values in workflow outputs. A tag push always builds both platforms.
let mode = "draft";
let platform = "all";
if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
  assert.equal(env.GITHUB_REF_TYPE, "branch");
  assert.equal(env.GITHUB_REF, "refs/heads/main", "Select main for an online build");
  assert([version, tag].includes(env.REQUEST_VERSION), "Enter the current main version " + version);
  mode = env.REQUEST_MODE;
  platform = env.REQUEST_PLATFORM;
  assert(["internal", "draft"].includes(mode), "Unknown build mode");
  assert(platform === "all" || Object.hasOwn(targets, platform), "Unknown build platform");
} else {
  assert.equal(env.GITHUB_EVENT_NAME, "push");
  assert.equal(env.GITHUB_REF_TYPE, "tag");
  assert.equal(env.GITHUB_REF, "refs/tags/" + tag, "Tag must match project version");
}

const include = platform === "all" ? Object.values(targets) : [targets[platform]];
// A Windows-only preview must not reserve the stable tag or replace the desktop manifest.
const releaseTag = platform === "windows" ? tag + "-windows" : tag;
const plan = { version, tag, release_tag: releaseTag, commit, mode, platform, matrix: JSON.stringify({ include }) };
for (const [key, value] of Object.entries(plan)) console.log(key + "=" + value);
