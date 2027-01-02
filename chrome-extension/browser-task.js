// Classic MV3 worker. Only the Chrome package imports these local scripts.
importScripts("browser-page.js");
importScripts("browser-grants.js");
(() => {
  const privateValue = /密码|口令|私钥|验证码|助记词|信用卡|密钥|password|passwd|secret|token|api[ _-]?key|private key|bearer\s|ghp_|sk-[\da-z]{12,}/i;
  const controls = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u;
  const credential = /auth|credential|session|signature|ticket|(?:^|[-_.])(key|code|jwt|cookie|sig)(?:$|[-_.])/i;
  const riskyButton = /发送|删除|付款|支付|下单|提交|转账|授权|登录|注销|移除|购买|submit|send|delete|buy|pay|transfer/i;
  const unsafeRoute = /(?:^|[\/._-])(logout|signout|sign-off|log-out|sign-out|delete|remove|destroy|cancel|unsubscribe|confirm|send|submit|pay|purchase|transfer|checkout|authorize|revoke|buy|支付|删除|发送|提交|注销|付款|转账|购买|退出|授权)(?:$|[\/._-])/i;
  const grants = globalThis.websiteGrants;
  const uncertain = "网页操作可能已生效，请检查结果，不要重复执行。";
  const blocked = output => ({ status: "blocked", output });
  const delay = (ms = 180) => new Promise(resolve => setTimeout(resolve, ms));
  const owned = new Map();
  const runs = new Map();
  let current, creating;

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
        || typeof job.last !== "boolean" || typeof job.continued !== "boolean"
        || !["read", "readBatch", "search", "fill", "click"].includes(job.action)
        || typeof job.target !== "string" || typeof job.text !== "string"
        || job.target !== job.target.trim() || controls.test(job.target) || /[{}]/.test(job.target)
        || privateValue.test(job.target) || privateValue.test(job.text) || controls.test(job.text.replaceAll("\n", ""))
        || Array.from(job.text).length > 1000 || Array.from(job.target).length > 100) return false;
    if (job.action === "readBatch") {
      const urls = [job.url, ...job.text.split("\n")];
      const origin = address(job.url)?.origin;
      return !job.target && urls.length <= 4 && new Set(urls).size === urls.length
        && urls.every(url => address(url)?.origin === origin);
    }
    if (["fill", "click"].includes(job.action) && !job.target) return false;
    if (job.action === "click" && riskyButton.test(job.target) || job.action === "search" && job.text.includes("\n")) return false;
    return ["search", "fill"].includes(job.action) ? !!job.text.trim() : job.text === "";
  }

  class Stop extends Error {}
  function live(ctx) {
    if (ctx.cancelled || ctx.signal.aborted || current !== ctx) throw new Stop("任务已停止。");
  }
  function progress(ctx, phase, message) {
    ctx.phase = phase;
    ctx.message = message;
    void chrome.action.setBadgeText({ text: phase === "permission" ? "?" : phase === "paused" ? "Ⅱ" : "…" }).catch(() => {});
    ctx.report(message, phase);
  }
  function pause(ctx, message) {
    ctx.revision++;
    if (ctx.phase === "permission" || ctx.phase === "done") return;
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
    const decision = await grants.begin(ctx);
    live(ctx);
    if (decision === "deny") throw new Stop("此网站已被禁止。可在扩展中管理站点权限。");
    if (decision === "pending") throw new Stop("请先在扩展中撤销未释放的网站权限。");
    if (decision === "ask") {
      progress(ctx, "permission", "请点击 Chrome 工具栏的待办清单扩展，核对网站并授权。");
      await wait(ctx);
    }
    await checkGrant(ctx);
  }
  async function checkGrant(ctx) {
    if (!await grants.allowed(ctx)) throw new Stop("当前网站权限不足，未继续操作。");
    live(ctx);
  }

  function related(ctx) {
    return [...owned.values()].filter(rec => rec.run === ctx.job.run);
  }
  const returnToBackground = "已暂停。请将本轮所有任务页切回后台，再点击扩展中的「继续」。";
  async function resume(ctx) {
    const revision = ctx.revision;
    const pages = related(ctx).filter(rec => rec.taken || rec === ctx.record);
    for (const rec of pages) {
      const tab = await chrome.tabs.get(rec.id);
      if (!stable(tab, rec)) return false;
    }
    live(ctx);
    if (revision !== ctx.revision || ctx.phase !== "paused") return false;
    for (const rec of pages) {
      // An explicitly resumed login can replace the original document.
      if (rec.login) rec.documentId = undefined;
      rec.login = rec.taken = false;
    }
    progress(ctx, "running", "正在重新核对站点和后台标签。");
    return true;
  }

  // No page content, URLs, field values or task descriptions in popup messages.
  async function handle(cmd) {
    const ctx = current;
    if (cmd.type === "status") {
      const task = ctx && { id: ctx.job.id, origin: ctx.origin, action: ctx.job.action, count: ctx.urls.length, phase: ctx.phase, message: ctx.message };
      return { task, ...await grants.status() };
    }
    if (cmd.type === "release") return grants.release(cmd.origin, cmd.id);
    if (cmd.type === "site" || cmd.type === "reserveSite") {
      if (ctx || typeof cmd.origin !== "string" || address(cmd.origin + "/")?.origin !== cmd.origin) return false;
      return cmd.type === "site" ? grants.addSite(cmd) : grants.reserveSite(cmd.origin);
    }
    if (cmd.type === "forget") {
      if (ctx?.origin === cmd.origin) ctx.cancelled = true;
      return grants.forget(cmd.origin);
    }
    if (!ctx || cmd.id !== ctx.job.id || ctx.signal.aborted || ctx.cancelled) return false;
    if (cmd.type === "cancel") ctx.cancelled = true;
    else if (cmd.type === "pause" && ctx.phase === "running") pause(ctx, "已暂停，请在扩展中继续或取消。");
    else if (cmd.type === "resume" && ctx.phase === "paused") return resume(ctx);
    else if (cmd.type === "grant" && ctx.phase === "permission" && cmd.origin === ctx.origin) {
      if (!await grants.grant(ctx, cmd.mode)) return false;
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
    // Activation can be delivered before tabs.create resolves with this ID.
    creating?.add(id);
    const rec = owned.get(id);
    if (!rec) return;
    rec.kept = rec.taken = true;
    if (current?.job.run === rec.run) pause(current, returnToBackground);
  }
  chrome.tabs.onActivated.addListener(info => takeover(info.tabId));
  chrome.tabs.onDetached.addListener(takeover);
  chrome.tabs.onMoved.addListener(id => {
    if (owned.get(id)?.group !== undefined) takeover(id);
  });
  chrome.tabs.onUpdated.addListener((id, changes) => {
    const rec = owned.get(id);
    if (changes.pinned || (rec?.group !== undefined && changes.groupId !== undefined && changes.groupId !== rec.group))
      takeover(id);
  });
  chrome.tabs.onRemoved.addListener(id => {
    const rec = owned.get(id);
    if (!rec) return;
    if (!rec.closing) {
      runs.delete(rec.run);
      if (current?.job.run === rec.run) current.cancelled = true;
    }
    owned.delete(id);
  });

  function inactive(tab, rec) {
    return tab.id === rec.id && tab.windowId === rec.window && !tab.active && !tab.highlighted
      && !tab.incognito && !tab.pinned && !tab.discarded && !tab.frozen;
  }
  function stable(tab, rec) {
    return inactive(tab, rec) && tab.url === rec.url && tab.status === "complete" && !tab.pendingUrl
      && tab.groupId === rec.group;
  }
  async function clean(ctx, final) {
    for (const rec of related(ctx)) {
      const id = rec.id;
      if (!final && new URL(rec.url).origin !== ctx.origin) continue;
      try {
        if (rec.kept || !rec.documentId || !stable(await chrome.tabs.get(id), rec)) continue;
        const [check] = await chrome.scripting.executeScript({
          target: { tabId: id, documentIds: [rec.documentId] },
          func: url => location.href === url && !document.hasFocus() && document.visibilityState === "hidden",
          args: [rec.url],
        });
        if (!check?.result || check.documentId !== rec.documentId) continue;
        if (!stable(await chrome.tabs.get(id), rec) || rec.kept) continue;
        rec.closing = true;
        await chrome.tabs.remove(id);
        owned.delete(id);
      } catch { rec.closing = false; }
      finally { if (final) owned.delete(id); }
    }
  }

  // Only query tab metadata for the already authorized origin. Shared login
  // means the site's own storage or autosave may update an existing draft.
  async function noOtherEditors(ctx, requireTarget) {
    const tabs = await chrome.tabs.query({ url: ctx.origin + "/*" });
    const unknown = tabs.some(tab => {
      const rec = owned.get(tab.id);
      return !rec || rec.run !== ctx.job.run || rec.taken || !inactive(tab, rec) || tab.groupId !== rec.group
        || rec !== ctx.record && rec.kept;
    });
    if (unknown || requireTarget && !tabs.some(tab => tab.id === ctx.record.id))
      throw new Stop("同一网站可能还有其他页面，无法排除草稿同步。未操作，请先保存并关闭相关页面，或改用草稿。");
  }

  async function createTab(ctx, url, windowId) {
    creating = new Set();
    try {
      const tab = await chrome.tabs.create({ active: false, windowId, url });
      if (!Number.isInteger(tab.id)) throw new Stop("无法确认后台标签。");
      const rec = { id: tab.id, run: ctx.job.run, url, window: windowId };
      owned.set(tab.id, rec);
      ctx.record = rec;
      if (creating.has(tab.id) || !inactive(tab, rec)) takeover(tab.id);
      return rec;
    } finally { creating = undefined; }
  }
  async function group(ctx, rec) {
    const other = related(ctx).find(t => t.window === rec.window && !t.kept && t.group >= 0);
    const options = { tabIds: [rec.id] };
    if (other && stable(await chrome.tabs.get(other.id), other)) options.groupId = other.group;
    else options.createProperties = { windowId: rec.window };
    const tab = await chrome.tabs.get(rec.id);
    live(ctx);
    if (ctx.phase !== "running" || rec.kept || !inactive(tab, rec) || tab.groupId !== -1
        || (tab.pendingUrl || tab.url) && (tab.pendingUrl || tab.url) !== rec.url)
      throw new Stop("新标签已被接管或页面变化，未继续分组。");
    rec.group = await chrome.tabs.group(options);
    if (!options.createProperties) return;
    const grouped = await chrome.tabs.get(rec.id);
    live(ctx);
    if (inactive(grouped, rec) && grouped.groupId === rec.group && !rec.kept && ctx.phase === "running")
      await chrome.tabGroups.update(rec.group, { title: "Todo List", color: "blue" });
  }
  async function taskTab(ctx, url, navigation = false) {
    const previous = related(ctx).find(tab => tab.url === url);
    if (previous) {
      if (navigation) throw new Stop("本轮已有相同地址的任务页，未重复发送查询或链接。");
      ctx.record = previous;
      return;
    }
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win.type !== "normal" || win.incognito || !Number.isInteger(win.id) || win.id < 0)
      throw new Stop("请先在目标 Chrome 配置中打开普通窗口。");
    for (;;) {
      await wait(ctx);
      const revision = ctx.revision;
      if (navigation) ctx.report("即将发送同站查询或链接，正在核对授权。", "dispatching");
      await ctx.verify();
      live(ctx);
      await checkGrant(ctx);
      if (ctx.writes) await noOtherEditors(ctx, false);
      live(ctx);
      if (ctx.phase === "running" && ctx.revision === revision) break;
    }
    if (navigation) ctx.navigated = true;
    const rec = await createTab(ctx, url, win.id);
    await group(ctx, rec);
  }

  async function page(ctx, command, ticket) {
    const rec = ctx.record;
    const revision = ctx.revision;
    const execute = !!ticket;
    if (execute) {
      progress(ctx, "dispatching", "即将操作网页，发出后无法撤回，将核对实际变化。");
      await ctx.verify();
      live(ctx);
    }
    await checkGrant(ctx);
    if (execute) await noOtherEditors(ctx, true);
    const tab = await chrome.tabs.get(rec.id);
    live(ctx);
    if (revision !== ctx.revision || ctx.phase !== (execute ? "dispatching" : "running")) return;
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
      target, func: globalThis.browserTaskPage, args: [command, ticket],
    });
    live(ctx);
    if (revision !== ctx.revision || ctx.phase === "paused") {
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
      pause(ctx, result.state === "login" ? "请手动完成登录或验证，返回原页面并切到其他标签后继续。" : returnToBackground);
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
    if (related(ctx).some(rec => rec.taken)) pause(ctx, returnToBackground);
    await wait(ctx);
    if (ctx.job.action === "readBatch") {
      const excerpts = [];
      const limit = Math.floor(4000 / ctx.urls.length) - 10;
      for (const url of ctx.urls) {
        await wait(ctx);
        const number = excerpts.length + 1;
        progress(ctx, "running", `正在读取第 ${number}/${ctx.urls.length} 页。`);
        const result = await performPage(ctx, { url, action: "read", target: "", text: "" });
        excerpts.push(`第 ${number} 页\n` + Array.from(result.output).slice(0, limit).join(""));
      }
      return { status: "ok", output: excerpts.join("\n\n") };
    }
    progress(ctx, "running", "正在核对 Chrome 后台任务页。");
    const { url, action, target, text } = ctx.job;
    return performPage(ctx, { url, action, target, text });
  }
  async function performPage(ctx, command) {
    await taskTab(ctx, command.url);
    let sample;
    for (let attempt = 0; attempt < 140; attempt++) {
      await wait(ctx);
      let result = await page(ctx, command, false);
      if (result?.state === "navigate" && ["click", "search"].includes(command.action)) {
        if (ctx.phase !== "running") continue;
        const url = address(result.url);
        if (url?.origin !== ctx.origin) throw new Stop("查询或链接不是本站的普通 HTTPS 地址。");
        progress(ctx, "running", "正在后台读取同一网站的目标页面。");
        command = { url: url.href, action: "read", target: "", text: "" };
        await taskTab(ctx, command.url, true);
        continue;
      }
      if (result?.state === "ready" && ["click", "fill"].includes(command.action)) {
        if (!result.ticket) throw new Stop("控件身份不可核对，未执行。");
        ctx.record.kept = true;
        result = await page(ctx, command, result.ticket);
        if (!ctx.dispatched) throw new Stop("派发前页面发生变化，已停止，请重新核对。");
      }
      if (result?.state === "ok" && typeof result.output === "string" && result.output.trim()
          && Array.from(result.output).length <= 4000) {
        if (ctx.dispatched || sample === result.output) return { status: "ok", output: result.output };
        sample = result.output;
        await delay(350);
        continue;
      }
      sample = undefined;
      if (ctx.dispatched) throw new Stop(uncertain);
      await delay();
    }
    throw new Stop("后台网页未能及时就绪，请检查页面和网络。");
  }

  async function register(job) {
    // Keep only opaque job IDs. Document references live in the current
    // worker, so a continued run cannot silently re-create a lost page.
    const now = Date.now();
    for (const [run, expires] of runs) {
      if (expires >= now) continue;
      runs.delete(run);
      for (const [id, rec] of owned) if (rec.run === run) owned.delete(id);
    }
    if (job.continued !== runs.has(job.run))
      throw new Stop("任务页面身份已失效。请核对原有标签，再单独发起新任务。");
    const { recentBrowserSteps = [] } = await chrome.storage.session.get("recentBrowserSteps");
    if (recentBrowserSteps.includes(job.id)) throw new Stop("同一步骤已领取，不能重复执行。");
    await chrome.storage.session.set({ recentBrowserSteps: [...recentBrowserSteps.slice(-127), job.id] });
    runs.set(job.run, Infinity);
  }

  globalThis.runBrowserTask = async (job, signal, report = () => {}, verify = async () => {}) => {
    const origin = address(job?.url)?.origin;
    if (!origin || !valid(job)) return blocked("网页任务参数无效，请核对全名、网址和内容。");
    if (current) return blocked("另一个网页步骤仍在处理中。");
    const ctx = { job, origin, signal, report, verify, phase: "running", revision: 0,
      urls: job.action === "readBatch" ? [job.url, ...job.text.split("\n")] : [job.url],
      writes: ["fill", "click"].includes(job.action) };
    current = ctx;
    let outcome;
    try {
      live(ctx);
      await register(job);
      ctx.registered = true;
      outcome = await perform(ctx);
    } catch (error) {
      outcome = ctx.dispatched || ctx.navigated ? { status: "unknown", output: uncertain }
        : blocked(error instanceof Stop ? error.message : "无法安全操作任务页，请核对 Chrome、站点授权及页面状态。");
    } finally {
      ctx.phase = "done";
      const final = job.last || outcome?.status !== "ok";
      try {
        if (ctx.registered && (final || ctx.once)) await clean(ctx, final);
        if (ctx.registered && final) runs.delete(job.run);
        else if (ctx.registered && runs.has(job.run)) runs.set(job.run, Date.now() + 300000);
        await grants.finish(ctx);
      } finally {
        current = undefined;
        void chrome.action.setBadgeText({ text: "" }).catch(() => {});
      }
    }
    return outcome;
  };
})();
