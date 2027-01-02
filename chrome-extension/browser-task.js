// Classic MV3 worker. Only the Chrome package imports these local scripts.
importScripts("browser-page.js");
(() => {
  const privateValue = /密码|口令|私钥|验证码|助记词|信用卡|密钥|password|passwd|secret|token|api[ _-]?key|private key|bearer\s|ghp_|sk-[\da-z]{12,}/i;
  const controls = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u;
  const credential = /auth|credential|session|signature|ticket|(?:^|[-_.])(key|code|jwt|cookie|sig)(?:$|[-_.])/i;
  const riskyButton = /发送|删除|付款|支付|下单|提交|转账|授权|登录|注销|移除|购买|submit|send|delete|buy|pay|transfer/i;
  const unsafeRoute = /(?:^|[\/._-])(logout|signout|sign-off|log-out|sign-out|delete|remove|destroy|cancel|unsubscribe|confirm|send|submit|pay|purchase|transfer|checkout|authorize|revoke|buy|支付|删除|发送|提交|注销|付款|转账|购买|退出|授权)(?:$|[\/._-])/i;
  const modes = ["once", "read", "operate", "deny"];
  const uncertain = "网页操作可能已生效，请检查结果，不要重复执行。";
  const blocked = output => ({ status: "blocked", output });
  const pattern = origin => ({ origins: [origin + "/*"] });
  const delay = () => new Promise(resolve => setTimeout(resolve, 180));
  const owned = new Map();
  let current;

  function address(value) {
    if (typeof value !== "string" || new TextEncoder().encode(value).length > 2048
        || controls.test(value) || /[\s\\{}]/u.test(value)) return;
    try {
      const url = new URL(value);
      const host = url.hostname;
      if (url.href !== value || url.protocol !== "https:" || url.port || url.username || url.password
          || !host.includes(".") || host.length > 253 || !/[a-z]$/.test(host)
          || /\.(localhost|local|lan|home|internal|test|invalid|onion|arpa)$/.test(host)
          || host.split(".").some(label => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return;
      const hash = url.hash.slice(1).split("?");
      if (unsafeRoute.test(decodeURIComponent(url.pathname)) || unsafeRoute.test(decodeURIComponent(hash[0]))) return;
      for (const params of [url.searchParams, new URLSearchParams(hash.at(-1))]) {
        for (const [key, content] of params) {
          if (credential.test(key) || privateValue.test(key) || privateValue.test(content) || unsafeRoute.test(key)
              || /^(action|do|cmd|op|operation|method)$/i.test(key) && unsafeRoute.test(content)) return;
        }
      }
      return url;
    } catch { return; }
  }

  function valid(job) {
    if (!job || ![job.run, job.id].every(id => typeof id === "string" && /^[0-9a-f]{32}$/.test(id))
        || typeof job.last !== "boolean" || !["read", "search", "fill", "click"].includes(job.action)
        || typeof job.target !== "string" || typeof job.text !== "string"
        || job.target !== job.target.trim() || controls.test(job.target) || /[{}]/.test(job.target)
        || privateValue.test(job.target) || privateValue.test(job.text) || controls.test(job.text.replaceAll("\n", ""))
        || Array.from(job.text).length > 1000 || Array.from(job.target).length > 100) return false;
    if (["fill", "click"].includes(job.action) && !job.target) return false;
    if (job.action === "click" && riskyButton.test(job.target) || job.action === "search" && job.text.includes("\n")) return false;
    return ["search", "fill"].includes(job.action) ? !!job.text.trim() : job.text === "";
  }

  async function rules() {
    const { websiteModes } = await chrome.storage.local.get("websiteModes");
    return Object.fromEntries(Object.entries(websiteModes || {}).filter(([origin, mode]) =>
      address(origin + "/")?.origin === origin && ["read", "operate", "deny"].includes(mode)));
  }
  function canUse(ctx, mode) {
    return mode !== "deny" && (ctx.once || mode === "operate" || mode === "read" && ctx.job.action === "read");
  }
  async function allowed(ctx) {
    const sites = await rules();
    const mode = sites[ctx.origin];
    if (mode === "deny") throw new Stop("此网站已被禁止。可在扩展中管理站点权限。");
    const granted = await chrome.permissions.contains(pattern(ctx.origin));
    // A host removed in Chrome settings must not regain its former durable
    // permission when the user next approves just one step.
    if (!granted && mode) {
      delete sites[ctx.origin];
      await chrome.storage.local.set({ websiteModes: sites });
    }
    return granted && canUse(ctx, mode);
  }

  class Stop extends Error {}
  function live(ctx) {
    if (ctx.cancelled || ctx.signal.aborted || current !== ctx) throw new Stop("任务已停止。");
  }
  function progress(ctx, phase, message) {
    ctx.phase = phase;
    ctx.message = message;
    void chrome.action.setBadgeText({ text: phase === "permission" ? "?" : phase === "paused" ? "Ⅱ" : "…" }).catch(() => {});
    ctx.report(message);
  }
  function pause(ctx, message) {
    ctx.revision++;
    progress(ctx, "paused", message);
  }
  async function wait(ctx) {
    while (ctx.phase === "paused" || ctx.phase === "permission") {
      live(ctx);
      await delay();
    }
    live(ctx);
  }
  async function permit(ctx) {
    if (!await allowed(ctx)) {
      progress(ctx, "permission", "请点击 Chrome 工具栏的待办清单扩展，核对网站并授权。");
      await wait(ctx);
    }
    if (!await allowed(ctx)) throw new Stop("当前网站权限不足，未执行。");
    live(ctx);
  }

  // No page content, URLs, field values or task descriptions in popup messages.
  async function handle(cmd) {
    const ctx = current;
    if (cmd.type === "status") {
      const task = ctx && { id: ctx.job.id, origin: ctx.origin, action: ctx.job.action, phase: ctx.phase, message: ctx.message };
      return { task, sites: await rules() };
    }
    if (cmd.type === "forget") {
      const sites = await rules();
      if (!Object.hasOwn(sites, cmd.origin)) return false;
      if (current?.origin === cmd.origin) current.cancelled = true;
      delete sites[cmd.origin];
      await chrome.storage.local.set({ websiteModes: sites });
      await chrome.permissions.remove(pattern(cmd.origin));
      return true;
    }
    if (!ctx || cmd.id !== ctx.job.id || ctx.signal.aborted || ctx.cancelled) return false;
    if (cmd.type === "cancel") ctx.cancelled = true;
    else if (cmd.type === "pause" && ctx.phase === "running") pause(ctx, "已暂停，请在扩展中继续或取消。");
    else if (cmd.type === "resume" && ctx.phase === "paused") {
      const revision = ctx.revision;
      const rec = ctx.record;
      if (rec) {
        const tab = await chrome.tabs.get(rec.id);
        if (!inactive(tab, rec) || tab.groupId !== rec.group || tab.url !== rec.url || tab.pendingUrl
            || tab.status !== "complete" || revision !== ctx.revision) return false;
        // Login redirects can replace the document. Only an explicit resume
        // may start a fresh inspection on the original, verified address.
        if (rec.login) {
          rec.documentId = undefined;
          rec.login = false;
        }
        rec.taken = false;
      }
      live(ctx);
      progress(ctx, "running", "正在重新核对站点和后台标签。");
    } else if (cmd.type === "grant" && ctx.phase === "permission" && cmd.origin === ctx.origin && modes.includes(cmd.mode)) {
      if (cmd.mode !== "deny" && !await chrome.permissions.contains(pattern(ctx.origin))) return false;
      const sites = await rules();
      live(ctx);
      if (cmd.mode === "once") ctx.once = true;
      else {
        sites[ctx.origin] = cmd.mode;
        await chrome.storage.local.set({ websiteModes: sites });
        if (cmd.mode === "deny") await chrome.permissions.remove(pattern(ctx.origin));
      }
      live(ctx);
      progress(ctx, "running", "正在核对网站权限。");
    } else return false;
    return true;
  }
  chrome.runtime.onMessage.addListener((cmd, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")
        || sender.tab?.incognito || cmd?.channel !== "website") return;
    void handle(cmd).then(respond, () => respond(false));
    return true;
  });

  function takeover(id) {
    const record = owned.get(id);
    if (!record) return;
    record.kept = true;
    record.taken = true;
    if (current?.record === record) pause(current, "已暂停。请将任务页切回后台，再点击扩展中的「继续」。");
  }
  chrome.tabs.onActivated.addListener(info => takeover(info.tabId));
  chrome.tabs.onDetached.addListener(takeover);
  chrome.tabs.onRemoved.addListener(id => {
    if (current?.record?.id === id) current.cancelled = true;
    owned.delete(id);
  });

  function inactive(tab, rec) {
    return tab.id === rec.id && tab.windowId === rec.window && !tab.active && !tab.highlighted
      && !tab.incognito && !tab.pinned && !tab.discarded && !tab.frozen;
  }
  async function clean(run) {
    for (const [id, rec] of owned) {
      if (rec.run !== run) continue;
      try {
        if (!rec.kept && rec.documentId) {
          const tab = await chrome.tabs.get(id);
          if (!inactive(tab, rec) || tab.url !== rec.url || tab.status !== "complete" || tab.pendingUrl
              || tab.groupId !== rec.group) continue;
          const [check] = await chrome.scripting.executeScript({
            target: { tabId: id, documentIds: [rec.documentId] },
            func: url => location.href === url && !document.hasFocus() && document.visibilityState === "hidden",
            args: [rec.url],
          });
          if (check?.result === true && check.documentId === rec.documentId && !rec.kept) await chrome.tabs.remove(id);
        }
      } catch { /* A closed, moved or changed tab isn't ours to close. */ }
      finally { owned.delete(id); }
    }
  }

  async function taskTab(ctx, url) {
    const run = ctx.job.run;
    const previous = [...owned.values()].find(tab => tab.run === run && tab.url === url);
    if (previous) {
      ctx.record = previous;
      if (previous.taken) takeover(previous.id);
      return;
    }
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win.type !== "normal" || win.incognito || !Number.isInteger(win.id) || win.id < 0)
      throw new Stop("请先在目标 Chrome 配置中打开普通窗口。");
    // A popup review may have taken minutes. Recheck desktop authorization
    // immediately before requesting the address, even after a pause.
    for (;;) {
      await wait(ctx);
      const revision = ctx.revision;
      await ctx.verify();
      live(ctx);
      if (!await allowed(ctx)) throw new Stop("网站权限已失效，未打开网页。");
      live(ctx);
      if (ctx.phase === "running" && ctx.revision === revision) break;
    }
    const tab = await chrome.tabs.create({ active: false, windowId: win.id, url });
    if (!Number.isInteger(tab.id)) throw new Stop("无法确认后台标签。");
    const rec = { id: tab.id, run, url, window: win.id, expires: Date.now() + 300000 };
    owned.set(tab.id, rec);
    ctx.record = rec;
    live(ctx);
    if (!inactive(tab, rec)) throw new Stop("任务标签不在后台，未操作页面。");
    const other = [...owned.values()].find(t => t.run === run && t.window === win.id && !t.kept && t.group >= 0);
    if (other && (await chrome.tabs.get(other.id)).groupId === other.group) {
      rec.group = await chrome.tabs.group({ tabIds: [tab.id], groupId: other.group });
    } else {
      rec.group = await chrome.tabs.group({ tabIds: [tab.id] });
      await chrome.tabGroups.update(rec.group, { title: "Todo List", color: "blue" });
    }
  }

  async function page(ctx, command, execute) {
    const rec = ctx.record;
    const revision = ctx.revision;
    if (execute) {
      await ctx.verify();
      live(ctx);
    }
    if (!await allowed(ctx)) throw new Stop("网站权限已失效，未继续操作。");
    const tab = await chrome.tabs.get(rec.id);
    live(ctx);
    if (ctx.phase !== "running" || revision !== ctx.revision) return;
    if (!inactive(tab, rec) || tab.groupId !== rec.group) {
      takeover(tab.id);
      return;
    }
    if (tab.status !== "complete" || tab.pendingUrl) return;
    if (tab.url !== rec.url) {
      rec.kept = rec.login = true;
      pause(ctx, "网址已变化。请手动核对登录状态并回到原地址，再切到其他标签后继续。");
      return;
    }
    const target = { tabId: rec.id };
    if (rec.documentId) target.documentIds = [rec.documentId];
    ctx.dispatched = execute;
    const [receipt] = await chrome.scripting.executeScript({
      target, func: globalThis.browserTaskPage, args: [command, execute],
    });
    live(ctx);
    if (revision !== ctx.revision || ctx.phase !== "running") {
      if (execute) throw new Stop(uncertain);
      return;
    }
    if (!receipt?.documentId || receipt.frameId !== 0 || !receipt.result
        || rec.documentId && rec.documentId !== receipt.documentId) throw new Stop("无法核对网页身份，请检查原标签。");
    rec.documentId = receipt.documentId;
    const result = receipt.result;
    if (result.state === "uncertain") throw new Stop(uncertain);
    if (result.state === "pause" || result.state === "login") {
      ctx.dispatched = false;
      rec.kept = true;
      if (result.state === "login") rec.login = true;
      pause(ctx, result.state === "login" ? "请手动完成登录或验证，返回原页面并切到其他标签后继续。" : "请将任务页切回后台，再点击扩展中的「继续」。");
      return;
    }
    if (result.state === "blocked") {
      ctx.dispatched = false;
      throw new Stop(result.reason);
    }
    return result;
  }

  async function perform(ctx) {
    await permit(ctx);
    await wait(ctx);
    progress(ctx, "running", "正在核对 Chrome 后台任务页。");
    let command = { url: ctx.job.url, action: ctx.job.action, target: ctx.job.target, text: ctx.job.text };
    await taskTab(ctx, command.url);
    for (let attempt = 0; attempt < 140; attempt++) {
      await wait(ctx);
      let result = await page(ctx, command, false);
      if (result?.state === "navigate" && ["click", "search"].includes(command.action)) {
        if (ctx.phase !== "running") continue;
        const url = address(result.url);
        if (url?.origin !== ctx.origin) throw new Stop("查询或链接不是本站的普通 HTTPS 地址。");
        progress(ctx, "running", "正在后台读取同一网站的目标页面。");
        command = { url: url.href, action: "read", target: "", text: "" };
        await taskTab(ctx, command.url);
        continue;
      }
      if (result?.state === "ready" && ["click", "fill"].includes(command.action)) {
        ctx.record.kept = true;
        result = await page(ctx, command, true);
      }
      if (result?.state === "ok" && typeof result.output === "string" && result.output.trim()
          && Array.from(result.output).length <= 4000) return { status: "ok", output: result.output };
      if (ctx.dispatched) throw new Stop(uncertain);
      await delay();
    }
    throw new Stop("后台网页未能及时就绪，请检查页面和网络。");
  }

  globalThis.runBrowserTask = async (job, signal, report = () => {}, verify = async () => {}) => {
    const origin = address(job?.url)?.origin;
    if (!origin || !valid(job)) return blocked("网页任务参数无效，请核对全名、网址和内容。");
    if (current) return blocked("另一个网页步骤仍在处理中。");
    const ctx = { job, origin, signal, report, verify, phase: "running", revision: 0 };
    current = ctx;
    for (const [id, rec] of owned) if (rec.expires < Date.now()) owned.delete(id);
    let outcome;
    try {
      live(ctx);
      outcome = await perform(ctx);
    } catch (error) {
      outcome = ctx.dispatched ? { status: "unknown", output: uncertain }
        : blocked(error instanceof Stop ? error.message : "无法安全操作任务页，请核对 Chrome、站点授权及页面状态。");
    } finally {
      ctx.phase = "done";
      if (job.last || outcome?.status !== "ok") await clean(job.run);
      if (ctx.once && !(await rules().catch(() => ({})))[origin])
        await chrome.permissions.remove(pattern(origin)).catch(() => {});
      current = undefined;
      void chrome.action.setBadgeText({ text: "" }).catch(() => {});
    }
    return outcome;
  };
})();
