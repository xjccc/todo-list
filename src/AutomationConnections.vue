<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Profile, Credentials } from "./automation";

const props = defineProps<{ profile: Profile; saving: boolean }>();
const emit = defineEmits<{ save: [input: Credentials]; dirty: [value: boolean] }>();
const org = ref(props.profile.organizationId);
const secrets = ref({ token: "", wecom: "", webhook: "" });
const remove = ref({ token: false, wecom: false, webhook: false });
const fields = [
  { key: "token", label: "云效个人访问令牌", saved: props.profile.hasToken },
  { key: "wecom", label: "企微群机器人地址", saved: props.profile.hasWecom },
  { key: "webhook", label: "通用 Webhook 地址", saved: props.profile.hasWebhook },
] as const;
const changed = computed(() => org.value !== props.profile.organizationId ||
  fields.some(item => !!secrets.value[item.key] || remove.value[item.key]));
watch(changed, value => emit("dirty", value));
function value(key: keyof typeof secrets.value) {
  return remove.value[key] ? "" : secrets.value[key].trim() || null;
}
function save() {
  if (!props.saving && changed.value) emit("save", {
    expectedRevision: props.profile.revision, organizationId: org.value,
    token: value("token"), wecom: value("wecom"), webhook: value("webhook"),
  });
}
</script>

<template>
  <form class="connections" autocomplete="off" @submit.prevent="save">
    <div class="panel-scroll" :inert="saving">
      <slot/>
      <p>仅保存在本机系统凭据库。留空保留原值，更改连接后请重新核对并保存相关操作。</p>
      <section>
        <label>云效中心版组织 ID<input v-model.trim="org" maxlength="128"></label>
        <p v-if="profile.hasToken && org!==profile.organizationId">更换组织后原令牌将清除，请填写新令牌。</p>
      </section>
      <section v-for="item in fields" :key="item.key">
        <label>{{ item.label }}
          <input :aria-label="item.label" v-model.trim="secrets[item.key]" type="password" autocomplete="new-password"
            :disabled="remove[item.key]" :placeholder="item.saved ? '已设置，输入可替换' : '尚未设置'">
        </label>
        <label v-if="item.saved" class="checklabel">
          <input v-model="remove[item.key]" type="checkbox" :aria-label="'清除'+item.label">保存时清除
        </label>
      </section>
    </div>
    <footer><button type="submit" class="primary" :disabled="saving || !changed">保存连接</button></footer>
  </form>
</template>

<style scoped>
.connections { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
</style>
