import type { Task, Priority } from "./tasks";

export type Scenario = "plan" | "dates" | "split" | "priority";
export const scenarioLabels: Record<Scenario,string> = { plan:"今日计划", dates:"识别日期", split:"拆分任务", priority:"优先级建议" };
export const scenarioDescriptions: Record<Scenario,string> = {
  plan: "根据所选任务与今天日期安排待办，可建议新建、改期和优先级。",
  dates: "结合本地日期识别自然语言中的日期，不需发送清单内容。",
  split: "将所选任务拆分为可执行的步骤，原任务保留。",
  priority: "根据所选任务、截止日期和说明建议优先级。",
};
export interface AiConfig {
  enabled: boolean;
  provider: "deepseek" | "compatible";
  baseUrl: string;
  model: string;
  prompts: Record<Scenario,string>;
}
export interface AiSettings { config: AiConfig; credentialSaved: boolean; credentialSupported: boolean }
export interface AiRequest { scenario: Scenario; day: string; instruction: string; tasks: Task[]; config: AiConfig }
export interface NewTask { id: string; title: string; dueDate: string | null; priority: Priority }
export type AiAction =
  | ({ type: "create" } & NewTask)
  | { type: "reschedule"; id: string; dueDate: string | null }
  | { type: "setPriority"; id: string; priority: Priority }
  | { type: "split"; id: string; subtasks: NewTask[] };
export interface AiProposal { summary: string; actions: AiAction[]; date: string | null }
export const defaultAiConfig: AiConfig = { enabled:false,provider:"deepseek",baseUrl:"https://api.deepseek.com",model:"",prompts:{plan:"",dates:"",split:"",priority:""} };
