import type { SectionCopy } from "./sessionSteps";

export interface PasteRange extends SectionCopy { range: string }
type Plan = { issue: string } | { ranges: PasteRange[]; skipped: number };

// Purely local assistance for editors that expose pixels only. Never infer
// the width of a ragged TSV row or discard blank rows during normalization.
export function gridRanges(input: string, layout: string, groups: SectionCopy[]): Plan {
  const [columns, labels] = layout.split("\n");
  const headers = columns.split("|").map(s => s.trim());
  const sections = labels.split("|").map(s => s.trim());
  if (input.length > 200_000) return { issue: "原表过大，请只复制目标标题下的表格。" };
  const rows = input.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n").map(line => line.split("\t"));
  if (rows.length > 500 || rows.some(row => row.length !== headers.length + 1))
    return { issue: "列数或行数不符，请连同左侧分区列一起复制，最多 500 行。" };
  if (rows.some(row => row.some(value => /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value) || value.startsWith('"'))))
    return { issue: "原表包含无法核实的多行或带引号内容，请直接在飞书核对。" };
  if (headers.some((header, j) => rows[0][j + 1] !== header))
    return { issue: "表头与会话列名或顺序不符，请重新选择原表。" };

  const starts: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0] !== "") {
      if (rows[i][0] !== sections[starts.length]) return { issue: "分区名称或顺序不符。" };
      starts.push(i);
    }
    if (!starts.length) return { issue: "缺少首行分区名称。" };
  }
  if (starts.length !== sections.length) return { issue: "请包含所有分区及其空白行。" };
  starts.push(rows.length);

  const ranges: PasteRange[] = [];
  let skipped = 0;
  for (const group of groups) {
    const part = sections.indexOf(group.section);
    const items = rows.slice(starts[part], starts[part + 1]).map(row => row.slice(1));
    const free = items.reduce((index, row, i) => row.some(cell => cell !== "") ? i + 1 : index, 0);
    const lines: string[] = [];
    for (const line of group.text.split("\n")) {
      const key = line.split("\t", 1)[0];
      const same = items.filter(row => row[0].trim() === key);
      if (!same.length) lines.push(line);
      else if (same.length === 1 && same[0].join("\t") === line) skipped++;
      else return { issue: group.section + "已有同名项目，内容不同或重复，请核对原表。" };
    }
    if (!lines.length) continue;
    if (free + lines.length > items.length) return { issue: group.section + "末尾空行不足，请勿跨分区粘贴。" };
    const start = starts[part] + free + 1;
    const last = String.fromCharCode(65 + headers.length);
    ranges.push({ section: group.section, count: lines.length, text: lines.join("\n"),
      range: "B" + start + ":" + last + (start + lines.length - 1) });
  }
  return { skipped, ranges };
}
