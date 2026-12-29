import { localDay, localTime, validCalendarDate } from "./tasks.ts";

const digits = "零一二三四五六七八九";
const dayWord = /今天|今日|明天|明日|后天|(?:(?:[下这](?:一个?|个)?|本)\s*)?(?:周|星期|礼拜)[一二三四五六日天]/gu;
const clock = /(?:(凌晨|早上|上午|中午|下午|晚上)\s*)?(?:(\d{1,2})[:：](\d{2})|([\d零〇一二两三四五六七八九十]{1,3})\s*点(?:\s*(半|整(?![理合改顿修装备队治编体形点个])|钟|[\d零〇一二三四五六七八九十]{1,3}\s*分))?)/gu;
const duration = /(半|[\d零〇一二两三四五六七八九十]{1,5})\s*(分钟|小时|天)/u;
const relative = new RegExp(duration.source + "后(?:提醒我)?", "gu");
const advance = new RegExp("提前\\s*" + duration.source + "提醒(?:我)?$", "u");

function numberValue(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const value = text.replace("两", "二").replace("〇", "零");
  if (value.length === 1 && digits.includes(value)) return digits.indexOf(value);
  if (/^零[一二三四五六七八九]$/.test(value)) return digits.indexOf(value[1]);
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(value);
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

function minutesOf(match: RegExpMatchArray): number {
  const [, value, unit] = match;
  if (value === "半") return unit === "小时" ? 30 : NaN;
  return numberValue(value) * (unit === "天" ? 1440 : unit === "小时" ? 60 : 1);
}

function dayOffset(word: string | undefined, now: Date): number {
  if (!word || word === "今天" || word === "今日") return 0;
  if (word === "明天" || word === "明日") return 1;
  if (word === "后天") return 2;
  // Weeks start on Monday. A bare weekday denotes its next occurrence, including today.
  const target = "一二三四五六日".indexOf(word.slice(-1).replace("天", "日"));
  const offset = target - (now.getDay() + 6) % 7;
  if (word.startsWith("下")) return 7 + offset;
  if (word.startsWith("本") || word.startsWith("这")) return offset;
  return (offset + 7) % 7;
}

// Never strip a time from the middle, an ambiguous range or a partially matched number.
function titleOutside(source: string, start: number, end: number): string | null {
  const before = source.slice(0, start);
  const suffix = source.slice(end);
  const after = suffix.trimStart();
  const separated = /^\s/u.test(suffix);
  // Explicit whitespace can separate a title beginning with a clock unit,
  // but a bare unit sequence or a unit followed by a partial range is still
  // not a task title.
  const incompleteClock = /^[点分秒半刻][点分秒半刻整钟\s]*(?:(?:[到至~～—-]\s*)?[\d零〇一二两三四五六七八九十]+[点分秒半刻整钟\s]*)?$/u.test(after);
  if (/每$/.test(before) || /大\s*后天|(?:上|下下|每|隔)\s*[一二两三四五六七八九十\d]*个?\s*(?:周|星期|礼拜)/.test(source)) return null;
  if (before && after && !/^(之前|前)$/.test(after)) return null;
  if (/[\d.:：/+~～—\-零〇一二两三四五六七八九十]$/.test(before)
    || /^[\d.:：/+~～—\-零〇一二两三四五六七八九十]/.test(after)
    || (/^[点分秒半刻]/.test(after) && (!separated || incompleteClock))) return null;
  const title = (before || after.replace(/^(?:之前|前(?!(?:往|台|线|端|景|期|辈|言|门|天)))/, ""))
    .replace(/^[\s，,]+|[\s，,]+$/gu, "");
  // An unsupported date left in the title must not turn a trailing clock
  // into a reminder for today (e.g. “两周后开会 9:00”).
  if (!title || /^的/.test(title)
    || /今天|今日|明天|明日|后天|昨天|前天|[今明昨后][早晨晚]|周[一二三四五六日天末]|星期|礼拜|[本这上下]个?[周月]|每[天周月]|\d[-/]\d/.test(title)
    || /[\d零〇一二两三四五六七八九十廿]\s*(?:月|日|号(?!线|楼|门|车|房))/.test(title)
    || /[\d零〇一二两三四五六七八九十半]\s*(?:个\s*)?[周月]\s*[前后]/.test(title)
    || /凌晨|早上|上午|中午|下午|晚上|提前|小时后|分钟后|下班前/.test(title)) return null;
  return title;
}

interface CalendarEntry {
  title: string;
  dueTime: string | null;
  daysAhead: number;
  needsBoundaryReview?: true;
}

function calendarEntry(source: string, now: Date): CalendarEntry | null {
  const dates = Array.from(source.matchAll(dayWord));
  if (dates.length > 1) return null;
  // Keep source offsets while excluding the weekday digit from “周一九点”.
  const clockSource = source.replace(dayWord, word => " ".repeat(word.length));
  const times = Array.from(clockSource.matchAll(clock));
  if (times.length > 1 || (!dates.length && !times.length)) return null;
  const date = dates[0], time = times[0];
  if (date && time) {
    const dateEnd = date.index + date[0].length;
    if (dateEnd > time.index || source.slice(dateEnd, time.index).trim()) return null;
  }
  const first = date ?? time, last = time ?? date;
  const title = titleOutside(source, first.index, last.index + last[0].length);
  if (!title) return null;
  const daysAhead = dayOffset(date?.[0], now);
  if (!time) return { title, dueTime: null, daysAhead };
  const [, period, hours, minutes, chineseHour, tail] = time;
  if (!date && !period && !tail && chineseHour && !/^\d+$/.test(chineseHour)) return null;
  const hour = hourOfDay(period, numberValue(hours ?? chineseHour));
  const minute = minutes ? Number(minutes) : tail === "半" ? 30
    : tail?.endsWith("分") ? numberValue(tail.slice(0, -1).trim()) : 0;
  if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) return null;
  const dueTime = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  // Optional Chinese clock suffixes can also begin a task name. A glued
  // suffix is a valid suggestion, but must never silently discard title text.
  const gluedSuffix = first.index === 0 && !!tail && /^[^\s，,]/u.test(source.slice(time.index + time[0].length));
  return { title, dueTime, daysAhead, ...(gluedSuffix ? { needsBoundaryReview: true as const } : {}) };
}

// Compatibility for callers that only accept clock expressions, never a date alone.
export function parseQuickDeadline(text: string) {
  const result = calendarEntry(text.trim(), new Date());
  return result?.dueTime ? { title: result.title, dueTime: result.dueTime, daysAhead: result.daysAhead } : null;
}

export interface ParsedEntry {
  title: string;
  dueDate: string;
  dueTime: string | null;
  remindBefore?: number;
  needsBoundaryReview?: true;
}

export function parseEntry(text: string, now: Date): ParsedEntry | null {
  const raw = text.trim();
  if (!raw || raw.length > 4000 || /[\r\n]/.test(raw)) return null;
  const lead = raw.match(advance);
  const remindBefore = lead && minutesOf(lead);
  if (remindBefore !== null && !(remindBefore >= 1 && remindBefore <= 10080)) return null;
  const source = lead ? raw.slice(0, lead.index).replace(/[\s，,]+$/u, "") : raw;
  const offsets = Array.from(source.matchAll(relative));
  let title: string, dueTime: string | null;
  let needsBoundaryReview: true | undefined;
  const date = new Date(now);
  if (offsets.length) {
    if (offsets.length !== 1 || source.match(clock) || source.match(dayWord)) return null;
    const offset = offsets[0], minutes = minutesOf(offset);
    const rest = titleOutside(source, offset.index, offset.index + offset[0].length);
    if (!rest || !(minutes >= 1 && minutes <= 10080)) return null;
    title = rest;
    date.setTime(now.getTime() + minutes * 60_000);
    dueTime = localTime(date);
  } else {
    const result = calendarEntry(source, now);
    if (!result) return null;
    title = result.title;
    dueTime = result.dueTime;
    needsBoundaryReview = result.needsBoundaryReview;
    date.setDate(date.getDate() + result.daysAhead);
  }
  const dueDate = localDay(date);
  if (!validCalendarDate(dueDate) || (lead && !dueTime)) return null;
  return { title, dueDate, dueTime, ...(remindBefore === null ? {} : { remindBefore }),
    ...(needsBoundaryReview ? { needsBoundaryReview } : {}) };
}

// Browsers silently concatenate lines pasted into a one-line input.
export function getBatchPaste(event: ClipboardEvent): string | null {
  const text = event.clipboardData?.getData("text/plain").trim();
  if (!text || !/[\r\n]/.test(text)) return null;
  event.preventDefault();
  return text;
}
