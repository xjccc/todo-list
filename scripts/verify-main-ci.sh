#!/usr/bin/env bash
# A PR or a dispatch for the same SHA cannot stand in for a push to main.
set -euo pipefail
sha="$1"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]

if ! gh api --method GET --paginate --slurp \
    "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs" \
    -f branch=main -f event=push -f head_sha="$sha" -f per_page=100 |
  jq -e --arg sha "$sha" '
    .[0].total_count as $total |
    select(all(.total_count == $total and (.workflow_runs | type == "array"))) |
    [.[].workflow_runs[]] |
    length > 0 and length == $total and (unique_by(.id) | length == $total) and
    all(.head_sha == $sha and .head_branch == "main" and
        .event == "push" and .name == "Desktop CI" and
        (.id | type == "number" and . > 0 and . == floor) and
        (.created_at | type == "string" and test("^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$"))) and
    (max_by(.created_at, .id) | .status == "completed" and .conclusion == "success")
  ' >/dev/null
then
  echo "::error::Latest Desktop CI push on main must have succeeded for $sha"
  exit 1
fi
