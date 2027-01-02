// Chrome serializes this one function into the top document's isolated world.
// Never evaluate a selector or a program supplied by a page, a user or a model.
globalThis.browserTaskPage = async function browserTaskPage({ url, action, target, text }, ticket) {
  const stop = reason => ({ state: "blocked", reason });
  const safe = () => window === window.top && location.href === url
    && document.visibilityState === "hidden" && !document.hasFocus() && !document.prerendering;
  if (!safe()) return { state: "pause" };
  const normal = text => text.replace(/\s+/gu, " ").trim();
  const visible = el => !el.closest("[hidden],[inert],[aria-hidden=true]")
    && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && !!el.getClientRects().length;
  const restricted = /密码|口令|验证码|校验码|密钥|银行卡|信用卡|身份证|支付|安全码|助记词|私钥|令牌|pass(?:word|code|wd)?\b|secret|otp|pin\b|one.?time|verification[ _-]?code|credit.?card|cc-|security.?code|cvv|token|api.?key|authenticator|username|captcha|收款/i;
  const names = el => [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.innerText,
    ...Array.from(el.labels || [], label => label.innerText)].filter(Boolean).map(normal).filter(Boolean);
  const uniqueName = el => names(el).includes(target);
  const sensitive = el => restricted.test([el.id, el.name, el.getAttribute("autocomplete"), ...names(el)].join(" "));
  const needsUser = document.querySelectorAll(
    'input[type=password],input[autocomplete=one-time-code],iframe[src*="captcha" i],input[name*="captcha" i]');
  if ([...needsUser].some(visible)) return { state: "login" };

  if (action === "read") {
    if ([...document.querySelectorAll('[aria-busy="true"],[role=progressbar]')].some(visible)) return { state: "wait" };
    let root = document.body;
    if (target) {
      const candidates = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,th,dt,label,[role=heading],[aria-label],summary,caption")];
      const hits = candidates.filter(el => visible(el) && uniqueName(el));
      if (hits.length !== 1) return stop("请指定唯一的可见标题或区域名称。");
      root = hits[0];
      if (root.matches("h1,h2,h3,h4,h5,h6,[role=heading]")) {
        const sibling = root.nextElementSibling;
        if (sibling && !sibling.matches("h1,h2,h3,h4,h5,h6,[role=heading]")) root = sibling;
      }
      if (root.matches("dt") && root.nextElementSibling?.matches("dd")) root = root.nextElementSibling;
    }
    if (!root || !visible(root)) return stop("未找到可读取的页面正文。");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const sensitiveBlocks = new WeakMap();
    const lines = [];
    let length = 0;
    for (let count = 0; count < 12000 && length < 4000; count++) {
      const node = walker.nextNode();
      if (!node) break;
      const el = node.parentElement;
      if (!el || el.closest("script,style,noscript,template,input,textarea,select,option,[contenteditable],[role=textbox]")) continue;
      const line = normal(node.data.slice(0, 8000));
      if (!line || !visible(el) || restricted.test(line)) continue;
      const block = el.closest("p,li,dl,tr,section,div,pre,blockquote,label,article,main,h1,h2,h3,h4,h5,h6") || document.body;
      if (!sensitiveBlocks.has(block)) {
        const label = block.previousElementSibling?.textContent || "";
        const content = (label.length <= 160 ? label + "\n" : "") + block.textContent;
        sensitiveBlocks.set(block, content.length > 64000 || restricted.test(content));
      }
      if (sensitiveBlocks.get(block)) continue;
      lines.push(line);
      length += line.length + 1;
    }
    const pending = /^(?:(?:正在)?(?:加载|载入|读取)(?:数据|内容|页面)?(?:中)?|请稍候|请稍等|loading|please wait)[\s.…!！]*$/i;
    if (!lines.length || lines.some(line => pending.test(line))) return { state: "wait" };
    if (!target && document.title && !restricted.test(document.title)) lines.unshift(normal(document.title));
    const output = Array.from(lines.join("\n")).slice(0, 4000).join("");
    return safe() ? { state: "ok", output } : { state: "pause" };
  }

  const unsafeAction = /删除|移除|清除|取消|关闭|撤销|保存|确认|同意|激活|发表|发布|提交|发送|转发|分享|邀请|购买|下单|转账|退款|提现|开通|授权|登录|注册|登出|退出|重置|启用|停用|注销|下载|上传|导出|安装|执行|创建|修改|编辑|更新|添加|新增|订阅|申请|审批|批准|签署|delete|remove|clear|confirm|submit|post|create|save|send|pay|buy|checkout|transfer|sign.?in|sign.?out|log.?out|approve|auth|upload|download|reset|publish|share|revoke|enable|disable|update|edit|unsubscribe|purchase|destroy|execute|install|cancel|invite|withdraw/i;
  if (restricted.test(target)) return stop("敏感区域请手动处理。");
  function navigate(to) {
    if (to.protocol !== "https:" || to.origin !== location.origin || to.username || to.password
        || to.href.length > 4096 || to.href === url || to.hash || unsafeAction.test(decodeURIComponent(to.pathname))
        || [...to.searchParams.keys()].some(k => restricted.test(k) || unsafeAction.test(k))) {
      return stop("仅允许同一站点的普通查询和导航。");
    }
    if (!safe()) return { state: "pause" };
    // The worker opens this vetted address in a new inactive tab. Do not call
    // click(), requestSubmit() or navigate an existing page for a GET request.
    return { state: "navigate", url: to.href };
  }
  // Isolated-world references never leave this exact document. A selector
  // matching another identical-looking control cannot inherit a preflight.
  const slot = "__todoBrowserPreflight";
  const identity = el => {
    const fields = [document.title, el.form?.action, el.form?.id, el.name, el.id, ...names(el)];
    for (const node of document.querySelectorAll(
      "h1,h2,[role=heading],[data-record-id],[data-account-id],[data-user-id],[aria-current=page],input[type=hidden][name=id]")) {
      if (fields.length > 100) break;
      fields.push(node.id, node.dataset.recordId, node.dataset.accountId, node.dataset.userId,
        node.matches("input") ? node.value : node.innerText?.slice(0, 160));
    }
    return JSON.stringify(fields);
  };
  function bind(el) {
    const previous = globalThis[slot];
    previous?.observer.disconnect();
    delete globalThis[slot];
    if (ticket) {
      if (!previous || previous.ticket !== ticket || previous.changed || previous.el !== el
          || previous.form !== el.form || previous.parent !== el.parentElement
          || previous.action !== action || previous.target !== target || previous.text !== text
          || previous.context !== identity(el))
        return stop("记录、表单或控件已变化。请重新核对后再发起。");
      return;
    }
    const proof = { ticket:crypto.randomUUID(), el, form:el.form, parent:el.parentElement,
      action, target, text, context:identity(el) };
    proof.observer = new MutationObserver(() => { proof.changed = true; });
    proof.observer.observe(document.documentElement, {
      subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:["id","name","value","form","action","type","aria-label","data-id","data-record-id","data-account-id","data-user-id"],
    });
    globalThis[slot] = proof;
    setTimeout(() => {
      if (globalThis[slot] === proof) { proof.observer.disconnect(); delete globalThis[slot]; }
    }, 10000);
    return { state:"ready", ticket:proof.ticket };
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 420));
  if (action === "click") {
    const hits = [...document.querySelectorAll("a[href],button")]
      .filter(el => visible(el) && uniqueName(el));
    if (hits.length !== 1) return stop("请指定唯一可见的普通按钮或链接名称。");
    const el = hits[0];
    if (el.matches(":disabled,[aria-disabled=true],[onclick],[download],[formaction]")
        || el.closest("form,[contenteditable]") || sensitive(el)
        || unsafeAction.test([el.id, el.title, el.name, ...names(el)].join(" "))) {
      return stop("此控件可能更改数据，请在网页中手动操作。");
    }
    if (el instanceof HTMLAnchorElement) {
      if (el.target && el.target !== "_self") return stop("不支持跨窗口链接。");
      return navigate(new URL(el.href));
    }
    // Button handlers cannot be inspected. Restrict to ordinary view controls
    // and treat their effects as unverified, even if the browser accepts a click.
    if (el.form || (el.hasAttribute("type") && el.type !== "button")
        || !/^(?:下一页|上一页|展开|收起|显示更多|查看更多|查看详情|更多详情|筛选|排序|刷新|next|previous|show more|expand|collapse|view details|filter|sort|refresh)$/i.test(target)) {
      return stop("仅支持翻页、展开、筛选等普通浏览按钮，请手动核对其他操作。");
    }
    const check = bind(el);
    if (check) return check;
    const expanded = el.getAttribute("aria-expanded");
    const pressed = el.getAttribute("aria-pressed");
    const pager = () => document.querySelector('[aria-current="page"]')?.innerText;
    const before = pager();
    if (!safe()) return { state: "pause" };
    el.click();
    await settle();
    if (!safe() || !el.isConnected) return { state: "uncertain" };
    const toggled = (attribute, old) => ["true", "false"].includes(old)
      && el.getAttribute(attribute) === (old === "true" ? "false" : "true");
    if (toggled("aria-expanded", expanded) || toggled("aria-pressed", pressed)
        || /^(下一页|上一页|next|previous)$/i.test(target) && before && pager() && before !== pager())
      return { state: "ok", output: "已核实浏览控件或页码发生变化，请核对网页。" };
    return { state: "uncertain" };
  }
  if (action !== "search" && action !== "fill") return stop("不支持此网页操作。");
  const fields = [...document.querySelectorAll("textarea,input")].filter(el =>
    visible(el) && (target ? uniqueName(el) : action === "search" && el.type === "search"));
  if (fields.length !== 1) return stop("请指定唯一可见的文本框名称或提示文字。");
  const el = fields[0];
  if (el.matches(":read-only,:disabled,[aria-disabled=true],[aria-readonly=true]")
      || sensitive(el) || el.form?.querySelector("input[type=password],input[autocomplete=one-time-code]")) {
    return stop("仅支持可编辑的普通文本框。");
  }
  if (el.maxLength >= 0 && text.length > el.maxLength) return stop("内容超出文本框长度限制。");
  if (action === "search") {
    const form = el.form;
    if (!(el instanceof HTMLInputElement) || !["search", "text"].includes(el.type)
        || !form || form.method !== "get" || (form.target && form.target !== "_self")
        || !/^(?:q|s|query|search|searchtext|keyword|keywords|wd|term)$/i.test(el.name)
        || /[\r\n]/.test(text)) {
      return stop("只支持同站 GET 搜索表单，请核对搜索框。");
    }
    const to = new URL(form.action);
    // Deliberately omit all other fields, including hidden input values.
    to.search = "";
    to.searchParams.set(el.name, text);
    return navigate(to);
  }
  if (el.type !== "text" && !(el instanceof HTMLTextAreaElement)) return stop("只支持普通文本框或多行文本框。");
  if (el.value !== "") return stop("文本框已有内容，未覆盖。");
  if (el.type === "text" && /[\r\n]/.test(text)) return stop("单行文本框不能填写多行内容。");
  const check = bind(el);
  if (check) return check;
  const context = identity(el), form = el.form;
  if (!safe()) return { state: "pause" };
  el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  if (!safe() || !el.isConnected || !visible(el) || el.value !== text || el.form !== form
      || identity(el) !== context) return { state: "uncertain" };
  return { state: "ok", output: "已在后台预填并回读，未点击提交。页面已保留，请核对。" };
};
