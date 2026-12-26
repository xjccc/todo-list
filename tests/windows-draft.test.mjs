import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const cli = resolve("scripts/ci-release.mjs");
const tag = "v0.6.0";
const commit = "b".repeat(40);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function staged(t, signing) {
  const root = mkdtempSync(join(tmpdir(), "todo-windows-draft-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path, data) {
    writeFileSync(join(root, path), data);
  }
  mkdirSync(join(root, "src-tauri"));
  mkdirSync(join(root, "docs/release-notes"), { recursive: true });
  write("package.json", JSON.stringify({ name: "todo-list", version: tag.slice(1) }));
  write("src-tauri/tauri.conf.json", JSON.stringify({ version: tag.slice(1) }));
  const pkg = 'name = "todo-list"\nversion = "' + tag.slice(1) + '"\n';
  write("src-tauri/Cargo.toml", "[package]\n" + pkg);
  write("src-tauri/Cargo.lock", "[[package]]\n" + pkg);
  write("docs/release-notes/" + tag + ".md", "# " + tag + "\n\nTest notes.");
  const target = "x86_64-pc-windows-msvc";
  for (const [kind, name] of [["nsis", "test.exe"], ["msi", "test.msi"]]) {
    const dir = join("src-tauri", "target", target, "release", "bundle", kind);
    mkdirSync(join(root, dir), { recursive: true });
    write(join(dir, name), "synthetic-" + name);
    write(join(dir, name + ".sig"), "synthetic-signature-" + name);
  }
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
    assert.ifError(result.error);
    return result;
  }
  const stage = run("stage", signing === "unsigned" ? "release-unsigned" : "release", target, "packages");
  assert.equal(stage.status, 0, stage.stderr);
  return { run, write, packages: join(root, "packages") };
}

function reject(result, pattern) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

for (const signing of ["signed", "unsigned"]) {
  test("Windows-only " + signing + " verifies both installers, signatures and the exact prerelease receipt", t => {
    const { run, write, packages } = staged(t, signing);
    const result = run("verify-windows", tag, "packages", signing);
    assert.equal(result.status, 0, result.stderr);
    const base = "todo-list-0.6.0-windows-x64-" + signing;
    const installers = [base + "-setup.exe", base + ".msi"];
    const files = installers.flatMap(name => [name, name + ".sig"]).sort();
    const names = [...files, "SHA256SUMS.txt"].sort();
    assert.deepEqual(readdirSync(packages).filter(n => !n.endsWith(".sha256")).sort(), names);
    const bytes = name => readFileSync(join(packages, name));
    assert.equal(bytes("SHA256SUMS.txt").toString(), files.map(name => sha256(bytes(name)) + "  " + name + "\n").join(""));
    const body = run("body", tag, signing === "signed" ? "windows" : "windows-unsigned", commit);
    assert.equal(body.status, 0, body.stderr);
    for (const name of [...installers, tag + "-windows", commit]) assert(body.stdout.includes(name));
    assert.match(body.stdout, /预发布/);
    assert.match(body.stdout, signing === "signed" ? /已通过 Authenticode/ : /未做 Authenticode/);
    assert.doesNotMatch(body.stdout, /mac|公证|\.dmg|latest\.json/i);
    const assets = names.map(name => ({ name, size: bytes(name).length, digest: "sha256:" + sha256(bytes(name)) }));
    const valid = { tagName: tag + "-windows", isDraft: true, isPrerelease: true, assets };
    function receipt(changes = {}, mode = signing) {
      write("receipt.json", JSON.stringify({ ...valid, ...changes }));
      return run("receipt-windows", tag, "packages", "receipt.json", mode);
    }
    const ok = receipt();
    assert.equal(ok.status, 0, ok.stderr);
    reject(receipt({ tagName: tag }), /remote tag/);
    reject(receipt({ isDraft: false }), /draft/);
    reject(receipt({ isPrerelease: false }), /prerelease/);
    reject(receipt({ isPrerelease: undefined }), /prerelease/);
    reject(receipt({ assets: assets.slice(1) }), /incomplete/);
    reject(receipt({ assets: [...assets, { name: "latest.json" }] }), /unexpected/);
    reject(receipt({ assets: [{ ...assets[0], digest: undefined }, ...assets.slice(1)] }), /digest mismatch/);
    reject(receipt({ assets: [{ ...assets[1], size: 0 }, ...assets.slice(2), assets[0]] }), /size mismatch/);
    reject(receipt({}, signing === "signed" ? "unsigned" : "signed"), /incomplete/);
    reject(run("receipt-windows", tag, "packages", "receipt.json"), /signed or unsigned/);
  });
}

test("Windows-only packaging rejects mixed, unsigned-by-policy mismatch, missing or damaged files before writing sums", t => {
  const { run, write, packages } = staged(t, "unsigned");
  const verify = (...args) => run("verify-windows", tag, "packages", ...args);
  reject(verify(), /signed or unsigned/);
  reject(verify("untrusted"), /signed or unsigned/);
  reject(verify("signed"), /package list/);
  reject(run("verify-windows", "v0.6.1", "packages", "unsigned"), /Tag/);
  const extra = "extra.dmg";
  write("packages/" + extra, "mixed");
  reject(verify("unsigned"), /package list/);
  rmSync(join(packages, extra));
  const sig = "todo-list-0.6.0-windows-x64-unsigned.msi.sig";
  write("packages/" + sig, "changed");
  reject(verify("unsigned"), /Digest mismatch/);
  write("packages/" + sig, " ");
  write("packages/" + sig + ".sha256", sha256(" ") + "  " + sig + "\n");
  reject(verify("unsigned"), /Missing updater signature/);
  rmSync(join(packages, sig));
  reject(verify("unsigned"), /package list/);
  assert(!readdirSync(packages).includes("SHA256SUMS.txt"));
});
