<script setup lang="ts">
import {computed, ref} from "vue";
import {forToday, unfinished, shortDateLabel, type Task} from "./tasks";
import UiIcon from "./UiIcon.vue";
const props=defineProps<{tasks:Task[];today:string;now:string;disabled:boolean}>();
defineEmits<{choose:[Task]}>();
const key="todo:hide-picks";
function lastDismissal(){
  try{return localStorage.getItem(key);}catch{return null;}
}
const hidden=ref(lastDismissal());
const open=ref(false);
function dismiss(){
  hidden.value=props.today;
  try{localStorage.setItem(key,props.today);}catch{/* Session-only dismissal. */}
}
const picks=computed(()=>{
  const slots=3-props.tasks.filter(t=>!t.completed && t.schedule?.focusDate===props.today).length;
  if(slots<=0) return [];
  function rank(t:Task) {
    if(t.priority==="high" && forToday(t,props.today,props.now)) return 0;
    if(t.dueDate===props.today && t.dueTime) return 1;
    if(t.priority==="high") return 2;
    return t.priority==="low"?4:3;
  }
  return unfinished(props.tasks,props.today,"all",props.now)
    .filter(t=>!t.schedule?.waitingUntil && t.schedule?.focusDate!==props.today &&
      (t.priority==="high" || forToday(t,props.today,props.now)))
    .sort((a,b)=>rank(a)-rank(b)).slice(0,slots);
});
</script>
<template>
  <div v-if="picks.length && hidden!==today" class="picks">
    <div class="bar">
      <button :aria-expanded="open" @click="open=!open"><UiIcon name="orbit" :size="16"/>今日推荐 · {{picks.length}} 项<UiIcon name="chevron-down" :size="13"/></button>
      <button class="dismiss" aria-label="今天不再推荐" @click="dismiss"><UiIcon name="x" :size="14"/></button>
    </div>
    <template v-if="open">
      <button v-for="task in picks" :key="task.id" class="pick" :disabled="disabled"
        :aria-label="'采纳为今日重点：'+task.title" @click="$emit('choose',task)">
        <UiIcon name="star" :size="14"/><span>{{task.title}}</span>
        <small>{{task.dueDate?shortDateLabel(task.dueDate,today,false,task.dueTime,now):'高优先级'}}</small>
      </button>
    </template>
  </div>
</template>
<style scoped>
.picks{display:grid;gap:3px;flex:none;max-height:25vh;overflow:auto;}
.bar,button{display:flex;gap:6px;align-items:center;min-width:0;}
.bar{justify-content:space-between;}
button{font-size:13px;color:var(--brand-ink);padding:4px 6px;min-height:26px;}
.pick{background:var(--subtle);color:var(--text);text-align:left;}
span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
small,.dismiss{color:var(--muted);}
</style>
