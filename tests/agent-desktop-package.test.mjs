import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkArchive, packagePlan, version } from "../scripts/prepare-agent-desktop.mjs";

test("macOS bundles the helper beside the CLI for both architectures", () => {
  const arm = "aarch64-apple-darwin";
  const intel = "x86_64-apple-darwin";
  for (const target of [arm, intel, "universal-apple-darwin"]) {
    assert.deepEqual(packagePlan(target), {
      os: "macos", targets: target.startsWith("universal") ? [arm, intel] : [target],
      files: ["agent-desktop", "agent-desktop-macos-helper"],
    });
  }
});

test("the Windows installer uses the x64 MSVC CLI and fails closed on unknown targets", () => {
  const target = "x86_64-pc-windows-msvc";
  assert.deepEqual(packagePlan(target), { os: "windows", targets: [target], files: ["agent-desktop.exe"] });
  assert.throws(() => packagePlan("unsupported"), /Unsupported/);
});

test("corrupt downloads and cache contents are rejected before extraction", () => {
  for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"]) {
    assert.throws(() => checkArchive(target, Buffer.from("damaged archive")), /checksum mismatch/);
  }
});

test("dev and packaging hooks prepare licensed resources in the runtime directory", () => {
  const read = path => readFileSync(new URL("../src-tauri/" + path, import.meta.url), "utf8");
  const { build, bundle } = JSON.parse(read("tauri.conf.json"));
  assert.equal(bundle.resources["resources/agent-desktop"], "agent-desktop");
  assert.match(build.beforeBuildCommand, /&& node scripts\/prepare-agent-desktop\.mjs$/);
  assert.match(build.beforeDevCommand, /^node scripts\/prepare-agent-desktop\.mjs &&/);
  assert.match(read("resources/agent-desktop/LICENSE"), /Apache License/);
  assert.ok(read("resources/agent-desktop/NOTICE.txt").includes("v" + version));
});
