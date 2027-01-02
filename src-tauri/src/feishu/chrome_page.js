(payload) => {
  // This expression runs synchronously in the selected tab. The host passes
  // data only. Only an approved grid paste may select a cell.
  const fail = code => { throw code; };
  const require = (ok, code = "UNAVAILABLE") => { if (!ok) fail(code); };
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]')
    && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const disabled = el => el.matches(":disabled") || !!el.closest('[aria-disabled="true"],[aria-readonly="true"]');
  const blockHeadings = Array.from({ length: 9 }, (_, i) => '[data-block-type="heading' + (i + 1) + '"]').join(",");
  const headings = 'h1,h2,h3,h4,h5,h6,[role="heading"],' + blockHeadings;
  const level = el => Number(el.dataset.blockType?.match(/^heading([1-9])$/)?.[1]
    || el.getAttribute("aria-level") || el.tagName.slice(1)) || 2;
  const caption = el => el.innerText.trim();
  // Only titles have editor padding. Preserve interior characters and all cell data.
  const unpad = text => text.replace(/^[\s\u200b]+|[\s\u200b]+$/gu, "");
  const headingText = el => unpad(el.innerText);
  // Feishu can prefix the page name with an invisible watermark. Keep the
  // literal document.title in binding() and in the live write guard.
  function pageTitle() {
    const raw = document.title;
    return document.querySelectorAll(".page-block-children").length === 1
      ? raw.replace(/^\p{Default_Ignorable_Code_Point}+/u, "") : raw;
  }
  const unique = (nodes, missing = "NOT_FOUND") => {
    require(nodes.length === 1, nodes.length ? "AMBIGUOUS" : missing);
    return nodes[0];
  };
  const identity = el => [el.tagName, el.id, el.getAttribute("data-block-id"), el.getAttribute("name")];
  function path(el) {
    const parts = [];
    for (; el.parentElement; el = el.parentElement) {
      parts.push([identity(el), Array.prototype.indexOf.call(el.parentElement.children, el)]);
    }
    return parts;
  }

  function seekHeading(root, heading, loaded) {
    const entries = [...document.querySelectorAll("a.catalogue__item-title .text")]
      .filter(el => !root.contains(el) && visible(el) && headingText(el) === heading);
    const canSeek = !loaded && payload.catalogue === "seek" && document.visibilityState === "visible";
    if (!entries.length) {
      // Virtual lists only mount nearby links. Advance one overlapping viewport
      // per preview poll, wrapping at the bottom when the user started mid-list.
      if (!canSeek) return;
      const lists = [...document.querySelectorAll(".catalogue__scroller")]
        .filter(el => visible(el) && !root.contains(el) && !el.contains(root));
      if (!lists.length) return;
      const list = unique(lists);
      const end = list.scrollHeight - list.clientHeight;
      if (list.clientHeight && end > 1 && list.querySelector("li.fixed-size-list-placeholder")) {
        const step = Math.max(1, Math.floor(list.clientHeight * 0.75));
        list.scrollTo({ top: list.scrollTop >= end - 1 ? 0 : Math.min(end, list.scrollTop + step), behavior: "instant" });
      }
      return;
    }
    const anchor = unique(entries).closest("a.catalogue__item-title");
    if (!canSeek) return;
    require(visible(anchor) && !disabled(anchor) && !anchor.isContentEditable
      && !anchor.matches("[download],[ping],[onclick],[attributionsrc]")
      && !document.querySelector("base[target]") && ["", "_self"].includes(anchor.target)
      && anchor.getAttribute("href")?.trim() && anchor.href.split("#")[0] === location.href, "NOT_FOUND");
    // Allow the app's click handler to load the section, preserving the pinned URL.
    anchor.addEventListener("click", event => event.preventDefault(), { once: true });
    anchor.click();
    require(location.href === payload.url, "CHANGED");
    fail("CATALOGUE_CLICKED");
  }

  function locate(title, heading, writing) {
    const roots = [...document.querySelectorAll(".page-block-children")];
    const root = roots.length ? unique(roots) : document;
    const labels = [...root.querySelectorAll(headings)]
      .filter(el => visible(el) && !el.parentElement.closest(blockHeadings));
    const main = labels.filter(h => level(h) === 1);
    const name = pageTitle();
    const genericTitle = ["", "文档", "飞书", "飞书云文档"].includes(name);
    const titleMatches = [title, title + " - 飞书", title + " - 飞书云文档"].includes(name);
    if (title && !titleMatches && !(genericTitle && main.length === 1 && headingText(main[0]) === title)) {
      require(!writing && payload.catalogue !== "wait", "CHANGED");
      const anchor = unique([...document.querySelectorAll("a[href]:not(.catalogue__item-title)")]
        .filter(a => visible(a) && headingText(a) === title));
      const link = new URL(anchor.href);
      require(link.origin === location.origin && !link.username && !link.password
        && /^\/wiki\/[A-Za-z0-9_-]{1,128}$/.test(link.pathname)
        && link.href === link.origin + link.pathname && link.href !== location.href, "NOT_FOUND");
      return { link: link.href };
    }
    // Keep plain HTML support, but never search the whole page while a Feishu body mounts.
    if (root === document) {
      require(payload.catalogue !== "wait" && !document.querySelector(
        '.catalogue__scroller,a.catalogue__item-title,[data-block-type="sheet"],' + blockHeadings), "NOT_FOUND");
    } else require(visible(root), "NOT_FOUND");
    const matches = heading ? labels.filter(h => headingText(h) === heading) : [];
    if (root !== document && heading) seekHeading(root, heading, matches.length > 0);
    const label = heading ? unique(matches) : null;
    const surface = 'table,iframe,canvas,[role="grid"],[role="table"]';
    const surfaces = [];
    const block = label?.matches(blockHeadings);
    const adjacent = block ? label.nextElementSibling : null;
    const sheet = adjacent?.matches('[data-block-type="sheet"]') ? adjacent : null;
    if (sheet || (block && !payload.edit)) require(sheet && visible(sheet), "NOT_FOUND");
    // One embedded spreadsheet can have several canvas layers, including
    // aria-hidden ones. None of them supplies verifiable cell values.
    if (sheet?.querySelector("canvas.spreadsheet-canvas")
      && !sheet.querySelector('table,iframe,[role="grid"],[role="table"]')) fail("CANVAS");
    for (const el of root.querySelectorAll(label ? headings + "," + surface : surface)) {
      if (label && !(label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      if (!visible(el)) continue;
      if (label && el.matches(headings)) {
        if (el.parentElement.closest(blockHeadings)) continue;
        if (level(el) <= level(label)) break;
      } else if (!el.parentElement?.closest(surface)) surfaces.push(el);
    }
    const outer = unique(surfaces);
    require(!sheet || sheet.contains(outer), "NOT_FOUND");
    if (outer.tagName !== "IFRAME") return { label, table: outer };
    require(!payload.edit, "UNAVAILABLE");
    const doc = outer.contentDocument;
    require(doc && doc.defaultView.origin === window.origin, "CANVAS");
    const inner = [...doc.querySelectorAll(surface)].filter(el => visible(el) && !el.parentElement?.closest(surface));
    const table = unique(inner, "CANVAS");
    require(!table.matches("iframe"), "CANVAS");
    return { label, table };
  }

  function binding(label, table) {
    const doc = table.ownerDocument;
    const frame = doc.defaultView.frameElement;
    return [location.href, performance.timeOrigin, document.title, payload.title, payload.heading,
      label && [path(label), level(label), label.innerText],
      frame && [path(frame), doc.URL, doc.defaultView.performance.timeOrigin], path(table)];
  }

  function readCell(td) {
    require(visible(td) && td.colSpan === 1 && td.rowSpan === 1 && !td.shadowRoot);
    const children = [...td.childNodes].filter(n => n.nodeType !== Node.TEXT_NODE || n.textContent.trim());
    const child = !td.isContentEditable && children.length === 1 && td.firstElementChild;
    const el = child || td;
    const editable = el.matches('[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]');
    if (!child && !editable) {
      require(!td.childElementCount && !td.isContentEditable);
      return { value: td.textContent };
    }
    require(visible(el) && !el.shadowRoot && !td.parentElement.isContentEditable);
    const enabled = !disabled(el);
    if (el.tagName === "SELECT") {
      require(!el.multiple && el.size <= 1 && !el.isContentEditable);
      const options = [...el.options].map(option => [option.label, option.value, !disabled(option)
        && !option.closest("[hidden]") && !!option.value]);
      const value = el.value ? el.selectedOptions[0].label : "";
      require(!el.value || value.trim(), "UNWRITABLE");
      return { el, value, options,
        selected: el.selectedIndex, writable: enabled };
    }
    if (el.matches("input,textarea")) {
      require((el.type === "text" || el.type === "textarea") && !el.hasAttribute("list")
        && !el.isContentEditable && ["", "off"].includes(el.autocomplete), "UNWRITABLE");
      return { el, value: el.value, max: el.maxLength, writable: enabled && !el.readOnly };
    }
    // A blank editing host may contain one placeholder line break. Never
    // replace markup, embedded controls, or inherited rich-text editors.
    require(editable && el.isContentEditable && !el.parentElement.isContentEditable
      && (!el.childElementCount || (el.childNodes.length === 1 && el.firstChild.nodeName === "BR")));
    return { el, value: el.textContent, writable: enabled };
  }

  function snapshot(label, table) {
    const { url, title, heading, headers, sections } = payload;
    require(location.href === url && table.isConnected
      && (!label || (label.isConnected && headingText(label) === heading)), "CHANGED");
    require(!table.tFoot && table.rows.length >= 2 && table.rows.length <= 500);
    const [head, ...rows] = table.rows;
    const header = [...head.cells].map(td => {
      require(visible(td) && td.colSpan === 1 && td.rowSpan === 1 && !td.isContentEditable
        && !td.querySelector("input,textarea,select,button,[contenteditable]"));
      return caption(td);
    });
    const first = header.length === headers.length ? 0 : 1;
    require(header.length === headers.length + first && headers.every((h, i) => h === header[i + first]));
    const cells = [first ? header : ["", ...header]];
    const writable = [cells[0].map(() => false)];
    const fields = [null];
    const structure = [];
    let remaining = 0, section = 0, spanning = false;
    for (const row of rows) {
      const data = [...row.cells];
      let name = "", span = 0;
      if (remaining) {
        remaining--;
      } else {
        const td = data.shift();
        require(td && visible(td) && td.colSpan === 1 && td.rowSpan > 0 && !td.isContentEditable
          && !td.querySelector("input,textarea,select,button,[contenteditable]"));
        name = caption(td);
        span = td.rowSpan;
        if (name) {
          require(name === sections[section++]);
          spanning = span > 1;
        } else require(section && !spanning && span === 1);
        remaining = span - 1;
      }
      require(data.length === headers.length);
      const line = data.map(readCell);
      fields.push(line);
      cells.push([name, ...line.map(f => f.value)]);
      writable.push([false, ...line.map(f => !!f.writable)]);
      structure.push([identity(row), span, line.map(f => f.el
        ? [identity(f.el), f.max, f.options, f.selected] : null)]);
    }
    require(!remaining && section === sections.length);
    const stamp = JSON.stringify([binding(label, table), first, structure, cells, writable]);
    return { fields, result: { title: title || pageTitle(), cells, writable, stamp } };
  }

  // A canvas can expose an accessibility grid alongside its pixels. Require
  // the complete rectangle. Never infer an empty cell from an absent node.
  function inspectGrid(label, table) {
    const { headers, sections, title } = payload;
    const rows = [...table.querySelectorAll('[role="row"]')];
    const width = headers.length + 1;
    const count = (el, name, expected) => !el.hasAttribute(name) || el.getAttribute(name) === String(expected);
    require(rows.length >= 2 && rows.length <= 500 && table.getAttribute("aria-rowcount") === String(rows.length)
      && table.getAttribute("aria-colcount") === String(width) && !table.querySelector('table,iframe,[role="grid"],[role="table"]'), "CANVAS");
    const fields = [], cells = [], writable = [];
    let section = 0, remaining = 0, merged = false;
    for (const [i, row] of rows.entries()) {
      require(visible(row) && count(row, "aria-rowindex", i + 1), "CANVAS");
      const line = [...row.querySelectorAll('[role="gridcell"],[role="cell"],[role="rowheader"],[role="columnheader"]')];
      if (remaining) {
        line.unshift(null);
        remaining--;
      }
      require(line.length === width, "CANVAS");
      const text = line.map((el, col) => {
        if (!el) return "";
        require(el.matches("div,span,td,th") && visible(el) && el.closest('[role="row"]') === row && !el.isContentEditable
          && !el.childElementCount && !el.shadowRoot && count(el, "aria-colindex", col + 1)
          && count(el, "aria-rowindex", i + 1) && count(el, "aria-colspan", 1)
          && ((!col && i) || count(el, "aria-rowspan", 1))
          && !el.matches("[aria-labelledby],[aria-valuetext],[aria-valuenow],[data-formula],[data-value],[data-actual-value],[aria-haspopup],[aria-controls]"), "CANVAS");
        const value = el.textContent;
        require(!el.hasAttribute("aria-label") || el.getAttribute("aria-label") === value, "CANVAS");
        return value;
      });
      if (!i) require(headers.every((h, j) => text[j + 1] === h), "CANVAS");
      else if (text[0]) {
        require(text[0] === sections[section++], "CANVAS");
        const span = Number(line[0].getAttribute("aria-rowspan") ?? "1");
        require(Number.isInteger(span) && span >= 1 && i + span <= rows.length, "CANVAS");
        remaining = span - 1;
        merged = span > 1;
      } else require(section > 0 && (!line[0] || (!merged && count(line[0], "aria-rowspan", 1))), "CANVAS");
      fields.push(line);
      cells.push(text);
      writable.push(line.map((el, j) => !!i && !!j && !disabled(el) && el.hasAttribute("tabindex")
        && el.matches('[role="gridcell"],[role="cell"]') && !!el.closest('[aria-readonly="false"]')));
    }
    require(section === sections.length && !remaining, "CANVAS");
    const anchor = JSON.stringify([binding(label, table), fields.map(row => row.map(el => el && identity(el))), writable]);
    return { fields, result: { mode: "paste", title: title || pageTitle(), anchor,
      cells, writable, stamp: JSON.stringify([anchor, cells]) } };
  }

  function gridText(rows, result, start) {
    require(Array.isArray(rows) && rows.length > 0 && rows.length <= 50, "UNWRITABLE");
    return rows.map(({ index, cells }, offset) => {
      require(Number.isInteger(index) && index > 0 && index < result.cells.length
        && (!start || (start + offset === index && (!offset || !result.cells[index][0])))
        && result.cells[index].slice(1).every(v => v === "") && result.writable[index].slice(1).every(Boolean)
        && Array.isArray(cells) && cells.length === payload.headers.length && cells[0], "UNWRITABLE");
      require(cells.every(v => typeof v === "string" && v.trim() === v && [...v].length <= 1000
        && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(v)
        && !/^["'=+@-]/.test(v.normalize("NFKC").trimStart())), "TEXT");
      return cells.join("\t");
    }).join("\n");
  }

  function grid(label, table) {
    const { select, expected, batch, check } = payload;
    const { fields, result } = inspectGrid(label, table);
    if (check !== undefined) gridText(check, result);
    if (select === undefined) return result;
    require(expected === result.stamp, "CHANGED");
    require(Number.isInteger(select) && select > 0 && select < fields.length
      && result.writable[select].slice(1).every(Boolean)
      && result.cells[select].slice(1).every(value => value === ""), "UNWRITABLE");
    const cell = fields[select][1];
    const doc = table.ownerDocument;
    if (batch === undefined) {
      cell.focus({ preventScroll: true });
      require(cell.isConnected && doc.activeElement === cell && inspectGrid(label, table).result.stamp === expected, "CHANGED");
      if (cell.getAttribute("aria-selected") !== "true") cell.click();
    }
    const chosen = table.querySelectorAll('[aria-selected="true"]');
    const live = locate(payload.title, payload.heading, true);
    require(live.table === table && live.label === label && doc.hasFocus() && doc.activeElement === cell
      && chosen.length === 1 && chosen[0] === cell && inspectGrid(label, table).result.stamp === expected, "CHANGED");
    if (batch !== undefined) {
      // System keys can land in a different tab between commands. Scope the
      // paste to this verified node, without reading or changing the clipboard.
      const data = new doc.defaultView.DataTransfer();
      data.setData("text/plain", gridText(batch, result, select));
      cell.dispatchEvent(new doc.defaultView.ClipboardEvent("paste", {
        clipboardData: data, bubbles: true, cancelable: true, composed: true,
      }));
    }
    return { selected: select };
  }

  function choiceFor(field, value) {
    require(field.writable && !(field.max >= 0 && value.length > field.max), "UNWRITABLE");
    if (!field.options) return;
    const matches = field.options.flatMap(([text, , enabled], i) => text === value && enabled ? [i] : []);
    require(matches.length === 1, "OPTION");
    const choice = matches[0];
    const key = field.options[choice][1];
    require(field.options.filter(([, v]) => v === key).length === 1, "OPTION");
    return choice;
  }

  // Direct edits have no synthetic section column. Never infer missing rows or
  // cells in a merged, virtualized or partially loaded table.
  function directSnapshot(label, table) {
    require(table.tagName === "TABLE" && !table.tFoot && !table.shadowRoot
      && !table.querySelector('table,iframe,canvas,[role="grid"],[role="table"],[data-formula],[data-actual-value]')
      && !table.closest('[aria-busy="true"]') && (!table.tHead || table.tHead.rows.length === 1));
    const count = (el, name, expected) => !el.hasAttribute(name) || el.getAttribute(name) === String(expected);
    const height = table.rows.length, width = table.rows[0]?.cells.length;
    require(height >= 2 && height <= 500 && width >= 1 && width <= 64
      && count(table, "aria-rowcount", height) && count(table, "aria-colcount", width));
    const fields = [], cells = [], writable = [], structure = [];
    for (const [i, row] of [...table.rows].entries()) {
      require(visible(row) && row.cells.length === width && count(row, "aria-rowindex", i + 1));
      const line = [...row.cells].map((td, col) => {
        require(visible(td) && td.colSpan === 1 && td.rowSpan === 1
          && count(td, "aria-rowindex", i + 1) && count(td, "aria-colindex", col + 1)
          && count(td, "aria-rowspan", 1) && count(td, "aria-colspan", 1));
        if (!i) {
          require(!td.isContentEditable && !td.querySelector("input,textarea,select,button,[contenteditable]"));
          return { value: caption(td) };
        }
        const field = readCell(td);
        require(!field.el || field.el !== field.el.ownerDocument.activeElement, "UNWRITABLE");
        if (field.el?.isContentEditable && field.value) require(!field.el.childElementCount, "UNWRITABLE");
        return field;
      });
      fields.push(line);
      cells.push(line.map(f => f.value));
      writable.push(line.map((f,col) => !!f.writable && !!cells[0][col]));
      structure.push([identity(row), line.map((f,col) => [identity(row.cells[col]), f.el && identity(f.el), f.max, f.options])]);
    }
    require(cells[0].slice(1).every(Boolean) && new Set(cells[0]).size === width, "AMBIGUOUS");
    const anchor = JSON.stringify([binding(label, table), payload.edit, structure, writable]);
    const selected = fields.map(row => row.map(f => f.selected));
    const stamp = JSON.stringify([anchor, cells, selected]);
    require(stamp.length <= 512000);
    return { fields, anchor, selected, result: { title: pageTitle(), cells, writable, stamp } };
  }

  function directEdit(label, table) {
    const { writes, dryRun, expected, edit } = payload;
    const before = directSnapshot(label, table);
    const { cells, writable, stamp } = before.result;
    if (writes === undefined) return before.result;
    require(expected === stamp && typeof dryRun === "boolean", "CHANGED");
    require(Array.isArray(writes) && writes.length > 0 && writes.length <= (edit === "add" ? 12 : 1), "UNWRITABLE");
    const seen = new Set();
    const plan = writes.map(({ row, col, before: old, after }) => {
      require(Number.isInteger(row) && row > 0 && row < cells.length && row === writes[0].row
        && Number.isInteger(col) && col >= 0 && col < cells[0].length && !seen.has(col)
        && writable[row][col] && old === cells[row][col] && old !== after, "UNWRITABLE");
      seen.add(col);
      if (edit === "add") require(cells[row].every(v => !v), "UNWRITABLE");
      require(typeof after === "string" && after && after.trim() === after && [...after].length <= 1000
        && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(after)
        && !/^["'=+@-]/.test(after.normalize("NFKC").trimStart()), "TEXT");
      if (edit === "append") require(after.startsWith(old), "UNWRITABLE");
      const field = before.fields[row][col];
      return { row, col, value: after, el: field.el, choice: choiceFor(field, after) };
    });
    if (dryRun) return before.result;
    let current = before;
    for (const { row, col, value, el, choice } of plan) {
      require(el.isConnected && current.fields[row][col].el === el, "CHANGED");
      writeOnce(table, el, value, choice);
      const active = locate("", payload.heading, true);
      require(location.href === payload.url && active.label === label && active.table === table, "CHANGED");
      current = directSnapshot(label, table);
      cells[row][col] = value;
      before.selected[row][col] = choice;
      require(current.fields[row][col].el === el
        && current.result.stamp === JSON.stringify([before.anchor, cells, before.selected]), "CHANGED");
    }
    return current.result;
  }

  function planWrites(writes, fields, cells, width) {
    require(Array.isArray(writes) && writes.length > 0 && writes.length <= 50, "UNWRITABLE");
    const seen = new Set();
    const plan = [];
    for (const { index, cells: values } of writes) {
      require(Number.isInteger(index) && index > 0 && index < cells.length && !seen.has(index)
        && Array.isArray(values) && values.length === width && values[0]
        && cells[index].slice(1).every(value => value === ""), "UNWRITABLE");
      seen.add(index);
      values.forEach((value, col) => {
        if (value === "") return;
        const field = fields[index][col];
        require(typeof value === "string" && value.trim() === value
          && [...value].length <= 1000 && !/^[=+@＝＋－＠-]|[\p{Cc}\u2028-\u202e\u2066-\u2069\ufeff\u200b]/u.test(value), "UNWRITABLE");
        plan.push({ index, col, value, field, choice: choiceFor(field, value) });
      });
    }
    return plan;
  }

  function writeOnce(table, el, value, choice) {
    if (choice !== undefined) el.selectedIndex = choice;
    else if (el.isContentEditable) el.textContent = value;
    else el.value = value;
    // A synchronous handler can reassign rows or rebuild the editor. Observe
    // only the handler so our own plaintext edit isn't mistaken for a redraw.
    const guard = new MutationObserver(() => {});
    guard.observe(table, { subtree: true, childList: true, characterData: true, attributes: true });
    try {
      el.dispatchEvent(new el.ownerDocument.defaultView.Event(choice !== undefined ? "change" : "input", { bubbles: true }));
      require(!guard.takeRecords().length, "CHANGED");
    } finally {
      guard.disconnect();
    }
  }

  function run() {
    const { url, title, heading, headers, sections, expected, writes, dryRun } = payload;
    require(top === window && location.href === url, "CHANGED");
    require(typeof title === "string" && typeof heading === "string" && heading === heading.trim());
    if (payload.edit !== undefined) {
      require(["set", "append", "add"].includes(payload.edit) && !title
        && headers === undefined && sections === undefined
        && payload.check === undefined && payload.select === undefined && payload.batch === undefined);
    } else require([headers, sections].every(a => Array.isArray(a) && a.length && new Set(a).size === a.length
        && a.every(s => typeof s === "string" && s.trim() && s === s.trim()))
      && headers.length <= 12 && sections.length <= 8);
    const writing = writes !== undefined || payload.select !== undefined;
    if (payload.catalogue !== undefined) {
      require(heading && ["seek", "wait"].includes(payload.catalogue) && !writing
        && expected === undefined && dryRun === undefined && payload.check === undefined
        && payload.batch === undefined, "CHANGED");
    }
    const target = locate(title, heading, writing);
    if (target.link) return target;
    const { label, table } = target;
    if (payload.edit) {
      require(table.tagName !== "CANVAS", "CANVAS");
      return directEdit(label, table);
    }
    if (table.tagName !== "TABLE") {
      require(table.matches('[role="grid"],[role="table"]'), "CANVAS");
      require(!writes, "UNWRITABLE");
      return grid(label, table);
    }
    require(payload.select === undefined, "CHANGED");
    const { result, fields } = snapshot(label, table);
    if (!writing) return result;
    require(expected === result.stamp && (dryRun === undefined || typeof dryRun === "boolean"), "CHANGED");
    const plan = planWrites(writes, fields, result.cells, headers.length);
    if (dryRun) return result;
    const originalTitle = document.title;
    const originalHeading = label?.innerText;
    // Synchronous input handlers can change the section outside the observed table.
    function checkTarget() {
      const current = locate(title, heading, true);
      require(location.href === url && document.title === originalTitle && table.isConnected
        && current.table === table && current.label === label && label?.innerText === originalHeading, "CHANGED");
    }
    for (const { index, col, value, field, choice } of plan) {
      const { el } = field;
      checkTarget();
      require(el.closest("tr") === table.rows[index], "CHANGED");
      const row = table.rows[index];
      const td = row.cells[row.cells.length - headers.length + col];
      const live = readCell(td);
      require(live.el === el && live.writable && live.value === "" && live.max === field.max
        && JSON.stringify(live.options) === JSON.stringify(field.options), "CHANGED");
      writeOnce(table, el, value, choice);
      require(el.isConnected && readCell(td).value === value, "CHANGED");
      result.cells[index][col + 1] = value;
    }
    checkTarget();
    const after = snapshot(label, table).result;
    require(JSON.stringify(after.cells) === JSON.stringify(result.cells), "CHANGED");
    return after;
  }
  try {
    return JSON.stringify(run());
  } catch (code) {
    const errors = ["TEXT", "CANVAS", "CHANGED", "NOT_FOUND", "AMBIGUOUS", "UNWRITABLE", "OPTION", "CATALOGUE_CLICKED"];
    return JSON.stringify({ error: errors.includes(code) ? code : "UNAVAILABLE" });
  }
}
