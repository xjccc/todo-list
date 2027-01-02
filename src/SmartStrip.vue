<script setup lang="ts">
import {computed} from "vue";
import type {EntryState} from "./useEntry";
import {repeatLabel, shortDateLabel, type Task} from "./tasks";
import type {Entry} from "./entryRules";
import EntryReview from "./EntryReview.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{smart:EntryState;duplicate?:Task;today:string;disabled:boolean;preview:Entry|null}>();
const emit=defineEmits<{merge:[Task];apply:[Entry];focus:[]}>();
const summary = computed(()=>{
  const s = props.preview?.schedule;
  const parts:string[] = [];
  if(s?.planDate) parts.push(shortDateLabel(s.planDate,props.today,true)+"开始");
  if(s?.waitingUntil) parts.push(shortDateLabel(s.waitingUntil.slice(0,10),props.today,true,s.waitingUntil.slice(11))+"跟进");
  if(s?.repeat) parts.push(repeatLabel(s.repeat));
  if(s?.checklist?.length) parts.push("准备 "+s.checklist.length+" 项");
  if(s?.hint) parts.push(s.hint);
  return parts.join(" · ");
});
const reviewable = computed(()=>props.preview && (summary.value || props.smart.generated || props.smart.edited || props.smart.needsBoundaryReview));
const reviewNotice = computed(() => {
  const review = props.smart.reviewing;
  if (!review) return "";
  if (review.day !== props.today) return "日期已变化，请确认草稿中的日期和时间。";
  if (review.fromAI && !props.smart.generated) return "识别设置已变化或暂不可用，请核对保留的草稿。";
  if (props.smart.needsBoundaryReview) return "时间与标题连在一起，请核对这两项后再保存。";
  return "";
});
</script>
<template>
  <div v-if="smart.canRequest || smart.busy || duplicate || reviewable || smart.warning" class="smart-strip">
    <div v-if="smart.busy" role="status" class="line">
      <UiIcon name="sparkles" :size="15"/>正在识别本条输入…
      <button type="button" @click="smart.skip();emit('focus')">仅用本机</button>
    </div>
    <div v-else-if="smart.canRequest && !smart.generated && !smart.edited" class="line">
      <button type="button" class="send" :disabled="disabled" :title="'仅发送本条输入至 '+smart.prefs?.providerLabel+'，可能产生费用'"
        @click="smart.recognize(true)"><UiIcon name="sparkles" :size="14"/>发送本条给 AI</button>
      <span :title="smart.prefs?.providerLabel">{{ smart.prefs?.providerLabel }} · 可能收费</span>
    </div>
    <p v-if="smart.warning" role="alert">{{smart.warning}}</p>
    <template v-if="smart.needsBoundaryReview && !smart.busy">
      <div class="line boundary-review">
        <span role="status" class="boundary-hint">时间与标题连续，请核对</span>
        <button class="send" type="button" :disabled="disabled" @click="smart.confirmBoundary();emit('focus')">确认解析</button>
      </div>
    </template>
    <template v-if="reviewable && preview">
      <div class="line">
        <button type="button" class="review" :disabled="disabled" aria-label="核对识别结果" @click="smart.inspect(preview)">
          <UiIcon name="orbit" :size="15" /><b>{{smart.needsBoundaryReview?'待核对':smart.edited?'已调整':smart.generated?'AI 建议':'已识别'}}</b>
          <span :title="summary">{{summary || (smart.needsBoundaryReview ? '修改时间和标题' : '查看详情')}}</span><UiIcon name="chevron-right" :size="13" />
        </button>
        <button v-if="smart.generated || smart.edited" type="button" :disabled="disabled" @click="smart.skip();emit('focus')">撤回</button>
      </div>
      <p v-if="preview.note" role="status">{{preview.note}}</p>
    </template>
    <div v-if="duplicate && !smart.busy" class="line duplicate">
      <UiIcon name="layers" :size="14"/>
      <span :title="duplicate.title">已有「{{ duplicate.title }}」</span>
      <small v-if="duplicate.dueDate">{{shortDateLabel(duplicate.dueDate,today,true,duplicate.dueTime)}}</small>
      <button type="button" class="send" :disabled="disabled" title="保留已有标题，更新指定时间与安排，追加新步骤"
        @click="emit('merge',duplicate)">合并</button>
    </div>
  </div>
  <EntryReview v-if="smart.reviewing" :entry="smart.reviewing.entry" :notice="reviewNotice"
    @apply="emit('apply',$event)" @close="smart.reviewing=undefined;emit('focus')"/>
</template>
<style scoped>
.smart-strip{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr);gap:4px;min-width:0;flex:none;color:var(--muted);font-size:12px;line-height:1.45;}
.line,button{display:flex;align-items:center;gap:5px;min-width:0;}
.line{padding-inline:3px;}
span {flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
small{font-size:12px;white-space:nowrap;}
button{flex:none;padding:4px 7px;min-height:27px;font-size:12px;}
.review{flex:1;color:var(--muted);text-align:left;background:var(--soft);}
.review b{color:var(--brand-ink);font-weight:550;white-space:nowrap;}
.send{color:var(--brand-ink);background:var(--soft);font-weight:550;}
.boundary-hint{white-space:normal;overflow-wrap:anywhere;}
p{margin:0;padding:0 5px;overflow-wrap:anywhere;max-height:3.1em;overflow:auto;}
</style>
