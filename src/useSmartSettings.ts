import { computed, ref, type ComputedRef } from "vue";
import { readSmartSettings, saveSmartSettings, type SmartPolicy, type SmartSettings } from "./smartApi";

function copy(policy: SmartPolicy): SmartPolicy {
  return { ...policy, limits: { ...policy.limits }, features: { ...policy.features } };
}

// Mirrors the native policy when the active provider or credential revision changes.
function unbound(policy: SmartPolicy, profileRevision: number): SmartPolicy {
  return { ...policy, autoSend: false, prompt: "", profileRevision };
}

export function useSmartSettings(providerDirty: ComputedRef<boolean>) {
  const settings = ref<SmartSettings>();
  const draft = ref<SmartPolicy>();
  const loading = ref(false);
  const loadError = ref("");
  const previousPrompt = ref("");
  const dirty = computed(() => {
    const original = settings.value?.policy;
    if (!draft.value || !original) return false;
    const baseline = providerDirty.value ? unbound(original, original.profileRevision) : original;
    return JSON.stringify(draft.value) !== JSON.stringify(baseline);
  });

  // Retain the original target's draft only while that revision is active.
  // Undoing a tentative model/key change must not revoke the original consent.
  let original: Pick<SmartPolicy, "mode" | "autoSend" | "prompt"> | undefined;
  function providerEdited() {
    const policy = draft.value;
    if (!policy) return;
    if (!providerDirty.value) {
      if (original) {
        policy.autoSend = original.mode === policy.mode && original.autoSend;
        policy.prompt = original.prompt;
        original = undefined;
        previousPrompt.value = "";
      }
      return;
    }
    original ??= { mode: policy.mode, autoSend: policy.autoSend, prompt: policy.prompt };
    if (policy.prompt) previousPrompt.value = policy.prompt;
    policy.autoSend = false;
    policy.prompt = "";
  }

  function restore() {
    original = undefined;
    draft.value = settings.value && copy(settings.value.policy);
    previousPrompt.value = "";
    if (providerDirty.value) providerEdited();
  }

  let readId = 0;
  async function load(profileRevision: number) {
    const id = ++readId;
    loading.value = true;
    try {
      const data = await readSmartSettings();
      if (id !== readId) return;
      if (!data?.policy || !data.usage || data.policy.profileRevision !== profileRevision) {
        throw new Error("设置已更改");
      }
      settings.value = data;
      loadError.value = "";
      restore();
    } catch {
      if (id !== readId) return;
      settings.value = draft.value = undefined;
      loadError.value = "无法读取智能识别设置";
    } finally {
      if (id === readId) loading.value = false;
    }
  }

  function profileChanged(revision: number, confirmed: boolean) {
    ++readId;
    loading.value = false;
    previousPrompt.value = "";
    original = undefined;
    if (!draft.value || !settings.value || !dirty.value) {
      settings.value = draft.value = undefined;
      void load(revision);
      return;
    }
    // A provider/key write has committed. Preserve the rest of the draft for
    // retry, but never transfer authorization to an unexpected destination.
    settings.value.policy = unbound(settings.value.policy, revision);
    draft.value = confirmed ? { ...draft.value, profileRevision: revision } : unbound(draft.value, revision);
  }

  function prepare(ready: boolean) {
    if (!draft.value || !dirty.value) return;
    const value = copy(draft.value);
    const { maxCalls, rateMilli, budgetFen } = value.limits;
    if (![maxCalls, rateMilli, budgetFen].every(n => Number.isSafeInteger(n) && n >= 0)
      || maxCalls > 10000 || rateMilli > 1000000 || budgetFen > 1000000) {
      throw "请检查每日请求上限、单价和预算的范围与精度。";
    }
    if (value.autoSend && (!ready || !maxCalls || value.mode === "local")) {
      throw "自动发送需要已启用的服务商、密钥和每日次数上限。";
    }
    if (budgetFen && !rateMilli) throw "请填写每千 Token 估算单价，或将费用预算设为 0。";
    return value;
  }

  // Catch known conflicts before starting a multi-part save. The native write
  // checks both revisions again, covering races after this read.
  async function checkRevision(policy: SmartPolicy) {
    const current = (await readSmartSettings())?.policy;
    if (current?.revision !== policy.revision || current.profileRevision !== policy.profileRevision) {
      throw "服务商或识别设置已变更，请重新读取并核对。";
    }
  }

  async function save(policy: SmartPolicy, profileRevision: number) {
    const next = await saveSmartSettings({ ...policy, profileRevision });
    if (next?.policy?.revision !== policy.revision + 1 || next.policy.profileRevision !== profileRevision) {
      throw "未能确认识别设置是否已保存，请重新读取。";
    }
    settings.value = next;
    restore();
    window.dispatchEvent(new Event("smart-prefs-changed"));
  }

  return { settings, draft, dirty, loading, loadError, previousPrompt, load, restore,
    providerEdited, profileChanged, prepare, checkRevision, save };
}
