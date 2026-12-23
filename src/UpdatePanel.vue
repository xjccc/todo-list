<script setup lang="ts">
import { computed, ref } from "vue";
import { desktop } from "./desktop";
import { updateBusy } from "./update";
import type { UpdateStatus } from "./update";
import UiIcon from "./UiIcon.vue";

const props=defineProps<{status:UpdateStatus|null;installationBlocked:boolean}>();
const emit=defineEmits<{changed:[status:UpdateStatus]}>();
const requested=ref(false);
const cancelling=ref(false);
const issue=ref("");
const busy=computed(()=>requested.value||updateBusy(props.status));
const canCancel=computed(()=>["checking","downloading","available","ready"].includes(props.status?.phase??"idle"));
const mb=(bytes:number)=>(bytes/1024/1024).toFixed(1)+" MB";
const percentage=computed(()=>props.status?.total?Math.min(100,Math.round(props.status.received/props.status.total*100)):null);

async function run(task:()=>Promise<UpdateStatus>){
  if(requested.value)return;
  requested.value=true;issue.value="";
  try{emit("changed",await task());}
  catch(error){issue.value=String(error);}
  finally{requested.value=false;}
}
async function cancel(){
  if(cancelling.value||!canCancel.value)return;
  cancelling.value=true;
  try{emit("changed",await desktop.cancelUpdate());}
  catch(error){issue.value=String(error);}
  finally{cancelling.value=false;}
}
function download(){const version=props.status?.offer?.version;if(version)void run(()=>desktop.downloadUpdate(version));}
function install(){
  const version=props.status?.offer?.version;
  if(!version||props.installationBlocked)return;
  void run(()=>desktop.installUpdate(version));
}
</script>
<template>
  <div class="about-update" aria-label="关于与更新">
    <div class="about-heading"><div class="about-icon" aria-hidden="true"><UiIcon name="check" /></div><div><h3>待办清单</h3><p>当前版本 {{status?.currentVersion??'未读取'}}</p></div></div>
    <p class="muted">正式版本来自项目公开 GitHub Release。只检查更新，不向服务发送清单、API Key 或本机文件。</p>
    <p v-if="!status" role="status" class="muted">暂无法读取更新状态，日常待办仍可离线使用。</p>
    <template v-else>
      <label class="checklabel update-switch">每次启动时后台检查更新 <input type="checkbox" :checked="status.autoCheck" :disabled="!status.enabled||busy" @change="run(()=>desktop.setAutoCheck(($event.target as HTMLInputElement).checked))"></label>
      <p v-if="!status.enabled" class="update-note" role="status">{{status.reason}}</p>
      <template v-else>
        <button type="button" class="wide" :disabled="busy||status.phase==='ready'" @click="run(desktop.checkUpdate)">{{status.phase==='checking'?'正在检查…':'检查更新'}}</button>
        <section v-if="status.offer" class="update-note">
          <h3>发现新版本 {{status.offer.version}}</h3>
          <p class="muted">发布于 {{status.offer.publishedAt.slice(0,10)}}</p>
          <p class="update-notes">{{status.offer.notes}}</p>
        </section>
        <div v-if="status.phase==='downloading'" role="status" class="update-progress">
          <progress v-if="percentage!==null" :value="percentage" max="100" aria-label="更新下载进度"></progress>
          <progress v-else aria-label="更新下载进度"></progress>
          <p>正在下载 {{mb(status.received)}}<template v-if="status.total"> / {{mb(status.total)}} · {{percentage}}%</template>，下载后校验数字签名。</p>
        </div>
        <p v-if="status.message" :role="status.phase==='failed'?'alert':'status'" :class="status.phase==='failed'?'panel-error':'muted'">{{status.message}}</p>
        <p v-if="status.backupName" class="muted">升级备份：{{status.backupName}}</p>
        <p v-if="status.phase==='ready'" class="update-note">已验证可信签名与绑定版本。安装会退出并重启应用；本机完整 SQLite 数据先独立备份。请先保存当前编辑。</p>
        <p v-if="status.phase==='ready' && status.quickEntryBlocked" class="panel-error" role="alert">请先处理快速录入窗，再安装更新</p>
        <p v-else-if="status.phase==='ready' && installationBlocked" class="panel-error" role="alert">还有未提交的待办、设置或正在保存的内容，请先完成处理。</p>
        <div class="actions">
          <button v-if="canCancel" type="button" :disabled="cancelling" @click="cancel">取消更新</button>
          <button v-if="status.phase==='available'" class="primary" type="button" :disabled="busy" @click="download">确认下载</button>
          <button v-if="status.phase==='ready'" class="primary" type="button" :disabled="busy||installationBlocked" @click="install">确认备份、安装并重启</button>
        </div>
      </template>
    </template>
    <p v-if="issue" class="panel-error" role="alert">{{issue}}</p>
  </div>
</template>
<style scoped>
.about-update{display:flex;flex-direction:column;gap:12px;}
.about-heading{display:flex;align-items:center;gap:12px;padding:8px 0;}
.about-icon{display:grid;place-items:center;width:48px;height:48px;border-radius:15px;background:var(--segment);border:1px solid var(--edge);color:var(--accent);}
.about-icon svg {width:25px;height:25px;}
.about-heading h3{font-size:18px;font-weight:650;letter-spacing:-.025em;}
.about-heading p{color:var(--muted);font-size:12px;}
.update-note{padding:10px 0;border:0;border-top:1px solid var(--line);border-radius:0;background:transparent;overflow-wrap:anywhere;}
.update-notes{white-space:pre-wrap;}
.update-progress progress{width:100%;accent-color:var(--accent-fill);}
.update-progress p{font-size:12px;color:var(--muted);}
.about-update .update-switch {display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-top:1px solid var(--line);font-weight:600;}
.update-switch input {appearance:none;width:34px;height:20px;position:relative;background:var(--soft);border:1px solid var(--control-border);border-radius:12px;flex-shrink:0;margin:0;cursor:pointer;}
.update-switch input::before {content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--muted);}
.update-switch input:checked {background:var(--accent-fill);border-color:var(--accent-fill);}
.update-switch input:checked::before {left:16px;background:var(--accent-text);}
.update-switch input:focus-visible {outline:2px solid var(--focus);outline-offset:2px;}
.about-update button {border-radius:10px;padding:8px 12px;}
@media (forced-colors:active) {.update-switch input {appearance:auto;} .update-switch input::before {content:none;}}
</style>
