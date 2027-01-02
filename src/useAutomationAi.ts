import { computed, inject, onBeforeUnmount, onMounted, provide, shallowRef, type InjectionKey, type ComputedRef } from "vue";
import type { AiSettings } from "./assistant";
import type { Step } from "./automation";
import { readSmartPrefs } from "./smartApi";

// Reuse only the status of a credential already checked by an explicit user action.
// Browsing a template must never initiate a Keychain read.
const credential = shallowRef<{ revision: number; saved: boolean | null }>();
export function noteAiCredential(settings: AiSettings) {
  const revision = settings.config.revision;
  if (!Number.isSafeInteger(revision) || revision < 0 || (credential.value && revision < credential.value.revision)) return;
  credential.value = { revision, saved: settings.credentialSaved };
}

export function needsProvider(step: Step) {
  return step.kind === "ai" || (step.kind === "session" && step.app === "provider");
}

export const setupHint = "需要 AI 的操作，请先在「应用设置 → AI 助手」配置并启用服务商。";
export const missingKeyHint = "请在「应用设置 → AI 助手」保存当前服务商的密钥。";
const unknown = "暂时无法确认 AI 配置，请检查「应用设置 → AI 助手」。";
const hintKey: InjectionKey<ComputedRef<string>> = Symbol("automationAiHint");

export function provideAutomationAi() {
  const state = shallowRef<{ ready: boolean; revision: number } | null>();
  let generation = 0;
  async function refreshAi() {
    const current = ++generation;
    const prefs = await readSmartPrefs().catch(() => undefined);
    if (current !== generation) return;
    state.value = typeof prefs?.ready === "boolean"
      ? { ready: prefs.ready, revision: prefs.profileRevision } : null;
  }
  const hint = computed(() => {
    const config = state.value;
    if (config === undefined) return "";
    if (config === null) return unknown;
    if (!config.ready) return setupHint;
    const known = credential.value;
    if (known && known.revision === config.revision) {
      if (known.saved === false) return missingKeyHint;
      if (known.saved !== true) return unknown;
    }
    return "";
  });
  provide(hintKey, hint);
  onMounted(() => {
    window.addEventListener("smart-prefs-changed", refreshAi);
    window.addEventListener("focus", refreshAi);
  });
  onBeforeUnmount(() => {
    generation++;
    window.removeEventListener("smart-prefs-changed", refreshAi);
    window.removeEventListener("focus", refreshAi);
  });
  return { hint, refreshAi, ready: computed(() => state.value?.ready === true) };
}

export function useAutomationAiHint() {
  return inject(hintKey, computed(() => ""));
}
