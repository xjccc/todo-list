import type { Task, ChecklistItem } from "../../src/tasks.ts";

export const today = "2026-12-30";
export const now = "09:00";
function items(done: string[], pending: string[]): ChecklistItem[] {
  return [...done.map(text => ({text,done:true})), ...pending.map(text => ({text,done:false}))];
}
function task(id: string, title: string, createdOrder: number, options: Partial<Task> = {}): Task {
  return {id,title,createdOrder,priority:"normal",completed:false,dueDate:null,...options};
}
// Same difficulty and order structure, different fictional contents for counterbalanced trial.
export function preparationFixture(alternate = false): readonly Task[] {
  const labels = alternate ? {
    meeting:"培训演练", ready:"确认会议室", pending:["演示遥控器","练习题"],
    outing:"取维修设备", ready2:"取件单", pending2:"工牌",
    report:"测试小结", ready3:"整理日志", pending3:"核查截图",
  } : {
    meeting:"项目会议", ready:"确认议程", pending:["投影线","会议材料"],
    outing:"下午外出", ready2:"确认地址", pending2:"身份证",
    report:"提交报告", ready3:"完成初稿", pending3:"核对附件",
  };
  return [
    task("report",labels.report,3,{dueDate:"2026-12-31",schedule:{planDate:today,checklist:items([labels.ready3],[labels.pending3])}}),
    task("outing",labels.outing,2,{dueDate:today,dueTime:"15:00",schedule:{checklist:items([labels.ready2],[labels.pending2])}}),
    task("meeting",labels.meeting,1,{dueDate:today,dueTime:"10:00",schedule:{checklist:items([labels.ready],labels.pending)}}),
    task("ready","整理桌面",4,{dueDate:today,schedule:{checklist:items(["归档文件"],[])}}),
    task("empty","阅读通知",5,{dueDate:today}),
    task("waiting","等待回信",6,{dueDate:today,schedule:{waitingUntil:"2026-12-30 16:00",checklist:items([], ["核对回复"])}}),
    task("finished","已结束事项",7,{dueDate:today,completed:true,schedule:{checklist:items([], ["旧材料"])}}),
    task("future","明日采购",8,{dueDate:"2026-12-31",schedule:{checklist:items([], ["采购单"])}}),
    task("unscheduled","收集灵感",9,{schedule:{checklist:items([], ["摘录"])}}),
  ];
}
