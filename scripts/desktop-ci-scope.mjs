import { execFileSync } from "node:child_process";

const guides = new Set([
  "README.md",
  "docs/design-qa.md",
  "docs/design-reference/README.md",
  "docs/desktop-release.md",
  "docs/local-test-validation.md",
  "docs/quick-entry-shortcut.md",
  "docs/verification.md",
]);

function onlyGuideEdits() {
  const { GITHUB_EVENT_NAME, BASE_SHA, HEAD_SHA } = process.env;
  if (GITHUB_EVENT_NAME !== "pull_request" || ![BASE_SHA, HEAD_SHA].every(sha => /^[a-f0-9]{40}$/.test(sha))) return false;

  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const parents = git("show", "-s", "--format=%P", "HEAD").trim();
  if (parents !== BASE_SHA + " " + HEAD_SHA) return false;

  // Both sides must be existing regular files. Keep NUL delimiters so a
  // newline in a path cannot turn a mixed change into a docs-only change.
  const diff = flag => git("diff", "--no-renames", "--no-textconv", "-z", flag, BASE_SHA, "HEAD", "--").split("\0");
  const raw = diff("--raw");
  if (raw.length === 1 || raw.length % 2 !== 1) return false;
  for (let i = 0; i < raw.length - 1; i += 2) {
    if (!/^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(raw[i]) || !guides.has(raw[i + 1])) return false;
  }
  return diff("--numstat").every(line => line === "" || /^\d+\t\d+\t/.test(line));
}

try {
  console.log(onlyGuideEdits() ? "scope=docs" : "scope=full");
} catch {
  console.warn("Could not verify the PR diff. Running all checks.");
  console.log("scope=full");
}
