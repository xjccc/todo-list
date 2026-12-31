(payload) => {
  // This expression runs synchronously in the selected tab. The host passes
  // data only. Only an approved grid paste may select a cell.
  const fail = code => { throw code; };
  const require = (ok, code = "UNAVAILABLE") => { if (!ok) fail(code); };
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]')
    && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const disabled = el => el.matches(":disabled") || !!el.closest('[aria-disabled="true"],[aria-readonly="true"]');
  const headings = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const level = el => Number(el.getAttribute("aria-level") || el.tagName.slice(1)) || 2;
  const caption = el => el.innerText.trim();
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

  function locate(title, heading, writing) {
    const labels = [...document.querySelectorAll(headings)].filter(visible);
    const main = labels.filter(h => level(h) === 1);
    const genericTitle = ["", "文档", "飞书", "飞书云文档"].includes(document.title);
    const titleMatches = [title, title + " - 飞书", title + " - 飞书云文档"].includes(document.title);
    if (title && !titleMatches && !(genericTitle && main.length === 1 && caption(main[0]) === title)) {
      require(!writing, "CHANGED");
      const anchor = unique([...document.querySelectorAll("a[href]")].filter(a => visible(a) && caption(a) === title));
      const link = new URL(anchor.href);
      require(link.origin === location.origin && !link.username && !link.password
        && /^\/wiki\/[A-Za-z0-9_-]{1,128}$/.test(link.pathname)
        && link.href === link.origin + link.pathname && link.href !== location.href, "NOT_FOUND");
      return { link: link.href };
    }
    const label = unique(labels.filter(h => caption(h) === heading));
    const surface = 'table,iframe,canvas,[role="grid"],[role="table"]';
    const surfaces = [];
    for (const el of document.querySelectorAll(headings + "," + surface)) {
      if (!(label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || !visible(el)) continue;
      if (el.matches(headings)) {
        if (level(el) <= level(label)) break;
      } else if (!el.parentElement?.closest(surface)) surfaces.push(el);
    }
    const outer = unique(surfaces);
    if (outer.tagName !== "IFRAME") return { label, table: outer };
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
      path(label), frame && [path(frame), doc.URL, doc.defaultView.performance.timeOrigin], path(table)];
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
    require(location.href === url && label.isConnected && table.isConnected && caption(label) === heading, "CHANGED");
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
    return { fields, result: { title: title || document.title, cells, writable, stamp } };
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
    return { fields, result: { mode: "paste", title: title || document.title, anchor,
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
        require(field.writable && typeof value === "string" && value.trim() === value
          && [...value].length <= 1000 && !/^[=+@＝＋－＠-]|[\p{Cc}\u2028-\u202e\u2066-\u2069\ufeff\u200b]/u.test(value)
          && !(field.max >= 0 && value.length > field.max), "UNWRITABLE");
        let choice;
        if (field.options) {
          const matches = field.options.flatMap(([text, , enabled], i) => text === value && enabled ? [i] : []);
          require(matches.length === 1, "OPTION");
          choice = matches[0];
          const key = field.options[choice][1];
          require(field.options.filter(([, v]) => v === key).length === 1, "OPTION");
        }
        plan.push({ index, col, value, field, choice });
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
    require(typeof title === "string" && typeof heading === "string" && heading
      && [headers, sections].every(a => Array.isArray(a) && a.length && new Set(a).size === a.length
        && a.every(s => typeof s === "string" && s.trim() && s === s.trim()))
      && headers.length <= 12 && sections.length <= 8);
    const writing = writes !== undefined || payload.select !== undefined;
    const target = locate(title, heading, writing);
    if (target.link) return target;
    const { label, table } = target;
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
    for (const { index, col, value, field, choice } of plan) {
      const { el } = field;
      require(location.href === url && document.title === originalTitle && label.isConnected
        && caption(label) === heading && table.isConnected && el.closest("tr") === table.rows[index], "CHANGED");
      const row = table.rows[index];
      const td = row.cells[row.cells.length - headers.length + col];
      const live = readCell(td);
      require(live.el === el && live.writable && live.value === "" && live.max === field.max
        && JSON.stringify(live.options) === JSON.stringify(field.options), "CHANGED");
      writeOnce(table, el, value, choice);
      require(el.isConnected && readCell(td).value === value, "CHANGED");
      result.cells[index][col + 1] = value;
    }
    const current = locate(title, heading, true);
    require(current.table === table && current.label === label && document.title === originalTitle, "CHANGED");
    const after = snapshot(label, table).result;
    require(JSON.stringify(after.cells) === JSON.stringify(result.cells), "CHANGED");
    return after;
  }
  try {
    return JSON.stringify(run());
  } catch (code) {
    const errors = ["TEXT", "CANVAS", "CHANGED", "NOT_FOUND", "AMBIGUOUS", "UNWRITABLE", "OPTION"];
    return JSON.stringify({ error: errors.includes(code) ? code : "UNAVAILABLE" });
  }
}
