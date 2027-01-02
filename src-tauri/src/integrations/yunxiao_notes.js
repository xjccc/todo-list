function yunxiaoNote(r, inspect) {
  const require = (ok, reason = 'changed') => { if (!ok) throw reason; };
  const visible = e => !e.closest('[hidden],[inert],[aria-hidden=true]') && e.checkVisibility({visibilityProperty:true,opacityProperty:true});
  const all = (root, css) => [...root.querySelectorAll(css)].filter(visible);
  const one = list => { require(list.length === 1, 'ambiguous'); return list[0]; };
  const text = el => el.innerText.replaceAll('\r\n','\n').replace(/[\uFEFF\u200B]/g,'').trim();
  const click = el => {
    require(!el.closest('[aria-disabled=true],:disabled,a[href],form') && el.isConnected && visible(el));
    el.scrollIntoView({block:'nearest',behavior:'instant'});
    const b=el.getBoundingClientRect();
    require(b.width && b.height && el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)) && location.href===r.url);
    el.click();
  };
  try {
    function owned(node) {
      const current=JSON.parse(inspect({url:r.url,op:'read'}, node));
      if (current.error==='LOGIN_REQUIRED' && ['read','open'].includes(r.phase)) throw 'login';
      require(current.title && !current.error && !current.blocked && !current.wait && location.href===r.url);
      require(Object.keys(current).every(k=>current[k]===r.item[k]) && Object.keys(current).length===Object.keys(r.item).length);
      return node;
    }
    const root=one(all(document,'[class*=workitemDetailWrapper]'));
    const comment=r.field==='comment';
    require(comment || r.field==='description');
    const box=one(all(root,comment?'.workitemComment':'.workitemDetailEditor'));
    const scope=comment?box:box.closest('[class*="editor--editor--"]');
    require(scope && root.contains(scope) && !box.closest('aside,nav,[role=log],a[href]'));
    owned(scope); owned(box);
    const button=()=>one(all(scope,'button').filter(e=>text(e)===(comment?'提交':'保存')));
    // Requirement templates already contain a goal label. Only fill the
    // exact empty line, preserving the remaining paragraphs and their styling.
    const goal = !comment && r.url.split('/').at(-2)==='req' && (r.before==='目标：' || r.before.startsWith('目标：\n'))
      && /^目标：[^\r\n]+$/.test(r.text);
    const desired=goal ? r.text+r.before.slice(3) : comment || !r.before ? r.text : r.before+'\n'+r.text;
    function editing() {
      if (!comment && box.matches('[class*=workitemDetailEditorSaved]')
        && [...scope.querySelectorAll('button')].some(b=>!b.closest('[hidden],[inert],[aria-hidden=true]') && b.textContent.trim()==='编辑')
        && ![...scope.querySelectorAll('button')].some(b=>b.textContent.trim()==='保存')
        && !box.querySelector('[contenteditable=true],textarea')) return false;
      return !!box.querySelector('[data-cangjie-editable=true],[contenteditable=true],textarea');
    }
    function baseline() {
      require(!editing(),'draft');
      if(comment){
        require(box.querySelector('[class*=placeHolder]') && /^点击输入评论/.test(text(box)),'draft');
        const list=owned(one(all(root,'.globalTimeLineWrap')));
        const rows=all(list,':scope > li');
        require(rows.length===list.childElementCount && rows.length<=200 && (rows.length || all(root,'[class*="dynamic--emptyContent"]').length===1));
        return JSON.stringify(rows.map(row=>text(row)));
      }
      if(box.querySelector('[class*=emptyPlaceholder]')){
        require(text(box)==='点此编辑描述');return '';
      }
      require(!box.querySelector('img,video,iframe,table,canvas,a,pre,ul,ol,embed,object,input,[data-mention]'),'rich');
      return text(box);
    }
    if(r.phase==='read')return JSON.stringify({before:baseline()});
    if(r.phase==='open'){
      require(baseline()===r.before);
      if(comment)click(one(all(box,'[class*=placeHolder]')));
      else if(!r.before && box.querySelector('[class*=emptyPlaceholder]'))click(one(all(box,'[class*=emptyPlaceholder]')));
      else click(one(all(scope,'button').filter(e=>text(e)==='编辑')));
      return JSON.stringify({ok:true});
    }
    if(r.phase==='verify'){
      if(editing())return JSON.stringify({wait:true});
      if(!comment)return JSON.stringify({ok:baseline()===desired});
      const prior=JSON.parse(r.before), list=owned(one(all(root,'.globalTimeLineWrap')));
      const rows=all(list,':scope > li');
      if(rows.length!==prior.length+1)return JSON.stringify({wait:true});
      function isComment(row) {
        const rich = all(row,'[class*="commentItemContent--commentItemContent--"] .aone-editor');
        if (rich.length) {
          const editor = one(rich);
          const container = editor.closest('[class*="commentEditor-"]');
          return container && row.contains(container) && [...container.classList].some(name=>/^commentEditor-\d+$/.test(name))
            && all(row,'[class*="commentItemHeader--commentItemHeader--"]').length===1 && text(editor)===r.text;
        }
        return all(row,'[data-comment-id],[class*="commentContent" i],[class*="comment-body" i],[class*="commentDetail" i]').some(e=>text(e)===r.text);
      }
      const fresh=rows.filter((row,i)=>isComment(row) && rows.filter((_,j)=>j!==i).every((e,j)=>text(e)===prior[j]));
      return JSON.stringify({ok:fresh.length===1 && /^点击输入评论/.test(text(box))});
    }
    require(['insert','submit'].includes(r.phase));
    if(!editing())return JSON.stringify({wait:true});
    const editable=one(all(box,'[data-cangjie-editable=true],[contenteditable=true],textarea'));
    const cangjie=editable.matches('[data-cangjie-editable=true]');
    const value=()=>{
      if(!cangjie)return editable.matches('textarea')?editable.value:text(editable);
      const paras=all(editable,'[data-type=paragraph]');
      require(paras.length && paras.length===editable.querySelectorAll('[data-cangjie-leaf-block]').length && !editable.querySelector('img,iframe,video,table,canvas,a,[data-type]:not([data-type=paragraph])'),'rich');
      const contents=paras.map(p=>[...p.querySelectorAll('[data-cangjie-leaf]')].map(e=>e.textContent.replaceAll('\uFEFF','')).join('')).join('\n');
      return goal ? contents.replace(/\n+$/, '') : contents;
    };
    if(r.phase==='insert'){
      require(value()===(comment?'':r.before),'draft');
      if(cangjie){
        const inputs=[...document.querySelectorAll('textarea[data-cangjie-dockey]')]
          .filter(el=>el.dataset.cangjieDockey===editable.dataset.cangjieKey);
        if(!inputs.length)return JSON.stringify({wait:true});
        const input=one(inputs);
        require(!input.disabled && !input.readOnly && !input.value && !input.closest('form'));
        if(document.activeElement===document.body)input.focus({preventScroll:true});
        require(document.activeElement===input && !input.value && input.isConnected && location.href===r.url,'draft');
        require(input.dataset.cangjieDockey===editable.dataset.cangjieKey && !input.value && [...document.querySelectorAll('[data-cangjie-editable=true]')].filter(e=>e.dataset.cangjieKey===input.dataset.cangjieDockey).length===1,'draft');
        const leaves=[...editable.querySelectorAll('[data-cangjie-leaf]')];
        const leaf=goal ? leaves[0] : leaves.at(-1);
        require(leaf && leaf.dataset.cangjieKey && (!goal || leaf.textContent==='目标：'),'caret');
        const point=leaf.dataset.cangjieKey.split(':')[0]+'-'+leaf.textContent.replaceAll('\uFEFF','').length;
        const caret=()=>one([...box.querySelectorAll('[data-cangjie-caret]')]).dataset.cangjiePoint;
        if(goal && caret()!==point){
          const rect=leaf.getBoundingClientRect();
          const clientX=rect.right-1, clientY=rect.top+rect.height/2;
          require(leaf.contains(document.elementFromPoint(clientX,clientY)),'caret');
          for(const type of ['mousedown','mouseup','click']){
            leaf.dispatchEvent(new MouseEvent(type,{view:window,clientX,clientY,button:0,buttons:type==='mousedown'?1:0,detail:1,bubbles:true,cancelable:true}));
          }
          // The editor computes its selection on the next frame. No paste has
          // been sent yet. Let the native poll verify the live caret again.
          if (caret()!==point) return JSON.stringify({wait:true});
        }
        require(caret()===point && document.activeElement===input && value()===(comment?'':r.before),'caret');
        const data=new DataTransfer();data.setData('text/plain',goal?r.text.slice(3):(value()?'\n':'')+r.text);
        input.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
      }else{
        require(!goal,'caret');
        require(!editable.matches(':disabled,[readonly],[aria-readonly=true]'));
        editable.focus();
        if(editable.matches('textarea'))editable.setSelectionRange(editable.value.length,editable.value.length);
        else getSelection().collapse(editable,editable.childNodes.length);
        require(document.activeElement===editable && document.execCommand('insertText',false,(value()?'\n':'')+r.text));
      }
      return JSON.stringify({ok:true});
    }
    if(value()!==desired || button().disabled)return JSON.stringify({wait:true});
    if(comment){const rows=all(owned(one(all(root,'.globalTimeLineWrap'))),':scope > li');require(JSON.stringify(rows.map(text))===r.before);}
    click(button());
    return JSON.stringify({ok:true});
  }catch(reason){return JSON.stringify({error:['draft','ambiguous','rich','caret','login'].includes(reason)?reason:'changed'});}
}
