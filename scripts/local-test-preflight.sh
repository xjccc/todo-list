#!/usr/bin/env bash
# Read-only preflight for the existing Todo List repository. No installs,
# network requests, credentials, signing, release operations, or user files.
set -u
if [ "$#" -gt 1 ]; then
  printf 'Usage: bash scripts/local-test-preflight.sh [/path/to/todo-list]\n' >&2
  exit 2
fi
repo="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$repo" || exit 2
test -f package.json && test -f .github/workflows/ci.yml || exit 2
fail=0
check() {
  if "$@"; then printf 'PASS %s\n' "$*"; else printf 'FAIL %s\n' "$*"; fail=1; fi
}
if ! command -v node >/dev/null; then echo 'FAIL Node unavailable'; exit 1; fi
node_expected=$(sed -n "s/.*node-version: '\([^']*\)'.*/\1/p" .github/actions/setup-node-pnpm/action.yml)
pnpm_expected=$(node -p "require('./package.json').packageManager.replace(/^pnpm@/, '')")
rust_expected=$(sed -n "s/.*RUSTUP_TOOLCHAIN: '\([^']*\)'.*/\1/p" .github/workflows/ci.yml)
printf 'CI pins: Node=%s pnpm=%s Rust=%s\n' "$node_expected" "$pnpm_expected" "$rust_expected"
check test -n "$node_expected"
check test -n "$pnpm_expected"
check test -n "$rust_expected"
check test "$(node -p 'process.versions.node')" = "$node_expected"
pnpm_binary="${TODO_TEST_PNPM:-$(command -v pnpm 2>/dev/null || true)}"
# pnpm 12 is shipped as a native executable; wrappers such as Corepack or
# pnpm.mjs may download the missing binary even for --version. Probe only a
# local ELF/Mach-O/PE executable so preflight itself never provisions it.
is_native_binary() {
  node -e '
    const fs=require("node:fs");
    try {
      const fd=fs.openSync(process.argv[1],"r"), buf=Buffer.alloc(4);
      try { fs.readSync(fd,buf,0,4,0); } finally { fs.closeSync(fd); }
      const magic=buf.toString("hex");
      const native=["7f454c46","feedface","cefaedfe","feedfacf","cffaedfe","cafebabe","bebafeca","cafebabf","bfbafeca"].includes(magic)||magic.startsWith("4d5a");
      process.exit(native?0:1);
    } catch { process.exit(1); }
  ' "$1"
}
if [ -n "$pnpm_binary" ] && [ -x "$pnpm_binary" ] && is_native_binary "$pnpm_binary"; then
  actual_pnpm=$(COREPACK_ENABLE_NETWORK=0 npm_config_offline=true "$pnpm_binary" --version 2>/dev/null || true)
  check test "$actual_pnpm" = "$pnpm_expected"
else
  echo "FAIL pinned pnpm $pnpm_expected direct native executable required; set TODO_TEST_PNPM (wrappers are not invoked)"
  fail=1
fi
if [ -n "${BROWSER_EXECUTABLE:-}${TODO_CHROMIUM:-}" ]; then
  echo "INFO browser overrides set; exact CI Chromium smoke still uses bundled Playwright revision"
fi
playwright_expected=$(awk '/^      playwright:$/ {getline; getline; print $2; exit}' pnpm-lock.yaml)
playwright_installed=$(node -p "require('playwright/package.json').version" 2>/dev/null || true)
check test -n "$playwright_expected"
check test "$playwright_installed" = "$playwright_expected"
if node --input-type=module <<'JS'
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
console.log('Playwright:', require('playwright/package.json').version);
let browser;
try {
  browser = await chromium.launch({headless: true});
  const page = await browser.newPage();
  await page.setContent('<input aria-label="Smoke" value="ready">');
  if (await page.getByRole('textbox', {name: 'Smoke'}).inputValue() !== 'ready')
    throw new Error('DOM assertion failed');
  console.log('Bundled Chromium:', browser.version());
} catch (error) {
  console.error(String(error.message || error).split('\n')[0]);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
JS
then echo 'PASS Chromium actual launch and DOM smoke'; else echo 'FAIL Chromium dependency/cache/launch'; fail=1; fi
if [ -n "${TODO_TEST_RUST_BIN:-}" ]; then
  if [ ! -d "$TODO_TEST_RUST_BIN" ]; then
    echo 'FAIL TODO_TEST_RUST_BIN directory unavailable'
    fail=1
  else
    export PATH="$TODO_TEST_RUST_BIN:$PATH"
  fi
fi
rust_ready=false
host=""
installed=""
if [ -z "${TODO_TEST_RUST_BIN:-}" ] && command -v rustup >/dev/null &&
  rustup toolchain list | grep -Eq "^$rust_expected-" &&
  rustup run "$rust_expected" cargo --version &&
  rustup run "$rust_expected" rustfmt --version; then
  host=$(rustup run "$rust_expected" rustc -vV | sed -n 's/^host: //p')
  installed=$(rustup target list --installed --toolchain "$rust_expected")
  rust_ready=true
elif command -v cargo >/dev/null && command -v rustc >/dev/null && command -v rustfmt >/dev/null &&
  [ "$(rustc --version | awk '{print $2}')" = "$rust_expected" ] &&
  [ "$(cargo --version | awk '{print $2}')" = "$rust_expected" ]; then
  echo 'INFO standalone Rust components; verify archive hashes against official channel manifest separately'
  cargo --version
  rustfmt --version
  host=$(rustc -vV | sed -n 's/^host: //p')
  # A standalone host-only install cannot prove presence of other target stdlib.
  installed="$host"
  rust_ready=true
fi
if [ "$rust_ready" = true ]; then
  echo 'PASS pinned Cargo/rustc and rustfmt present'
  case "$(uname -s)" in
    Darwin)
      check test "$host" = aarch64-apple-darwin
      check grep -Fxq aarch64-apple-darwin <<< "$installed" ;;
    MINGW*|MSYS*|CYGWIN*)
      check test "$host" = x86_64-pc-windows-msvc
      check grep -Fxq x86_64-pc-windows-msvc <<< "$installed" ;;
    *)
      echo 'SKIP native Mac/Windows runtime verification: this is not a matching host' ;;
  esac
else
  echo "FAIL Rust $rust_expected (Cargo/rustfmt) unavailable"
  fail=1
fi
printf 'Preflight exit: %s (presence/smoke only; not a test-suite or release result)\n' "$fail"
exit "$fail"
