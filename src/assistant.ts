import type { Task, Priority } from "./tasks";

export type Scenario = "plan" | "dates" | "split" | "priority";
export const scenarioLabels: Record<Scenario,string> = { plan:"今日计划", dates:"识别日期", split:"拆分任务", priority:"优先级建议" };
export const scenarioDescriptions: Record<Scenario,string> = {
  plan: "根据所选任务与今天日期安排待办，可建议新建、改期和优先级。",
  dates: "结合本地日期和时间识别截止时间，不发送清单内容。",
  split: "将所选任务拆分为可执行的步骤，原任务保留。",
  priority: "根据所选任务、截止日期和说明建议优先级。",
};
export interface AiConfig {
  enabled: boolean;
  profileId: string;
  profileName: string;
  revision: number;
  slotVersion: number;
  provider: "deepseek" | "compatible";
  baseUrl: string;
  model: string;
  prompts: Record<Scenario,string>;
}
export interface AiProfileSummary { id: string; name: string; model: string; enabled: boolean }
export interface AiSettings {
  config: AiConfig;
  profiles: AiProfileSummary[];
  credentialSaved: boolean | null;
  credentialSupported: boolean;
  endpoint: string | null;
  systemPrompt: string;
  effectSystemPrompt: string;
  scenarioPrompts: Record<Scenario, string>;
}
export interface AiRequest { scenario: Scenario; day: string; localTime: string; instruction: string; tasks: Task[]; config: AiConfig }
export type NewTask = Pick<Task, "id" | "title" | "dueDate" | "dueTime" | "priority">;
export type AiAction =
  | ({ type: "create" } & NewTask)
  | ({ type: "reschedule" } & Pick<Task, "id" | "dueDate" | "dueTime">)
  | { type: "setPriority"; id: string; priority: Priority }
  | { type: "split"; id: string; subtasks: NewTask[] };
export interface AiProposal { summary: string; actions: AiAction[]; date: string | null; dueTime: string | null }
export const defaultAiConfig: AiConfig = { enabled:false,profileId:"legacy",profileName:"DeepSeek",revision:0,slotVersion:0,provider:"deepseek",baseUrl:"https://api.deepseek.com",model:"",prompts:{plan:"",dates:"",split:"",priority:""} };

export const providerPresets = [
  {name:"DeepSeek",provider:"deepseek",baseUrl:"https://api.deepseek.com"},
  {name:"OpenAI",provider:"compatible",baseUrl:"https://api.openai.com/v1"},
  {name:"通义千问（阿里云）",provider:"compatible",baseUrl:"https://dashscope.aliyuncs.com/compatible-mode/v1"},
  {name:"MiniMax（国际）",provider:"compatible",baseUrl:"https://api-us.minimax.io/v1"},
  {name:"硅基流动",provider:"compatible",baseUrl:"https://api.siliconflow.cn/v1"},
  {name:"自定义兼容接口",provider:"compatible",baseUrl:""},
] as const;
