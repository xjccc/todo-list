import { makeRule, makeStep, type Rule } from "./automation";
import { builtinDraft, defaultTableChannel, feishuLinkKind } from "./sessionSteps";
import { parseSlashCommand } from "./slashCommands";
import { isYunxiaoEditUrl } from "./yunxiao";

// Selecting a suggestion only builds editable fields. It cannot bind a
// task, enable a plugin, look up a pasted URL or contact a provider.
export function commandDraft(raw: string): { rule: Rule; prompt?: string } | undefined {
  const command = parseSlashCommand(raw);
  if (!command) return;
  const { name, argument } = command;
  const rule = makeRule(null);
  rule.trigger = "manual";
  switch (name) {
    case "自定义":
    case "后台":
      return { rule, prompt: argument };
    case "浏览器":
      if (argument && !/^https?:\/\/\S+$/i.test(argument)) return { rule, prompt: argument };
      rule.name = "Chrome 后台网页";
      rule.steps = [{ ...makeStep("browser"), url: argument }];
      break;
    case "整理":
      rule.name = "AI 整理待办";
      rule.steps[0].text = argument || "整理这项待办，列出下一步和待确认的问题。\n{{待办.标题}}";
      break;
    case "监控": {
      const [app = "", ...target] = argument.split(/\s+/);
      rule.name = "检查应用控件";
      rule.steps = [{ ...makeStep("appCheck"), app, target: target.join(" ") }];
      break;
    }
    case "云效":
      if (argument && !isYunxiaoEditUrl(argument)) return { rule, prompt: argument };
      rule.name = "编辑云效工作项";
      rule.steps = [{ ...makeStep("yunxiaoEdit"), url: argument }];
      break;
    case "周报":
    case "填表": {
      const kind = feishuLinkKind(argument);
      // Never treat an unrecognised URL as material for the model.
      if (argument && !kind && /:\/\//.test(argument)) return { rule, prompt: argument };
      const channel = kind === "sheets" ? "cli" : defaultTableChannel();
      const proposal = builtinDraft(name === "周报" ? "weekly" : "table", "provider", channel);
      if (kind) proposal.steps[1].url = argument;
      else if (argument) proposal.steps[0].text = argument;
      return { rule: { ...rule, ...proposal } };
    }
  }
  return { rule };
}
