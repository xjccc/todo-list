// The native build is the only place that fetches code. Pin the release assets
// themselves, independently of any checksums served with a later download.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const version = "1.4.1";
const armMac = "aarch64-apple-darwin";
const intelMac = "x86_64-apple-darwin";
const windows = "x86_64-pc-windows-msvc";
const sha256 = {
  [armMac]: "2954c39e95c9091092f3a7422be3c996cb272022dcc4e1bbe4ebb2263f61c038",
  [intelMac]: "d8d0b4705f353ac666c4ce775c72d2d196c16d63514aa75a36b6a903b9f77710",
  [windows]: "6eedf935ad62b73bd8fe2ce029d870694455f9a0b26bc5a548d4e0eebf8a0f7d",
};
const macFiles = ["agent-desktop", "agent-desktop-macos-helper"];
const winFiles = ["agent-desktop.exe"];
const tauri = fileURLToPath(new URL("../src-tauri/", import.meta.url));

export function packagePlan(target) {
  if (target === windows) return { os: "windows", targets: [windows], files: winFiles };
  if (target === armMac || target === intelMac) return { os: "macos", targets: [target], files: macFiles };
  if (target === "universal-apple-darwin") return { os: "macos", targets: [armMac, intelMac], files: macFiles };
  throw new Error(`Unsupported agent-desktop target: ${target}`);
}

export function checkArchive(target, archive) {
  assert.equal(createHash("sha256").update(archive).digest("hex"), sha256[target],
    `agent-desktop ${target} checksum mismatch`);
}

function unpack(target, cache, work) {
  const name = `agent-desktop-v${version}-${target}.tar.gz`;
  const path = join(cache, name);
  const cached = existsSync(path);
  const archive = cached ? readFileSync(path) : execFileSync("curl", [
    "--disable", "--proto", "=https", "--fail", "--silent", "--show-error",
    "--location", "--retry", "2", "--max-time", "60",
    `https://github.com/vercel-labs/agent-desktop/releases/download/v${version}/${name}`,
  ], { maxBuffer: 8 * 1024 * 1024 });
  checkArchive(target, archive);
  if (!cached) writeFileSync(path, archive, { flag: "wx" });
  const output = join(work, target);
  mkdirSync(output);
  execFileSync("tar", ["-xzf", "-"], { cwd: output, input: archive });
  assert.deepEqual(readdirSync(output).sort(), packagePlan(target).files);
  return output;
}

function signMac(path, universal) {
  if (universal) execFileSync("lipo", [path, "-verify_arch", "arm64", "x86_64"]);
  chmodSync(path, 0o755);
  const identity = process.env.APPLE_SIGNING_IDENTITY || "-";
  const options = identity === "-" ? [] : ["--timestamp", "--options", "runtime"];
  execFileSync("codesign", ["--force", "--sign", identity, ...options, path]);
  execFileSync("codesign", ["--verify", "--strict", path]);
}

function prepare(target) {
  const { os, targets, files } = packagePlan(target);
  const resources = join(tauri, "resources", "agent-desktop");
  const cache = join(tauri, "target", "agent-desktop");
  mkdirSync(cache, { recursive: true });
  const work = mkdtempSync(join(cache, "build-"));
  try {
    const dirs = targets.map(t => unpack(t, cache, work));
    for (const name of files) {
      const output = join(work, name);
      const inputs = dirs.map(dir => join(dir, name));
      if (inputs.length === 1) copyFileSync(inputs[0], output);
      else execFileSync("lipo", ["-create", ...inputs, "-output", output]);
      if (os === "macos") signMac(output, inputs.length > 1);
    }

    // Exercise only the CLI contract, without asking for desktop permissions.
    const result = JSON.parse(execFileSync(join(work, files[0]), ["version"], {
      encoding: "utf8", timeout: 15000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, AGENT_DESKTOP_HOME: join(work, "state") },
    }));
    assert.equal(result.ok, true);
    assert.equal(result.command, "version");
    assert.equal(result.version, "2.7");
    assert.equal(result.data.version, version);
    assert.equal(result.data.os, os);

    for (const name of [...winFiles, ...macFiles]) rmSync(join(resources, name), { force: true });
    for (const name of files) copyFileSync(join(work, name), join(resources, name));
    assert.deepEqual(readdirSync(resources).sort(), ["LICENSE", "NOTICE.txt", ...files].sort());
    console.log(`Verified agent-desktop ${version} for ${target}: ${files.join(", ")}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.platform === "win32") prepare(process.env.TAURI_ENV_TARGET_TRIPLE || windows);
  else if (process.platform === "darwin") prepare(process.env.TAURI_ENV_TARGET_TRIPLE || "universal-apple-darwin");
  else console.log("agent-desktop is packaged for macOS and Windows only.");
}
