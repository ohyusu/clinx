import { reviewAccessScript } from './review-access-ui.js';

// Shared bounded reads, navigation and draft protection. This never stores drafts or submits changes.
export const workbenchClientScript = String.raw`${reviewAccessScript}
async function workbenchJsonRequest(path,options={},recovery={}){
 const read=typeof path==='string'&&/^\/(?:tasks\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\/)?api\//.test(path)&&(options.method===undefined||typeof options.method==='string'&&options.method.toUpperCase()==='GET')&&options.body===undefined,delays=[250,500,1000,1500,2000,2500,3000];
 let retry=0;
 for(;;){
  const response=await fetch(path,options),result=await response.json(),busy=read&&response.status===503&&result?.error==='Review is busy; retry after the current request';
  if(!busy||retry===delays.length||recovery.current?.()===false||options.signal?.aborted)return {response,result,busy};
  recovery.waiting?.();await new Promise(resolve=>setTimeout(resolve,delays[retry++]));
  if(recovery.current?.()===false||options.signal?.aborted)return {response,result,busy};
 }
}
function workbenchWorkEntry(summary,base,taskId){
 if(typeof base!=='string'||base!==''&&!/^\/tasks\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(base)||!summary||typeof summary.taskId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(summary.taskId)||taskId!==undefined&&summary.taskId!==taskId||base!==''&&base!=='/tasks/'+encodeURIComponent(summary.taskId)||!['needs-input','working','reconcile','follow-up','review','handoff','ready'].includes(summary.state)||typeof summary.title!=='string'||typeof summary.description!=='string'||typeof summary.incomplete!=='boolean'||typeof summary.action?.label!=='string'||!summary.action.label.trim()||typeof summary.action?.href!=='string'||/[\u0000-\u001f\u007f]/.test(summary.action.href))return null;
 try{
  const url=new URL(summary.action.href,location.origin);
  if(url.origin!==location.origin||url.username||url.password||!url.pathname.startsWith(base+'/')||!/^\/(?:work|agent|continuation|investigation|agreement|results|team|scenarios|plan|observations|attachment|scenario-observations|execution|comparison|diagnostic-comparison)?$/.test(url.pathname.slice(base.length)))return null;
  for(const params of [url.searchParams,new URLSearchParams(url.hash.slice(1))])for(const key of params.keys())if(/token|password|secret|credential|authorization/i.test(key))return null;
  return {href:url.pathname+url.search+url.hash,label:summary.action.label,state:summary.state};
 }catch{return null;}
}
(()=>{
 if(typeof MutationObserver==='undefined'||!document.addEventListener)return;
 // A renewed local access URL may change only the fragment. Reload before page
 // routers consume it; normal bootstrap then checks the new token and selectors.
 // Keep beforeunload protection active and never persist or submit drafts here.
 window.addEventListener('hashchange',event=>{if(window.clinxAccess?.active||!new URLSearchParams(location.hash.slice(1)).get('token'))return;event.stopImmediatePropagation();location.reload();},true);
 const forms=new Map(),zh=document.documentElement.lang==='zh-CN';
 const say=(en,cn)=>zh?cn:en,byId=id=>document.getElementById(id);
 // Only the explicit return link restores a tab-local filter. The sidebar's
 // workspace entry and brand remain unfiltered. Never restore arbitrary URLs.
 const workspaceReturn=byId('wb-workspace-return');
 if(workspaceReturn)try{const raw=sessionStorage.getItem('clinx-review-task-filter');if(raw&&raw.length<=2000){const params=new URLSearchParams(raw),query=params.get('q'),state=params.get('state'),valid=[...params.keys()].every(key=>key==='q'||key==='state')&&params.getAll('q').length<=1&&params.getAll('state').length<=1&&(!params.has('q')||Boolean(query?.trim())&&query.length<=200&&!/[\u0000-\u001f\u007f]/.test(query))&&(!params.has('state')||['active','blocked','handoff','unknown','attention'].includes(state));if(valid){workspaceReturn.href='/?'+params.toString();workspaceReturn.textContent=say('Back to requirement list','返回需求列表');workspaceReturn.title=say('Keep the last search words and recorded-state filter','保留上次关键词与交接状态筛选');}}}catch{}
 // Mirror only task names already rendered by this page after its authenticated read.
 // Placeholder headings are never promoted into task context, and names are not persisted.
 const taskContext=byId('wb-task-context'),titleSource=taskContext?.dataset.titleSource?byId(taskContext.dataset.titleSource):null,titleReady=taskContext?.dataset.titleReadySource?byId(taskContext.dataset.titleReadySource):null;
 if(taskContext&&titleSource){const fallback=taskContext.textContent||say('Current requirement','当前需求'),sync=()=>{if(titleReady?.hidden)return;const title=titleSource.textContent?.trim();taskContext.textContent=title||fallback;taskContext.title=title||fallback;};new MutationObserver(sync).observe(titleSource,{childList:true,subtree:true,characterData:true});if(titleReady)new MutationObserver(sync).observe(titleReady,{attributes:true,attributeFilter:['hidden']});}

 const bytes=form=>JSON.stringify([...form.querySelectorAll('input,textarea,select')].filter(el=>!el.hasAttribute('data-draft-ignore')&&!['submit','button','reset'].includes(el.type)).map(el=>[el.id||el.dataset.field||el.name||'',el.type,['checkbox','radio'].includes(el.type)?el.checked:el.value]));
 function enroll(){for(const form of document.querySelectorAll('form[data-track-draft]'))if(!forms.has(form.id))forms.set(form.id,{form,baseline:bytes(form)});}
 function dirty(id){enroll();const item=forms.get(id);return Boolean(item&&item.baseline!==bytes(item.form));}
 function changed(){enroll();return [...forms].filter(([id])=>dirty(id));}
 function show(){const entries=changed(),bar=byId('wb-unsaved');if(bar)bar.hidden=entries.every(([,item])=>item.form.dataset.draftNotice==='inline');for(const [id,item]of forms)item.form.dataset.unsaved=String(dirty(id));}
 let pendingReplace,approvedReplace,pendingDecision;
 window.clinxDraft={
  hasChanges(){return changed().length>0;},
  reset(id){enroll();const item=forms.get(id);if(item)item.baseline=bytes(item.form);show();},
  dirty,
  confirmReplace(id){return !dirty(id)||window.confirm(say('Replace the unsaved changes on this page? Cancel to keep editing.','当前修改尚未保存。是否替换这些修改？取消可继续编辑。'));},
  confirmReplaceAsync(id){const dialog=byId('wb-discard-dialog');if(pendingReplace||pendingDecision||dialog?.open)return false;if(!dirty(id))return true;if(!dialog?.showModal)return window.clinxDraft.confirmReplace(id);return new Promise(resolve=>{pendingDecision=resolve;try{dialog.showModal();}catch{pendingDecision=null;resolve(false);}});}
 };
 enroll();
 window.addEventListener('beforeunload',event=>{if(!window.clinxAccess?.reloading?.()&&changed().length){event.preventDefault();event.returnValue='';}});
 document.addEventListener('input',show);document.addEventListener('change',show);
 document.addEventListener('click',event=>{const button=event.target.closest?.('[data-replace-draft]');if(!button||!dirty(button.dataset.replaceDraft))return;if(approvedReplace===button){approvedReplace=null;return;}const dialog=byId('wb-discard-dialog');if(dialog?.showModal){event.preventDefault();event.stopImmediatePropagation();if(pendingReplace||pendingDecision||dialog.open)return;pendingReplace=button;dialog.showModal();}else if(!window.clinxDraft.confirmReplace(button.dataset.replaceDraft)){event.preventDefault();event.stopImmediatePropagation();}},true);
 document.addEventListener('invalid',event=>{for(let p=event.target.parentElement;p;p=p.parentElement){if(p.tagName==='DETAILS')p.open=true;if(p.hidden)p.hidden=false;}},true);
 function initCommandPalette(){
  const openButton=byId('wb-command-open'),dialog=byId('wb-command-dialog'),closeButton=byId('wb-command-close'),search=byId('wb-command-search'),list=byId('wb-command-list'),status=byId('wb-command-status');
  if(!openButton||!dialog||!closeButton||!search||!list||typeof dialog.showModal!=='function'||typeof dialog.close!=='function'||typeof list.replaceChildren!=='function')return;
  let commands=[],filtered=[],selected=0,returnFocus=null;
  const cleanLabel=value=>String(value||'').replace(/\s+/g,' ').trim(),numericLabel=text=>/\p{N}/u.test(text)&&/^[\p{N}\s.,+\-−%]+$/u.test(text);
  const label=anchor=>{const accessible=cleanLabel(anchor.getAttribute?.('aria-label'));if(accessible)return accessible;const strong=cleanLabel(anchor.querySelector?.('strong')?.textContent);return strong&&!numericLabel(strong)?strong:cleanLabel(anchor.textContent);};
  const unavailable=anchor=>{for(let el=anchor;el;el=el.parentElement)if(el.hidden||el.disabled||el.getAttribute?.('aria-disabled')==='true'||el.getAttribute?.('aria-hidden')==='true'||el.hasAttribute?.('inert'))return true;return false;};
  const hrefOf=anchor=>{const raw=anchor?.getAttribute?.('href')||anchor?.href||'';if(!raw||raw==='#')return null;try{const url=new URL(raw,location.href);if(url.origin!==location.origin||url.username||url.password||!['http:','https:'].includes(url.protocol))return null;for(const params of [url.searchParams,new URLSearchParams(url.hash.slice(1))])for(const key of params.keys())if(/token|password|secret|credential|authorization/i.test(key))return null;return url.pathname+url.search+url.hash;}catch{return null;}};
  function collect(){
   const candidates=[];
   for(const anchor of document.querySelectorAll('a[href]')){
    if(unavailable(anchor)||anchor.closest?.('#wb-command-dialog')||anchor.closest?.('#home-activity-list')||anchor.classList?.contains('wb-skip')||anchor.hasAttribute?.('download'))continue;
    const href=hrefOf(anchor),text=label(anchor);if(!href||!text||numericLabel(text)||text.length>100)continue;
    const primary=['home-next-action','review-next','scenario-primary'].includes(anchor.id)||anchor.classList?.contains('primary-link'),nav=anchor.classList?.contains('wb-nav-item');
    candidates.push({anchor,href,label:text,kind:primary?say('Next action','下一步'):nav?say('Page','页面'):say('Action','操作'),priority:primary?0:nav?1:2});
   }
   const seen=new Set();commands=candidates.sort((a,b)=>a.priority-b.priority||a.label.localeCompare(b.label)).filter(item=>{if(seen.has(item.href))return false;seen.add(item.href);return true;}).slice(0,80);
  }
  function render(){
   const query=String(search.value||'').trim().toLocaleLowerCase();filtered=commands.filter(item=>!query||(item.label+' '+item.kind).toLocaleLowerCase().includes(query));selected=Math.max(0,Math.min(selected,Math.max(filtered.length-1,0)));list.replaceChildren();
   for(const [index,item] of filtered.entries()){const button=document.createElement('button');button.type='button';button.className='wb-command-option';button.tabIndex=-1;button.setAttribute('role','option');button.setAttribute('aria-selected',String(index===selected));button.id='wb-command-option-'+index;const title=document.createElement('span'),meta=document.createElement('small');title.textContent=item.label;meta.textContent=item.kind;button.append(title,meta);button.addEventListener('click',event=>choose(index,event));list.append(button);}
   if(filtered.length)search.setAttribute('aria-activedescendant','wb-command-option-'+selected);else search.removeAttribute('aria-activedescendant');
   if(!filtered.length){const empty=document.createElement('p');empty.className='wb-command-empty';empty.textContent=say('No matching pages or actions.','没有匹配的页面或操作。');list.append(empty);}
   if(status)status.textContent=filtered.length?say(filtered.length+' result'+(filtered.length===1?'':'s'),filtered.length+' 个结果'):say('Try a different search.','换个关键词试试。');
  }
  function move(delta){if(!filtered.length)return;selected=(selected+delta+filtered.length)%filtered.length;render();document.getElementById('wb-command-option-'+selected)?.scrollIntoView?.({block:'nearest'});}
  function close(){if(dialog.open)dialog.close();search.setAttribute('aria-expanded','false');(returnFocus?.isConnected===false?openButton:returnFocus||openButton).focus?.();}
  function choose(index,event){
   const item=filtered[index];if(!item||unavailable(item.anchor)||hrefOf(item.anchor)!==item.href)return;
   const modified=Boolean(event?.metaKey||event?.ctrlKey||event?.shiftKey||event?.altKey);close();
   // Reuse the original link and its page guard. Cross-document navigation keeps
   // the shared beforeunload protection; adding another dialog would ask twice.
   if(modified&&typeof MouseEvent==='function')item.anchor.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,metaKey:!!event.metaKey,ctrlKey:!!event.ctrlKey,shiftKey:!!event.shiftKey,altKey:!!event.altKey}));else item.anchor.click();
  }
  function open(){if(byId('wb-discard-dialog')?.open)return;returnFocus=document.activeElement;collect();selected=0;search.value='';render();dialog.showModal();search.setAttribute('aria-expanded','true');search.focus?.();}
  openButton.addEventListener('click',open);closeButton.addEventListener('click',close);dialog.addEventListener('cancel',event=>{event.preventDefault();close();});search.addEventListener('input',()=>{selected=0;render();});
  document.addEventListener('keydown',event=>{if(event.defaultPrevented||event.isComposing)return;if((event.metaKey||event.ctrlKey)&&event.key?.toLowerCase()==='k'){event.preventDefault();if(dialog.open)close();else open();return;}if(!dialog.open)return;if(event.key==='Escape'){event.preventDefault();close();}else if(event.key==='ArrowDown'){event.preventDefault();move(1);}else if(event.key==='ArrowUp'){event.preventDefault();move(-1);}else if(event.key==='Enter'&&(document.activeElement===search||document.activeElement?.classList?.contains('wb-command-option'))){event.preventDefault();choose(selected,event);}});
 }

 function initWorkspaceNavigation(){
  const list=byId('wb-work-list'),workspaceName=byId('wb-workspace-name'),currentEntry=byId('wb-task-current');
  const workspace=list?.dataset.workList==='true'&&workspaceName?.dataset.workspaceName==='true';
  if(!workspace&&!currentEntry)return;
  let access='';try{access=new URLSearchParams(location.hash.slice(1)).get('token')||sessionStorage.getItem('clinx-review-token')||'';}catch{}
  const note=text=>{if(!workspace)return;const p=document.createElement('p');p.className='wb-work-list-note';p.textContent=text;list.replaceChildren(p);};
  if(!access){note(say('Open your workspace access link.','请使用工作台访问链接。'));return;}
  const controller=new AbortController(),current=/^\/tasks\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})(?:\/|$)/.exec(location.pathname)?.[1];
  const entries=new Map(),summaries=new Map(),reads=new Map();let navigationVersion=0;
  window.addEventListener('pagehide',()=>{navigationVersion++;controller.abort();},{once:true});
  const request=async path=>{const {response,result}=await workbenchJsonRequest(path,{headers:{Authorization:'Bearer '+access},signal:controller.signal},{current:()=>!controller.signal.aborted});if(!response.ok)throw Error('Navigation read unavailable');return result;};
  const read=base=>{let pending=reads.get(base);if(!pending){pending=request(base+'/api/work-summary').finally(()=>reads.delete(base));reads.set(base,pending);}return pending;};
  const update=(base,id,summary)=>{
   if(controller.signal.aborted)return null;const entry=workbenchWorkEntry(summary,base,id);summaries.set(base,summary);
   for(const anchor of entries.get(base)||[]){anchor.href=entry?.href||base+'/';anchor.dataset.workState=entry?.state||'reconcile';if(entry)anchor.setAttribute('aria-label',entry.label+' · '+anchor.textContent.trim());else anchor.removeAttribute('aria-label');}
   return entry;
  };
  // The results page owns one shared feedback guard for replies, candidates and observations.
  // Its pending/unknown state is stronger than form dirtiness and must survive an async read.
  const protectedWorkNavigation=()=>{
   let blocked=false;
   try{if(typeof nativeGoalNavigationProtected!=='function')return false;blocked=nativeGoalNavigationProtected()!==false;}catch{blocked=true;}
   if(!blocked)return false;
   try{const state=byId('results-state');if(state)state.textContent=say('Keep or finish the unsaved or unconfirmed edits before leaving this result. Your current selection is unchanged.','当前有未保存或尚未确认的编辑，请先保存或处理后再离开这份成果。当前选择保持不变。');}catch{}
   return true;
  };
  const bind=(anchor,base,id)=>{
   anchor.dataset.openingLabel=say('Opening…','正在打开…');
   const group=entries.get(base)||new Set();group.add(anchor);entries.set(base,group);
   if(summaries.has(base))update(base,id,summaries.get(base));
   anchor.addEventListener('click',async event=>{
    if(event.defaultPrevented||event.button!==undefined&&event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();const version=++navigationVersion;if(protectedWorkNavigation()){anchor.removeAttribute('aria-busy');return;}anchor.setAttribute('aria-busy','true');
    try{const summary=await read(base);if(controller.signal.aborted||version!==navigationVersion||window.clinxAccess?.reloading?.()||protectedWorkNavigation())return;const entry=update(base,id,summary);location.assign(entry?.href||base+'/');}
    catch{if(controller.signal.aborted||version!==navigationVersion||window.clinxAccess?.reloading?.()||protectedWorkNavigation())return;update(base,id,null);location.assign(base+'/');}
    finally{anchor.removeAttribute('aria-busy');}
   });
  };
  // The home list already reads these summaries. Reuse those facts without a
  // second background scan; any explicit navigation reads the current state again.
  window.clinxWorkNavigation={update(id,summary){if(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id))update('/tasks/'+encodeURIComponent(id),id,summary);}};
  if(currentEntry&&typeof currentEntry.dataset.workEntryBase==='string'){
   const base=currentEntry.dataset.workEntryBase;bind(currentEntry,base,current);
   if(taskContext)bind(taskContext,base,current);
   read(base).then(summary=>update(base,current,summary)).catch(()=>update(base,current,null));
  }
  if(!workspace)return;
  const linkFor=(id,title,recovery=false)=>{const a=document.createElement('a'),label=document.createElement('span');a.className='wb-work-link';a.href='/tasks/'+encodeURIComponent(id)+(recovery?'/recovery':'/');label.textContent=title;a.title=title;a.append(label);if(!recovery)bind(a,'/tasks/'+encodeURIComponent(id),id);if(id===current){a.setAttribute('aria-current','page');if(taskContext)new MutationObserver(()=>{const text=taskContext.textContent?.trim();if(text){label.textContent=text;a.title=text;}}).observe(taskContext,{childList:true,subtree:true,characterData:true});}return a;};
  request('/api/tasks?limit=12').then(data=>{
   if(controller.signal.aborted)return;if(!Array.isArray(data.tasks))throw Error('Invalid navigation response');
   const rows=data.tasks.filter(row=>row&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(row.id)&&(typeof row.title==='string'&&row.title.trim()||row.recovery)).slice(0,12);
   if(current&&!rows.some(row=>row.id===current))rows.splice(11);
   list.replaceChildren();
   if(current&&!rows.some(row=>row.id===current))list.append(linkFor(current,taskContext?.textContent?.trim()||say('Current work','当前工作')));
   for(const row of rows)list.append(linkFor(row.id,row.title?.trim()||row.id,Boolean(row.recovery)));
   if(!rows.length&&!current)note(data.issues?.length?say('Some work could not be read. Open the list to inspect it.','部分工作暂时无法读取，可打开列表查看。'):say('New work will appear here.','创建的工作会出现在这里。'));
  }).catch(()=>{if(!controller.signal.aborted)note(say('Open the work list to try again.','打开工作列表重新读取。'));});
  request('/api/workspace/entry').then(data=>{
   if(controller.signal.aborted)return;const state=data.workspace;
   workspaceName.textContent=state?.state==='recorded'&&typeof state.name==='string'?state.name:state?.state==='absent'?say('Connect a project','接入工程'):say('Check project setup','核对工程');
   workspaceName.title=workspaceName.textContent;
  }).catch(()=>{if(!controller.signal.aborted)workspaceName.textContent=say('Current project','当前工程');});
 }
 function ready(){
  const dialog=byId('wb-discard-dialog');if(dialog){const settle=accepted=>{const button=pendingReplace,decision=pendingDecision;pendingReplace=null;pendingDecision=null;dialog.close();if(decision)decision(accepted);if(accepted&&button){approvedReplace=button;button.click();approvedReplace=null;}};byId('wb-keep-editing').onclick=()=>settle(false);byId('wb-replace-draft').onclick=()=>settle(true);dialog.addEventListener('cancel',()=>settle(false));}
  enroll();show();for(const {form}of forms.values())new MutationObserver(show).observe(form,{childList:true,subtree:true});
  const back=byId('wb-return-draft');if(back)back.onclick=()=>changed().find(([,item])=>item.form.dataset.draftNotice!=='inline')?.[1].form.scrollIntoView({block:'start',behavior:'auto'});
  const source=byId('message'),toast=byId('wb-action-message');if(source&&toast)new MutationObserver(()=>{const text=source.textContent||'',error=source.classList.contains('error');toast.hidden=!(error||/saved|copied|archived|已保存|已归档|已复制|保存成功/i.test(text));toast.textContent=text;toast.classList.toggle('error',error);}).observe(source,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class']});
  initCommandPalette();initWorkspaceNavigation();
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
})();
`;
