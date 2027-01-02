// Simulates the IPC boundary only; storage durability is separately tested by
// the Rust SQLite tests, not this browser fixture.
export function installDesktopFixture(data = []) {
  const seed = Array.isArray(data) ? data : data.tasks;
  const material = Array.isArray(data) ? "liquidGlass" : data.material;
  window.isTauri = true;
  const state = window.todoFixture = {
    tasks: seed.map(task=>({...task,priority:task.priority??"normal"})), receipts: new Map(), calls: [], pin: false, material,
    prefs: {display:{mode:"full",hideDock:material!=="mica",focus:"priority",count:3,surface:"system",theme:"system",snapEdge:false,snapCorner:"nearest",marqueeTitles:true,autoHide:false,hideDelay:1000,hoverExpand:true,idleOpacity:100},launchAtLogin:false},
    aiConfig:{enabled:false,profileId:"legacy",profileName:"DeepSeek",revision:0,slotVersion:0,provider:"deepseek",baseUrl:"https://api.deepseek.com",model:"",prompts:{smart:"",plan:"",dates:"",split:"",priority:""}},
    reminders:false, effectRequests:[],
    credential:false, aiCalls:[], menuRequested:null, delayAi:false,
    updateStatus:{currentVersion:"0.1.0",enabled:false,reason:"未配置可信更新公钥",autoCheck:false,phase:"idle",offer:null,received:0,total:null,message:null,backupName:null,quickEntryBlocked:false,...(Array.isArray(data)?{}:data.update)},
    updateCalls:[], updateResult:"available", updateCancel:false, signatureFail:false, backupFail:false, installs:0, installAttempts:0,

    failAfterCommit: false, rejectAi: false, rejectBackup: false, nextBackup: null, nextOrder: seed.length + 1,
    quickRevision:0, taskReads:0, delayTaskRead:false, readingTasks:false,
    shortcut:{supported:true,modifier:"Ctrl + Shift",config:{enabled:false,key:"Space"},active:false,warning:null},
    shortcutSaves:[], snapshots:[],
    cycle:{supported:true,modifier:material==="mica"?"Ctrl + Alt":"⌘ + Option",config:{enabled:false,key:"S"},active:false,warning:null},
  };
  if (data.profileName) state.aiConfig.profileName = data.profileName;
  const profiles=new Map([["legacy",{config:structuredClone(state.aiConfig),credential:false}]]);
  function currentTask(expected) {
    const target = state.tasks.find(item => item.id === expected.id);
    if (!target || target.completed || JSON.stringify(target) !== JSON.stringify(expected))
      throw "TASK_CONFLICT: 待办已变化，请重新打开任务安排。";
    return target;
  }
  // The UI fixture advances day-based examples only. Calendar rules and
  // recurrence boundaries are exercised against the actual SQLite store.
  function nextOccurrence(task, today, skip = false) {
    const { repeat, remindBefore } = task.schedule;
    if (!["daily","interval","afterCompletion"].includes(repeat.kind))
      throw Error("Use the SQLite fixture to advance calendar rules");
    const step = (repeat.every ?? 1) * 86_400_000;
    const completionDay = skip && task.dueDate > today ? task.dueDate : today;
    const base = Date.parse(repeat.kind === "afterCompletion" ? completionDay : task.dueDate);
    const periods = Math.max(1, Math.ceil((Date.parse(today) - base) / step));
    const dueDate = new Date(base + periods * step).toISOString().slice(0,10);
    if (repeat.until && dueDate > repeat.until) return null;
    const schedule = { repeat };
    if (remindBefore) schedule.remindBefore = remindBefore;
    return {dueDate, schedule};
  }
  function snapshot(){
    return {
      config:structuredClone(state.aiConfig),credentialSaved:state.credentialUnknown?null:state.credential,credentialSupported:true,
      endpoint:state.aiConfig.model ? state.aiConfig.baseUrl+"/chat/completions" : null,
      systemPrompt:"仅输出待办建议。",effectSystemPrompt:"仅输出动效配置。",scenarioPrompts:{smart:"综合识别待办。",plan:"安排今日任务。",dates:"提取日期和可选时分。",split:"拆分任务。",priority:"建议优先级。"},
      profiles:[...profiles.values()].map(p=>({id:p.config.profileId,name:p.config.profileName,model:p.config.model,enabled:p.config.enabled}))
    };
  }
  function saveActive(){ profiles.set(state.aiConfig.profileId,{config:structuredClone(state.aiConfig),credential:state.credential}); }
  function assertRevision(revision){if(revision!==state.aiConfig.revision) throw Error("stale settings");}
  window.__TAURI_INTERNALS__ = {
    metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},
    transformCallback(handler) { state.cycleHandler=handler; return 1; },
    invoke: async (command, args) => {
      switch (command) {
        case "preview_effect": state.previewEffect=JSON.parse(args.spec);return;
        case "automation_pending": return 0;
        case "automation_results": {
          const rows = structuredClone(state.actionResults ?? []).filter(item => item.seq > args.after);
          if (state.holdResults) {
            state.holdResults = false;
            await new Promise(resolve => state.releaseResults = resolve);
          }
          return rows;
        }
        case "focus_reminder": state.visits=(state.visits??0)+1;return true;
        case "read_reminders": return state.reminders;
        case "set_reminders": state.reminders=args.enabled; return;
        case "generate_reminder_effect":
          state.effectRequests.push(structuredClone(args));
          if(state.rejectEffect)throw "模型返回的第 2 层缺少延迟时间";
          if(state.scene)return structuredClone(state.scene);
          return {effect:"slap",palette:"rose",duration:3,count:50};
        case "window_material": return state.material;
        case "update_status": return structuredClone(state.updateStatus);
        case "set_auto_check": state.updateStatus.autoCheck=args.enabled;return structuredClone(state.updateStatus);
        case "check_update": {
          state.updateCalls.push("check");
          state.updateStatus.phase="checking"; state.updateStatus.offer=null;
          if(state.updateResult==="offline"){state.updateStatus.phase="failed";state.updateStatus.message="更新服务暂不可用";}
          else if(state.updateResult==="unsupported"){state.updateStatus.phase="failed";state.updateStatus.message="不支持当前安装包";}
          else if(state.updateResult==="badManifest"){state.updateStatus.phase="failed";state.updateStatus.message="更新清单格式无效";}
          else if(state.updateResult==="older"){state.updateStatus.phase="failed";state.updateStatus.message="不允许降级";}
          else if(state.updateResult==="none"){state.updateStatus.phase="noRelease";state.updateStatus.message="暂无稳定公开版本";}
          else if(state.updateResult==="current"){state.updateStatus.phase="current";state.updateStatus.message="已是最新正式版本";}
          else{state.updateStatus.phase="available";state.updateStatus.offer={version:"0.2.0",notes:"新增合成更新说明",publishedAt:"2026-12-22T00:00:00Z"};state.updateStatus.message=null;}
          return structuredClone(state.updateStatus);
        }
        case "download_update": {
          if(!args.confirmed||args.version!==state.updateStatus.offer?.version)throw Error("confirmation required");
          state.updateCalls.push("download");state.updateCancel=false;state.updateStatus.phase="downloading";state.updateStatus.received=100;state.updateStatus.total=200;
          await new Promise(resolve=>setTimeout(resolve,1600));
          if(state.updateCancel){state.updateStatus.phase="cancelled";state.updateStatus.offer=null;}
          else if(state.signatureFail){state.updateStatus.phase="failed";state.updateStatus.offer=null;state.updateStatus.message="更新包数字签名或绑定版本不匹配，已拒绝安装";}
          else{state.updateStatus.phase="ready";state.updateStatus.received=200;state.updateStatus.message="更新包签名及版本已验证";}
          return structuredClone(state.updateStatus);
        }
        case "cancel_update":state.updateCalls.push("cancel");state.updateCancel=true;state.updateStatus.phase="cancelled";state.updateStatus.message="已取消更新";state.updateStatus.offer=null;return structuredClone(state.updateStatus);
        case "install_update":{
          if(!args.confirmed||state.updateStatus.phase!=="ready"||args.version!==state.updateStatus.offer?.version)throw Error("confirmation required");
          state.installAttempts++;
          if(state.updateStatus.quickEntryBlocked)throw Error("请先处理快速录入窗，再安装更新");
          if(state.holdInstall)await new Promise(resolve=>state.resumeInstall=resolve);
          state.updateCalls.push("backup");
          if(state.backupFail){state.updateStatus.phase="failed";state.updateStatus.message="升级备份失败，未安装";state.updateStatus.offer=null;}
          else{state.updateStatus.backupName="synthetic-before-upgrade.sqlite3";state.updateStatus.phase="installing";state.updateCalls.push("install");state.installs++;}
          return structuredClone(state.updateStatus);
        }
        case "read_preferences": return structuredClone(state.prefs);
        case "switch_display": state.prefs=structuredClone({...state.prefs,display:args.display});return structuredClone(state.prefs);
        case "save_preferences": if(state.failPreferences)throw Error("窗口设置保存失败");state.prefs=structuredClone({display:args.display,launchAtLogin:args.launchAtLogin}); return structuredClone(state.prefs);
        case "snap_window": state.snapCount=(state.snapCount??0)+1;return null;
        case "drag_window": state.dragCount=(state.dragCount??0)+1;return null;
        case "menu_intent": {const answer=state.menuRequested??null;state.menuRequested=null;return answer;}
        case "set_window_collapsed": {
          state.collapseCalls=(state.collapseCalls??[]).concat(args.collapsed);
          if(state.failCollapse)throw Error("窗口状态更新失败");
          if(state.delayCollapse)return await new Promise(resolve=>state.pendingCollapse.push({collapsed:args.collapsed,resolve:()=>{state.collapsed=args.collapsed;resolve(args.collapsed);}}));
          state.collapsed=args.collapsed;
          return args.collapsed;
        }
        case "settings_window": return null;
        case "read_ai_settings":
          if(state.aiOffline)throw Error("暂时无法读取配置");
          return snapshot();
        case "save_ai_settings":
          if(state.aiOffline)throw Error("暂时无法保存配置");
          assertRevision(args.config.revision);
          if(args.config.baseUrl!==state.aiConfig.baseUrl || args.config.provider!==state.aiConfig.provider){
            if(state.credentialUnknown)throw Error("无法确认系统凭据状态");
            if(state.credential)throw Error("请先删除原地址的 API Key，再修改服务商地址");
          }
          state.aiConfig=structuredClone(args.config);state.aiConfig.revision++;saveActive();return snapshot();
        case "save_ai_key":
          assertRevision(args.revision);
          if(state.failKeySave)throw Error("系统凭据库保存失败");
          state.credential=true;state.aiConfig.revision++;saveActive();return snapshot();
        case "clear_ai_key": assertRevision(args.revision);state.credential=false;state.aiConfig.revision++;saveActive();return snapshot();
        case "add_ai_profile": {
          assertRevision(args.revision);saveActive();
          state.aiConfig={...structuredClone(args.config),revision:state.aiConfig.revision+1,enabled:false,slotVersion:0};state.credential=false;saveActive();return snapshot();
        }
        case "switch_ai_profile": {
          assertRevision(args.revision);const p=profiles.get(args.profileId);if(!p)throw Error("missing profile");
          state.aiConfig={...structuredClone(p.config),revision:state.aiConfig.revision+1};state.credential=p.credential;return snapshot();
        }
        case "delete_ai_profile": {
          assertRevision(args.revision);
          if(profiles.size<=1)throw Error("cannot delete last profile");
          state.aiConfig.revision++;saveActive();
          if(state.credentialUnknown)throw Error("无法确认系统凭据状态，已保留服务商");
          state.credential=false;saveActive();
          if(state.failDeleteProfileCommit){state.failDeleteProfileCommit=false;throw Error("已删除密钥，但未能删除服务商");}
          profiles.delete(state.aiConfig.profileId);
          const p=profiles.values().next().value;
          state.aiConfig={...structuredClone(p.config),revision:state.aiConfig.revision};state.credential=p.credential;return snapshot();
        }
        case "generate_ai": {
          if(!args.approved||JSON.stringify(args.request.config)!==JSON.stringify(state.aiConfig))throw Error("stale preview");
          state.aiCalls.push(structuredClone(args));
          if(state.delayAi) await new Promise(resolve=>setTimeout(resolve,300));
          if(args.request.scenario==="smart" && state.smartProposal)return structuredClone(state.smartProposal);
          return { summary:"建议先完成要紧任务",date:null,dueTime:null,actions:[{type:"create",id:"mock-ai-new",title:"行动建议",dueDate:"2026-12-22",dueTime:"14:30",priority:"high"}] };
        }
        case "quick_entry_revision": return state.quickRevision;
        case "shortcut_status": return structuredClone(args?.cycle ? state.cycle : state.shortcut);
        case "save_shortcut": {
          if (args.cycle) {
            if (state.failRebind) {
              state.cycle.active=false;
              throw "无法恢复原快捷键";
            }
            if (args.enabled && args.key===state.occupiedKey) throw "快捷键已被占用。原设置保留。";
            state.cycle.config={enabled:args.enabled,key:args.key};
            state.cycle.active=args.enabled;
            return structuredClone(state.cycle);
          }
          state.shortcutSaves.push(structuredClone(args));
          if(args.key===state.occupiedKey){
            state.shortcut.warning="系统无法登记快捷键，可能已被占用。原设置保留。";
            throw state.shortcut.warning;
          }
          state.shortcut.warning=null;
          state.shortcut.config={enabled:args.enabled,key:args.key};
          state.shortcut.active=args.enabled;
          return structuredClone(state.shortcut);
        }
        case "read_snoozes": return {};
        case "list_tasks": {
          state.taskReads++;
          const snapshot=structuredClone(state.tasks);
          if(state.delayTaskRead) {
            state.delayTaskRead=false;state.readingTasks=true;
            await new Promise(resolve=>setTimeout(resolve,700));
            state.readingTasks=false;
          }
          return snapshot;
        }
        case "read_pin": return state.pin;
        case "set_pin": return state.pin = args.pinned;
        case "pick_backup":
          if (state.rejectBackup) throw "备份格式无效";
          return structuredClone(state.nextBackup);
        case "export_backup": return true;
        case "list_snapshots": return structuredClone(state.snapshots);
        case "read_snapshot":
          if(!state.snapshots.some(item=>item.id===args.id))throw Error("快照不存在");
          return structuredClone(state.nextBackup);
        case "mutate_tasks": {
          // Tauri serializes the command payload, including reactive task data,
          // at the IPC boundary. structuredClone rejects Vue proxies.
          const payload = JSON.parse(JSON.stringify(args));
          const { operationId, operation, day } = payload;
          state.calls.push(structuredClone(payload));
          if (state.rejectBatch && operation.type === "createBatch") {
            state.rejectBatch = false;
            throw "BATCH_REJECTED: 本次没有保存";
          }
          if(state.rejectAi && operation.type==="applyAi") throw "AI_PLAN_REJECTED: 预览中的任务已发生变化，请重新生成方案";
          if (!state.receipts.has(operationId)) {
            const task = state.tasks.find(({ id }) => id === operation.id);
            if (operation.type === "rename" || operation.type === "complete") {
              if (!task || JSON.stringify(task) !== JSON.stringify(operation.expected)) {
                throw "TASK_CONFLICT: 待办已在其他窗口更新或删除，请核对后再操作。";
              }
            }
            switch (operation.type) {
              case "create": state.tasks.push({ id: operation.id, title: operation.title, dueDate: operation.dueDate, dueTime: operation.dueTime, completed: false, createdOrder: state.nextOrder++, priority:"normal" }); break;
              case "createBatch": {
                const ids = new Set(operation.items.map(item => item.id));
                if (!ids.size || ids.size > 50 || ids.size !== operation.items.length ||
                    state.tasks.some(item => ids.has(item.id)) || operation.items.some(item => !item.title.trim())) {
                  throw "BATCH_REJECTED: 批量录入内容无效";
                }
                for (const item of operation.items) {
                  state.tasks.push({...structuredClone(item),completed:false,createdOrder:state.nextOrder++,priority:"normal"});
                }
                break;
              }
              case "schedule": {
                const target = currentTask(operation.expected);
                const { focusDate, repeat } = operation.schedule;
                if (repeat && (!target.dueDate || (repeat.until && repeat.until < target.dueDate)))
                  throw "TASK_CONFLICT: 请检查重复任务的截止日期和结束日期。";
                if (focusDate && state.tasks.filter(item => item!==target && item.schedule?.focusDate===focusDate).length >= 3)
                  throw "TASK_CONFLICT: 当天最多设置 3 项重点，请先取消一项。";
                target.schedule = structuredClone(operation.schedule);
                break;
              }
              case "skipOccurrence": {
                const target = currentTask(operation.expected);
                const next = target.schedule?.repeat && nextOccurrence(target,day,true);
                if (!next) throw "TASK_CONFLICT: 没有下一次，请完成本次或停止重复。";
                Object.assign(target, next);
                break;
              }
              case "setPriority": task.priority=operation.priority;break;
              case "applyAi": for (const action of operation.operations) {
                if(action.type==="create")state.tasks.push({...action,completed:false,createdOrder:state.nextOrder++});
                else if(action.type==="setPriority")state.tasks.find(t=>t.id===action.id).priority=action.priority;
                else if(action.type==="reschedule")Object.assign(state.tasks.find(t=>t.id===action.id),{dueDate:action.dueDate,dueTime:action.dueTime});
                else if(action.type==="split")state.tasks.push(...action.subtasks.map(t=>({...t,completed:false,createdOrder:state.nextOrder++})));
              } break;
              case "rename": task.title = operation.title; break;
              case "reschedule": {
                const {expected}=operation;
                if (!task || task.dueDate!==expected.dueDate || (task.dueTime??null)!==expected.dueTime) {
                  throw "TASK_CONFLICT: 截止日期或时间已在其他窗口更改，请重新选择。";
                }
                task.dueDate = operation.dueDate;
                task.dueTime = operation.dueTime;
                if (!task.dueTime && task.schedule) delete task.schedule.remindBefore;
                if (task.dueTime && operation.remindBefore) {
                  task.schedule = {...task.schedule,remindBefore:operation.remindBefore};
                }
                break;
              }
              case "complete":
                if (operation.completed && !task.completed && task.schedule?.repeat) {
                  const next = nextOccurrence(task,day);
                  if (next) state.tasks.push({...task,...next,id:"repeat-"+operationId,createdOrder:state.nextOrder++});
                  delete task.schedule.repeat;
                }
                task.completed = operation.completed;
                if (task.completed && task.schedule) {
                  delete task.schedule.focusDate;
                  delete task.schedule.waitingUntil;
                }
                break;
              case "delete": {
                const expected = operation.expected;
                if (!task || !expected || Object.keys(task).some(key => JSON.stringify(task[key]) !== JSON.stringify(expected[key]))) {
                  throw "TASK_CONFLICT: 待办已在其他窗口更改，请重新确认删除。";
                }
                state.tasks = state.tasks.filter(({ id }) => id !== operation.id);
                break;
              }
              case "undoDelete": state.tasks.push(structuredClone(operation.task)); break;
              case "clearCompleted": {
                const actual=state.tasks.filter(task=>task.completed);
                if(JSON.stringify(actual)!==JSON.stringify(operation.expected))throw "TASK_CONFLICT: 已完成列表已变化，请重新确认清空。";
                state.tasks=state.tasks.filter(task=>!task.completed);
                state.clearTasks=structuredClone(operation.expected);
                break;
              }
              case "undoClearCompleted": {
                if(JSON.stringify(state.clearTasks)!==JSON.stringify(operation.tasks))throw "TASK_CONFLICT: 已清空事项已变化，无法撤销。";
                state.tasks.push(...structuredClone(operation.tasks));
                state.clearTasks=null;
                break;
              }
              case "restore": state.tasks = structuredClone(operation.backup.tasks); break;
              default: throw Error("unexpected operation");
            }
            state.tasks.sort((a,b) => a.createdOrder - b.createdOrder);
            state.receipts.set(operationId, true);
            if (state.failAfterCommit) {
              state.failAfterCommit = false;
              throw "模拟响应丢失";
            }
          }
          return structuredClone(state.tasks);
        }
        default: throw Error(`Unexpected IPC: ${command}`);
      }
    },
  };
}
