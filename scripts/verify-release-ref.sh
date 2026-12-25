#!/usr/bin/env bash
# Check an immutable candidate against the trusted remote before signing or draft creation.
set -euo pipefail

tag="${1:-}"
commit="${2:-}"
if [[ ! "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ || ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Invalid stable release tag or commit"
  exit 1
fi
if [ "${GITHUB_EVENT_NAME:-}" != push ] || [ "${GITHUB_REF_TYPE:-}" != tag ] || [ "${GITHUB_REF:-}" != "refs/tags/$tag" ]; then
  echo "::error::Release signing requires the approved tag push"
  exit 1
fi
test "$(git rev-parse HEAD)" = "$commit"

# Fetch the main ref and both forms of this exact tag in one observation.
refs=$(git ls-remote --exit-code origin refs/heads/main "refs/tags/$tag" "refs/tags/$tag^{}")
main=$(awk '$2 == "refs/heads/main" {print $1}' <<< "$refs")
direct=$(awk -v ref="refs/tags/$tag" '$2 == ref {print $1}' <<< "$refs")
peeled=$(awk -v ref="refs/tags/$tag^{}" '$2 == ref {print $1}' <<< "$refs")
if [ "$main" != "$commit" ] || [ -z "$direct" ] || [ "${peeled:-$direct}" != "$commit" ]; then
  echo "::error::Release main or tag no longer matches the frozen commit"
  exit 1
fi
