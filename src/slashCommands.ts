import { computed, nextTick, reactive, ref, useId, watch, type Ref } from "vue";
import { isCompositionKey } from "./tasks.ts";
import type { IconName } from "./UiIcon.vue";

const commands = [
  { name: "周报", icon: "calendar-check", hint: "汇总本周工作" },
  { name: "云效", icon: "edit", hint: "编辑工作项" },
  { name: "填表", icon: "rows", hint: "用 AI 填写飞书表格" },
  { name: "整理", icon: "sparkles", hint: "用 AI 整理待办" },
  { name: "监控", icon: "activity", hint: "检查应用控件" },
  { name: "后台", icon: "layers", hint: "仅在后台执行" },
  { name: "浏览器", icon: "window", hint: "在 Chrome 后台操作" },
  { name: "自定义", icon: "route", hint: "编排操作步骤" },
] as const satisfies readonly { name: string; icon: IconName; hint: string }[];

// Only the leading token is a command. Leave dates, paths and links alone.
function tokens(raw: string) {
  const match = /^[/／](\S*)(?:\s+([\s\S]*))?$/u.exec(raw.trim());
  if (match) return { word: match[1], argument: match[2] ?? "" };
}

export function parseSlashCommand(raw: string) {
  const input = tokens(raw);
  const command = input && commands.find(item => item.name === input.word);
  if (input && command) return { name: command.name, argument: input.argument };
}

function suggestions(raw: string) {
  const input = tokens(raw);
  if (!input) return [];
  return commands.filter(({ name }) => name.startsWith(input.word));
}

export function isSlashInput(raw: string) {
  return suggestions(raw).length > 0;
}

// Command arguments must never take the batch-import or trusted-link path.
// A single-line input strips newlines, which would join the command to its argument.
export function handleSlashPaste(event: ClipboardEvent) {
  const input = event.currentTarget;
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (!(input instanceof HTMLInputElement) || (!isSlashInput(input.value) && !isSlashInput(text))) return false;
  if (input.disabled || input.readOnly || event.defaultPrevented || !event.cancelable) return true;
  const { selectionStart: start, selectionEnd: end, maxLength } = input;
  if (start === null || end === null) return true;
  const addSpace = start === end && end === input.value.length && !/\s$/.test(input.value)
    && parseSlashCommand(input.value)?.argument === "" && /^https:\/\//i.test(text);
  if (!addSpace && !/[\r\n\t]/.test(text)) return true;
  event.preventDefault();
  const normalized = (addSpace ? " " : "") + text.replace(/[\r\n\t]+/g, " ");
  const room = maxLength < 0 ? normalized.length : Math.max(0, maxLength - input.value.length + end - start);
  const value = normalized.slice(0, room).replace(/[\ud800-\udbff]$/, "");
  input.setRangeText(value, start, end, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

export function useSlashCommands(draft: Ref<string>, onSelect: (command: string) => void) {
  const listId = useId();
  const selected = ref(0);
  const dismissed = ref(false);
  const items = computed(() => suggestions(draft.value));
  const open = computed(() => items.value.length > 0 && !dismissed.value);
  const activeId = computed(() => open.value ? listId + "-" + selected.value : undefined);
  watch(draft, () => {
    selected.value = 0;
    dismissed.value = false;
  }, { flush: "sync" });

  function choose(index = selected.value) {
    const item = items.value[index];
    if (!open.value || !item) return;
    const argument = tokens(draft.value)?.argument;
    onSelect("/" + item.name + (argument ? " " + argument : ""));
  }
  function dismiss() {
    dismissed.value = true;
  }
  function keydown(event: KeyboardEvent) {
    if (!open.value || isCompositionKey(event, false) || event.defaultPrevented) return false;
    if (!["Enter", "Escape", "ArrowDown", "ArrowUp"].includes(event.key)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") dismiss();
    else if (event.key === "Enter") {
      if (!event.repeat) choose();
    } else {
      const count = items.value.length;
      selected.value = (selected.value + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
      void nextTick(() => {
        if (activeId.value) document.getElementById(activeId.value)?.scrollIntoView({ block: "nearest" });
      });
    }
    return true;
  }
  return reactive({ items, open, listId, activeId, selected, keydown, choose, dismiss });
}
