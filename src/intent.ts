import type { IconName } from "./UiIcon.vue";
import { advanceTime, shortDateLabel, validDeadline, wallMinutes, type Task } from "./tasks.ts";

interface Scene {
  pattern: RegExp;
  icon: IconName;
  label: string;
  minutes: number;
  prepare: string;
  now: string;
}

// Only a hint. Do not derive dates or execute actions from these matches.
const scenes: readonly Scene[] = [
  { pattern: /回个?电话|打个?电话|致电|回拨|打给|通话/, icon: "phone", label: "电话", minutes: 5,
    prepare: "先记下想确认的事", now: "可以拨电话了" },
  { pattern: /(?:提交|交|发|上报|报送|上传|整理|撰写|写|核对).{0,10}(材料|报告|文件|周报|月报|纪要|表格|文档|邮件|作业)|会议纪要|交稿/,
    icon: "document", label: "材料", minutes: 30, prepare: "留点时间核对内容和附件", now: "最后核对一遍内容和附件" },
  { pattern: /线上会议|视频会议|线上开会|视频开会|腾讯会议|线上例会|线上评审|\b(zoom|teams)\b/i,
    icon: "video", label: "线上会议", minutes: 15, prepare: "可以先检查会议链接和麦克风", now: "可以进入会议了" },
  { pattern: /复查|体检|挂号|医院|复诊|看牙|看病/, icon: "health", label: "就诊", minutes: 30,
    prepare: "确认预约时间和需要带的资料", now: "核对预约信息和地点" },
  { pattern: /放学|上学|家长会|学校|幼儿园/, icon: "school", label: "学校", minutes: 15,
    prepare: "确认一下时间和接送地点", now: "检查随身物品" },
  { pattern: /服务器|域名|证书续期|代码|部署|编程/, icon: "code", label: "技术", minutes: 15,
    prepare: "先确认环境和操作范围", now: "核对操作对象" },
  { pattern: /相册|照片|拍照|摄影|剪辑/, icon: "photo", label: "影像", minutes: 10,
    prepare: "先准备好素材或设备", now: "检查素材和存储空间" },
  { pattern: /采购|买菜|购物|超市|下单/, icon: "cart", label: "采购", minutes: 5,
    prepare: "先看一下购物清单", now: "核对要买的东西" },
  { pattern: /大扫除|打扫|家务|洗衣|浇花/, icon: "home", label: "家务", minutes: 5,
    prepare: "可以先准备工具", now: "从手边的一件事开始" },
  { pattern: /订餐|订位|聚餐|吃饭|晚餐|午餐/, icon: "meal", label: "用餐", minutes: 15,
    prepare: "确认一下时间和地点", now: "到用餐时间了" },
  { pattern: /陪伴|看望|生日|纪念日/, icon: "heart", label: "生活", minutes: 30,
    prepare: "看看还有什么要准备", now: "记得留一点专属时间" },
  { pattern: /出发|上车|登机|赶车|去.{0,8}(车站|机场)|取票|接孩子|接娃|接机|赶高铁/,
    icon: "route", label: "出行", minutes: 30, prepare: "看一下路线和预计用时", now: "出发前再检查随身物品" },
  { pattern: /开会|例会|周会|晨会|会议|面试|组会|评审会|碰头会/,
    icon: "people", label: "会议", minutes: 15, prepare: "可以先看一下议程和材料", now: "到时间了，确认一下会场" },
  { pattern: /缴费|交电费|交水费|交房租|还款|报销|对账/,
    icon: "wallet", label: "账单", minutes: 30, prepare: "先核对账单和金额", now: "核对金额，留好凭据" },
  { pattern: /跑步|健身|锻炼|游泳|骑行|打球|打羽毛球|练瑜伽/,
    icon: "activity", label: "运动", minutes: 15, prepare: "别忘了水和运动装备", now: "准备好就可以开始了" },
  { pattern: /取快递|拿快递|取包裹|拿包裹|取餐/,
    icon: "box", label: "取件", minutes: 5, prepare: "先找好取件或取餐信息", now: "确认一下领取地点" },
];

export function cautiousTitle(title: string) {
  // “别忘了回电话” is affirmative. Avoid prompting an action that was
  // cancelled, prohibited or still awaiting a decision.
  const intent = title.replace(/(?:别|不要|勿|莫)忘(?:记|了)?/g, "");
  return /取消|改期|不|别|勿|莫|切忌|避免|禁止|严禁|无[须需]|推迟|暂停|暂缓|停止|已完成|是否|待定|待确认|如果|能否|[?？]/.test(intent);
}

function sceneFor(title: string): Scene | undefined {
  if (cautiousTitle(title)) return;
  return scenes.find(scene => scene.pattern.test(title));
}

export function sceneIcon(title: string) {
  return sceneFor(title)?.icon;
}

export function taskIcon(task: Pick<Task,"title"|"schedule">): IconName | undefined {
  const icon = task.schedule?.icon;
  return icon === "bell" ? icon : scenes.find(s => s.icon === icon)?.icon ?? sceneIcon(task.title);
}

export function alarmLabel(day: string, time: string, minutes: number, today: string, now: string) {
  const value = advanceTime(day, time, minutes);
  if (!value) return "";
  const label = value.startsWith(today) ? value.slice(11)
    : shortDateLabel(value.slice(0, 10), today, true, value.slice(11));
  return label + (value < today + " " + now ? " 提醒已过" : " 提醒");
}

export function suggestedLead(title: string, day: string | null, time: string | null | undefined, today: string, now: string, preferred?: number) {
  if (!day || !time || !validDeadline(day, time)) return;
  const scene = sceneFor(title);
  if (!scene) return;
  const remaining = wallMinutes(day, time) - wallMinutes(today, now);
  if (preferred === 0) return;
  if (preferred && preferred < remaining) return preferred;
  return [30, 15, 10, 5].find(value => value <= scene.minutes && value < remaining);
}

interface Hint { icon: IconName; label: string; text: string }

export function reminderHint(task: Task, remaining: number, followUp: boolean): Hint {
  const hint = task.schedule?.hint;
  if (followUp) return { icon: "follow", label: "跟进", text: hint || "看看有没有新回复或进展" };
  if (remaining < 0) return { icon: "timer", label: "逾期", text: "已处理就点完成，忙时可稍后提醒" };
  const icon = taskIcon(task);
  const scene = sceneFor(task.title);
  if (hint || task.schedule?.icon) {
    return { icon: icon ?? "bell", label: scenes.find(s => s.icon === icon)?.label ?? "待办提醒",
      text: hint || (scene && scene.icon === icon ? (remaining > 0 ? scene.prepare : scene.now) : "") };
  }
  if (scene) return { icon: scene.icon, label: scene.label, text: remaining > 0 ? scene.prepare : scene.now };
  return { icon: "bell", label: "待办提醒", text: "" };
}
