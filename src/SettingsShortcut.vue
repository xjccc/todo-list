<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { shortcutApi, shortcutKeys, type ShortcutStatus } from "./shortcut";

const emit=defineEmits<{state:[state:{dirty:boolean;busy:boolean}]}>();
const status=ref<ShortcutStatus|null>(null);
const enabled=ref(false),key=ref("Space"),busy=ref(false),issue=ref(""),notice=ref("");
const dirty=computed(()=>!!status.value&&(enabled.value!==status.value.config.enabled||key.value!==status.value.config.key));
watch([dirty,busy],()=>emit("state",{dirty:dirty.value,busy:busy.value}),{immediate:true});
async function load(sync=true){
  try{status.value=await shortcutApi.status();if(sync){enabled.value=status.value.config.enabled;key.value=status.value.config.key;}}
  catch{issue.value="暂时无法读取快捷键设置。";}
}
onMounted(()=>void load());
async function save(){
  if(busy.value||!status.value||(enabled.value&&!status.value.supported))return;
  busy.value=true;issue.value="";notice.value="";
  try{
    status.value=await shortcutApi.save(enabled.value,key.value);enabled.value=status.value.config.enabled;key.value=status.value.config.key;
    notice.value=status.value.active?"已向系统登记快捷键；请在其他应用中试按一次。":"快捷键已禁用。";
  }catch(error){issue.value=String(error);await load(false);}
  finally{busy.value=false;}
}
</script>
<template>
  <div class="shortcut-settings">
    <label class="checklabel"><input type="checkbox" v-model="enabled" :disabled="busy||!status||(!status.supported&&!enabled)"> 启用全局快捷输入</label>
    <label>触发快捷键
      <select v-model="key" :disabled="busy||!status?.supported">
        <option v-for="choice in shortcutKeys" :key="choice" :value="choice">{{status?.modifier??"Ctrl / ⌘ + Shift"}} + {{choice==="Space"?"空格":choice}}</option>
      </select>
    </label>
    <p class="muted">默认不注册；保留 Spotlight / 系统热键。只在启用并保存后向系统登记，输入不发送给 AI。冲突时保留原设置。应用退出后快捷键失效，可按需开启开机启动。</p>
    <p class="muted" v-if="status?.supported">当前：{{status.active?"已登记":"未登记"}}</p>
    <p v-if="status && !status.supported" class="muted">此环境暂不支持全局快捷键。</p>
    <p v-if="status?.warning&&!issue" role="alert" class="panel-error">{{status.warning}}</p>
    <button type="button" :disabled="busy||!status||(enabled&&!status.supported)||(!dirty&&(!enabled||status.active))" @click="save">保存快捷键设置</button>
    <p v-if="issue" role="alert" class="panel-error">{{issue}}</p>
    <p v-if="notice" role="status" class="muted">{{notice}}</p>
  </div>
</template>
<style scoped>
.shortcut-settings {display:grid;gap:8px;min-width:0;}
.shortcut-settings label {display:grid;gap:5px;}
.shortcut-settings .checklabel {display:flex;align-items:center;gap:8px;}
.shortcut-settings p {margin:0;overflow-wrap:anywhere;}
</style>
