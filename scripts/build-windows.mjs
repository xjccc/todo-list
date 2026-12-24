// The Windows pnpm script wrapper may consume a literal "--". Invoke the
// locked Tauri JS entry point directly, using argv rather than a shell.
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export function windowsBuildArguments(mode, configs = []) {
  assert(["ci", "release", "release-unsigned"].includes(mode), "Unexpected Windows package mode");
  assert.equal(configs.length, mode === "release" ? 2 : mode === "release-unsigned" ? 1 : 0, "Expected exact Windows configuration paths");
  assert(configs.every(value => typeof value === "string" && !!value && !value.startsWith("-")), "Invalid Windows configuration path");
  const args = ["build", "--ci", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis", "msi"];
  if (mode === "ci") args.push("--no-sign");
  // --no-sign also disables the Tauri updater signature. The unsigned release
  // loads only the updater config, without any Authenticode signing config.
  else for (const config of configs) args.push("--config", config);
  return [...args, "--", "--locked"];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, ...configs] = process.argv.slice(2);
  const cli = fileURLToPath(new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const result = spawnSync(process.execPath, [cli, ...windowsBuildArguments(mode, configs)], { cwd, shell: false, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
