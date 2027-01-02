function listItem(line: string) {
  const bullet = /^([-*•])\s+(\S.*)$/u.exec(line);
  if (bullet) {
    // A separated minus before a number might be a meaningful sign.
    if (bullet[1] === "-" && /^\d/u.test(bullet[2])) return null;
    return { marker: bullet[1], ordinal: null, source: bullet[2] };
  }
  const numbered = /^(\d{1,2})([.)、])(\s*)(\S.*)$/u.exec(line);
  if (!numbered || (numbered[2] !== "、" && !numbered[3])) return null;
  return { marker: numbered[2], ordinal: numbered[1], source: numbered[4] };
}

// Only a complete, unambiguous list offers optional prefix removal. The
// caller retains the originals and uses these sources for preview only.
export function batchListSources(lines: readonly string[]): string[] | null {
  if (lines.length < 2) return null;
  const first = listItem(lines[0]);
  if (!first) return null;
  const sources: string[] = [];
  for (const [index, line] of lines.entries()) {
    const item = listItem(line);
    if (!item || item.marker !== first.marker ||
        item.ordinal !== (first.ordinal === null ? null : String(index + 1)) ||
        /^\[[ xX]\](?:\s|$)/u.test(item.source)) return null;
    sources.push(item.source);
  }
  return sources;
}
