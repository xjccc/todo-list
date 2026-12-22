<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props=defineProps<{title:string;enabled:boolean;locked:boolean;previewOpen:boolean}>();
const emit=defineEmits<{preview:[trigger:HTMLElement]}>();
const button=ref<HTMLButtonElement>();
const content=ref<HTMLSpanElement>();
const overflowing=ref(false);
const running=ref(false);
let motion:MediaQueryList|undefined;
let resize:ResizeObserver|undefined;
let animation:Animation|undefined;
const hover=ref(false);
const focused=ref(false);
let mounted=false;
let revision=0;

function stop(){
  animation?.cancel();
  animation=undefined;
  running.value=false;
}
function pauseState(){
  if(!animation)return;
  if(hover.value||focused.value||props.previewOpen||props.locked||document.hidden) animation.pause();
  else animation.play();
}
async function measure(){
  const attempt=++revision;
  stop();
  await nextTick();
  if(!mounted||attempt!==revision||!button.value||!content.value)return;
  const distance=Math.ceil(content.value.scrollWidth-button.value.clientWidth);
  overflowing.value=distance>1;
  if(!overflowing.value||!props.enabled||motion?.matches||!content.value.animate)return;
  running.value=true;
  await nextTick();
  if(!mounted||attempt!==revision||!content.value)return;
  // A single text node travels at a fixed CSS-pixel speed. Hold both ends,
  // then reset without duplicating the text or moving the due-date label.
  const first=2600, travel=1000*distance/38, last=1600, total=first+travel+last+travel;
  animation=content.value.animate([
    {transform:"translateX(0)",offset:0},
    {transform:"translateX(0)",offset:first/total},
    {transform:`translateX(-${distance}px)`,offset:(first+travel)/total},
    {transform:`translateX(-${distance}px)`,offset:(first+travel+last)/total},
    {transform:"translateX(0)",offset:1}
  ],{duration:total,iterations:Infinity,easing:"linear"});
  pauseState();
}
function activate(){if(overflowing.value&&!props.locked&&button.value)emit("preview",button.value);}
onMounted(()=>{
  mounted=true;
  motion=matchMedia("(prefers-reduced-motion: reduce)");
  motion.addEventListener("change",measure);
  document.addEventListener("visibilitychange",pauseState);
  document.fonts?.addEventListener("loadingdone",measure);
  if(typeof ResizeObserver!=="undefined"&&button.value){
    resize=new ResizeObserver(()=>void measure());
    resize.observe(button.value);
  }
  void measure();
});
watch(()=>[props.title,props.enabled],()=>void measure());
watch(()=>[props.previewOpen,props.locked],pauseState);
onBeforeUnmount(()=>{
  mounted=false;revision++;
  stop();
  resize?.disconnect();
  motion?.removeEventListener("change",measure);
  document.removeEventListener("visibilitychange",pauseState);
  document.fonts?.removeEventListener("loadingdone",measure);
});
</script>

<template>
  <button ref="button" type="button" class="focus-task-name" :class="{running,overflowing}"
    :title="title" :aria-label="overflowing?'查看全文：'+title:title"
    :disabled="locked" :aria-disabled="!overflowing||locked" :tabindex="overflowing?0:-1" :aria-haspopup="overflowing?'dialog':undefined"
    :data-overflow="overflowing" :data-running="running" @click="activate"
    @mouseenter="hover=true;pauseState()" @mouseleave="hover=false;pauseState()"
    @focus="focused=true;pauseState()" @blur="focused=false;pauseState()">
    <span ref="content" class="moving-title">{{title}}</span>
  </button>
</template>
<style scoped>
.focus-task-name{display:block;width:100%;min-width:0;padding:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;text-align:left;border-radius:3px;font-weight:inherit;line-height:inherit;cursor:default;}
.focus-task-name.overflowing{cursor:pointer;text-decoration:underline dotted;text-underline-offset:3px;text-decoration-color:var(--line);}
.focus-task-name.overflowing:hover,.focus-task-name.overflowing:focus-visible{text-decoration-color:var(--accent);}
.focus-task-name:not(.overflowing):hover{background:transparent;}
.moving-title{display:block;width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.running .moving-title{width:max-content;max-width:none;overflow:visible;text-overflow:clip;}
</style>
