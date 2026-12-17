import { sessionDraftScript } from './review-session-draft.js';

export const reviewProgressScript =
  `${sessionDraftScript}\n` +
  String.raw`
let progressBasis=null,progressPending=null,progressBusy=false,progressReading=false,progressLoaded=false,progressConflict=false,progressAllowed=false,progressStorageBad=false,progressLegacyRoles=false;
const progressBaseFields=['state','summary','next','blockers','focus'],progressRoles=['owner','reviewer','recipient'],progressFields=[...progressBaseFields,...progressRoles];
function progressResponsibility(fields){return Object.fromEntries(progressRoles.map(key=>[key,(fields[key]||'').trim()]).filter(([,value])=>value));}
function progressRoleText(roles){return progressRoles.filter(key=>roles?.[key]).map(key=>({owner:say('Owner','负责人'),reviewer:say('Reviewer','审阅人'),recipient:say('Hand off to','接手人')})[key]+': '+roles[key]).join(' · ');}
const progressDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const validProgressBasis=value=>draftKeys(value,['expectedSequence','expectedPreviousDigest','expectedBindingDigest'])&&Number.isInteger(value.expectedSequence)&&value.expectedSequence>=0&&value.expectedSequence<=99999999&&(value.expectedPreviousDigest===null||progressDigest(value.expectedPreviousDigest))&&progressDigest(value.expectedBindingDigest);
function validProgressDraft(data){
 if(!draftKeys(data,['version','fields','basis','pending'])||![1,2].includes(data.version)||!draftKeys(data.fields,data.version===1?progressBaseFields:progressFields)||!progressBaseFields.every(key=>typeof data.fields[key]==='string'&&data.fields[key].length<=16384)||data.version===2&&!progressRoles.every(key=>typeof data.fields[key]==='string'&&data.fields[key].length<=160))return false;
 if(!['active','blocked','handoff'].includes(data.fields.state)||!['discover','contract','build','verify','learn'].includes(data.fields.focus)||data.basis!==null&&!validProgressBasis(data.basis))return false;
 if(data.pending!==null){const p=data.pending;if(!draftKeys(p,['expectedSequence','expectedPreviousDigest','expectedBindingDigest','note'])||!validProgressBasis(progressBasisOf(p)))return false;const n=p.note,hasRoles=n&&Object.hasOwn(n,'responsibility');if(!draftKeys(n,hasRoles?[...progressBaseFields,'responsibility']:progressBaseFields)||hasRoles&&(!n.responsibility||typeof n.responsibility!=='object'||Array.isArray(n.responsibility)||Object.keys(n.responsibility).some(key=>!progressRoles.includes(key))||JSON.stringify(n.responsibility)!==JSON.stringify(progressResponsibility(data.fields)))||!['state','summary','next','focus'].every(key=>n[key]===data.fields[key])||!Array.isArray(n.blockers)||JSON.stringify(n.blockers)!==JSON.stringify(data.fields.blockers.split('\n').map(x=>x.trim()).filter(Boolean)))return false;}
 return true;
}
function progressBasisOf(data){return {expectedSequence:data.expectedSequence,expectedPreviousDigest:data.expectedPreviousDigest,expectedBindingDigest:data.expectedBindingDigest};}
function progressText(text,error=false){$('progress-status').textContent=text;$('progress-status').classList.toggle('error',error);$('progress-error-details').hidden=true;}
function progressError(text,error){progressText(text,true);$('progress-error-text').textContent=error.message;$('progress-error-details').hidden=false;}
const progressStore=sessionDraftStore('progress',token+':'+apiBase,validProgressDraft,action=>{
 progressStorageBad=action==='read';$('progress-storage-reset').hidden=!progressStorageBad;
 $('progress-storage-note').textContent=say('Tab recovery is unavailable. Keep this page open to preserve your text.','标签页草稿恢复不可用，请保持页面打开以保留文字。');
});
let progressHasDraft=Boolean(progressStore.read());
function progressValues(){return Object.fromEntries(progressFields.map(key=>[key,$('progress-'+key).value]));}
function progressRemember(){if(!progressLoaded)return;progressHasDraft=true;const fields=progressValues();progressStore.save({version:progressLegacyRoles?1:2,fields:progressLegacyRoles?Object.fromEntries(progressBaseFields.map(key=>[key,fields[key]])):fields,basis:progressBasis,pending:progressPending});}
function progressFill(fields){for(const key of progressFields)$('progress-'+key).value=fields[key]||'';}
function progressLoadFields(data){const note=data.checkpoint?.note;progressFill(note?{...note,...note.responsibility,blockers:note.blockers.join('\n')}:{state:'active',summary:'',next:'',blockers:'',focus:({implementation:'build',design:'contract',diagnosis:'discover',review:'verify'})[data.task.mode]||'discover'});progressBasis=progressBasisOf(data);progressLoaded=true;progressConflict=false;window.clinxDraft?.reset('progress-form');}
function progressControls(){
 $('progress-open').textContent=progressHasDraft?say('Continue progress draft','继续编辑进展'):say('Update progress','更新进展');$('progress-open').setAttribute('aria-expanded',String(!$('progress-editor').hidden));
 $('progress-fields').disabled=progressBusy||!progressLoaded||Boolean(progressPending)||progressLegacyRoles||!progressAllowed;
 $('progress-save').disabled=progressBusy||!progressAllowed||!progressBasis||progressConflict||progressStorageBad;
 $('progress-save').textContent=progressBusy?(progressReading?say('Reading…','正在读取…'):say('Saving…','正在保存…')):progressPending?say('Check last save','核对上次保存'):say('Save progress','保存进展');
 $('progress-read-latest').hidden=!progressConflict;$('progress-read-latest').disabled=progressBusy;
 $('progress-close').disabled=progressBusy;$('progress-discard').disabled=progressBusy||Boolean(progressPending);
 $('progress-storage-reset').disabled=progressBusy;
}
function progressAccess(allowed){progressAllowed=Boolean(allowed);$('progress-open').hidden=!progressAllowed;progressControls();}
function showProgressLatest(data){
 const record=data.checkpoint,state=({active:say('In progress','进行中'),blocked:say('Blocked','受阻'),handoff:say('Ready to hand off','待交接')})[record?.note.state];$('progress-latest').hidden=false;
 $('progress-latest-text').textContent=record?say('Saved: ','保存于：')+new Date(record.createdAt).toLocaleString()+(state?'\n'+say('Status: ','状态：')+state:'')+'\n'+record.note.summary+'\n'+say('Next: ','下一步：')+record.note.next+(progressRoleText(record.note.responsibility)?'\n'+progressRoleText(record.note.responsibility):'')+(record.note.blockers.length?'\n'+say('Blocked by: ','阻塞：')+record.note.blockers.join('\n'):''):say('No progress has been saved yet.','目前尚无已保存进展。');
}
async function openProgress(){
 if(progressBusy)return;
 showPanel('overview-panel');$('progress-editor').hidden=false;progressControls();$('progress-editor').scrollIntoView({block:'start'});
 if(progressLoaded){$('progress-summary').focus();return;}
 progressBusy=true;progressReading=true;progressControls();progressText(say('Reading current progress…','正在读取当前进展…'));
 const retained=progressStore.read();
 if(retained){progressFill(retained.fields);progressBasis=retained.basis;progressPending=retained.pending;progressLegacyRoles=retained.version===1;progressLoaded=true;}
 try{
  const data=await api('/api/progress');progressAllowed=data.allowTaskWrites;
  if(retained){
   if(progressLegacyRoles){for(const key of progressRoles)$('progress-'+key).value=data.checkpoint?.note.responsibility?.[key]||'';progressLegacyRoles=false;}
   progressConflict=!progressPending&&JSON.stringify(progressBasis)!==JSON.stringify(progressBasisOf(data));
   if(progressConflict)showProgressLatest(data);
   progressText(progressPending?say('Your text is restored. Check the last save before editing; nothing has been resent.','已恢复文字。请先核对上次保存再继续编辑，尚未重新提交。'):progressConflict?say('Your draft is restored. Progress or inputs have changed; read the latest records before saving.','草稿已恢复，进展或任务输入已有变化；保存前请读取最新记录。'):say('Your unfinished draft is restored.','已恢复未完成的草稿。'));
  }else{
   progressLoadFields(data);progressText(say('Describe the current situation for whoever continues this task.','写清当前情况，方便下一位接手。'));
  }
 }catch(error){progressConflict=!progressPending;progressError(say('Could not read current progress. Your text is kept.','暂时无法读取当前进展，已保留填写内容。'),error);}
 finally{progressBusy=false;progressReading=false;progressControls();$('progress-summary').focus();}
}
async function readLatestProgress(){
 if(progressBusy||progressPending)return;
 progressBusy=true;progressReading=true;progressControls();progressText(say('Reading latest progress…','正在读取最新进展…'));
 try{const data=await api('/api/progress'),fresh=!progressLoaded;if(fresh)progressLoadFields(data);if(progressLegacyRoles){for(const key of progressRoles)$('progress-'+key).value=data.checkpoint?.note.responsibility?.[key]||'';progressLegacyRoles=false;}showProgressLatest(data);progressBasis=progressBasisOf(data);progressAllowed=data.allowTaskWrites;progressConflict=false;progressLoaded=true;if(!fresh)progressRemember();progressText(fresh?say('Current progress is loaded. Review it before making changes.','已读取当前进展，请核对后再修改。'):say('Latest records are shown below. Your text is unchanged; review both before saving.','下方已展示最新记录，你填写的文字保持不变；对照确认后可保存。'));}
 catch(error){progressError(say('Could not read latest progress. Your text is kept.','读取最新进展失败，已保留你的文字。'),error);}
 finally{progressBusy=false;progressReading=false;progressControls();}
}
async function saveProgress(event){
 event?.preventDefault();if(progressBusy||!progressAllowed||!progressBasis||progressConflict||progressStorageBad||progressLegacyRoles&&!progressPending)return;
 if(!progressPending){
  if(!$('progress-form').reportValidity())return;
  const fields=progressValues(),blockers=fields.blockers.split('\n').map(x=>x.trim()).filter(Boolean);
  if(!fields.summary.trim()||!fields.next.trim()){progressText(say('Add the progress and the next step.','请填写当前进展和下一步。'),true);return;}
  if(fields.state==='blocked'&&!blockers.length){progressText(say('Describe what is blocking the task.','请说明任务卡在哪里。'),true);$('progress-blockers').focus();return;}
  const baseFields=Object.fromEntries(progressBaseFields.map(key=>[key,fields[key]]));progressPending={...progressBasis,note:{...baseFields,blockers,responsibility:progressResponsibility(fields)}};progressRemember();
 }
 progressBusy=true;progressControls();progressText(say('Saving progress…','正在保存进展…'));
 try{
  const result=await api('/api/progress',{method:'POST',body:JSON.stringify(progressPending)});
  progressPending=null;progressBasis=null;progressLegacyRoles=false;progressLoaded=false;progressHasDraft=false;progressStore.clear();window.clinxDraft?.reset('progress-form');$('progress-editor').hidden=true;
  const savedMessage=result.alreadyRecorded?say('This progress is already saved. No duplicate record was added.','这份进展已经保存，未重复记录。'):say('Progress saved. It will be included in the next handoff.','进展已保存，下次交接会带上这份记录。');
  $('progress-open').focus();
  try{await refresh();message(savedMessage);}catch{message(say('Progress was saved, but the overview could not refresh. Refresh records to see it.','进展已经保存，但概览刷新失败。请刷新记录查看。'),true);}
 }catch(error){
  if(error.status>=400&&error.status<500){progressPending=null;progressConflict=error.status===409;}
  progressRemember();progressError(progressPending?say('Save result is unknown. Your text is kept; use “Check last save” to recover safely.','保存结果暂未确定，文字已保留。点击“核对上次保存”可继续处理。'):progressConflict?say('Progress or task inputs changed. Your text is kept; read the latest records before saving.','进展或任务输入已变化，文字已保留。读取最新记录后再保存。'):say('Progress was not saved. Your text is kept; check the fields or session access before retrying.','进展未保存，文字已保留。请检查填写内容或会话权限后重试。'),error);
 }finally{progressBusy=false;progressControls();}
}
$('progress-open').onclick=openProgress;
$('progress-form').addEventListener('submit',saveProgress);
$('progress-form').addEventListener('input',()=>{progressRemember();progressText(say('Draft only. Save when ready to share the progress with the next handoff.','当前为草稿，准备好后保存到任务交接记录。'));});
$('progress-read-latest').onclick=readLatestProgress;
$('progress-close').onclick=()=>{if(progressBusy)return;progressRemember();$('progress-editor').hidden=true;progressControls();$('progress-open').focus();};
$('progress-discard').onclick=async()=>{if(progressBusy||progressPending||!await window.clinxDraft?.confirmReplaceAsync('progress-form'))return;if(!progressStore.clear())return;progressLoaded=false;progressBasis=null;progressLegacyRoles=false;progressConflict=false;progressHasDraft=false;window.clinxDraft?.reset('progress-form');$('progress-editor').hidden=true;progressControls();$('progress-open').focus();};
$('progress-storage-reset').onclick=()=>{if(progressBusy||!progressStore.clear())return;progressStorageBad=false;$('progress-storage-reset').hidden=true;$('progress-storage-note').textContent=say('Stored copy removed. Text on this page is unchanged.','已移除存储副本，页面文字仍然保留。');progressRemember();progressControls();};
`;

export function reviewProgressHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<style>
.progress-editor{border:1px solid #d6cee9;border-radius:12px;padding:22px;background:#fff;box-shadow:0 4px 18px #3a23600a;margin-bottom:24px}.clinx-app #progress-form{padding:0;margin:0;border:0;background:transparent;box-shadow:none}.progress-editor #progress-blockers{min-height:68px}.progress-editor h2{margin:0;font-size:18px}.progress-editor>p{margin:8px 0 18px}.progress-editor .progress-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.progress-editor textarea{min-height:96px;resize:vertical}.progress-editor label{display:block}.progress-editor label>span{display:block;font-weight:600;margin-bottom:7px}.progress-editor .progress-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-top:1px solid #e8eaf0;padding-top:16px;margin-top:16px}.progress-editor .progress-actions .progress-dismiss{margin-left:auto}.progress-editor fieldset{border:0;padding:0;margin:0}.progress-editor pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}.progress-role-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.progress-role-grid input{width:100%}@media(max-width:700px){.progress-role-grid{grid-template-columns:1fr}}.task-heading-actions{display:flex;gap:10px;flex-shrink:0;flex-wrap:wrap}@media(max-width:700px){.progress-editor .progress-grid{grid-template-columns:1fr}.progress-editor{padding:16px}.task-heading-actions{width:100%}}
</style><section id="progress-editor" class="progress-editor" hidden aria-labelledby="progress-heading">
<h2 id="progress-heading">${t('Update progress', '更新进展')}</h2><p class="muted">${t('Help the next person understand what is done, what is blocked and what comes next.', '让接手人看懂：做到哪了，卡在哪里，下一步做什么。')}</p>
<form id="progress-form" data-track-draft data-draft-notice="inline"><fieldset id="progress-fields" disabled>
<label><span>${t('Current status', '当前状态')}</span><select id="progress-state" required><option value="" disabled selected>${t('Current status not loaded', '尚未读取当前状态')}</option><option value="active">${t('In progress', '进行中')}</option><option value="blocked">${t('Blocked', '受阻')}</option><option value="handoff">${t('Ready to hand off', '待交接')}</option></select></label>
<div class="progress-grid"><label><span>${t('Progress so far', '当前进展')}</span><textarea id="progress-summary" required maxlength="16384" placeholder="${t('What changed? What is still unfinished?', '已经完成什么？还有什么未完成？')}"></textarea></label><label><span>${t('Next step', '下一步')}</span><textarea id="progress-next" required maxlength="16384" placeholder="${t('What should the next person or AI do first?', '接下来的人或 AI 应该先做什么？')}"></textarea></label></div>
<label><span>${t('Blockers or decisions needed (optional)', '阻塞或待决策事项（可选）')}</span><textarea id="progress-blockers" maxlength="16384" rows="2" placeholder="${t('One item per line. Required when blocked.', '每行一条，状态为“受阻”时必填。')}"></textarea></label>
<details id="progress-responsibility"><summary>${t('Responsibility and handoff (optional)', '协作责任与接手人（可选）')}</summary><p class="muted">${t('Record the agreed person or team. Saving does not notify them or change access.', '填写任务约定的姓名或团队名称；保存不会通知对方，也不改变访问权限。')}</p><div class="progress-role-grid">${[
    ['owner', t('Task owner', '负责人')],
    ['reviewer', t('Result reviewer', '审阅人')],
    ['recipient', t('Hand off to', '接手人')],
  ]
    .map(
      ([key, label]) =>
        `<label><span>${label}</span><input id="progress-${key}" maxlength="160" autocomplete="off" placeholder="${t('Person or team (optional)', '姓名或团队（可选）')}"></label>`,
    )
    .join('')}</div></details>
<details><summary>${t('Handoff focus', '交接重点')}</summary><label>${t('Next area of work', '接下来的工作重点')}<select id="progress-focus">${[
    ['discover', t('Understand the requirement', '理解需求')],
    ['contract', t('Agree scope and design', '明确范围与设计')],
    ['build', t('Implement', '实现')],
    ['verify', t('Verify', '验证')],
    ['learn', t('Capture learnings', '沉淀经验')],
  ]
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join('')}</select></label></details>
</fieldset><p id="progress-status" role="status" aria-live="polite"></p><details id="progress-error-details" hidden><summary>${t('Error details', '查看错误详情')}</summary><pre id="progress-error-text"></pre></details><section id="progress-latest" hidden><h3>${t('Latest saved progress', '最新已保存进展')}</h3><pre id="progress-latest-text"></pre></section>
<div class="progress-actions"><button id="progress-save" type="submit" class="primary" disabled>${t('Save progress', '保存进展')}</button><button id="progress-read-latest" type="button" hidden>${t('Read latest progress', '读取最新进展')}</button><button id="progress-close" type="button">${t('Keep draft and close', '保留草稿并收起')}</button><button id="progress-discard" class="progress-dismiss" type="button">${t('Discard edits', '放弃修改')}</button></div></form>
<p id="progress-storage-note" class="muted">${t('Drafts stay in this tab until the server session ends. Saved progress is used for task handoffs.', '草稿暂存于当前标签页，重启服务后不可恢复。保存后用于任务交接。')}</p><button id="progress-storage-reset" type="button" hidden>${t('Remove unreadable stored draft', '清除不可读取的草稿副本')}</button></section>`;
}
