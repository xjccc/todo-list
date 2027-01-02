import { invoke } from "@tauri-apps/api/core";
import { browserNames, type YunxiaoBrowser } from "./yunxiaoBrowser";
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

  async function accessChrome(action: "check" | "settings", browser: YunxiaoBrowser = "chrome") {
    if (checking.value) return;
    const current = ++generation;
    checking.value = true;
    denied.value = false;
    const settings = action === "settings";
    access.value = settings ? "正在打开自动化设置…" : "正在检测自动化权限，请留意系统提示…";
    try {
      if (settings) await invoke<void>("quick_open_automation_settings");
      else await invoke<void>("quick_check_chrome", browser === "chrome" ? undefined : { browser });
      if (current !== generation) return;
      access.value = settings
        ? `在「自动化」中找到待办清单 → ${browserNames[browser]}，返回后点「检测权限」。`
        : "系统自动化可用。读取时会在目标页检测脚本权限。";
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
  const checkAccess = (browser?: YunxiaoBrowser) => accessChrome("check", browser);
  const openSettings = (browser?: YunxiaoBrowser) => accessChrome("settings", browser);
  return { checking, access, denied, checkAccess, openSettings, resetAccess };
}
