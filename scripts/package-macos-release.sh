#!/usr/bin/env bash
# Executed only by explicit protected signing workflows on a fresh Mac runner.
set -euo pipefail
# Protect secrets even when invoked from a debugging shell.
set +x
source scripts/macos-notarization-auth.sh
validate_macos_signing_configuration
notary_mode=$(macos_notarization_mode)
require_single_bundle() {
  local label="$1"
  shift
  if [ "$#" -ne 1 ]; then
    echo "::error::Expected exactly one $label; found $#" >&2
    return 1
  fi
  printf '%s\n' "$1"
}
require_bundle_directory() {
  if [ ! -d "$2" ]; then
    echo "::error::Expected $1 directory" >&2
    return 1
  fi
}
require_nonempty_bundle_file() {
  if [ ! -f "$2" ] || [ ! -s "$2" ]; then
    echo "::error::Expected nonempty $1 file" >&2
    return 1
  fi
}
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
# Tauri only archives and retains the macOS .app for the updater when the app
# bundle is an explicit target. The DMG alone removes the intermediary app.
pnpm tauri build --ci --target universal-apple-darwin --bundles app,dmg --config "$work/updater.json" -- --locked
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
bundle=src-tauri/target/universal-apple-darwin/release/bundle
shopt -s nullglob
app=$(require_single_bundle 'retained macOS .app bundle' "$bundle/macos/"*.app)
dmg=$(require_single_bundle 'macOS .dmg installer' "$bundle/dmg/"*.dmg)
archive=$(require_single_bundle 'macOS .app.tar.gz updater archive' "$bundle/macos/"*.app.tar.gz)
require_bundle_directory 'macOS .app bundle' "$app"
require_nonempty_bundle_file 'macOS .dmg installer' "$dmg"
require_nonempty_bundle_file 'macOS updater archive' "$archive"
require_nonempty_bundle_file 'macOS updater signature' "$archive.sig"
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
mounted=$(require_single_bundle 'mounted macOS .app bundle' "$mount/"*.app)
require_bundle_directory 'mounted macOS .app bundle' "$mounted"
codesign --verify --deep --strict "$mounted"
xcrun stapler validate "$mounted"
exec_name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$mounted/Contents/Info.plist")
arches=$(lipo -archs "$mounted/Contents/MacOS/$exec_name")
grep -qw arm64 <<< "$arches"
grep -qw x86_64 <<< "$arches"

# Verify the actual signed updater payload also contains the notarized universal app.
mkdir "$work/updater-extracted"
tar -xzf "$archive" -C "$work/updater-extracted"
update=$(require_single_bundle 'extracted updater .app bundle' "$work/updater-extracted/"*.app)
require_bundle_directory 'extracted updater .app bundle' "$update"
codesign --verify --deep --strict "$update"
xcrun stapler validate "$update"
exec_name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$update/Contents/Info.plist")
arches=$(lipo -archs "$update/Contents/MacOS/$exec_name")
grep -qw arm64 <<< "$arches"
grep -qw x86_64 <<< "$arches"
