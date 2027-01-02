import { operationId } from "./tasks";
import { onBeforeUnmount, readonly, ref } from "vue";

export const browserNames = {
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
  edgeDev: "Microsoft Edge Dev",
  brave: "Brave",
  chromium: "Chromium",
} as const;
export type YunxiaoBrowser = keyof typeof browserNames;
export const canChooseBrowser = navigator.platform.startsWith("Mac");
const preferenceKey = "todo.yunxiao.browser";
// Keep the selection and its generation in one atomic localStorage write.
const selected = ref<string | null>(null);
const browserSelection = readonly(selected);
export function selectedKey(value: string | null): YunxiaoBrowser | null {
  if (!value) return null;
  const [key, revision, ...extra] = value.split(":");
  if (extra.length || (revision !== undefined && !/^[a-f0-9]{32}$/.test(revision))) return null;
  return isBrowser(key) ? key : null;
}

function isBrowser(value: string): value is YunxiaoBrowser {
  return Object.hasOwn(browserNames, value);
}

// Only an absent preference implies Chrome. An unreadable choice cannot authorize a paste.
export function refreshBrowser() {
  if (!canChooseBrowser) return null;
  try {
    const value = localStorage.getItem(preferenceKey) ?? "chrome";
    selected.value = selectedKey(value) ? value : null;
  } catch {
    selected.value = null;
  }
  return selected.value;
}

export function chooseBrowser(value: string) {
  if (!canChooseBrowser || !isBrowser(value)) return false;
  try {
    if (selectedKey(refreshBrowser()) === value) return true;
    const choice = value + ":" + operationId();
    localStorage.setItem(preferenceKey, choice);
    selected.value = choice;
    return true;
  } catch {
    return false;
  }
}

export function useYunxiaoBrowser() {
  refreshBrowser();
  function sync(event: StorageEvent) {
    if (event.key === null || event.key === preferenceKey) refreshBrowser();
  }
  window.addEventListener("storage", sync);
  window.addEventListener("focus", refreshBrowser);
  onBeforeUnmount(() => {
    window.removeEventListener("storage", sync);
    window.removeEventListener("focus", refreshBrowser);
  });
  return browserSelection;
}
