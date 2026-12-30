import { invoke } from "@tauri-apps/api/core";
import { onBeforeUnmount, ref } from "vue";

// A window check cannot imply permission to execute page scripts.
export function useChromeAccess(guard: () => void) {
  const checking = ref(false);
  const access = ref("");
  const denied = ref(false);
  let generation = 0;

  function resetAccess() {
    generation++;
    checking.value = false;
    denied.value = false;
    access.value = "";
  }

  async function checkAccess() {
    if (checking.value) return;
    const current = ++generation;
    checking.value = true;
    denied.value = false;
    access.value = "正在检测自动化权限，请留意系统提示…";
    try {
      await invoke<void>("quick_check_chrome");
      if (current === generation) access.value = "系统自动化可用。读取时会在目标页检测脚本权限。";
    } catch (reason) {
      if (current !== generation) return;
      denied.value = true;
      access.value = typeof reason === "string" ? reason : "无法检测，请核对系统设置中的自动化权限。";
    } finally {
      if (current === generation) {
        checking.value = false;
        guard();
      }
    }
  }

  onBeforeUnmount(resetAccess);
  return { checking, access, denied, checkAccess, resetAccess };
}
