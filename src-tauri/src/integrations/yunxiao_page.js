function yunxiaoPage(r, noteTarget) {
  // Synchronous expression for a single, already bound Chrome tab. The host
  // supplies the previous snapshot and checks the local approval at each step.
  const check = (ok, code = "BLOCKED") => { if (!ok) throw code; };
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]')
    && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const all = (root, css) => [...root.querySelectorAll(css)].filter(visible);
  const only = (list, code = "NOT_FOUND") => {
    check(list.length === 1, list.length ? "AMBIGUOUS" : code);
    return list[0];
  };
  const normalized = text => text.replace(/\s+/g, " ").trim();
  const caption = el => normalized(el.innerText || "");
  const compact = text => text.replace(/[\s*＊：:]/g, "");
  const plain = el => el.matches('input[type=text],input:not([type]),textarea') ? el.value.trim() : caption(el);
  const panels = '[role=dialog],dialog[open],.ant-modal,.next-dialog,[aria-modal=true]';
  const menus = '[role=menu],[role=listbox],.ant-select-dropdown,.ant-dropdown,.next-menu,.next-overlay-inner,.dropdown-menu';
  const calendars = '.ant-picker-dropdown,.ant-calendar-picker-container,.next-calendar,.date-picker-panel,[role=grid][aria-label*=日期],[role=grid][aria-label*=日历]';
  const action = 'button,[role=button],[role=combobox],[aria-haspopup],.ant-select,.ant-picker,.next-select,.ant-dropdown-trigger,.next-date-picker';
  const outer = nodes => nodes.filter(el => !nodes.some(p => p !== el && p.contains(el)));
  const enabled = el => !el.matches(":disabled") && !el.closest('[aria-disabled=true],[aria-readonly=true],.disabled,.ant-picker-cell-disabled,.ant-select-item-option-disabled,.is-disabled');
  const ready = el => check(el && el.isConnected && visible(el) && enabled(el) && !el.closest('a[href]'));
  const labels = 'label,dt,th,td,div,span,p,strong,b,[role=rowheader]';
  const itemSelector = "[data-workitem-id],[data-work-item-id]";
  const detailWrapper = '[class*="workitemDetailWrapper"]';
  const activity = 'nav,.comment,.description,[role=log]';
  const ignored = activity + ',[contenteditable=true]';
  const outsideActivity = css => `:is(${css}):not(:is(${ignored}),:is(${ignored}) *)`;
  function sibling(el) {
    let next = el.nextElementSibling;
    while (next && (!visible(next) || next.matches('svg,i,[role=img]') || /^[*＊:：]$/.test(caption(next)))) next = next.nextElementSibling;
    return next;
  }

  // Only consume the value paired with a visible field name. Do not match
  // unrelated text elsewhere in the description or activity feed.
  let labelCandidates;
  function fieldCandidates(root, names, belongs) {
    const eligible = el => !el.closest(ignored) && belongs(el);
    // One label scan per synchronous snapshot, never shared across reads or edits.
    labelCandidates ??= [...document.querySelectorAll(outsideActivity(labels))]
      .filter(el => el.childElementCount <= 2 && el.textContent.length < 30)
      .map(el => ({ el, name: compact(el.textContent) }));
    const matches = labelCandidates.filter(({ el, name }) => names.includes(name)
      && el !== root && root.contains(el) && eligible(el)
      && [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()) && visible(el)
      && !el.closest('[role=heading],.ant-modal-title,.next-dialog-header') && names.includes(compact(caption(el))));
    const values = [];
    for (let { el } of matches) {
      const container = el.closest(itemSelector + ",[data-project-id]");
      const wrapper = el.closest(detailWrapper);
      const paired = value => eligible(value) && value.closest(itemSelector + ",[data-project-id]") === container
        && value.closest(detailWrapper) === wrapper;
      if (el.matches("label[for]")) {
        if (el.control && root.contains(el.control) && paired(el.control) && visible(el.control)) values.push(el.control);
        continue;
      }
      while (el.parentElement && el.parentElement !== root && !sibling(el)
        && names.includes(compact(caption(el.parentElement)))) el = el.parentElement;
      const sib = sibling(el);
      if (sib && paired(sib) && !sib.matches("label,dt,th") && !names.includes(compact(caption(sib)))) values.push(sib);
    }
    const named = [...root.querySelectorAll("input[aria-label],select[aria-label],[role=combobox][aria-label]")]
      .filter(el => names.includes(compact(el.getAttribute("aria-label"))) && eligible(el) && visible(el));
    return outer([...new Set([...values, ...named])]);
  }

  function field(root, names) {
    return onlyOrNone(fieldCandidates(root, names, () => true));
  }

  function checkLogin() {
    check(!all(document, panels).some(dialog =>
      /登录态已过期|登录已过期|登录会话已过期/.test(caption(dialog))
      && all(dialog, 'button,[role=button]').some(button => caption(button) === "重新登录")
    ), "LOGIN_REQUIRED");
    check(!all(document, 'input[type=password],form[action*="login"]').length, "LOGIN_REQUIRED");
    const bar = ':is(header,[role=banner],nav,[class*=topbar i],[class*=top-bar i],[class*=global-header i])';
    const explicit = '[aria-label^="当前用户"],[aria-label^="当前账号"],[title^="当前账号"],[title^="当前用户"],[aria-label^="登录账号"]';
    const buttons = 'a,button,[role=button]';
    const prompts = bar + ' :is(' + buttons + ',span,div,[aria-label],[title],img[alt]),' + explicit;
    const login = /^(?:(?:当前用户|当前账号|登录账号)[\s:：]*)?(?:未登录|登录|请登录|立即登录)$/;
    for (const el of document.querySelectorAll(prompts)) {
      const button = el.matches(buttons);
      const label = ["aria-label", "title", "alt"].some(attr => login.test(el.getAttribute(attr)?.trim() || ""));
      if (!button && !label && (el.childElementCount || !login.test(el.textContent.trim()))) continue;
      if (!visible(el) || el.closest(foreign + ',.comment,.description,[role=log],[contenteditable=true]')) continue;
      if (!button && !el.matches(explicit) && el.closest('article,main,[role=dialog],' + itemSelector)) continue;
      check(!label && !login.test(caption(el)), "LOGIN_REQUIRED");
    }
  }

  function iso(text) {
    const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text.trim());
    if (!match) return;
    const date = [match[1],match[2].padStart(2, "0"),match[3].padStart(2, "0")].join("-");
    if (Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date + "T")) return date;
  }
  function dateValue(box) {
    if (!box) return;
    const values = box.matches("input") ? [box] : all(box, "input");
    if (values.length && (values.length !== 1 || !["text", "date"].includes(values[0].type))) return;
    const text = values.length ? values[0].value.trim() : caption(box);
    if (text === "" && !values.length && !/^(?:请选择日期|选择日期)$/.test(box.title)) return;
    return /^(?:|[-—]+|未设置|暂无|请选择日期|选择日期|请选择)$/.test(text) ? null : iso(text);
  }
  function totalMinutes(box, root, belongs) {
    if (!box) return null;
    const totals = new Set();
    // A conflicting summary elsewhere can veto a reading, but a value must
    // originate in the same field that contains the registration control.
    const sources = [caption(box), box.title, box.getAttribute("aria-label")];
    const outside = [];
    const candidates = outsideActivity('span,div,p,[title^="实际工时"],[aria-label^="实际工时"]');
    for (const el of root.querySelectorAll(candidates)) {
      const text = el.childElementCount < 3 && el.textContent.length < 32 && /^\s*实际(?:工时)?\s*[:：]?\s*\d/.test(el.textContent);
      const title = /^实际工时/.test(el.title);
      const label = /^实际工时/.test(el.getAttribute("aria-label"));
      if (!(text || title || label) || !belongs(el) || !visible(el) || el.querySelector(foreign)) continue;
      const target = box.contains(el) ? sources : outside;
      if (text) target.push(caption(el));
      if (title) target.push(el.title);
      if (label) target.push(el.getAttribute("aria-label"));
    }
    let inField = false;
    for (const [index, source] of sources.concat(outside).entries()) {
      const match = /^(?:实际(?:工时)?)?(\d+(?:\.\d+)?)(小时|h|分钟|min)(?:[+＋]?登记)?$/i.exec(compact(source || ""));
      if (!match) continue;
      const value = Math.round(Number(match[1]) * (/^(h|小时)$/i.test(match[2]) ? 60 : 1));
      if (!Number.isSafeInteger(value)) return null;
      if (index < sources.length) inField = true;
      totals.add(value);
    }
    if (inField && totals.size === 1) return [...totals][0];
    return null;
  }

  // Never return labels, identifiers, DOM fragments or page-provided errors.
  let ambiguity;
  function unique(candidates, field) {
    if (candidates.length > 1) {
      if (r.op === "read") ambiguity = { field, count: Math.min(candidates.length, 99) };
      throw "AMBIGUOUS";
    }
    return candidates[0];
  }

  // Built only from the two validated URL components. A field wrapper may
  // itself contain another item's control, even when the label is in scope.
  let foreign;
  function checkedBox(el) {
    if (el) check(!el.closest(foreign) && !el.querySelector(foreign + "," + activity + "," + detailWrapper), "CHANGED");
    return el;
  }
  const detailRoot = el => el.closest(panels + "," + itemSelector + "," + detailWrapper + ",article,main") || document.body;

  function findDetail() {
    // Resolve ownership before counting matches. The list behind a detail
    // and a related item inside it can both have their own type and status.
    const types = fieldCandidates(document.body, ["工作项类型","事项类型"], () => true);
    const exact = types.filter(el => el.closest(itemSelector) && !el.closest(foreign));
    const candidates = exact.length ? exact : types;
    const detail = unique([...new Set(candidates.map(detailRoot))], "DETAIL");
    const type = checkedBox(unique(candidates, "TYPE"));
    check(type && (isRequirement ? ["需求", "产品类需求"].includes(caption(type))
      : caption(type) === (isTask ? "任务" : "缺陷")), "NOT_FOUND");
    const owner = type.closest(itemSelector);
    const wrapper = type.closest(detailWrapper);
    const others = outer(all(document, panels).filter(p => !p.contains(type)));
    const belongs = el => el.closest(itemSelector) === owner && el.closest(detailWrapper) === wrapper
      && !el.closest(foreign) && !el.closest(activity) && !others.some(p => p.contains(el));
    return { detail, others, belongs, wrapper };
  }

  const workItemURL = /^https:\/\/devops\.aliyun\.com\/projex\/project\/[\w-]{1,128}\/(?:bug|task|req)\/[\w-]{1,128}$/;
  const category = typeof r.url === "string" && r.url.split("/").at(-2);
  const isTask = category === "task";
  const isRequirement = category === "req";
  const single = Object.hasOwn(r, "singleField") && r.singleField === true;
  const activeStatuses = isTask ? ["进行中", "处理中"] : ["处理中"];
  function otherItemLink(el) {
    const href = el.closest("a[href]")?.href;
    return typeof href === "string" && workItemURL.test(href) && href !== r.url;
  }

  function metadata(detail, belongs, wrapper) {
    const editor = 'input[type=text],input:not([type]),textarea,[contenteditable=true]';
    const explicit = '[aria-label="需求标题"],[aria-label="任务标题"],[aria-label="缺陷标题"],[aria-label="工作项标题"],textarea[placeholder*="标题"],input[placeholder*="工作项标题"]';
    const styled = '[class*="workitem-title" i],[class*="work-item-title" i],[class*="workitemTitle" i],[class*="workitem-subject" i]';
    const serial = '[aria-label="工作项编号"],[aria-label="缺陷编号"],[aria-label="需求编号"],[aria-label="任务编号"],[class*="workitem-number" i],[class*="workitem-serial" i],[class*="work-item-number" i]';
    const semantic = [explicit, editor, serial].join(",");
    const content = semantic + "," + styled;
    function elements(css) {
      const matches = [...detail.querySelectorAll(css)].filter(el => belongs(el) && visible(el) && !otherItemLink(el));
      return outer(matches).map(el => {
        // Ignore a separate related-item link. Never flatten one into a title.
        check(!all(el, "a[href]").some(otherItemLink), "CHANGED");
        return checkedBox(el);
      });
    }
    // A class substring also matches action bars and icons. A button can
    // itself be a title, so limit exclusions to known non-title controls.
    const isAction = el => el.matches("button,[role=button]") && !el.matches(content) && !el.querySelector(content)
      && /^(?:更多|更多操作|复制链接|复制编号|复制标题|编辑标题)?$/.test(caption(el));
    function decoration(el) {
      return /(?:work-?item-?title|workitem-subject)[-_]+(?:actions?|toolbar|icon)(?:$|[\s_-])/i.test(el.className)
        && !el.matches(semantic) && !el.querySelector(content)
        && [...el.childNodes].every(node => node.nodeType === Node.TEXT_NODE
          ? !node.textContent.trim() : node.nodeType === Node.ELEMENT_NODE && (isAction(node) || node.matches("svg,[role=img]")));
    }
    const numbers = elements(serial);
    const titles = elements(explicit + "," + styled).filter(el => !decoration(el));
    // Separate siblings can provide the serial, text and actions even
    // without whitespace. Unknown siblings must still participate.
    function displayTitle(el) {
      const extras = [...el.children].filter(node => numbers.includes(node) || isAction(node) || decoration(node));
      if (!extras.length) return plain(el);
      const parts = [...el.childNodes].filter(node => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim();
        return node.nodeType === Node.ELEMENT_NODE && !extras.includes(node);
      });
      if (parts.length !== 1) return plain(el);
      const part = parts[0];
      if (part.nodeType === Node.TEXT_NODE) return normalized(part.textContent);
      return belongs(part) && visible(part) ? caption(part) : plain(el);
    }
    const prefix = /^(#\d+|[A-Za-z0-9_-]+-\d+)\s+(.+)$/;
    const headings = elements('h1,[role=heading][aria-level="1"]');
    // Check a separate numbered heading against the detail title. Generic
    // page headings are a fallback only when there is no specific title.
    const sources = titles.length ? titles.concat(headings.filter(el => prefix.test(plain(el))
      && !titles.some(title => title.contains(el) || el.contains(title)))) : headings;
    // A sticky header can repeat the same text. Collapse only identical
    // metadata, never two editors or two independent detail containers.
    const inputs = sources.flatMap(el => el.matches(editor) ? [el] : all(el, editor).filter(belongs));
    const input = unique(inputs, "TITLE_INPUT");
    // The detail toolbar splits a serial across adjacent title-styled spans.
    // Require the complete visible text and a separate editor in this detail.
    function isToolbarNumber(el) {
      if (!el.closest('[class*="pageToolbar"]') || !el.matches(styled)
          || el.matches(semantic) || el.querySelector(semantic) || el.closest("a,button,[role=button]")) return false;
      const parts = all(el, 'span[class*="workItemTitle"]').filter(node => !node.children.length && caption(node));
      if (parts.length !== 2 || parts[0].parentElement !== parts[1].parentElement
          || !parts.every(belongs) || parts.map(caption).join("") !== caption(el)
          || !/^[A-Za-z0-9_-]+-\d+$/.test(caption(el))) return false;
      check(wrapper && input?.matches(explicit) && input.closest('[class*="workitemDetailContent"]'), "NOT_FOUND");
      return true;
    }
    const identifiers = numbers.filter(el => !input?.contains(el)).map(caption);
    const texts = [];
    for (const el of sources) {
      if (isToolbarNumber(el)) identifiers.push(caption(el));
      else if (!input || !el.contains(input)) texts.push(displayTitle(el));
    }
    // A heading may have a serial outside a nested editor. Inspect only
    // visible text before the editor, never its value or trailing controls.
    function collectBeforeEditor(heading) {
      if (heading === input) return;
      // Text node boundaries have no visual meaning. Keep inline fragments
      // together, but never join across controls or an already counted serial.
      let text = "";
      let previousBlock = heading;
      const excluded = [action, editor, serial].join(",");
      const walker = document.createTreeWalker(heading, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node && node !== input; node = walker.nextNode()) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.matches("br," + excluded) && visible(node)) text += " ";
          continue;
        }
        const parent = node.parentElement;
        if (!visible(parent)) continue;
        if (!belongs(parent) || parent.closest(excluded)) continue;
        let block = parent;
        while (block !== heading && getComputedStyle(block).display === "inline") block = block.parentElement;
        if (block !== previousBlock) text += " ";
        previousBlock = block;
        text += node.data;
      }
      for (const token of normalized(text).split(" ")) {
        if (/^(?:#\d+|[A-Za-z0-9_-]+-\d+)$/.test(token)) identifiers.push(token);
      }
    }
    const separateHeadings = [];
    for (const heading of headings) {
      if (input && heading.contains(input)) collectBeforeEditor(heading);
      else separateHeadings.push(plain(heading));
    }
    // With a separate serial, even a matching prefix is literal editor text.
    // Older layouts combine the number and title in the editor itself.
    const editorTitle = input && identifiers.length ? plain(input) : null;
    if (input && editorTitle === null) texts.push(plain(input));
    for (const text of [...texts, ...separateHeadings]) {
      const match = prefix.exec(text);
      if (match) identifiers.push(match[1]);
    }
    const number = unique([...new Set(identifiers)], "NUMBER") || "";
    const values = texts.map(text => text.replace(prefix, "$2"));
    if (editorTitle !== null) values.push(editorTitle);
    const title = unique([...new Set(values)], "TITLE");
    check(title && title.length <= 2000 && number.length <= 128, "NOT_FOUND");
    return { title, number };
  }

  function inspect() {
    const { detail, others, belongs, wrapper } = findDetail();
    const locate = (key, names) => checkedBox(unique(fieldCandidates(detail, names, belongs), key));
    const status = locate("STATUS", ["状态","工作项状态"]);
    check(status, "NOT_FOUND");
    const selected = status.matches("select") ? status : unique(all(status, "select").filter(belongs), "STATUS_CONTROL");
    const state = selected ? selected.selectedOptions[0]?.label.trim() : plain(status);
    check(state && state.length <= 128, "NOT_FOUND");
    const { title, number } = metadata(detail, belongs, wrapper);
    const plannedStart = locate("START", ["计划开始时间","计划开始日期","计划开始"]);
    const plannedFinish = locate("FINISH", ["计划完成时间","计划完成日期","计划完成","计划结束时间","计划结束日期"]);
    const start = dateValue(plannedStart), finish = dateValue(plannedFinish);
    const effort = locate("EFFORT", ["实际工时"]);
    const current = {
      title, number, status: state, plannedStart: start ?? null, plannedFinish: finish ?? null,
      effortMinutes: totalMinutes(effort, detail, belongs), stamp: String(performance.timeOrigin),
    };
    if (start === undefined || finish === undefined) current.blocked = "DATES";
    else if (!enabled(status) || (selected && !enabled(selected))
      || dateReadOnly(plannedStart) || dateReadOnly(plannedFinish)) current.blocked = "READ_ONLY";
    return { current, status, selected, plannedStart, plannedFinish, effort, others };
  }
  function onlyOrNone(nodes) {
    return nodes.length ? only(nodes) : null;
  }

  function ensureHit(el) {
    ready(checkedBox(el));
    const rect = el.getBoundingClientRect();
    if (rect.y < 0 || rect.bottom > innerHeight || rect.x < 0 || rect.right > innerWidth) {
      el.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
    }
    const live = el.getBoundingClientRect();
    check(live.width && live.height && el.contains(document.elementFromPoint(live.x + live.width / 2, live.y + live.height / 2)));
    check(location.href === r.url && el.isConnected, "CHANGED");
  }
  function click(el, submit = false) {
    ensureHit(el);
    const button = el.closest('button:not([type=button]),input[type=submit]');
    check(!button?.form || (submit && button.form.contains(button) && !button.hasAttribute("formaction")));
    el.click();
  }
  function set(el, value) {
    ensureHit(el);
    check(!el.readOnly && !el.hasAttribute("list") && !el.isContentEditable);
    const test = el.cloneNode(true);
    test.value = value;
    check(test.value === value && test.validity.valid);
    const proto = el.matches("select") ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (el.isConnected && el.value === value && location.href === r.url) el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function open(box, phase) {
    const controls = action + ',input[type=text],input:not([type])';
    const mouse = el => getComputedStyle(el).cursor === "pointer";
    const target = box.matches(controls) ? box : onlyOrNone(outer(all(box, controls)));
    const el = target || only(outer([box, ...all(box, 'div,span')].filter(node =>
      mouse(node) && caption(node) === caption(box))), "BLOCKED");
    check(!popup(box, phase === "dateOption" ? calendars : menus));
    click(el);
    return { next: phase };
  }
  function popup(box, selector) {
    const owner = box.matches("[aria-controls]") ? box : onlyOrNone(all(box, "[aria-controls]"));
    if (owner) {
      const id = owner.getAttribute("aria-controls");
      check(id && !/\s/.test(id));
      const linked = onlyOrNone(all(document, "#" + CSS.escape(id)));
      if (!linked) return null;
      check(!linked.closest(ignored) && !linked.contains(box) && (linked.matches(selector)
        || (selector === calendars && linked.matches("[role=grid]")) || all(linked, selector).length === 1));
      return linked;
    }
    return onlyOrNone(outer(popups(selector)));
  }
  function popups(selector) {
    return all(document, selector).filter(el => !el.closest(ignored + ',aside,[role=navigation]'));
  }
  function usableOption(el, option) {
    return enabled(option) && !option.closest("[hidden],[aria-hidden=true],optgroup:disabled")
      && option.value && [...el.options].filter(o => o.value === option.value).length === 1;
  }
  function nativeStatusValue(el, status) {
    check(!el.multiple && el.size <= 1, "STATUS_UNSUPPORTED");
    const option = only([...el.options].filter(o => o.label.trim() === status), "STATUS_UNSUPPORTED");
    check(usableOption(el, option), isTask && !single ? "STATUS_UNSUPPORTED" : "BLOCKED");
    return option.value;
  }
  // Resolve one trigger inside the already verified status field, never a
  // matching word in another work item, description or activity feed.
  function taskControls(box) {
    const controls = box.matches(action) ? [box] : all(box, action);
    if (controls.length) return controls;
    return outer([box, ...all(box, "div,span")].filter(el =>
      getComputedStyle(el).cursor === "pointer" && caption(el) === caption(box)));
  }
  function taskTrigger(ctx, controls) {
    if (controls.length !== 1) return;
    const trigger = controls[0];
    if (caption(trigger) !== ctx.current.status || !enabled(trigger)
      || trigger.closest('a[href],.next-disabled,[contenteditable=true]')
      || (trigger.matches('button:not([type=button])') && trigger.form)
      || all(trigger, 'a[href],button,input,[role=button]').length) return;
    return trigger;
  }
  function taskStart(ctx) {
    const el = ctx.selected;
    const current = ctx.current.status;
    if (!el) {
      const controls = taskControls(ctx.status);
      // A plain active label plus an existing start date needs no write.
      // Do not treat a disabled or ambiguous control as a plain label.
      if (!controls.length && r.op === "read" && ctx.current.plannedStart && activeStatuses.includes(current)
        && ctx.status.matches("span,div,td,dd")
        && !ctx.status.closest('a,.next-disabled')
        && !ctx.status.querySelector('a,input,select,textarea,[role],[aria-disabled],[aria-readonly],.next-disabled')) return current;
      const trigger = taskTrigger(ctx, controls);
      if (!trigger || (!r.phase && trigger.matches('[aria-expanded=true]'))) return;
      // A preview must not open a menu. This is the intended transition,
      // not proof that the entry exists; check it on the authorized edit.
      if (activeStatuses.includes(current)) return current;
      return current === "待处理" ? "处理中" : undefined;
    }
    if (el.multiple || el.size > 1) return;
    if (activeStatuses.includes(current)) return current;
    const choices = [...el.options].filter(o => activeStatuses.includes(o.label.trim()));
    if (choices.length === 1 && usableOption(el, choices[0])) return choices[0].label.trim();
  }

  function taskOption(ctx, trigger, menu, target) {
    check(!menu.closest(ignored + ',aside,[role=navigation]') && !menu.contains(trigger));
    check(!menu.closest(detailWrapper + ',' + itemSelector) || detailRoot(menu) === detailRoot(ctx.status), "CHANGED");
    // A detached, unlabelled popup may belong to another control. Only
    // accept it if the bound trigger expanded or it is a Yunxiao status menu.
    if (!ctx.status.contains(menu) && !trigger.hasAttribute("aria-controls")
      && !trigger.matches('[aria-expanded=true]')) {
      check(trigger.matches('.next-menu-btn[aria-haspopup=true]') && menu.querySelector(".projex-color-tag-workitemStatus"), "CHANGED");
    }
    const targets = target === "已完成" ? [target] : activeStatuses;
    const tag = item => onlyOrNone(all(item, ".projex-color-tag-workitemStatus")) || item;
    const label = item => caption(tag(item));
    const options = all(menu, '[role=option],[role=menuitem],.next-menu-item,.ant-select-item-option,li,button');
    const item = only(outer(options.filter(el => targets.includes(label(el)))), "STATUS_UNSUPPORTED");
    check(label(item) === target, "STATUS_UNSUPPORTED");
    checkedBox(item);
    check(!item.closest('.next-disabled,.next-menu-item-disabled,' + ignored)
      && !item.querySelector('button,a[href],input,[role=button],[role=option],[role=menuitem]'));
    check(!item.closest("button:not([type=button])")?.form && !tag(item).closest(".next-disabled"));
    ready(tag(item));
    ensureHit(item);
    return item;
  }

  const taskMenu = Symbol.for("todo-list.yunxiao.taskMenu");
  function taskMenuStep(ctx, target) {
    const trigger = taskTrigger(ctx, taskControls(ctx.status));
    check(trigger, "STATUS_UNSUPPORTED");
    const checking = r.op === "date";
    const phase = checking ? "checkStatus" : "statusOption";
    const key = JSON.stringify([phase, target, r.field, r.date, ctx.current]);
    if (!r.phase) {
      check(!popup(ctx.status, menus));
      click(trigger);
      trigger[taskMenu] = key;
      return { next:phase };
    }
    if (checking && r.phase === "dateReady") {
      check(trigger[taskMenu] === "closed:" + key, "CHANGED");
      if (trigger.matches('[aria-expanded=true]') || popups(menus).length) return { wait:true };
      delete trigger[taskMenu];
      return;
    }
    check(r.phase === phase && trigger[taskMenu] === key, "CHANGED");
    ready(trigger);
    check(!trigger.matches('[aria-expanded=false]'), "CHANGED");
    const menu = popup(ctx.status, menus);
    if (!menu) return { wait:true };
    const item = taskOption(ctx, trigger, menu, target);
    delete trigger[taskMenu];
    if (!checking) {
      click(item);
      return { sent:true };
    }
    // Before changing a date, verify the subsequent transition without
    // selecting it. Re-open and recheck the live options at status commit.
    click(trigger);
    trigger[taskMenu] = "closed:" + key;
    return { next:"dateReady" };
  }
  const pendingStatus = Symbol.for("todo-list.yunxiao.pendingStatus");
  function singleStatusMenu(box) {
    const selector = '.next-menu-btn[aria-haspopup=true]';
    const trigger = box.matches(selector) ? box : onlyOrNone(all(box, selector));
    if (!r.phase) {
      check(trigger && !trigger.matches('[aria-expanded=true],.next-disabled'), "STATUS_UNSUPPORTED");
      check(!popup(box, menus));
      click(trigger);
      trigger[pendingStatus] = r.status;
      return { next: "statusOption" };
    }
    check(r.phase === "statusOption" && trigger?.[pendingStatus] === r.status, "CHANGED");
    ready(trigger);
    check(!trigger.matches('.next-disabled,[aria-expanded=false]'));
    const panel = popup(box, menus);
    if (!panel) return { wait: true };
    const menu = panel.matches(".next-menu") ? panel : only(all(panel, ".next-menu"), "STATUS_UNSUPPORTED");
    check(!menu.closest(ignored + ',aside,[role=navigation]') && !menu.querySelector(".next-menu"));
    check(!menu.closest(detailWrapper + ',' + itemSelector) || detailRoot(menu) === detailRoot(box), "CHANGED");
    const items = all(menu, 'li.next-menu-item[role=option]').filter(item => {
      const tag = onlyOrNone(all(item, ".projex-color-tag-workitemStatus"));
      return tag && caption(tag) === r.status;
    });
    const item = only(items, "STATUS_UNSUPPORTED");
    check(!item.closest(".next-disabled,.next-menu-item-disabled") && !item.querySelector('button,a[href],input,[role=option],[role=menuitem]'));
    const button = onlyOrNone([...item.querySelectorAll('[role=button]')]);
    if (button) {
      // Product requirements render the status tag as the sole button in
      // its list item. Never delegate to another nested control.
      check(isRequirement && trigger.matches('[aria-expanded=true]') && menu.matches('[role=listbox]')
        && button.matches('.projex-color-tag-workitemStatus[aria-disabled=false]')
        && !button.closest('.next-disabled,[aria-disabled=true]') && caption(item) === r.status
        && caption(button) === r.status && !button.hasAttribute('aria-haspopup'));
      ready(item);
    }
    delete trigger[pendingStatus];
    click(button || item);
    return { sent: true };
  }
  function statusChange(ctx) {
    const active = activeStatuses.includes(ctx.current.status);
    if (single) {
      check(typeof r.status === "string" && r.status && r.status === normalized(r.status)
        && [...r.status].length <= 128 && r.status !== ctx.current.status, "INVALID");
      if (!ctx.selected) return singleStatusMenu(ctx.status);
    } else {
      check(ctx.current.status !== "已完成" && (active ? r.status === "已完成" : activeStatuses.includes(r.status)), "INVALID");
    }
    if (ctx.selected) {
      check(!r.phase, "STATUS_UNSUPPORTED");
      set(ctx.selected, nativeStatusValue(ctx.selected, r.status));
    } else {
      if (isTask) return taskMenuStep(ctx, r.status);
      if (!r.phase) return open(ctx.status, "statusOption");
      check(r.phase === "statusOption", "INVALID");
      const menu = popup(ctx.status, menus);
      if (!menu) return { wait: true };
      const options = all(menu, '[role=option],[role=menuitem],.ant-select-item-option,.next-menu-item,li,button,[class*=option],[class*=menu-item]')
        .filter(el => caption(el) === r.status);
      click(only(outer(options), "STATUS_UNSUPPORTED"));
    }
    return { sent: true };
  }

  function nativeDate(box) {
    return box.matches('input[type=date]') ? box : onlyOrNone(all(box, 'input[type=date]'));
  }
  function dateReadOnly(box) {
    const input = nativeDate(box);
    return !enabled(box) || (input && (input.readOnly || !enabled(input)));
  }
  function dateChange(ctx) {
    check(["plannedStart","plannedFinish"].includes(r.field) && typeof r.date === "string"
      && iso(r.date) === r.date && ctx.current[r.field] !== r.date, "INVALID");
    if (r.field === "plannedStart") {
      check(single || ctx.current.plannedStart === null, "INVALID");
      check(ctx.current.plannedFinish === null || r.date <= ctx.current.plannedFinish, "INVALID");
    } else {
      check(single || (activeStatuses.includes(ctx.current.status) && ctx.current.plannedStart), "INVALID");
      check(ctx.current.plannedStart === null || ctx.current.plannedStart <= r.date, "INVALID");
    }
    // A native select exposes its workflow before we change the first field.
    if (r.requiredStatus && ctx.selected) nativeStatusValue(ctx.selected, r.requiredStatus);
    const transition = r.field === "plannedFinish" || !activeStatuses.includes(ctx.current.status);
    if (isTask && !single && !ctx.selected && transition && r.phase !== "dateOption") {
      check(r.requiredStatus, "STATUS_UNSUPPORTED");
      const step = taskMenuStep(ctx, r.requiredStatus);
      if (step) return step;
    } else {
      check(r.phase !== "dateReady", "CHANGED");
    }
    const box = ctx[r.field];
    if (!r.phase || r.phase === "dateReady") {
      const native = nativeDate(box);
      if (!native && isRequirement) {
        const trigger = onlyOrNone(all(box, '.next-date-picker .next-date-picker-trigger[aria-haspopup=true]'));
        if (trigger) {
          check(trigger.matches('[aria-expanded=false]') && !popup(box, calendars));
          click(trigger);
          return { next:"dateOption" };
        }
      }
      if (!native) return open(box, "dateOption");
      set(native, r.date);
    } else {
      check(r.phase === "dateOption", "INVALID");
      const picker = popup(box, calendars);
      if (!picker) return { wait: true };
      const [year, month, day] = r.date.split("-").map(Number);
      const headers = all(picker, '[role=heading],.ant-picker-header-view,.ant-calendar-header,.next-calendar-header,[class*=month-title]');
      const monthLabel = headers.length === 1 && compact(caption(headers[0])) === year + "年" + month + "月";
      const cells = outer(all(picker, 'td,[role=gridcell],button,[data-date],.ant-calendar-date,.next-calendar-cell'));
      const cell = only(cells.filter(el => {
        // A numbered day can appear in adjacent months. A full date on
        // either the cell or its button takes precedence over the heading.
        const nodes = [el, ...all(el, '[title],[aria-label],[data-date]')];
        const dates = nodes.flatMap(n => [n.title,n.getAttribute("aria-label"),n.getAttribute("data-date")])
          .filter(Boolean).map(iso).filter(Boolean);
        if (dates.length) return dates.every(d => d === r.date);
        return monthLabel && Number(caption(el)) === day && !/prev|next-month|outside|other-month/.test(el.className);
      }), "DATE_UNSUPPORTED");
      check(enabled(cell));
      const dayLabel = isRequirement && cell.matches("td.next-calendar-cell") && onlyOrNone(all(cell,":scope > .next-calendar-date"));
      click(onlyOrNone(all(cell, 'button,[role=button]')) || dayLabel || cell);
    }
    return { sent: true };
  }

  // The host only carries the phase between calls. Keep the default on the
  // amount input so replacing the form invalidates it without exporting names.
  const effortDefault = Symbol.for("todo-list.yunxiao.effortDefault");
  function memberDefault(member) {
    if (!member) return null;
    // A selector can keep the actual selection in a hidden input while
    // showing the same label for different people.
    const controls = [member, ...member.querySelectorAll('input,select,[role=combobox],[aria-checked],[aria-selected],[data-value],[data-user-id]')];
    const choices = controls.filter(el => el.matches('input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]'));
    const checked = el => el.matches("input") ? el.checked : el.getAttribute("aria-checked") === "true";
    check(!choices.length || choices.filter(checked).length === 1, "EFFORT_UNSUPPORTED");
    const values = controls.map(el => {
      if (el.matches("select")) check(!el.multiple && el.value.trim(), "EFFORT_UNSUPPORTED");
      const value = el.matches("input,select") ? el.value : el.getAttribute("value");
      return { value, checked: checked(el), ariaSelected: el.getAttribute("aria-selected"),
        selected: el.selectedIndex, label: el.getAttribute("aria-valuetext"),
        active: el.getAttribute("aria-activedescendant"), data: el.dataset.value, user: el.dataset.userId };
    });
    const text = caption(member);
    check(text || values.some(({value, label}) => value?.trim() || label?.trim()), "EFFORT_UNSUPPORTED");
    return JSON.stringify([text, values]);
  }

  function effortChange(ctx) {
    const minutes = r.minutes;
    check(ctx.effort && ctx.current.effortMinutes !== null
      && (single || (ctx.current.status === "已完成" && ctx.current.plannedFinish === r.date))
      && Number.isSafeInteger(minutes) && minutes > 0 && typeof r.date === "string"
      && iso(r.date) === r.date, "EFFORT_UNSUPPORTED");
    if (!r.phase) {
      const buttons = [ctx.effort, ...all(ctx.effort, action + ",a,span,div")];
      const register = only(outer(buttons.filter(el => /^[+＋]?登记(?:工时)?$/.test(compact(caption(el)))
        && (el.matches(action) || getComputedStyle(el).cursor === "pointer"))), "EFFORT_UNSUPPORTED");
      click(register);
      return { next: "effortForm" };
    }
    check(["effortForm","effortSubmit"].includes(r.phase), "INVALID");
    if (!ctx.others.length) return { wait: true };
    const dialog = checkedBox(only(ctx.others));
    const named = dialog.getAttribute("aria-label") || all(dialog, 'h1,h2,h3,h4,[role=heading],.ant-modal-title,.next-dialog-header').map(caption).join("");
    check(/^(?:登记(?:实际)?工时|实际工时登记|工时登记)$/.test(named), "EFFORT_UNSUPPORTED");
    const date = field(dialog, ["日期","登记日期","工作日期","工时日期"]);
    const day = dateValue(date);
    const changeDay = single && r.phase === "effortForm" && day !== undefined && day !== r.date;
    check(changeDay || day === r.date, "EFFORT_UNSUPPORTED");
    const member = field(dialog, ["登记人","成员","工时归属","登记成员","工时登记人"]);
    const amount = field(dialog, ["工时","实际工时","登记工时","工时(小时)","工时（小时）","工时(分钟)","工时（分钟）"]);
    check(amount, "EFFORT_UNSUPPORTED");
    const input = amount.matches("input") ? amount : only(all(amount, "input"), "EFFORT_UNSUPPORTED");
    check(["text","number"].includes(input.type) && !input.readOnly, "EFFORT_UNSUPPORTED");
    const unit = compact([caption(input.parentElement), caption(amount), input.placeholder, input.getAttribute("aria-label"),
      ...[...input.labels].filter(visible).map(caption)].join(" "));
    const hours = /小时|h\b/i.test(unit), mins = /分钟|min\b/i.test(unit);
    check(hours !== mins, "EFFORT_UNSUPPORTED");
    const value = hours ? Number((minutes / 60).toFixed(2)) : minutes;
    check(Math.round(value * (hours ? 60 : 1)) === minutes, "EFFORT_UNSUPPORTED");
    const submit = only(all(dialog, 'button,[role=button]').filter(el => /^(确定|保存|登记|确认|登记工时)$/.test(compact(caption(el)))), "EFFORT_UNSUPPORTED");
    check(!all(dialog, "textarea,[contenteditable=true]").some(el => plain(el)));
    check(all(dialog, "input,select,[role=combobox]").every(el => el === input || el.contains(input)
      || el.contains(date) || date.contains(el) || member?.contains(el)), "EFFORT_UNSUPPORTED");
    check(!member?.contains(input) && !member?.contains(submit), "EFFORT_UNSUPPORTED");
    const currentMember = memberDefault(member);
    if (r.phase === "effortForm") {
      check(input.value.trim() === "" || input.value === "0", "BLOCKED");
      if (changeDay) {
        const calendar = nativeDate(date);
        check(calendar && !member?.contains(calendar) && !date.contains(input), "EFFORT_UNSUPPORTED");
        set(calendar, r.date);
        check(dateValue(date) === r.date && memberDefault(member) === currentMember
          && (input.value.trim() === "" || input.value === "0"), "CHANGED");
      }
      set(input, String(value));
      input[effortDefault] = currentMember;
      return { next: "effortSubmit" };
    }
    check(input[effortDefault] === currentMember && Number(input.value) === value && input.validity.valid, "CHANGED");
    check(enabled(input));
    click(submit, true);
    delete input[effortDefault];
    return { sent: true };
  }

  function run() {
    check(window === window.top && location.href === r.url && workItemURL.test(r.url), "CHANGED");
    check(!isRequirement || (!r.preview && (r.op === "read" || single)), "INVALID");
    const [project, , item] = r.url.split("/").slice(-3);
    foreign = `[data-workitem-id]:not([data-workitem-id="${item}"]),`
      + `[data-work-item-id]:not([data-work-item-id="${item}"]),`
      + `[data-project-id]:not([data-project-id="${project}"])`;
    if (document.readyState === "loading" || !document.body) return { wait: true };
    checkLogin();
    const ctx = inspect();
    if (noteTarget) {
      const { detail, belongs, wrapper } = findDetail();
      check(wrapper && wrapper.contains(noteTarget) && detail.contains(noteTarget) && belongs(noteTarget)
        && !noteTarget.querySelector(foreign + ',' + detailWrapper) && !otherItemLink(noteTarget), 'CHANGED');
    }
    if (r.op === "read") {
      if (ctx.others.length) ctx.current.blocked = "BLOCKED";
      if (r.preview && isTask && !ctx.current.blocked && ctx.current.status !== "已完成") {
        const start = taskStart(ctx);
        if (ctx.current.status === "已取消") ctx.current.blocked = "TASK_CANCELLED";
        else if (start) ctx.current.taskStart = start;
        else ctx.current.blocked = "TASK_STATUS";
      }
      return ctx.current;
    }
    check(r.expected && !r.expected.blocked && !ctx.current.blocked
      && Object.keys(ctx.current).every(k => ctx.current[k] === r.expected[k]), "CHANGED");
    if (r.op !== "effort" || !r.phase) check(!ctx.others.length);
    if (!r.phase) check(!popups(menus + "," + calendars).length);
    // The control may have changed since the host's last read, even if the
    // displayed status is identical. Check again before any interaction.
    if (!single && isTask && (r.op === "date" || r.op === "status")) {
      const start = taskStart(ctx);
      const target = activeStatuses.includes(ctx.current.status) ? "已完成" : start;
      check(start && (!r.requiredStatus || r.requiredStatus === target)
        && (r.op !== "status" || r.status === target), "STATUS_UNSUPPORTED");
    }
    if (r.op === "status") return statusChange(ctx);
    if (r.op === "date") return dateChange(ctx);
    if (r.op === "effort") return effortChange(ctx);
    throw "INVALID";
  }

  try {
    return JSON.stringify(run());
  } catch (code) {
    if (code === "AMBIGUOUS" && ambiguity) return JSON.stringify({ error: code, ...ambiguity });
    const safe = ["AMBIGUOUS","LOGIN_REQUIRED","NOT_FOUND","CHANGED","BLOCKED","INVALID",
      "STATUS_UNSUPPORTED","DATE_UNSUPPORTED","EFFORT_UNSUPPORTED"];
    return JSON.stringify({ error: safe.includes(code) ? code : "UNAVAILABLE" });
  }
}
