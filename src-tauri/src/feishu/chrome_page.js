(payload) => {
  // This expression runs synchronously in the selected tab. The host passes
  // data only. Never click, navigate, focus a field or synthesize a key.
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
    if (title && document.title !== title && !document.title.startsWith(title + " - 飞书")
        && !(main.length === 1 && caption(main[0]) === title)) {
      require(!writing, "CHANGED");
      const anchor = unique([...document.querySelectorAll("a[href]")].filter(a => visible(a) && caption(a) === title));
      const link = new URL(anchor.href);
      require(link.origin === location.origin && !link.username && !link.password
        && /^\/wiki\/[A-Za-z0-9_-]{1,128}$/.test(link.pathname)
        && link.href === link.origin + link.pathname && link.href !== location.href, "NOT_FOUND");
      return { link: link.href };
    }
    const label = unique(labels.filter(h => caption(h) === heading));
    const tables = [];
    for (const el of document.querySelectorAll(headings + ',table,iframe,canvas,[role="grid"],[role="table"]')) {
      if (!(label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || !visible(el)) continue;
      if (el.matches(headings)) {
        if (level(el) <= level(label)) break;
      } else if (el instanceof HTMLTableElement) tables.push(el);
      else fail("CANVAS");
    }
    return { label, table: unique(tables) };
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
    if (el instanceof HTMLSelectElement) {
      require(!el.multiple && el.size <= 1 && !el.isContentEditable);
      const options = [...el.options].map(option => [option.label, option.value, !disabled(option)
        && !option.closest("[hidden]") && !!option.value]);
      const value = el.value ? el.selectedOptions[0].label : "";
      require(!el.value || value.trim(), "UNWRITABLE");
      return { el, value, options,
        selected: el.selectedIndex, writable: enabled };
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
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
    const stamp = JSON.stringify([url, performance.timeOrigin, document.title, title, heading, path(label),
      path(table), first, structure, cells, writable]);
    return { fields, result: { title: title || document.title, cells, writable, stamp } };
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
      el.dispatchEvent(new Event(choice !== undefined ? "change" : "input", { bubbles: true }));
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
    const writing = writes !== undefined;
    const target = locate(title, heading, writing);
    if (target.link) return target;
    const { label, table } = target;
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
    const errors = ["CANVAS", "CHANGED", "NOT_FOUND", "AMBIGUOUS", "UNWRITABLE", "OPTION"];
    return JSON.stringify({ error: errors.includes(code) ? code : "UNAVAILABLE" });
  }
}
