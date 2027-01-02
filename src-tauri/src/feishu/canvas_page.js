({ url, title, heading, action, anchor, box, text, jobs, marker, context, format = "text" }) => {
  // This adapter is only invoked for the embedded sheet immediately following
  // the confirmed heading. Selection and editing require a foreground tab.
  const fail = () => { throw new Error(); };
  const one = list => list.length === 1 ? list[0] : fail();
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[aria-readonly="true"]')
    && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  try {
    function locate() {
      if (top !== window || location.href !== url || !title || !heading || document.visibilityState !== "visible") fail();
      const name = document.title.replace(/^\p{Default_Ignorable_Code_Point}+/u, "");
      if (![title, title + " - 飞书", title + " - 飞书云文档"].includes(name)) fail();
      const root = one(document.querySelectorAll(".page-block-children"));
      const label = one([...root.querySelectorAll('[data-block-type^="heading"]')].filter(el =>
        /^heading[1-9]$/.test(el.dataset.blockType) && el.innerText.replace(/^[\s\u200b]+|[\s\u200b]+$/gu,"") === heading));
      const sheet = label.nextElementSibling;
      if (!visible(label) || sheet?.dataset.blockType !== "sheet" || !visible(sheet)
          || !label.dataset.blockId || !sheet.dataset.blockId || !sheet.dataset.recordId
          || sheet.querySelector('table,iframe,[role="grid"],[role="table"]')) fail();
      const c = one(sheet.querySelectorAll('.embed-spreadsheet.spread-loaded canvas.spreadsheet-canvas'));
      const rect = c.getBoundingClientRect();
      const width = rect.width, height = rect.height;
      // Only the unscaled, fully visible, small grid with 24 px row/column
      // headers and 5 px outer gutter is supported. Confirm every dimension
      // independently against the sheet's own copied HTML before editing.
      if (!visible(c) || rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight
          || !Number.isInteger(width) || !Number.isInteger(height) || width < 140 || height < 90
          || width > 2200 || height > 1400 || c.width !== width*2 || c.height !== height*2) fail();
      const identity = JSON.stringify([location.href,performance.timeOrigin,document.title,heading,
        label.dataset.blockId,sheet.dataset.blockId,sheet.dataset.recordId,width,height]);
      return {c, sheet, rect, width, height, identity};
    }
    const {c,sheet,rect,width,height,identity} = locate();
    const unchanged = () => {
      const current = locate();
      return current.c === c && current.sheet === sheet && current.identity === identity;
    };
    const wrapper = () => one(sheet.querySelectorAll(".cell-wrapper-element"));
    const idle = () => ![...sheet.querySelectorAll(".cell-wrapper-element")].some(w => w.offsetWidth || w.offsetHeight);
    if (action === "inspect") {
      if (!idle()) fail();
      return JSON.stringify({anchor:identity,width,height});
    }
    if (!anchor || identity !== anchor) fail();
    if (action === "focus") return JSON.stringify({ok:idle()});
    if (!document.hasFocus()) fail();
    function mouse(type,x,y,buttons,detail=1) {
      const clientX = rect.left+x, clientY = rect.top+y;
      if (!c.isConnected || location.href !== url || !document.hasFocus() || document.elementFromPoint(clientX,clientY) !== c) fail();
      c.dispatchEvent(new MouseEvent(type,{view:window,button:0,buttons,detail,clientX,clientY,bubbles:true,cancelable:true}));
    }
    // The embedded sheet temporarily routes clipboard events to one
    // offscreen textarea. Copy specifically requires its read-only mode.
    const sheetClipboard = el => el.matches('textarea[data-sheet-element="sheetClipboard"]')
      && el.tabIndex === -1 && el.getBoundingClientRect().bottom < 0
      && (sheet.contains(el) || (!el.closest('[data-block-type="sheet"],.embed-spreadsheet')
        && (el.parentElement === document.body || el.parentElement?.parentElement === document.body)))
      && one(document.querySelectorAll('textarea[data-sheet-element="sheetClipboard"]')) === el;
    const proxy = el => sheetClipboard(el) && el.readOnly && el.value === " ";
    // Feishu selects one placeholder space on a fresh wiki load.
    const placeholder = el => el.matches("textarea.docx-selection-hidden-textarea[readonly][data-current-root-block-id]")
      && el.value === " " && el.getBoundingClientRect().right < 0 && document.getSelection()?.toString() === " ";
    // Verify the actual rendered selection. A clipboard read alone does not
    // establish the position of the selected rectangle.
    function selected(x,y,w,h,receiver=document.activeElement) {
      const element = wrapper();
      const near = (value, target) => value.endsWith("px") && Math.abs(Number(value.slice(0,-2))-target) <= 1;
      if (!element.contains(receiver) || !receiver.isContentEditable || !near(element.style.left,x-2) || !near(element.style.top,y-2)) fail();
      const ctx = c.getContext("2d", {willReadFrequently:true});
      const line = (x,y,w,h) => {
        const data = ctx.getImageData(x,y,w,h).data;
        let blue = 0;
        for (let i=0;i<data.length;i+=4) {
          if (data[i] < 90 && data[i+1] > 80 && data[i+1] < 155 && data[i+2] > 205 && data[i+3] === 255) blue++;
        }
        if (blue < w*h*0.2) fail();
      };
      for (const edge of [y,y+h]) line(x*2+8,edge*2-5,w*2-16,8);
      for (const edge of [x,x+w]) line(edge*2-5,y*2+8,8,h*2-16);
    }
    // A collaborator can update the grid without moving our selection.
    // Check the rendered interior too, immediately before and after the
    // app prepares its paste target. Ignore only the selection border.
    function emptyInterior(x,y,w,h) {
      const cols=w*2-12, rows=h*2-12;
      const rgba=c.getContext("2d").getImageData(x*2+6,y*2+6,cols,rows).data;
      if (format !== "dropdown") {
        if (!rgba.every(channel=>channel===255)) fail();
        return;
      }
      // The only non-white pixels permitted are the dropdown arrow.
      // Its bounds and colour are checked in addition to the export metadata.
      let ink=0;
      for(let i=0;i<rgba.length;i+=4) {
        const r=rgba[i], g=rgba[i+1], b=rgba[i+2];
        if(rgba[i+3]!==255) fail();
        if(r===255 && g===255 && b===255) continue;
        const right=cols-(i/4)%cols, mid=Math.floor(i/4/cols)-rows/2;
        if(right<6 || right>29 || Math.abs(mid)>8 || r<135 || g<r || b<g || b-r>20) fail();
        ink++;
      }
      if(ink<75 || ink>135) fail();
    }
    const safeText = value => typeof value === "string" && value && value.trim() === value
      && [...value].length <= 80 && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)
      && !/^["'=+@-]/.test(value.normalize("NFKC").trimStart());
    const validBox = b => Array.isArray(b) && b.length === 4 && b.every(Number.isInteger)
      && b[0] >= 24 && b[1] >= 24 && b[2] >= 32 && b[3] >= 20
      && b[0]+b[2] <= width-5 && b[1]+b[3] <= height-5;
    // Compare the rendered labels with the frame from which we copied
    // the table. The selection tint changes, but the text must not move.
    const frameKey = Symbol.for("todo.feishu.copiedFrame");
    const validContext = boxes => Array.isArray(boxes) && boxes.length===3 && boxes.every(validBox);
    function checkLabels() {
      const frame = c[frameKey];
      if (!frame || frame.anchor!==anchor || !validContext(context)) fail();
      for (const [x,y,w,h] of context) {
        const left=x*2+6, top=y*2+6, cols=w*2-12, rows=h*2-12;
        const data=c.getContext("2d").getImageData(left,top,cols,rows).data;
        for (let j=0;j<rows;j++) {
          const base=(top+j)*c.width+left;
          for (let i=0;i<cols;i++) {
            const offset=4*(j*cols+i);
            const original=4*(base+i);
            if (data[offset+3]!==255 || frame.pixels[original+3]!==255) fail();
            for (let channel=0;channel<3;channel++) {
              if (Math.abs(frame.pixels[original+channel]-data[offset+channel])>20) fail();
            }
          }
        }
      }
    }
    const knownFormat = f => ["text","dropdown","date"].includes(f);
    if (action === "preflight") {
      if (!idle() || !Array.isArray(jobs) || !jobs.length || jobs.length > 40
          || !jobs.every(job => validBox(job.box) && validContext(job.context) && knownFormat(job.format ?? "text") && safeText(job.text))) fail();
    } else if (action === "check") {
      if (!idle()) fail();
      selected(24,24,width-29,height-29);
    } else if (action === "range" || action === "prime") {
      if (!idle() || (!proxy(document.activeElement) && !placeholder(document.activeElement) && (document.getSelection()?.toString() ||
          !(sheet.contains(document.activeElement) || document.activeElement.matches("body,.docx-selection-hidden-textarea"))))) fail();
      if (action === "prime") {
        const patch=c.getContext("2d").getImageData(56,56,24,24).data;
        if (patch[3]!==255 || !patch.every((v,i)=>v===patch[i%4])) fail();
      }
      mouse("mousemove",34,34,0);
      mouse("mousedown",34,34,1);
      // A newly mounted sheet needs a real cell selection before it handles
      // the next range copy. Only click the empty header corner, never a
      // project, link, dropdown or date column.
      if (action === "prime") {
        mouse("mouseup",34,34,0);
        mouse("click",34,34,0);
      } else {
        mouse("mousemove",Math.floor(width/2),Math.floor(height/2),1);
        mouse("mousemove",width-14,height-14,1);
        mouse("mouseup",width-14,height-14,0);
      }
    } else if (action === "verify") {
      if (!idle()) fail();
      selected(24,24,width-29,height-29);
      // A different app can copy a perfectly valid Feishu table during the
      // native key event. Only this selection can mark the expected copy.
      if (typeof marker !== "string" || !/^todo-grid-[a-f0-9]{32}$/.test(marker)) fail();
      const receiver = document.activeElement;
      const pixels=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
      // Retain at most one frame while the native host validates this copy.
      if (c[frameKey]) clearTimeout(c[frameKey].expiry);
      const frame={anchor,pixels};
      c[frameKey]=frame;
      frame.expiry=setTimeout(()=>{if(c[frameKey]===frame) delete c[frameKey];},20000);
      const token = new AbortController();
      window.addEventListener("copy",event => {
        if (!event.isTrusted || event.target !== document.activeElement || !document.hasFocus()
            || (event.target !== receiver && !proxy(event.target))
            || !idle() || !c.isConnected || !unchanged()) return;
        selected(24,24,width-29,height-29,receiver);
        event.clipboardData?.setData("application/x-todo-grid-copy",marker);
      },{capture:true,once:true,signal:token.signal});
      setTimeout(() => token.abort(),1500);
      // Feishu prepares its custom clipboard only on keydown. This event is
      // scoped to the checked sheet and does not invoke the OS shortcut.
      receiver.dispatchEvent(new KeyboardEvent("keydown",{key:"c",code:"KeyC",keyCode:67,which:67,
        metaKey:true,bubbles:true,cancelable:true,composed:true}));
      if (!proxy(document.activeElement) || !document.hasFocus() || !unchanged()) {
        token.abort();
        fail();
      }
    } else {
      if (!validBox(box) || !knownFormat(format)) fail();
      const [x,y,w,h] = box;
      const key = Symbol.for("todo.feishu.emptyCell");
      if (action === "edit") {
        if (!idle()) fail();
        selected(24,24,width-29,height-29);
        checkLabels();
        const cx = x+Math.floor(w/2), cy = y+Math.floor(h/2);
        for (const i of (format==="text" ? [1,2] : [1])) {
          mouse("mousemove",cx,cy,0,i);
          mouse("mousedown",cx,cy,1,i);
          mouse("mouseup",cx,cy,0,i);
          mouse("click",cx,cy,0,i);
        }
        if(format==="text") mouse("dblclick",cx,cy,0,2);
      } else if (action === "paste") {
        const proof=c[key];
        delete c[key];
        const receiver=document.activeElement;
        if (!proof || proof.anchor!==anchor || proof.text!==text || proof.format!==format || !safeText(text)
            || proof.el!==wrapper() || !box.every((v,i)=>proof.box[i]===v)
            || !idle() || !unchanged()) fail();
        selected(x,y,w,h);
        checkLabels();
        emptyInterior(x,y,w,h);
        receiver.dispatchEvent(new KeyboardEvent("keydown",{key:"v",code:"KeyV",keyCode:86,which:86,
          metaKey:true,bubbles:true,cancelable:true,composed:true}));
        const target=document.activeElement;
        if (target!==receiver && !sheetClipboard(target)) fail();
        if (!document.hasFocus() || !idle() || !unchanged()) fail();
        selected(x,y,w,h,receiver);
        checkLabels();
        emptyInterior(x,y,w,h);
        const data=new DataTransfer();
        data.setData("text/plain",text);
        target.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true,composed:true}));
      } else if (action === "empty") {
        const el = wrapper();
        if (c[key] || !safeText(text) || !unchanged()) fail();
        if (format !== "text") {
          // Double-click would open the calendar or dropdown. The native
          // host has checked the blank cell in both the TSV and HTML.
          const input=one(el.querySelectorAll('[contenteditable="true"]'));
          if(!idle() || input.textContent) fail();
          if (document.activeElement!==input) {
            const focused=document.activeElement;
            if (format!=="dropdown" || !focused.matches(".sheet-dropdown__hidden-input-wrapper input")
                || focused.value || focused.closest('[data-block-type="sheet"]')) fail();
            selected(x,y,w,h,input);
            input.focus({preventScroll:true});
          }
          selected(x,y,w,h);
          checkLabels();
          emptyInterior(x,y,w,h);
        } else {
          selected(x,y,w,h);
          const editor = one(el.querySelectorAll("canvas")), input = document.activeElement;
          const cursor = one(el.querySelectorAll(".selection-cursor"));
          if (!input.matches('[contenteditable="true"]') || !visible(el) || !editor.width || !editor.height
              || Math.abs(el.offsetWidth-w)>5 || Math.abs(el.offsetHeight-h)>5
              || Math.abs(editor.width-2*w)>6 || editor.height>h*2) fail();
          const pixels = editor.getContext("2d").getImageData(0,0,editor.width,editor.height).data;
          const blank = pixels.every(channel => channel === 255);
          const selection = document.getSelection();
          if (one(el.querySelectorAll('[contenteditable="true"]')) !== input || !selection?.isCollapsed
              || selection.rangeCount !== 1 || !input.contains(selection.anchorNode) || !input.contains(selection.focusNode)
              || !safeText(text)) fail();
          checkLabels();
          if (!blank || input.textContent || parseFloat(cursor.style.left)!==4 || c[key] || !unchanged()) fail();
          // Close the empty editor without committing anything. Revalidate
          // the exact selected rectangle on the next foreground call.
          for (const type of ["keydown","keyup"]) {
            input.dispatchEvent(new KeyboardEvent(type,{key:"Escape",code:"Escape",keyCode:27,which:27,
              bubbles:true,cancelable:true,composed:true}));
          }
        }
        const proof={anchor,box,text,el,format};
        c[key]=proof;
        const token=new AbortController();
        const clear=()=>{token.abort();if(c[key]===proof) delete c[key];};
        for (const event of ["pointerdown","keydown","paste","input","blur"]) {
          window.addEventListener(event,clear,{capture:true,signal:token.signal});
        }
        setTimeout(clear,5000);
      } else fail();
    }
    return JSON.stringify({ok:true});
  } catch {
    return JSON.stringify({ok:false});
  }
}
