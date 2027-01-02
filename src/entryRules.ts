import { parseEntry } from "./quickDeadline.ts";
import { localDay, localTime, validCalendarDate, type Deadline, type Repeat, type Schedule } from "./tasks.ts";

export interface Entry extends Deadline {
  title: string;
  schedule?: Schedule;
  note?: string;
  needsBoundaryReview?: true;
}

// Only promote explicit recurrence anchored to one unambiguous calendar day.
// A clock alone denotes today in parseEntry, so supply a date for Chinese hours.
function recurring(text: string, now: Date): Entry | null {
  const match = /^(每天|每个?工作日|每(?:个)?(?:周|星期|礼拜)([一二三四五六日天])|每个?月(?:最后一天|末|(\d{1,2})[日号]))\s*(.+)$/u.exec(text);
  if (!match) return null;
  const [, when, weekday, monthDay, rest] = match;
  const parsed = parseEntry("今天" + rest, now);
  if (!parsed || !parsed.dueTime || !parsed.title) return null;
  const date = new Date(now);
  let rule: Repeat;
  const passed = parsed.dueTime < localTime(now);
  if (monthDay || when.includes("月")) {
    const day = monthDay ? Number(monthDay) : 31;
    if (day < 1 || day > 31) return null;
    rule = monthDay ? {kind:"monthly", day} : {kind:"monthEnd"};
    for (let i = 0; i < 2; i++) {
      const lastDay = new Date(now.getFullYear(),now.getMonth()+i+1,0).getDate();
      date.setFullYear(now.getFullYear(),now.getMonth()+i,Math.min(lastDay,day));
      if (localDay(date) > localDay(now) || (localDay(date) === localDay(now) && !passed)) break;
    }
  } else {
    if (passed) date.setDate(date.getDate()+1);
    if (weekday) {
      const day = "一二三四五六日".indexOf(weekday.replace("天","日"))+1;
      rule = {kind:"weekly",weekdays:[day]};
      date.setDate(date.getDate()+(day-date.getDay()+7)%7);
    } else if (when.includes("工作日")) {
      rule = {kind:"workdays"};
      while ([0,6].includes(date.getDay())) date.setDate(date.getDate()+1);
    } else rule = {kind:"daily"};
  }
  if (!validCalendarDate(localDay(date))) return null;
  return { title:parsed.title, dueDate:localDay(date), dueTime:parsed.dueTime,
    ...(parsed.needsBoundaryReview ? { needsBoundaryReview: true as const } : {}),
    schedule:{repeat:rule, ...(parsed.remindBefore ? {remindBefore:parsed.remindBefore} : {})} };
}

function followUp(text: string, now: Date): Entry | null {
  const match = /^(等(?:待)?[^，,]+)[，,]\s*(.+?)\s*(?:还没回|没回复|还没回复|未回复|没回)(?:就|再)?(催一下|跟进|提醒我|联系一下)$/u.exec(text);
  if (!match) return null;
  const parsed = parseEntry(match[2]+" 跟进",now);
  if (parsed?.title !== "跟进" || !parsed.dueTime) return null;
  const waitingUntil = parsed.dueDate+" "+parsed.dueTime;
  if (waitingUntil <= localDay(now)+" "+localTime(now)) return null;
  return { title:match[1].trim(), dueDate:null, dueTime:null,
    schedule:{waitingUntil,hint:"核对是否已收到回复，未收到再跟进。"} };
}

function preparation(text: string, now: Date): Entry | null {
  const match = /^(.+?)[，,]\s*((?:提前[^，,]{1,12}提醒)?)(?:记得|请|提醒)?(?:我)?(?:带上?|携带)(.+)$/u.exec(text);
  if (!match) return null;
  const parsed = parseEntry(match[1]+match[2],now);
  if (!parsed?.dueTime) return null;
  const items = match[3].split(/、|和|以及/u).map(item=>item.trim());
  if (items.length > 20 || items.some(v => !v || v.length > 160 || /[，,。；]/u.test(v))) return null;
  return { title:parsed.title, dueDate:parsed.dueDate, dueTime:parsed.dueTime,
    ...(parsed.needsBoundaryReview ? { needsBoundaryReview: true as const } : {}), schedule:{
    checklist:items.map(item=>({text:item,done:false})),
    ...(parsed.remindBefore ? {remindBefore:parsed.remindBefore} : {}),
  }};
}

export function localEntry(input: string, now: Date): Entry | null {
  const text = input.trim();
  if (!text || text.length > 4000 || /[\r\n]/.test(text)) return null;
  const extended = recurring(text,now) ?? followUp(text,now) ?? preparation(text,now);
  if (extended) return extended;
  const parsed = parseEntry(text,now);
  if (!parsed) return null;
  return {
    title:parsed.title.replace(/^提醒我\s*(?=.{2})/u,""),
    dueDate:parsed.dueDate, dueTime:parsed.dueTime,
    ...(parsed.needsBoundaryReview ? { needsBoundaryReview: true as const } : {}),
    ...(parsed.remindBefore ? {schedule:{remindBefore:parsed.remindBefore}} : {}),
  };
}

export function quickTimes(day:string, time:string) {
  const start = new Date(day + "T" + time);
  const ten = new Date(start.getTime() + 600_000);
  const monday = new Date(start);
  monday.setDate(start.getDate()+8-(start.getDay()||7));
  const options = [{label:"10 分钟后",dueDate:localDay(ten),dueTime:localTime(ten)}];
  if (time < "14:00") options.push({label:"下午",dueDate:day,dueTime:"14:00"});
  if (time < "20:00") options.push({label:"今晚",dueDate:day,dueTime:"20:00"});
  return { options, monday:localDay(monday) };
}
