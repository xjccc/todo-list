#!/usr/bin/env bash
# Freeze main and the release ref at preflight, after approval and at the write boundary.
set -euo pipefail
tag=${1:-}
commit=${2:-}
phase=${3:-pending}
if [[ ! "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-windows)?$ || ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Invalid release tag or commit"
  exit 1
fi
case "${GITHUB_EVENT_NAME:-}:${GITHUB_REF_TYPE:-}:${GITHUB_REF:-}" in
  "push:tag:refs/tags/$tag")
    [[ "$tag" != *-windows ]]
    phase=confirmed
    ;;
  workflow_dispatch:branch:refs/heads/main)
    test "$GITHUB_SHA" = "$commit"
    # Both the original dispatch and any re-run must have an administrator behind them.
    for actor in "${GITHUB_ACTOR:?}" "${GITHUB_TRIGGERING_ACTOR:?}"; do
      gh api "repos/$GITHUB_REPOSITORY/collaborators/$actor/permission" |
        jq -e '.permission == "admin"' >/dev/null || { echo "::error::Administrator required for a release"; exit 1; }
      if [ "$GITHUB_ACTOR" = "$GITHUB_TRIGGERING_ACTOR" ]; then break; fi
    done
    ;;
  *) echo "::error::Expected an approved tag push or a main dispatch"; exit 1 ;;
esac
test "$(git rev-parse HEAD)" = "$commit"
refs=$(git ls-remote --exit-code origin refs/heads/main "refs/tags/$tag" "refs/tags/$tag^{}")
main=$(awk '$2 == "refs/heads/main" {print $1}' <<< "$refs")
direct=$(awk -v ref="refs/tags/$tag" '$2 == ref {print $1}' <<< "$refs")
peeled=$(awk -v ref="refs/tags/$tag^{}" '$2 == ref {print $1}' <<< "$refs")
if [ "$main" != "$commit" ]; then
  echo "::error::Remote main no longer matches the frozen commit"
  exit 1
fi
case "$phase" in
  pending)
    test -z "$direct$peeled" || { echo "::error::Tag already exists. Never overwrite it."; exit 1; }
    ;;
  confirmed)
    if [ -z "$direct" ] || [ "${peeled:-$direct}" != "$commit" ]; then
      echo "::error::Release tag no longer matches the frozen commit"
      exit 1
    fi
    ;;
  *) exit 1 ;;
esac
