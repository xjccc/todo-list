#!/usr/bin/env bash
# Shared by protected CI prechecks and the Mac packaging step. Never print values.
set +x

require_macos_settings() {
  local name
  for name in "$@"; do
    if [ -z "${!name:-}" ]; then
      echo "::error::Missing required macOS signing setting $name" >&2
      return 1
    fi
  done
}

macos_notarization_mode() {
  if [ -n "${APPLE_API_ISSUER:-}${APPLE_API_KEY:-}${APPLE_API_KEY_P8:-}" ]; then
    # A partially configured API key is an error, even if legacy auth is present.
    require_macos_settings APPLE_API_ISSUER APPLE_API_KEY APPLE_API_KEY_P8 || return 1
    printf '%s\n' api
  else
    require_macos_settings APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID || return 1
    printf '%s\n' apple-id
  fi
}

validate_macos_signing_configuration() {
  require_macos_settings APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY || return 1
  case "$APPLE_SIGNING_IDENTITY" in
    "Developer ID Application:"*) ;;
    *) echo "::error::Developer ID Application identity is required" >&2; return 1 ;;
  esac
  macos_notarization_mode >/dev/null
}

prepare_macos_notarization_auth() {
  local mode="$1" work="$2"
  case "$mode" in
    api)
      # Tauri must see only the selected credential family; no retry or fallback.
      unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
      APPLE_API_KEY_PATH="$work/AuthKey.p8"
      (umask 077; printf '%s' "$APPLE_API_KEY_P8" > "$APPLE_API_KEY_PATH") || return 1
      unset APPLE_API_KEY_P8
      chmod 600 "$APPLE_API_KEY_PATH" || return 1
      if ! openssl pkey -in "$APPLE_API_KEY_PATH" -passin pass: -noout >/dev/null 2>&1; then
        echo "::error::APPLE_API_KEY_P8 must contain a valid unencrypted private key" >&2
        return 1
      fi
      export APPLE_API_KEY_PATH
      ;;
    apple-id)
      unset APPLE_API_ISSUER APPLE_API_KEY APPLE_API_KEY_P8 APPLE_API_KEY_PATH
      ;;
    *) echo "::error::Unexpected notarization authentication mode" >&2; return 1 ;;
  esac
}

submit_macos_notarization() {
  local mode="$1" dmg="$2"
  local -a auth
  case "$mode" in
    api) auth=(--key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER") ;;
    apple-id) auth=(--apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID") ;;
    *) echo "::error::Unexpected notarization authentication mode" >&2; return 1 ;;
  esac
  xcrun notarytool submit "$dmg" "${auth[@]}" --wait --timeout 30m --output-format json
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  validate_macos_signing_configuration
fi
