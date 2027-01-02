<script setup lang="ts">
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";
import ChecklistEditor from "./ChecklistEditor.vue";
import type { ChecklistItem, Schedule } from "./tasks";
const icons = {
  people:"会议", video:"视频", route:"出行", phone:"电话", document:"材料", wallet:"账单", activity:"运动", box:"取件",
  health:"就诊", school:"学校", code:"技术", photo:"影像", home:"家务", meal:"用餐", cart:"购物", heart:"生活", bell:"通用",
} as const;
const iconOptions = [
  { value: "", label: "自动匹配" },
  ...Object.entries(icons).map(([value, label]) => ({ value, label })),
];
const details = defineModel<{icon:string;hint:string;checklist:ChecklistItem[]}>({required:true});
function isIcon(value:string): value is keyof typeof icons {
  return Object.hasOwn(icons, value);
}
</script>
<script lang="ts">
export function detailDraft(schedule?: Schedule) {
  return {icon:schedule?.icon ?? "", hint:schedule?.hint ?? "",
    checklist:schedule?.checklist?.map(item=>({...item})) ?? []};
}
export function toDetails(draft: ReturnType<typeof detailDraft>): Schedule {
  const checklist = draft.checklist.filter(item=>item.text.trim()).map(item=>({text:item.text.trim(),done:item.done}));
  return {
    ...(draft.icon ? {icon:draft.icon} : {}),
    ...(draft.hint.trim() ? {hint:draft.hint.trim()} : {}),
    ...(checklist.length ? {checklist} : {}),
  };
}
</script>
<template>
  <div class="task-details">
    <ChecklistEditor v-model="details.checklist"/>
    <label>
      <span><UiIcon :name="isIcon(details.icon) ? details.icon : 'sparkles'" :size="16"/>任务图标</span>
      <UiSelect v-model="details.icon" label="任务图标" :options="iconOptions" />
    </label>
    <label>
      <span><UiIcon name="bell" :size="16"/>提醒文案</span>
      <input type="text" v-model="details.hint" maxlength="160" placeholder="使用场景提示">
    </label>
  </div>
</template>
<style scoped>
.task-details { display: grid; gap: 7px; grid-column: 1/-1; padding: 5px 0 10px; }
.task-details:not(:first-child) { border-top: 1px solid var(--line); }
label { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; font-size: 13px; }
label span { display: flex; align-items: center; gap: 6px; }
label svg { color: var(--muted); }
input { width: 100%; font-size: 13px; background: var(--field); padding: 6px; border: 1px solid var(--outline); }
</style>
