<script setup lang="ts">
import YunxiaoBrowser from "./YunxiaoBrowser.vue";
import YunxiaoWorklog from "./YunxiaoWorklog.vue";

defineProps<{ disabled: boolean }>();
</script>

<template>
  <section>
    <strong>云效浏览器</strong>
    <YunxiaoBrowser :disabled="disabled"/>
    <p>选择后自动保存。主窗口和快速录入粘贴云效任务或缺陷链接时，将用此浏览器读取并联动。</p>
    <YunxiaoWorklog :disabled="disabled"/>
  </section>
</template>
