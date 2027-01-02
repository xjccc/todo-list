(payload) => {
  const require = (ok, code = "UNSUPPORTED") => { if (!ok) throw code; };
  const byteLength = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const maxBytes = 256 * 1024;
  const receipt = Symbol.for("todo.feishu.document.append");
  const bodies = '[data-document-body=""],[data-document-body="true"],[data-docx-body=""],[data-docx-body="true"],'
    + '.page-block-children,.docx-page-block,[data-block-type="page"]';
  const auxiliary = /comment|annotat|reply|canvas|批注|评论|回复|画布/i;
  const unsafe = /search|title|toolbar|(?<!edi)table|grid|virtual|spacer|skeleton|loading|placeholder|搜索|标题|表格/i;
  const invalid = /[\p{Cc}\p{Cs}\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u;
  const single = nodes => {
    require(nodes.length === 1, nodes.length ? "AMBIGUOUS" : "NOT_FOUND");
    return nodes[0];
  };
  const textNode = node => node.nodeType === Node.TEXT_NODE;
  const placeholder = el => el.childNodes.length === 1 && el.firstChild.nodeName === "BR";
  const attributes = el => [...el.attributes].map(a => [a.name, a.value]);

  function checkElement(el) {
    require(!el.matches('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"],[aria-expanded="false"],'
      + '[aria-setsize],[aria-posinset],[aria-rowcount],[aria-rowindex],[data-index],[data-has-more],[data-total-count],[data-total],[data-lazy],'
      + '[aria-labelledby],[aria-controls],[aria-haspopup],[aria-owns],[popover]') && !el.shadowRoot);
    require(!el.matches('[disabled],[readonly],[aria-disabled="true"],[aria-readonly="true"],[contenteditable="false"]'), "UNWRITABLE");
    require(el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true }));
    for (const [name, value] of attributes(el)) {
      if (name.startsWith("data-")) require(!unsafe.test(name));
      if (/^(id|class|role|name|aria-label|data-.+)$/.test(name)) require(!unsafe.test(value));
    }
    const style = getComputedStyle(el);
    require(parseFloat(style.fontSize) > 0 && style.userSelect !== "none");
    require(style.contentVisibility === "visible" && style.transform === "none" && !["absolute", "fixed"].includes(style.position));
  }

  function checkPage(root) {
    // A separate annotation editor or canvas can coexist with a plausible
    // document body. Inspect UI labels, never the words in the document itself.
    require(!document.querySelector("canvas"));
    for (const el of document.querySelectorAll("html,body,body *")) {
      for (const name of el.getAttributeNames()) {
        if (name.startsWith("data-")) require(!auxiliary.test(name));
        if (/^(id|class|role|name|title|placeholder|aria-label|aria-placeholder|data-.+)$/.test(name)) {
          require(!auxiliary.test(el.getAttribute(name)));
        }
      }
      if (!root.contains(el) && !el.contains(root) && el.matches('aside,button,label,[contenteditable],[role="textbox"],[role="button"]')) {
        require(!auxiliary.test(el.textContent));
      }
    }
  }

  function snapshot() {
    require(location.href === payload.url, "CHANGED");
    const title = document.title;
    require(title && title.trim() === title && [...title].length <= 240 && !invalid.test(title), "NOT_FOUND");
    // An arbitrary editable, even the only one on the page, can be a comment.
    const root = single(document.querySelectorAll(bodies));
    require(root.matches("main,article,div,section") && !root.parentElement.isContentEditable);
    checkPage(root);
    const path = [];
    for (let el = root; el; el = el.parentElement) {
      require(el.matches("html,body,div,section,article,main") && (!el.hasAttribute("role") || el.matches('[role="main"],[role="document"],[role="article"]')));
      checkElement(el);
      path.push([el.tagName, el.id, el.getAttribute("data-block-id"), el.getAttribute("data-revision"),
        Array.prototype.indexOf.call(el.parentNode.children, el)]);
    }
    require(root.childNodes.length <= 5000 && root.textContent.length <= maxBytes);
    const binding = JSON.stringify([payload.url, performance.timeOrigin, title, payload.heading, path, attributes(root)]);
    // HTML alone loses empty nodes and boundaries between adjacent text nodes.
    const content = root.isContentEditable ? root.innerHTML
      : [...root.childNodes].map(node => textNode(node) ? node.data : [node.outerHTML]);
    const stamp = JSON.stringify([binding, content]);
    const result = { title, stamp };
    const bytes = byteLength(result);
    require(bytes <= maxBytes);
    return { root, binding, result, bytes };
  }

  // Only a flat sequence of top-level paragraphs and headings has a known
  // section boundary. A lone text node is also a valid native editor body.
  function blocksOf(root) {
    if (!root.childNodes.length || placeholder(root)) return [];
    const blocks = [];
    for (const el of root.childNodes) {
      if (textNode(el)) {
        if (!el.data.trim() && root.childElementCount) continue;
        require(root.isContentEditable && el === root.firstChild && el.data.trim());
        blocks.push({ el, level: 0, html: el.data });
        continue;
      }
      require(el instanceof HTMLElement && el.matches("p,div,h1,h2,h3,h4,h5,h6"));
      checkElement(el);
      require(getComputedStyle(el).display === "block" && (!el.childElementCount || placeholder(el)));
      const nativeLevel = el.matches("h1,h2,h3,h4,h5,h6") ? Number(el.tagName[1]) : 0;
      const role = el.getAttribute("role");
      require(role === null || role === "heading" || (!nativeLevel && role === "paragraph"));
      const level = Number(el.getAttribute("aria-level") ?? nativeLevel);
      require(level === nativeLevel || (!nativeLevel && role === "heading"));
      const type = el.getAttribute("data-block-type");
      if (level || role === "heading") {
        require(Number.isInteger(level) && level >= 1 && level <= 9 && el.textContent.trim()
          && el.innerText === el.textContent && (!type || type === "heading" + level));
      } else require(!type || type === "text" || type === "paragraph");
      blocks.push({ el, level, html: el.outerHTML });
    }
    require(blocks.length && blocks.length <= 2400);
    return blocks;
  }

  function sectionEnd(blocks) {
    if (!payload.heading) return blocks.length;
    const start = single(blocks.filter(b => b.level && b.el.textContent === payload.heading));
    const index = blocks.indexOf(start);
    const next = blocks.findIndex((b, i) => i > index && b.level && b.level <= start.level);
    return next < 0 ? blocks.length : next;
  }

  function siblingValue(node, host) {
    if (node === host) return JSON.stringify(attributes(host));
    return textNode(node) ? node.data : node.outerHTML;
  }

  function locate() {
    const state = snapshot();
    const { root } = state;
    // Reserve readback space for 2,000 escaped characters and up to 50
    // paragraphs. Chromium can copy attributes when it splits a paragraph.
    require(state.bytes <= maxBytes - 32 * 1024 && root.childNodes.length <= 4950);
    const blocks = blocksOf(root);
    require(blocks.length <= 2350);
    const end = sectionEnd(blocks);
    const last = blocks[end - 1]?.el ?? root;
    const host = root.isContentEditable ? root : last;
    require(host.isContentEditable && host.hasAttribute("contenteditable"), "UNWRITABLE");
    const blank = !last.textContent;
    const target = textNode(last) ? host : last;
    require(target.isContentEditable && getComputedStyle(target).webkitUserModify !== "read-only", "UNWRITABLE");
    const rect = target.getBoundingClientRect();
    require(rect.width > 0 && rect.height > 0);
    if (placeholder(target)) {
      const br = target.firstChild;
      require(!br.attributes.length && br.isContentEditable && br.getBoundingClientRect().height > 0);
      checkElement(br);
    }
    if (host !== root) {
      require(root.querySelectorAll("[contenteditable]").length === 1, "AMBIGUOUS");
      // Independent editors are safe only for a truly empty paragraph.
      require(last.matches('p,div[data-block-type="text"],div[data-block-type="paragraph"]') && blank
        && (!last.childNodes.length || placeholder(last)), "UNWRITABLE");
    } else {
      require(!root.querySelector("[contenteditable]"), "AMBIGUOUS");
      if (last !== root && !textNode(last)) {
        // A bare empty inherited <p> can normalize into the NEXT heading.
        // Splitting a block with application IDs would duplicate those IDs.
        require(blank ? placeholder(last) : last.textContent.trim() && last.innerText === last.textContent);
        require(byteLength(JSON.stringify(attributes(last))) <= 320);
        require(!last.hasAttribute("data-block-id") && !last.id && !last.hasAttribute("role") && !last.hasAttribute("aria-level"));
      }
    }
    if (root.hasAttribute("data-block-count")) require(host !== root && root.dataset.blockCount === String(blocks.length));
    require(typeof document.execCommand === "function" && document.queryCommandSupported("insertText"), "UNWRITABLE");
    // Section discovery ignores formatting whitespace. The independent editor
    // must preserve every sibling, including whitespace and empty text nodes.
    const siblings = host === root ? null : [...root.childNodes].map(node => ({
      node, value: siblingValue(node, host),
    }));
    return { ...state, blocks, end, host, last, blank, siblings };
  }

  function nativeLines(host) {
    checkElement(host);
    if (host.tagName === "P") {
      require([...host.childNodes].every(n => textNode(n) || n.nodeName === "BR"));
      const value = [...host.childNodes].map(n => textNode(n) ? n.data : "\n").join("");
      return value.replace(/\n$/, ""); // Chromium's trailing caret placeholder
    }
    return [...host.childNodes].map(n => {
      if (textNode(n)) return n.data;
      checkElement(n);
      require(n.matches("div,p,br") && (!n.childElementCount || placeholder(n)));
      return n.textContent;
    }).join("\n");
  }

  function addedText(target) {
    return Array.isArray(target) ? target.map(node => node.textContent).join("\n") : nativeLines(target);
  }

  function matchesText(target, text) {
    const added = addedText(target);
    // Rich contenteditable uses NBSP for a space at a line boundary.
    return added === text || (!text.includes("\u00a0") && added.replaceAll("\u00a0", " ") === text);
  }

  function checkAppend(before, text) {
    const { host, root, last, blocks, end, blank } = before;
    const after = snapshot();
    require(after.root === root && after.binding === before.binding && after.result.stamp !== before.result.stamp);
    let target = host;
    if (host !== root || last === root) {
      require(host.isConnected && (host === root || host.parentElement === root));
      if (host !== root) {
        const nodes = root.childNodes;
        require(nodes.length === before.siblings.length && before.siblings.every(({ node, value }, i) =>
          nodes[i] === node && siblingValue(node, host) === value));
      }
    } else {
      const current = blocksOf(root);
      const start = blank ? end - 1 : end;
      const stop = sectionEnd(current);
      const inserted = current.slice(start, stop);
      require(inserted.length && inserted.every(b => !b.level && b.el.nodeType === Node.ELEMENT_NODE));
      const old = [...current.slice(0, start), ...current.slice(stop)];
      const original = blocks.filter(b => !blank || b.el !== last);
      require(old.length === original.length && old.every((b, i) => b.el === original[i].el && b.html === original[i].html));
      target = inserted.map(b => b.el);
    }
    require(matchesText(target, text));
    return target;
  }

  // Keep the proof on the exact editor, without publishing a copy of the
  // document. Any subsequent mutation invalidates the checked native edit,
  // including changes that serialize to identical HTML.
  function remember(root, binding, target) {
    const nodes = [...root.childNodes];
    const expires = performance.now() + 30000;
    const observer = new MutationObserver(discard);
    const timer = setTimeout(discard, 30000);
    function discard() {
      clearTimeout(timer);
      observer.disconnect();
      if (root[receipt] === consume) delete root[receipt];
    }
    function consume(current, currentBinding, value) {
      const unchanged = root[receipt] === consume && !observer.takeRecords().length;
      discard();
      return unchanged && performance.now() <= expires && current === root
        && currentBinding === binding && nodes.length === root.childNodes.length
        && nodes.every((node, i) => node === root.childNodes[i]) && matchesText(target, value);
    }
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
    root[receipt] = consume;
  }

  function write(before, text) {
    const { host, last, blank, result } = before;
    host.focus({ preventScroll: true });
    const check = () => {
      const live = locate();
      require(document.activeElement === host && live.host === host && live.last === last && live.result.stamp === result.stamp, "CHANGED");
    };
    check();
    const selection = getSelection();
    const offset = blank ? 0 : textNode(last) ? last.length : last.childNodes.length;
    selection.collapse(last, offset);
    check();
    require(selection.isCollapsed && selection.anchorNode === last && selection.anchorOffset === offset, "CHANGED");
    let input = false;
    const observe = event => { if (event.isTrusted && event.target === host) input = true; };
    host.addEventListener("input", observe, true);
    try {
      require(document.execCommand("insertText", false, (blank ? "" : "\n") + text) && input);
      const target = checkAppend(before, text);
      remember(before.root, before.binding, target);
      return { sent: true };
    } catch {
      // Once dispatched, never retry or imply that nothing was written.
      throw "UNKNOWN";
    } finally {
      host.removeEventListener("input", observe, true);
    }
  }

  function run() {
    const { url, heading, expected, text, verify } = payload;
    require(window === top && url === location.href, "CHANGED");
    require(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.feishu\.cn\/(wiki|docx)\/[a-zA-Z0-9_-]{1,128}$/.test(url));
    require(typeof heading === "string" && heading.trim() === heading && [...heading].length <= 80
      && !invalid.test(heading) && !heading.includes("{{") && !heading.includes("}}"));
    const keys = Object.keys(payload).sort().join(",");
    if (keys === "heading,url") return locate().result;
    if (keys === "heading,url,verify") {
      const live = snapshot();
      const consume = live.root[receipt];
      require(typeof consume === "function" && typeof verify === "string"
        && consume(live.root, live.binding, verify.replaceAll("\r\n", "\n")) === true, "UNKNOWN");
      return { verified: true };
    }
    require(keys === "expected,heading,text,url" && typeof expected === "string", "CHANGED");
    require(typeof text === "string" && text.trim() && [...text].length <= 2000, "UNWRITABLE");
    const value = text.replaceAll("\r\n", "\n");
    require(value.split("\n").length <= 50 && !invalid.test(value.replaceAll("\n", "")), "UNWRITABLE");
    const before = locate();
    before.root[receipt]?.(); // A second attempt supersedes any previous proof.
    require(before.result.stamp === expected, "CHANGED");
    return write(before, value);
  }
  try {
    return JSON.stringify(run());
  } catch (code) {
    const errors = ["NOT_FOUND", "AMBIGUOUS", "UNWRITABLE", "CHANGED", "UNSUPPORTED", "UNKNOWN"];
    return JSON.stringify({ error: errors.includes(code) ? code : "UNKNOWN" });
  }
}
