// Reserve a temporary host grant *before* showing the permission prompt.
// Chrome can finish the prompt after the initiating popup or worker is gone.
// Only permissions absent before that prompt are eligible for reclamation.
globalThis.websiteGrants = (() => {
  const scope = origin => ({ origins: [origin + "/*"] });
  const contains = origin => chrome.permissions.contains(scope(origin));
  const durable = ["read", "operate", "deny"];
  const valid = origin => {
    try { return origin.startsWith("https://") && new URL(origin).origin === origin; }
    catch { return false; }
  };
  const pending = new Set();
  let active, site;
  let last = Promise.resolve();
  // The popup, onAdded and the worker can complete in any order.
  function serialized(fn) {
    const result = last.then(fn);
    last = result.catch(() => {});
    return result;
  }
  async function load(key, validValue) {
    const values = (await chrome.storage.local.get(key))[key] || {};
    return Object.fromEntries(Object.entries(values).filter(([origin, value]) => valid(origin) && validValue(value)));
  }
  const rules = () => load("websiteModes", value => durable.includes(value));
  const holds = () => load("websiteHolds", value => typeof value === "string" && /^[\da-f]{32}$/.test(value));

  async function release(origin, id, settled) {
    const reservations = await holds();
    if (reservations[origin] !== id || active?.origin === origin || site?.origin === origin) return;
    const mode = (await rules())[origin];
    if (mode !== "read" && mode !== "operate") {
      try {
        if (await contains(origin)) {
          await chrome.permissions.remove(scope(origin));
          if (await contains(origin)) throw Error("Chrome 拒绝释放网站权限");
        } else if (!settled) {
          // A prompt might still be open. onAdded or a late popup response
          // will close this reservation without relying on a live timer.
          return;
        }
      } catch {
        pending.add(origin);
        return;
      }
    }
    delete reservations[origin];
    await chrome.storage.local.set({ websiteHolds: reservations });
    pending.delete(origin);
  }
  function recover(settled = false) {
    return serialized(async () => {
      for (const [origin, id] of Object.entries(await holds())) await release(origin, id, settled);
    });
  }
  void recover().catch(() => {});
  chrome.runtime.onStartup.addListener(() => { void recover(true).catch(() => {}); });
  chrome.permissions.onAdded.addListener(() => { void recover().catch(() => {}); });
  chrome.permissions.onRemoved.addListener(() => {
    void serialized(async () => {
      const sites = await rules();
      for (const origin of Object.keys(sites)) {
        if (sites[origin] !== "deny" && !await contains(origin)) delete sites[origin];
      }
      await chrome.storage.local.set({ websiteModes: sites });
      for (const origin of pending) {
        const entry = (await holds())[origin];
        if (entry && !await contains(origin)) await release(origin, entry, true);
      }
    }).catch(() => {});
  });
  async function allowed(ctx) {
    const mode = (await rules())[ctx.origin];
    return mode !== "deny" && (ctx.once || mode === "operate" || mode === "read" && ["read", "readBatch"].includes(ctx.job.action))
      && await contains(ctx.origin);
  }
  async function clearSite() {
    if (!site) return;
    const { origin, id, timer } = site;
    site = undefined;
    clearTimeout(timer);
    await release(origin, id, false);
  }
  function reserveSite(origin) {
    return serialized(async () => {
      if (!valid(origin) || active || pending.has(origin)) return false;
      await clearSite();
      const id = crypto.randomUUID().replaceAll("-", "");
      const reservations = await holds();
      if (reservations[origin] || !await contains(origin)) {
        const sites = await rules();
        if (sites[origin] !== "deny") delete sites[origin];
        reservations[origin] = id;
        await chrome.storage.local.set({ websiteHolds:reservations, websiteModes:sites });
      }
      site = { origin, id, timer:setTimeout(() => {
        void serialized(() => { if (site?.id === id) return clearSite(); }).catch(() => {});
      }, 120000) };
      return { id };
    });
  }
  function addSite({ origin, mode, id }) {
    return serialized(async () => {
      if (!site || site.origin !== origin || site.id !== id || active || !durable.includes(mode)
          || mode !== "deny" && !await contains(origin)) return false;
      const sites = await rules(), reservations = await holds();
      sites[origin] = mode;
      if (mode === "deny") reservations[origin] = id;
      else delete reservations[origin];
      await chrome.storage.local.set({ websiteModes:sites, websiteHolds:reservations });
      clearTimeout(site.timer);
      site = undefined;
      if (mode === "deny") await release(origin, id, true);
      return true;
    });
  }
  function endPrompt(origin, id) {
    return serialized(async () => {
      if (site?.id === id && site.origin === origin) {
        clearTimeout(site.timer);
        site = undefined;
      }
      // A cancelled popup does not prove Chrome has settled the prompt.
      // Keep a missing grant reserved until onAdded or browser startup.
      await release(origin, id, false);
    });
  }
  function begin(ctx) {
    return serialized(async () => {
      await clearSite();
      const { origin, job } = ctx;
      const sites = await rules();
      if (sites[origin] === "deny") return "deny";
      if (await allowed(ctx)) return "ok";
      const reservations = await holds();
      if (pending.has(origin)) return "pending";
      const granted = await contains(origin);
      if (!granted || reservations[origin]) {
        delete sites[origin];
        reservations[origin] = job.id;
        await chrome.storage.local.set({ websiteModes: sites, websiteHolds: reservations });
      }
      active = ctx;
      return "ask";
    });
  }
  function grant(ctx, mode) {
    return serialized(async () => {
      const origin = ctx.origin;
      if (active !== ctx || ![...durable, "once"].includes(mode)
          || mode !== "deny" && !await contains(origin)) return false;
      const sites = await rules(), reservations = await holds();
      if (ctx.cancelled || ctx.signal.aborted || ctx.phase !== "permission") return false;
      if (mode === "once") ctx.once = true;
      else {
        sites[origin] = mode;
        if (mode === "deny") reservations[origin] = ctx.job.id;
        else delete reservations[origin];
        await chrome.storage.local.set({ websiteModes: sites, websiteHolds: reservations });
      }
      return true;
    });
  }
  function finish(ctx) {
    return serialized(async () => {
      if (active !== ctx) return;
      active = undefined;
      await release(ctx.origin, ctx.job.id, !!ctx.once || (await rules())[ctx.origin] === "deny");
    });
  }
  function forget(origin) {
    return serialized(async () => {
      const sites = await rules(), reservations = await holds();
      if (site?.origin === origin) {
        clearTimeout(site.timer);
        site = undefined;
      }
      if (!Object.hasOwn(sites, origin) && !Object.hasOwn(reservations, origin)) return false;
      if (await contains(origin)) await chrome.permissions.remove(scope(origin));
      if (await contains(origin)) return false;
      delete sites[origin];
      delete reservations[origin];
      pending.delete(origin);
      await chrome.storage.local.set({ websiteModes: sites, websiteHolds: reservations });
      return true;
    });
  }
  async function status() {
    await last;
    const sites = await rules();
    for (const origin of pending) sites[origin] ??= "temporary";
    return { sites, pendingRemoval: pending.size !== 0 };
  }
  return { begin, allowed, grant, finish, forget, status, reserveSite, addSite, release:endPrompt };
})();
