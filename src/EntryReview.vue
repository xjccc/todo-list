<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { validDeadline, validCalendarDate, type Schedule } from "./tasks";
import type { Entry } from "./entryRules";
import TaskDetails, {detailDraft, toDetails} from "./TaskDetails.vue";
import RepeatEditor from "./RepeatEditor.vue";

const props = defineProps<{entry:Entry;notice:string}>();
const emit = defineEmits<{apply:[Entry];close:[]}>();
const dialog = ref<HTMLDialogElement>();
const title = ref(props.entry.title);
const day = ref(props.entry.dueDate ?? ""), time = ref(props.entry.dueTime ?? "");
const schedule = props.entry.schedule;
const plan = ref(schedule?.planDate ?? "");
const follow = ref(schedule?.waitingUntil?.replace(" ","T") ?? "");
const lead = ref<number | "">(schedule?.remindBefore ?? 0);
const repeat = ref(schedule?.repeat ? {...schedule.repeat} : undefined);
const details = ref(detailDraft(schedule));
const error = computed(() => {
  if (!title.value.trim()) return "请填写标题";
  if (!validDeadline(day.value||null,time.value||null)) return "请核对截止日期和时间";
  if (plan.value && !validCalendarDate(plan.value)) return "请核对计划日期";
  if (repeat.value && (!day.value || (repeat.value.until && repeat.value.until<day.value))) return "请核对重复起止日期";
  if (lead.value && !time.value) return "提前提醒需要截止时间";
  return "";
});
function clearMissing(event:Event) {
  if (!(event.target instanceof HTMLInputElement) || event.target.value) return;
  if (event.target.type === "date") { time.value=""; repeat.value=undefined; }
  lead.value=0;
}
function apply(){
  if (error.value) return;
  const next:Schedule = toDetails(details.value);
  if (plan.value) next.planDate = plan.value;
  if (follow.value) next.waitingUntil = follow.value.replace("T"," ");
  if (lead.value) next.remindBefore = lead.value;
  if (repeat.value) next.repeat = {...repeat.value};
  emit("apply",{title:title.value.trim(),dueDate:day.value||null,dueTime:time.value||null,schedule:next});
}
onMounted(()=>dialog.value?.showModal());
</script>
<template>
  <dialog ref="dialog" aria-labelledby="entry-review-title" @keydown.stop @cancel.prevent="emit('close')">
    <form @submit.prevent="apply">
      <strong id="entry-review-title">核对识别结果</strong>
      <div class="review-fields inset-scroll">
        <label>任务名称<input type="text" v-model="title" maxlength="2000" required></label>
        <label>截止日期<input type="date" v-model="day" min="0001-01-01" max="9999-12-31"
          @input="clearMissing"></label>
        <label>截止时间<input type="time" v-model="time" :disabled="!day" @input="clearMissing"></label>
        <label>提前分钟<input type="number" v-model.number="lead" min="0" max="10080" step="1" :disabled="!time"></label>
        <label>计划执行<input type="date" v-model="plan" min="0001-01-01" max="9999-12-31"></label>
        <label>等待跟进<input type="datetime-local" v-model="follow" min="0001-01-01T00:00" max="9999-12-31T23:59"></label>
        <RepeatEditor v-model="repeat" :due-date="day||null"/>
        <TaskDetails v-model="details" />
      </div>
      <p v-if="error || notice" role="alert">{{error || notice}}</p>
      <footer><button type="button" @click="emit('close')">取消</button><button class="primary" :disabled="!!error">应用到草稿</button></footer>
    </form>
  </dialog>
</template>
<style scoped>
dialog{inset-block-start:var(--title-inset,0px);border:1px solid var(--outline);background:var(--surface);color:var(--text);max-height:none;max-width:none;padding:0;width:min(385px,calc(100vw - 14px));border-radius:17px;box-shadow:var(--shadow);}
dialog::backdrop{background:rgb(11 28 55 / .27)}
form{max-height:calc(100vh - var(--title-inset,0px) - 14px);padding:12px;display:flex;flex-direction:column;gap:8px;}
.review-fields{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;min-height:0;overflow:auto;padding:3px;}
.review-fields>label{display:grid;grid-template-columns:4.1em minmax(0,1fr);align-items:center;font-size:13px;gap:6px;}
.review-fields>label>input{padding:7px 5px;background:var(--field);border:1px solid var(--line);font-size:13px;width:100%;}
footer{display:flex;gap:8px;}button{flex:1;min-height:32px;font-size:14px;}
p{color:var(--danger);font-size:12px;margin:0;}
</style>
