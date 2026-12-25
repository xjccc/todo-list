// Only one clock expression at the start or end of a task may be removed.
// A date alone, e.g. “明天的计划”, remains part of the title.
const clock = /(?:(今天|明天|后天)\s*)?(?:(凌晨|早上|上午|中午|下午|晚上)\s*)?(?:(\d{1,2})[:：](\d{2})|([\d零〇一二两三四五六七八九十]{1,3})点(半|整(?=\s|$)|钟|[\d零〇一二三四五六七八九十]{1,3}分)?)/gu;
const digits = "零一二三四五六七八九";

function numberValue(text: string): number {
  if (/^\d{1,2}$/.test(text)) return Number(text);
  const value = text.replace("两", "二").replace("〇", "零");
  if (value.length === 1 && digits.includes(value)) return digits.indexOf(value);
  if (/^零[一二三四五六七八九]$/.test(value)) return digits.indexOf(value[1]);
  const tens = /^([二三四五]?)十([一二三四五六七八九]?)$/.exec(value);
  if (!tens) return NaN;
  return (tens[1] ? digits.indexOf(tens[1]) : 1) * 10 + digits.indexOf(tens[2]);
}

function hourOfDay(period: string | undefined, hour: number): number {
  if (!period) return hour;
  if (period === "凌晨") return hour === 12 ? 0 : hour <= 5 ? hour : NaN;
  if (period === "早上" || period === "上午") return hour >= 1 && hour <= 11 ? hour : NaN;
  if (period === "中午") return hour === 11 || hour === 12 ? hour : hour === 1 ? 13 : NaN;
  if (period === "晚上" && hour === 12) return NaN;
  if (period === "下午" && hour === 12) return 12;
  return hour >= 1 && hour <= 11 ? hour + 12 : NaN;
}

export function parseQuickDeadline(text: string) {
  const source = text.trim();
  const matches = Array.from(source.matchAll(clock));
  if (matches.length !== 1) return null;
  const match = matches[0];
  const [token, day, period, hours, minutes, chineseHour, tail] = match;
  const before = source.slice(0, match.index);
  const after = source.slice(match.index + token.length);
  if (before && after) return null;
  // Reject partial times, ranges, numbered references and other date hints.
  if (/[\d.:：/+~～—\-零〇一二两三四五六七八九十]$/.test(before)
      || /^[\d.:：/+~～—\-零〇一二两三四五六七八九十点分秒半刻]/.test(after)) return null;
  const title = (before || after).trim();
  if (!title || /今天|明天|后天|昨天|周[一二三四五六日天]|星期|凌晨|上午|下午|早上|中午|晚上|\d月|\d[-/]\d/.test(title)) return null;
  if (!day && !period && !tail && chineseHour && !/^\d+$/.test(chineseHour)) return null;
  const hour = hourOfDay(period, numberValue(hours ?? chineseHour));
  const minute = minutes ? Number(minutes) : tail === "半" ? 30
    : tail?.endsWith("分") ? numberValue(tail.slice(0, -1)) : 0;
  if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) return null;
  const dueTime = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  return { title, dueTime, daysAhead: day === "后天" ? 2 : day === "明天" ? 1 : 0 };
}
