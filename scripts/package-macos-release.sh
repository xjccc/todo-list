#!/usr/bin/env bash
# Executed only by explicit protected signing workflows on a fresh Mac runner.
set -euo pipefail
# Protect secrets even when invoked from a debugging shell.
set +x
source scripts/macos-notarization-auth.sh
validate_macos_signing_configuration
notary_mode=$(macos_notarization_mode)
umask 077
work=$(mktemp -d "${RUNNER_TEMP:?}/todo-mac-sign.XXXXXX")
keychain="$work/build.keychain-db"
p12="$work/certificate.p12"
mount="$work/mounted"
cleanup() {
  hdiutil detach "$mount" >/dev/null 2>&1 || true
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$mount"
prepare_macos_notarization_auth "$notary_mode" "$work"
password=$(openssl rand -hex 32)
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$p12"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security import "$p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
rm -f "$p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain"
security default-keychain -d user -s "$keychain"
security find-identity -v -p codesigning "$keychain" | grep -Fq "$APPLE_SIGNING_IDENTITY"
# Tauri uses the already imported Developer ID and notarizes the .app.
# Remove the certificate material from the later child process environment.
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
node scripts/update-release-config.mjs "$work/updater.json"
pnpm tauri build --ci --target universal-apple-darwin --bundles dmg --config "$work/updater.json" -- --locked
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
bundle=src-tauri/target/universal-apple-darwin/release/bundle
shopt -s nullglob
apps=("$bundle/macos/"*.app)
dmgs=("$bundle/dmg/"*.dmg)
test "${#apps[@]}" = 1 && test "${#dmgs[@]}" = 1
app="${apps[0]}"
dmg="${dmgs[0]}"
codesign --verify --deep --strict "$app"
codesign -dv --verbose=4 "$app" 2>&1 | grep -Fq 'Authority=Developer ID Application:'
xcrun stapler validate "$app"
# Also sign and notarize the actual outer DMG. No unsigned fallback.
codesign --force --sign "$APPLE_SIGNING_IDENTITY" --timestamp "$dmg"
submit_macos_notarization "$notary_mode" "$dmg" > "$work/notary.json"
node -e 'if (JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).status !== "Accepted") process.exit(1)' "$work/notary.json"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
codesign --verify --strict "$dmg"
# Inspect the app the installer actually contains, not only the build folder.
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount" >/dev/null
mounted=("$mount/"*.app)
test "${#mounted[@]}" = 1
codesign --verify --deep --strict "${mounted[0]}"
xcrun stapler validate "${mounted[0]}"
exec_name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "${mounted[0]}/Contents/Info.plist")
arches=$(lipo -archs "${mounted[0]}/Contents/MacOS/$exec_name")
grep -qw arm64 <<< "$arches"
grep -qw x86_64 <<< "$arches"

# Verify the actual signed updater payload also contains the notarized universal app.
archives=("$bundle/macos/"*.app.tar.gz)
test "${#archives[@]}" = 1 && test -s "${archives[0]}.sig"
mkdir "$work/updater-extracted"
tar -xzf "${archives[0]}" -C "$work/updater-extracted"
updates=("$work/updater-extracted/"*.app)
test "${#updates[@]}" = 1
codesign --verify --deep --strict "${updates[0]}"
xcrun stapler validate "${updates[0]}"
exec_name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "${updates[0]}/Contents/Info.plist")
arches=$(lipo -archs "${updates[0]}/Contents/MacOS/$exec_name")
grep -qw arm64 <<< "$arches"
grep -qw x86_64 <<< "$arches"
