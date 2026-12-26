#!/usr/bin/env bash
# Runs only after the protected signing jobs. Never replace a release, tag or asset.
set -euo pipefail
notes="$RUNNER_TEMP/desktop-release-notes.md"
receipt="$RUNNER_TEMP/desktop-release-receipt.json"
remote="$RUNNER_TEMP/desktop-release.json"
prerelease=false
assets=(packages/*.sig packages/SHA256SUMS.txt)
options=()
case "$PLATFORM" in
  all)
    test "$RELEASE_TAG" = "$TAG"
    assets+=(packages/*.dmg packages/*.exe packages/*.msi packages/*.app.tar.gz packages/latest.json)
    case "$WINDOWS_SIGNING_MODE" in
      signed)
        node scripts/ci-release.mjs verify "$TAG" packages
        node scripts/ci-release.mjs body "$TAG" desktop "$COMMIT" > "$notes"
        ;;
      unsigned)
        node scripts/ci-release.mjs verify-unsigned "$TAG" packages
        node scripts/ci-release.mjs body "$TAG" desktop-unsigned "$COMMIT" > "$notes"
        ;;
      *) exit 1 ;;
    esac
    ;;
  macos)
    test "$RELEASE_TAG" = "$TAG"
    assets+=(packages/*.dmg packages/*.app.tar.gz packages/latest.json)
    node scripts/ci-release.mjs verify-macos "$TAG" packages
    node scripts/ci-release.mjs body "$TAG" macos "$COMMIT" > "$notes"
    ;;
  windows)
    test "$RELEASE_TAG" = "$TAG-windows"
    assets+=(packages/*.exe packages/*.msi)
    prerelease=true
    options+=(--prerelease --latest=false)
    node scripts/ci-release.mjs verify-windows "$TAG" packages "$WINDOWS_SIGNING_MODE"
    body=windows
    if [ "$WINDOWS_SIGNING_MODE" = unsigned ]; then body=windows-unsigned; fi
    node scripts/ci-release.mjs body "$TAG" "$body" "$COMMIT" > "$notes"
    ;;
  *) exit 1 ;;
esac

case "$GITHUB_EVENT_NAME" in
  push) test "$PLATFORM" = all; options+=(--verify-tag) ;;
  workflow_dispatch) options+=(--target "$COMMIT") ;;
  *) exit 1 ;;
esac
git cat-file -e "$COMMIT:docs/release-notes/$TAG.md"
git diff --exit-code "$COMMIT" -- "docs/release-notes/$TAG.md"
bash scripts/verify-main-ci.sh "$COMMIT"
bash scripts/verify-release-ref.sh "$RELEASE_TAG" "$COMMIT"

# The write token sees private drafts as well as published releases.
releases="repos/$GITHUB_REPOSITORY/releases"
gh api "$releases" --paginate --slurp |
  jq -e --arg tag "$RELEASE_TAG" 'length > 0 and all(.[]; type == "array" and all(.[]; (.tag_name | type == "string") and .tag_name != $tag))' >/dev/null ||
  { echo "::error::Release already exists or could not be checked"; exit 1; }
gh release create "$RELEASE_TAG" "${assets[@]}" "${options[@]}" \
  --draft --title "桌面待办清单 $RELEASE_TAG" --notes-file "$notes"

# The public tag endpoint may not resolve an unpublished draft.
release_id=$(gh api "$releases" --paginate --slurp |
  jq -er --arg tag "$RELEASE_TAG" '[.[][] | select(.tag_name == $tag)] |
    if length == 1 and (.[0].id | type == "number" and . > 0) then .[0].id else error("Expected a unique release") end')
gh api "$releases/$release_id" > "$remote"
jq -e --arg tag "$RELEASE_TAG" --arg sha "$COMMIT" --arg event "$GITHUB_EVENT_NAME" \
  --argjson id "$release_id" --argjson preview "$prerelease" '
    .id == $id and .tag_name == $tag and .draft == true and .prerelease == $preview and
    ($event == "push" or .target_commitish == $sha) and
    (.assets | all(.state == "uploaded" and ($event == "push" or (.digest | type == "string" and length > 0))))
  ' "$remote" >/dev/null
jq '{tagName: .tag_name, isDraft: .draft, isPrerelease: .prerelease, assets: [.assets[] | {name, size, digest}]}' \
  "$remote" > "$receipt"
case "$PLATFORM" in
  all)
    case "$WINDOWS_SIGNING_MODE" in
      signed) node scripts/ci-release.mjs receipt "$TAG" packages "$receipt" ;;
      unsigned) node scripts/ci-release.mjs receipt-unsigned "$TAG" packages "$receipt" ;;
    esac
    ;;
  macos) node scripts/ci-release.mjs receipt-macos "$TAG" packages "$receipt" ;;
  windows) node scripts/ci-release.mjs receipt-windows "$TAG" packages "$receipt" "$WINDOWS_SIGNING_MODE" ;;
esac

# A dispatch can prepare a draft without a pre-existing tag. Create the exact
# ref only after checking the uploaded bytes. Never force or retarget a ref.
if [ "$GITHUB_EVENT_NAME" = workflow_dispatch ]; then
  bash scripts/verify-main-ci.sh "$COMMIT"
  existing=$(git ls-remote origin "refs/tags/$RELEASE_TAG")
  if [ -z "$existing" ]; then
    bash scripts/verify-release-ref.sh "$RELEASE_TAG" "$COMMIT"
    gh api --method POST "repos/$GITHUB_REPOSITORY/git/refs" -f ref="refs/tags/$RELEASE_TAG" -f sha="$COMMIT" >/dev/null
  fi
fi
bash scripts/verify-release-ref.sh "$RELEASE_TAG" "$COMMIT" confirmed
{
  echo "### $RELEASE_TAG 发布草稿已核验"
  echo "构建提交 \`$COMMIT\` · [查看草稿](https://github.com/$GITHUB_REPOSITORY/releases)"
  echo "请完成真机安装与升级验收后再公开。"
} >> "$GITHUB_STEP_SUMMARY"
