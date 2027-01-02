<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { AiSettings } from "./assistant";
import { desktop } from "./desktop";
import {
  generateEffect, loadLastPrompt, previewFullscreen, migrateGenerations, readGenerations, readReminders, removeGeneration, type GeneratedEffect,
  rememberGeneration, rememberPrompt, setReminders, setSoundEnabled, soundEnabled,
} from "./reminders";
import { blossom } from "./scenePresets";
import { blossomPrompt, defaultEffect, effectLabels } from "./reminderEffect";
import { checkName, maxEffectName, readLegacyEffect, readLibrary, writeLibrary, type EffectChoice, type EffectLibrary } from "./effectLibrary";
import EffectTuner from "./EffectTuner.vue";
import EffectPicker from "./EffectPicker.vue";
import ReminderPreview from "./ReminderEffect.vue";
import UiIcon from "./UiIcon.vue";
import QuietHours from "./QuietHours.vue";

const emit = defineEmits<{ state: [state: { dirty: boolean; busy: boolean }] }>();
const colors = { gold: "金色", silver: "银白", rose: "玫瑰色" };
const historyWarning = ref("");
const generations = shallowRef<GeneratedEffect[]>([]);
try { generations.value = readGenerations(); }
catch { historyWarning.value = "无法读取本机 AI 历史，原记录已保留。"; }
try { migrateGenerations(generations.value); }
catch { historyWarning.value = "旧动效尚未迁移，请检查本机存储空间。"; }
const lastGeneration = computed(() => generations.value[0]);
const enabled = ref<boolean | null>(null);
const busy = ref(false);
const quietBusy = ref(false);
const switchError = ref("");
const sound = ref(soundEnabled());
const previewError = ref("");

const libraryError = ref("");
function initialLibrary(): EffectLibrary {
  try { return readLibrary(); }
  catch {
    libraryError.value = "无法读取本机动效库。为保留原数据，暂时只能预览。";
    return { active: { effect: defaultEffect }, favorites: [] };
  }
}
const library = shallowRef(initialLibrary());
const selection = shallowRef(library.value.active);
const draft = computed(() => selection.value.effect);
const legacyEffect = computed(() => {
  // A broken legacy entry must not disable a valid newer library.
  try { return readLegacyEffect(); }
  catch { return undefined; }
});
const legacyPreview = computed(() => {
  const effect = legacyEffect.value;
  if (effect && JSON.stringify(effect) !== JSON.stringify(draft.value)) return { effect };
});
const dirty = computed(() => {
  const active = library.value.active;
  return active.name !== selection.value.name || active.prompt !== selection.value.prompt
    || JSON.stringify(active.effect) !== JSON.stringify(draft.value);
});
const historyEntry = computed(() => {
  const { name, prompt, effect } = selection.value;
  if (name || !prompt) return;
  const spec = JSON.stringify(effect);
  return generations.value.find(item => item.prompt === prompt && JSON.stringify(item.effect) === spec);
});
const manage = ref<HTMLDialogElement>();
const managing = ref<"add" | "delete" | "history">("add");
const favoriteName = ref("");
const manageError = ref("");
const shareNotice = ref("");
const allowRepair = ref(false);
const replay = ref(0);
const stage = ref<HTMLElement>();
const tuning = ref(false);
const aiGenerated = ref(false);
const notice = ref("");
const saveError = ref("");
const dialog = ref<HTMLDialogElement>();
const input = ref<HTMLTextAreaElement>();
const source = ref(loadLastPrompt() || lastGeneration.value?.prompt || "");
const outgoing = shallowRef<AiSettings | null>(null);
const settingsIssue = ref("");
let settingsRead = 0;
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

// A double-click on the opener must not send a previously saved prompt.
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

function preview(choice: EffectChoice) {
  selection.value = choice;
  aiGenerated.value = false;
  previewError.value = "";
  notice.value = "";
  shareNotice.value = "";
  saveError.value = "";
  replay.value++;
}

function commitLibrary(next: EffectLibrary) {
  if (libraryError.value) throw new Error(libraryError.value);
  // Retry a failed migration before replacing a legacy active result.
  try {
    migrateGenerations(generations.value);
    writeLibrary(next);
  }
  catch { throw new Error("动效库未能保存，请检查本机存储空间后重试。"); }
  library.value = next;
}

function save() {
  try {
    commitLibrary({ ...library.value, active: selection.value });
    aiGenerated.value = false;
    saveError.value = "";
    notice.value = "动效已保存";
  } catch (error) {
    saveError.value = String(error);
  }
}

function openManage(action: typeof managing.value) {
  managing.value = action;
  manageError.value = "";
  favoriteName.value = "";
  nextTick(() => manage.value?.showModal());
}

function confirmManage() {
  if (busy.value || !manage.value?.open) return;
  const { active, favorites } = library.value;
  const { name, effect, prompt } = selection.value;
  try {
    if (managing.value === "history") {
      if (!historyEntry.value) return;
      try { generations.value = removeGeneration(historyEntry.value); }
      catch { throw new Error("无法删除这条记录，原有历史已保留。"); }
      preview(active);
    } else if (managing.value === "add") {
      if (name || "html" in effect) return;
      const title = favoriteName.value.trim();
      checkName(title, favorites);
      const item = { name: title, effect, prompt };
      // Bookmarking the current effect may attach a name, but never changes playback.
      commitLibrary({ active: dirty.value ? active : item, favorites: [...favorites, item] });
      preview(item);
    } else {
      if (!name) return;
      const next = active.name === name ? { effect: defaultEffect } : active;
      commitLibrary({ active: next, favorites: favorites.filter(item => item.name !== name) });
      preview(next);
    }
    manage.value.close();
  } catch (error) {
    manageError.value = error instanceof Error ? error.message : "操作失败，请重试";
  }
}

async function sharePrompt() {
  const item = selection.value;
  if (!item.prompt) return;
  try {
    await navigator.clipboard.writeText(item.prompt);
    if (selection.value === item) shareNotice.value = "已复制提示词，可粘贴分享。";
  } catch {
    if (selection.value === item) shareNotice.value = "无法访问剪贴板，请展开提示词手动复制。";
  }
}

async function openEditor(event: MouseEvent, prompt?: string) {
  // WebKit focuses the scroll area on a mouse click. Don't let the dialog
  // restore a keyboard outline there. Keep the opener for keyboard users.
  if (event.detail > 0 && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  outgoing.value = null;
  settingsIssue.value = "";
  allowRepair.value = false;
  issue.value = "";
  if (prompt !== undefined) source.value = prompt;
  await nextTick();
  input.value?.setSelectionRange(0, 0);
  dialog.value?.showModal();
  void readDestination();
}

async function showPreview(choice: EffectChoice, generated = false) {
  preview(choice);
  aiGenerated.value = generated;
  dialog.value?.close();
  await nextTick();
  stage.value?.scrollIntoView({ block: "start" });
}

async function readDestination() {
  const current = ++settingsRead;
  settingsIssue.value = "";
  try {
    const settings = await desktop.aiSettings();
    if (current !== settingsRead || !dialog.value?.open) return;
    if (!settings.credentialSupported || settings.credentialSaved === null) {
      settingsIssue.value = "无法读取系统凭据，请检查钥匙串或凭据库权限。";
    } else if (!settings.config.enabled) {
      settingsIssue.value = "请先在「AI 助手」中启用服务商。";
    } else if (!settings.credentialSaved) {
      settingsIssue.value = "请在「AI 助手」中为当前服务商保存 API Key。";
    } else if (!settings.endpoint || !settings.config.model.trim()) {
      settingsIssue.value = "请在「AI 助手」中检查服务地址和模型名称。";
    } else if (!settings.effectSystemPrompt) {
      settingsIssue.value = "无法读取动效提示词，请重新打开设置。";
    } else {
      outgoing.value = settings;
    }
  } catch (error) {
    if (current === settingsRead && dialog.value?.open) settingsIssue.value = String(error);
  }
}

async function send(event: MouseEvent) {
  const request = outgoing.value;
  if (event.detail > 1 || !dialog.value?.open || !request || busy.value || !canSend.value || !source.value.trim()) return;
  busy.value = true;
  issue.value = "";
  const prompt = source.value;
  historyWarning.value = "";
  try {
    rememberPrompt(prompt);
  } catch {
    historyWarning.value = "无法在本机保留这次输入。";
  }
  try {
    // The native request must match the exact configuration displayed here.
    const effect = await generateEffect(prompt, request.config, allowRepair.value);
    const generated = { prompt, effect };
    try {
      generations.value = rememberGeneration(generated);
    } catch {
      historyWarning.value = "未写入 AI 历史，请在切换前收藏或保存本次动效。";
    }
    await showPreview(generated, true);
  } catch (error) {
    // A settings mismatch can invalidate approval. Refresh the displayed
    // destination for manual retry, without repeating the generation request.
    issue.value = String(error);
    outgoing.value = null;
    allowRepair.value = false;
    void readDestination();
  } finally {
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
      <p class="muted key-hint">内置和 AI 动效全屏播放。主窗按 <kbd>F6</kbd> 切到提醒，回车确认。</p>
      <p v-if="switchError" role="alert" class="panel-error">
        {{ switchError }} <button v-if="enabled === null" :disabled="busy" @click="updateSwitch()">重新读取</button>
      </p>
    </div>
    <QuietHours @busy="quietBusy = $event" />
    <div ref="stage" class="stage" :class="{ luminous: 'effect' in draft && draft.effect !== 'slap' }" role="group" aria-label="动效预览">
      <ReminderPreview :key="replay" :effect="draft" />
      <button aria-label="重播动效" title="重播动效" @click="replay++"><UiIcon name="refresh" :size="15" /></button>
      <span v-if="'html' in draft" class="muted">旧版卡片动效</span>
      <span v-else class="muted">{{ draft.effect === 'scene' ? '自定义全屏' : colors[draft.palette] }} · {{ draft.duration }} 秒</span>
    </div>
    <p v-if="aiGenerated && 'effect' in draft" class="ai-result" role="status">
      <template v-if="draft.effect === 'scene'">AI 已生成自定义动效 · {{ draft.layers.length }} 层</template>
      <template v-else>AI 已生成「{{ effectLabels[draft.effect] }}」· {{ draft.count }} 个粒子</template>
      <br><template v-if="historyEntry">已存入 AI 历史 · </template>
      {{ dirty ? '尚未启用' : '已用于提醒' }}
    </p>
    <p v-if="historyWarning" class="panel-error" role="alert">{{ historyWarning }}</p>
    <EffectTuner v-if="tuning && 'effect' in draft" :effect="draft" @close="tuning = false"
      @apply="showPreview({ effect: $event, prompt: selection.prompt })" />
    <div class="selector">
      <EffectPicker :selection="selection" :favorites="library.favorites" :generations="generations"
        :disabled="busy" @choose="showPreview($event)" />
      <button :disabled="busy" @click="openEditor($event)"><UiIcon name="sparkles" :size="15" />AI 生成</button>
    </div>
    <button v-if="legacyPreview" type="button" :disabled="busy" @click="showPreview(legacyPreview)">预览旧版动效</button>
    <div v-if="selection.name || selection.prompt || ('effect' in draft && (draft.effect === 'scene' || draft.tuning))" class="actions library-actions">
      <button v-if="!selection.name" :disabled="busy || !!libraryError" @click="openManage('add')">收藏动效</button>
      <button v-if="selection.prompt" :disabled="busy" title="复制提示词到剪贴板" @click="sharePrompt">分享提示词</button>
      <button v-if="historyEntry" :disabled="busy" aria-label="删除历史记录" title="删除历史记录" class="remove-record" @click="openManage('history')"><UiIcon name="trash" :size="15" /></button>
      <button v-if="selection.name" :disabled="busy || !!libraryError" @click="openManage('delete')"><UiIcon name="trash" :size="14" />删除动效</button>
    </div>
    <p v-if="shareNotice" class="muted" role="status">{{ shareNotice }}</p>
    <p v-if="libraryError" class="panel-error" role="alert">{{ libraryError }}</p>
    <details v-if="selection.prompt && selection.prompt !== lastGeneration?.prompt" class="history">
      <summary>当前动效提示词</summary>
      <p class="prompt">{{ selection.prompt }}</p>
      <button :disabled="busy" @click="openEditor($event, selection.prompt)">用此提示词生成</button>
    </details>
    <div v-if="'effect' in draft" class="playback">
      <label class="checklabel">系统提示音
        <input type="checkbox" class="switch" aria-label="系统提示音" :checked="sound" @change="toggleSound">
      </label>
      <button type="button" :disabled="busy" @click="tuning = true">微调</button>
      <button type="button" :disabled="busy" @click="fullscreen"><UiIcon name="expand" :size="15" />全屏预览</button>
    </div>
    <p v-if="previewError" role="status" class="muted">{{ previewError }}</p>
    <details v-if="lastGeneration" class="history">
      <summary>上次生成 · 查看提示词</summary>
      <p class="prompt">{{ lastGeneration.prompt }}</p>
      <div class="actions">
        <button :disabled="busy" @click="showPreview(lastGeneration, true)">重播上次动效</button>
        <button :disabled="busy" @click="openEditor($event, lastGeneration.prompt)">修改提示词</button>
      </div>
    </details>
    <p v-if="saveError" class="panel-error" role="alert">{{ saveError }}</p>
    <div class="actions save">
      <button :disabled="busy || !dirty" @click="preview(library.active)">还原</button>
      <button class="primary" :disabled="busy || !dirty || !!libraryError" @click="save">{{ notice || '保存动效' }}</button>
    </div>

    <dialog ref="manage" aria-labelledby="manage-title">
      <form class="editor management" @submit.prevent="confirmManage">
        <h3 id="manage-title">{{ managing === 'add' ? '收藏到我的动效' : managing === 'history' ? '删除历史记录？' : '删除动效？' }}</h3>
        <div class="content">
          <template v-if="managing === 'add'">
            <input autofocus aria-label="动效名称" placeholder="为动效取个名字" :maxlength="maxEffectName" v-model="favoriteName" @input="manageError=''">
            <p class="muted">保存在本机。{{ dirty ? '点击「保存动效」后才用于到期提醒。' : '当前提醒保持不变。' }}</p>
          </template>
          <p v-else-if="managing === 'history'">从 AI 历史中移除这条记录。收藏、当前提醒和最近输入的提示词会保留。</p>
          <p v-else>将从「我的动效」中删除「{{ selection.name }}」。{{ selection.name === library.active.name ? `正在使用此动效，删除后将切换为「${effectLabels[defaultEffect.effect]}」。` : '当前启用的动效不变。' }}</p>
          <p v-if="manageError" role="alert" class="panel-error">{{ manageError }}</p>
        </div>
        <div class="actions">
          <button type="button" :autofocus="managing!=='add'" @click="manage?.close()">取消</button>
          <button class="primary" type="submit" :disabled="managing==='add' && !favoriteName.trim()">{{ managing==='add' ? '确认收藏' : '确认删除' }}</button>
        </div>
      </form>
    </dialog>

    <dialog ref="dialog" aria-labelledby="effect-title" @cancel="busy && $event.preventDefault()">
      <div class="editor">
        <h3 id="effect-title">AI 生成全屏动效</h3>
        <div class="content generation">
          <p v-if="outgoing" class="destination">
            <strong>{{ outgoing.config.profileName }} · {{ outgoing.config.model }}</strong>
            <span class="muted">{{ outgoing.endpoint }}</span>
          </p>
          <div v-else-if="settingsIssue" role="alert" class="panel-error">
            {{ settingsIssue }} <button @click="readDestination">重新读取设置</button>
          </div>
          <p v-else role="status" class="muted">正在读取 AI 设置…</p>
          <textarea ref="input" v-model="source" autofocus aria-label="动效描述" rows="3" :readonly="busy"
            maxlength="2000" :placeholder="blossomPrompt" spellcheck="false" @input="issue = ''"></textarea>
          <p v-if="issue" ref="feedback" role="alert" class="panel-error">{{ issue }}</p>
          <template v-if="outgoing">
            <p class="muted">{{ allowRepair ? '发送描述和系统提示词，修正时附加格式错误原因。最多 2 次请求，均可能收费。' : '仅发送描述和系统提示词，共 1 次请求。' }}</p>
            <label class="checklabel repair"><input type="checkbox" v-model="allowRepair" :disabled="busy">格式错误时让 AI 自动修正一次</label>
            <details>
              <summary>查看完整系统提示词</summary>
              <p class="prompt muted">{{ outgoing.effectSystemPrompt }}</p>
            </details>
          </template>
          <p class="muted">生成结果和提示词自动存入本机「AI 历史」。点「保存动效」后才用于提醒。</p>
          <details>
            <summary>支持哪些效果？</summary>
            <p>可组合花瓣、五角星、星芒、爱心、光球、光环、雪花、流星和星尘。支持飘落、上浮、环绕、绽放、呼吸、斜向划过、旋涡、汇聚和径向跃迁。光环还能扩散成冲击波。</p>
            <p>时长 1–5 秒，最多 8 层、240 个粒子。可指定颜色、位置、出场时间和持续时间，每层至少 0.5 秒。</p>
          </details>
          <button class="example" :disabled="busy" @click="showPreview(blossom)">预览樱花星光示例（不调用 AI）</button>
        </div>
        <div class="actions">
          <button :disabled="busy" @click="dialog?.close()">取消</button>
          <button class="primary" :disabled="busy || !canSend || !source.trim()" @click="send">{{ busy ? '正在生成…' : '生成预览（可能收费）' }}</button>
        </div>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.reminders, .editor, .content { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.reminders { flex: none; min-width: 0; padding: 4px; gap: 8px; font-size: 13px; }
.key-hint { font-size: 12px; }
.key-hint kbd { font: inherit; font-weight: 600; color: var(--text); }
.checklabel { font-size: 14px; margin-bottom: 4px; }
.checklabel strong { flex: 1; font-weight: 600; }
.checklabel svg, .playback button svg { color: var(--muted); }
.playback, .playback button { display: flex; align-items: center; gap: 7px; }
.playback { justify-content: space-between; }
.playback .checklabel { font-size: 13px; margin: 0; gap: 10px; }
.playback button { min-height: 30px; }
.stage {
  position: relative; height: clamp(88px, 21vh, 116px); overflow: hidden; border-radius: var(--radius-group);
  background: var(--field); border: 1px solid var(--hairline);
}
.stage.luminous { background: radial-gradient(ellipse at center, #232c40, #11141f); }
.stage.luminous span { color: #e5e9f5; text-shadow: 0 1px 3px #080a11; }
.stage button {
  position: absolute; top: 6px; right: 6px; padding: 0; width: 27px; height: 27px;
  display: grid; place-items: center; color: var(--text); background: var(--surface);
}
.stage button:enabled:hover { background: var(--selection-bg); color: var(--selection-fg); }
.stage button:focus-visible { outline-offset: -2px; }
.stage span { position: absolute; bottom: 7px; left: 10px; font-size: 12px; }
.ai-result { color: var(--accent); font-size: 13px; }
.selector { display: flex; gap: 8px; }
.selector > button:last-child { flex: none; display: flex; gap: 5px; align-items: center; justify-content: center; padding-inline: 12px; }
.repair { font-size: 13px; margin: 0; }
.repair input { accent-color: var(--accent-fill); }
.actions { display: flex; gap: 7px; }
.library-actions button { min-height: 30px; }
.library-actions button.remove-record { flex: none; width: 34px; }
.management input { width: 100%; min-height: 36px; }
.management .content { overflow-wrap: anywhere; }
.actions button { display: flex; gap: 5px; justify-content: center; align-items: center; flex: 1; min-height: 33px; }
.actions button.primary { flex: 2; }
.save { padding-top: 8px; border-top: 1px solid var(--hairline); }
.save button { min-height: 36px; }
dialog { width: min(340px, 92%); max-height: none; border: 1px solid var(--outline); background: var(--surface);
  border-radius: var(--radius-panel); box-shadow: var(--shadow); color: var(--text); padding: 0; }
.editor { padding: 15px; max-height: calc(100vh - var(--title-inset, 0px) - 18px); grid-template-rows: auto minmax(0, 1fr) auto; }
.editor h3 { font-size: 16px; }
.content { overflow: auto; padding: 3px 10px 3px 3px; margin: -3px -10px -3px -3px; scrollbar-width: thin; }
.content > * { min-width: 0; }
.generation { gap: 5px; }
.generation .muted { font-size: 12px; }
.destination span { display: block; letter-spacing: -.02em; word-break: normal; overflow-wrap: anywhere; }
.editor :is(button, summary) { -webkit-user-select: none; user-select: none; }
.generation .panel-error button { color: var(--focus); }
textarea { resize: vertical; min-height: 76px; line-height: 1.45; }
.history summary, .content summary { color: var(--focus); padding: 3px 0; }
.history .prompt { max-height: 100px; overflow: auto; margin: 7px 0; }
.content details p { margin-top: 5px; }
.content .example { min-height: 30px; font-size: 13px; }
summary { cursor: pointer; }
.prompt { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
@media (max-height: 450px) {
  .reminders { gap: 7px; }
  .stage { height: 88px; }
}
@media (max-height: 380px) {
  .generation textarea { height: 58px; min-height: 58px; }
}
</style>
