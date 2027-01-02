<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { onMounted, ref } from "vue";

interface WorklogSetting { enabled: boolean; revision: number }

const props = defineProps<{ disabled: boolean }>();
const setting = ref<WorklogSetting>();
const busy = ref(false);
const issue = ref("");

function valid(value: unknown): value is WorklogSetting {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && "enabled" in value && typeof value.enabled === "boolean"
    && "revision" in value && typeof value.revision === "number"
    && Number.isInteger(value.revision) && value.revision >= 0 && value.revision <= 0xffff_ffff;
}

async function read() {
  if (busy.value) return;
  busy.value = true;
  issue.value = "";
  try {
    const result = await invoke<unknown>("read_paste_worklog");
    if (!valid(result)) throw Error("无效的工时设置");
    setting.value = result;
  } catch {
    issue.value = "无法读取粘贴工时设置。";
  } finally {
    busy.value = false;
  }
}

async function toggle(event: Event) {
  const current = setting.value;
  if (event.target instanceof HTMLInputElement) event.target.checked = !!current?.enabled;
  if (!event.isTrusted || !current || props.disabled || busy.value || issue.value) return;
  const enabled = !current.enabled;
  busy.value = true;
  try {
    const result = await invoke<unknown>("set_paste_worklog", { enabled, expectedRevision: current.revision });
    if (!valid(result) || result.enabled !== enabled || result.revision !== current.revision + 1)
      throw Error("工时设置回执不匹配");
    setting.value = result;
  } catch {
    issue.value = "无法确认粘贴工时设置是否已保存，请重新读取后核对。";
  } finally {
    busy.value = false;
  }
}

onMounted(read);
</script>

<template>
  <label class="checklabel">
    <strong>粘贴联动时登记工时</strong>
    <input class="switch" type="checkbox" :checked="setting?.enabled ?? false" aria-describedby="worklog-note"
      :disabled="disabled || busy || !setting || !!issue" @change="toggle">
  </label>
  <p v-if="busy" role="status">{{ setting ? '正在保存' : '正在读取' }}粘贴工时设置…</p>
  <template v-else-if="issue">
    <p class="panel-error" role="alert">{{ issue }}</p>
    <button type="button" :disabled="disabled" @click="read">重新读取工时设置</button>
  </template>
  <p id="worklog-note">默认关闭。切换后立即保存，只影响之后在主窗口或快速录入粘贴的云效链接。请保留原标签页。</p>
  <p>开启后，工时从待办创建计至首次完成，包含夜间，按分钟向上取整。预览时若无法核实工时合计，只同步日期和状态。</p>
</template>

<style scoped>
.checklabel { justify-content: space-between; padding-top: 8px; border-top: 1px solid var(--outline); }
</style>
