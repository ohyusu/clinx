// Optional tab storage is a private editing aid, never a task write or authority.
export const planDraftScript = String.raw`
const planDraftLimit=256*1024;
let heldDraft=null,heldRaw=null,draftHeld=false,planPending=false;
const planDraftKey=()=>loaded?'clinx-review-plan-draft:'+token+':'+base+':'+loaded.task.id:null;
function draftNotice(text,error=false){$('draft-status').textContent=text;$('draft-status').classList.toggle('error',error);}
function draftControls(){
 $('draft-remember').disabled=busy||!loaded||draftHeld||!loaded.allowTaskWrites;
 $('draft-forget').disabled=busy||!loaded;
 const requiresReview=heldDraft&&(heldDraft.pending||heldDraft.contractDigest!==loaded?.contractDigest||heldDraft.configDigest!==loaded?.configDigest);
 $('draft-review-row').hidden=!requiresReview;
 $('draft-restore').disabled=busy||!heldDraft||!loaded?.allowTaskWrites||Boolean(requiresReview&&!$('draft-reviewed').checked);
}
function rawPlanFields(){return {claims:$('claims').value,defaultClaim:$('default-claim').value,reason:$('reason').value,obligations:[...$('obligations').children].map(row=>{
 const value=key=>row.querySelector('[data-field="'+key+'"]').value;
 return {id:value('id'),description:value('description'),claims:value('claims'),kind:value('kind'),external:value('external'),checks:[...row.querySelectorAll('.check-choices input:checked')].map(el=>el.value)};
})};}
function parsePlanDraft(raw,taskId){
 if(typeof raw!=='string'||new TextEncoder().encode(raw).byteLength>planDraftLimit)throw new Error('Draft exceeds the 256 KiB limit');
 const d=JSON.parse(raw),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),keys=(v,names)=>object(v)&&Object.keys(v).length===names.length&&names.every(k=>Object.hasOwn(v,k)),text=v=>typeof v==='string'&&v.length<=16384,digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
 if(!keys(d,['version','taskId','contractDigest','configDigest','fields','pending'])||d.version!==1||d.taskId!==taskId||!digest(d.contractDigest)||!digest(d.configDigest)||typeof d.pending!=='boolean')throw new Error('Invalid draft identity or basis');
 const f=d.fields;if(!keys(f,['claims','defaultClaim','reason','obligations'])||!['claims','defaultClaim','reason'].every(k=>text(f[k]))||!Array.isArray(f.obligations)||f.obligations.length>128)throw new Error('Invalid draft fields');
 for(const row of f.obligations)if(!keys(row,['id','description','claims','kind','external','checks'])||!['id','description','claims','external'].every(k=>text(row[k]))||!['checks','external'].includes(row.kind)||!Array.isArray(row.checks)||row.checks.length>128||new Set(row.checks).size!==row.checks.length||!row.checks.every(v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(v)))throw new Error('Invalid draft condition');
 return d;
}
function persistPlanDraft(){
 if(!$('draft-remember').checked)return true;
 if(!loaded||draftHeld)return false;
 try{const raw=JSON.stringify({version:1,taskId:loaded.task.id,contractDigest:loaded.contractDigest,configDigest:loaded.configDigest,fields:rawPlanFields(),pending:planPending});parsePlanDraft(raw,loaded.task.id);sessionStorage.setItem(planDraftKey(),raw);draftNotice(planPending?say('Draft retained with an unconfirmed save. Read the current plan and revision history before retrying.','草稿已保留，并标记保存结果待核对。重试前先读取当前计划和修订历史。'):say('Draft retained in this tab and review session; the task has not been saved.','草稿已保留在此标签页的本次审阅会话中，尚未保存到任务。'));return true;}
 catch(error){draftNotice(say('Draft retention failed. Keep this page open; retry or explicitly turn retention off before saving. ','草稿保留失败。请保持页面打开；保存前重试，或明确关闭保留。')+error.message,true);return false;}
}
function planEdited(){invalidate();persistPlanDraft();}
function readPlanDraft(){
 heldDraft=null;heldRaw=null;draftHeld=false;planPending=false;$('draft-remember').checked=false;$('draft-reviewed').checked=false;$('draft-comparison').hidden=true;
 try{heldRaw=sessionStorage.getItem(planDraftKey());}catch{draftNotice(say('Tab storage unavailable; draft recovery is not active.','标签页存储不可用，草稿恢复未启用。'),true);draftControls();return;}
 if(heldRaw===null){draftNotice(say('Retention is off. Enable it before leaving if you want to keep unfinished edits in this tab.','草稿保留未启用。如需跨页保留未完成修改，请先勾选。'));draftControls();return;}
 draftHeld=true;$('draft-comparison').hidden=false;$('draft-current').textContent=JSON.stringify({defaultClaim:loaded.task.defaultClaim,claims:loaded.task.claims,obligations:loaded.task.obligations},null,2);
 try{heldDraft=parsePlanDraft(heldRaw,loaded.task.id);$('draft-saved').textContent=JSON.stringify(heldDraft.fields,null,2);
 const changed=heldDraft.contractDigest!==loaded.contractDigest||heldDraft.configDigest!==loaded.configDigest;
 draftNotice(heldDraft.pending?say('A prior save may have succeeded. No write was replayed. Compare the current plan and retained draft, and inspect revision history before choosing what to keep.','上次保存可能已经成功，没有重放写入。请比较当前计划与已存草稿，并核对修订历史后决定保留什么。'):changed?say('The agreement or shared configuration changed. Compare before using the retained draft as new edits. No fields were restored automatically.','任务约定或共享配置已变化。请比较后再将已存草稿作为新的编辑内容，未自动恢复字段。'):say('A retained draft is available. Review and restore it, or discard the stored copy to edit the current plan.','发现已存草稿。可核对后恢复，或丢弃已存副本并编辑当前计划。'));
 }catch(error){$('draft-saved').textContent=heldRaw.slice(0,65536);draftNotice(say('Stored draft is invalid; it was not applied or deleted. Preview is limited to 65536 characters. Explicitly discard it to continue editing. ','已存草稿无效，未应用或删除。预览最多 65536 个字符；可显式丢弃后继续编辑。')+error.message,true);}
 draftControls();
}
function forgetPlanDraft(){
 if(busy||!loaded)return false;
 try{sessionStorage.removeItem(planDraftKey());heldDraft=null;heldRaw=null;draftHeld=false;$('draft-remember').checked=false;$('draft-comparison').hidden=true;$('draft-reviewed').checked=false;draftNotice(say('Stored copy removed. Current fields remain; this does not undo a previous task save.','已移除存储副本，当前字段仍保留；这不会撤销此前任务保存。'));setBusy(false);return true;}
 catch{draftNotice(say('Stored copy could not be removed; it may reappear on reload. Current fields remain.','无法移除存储副本，重载后可能再次出现；当前字段仍保留。'),true);return false;}
}
function restorePlanDraft(){
 if(busy||!heldDraft||!loaded?.allowTaskWrites||$('draft-restore').disabled)return;
 const fields=heldDraft.fields;heldDraft=null;heldRaw=null;draftHeld=false;planPending=false;
 $('claims').value=fields.claims;$('default-claim').value=fields.defaultClaim;$('reason').value=fields.reason;$('obligations').replaceChildren();for(const row of fields.obligations)addObligation({},row);
 $('draft-remember').checked=true;$('draft-comparison').hidden=true;$('draft-reviewed').checked=false;invalidate();setBusy(false);persistPlanDraft();
 message(say('Draft applied as edits against the current saved agreement. Review current check definitions and preview again before saving; nothing was submitted.','草稿已作为基于当前已存约定的编辑内容带入。保存前请核对当前检查定义并重新预览；未提交任何内容。'));
}
$('draft-remember').addEventListener('change',()=>{if($('draft-remember').checked)persistPlanDraft();else forgetPlanDraft();});
$('draft-forget').addEventListener('click',forgetPlanDraft);$('draft-restore').addEventListener('click',restorePlanDraft);$('draft-reviewed').addEventListener('change',draftControls);
`;

export function planDraftHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section class="check" aria-labelledby="draft-heading"><h2 id="draft-heading">${t('Keep unfinished plan edits', '保留未完成的计划修改')}</h2><label><input id="draft-remember" type="checkbox">${t('Retain this draft in this tab', '在此标签页保留草稿')}</label><p class="muted">${t('Optional session storage includes entered plan text and check IDs. It stays within this task and review session, is not shared or a backup, and does not survive a new server session. Returning offers a reviewed restore, never an automatic task save.', '可选会话存储包含填写的计划文字和检查 ID，限定当前任务与审阅会话，不共享、不是备份，不跨新服务会话。返回时提供核对后恢复，不自动保存任务。')}</p><p id="draft-status" role="status" aria-live="polite"></p><div id="draft-comparison" hidden><details><summary>${t('Compare current plan and retained edits', '比较当前计划与已存修改')}</summary><h3>${t('Current saved plan', '当前已存计划')}</h3><pre id="draft-current"></pre><h3>${t('Retained editing fields', '已存编辑字段')}</h3><pre id="draft-saved"></pre></details><label id="draft-review-row" hidden><input id="draft-reviewed" type="checkbox">${t('I compared the current records (including prior save history when uncertain) and want to replace the retained draft with edits based on the current agreement.', '我已比较当前记录（保存结果不确定时包括原修订历史），选择将已存草稿替换为基于当前约定的编辑内容。')}</label><button id="draft-restore" type="button" disabled>${t('Use retained draft as edits', '将已存草稿带入编辑')}</button></div><button id="draft-forget" type="button">${t('Discard stored copy; keep current fields', '丢弃存储副本，保留当前字段')}</button></section>`;
}
