<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { AiSettings } from "./assistant";
import { desktop } from "./desktop";
import { generateEffect, loadEffect, previewFullscreen, readReminders, saveEffect, setReminders, setSoundEnabled, soundEnabled } from "./reminders";
import { defaultEffect, effectLabels, exampleHtml, parseEffect, type EffectSpec, type ReminderEffect } from "./reminderEffect";
import ReminderPreview from "./ReminderEffect.vue";
import UiIcon from "./UiIcon.vue";
import QuietHours from "./QuietHours.vue";

const emit = defineEmits<{ state: [state: { dirty: boolean; busy: boolean }] }>();
const colors = { gold: "金色", silver: "银白", rose: "玫瑰色" };
const editors = { json: "JSON", html: "HTML", ai: "AI 生成" } as const;
type Editor = keyof typeof editors;
const enabled = ref<boolean | null>(null);
const busy = ref(false);
const quietBusy = ref(false);
const switchError = ref("");
const sound = ref(soundEnabled());
const previewError = ref("");

const saved = shallowRef(loadEffect());
const draft = shallowRef(saved.value);
const dirty = computed(() => JSON.stringify(saved.value) !== JSON.stringify(draft.value));
const replay = ref(0);
const notice = ref("");
const saveError = ref("");
const dialog = ref<HTMLDialogElement>();
const editor = ref<Editor>("json");
const input = ref<HTMLTextAreaElement>();
const source = ref("");
const outgoing = shallowRef<AiSettings | null>(null);
const canSend = ref(false);
let confirmTimer: number | undefined;

function toggleSound(event: Event) {
  try {
    setSoundEnabled(!sound.value);
    sound.value = !sound.value;
    previewError.value = "";
  } catch {
    if (event.target instanceof HTMLInputElement) event.target.checked = sound.value;
    previewError.value = "无法保存提示音设置";
  }
}

async function fullscreen() {
  if ("html" in draft.value) return;
  previewError.value = "";
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    previewError.value = "已开启减少动态效果，仅显示静态预览。";
    return;
  }
  try {
    await previewFullscreen(draft.value);
  } catch (error) {
    previewError.value = String(error);
  }
}

// A second click on the same spot must not approve a newly opened preview.
watch(outgoing, request => {
  window.clearTimeout(confirmTimer);
  canSend.value = false;
  if (request) confirmTimer = window.setTimeout(() => { canSend.value = true; }, 600);
});
onBeforeUnmount(() => window.clearTimeout(confirmTimer));
const issue = ref("");
const feedback = ref<HTMLElement>();
watch([dirty, busy, quietBusy], () => emit("state", { dirty: dirty.value, busy: busy.value || quietBusy.value }), { immediate: true });
watch(issue, () => feedback.value?.scrollIntoView({ block: "nearest" }), { flush: "post" });

async function readSwitch() {
  try {
    enabled.value = await readReminders();
  } catch {
    enabled.value = null;
    switchError.value = "无法读取提醒开关。";
  }
}

async function updateSwitch(next?: boolean) {
  if (busy.value) return;
  busy.value = true;
  switchError.value = "";
  try {
    if (next === undefined) await readSwitch();
    else {
      enabled.value = next;
      await setReminders(next);
    }
  } catch (error) {
    switchError.value = String(error);
    await readSwitch();
  } finally {
    busy.value = false;
  }
}

onMounted(() => updateSwitch());

function preview(effect: ReminderEffect) {
  draft.value = effect;
  previewError.value = "";
  notice.value = "";
  saveError.value = "";
  replay.value++;
}

function choose(effect: EffectSpec["effect"]) {
  const spec = "html" in draft.value ? defaultEffect : draft.value;
  preview({ ...spec, effect });
}

function save() {
  try {
    saveEffect(draft.value);
    saved.value = draft.value;
    saveError.value = "";
    notice.value = "动效已保存";
  } catch {
    saveError.value = "动效未能保存，请检查本机存储空间后重试。";
  }
}

async function openEditor(kind: Editor) {
  editor.value = kind;
  outgoing.value = null;
  issue.value = "";
  const effect = draft.value;
  switch (kind) {
    case "json": source.value = JSON.stringify("html" in effect ? defaultEffect : effect, null, 2); break;
    case "html": source.value = "html" in effect ? effect.html : exampleHtml; break;
    case "ai": source.value = ""; break;
  }
  await nextTick();
  input.value?.setSelectionRange(0, 0);
  dialog.value?.showModal();
}

function previewCode() {
  try {
    if (source.value.length > 4096) throw new Error("动效代码最多 4096 个字符");
    const effect = editor.value === "html"
      ? parseEffect({ html: source.value })
      : parseEffect(JSON.parse(source.value));
    if (editor.value === "json" && "html" in effect) throw new Error("请从 HTML 入口编辑自定义标签");
    preview(effect);
    dialog.value?.close();
  } catch (error) {
    issue.value = error instanceof SyntaxError ? "JSON 格式有误，请检查双引号和逗号。"
      : error instanceof Error ? error.message : String(error);
  }
}

async function prepareRequest() {
  if (busy.value || !source.value.trim()) return;
  busy.value = true;
  issue.value = "";
  try {
    const settings = await desktop.aiSettings();
    if (!settings.credentialSupported || settings.credentialSaved === null) {
      issue.value = "无法读取系统凭据，请检查钥匙串或凭据库权限。";
    } else if (!settings.config.enabled || !settings.credentialSaved || !settings.endpoint || !settings.config.model.trim()) {
      issue.value = "请先在「AI 助手」中启用服务商，配置模型和 API Key。";
    } else if (!settings.effectSystemPrompt) {
      issue.value = "无法读取动效提示词，请重新打开设置。";
    } else {
      outgoing.value = settings;
    }
  } catch (error) {
    issue.value = String(error);
  } finally {
    busy.value = false;
  }
}

async function send() {
  const request = outgoing.value;
  if (!request || busy.value || !canSend.value) return;
  busy.value = true;
  try {
    preview(await generateEffect(source.value, request.config));
    dialog.value?.close();
  } catch (error) {
    issue.value = String(error);
  } finally {
    outgoing.value = null;
    busy.value = false;
  }
}
</script>

<template>
  <section class="reminders" aria-label="提醒设置">
    <div>
      <label class="checklabel">
        <UiIcon name="bell" /><strong>到期提醒</strong>
        <input class="switch" type="checkbox" aria-label="到期提醒" :checked="enabled === true"
          :disabled="enabled === null || busy" @change="updateSwitch(($event.target as HTMLInputElement).checked)">
      </label>
      <p class="muted key-hint">内置动效全屏播放。主窗按 <kbd>F6</kbd> 切到提醒，回车确认。</p>
      <p v-if="switchError" role="alert" class="panel-error">
        {{ switchError }} <button v-if="enabled === null" :disabled="busy" @click="updateSwitch()">重新读取</button>
      </p>
    </div>
    <QuietHours @busy="quietBusy = $event" />
    <div class="stage" role="group" aria-label="动效预览">
      <ReminderPreview :key="replay" :effect="draft" />
      <button aria-label="重播动效" title="重播动效" @click="replay++"><UiIcon name="refresh" :size="15" /></button>
      <span class="muted">{{ 'html' in draft ? '自定义 HTML' : colors[draft.palette] + ' · ' + draft.duration + ' 秒' }}</span>
    </div>
    <div class="segments" role="group" aria-label="内置动效">
      <button v-for="(label, id) in effectLabels" :key="id" :disabled="busy"
        :aria-pressed="'effect' in draft && draft.effect === id" @click="choose(id)">{{ label }}</button>
    </div>
    <div v-if="'effect' in draft" class="playback">
      <label class="checklabel">系统提示音
        <input type="checkbox" class="switch" aria-label="系统提示音" :checked="sound" @change="toggleSound">
      </label>
      <button type="button" :disabled="busy" @click="fullscreen"><UiIcon name="expand" :size="15" />全屏预览</button>
    </div>
    <p v-if="previewError" role="status" class="muted">{{ previewError }}</p>
    <div class="actions" role="group" aria-label="自定义动效">
      <button v-for="(label, id) in editors" :key="id" :disabled="busy" @click="openEditor(id)">
        <UiIcon v-if="id === 'ai'" name="sparkles" :size="15" />{{ label }}
      </button>
    </div>
    <p v-if="saveError" class="panel-error" role="alert">{{ saveError }}</p>
    <div class="actions save">
      <button :disabled="busy || !dirty" @click="preview(saved)">还原</button>
      <button class="primary" :disabled="busy || !dirty" @click="save">{{ notice || '保存动效' }}</button>
    </div>

    <dialog ref="dialog" aria-labelledby="effect-title" @cancel="busy && $event.preventDefault()">
      <div class="editor">
        <h3 id="effect-title">{{ outgoing ? '确认发送' : editors[editor] + ' 动效' }}</h3>
        <div v-if="outgoing" class="content">
          <p>{{ outgoing.config.profileName }} · {{ outgoing.config.model }}</p>
          <p class="muted">{{ outgoing.endpoint }}</p>
          <strong>动效描述</strong>
          <p class="prompt">{{ source }}</p>
          <details>
            <summary>查看完整系统提示词</summary>
            <p class="prompt muted">{{ outgoing.effectSystemPrompt }}</p>
          </details>
          <p class="muted">仅发送以上两段提示词，服务商可能收费。</p>
        </div>
        <div v-else class="content">
          <p v-if="editor === 'ai'" class="muted">描述想要的效果，AI 会用内置动效生成配置。</p>
          <p v-else-if="editor === 'html'" class="muted">支持 1–12 个并列 span，可用 pop、float、spin、pulse 动画。脚本和外部资源不可用。</p>
          <p v-else class="muted">可选 {{ Object.keys(effectLabels).join("、") }}，配色 gold、silver、rose。时长 1–5 秒，粒子 8–100 个。</p>
          <textarea ref="input" v-model="source" autofocus :aria-label="editor === 'ai' ? '动效描述' : editors[editor] + ' 代码'"
            :class="{ code: editor !== 'ai' }" :rows="editor === 'ai' ? 4 : 7" :readonly="busy"
            :maxlength="editor === 'ai' ? 2000 : undefined"
            :placeholder="editor === 'ai' ? '例如，银白色光环轻轻扩散，持续 3 秒' : '在此输入动效代码'"
            spellcheck="false" @input="issue = ''"></textarea>
          <p v-if="issue" ref="feedback" role="alert" class="panel-error">{{ issue }}</p>
        </div>
        <div class="actions">
          <button :disabled="busy" @click="outgoing ? outgoing = null : dialog?.close()">{{ outgoing ? '返回' : '取消' }}</button>
          <button v-if="outgoing" class="primary" :disabled="busy || !canSend" @click="send">{{ busy ? '正在生成…' : '确认发送' }}</button>
          <button v-else-if="editor === 'ai'" class="primary" :disabled="busy || !source.trim()" @click="prepareRequest">检查发送内容</button>
          <button v-else class="primary" @click="previewCode">预览动效</button>
        </div>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.reminders, .editor, .content { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.reminders { flex: none; min-width: 0; padding: 4px; gap: 8px; font-size: 13px; }
.key-hint { font-size: 12px; }
.key-hint kbd { font: inherit; font-weight: 600; color: var(--brand-ink); }
.checklabel { font-size: 15px; margin-bottom: 5px; }
.checklabel strong { flex: 1; font-weight: 620; }
.checklabel svg, .playback button svg, .actions button svg { color: var(--brand-ink); }
.playback, .playback button { display: flex; align-items: center; gap: 7px; }
.playback { justify-content: space-between; }
.playback .checklabel { font-size: 13px; margin: 0; gap: 10px; }
.playback button { min-height: 30px; }
.stage {
  position: relative; height: clamp(88px, 21vh, 116px); overflow: hidden; border-radius: 14px;
  background: radial-gradient(ellipse at 50% 30%, var(--brand-soft), var(--field));
  border: 1px solid var(--hairline);
}
.stage button {
  position: absolute; top: 6px; right: 6px; padding: 0; width: 27px; height: 27px;
  border-radius: 9px; display: grid; place-items: center; color: var(--brand-ink);
}
.stage span { position: absolute; bottom: 7px; left: 10px; font-size: 11px; }
.actions { display: flex; gap: 7px; }
.actions button { display: flex; gap: 5px; justify-content: center; align-items: center; flex: 1; min-height: 33px; border-radius: 10px; }
.actions button.primary { flex: 2; }
.save { padding-top: 8px; border-top: 1px solid var(--hairline); }
.save button { font-size: 14px; min-height: 36px; }
dialog { width: min(340px, 92%); border: 1px solid var(--outline); background: var(--surface);
  border-radius: 17px; box-shadow: var(--shadow); color: var(--text); padding: 0; }
dialog::backdrop { background: rgb(0 0 0 / .28); }
.editor { padding: 15px; max-height: calc(100vh - 48px); grid-template-rows: auto minmax(0, 1fr) auto; }
.editor h3 { font-size: 16px; }
.content { overflow: auto; padding: 3px 10px 3px 3px; margin: -3px -10px -3px -3px; scrollbar-width: thin; }
.content > * { min-width: 0; }
textarea { resize: vertical; min-height: 76px; line-height: 1.45; }
.code { font: 12px/1.5 ui-monospace, monospace; }
summary { cursor: pointer; }
.prompt { white-space: pre-wrap; user-select: text; }
@media (max-height: 450px) {
  .reminders { gap: 7px; }
  .stage { height: 88px; }
}
</style>
