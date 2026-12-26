<script setup lang="ts">
import { computed } from "vue";
import { quickTimes } from "./entryRules";
import { nextDay, type Deadline } from "./tasks";

const props=defineProps<{today:string;now:string;time?:string|null;tomorrow?:boolean;disabled?:boolean}>();
defineEmits<{choose:[Deadline]}>();
const choices=computed(()=>{
  const {options,monday}=quickTimes(props.today,props.now);
  const time=props.time || null;
  return [
    ...options,
    ...(props.tomorrow ? [{label:"明天",dueDate:nextDay(props.today),dueTime:time}]:[]),
    {label:"下周一",dueDate:monday,dueTime:time}
  ];
});
</script>
<template>
  <div class="quick-times" role="group" aria-label="快捷改期">
    <button v-for="option in choices" :key="option.label" type="button"
      :title="[option.dueDate,option.dueTime].filter(Boolean).join(' ')" :disabled="disabled"
      @click="$emit('choose',{dueDate:option.dueDate,dueTime:option.dueTime})">{{option.label}}</button>
  </div>
</template>
<style scoped>
.quick-times {display:flex;gap:4px;flex:none;min-width:0;}
button{padding:4px 3px;min-height:26px;flex:1 0 auto;font-size:12px;white-space:nowrap;background:var(--brand-soft);color:var(--brand-ink);border-radius:8px;}
</style>
