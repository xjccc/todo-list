import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { repeatPreview } from "./repeat-preview.ts";

const rust = readFileSync(new URL("../../src-tauri/src/storage/repeat.rs", import.meta.url), "utf8");
const oracle = rust.slice(rust.indexOf("fn next_occurrence_follows_calendar_rules_without_drifting_or_replaying_backlog()"));
const vectors = [...oracle.matchAll(/r#"(\{[^\n]+\})"#,\s*"([\d-]+)",\s*"([\d-]+)",\s*"([\d-]+)",\s*\),/g)];
assert.equal(vectors.length, 13, "Frozen native non-skip vectors; recheck if upstream tests change.");
for (const [, raw, due, completed, expected] of vectors) {
  const result = repeatPreview(due, completed, JSON.parse(raw));
  assert.equal(result.state, "ready");
  assert.equal(result.dates[0], expected, `${raw} ${due} ${completed}`);
}

function dates(due, completed, rule, expected) {
  assert.deepEqual(repeatPreview(due, completed, rule), { state: "ready", dates: expected });
}
dates("2027-01-31", "2027-01-31", { kind: "monthly", day: 31 }, ["2027-02-28","2027-03-31","2027-04-30"]);
dates("2028-01-31", "2028-01-31", { kind: "monthly", day: 31 }, ["2028-02-29","2028-03-31","2028-04-30"]);
dates("2100-01-31", "2100-01-31", { kind: "monthEnd" }, ["2100-02-28","2100-03-31","2100-04-30"]);
dates("2026-12-29", "2026-12-31", { kind: "interval", every: 3 }, ["2027-01-01","2027-01-04","2027-01-07"]);
dates("2026-12-29", "2026-12-31", { kind: "afterCompletion", every: 3 }, ["2027-01-03","2027-01-06","2027-01-09"]);
dates("2026-12-28", "2027-01-03", { kind: "interval", every: 3 }, ["2027-01-03","2027-01-06","2027-01-09"]);
dates("2027-01-10", "2027-01-01", { kind: "afterCompletion", every: 3 }, ["2027-01-04","2027-01-07","2027-01-10"]);
dates("2026-12-29", "2026-12-31", { kind: "interval", every: 3, until: "2027-01-01" }, ["2027-01-01"]);
dates("2026-12-29", "2026-12-31", { kind: "interval", every: 3, until: "2026-12-29" }, []);
dates("2026-12-25", "2026-12-25", { kind: "workdays" }, ["2026-12-28","2026-12-29","2026-12-30"]);
dates("2026-12-24", "2026-12-26", { kind: "weekly", weekdays:[7,2,4] }, ["2026-12-27","2026-12-29","2026-12-31"]);
dates("2027-03-13", "2027-03-13", { kind: "daily" }, ["2027-03-14","2027-03-15","2027-03-16"]);
dates("2027-10-30", "2027-10-30", { kind: "daily" }, ["2027-10-31","2027-11-01","2027-11-02"]);
dates("0001-01-01", "0001-01-01", { kind: "monthly", day: 1 }, ["0001-02-01","0001-03-01","0001-04-01"]);
dates("0099-12-31", "0099-12-31", { kind: "monthEnd" }, ["0100-01-31","0100-02-28","0100-03-31"]);
dates("9999-12-30", "9999-12-30", { kind: "daily" }, ["9999-12-31"]);
dates("9999-12-31", "9999-12-31", { kind: "daily" }, []);
dates("9999-12-31", "9999-12-31", { kind: "weekly", weekdays: [1] }, []);
dates("9999-12-31", "9999-12-31", { kind: "monthly", day: 31 }, []);
dates("9999-12-31", "9999-12-31", { kind: "afterCompletion", every: 3 }, []);
assert.deepEqual(repeatPreview("2026-12-29","2026-12-29"), { state: "none" });

const invalid = [
  ["2027-02-29","2027-02-28",{kind:"daily"}],
  ["2027-01-31","2027-02-30",{kind:"daily"}],
  ["0000-01-01","2027-01-01",{kind:"daily"}],
  ["10000-01-01","2027-01-01",{kind:"daily"}],
  ["2027-01-01","2027-1-01",{kind:"daily"}],
  ["2027-01-01","2027-01-01 ",{kind:"daily"}],
  ["2027-01-01","2027-01-01",{kind:"weekly",weekdays:[]}],
  ["2027-01-01","2027-01-01",{kind:"weekly",weekdays:[1,1]}],
  ["2027-01-01","2027-01-01",{kind:"weekly",weekdays:[8]}],
  ["2027-01-01","2027-01-01",{kind:"monthly",day:0}],
  ["2027-01-01","2027-01-01",{kind:"monthly",day:32}],
  ["2027-01-01","2027-01-01",{kind:"interval",every:0}],
  ["2027-01-01","2027-01-01",{kind:"interval",every:1.5}],
  ["2027-01-01","2027-01-01",{kind:"afterCompletion",every:366}],
  ["2027-01-01","2027-01-01",{kind:"afterCompletion",every:NaN}],
  ["2027-01-01","2027-01-01",{kind:"afterCompletion"}],
  ["2027-01-01","2027-01-01",{kind:"daily",every:1}],
  ["2027-01-01","2027-01-01",{kind:"daily",until:"2026-12-31"}],
  ["2027-01-01","2027-01-01",{kind:"daily",until:"2027-02-29"}],
];
for (const args of invalid) assert.equal(repeatPreview(...args).state, "invalid", JSON.stringify(args));
console.log(`recurrence: ${vectors.length} frozen Rust source vectors, 20 local date boundaries, none state, ${invalid.length} invalid cases passed (TZ=${process.env.TZ ?? "default"})`);
