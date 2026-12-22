<script setup lang="ts">
import { invoke, isTauri } from "@tauri-apps/api/core";
import { onMounted, shallowRef } from "vue";

const status = shallowRef("正在检查桌面环境…");

onMounted(async () => {
  if (!isTauri()) {
    status.value = "浏览器预览 · 桌面功能未启用";
    return;
  }

  try {
    const version = await invoke<unknown>("sqlite_version");
    if (typeof version !== "string" || !version) {
      throw new Error("未获取到 SQLite 版本");
    }
    status.value = `桌面环境已就绪 · SQLite ${version}`;
  } catch (error) {
    status.value = `桌面环境检查失败：${String(error)}`;
  }
});
</script>

<template>
  <main class="welcome">
    <img src="/checklist.svg" width="64" height="64" alt="" />
    <h1>待办清单</h1>
    <p role="status">{{ status }}</p>
  </main>
</template>

<style scoped>
.welcome {
  display: grid;
  justify-items: center;
  align-content: center;
  min-height: calc(100vh - 16px);
  font-family: system-ui, sans-serif;
  color: #173633;
  text-align: center;
}

h1 {
  margin: 16px 0 6px;
  font-size: 22px;
}

p {
  margin: 0 12px;
  color: #536d69;
  font-size: 14px;
  overflow-wrap: anywhere;
}
</style>
