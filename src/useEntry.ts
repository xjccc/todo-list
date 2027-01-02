import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch, type Ref } from "vue";
import { localEntry, type Entry } from "./entryRules";
import { cautiousTitle, sceneIcon, suggestedLead } from "./intent";
import { preferredLead } from "./habits";
import { readSmartPrefs, recognizeEntry, type SmartPrefs } from "./smartApi";
import { isLinkPrefix } from "./taskLink";
import { localDay, localTime, mergeableTitle, validDeadline, type Schedule, type Task } from "./tasks";

export function duplicateOf(tasks: Task[], title: string) {
  if (!title.trim()) return;
  const open = tasks.filter(t => !t.completed);
  return open.find(t => t.title === title) ?? open.find(t => cautiousTitle(t.title) === cautiousTitle(title) && mergeableTitle(t.title,title));
}

export function scheduleFor(entry: Entry | null, lead?: number) {
  const schedule: Schedule = {...entry?.schedule};
  if (lead) schedule.remindBefore = lead;
  else delete schedule.remindBefore;
  return Object.keys(schedule).length ? schedule : undefined;
}

function combine(local: Entry | null, ai: Entry, text: string): Entry {
  // Explicit times and preparation items always win over a generated suggestion.
  const schedule: Schedule = {...ai.schedule, ...local?.schedule};
  const dueDate = local?.dueDate ?? ai.dueDate;
  const dueTime = local?.dueTime ?? ai.dueTime;
  if (!validDeadline(dueDate,dueTime) || (schedule.repeat && !dueDate)) throw Error("识别结果缺少有效日期");
  if (!dueTime) delete schedule.remindBefore;
  if (cautiousTitle(text)) {
    delete schedule.icon;
    delete schedule.hint;
    if (!local?.schedule?.remindBefore) delete schedule.remindBefore;
  }
  return { ...ai, title:cautiousTitle(text) ? local?.title ?? text : ai.title, dueDate, dueTime, schedule };
}

export function useEntry(draft: Ref<string>, composing: Ref<boolean>, keep: Ref<boolean>,
                         clock: () => Date, canSend: () => boolean) {
  const prefs = shallowRef<SmartPrefs>();
  const busy = ref(false), warning = ref("");
  // A review owns its initial values even when the live suggestion expires.
  const reviewing = shallowRef<{entry: Entry; day: string; fromAI: boolean}>();
  const generated = shallowRef<Entry>();
  const edited = shallowRef<Entry>();
  const stopped = ref(false);
  const boundaryAccepted = ref(false);
  const local = computed(() => keep.value || composing.value ? null : localEntry(draft.value,clock()));
  const entry = computed(() => {
    if (keep.value || composing.value) return null;
    if (edited.value) return edited.value;
    if (!generated.value || !local.value || !/(分钟|小时|天)后/.test(draft.value)) return generated.value ?? local.value;
    return {...generated.value, dueDate:local.value.dueDate, dueTime:local.value.dueTime};
  });
  const needsBoundaryReview = computed(() => !!local.value?.needsBoundaryReview && !edited.value && !boundaryAccepted.value);
  function confirmBoundary() {
    if (!needsBoundaryReview.value) return;
    suspend();
    boundaryAccepted.value = true;
  }
  const available = computed(() => !!prefs.value?.ready && prefs.value.mode !== "local"
    && !keep.value && !composing.value && !isLinkPrefix(draft.value));
  const canRequest = computed(() => available.value && canSend());
  let generation = 0, readVersion = 0, timer: number | undefined;
  let cache: {key:string;value:Entry} | undefined;
  const inflight = new Map<string,Promise<Entry>>();
  function cancel() {
    generation++;
    window.clearTimeout(timer);
    busy.value = false;
  }
  function reset() {
    cancel();
    warning.value = "";
    reviewing.value = undefined;
    edited.value = generated.value = undefined;
    stopped.value = boundaryAccepted.value = false;
  }
  async function refresh() {
    const version = ++readVersion;
    const value = await readSmartPrefs().catch(() => undefined);
    if (version !== readVersion) return;
    if (value?.revision !== prefs.value?.revision || value?.profileRevision !== prefs.value?.profileRevision || !value?.ready) {
      cancel();
      cache = undefined;
      if (generated.value) boundaryAccepted.value = false;
      generated.value = undefined;
    }
    prefs.value = value;
  }
  function skip() {
    reset();
    stopped.value = true;
  }
  function edit(value: Entry) {
    cancel();
    edited.value = value;
    reviewing.value = undefined;
    warning.value = "";
  }
  async function recognize(manual: boolean) {
    const config = prefs.value, text = draft.value.trim();
    if (!config || !available.value || !text || !canSend() || reviewing.value || busy.value || (!manual && !config.autoSend)) return;
    cancel();
    const id = generation;
    boundaryAccepted.value = false;
    busy.value = true;
    warning.value = "";
    stopped.value = false;
    const date = new Date();
    const key = JSON.stringify([config.revision,config.profileRevision,localDay(date),localTime(date),text]);
    try {
      let value = cache?.key === key ? cache.value : undefined;
      if (!value) {
        let request = inflight.get(key);
        if (!request) {
          request = recognizeEntry(text,manual,config).finally(() => inflight.delete(key));
          inflight.set(key,request);
        }
        value = await request;
      }
      if (generation !== id || !canSend()) return;
      const current = new Date();
      if (localDay(current) !== localDay(date) || localTime(current) !== localTime(date)) {
        warning.value = "时间已变化，请重新识别";
        return;
      }
      generated.value = combine(local.value,value,text);
      cache = {key,value};
    } catch (error) {
      if (generation === id) warning.value = (String(error).replace(/^Error: /,"").slice(0,75) || "识别失败") + " · 已保留本机结果";
    } finally { if (id === generation) busy.value = false; }
  }
  function suspend() {
    cancel();
    stopped.value = true;
  }
  function inspect(value: Entry) {
    suspend();
    reviewing.value = {entry: value, day: localDay(clock()), fromAI: !!generated.value && !edited.value};
  }
  function suggest(value: Entry, today: string, now: string) {
    const scene = sceneIcon(value.title);
    const learned = prefs.value?.learn && scene ? preferredLead(scene) : undefined;
    return suggestedLead(value.title,value.dueDate,value.dueTime,today,now,learned);
  }
  function scheduleAuto() {
    window.clearTimeout(timer);
    const text = draft.value.trim(), config = prefs.value;
    if (!text || !config?.autoSend || !available.value || !canSend()) return;
    // A pasted work item can contain private project identifiers, even in
    // a link we cannot import or when surrounded by ordinary task text.
    if (/devops\.aliyun\.com/i.test(text)) return;
    // Simple local parses never consume a request in hybrid mode.
    if (config.mode === "hybrid" && (local.value || Array.from(text).length < 3)) return;
    timer = window.setTimeout(() => {
      if (document.visibilityState !== "hidden" && document.hasFocus() && !stopped.value) void recognize(false);
    },800);
  }
  watch([draft, keep], () => {
    reset();
    scheduleAuto();
  }, {flush:"sync"});
  watch(composing, active => {
    if (active) cancel();
    else if (!edited.value && !generated.value && !stopped.value) scheduleAuto();
  }, {flush:"sync"});
  watch(() => localDay(clock()), () => {
    cache = undefined;
    boundaryAccepted.value = false;
    if (!generated.value || edited.value) return;
    cancel();
    generated.value = undefined;
    warning.value = "日期已变化，请重新核对时间";
  }, {flush:"sync"});
  onMounted(() => {
    void refresh();
    window.addEventListener("smart-prefs-changed",refresh);
    window.addEventListener("focus",refresh);
    window.addEventListener("blur",cancel);
  });
  onBeforeUnmount(() => {
    cancel();
    readVersion++;
    window.removeEventListener("smart-prefs-changed",refresh);
    window.removeEventListener("focus",refresh);
    window.removeEventListener("blur",cancel);
  });
  return reactive({prefs, canRequest, entry, reviewing, busy, warning, generated, edited, needsBoundaryReview, confirmBoundary, refresh, skip, inspect, edit, recognize, suspend, suggest});
}

export type EntryState = ReturnType<typeof useEntry>;
