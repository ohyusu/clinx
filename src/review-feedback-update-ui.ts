import {
  feedbackUpdateAcknowledgement,
  feedbackUpdateRecovery,
} from './review-feedback-update-state.js';
import {
  resultUpdateReferencesScript,
  resultUpdateReferencesHtml,
  resultUpdateReferencesCss,
} from './review-feedback-update-references-ui.js';

export const resultFeedbackUpdateScript = String.raw`
const feedbackUpdateAcknowledgement=${feedbackUpdateAcknowledgement.toString()};
const feedbackUpdateRecovery=${feedbackUpdateRecovery.toString()};
const resultUpdateKey='clinx-feedback-update:'+base+':'+(token||''),resultUpdateStates=['open','investigating','awaiting-verification','resolved','dismissed'];
let resultUpdateDraft=null,resultUpdateHistory=null,resultUpdateBusy=false,resultUpdateRead=0,resultUpdateCorrupt=false,resultUpdateStorageIssue='',resultUpdateRecoveryState=null;
function resultUpdateMessage(message,error=false){$('result-update-message').textContent=message;$('result-update-message').classList.toggle('error',error);$('result-update-local-message').textContent=message;$('result-update-local-message').classList.toggle('error',error);}
function resultUpdateInput(draft=resultUpdateDraft){return {expectedSequence:draft.baseSequence,state:draft.fields.state,actor:draft.fields.actor.trim(),summary:draft.fields.summary.trim(),next:['open','investigating','awaiting-verification'].includes(draft.fields.state)?draft.fields.next.trim()||null:null,references:draft.references.map(r=>({...r}))};}
function parseResultUpdateDraft(raw){
 if(typeof raw!=='string'||raw.length>256*1024)throw new Error('Invalid draft size');
 const d=JSON.parse(raw),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),keys=(v,names)=>object(v)&&Object.keys(v).length===names.length&&names.every(k=>Object.hasOwn(v,k));
 const id=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(v),seq=v=>Number.isInteger(v)&&v>=1&&v<256;
 const refs=value=>Array.isArray(value)&&value.length<=8&&new Set(value.map(r=>r?.kind+':'+(r?.path||r?.id))).size===value.length&&value.every(r=>object(r)&&typeof r.sha256==='string'&&/^[a-f0-9]{64}$/.test(r.sha256)&&(r.kind==='observation'?keys(r,['kind','id','sha256'])&&typeof r.id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(r.id):r.kind==='receipt'&&keys(r,['kind','path','sha256'])&&typeof r.path==='string'&&r.path.length<=4096&&!/^[\/]|[\\\u0000-\u001f\u007f]/.test(r.path)&&r.path.split('/').every(p=>p&&p!=='.'&&p!=='..')));
 const input=value=>keys(value,['expectedSequence','state','actor','summary','next','references'])&&seq(value.expectedSequence)&&resultUpdateStates.includes(value.state)&&['actor','summary'].every(k=>typeof value[k]==='string'&&value[k].trim()&&value[k].length<=16384)&&(value.next===null||typeof value.next==='string'&&value.next.length<=16384)&&refs(value.references);
 if(!keys(d,['version','taskId','id','title','baseSequence','fields','references','pending'])||d.version!==1||!id(d.taskId)||!id(d.id)||base&&d.taskId!==decodeURIComponent(parts[2])||typeof d.title!=='string'||d.title.length>16384||!seq(d.baseSequence)||!keys(d.fields,['state','actor','summary','next'])||!resultUpdateStates.includes(d.fields.state)||!['actor','summary','next'].every(k=>typeof d.fields[k]==='string'&&d.fields[k].length<=16384)||!refs(d.references))throw new Error('Invalid update draft');
 if(d.pending!==null&&(!(keys(d.pending,['taskId','id','input'])||keys(d.pending,['taskId','id','input','responseStatus'])&&Number.isInteger(d.pending.responseStatus)&&d.pending.responseStatus>=400&&d.pending.responseStatus<500)||d.pending.taskId!==d.taskId||d.pending.id!==d.id||!input(d.pending.input)||d.pending.input.expectedSequence!==d.baseSequence))throw new Error('Invalid pending update');
 return d;
}
function persistResultUpdateDraft(){
 if(resultUpdateCorrupt)return false;
 try{if(resultUpdateDraft){const raw=JSON.stringify(resultUpdateDraft);parseResultUpdateDraft(raw);sessionStorage.setItem(resultUpdateKey,raw);}else sessionStorage.removeItem(resultUpdateKey);resultUpdateStorageIssue='';return true;}
 catch{resultUpdateStorageIssue=t('The draft could not be retained in this tab. Keep this page open and retry before submitting.','无法在此标签页保留草稿。请保持本页打开，重试保留后再提交。');resultUpdateMessage(resultUpdateStorageIssue,true);return false;}
}
function renderResultUpdateResume(){
 const banner=$('result-update-resume'),editing=!$('result-feedback-update-form').hidden;banner.hidden=(!resultUpdateDraft&&!resultUpdateCorrupt)||(editing&&!resultUpdateCorrupt);$('result-update-message').hidden=editing;
 $('result-update-resume-text').textContent=resultUpdateCorrupt?t('An unreadable feedback draft is retained. It has not been replaced.','保留了一份不可读的反馈草稿，尚未覆盖。'):resultUpdateDraft?(resultUpdateDraft.pending?t('Previous update needs inspection: ','上次更新待核对：'):t('Feedback draft retained in this tab: ','此标签页保留了反馈草稿：'))+resultUpdateDraft.title:'';
 $('result-update-resume-open').hidden=!resultUpdateDraft;$('result-update-reset-storage').hidden=!resultUpdateCorrupt;
 $('result-update-resume-open').textContent=resultUpdateDraft?.pending?t('Inspect previous submission','核对上次提交'):t('Continue editing','继续编辑');
}
function parkResultFeedbackUpdate(){
 $('result-update-parking').append($('result-feedback-update-form'));$('result-feedback-update-form').hidden=true;renderResultUpdateResume();
}
function renderResultUpdateControls(){
 const d=resultUpdateDraft,history=resultUpdateHistory,ready=!!d&&!!history&&history.id===d.id&&history.taskId===d.taskId&&history.latest.sequence===d.baseSequence,allowed=!!currentResults?.capabilities?.allowFeedback&&!resultUpdateCorrupt;
 $('result-update-fields').disabled=!d||resultUpdateBusy||!!d?.pending||!allowed||!ready;
 $('result-update-save').hidden=!!d?.pending;
 $('result-update-edit-rejected').hidden=!d?.pending?.responseStatus||resultUpdateRecoveryState?.kind!=='not-observed';$('result-update-edit-rejected').disabled=resultUpdateBusy||!allowed;
 $('result-update-save').disabled=!d||resultUpdateBusy||!!d?.pending||!allowed||!ready||(d?.fields.state==='resolved'&&resultUpdateReferencesBlockResolution());
 $('result-update-recover').disabled=!d||resultUpdateBusy;$('result-update-recover').hidden=!d||ready&&!d.pending&&!resultUpdateStorageIssue;
 $('result-update-retry-submit').hidden=!d?.pending||resultUpdateRecoveryState?.kind!=='not-observed';$('result-update-retry-submit').disabled=resultUpdateBusy||!allowed;
 const newer=!!d&&!!history&&history.latest.sequence>d.baseSequence&&history.latest.sequence<256;
 $('result-update-adopt').hidden=!newer||(!!d?.pending&&resultUpdateRecoveryState?.kind!=='conflict');$('result-update-adopt').disabled=resultUpdateBusy||!allowed;
 $('result-update-discard').disabled=resultUpdateBusy||!!d?.pending;
 $('result-update-next').required=!!d&&['open','investigating','awaiting-verification'].includes(d.fields.state);$('result-update-next-label').hidden=!!d&&!$('result-update-next').required;
 $('result-update-resolution-note').hidden=d?.fields.state!=='resolved';
 $('result-update-edit-state').textContent=!d?'':t('Draft for record #','草稿基于记录 #')+d.baseSequence+(history?t(' · Current record #',' · 当前记录 #')+history.latest.sequence:t(' · Read the original feedback before submitting',' · 提交前先读取原反馈'))+(d.pending?t(' · Original submission retained',' · 已保留原提交'):'');
 $('result-update-editor-title').textContent=d?t('Update: ','更新：')+d.title:t('Update feedback','更新反馈');renderResultUpdateResume();
}
function fillResultUpdateForm(){const d=resultUpdateDraft;if(!d)return;for(const name of ['state','actor','summary','next'])$('result-update-'+name).value=d.fields[name];renderResultUpdateReferences();renderResultUpdateControls();}
function resultUpdateChanged(){
 if(!resultUpdateDraft||resultUpdateBusy||resultUpdateDraft.pending)return;
 for(const name of ['state','actor','summary','next'])resultUpdateDraft.fields[name]=$('result-update-'+name).value;
 persistResultUpdateDraft();renderResultUpdateControls();
}
async function beginResultFeedbackUpdate(){
 const context=resultFeedbackContext,previousDraft=resultUpdateDraft;if(!context?.current||!context.history||!context.data.capabilities?.allowFeedback||context.history.latest.sequence>=256||resultUpdateBusy||resultUpdateCorrupt)return;
 if(resultUpdateDraft&&resultUpdateDraft.id!==context.id){
  if(resultUpdateDraft.pending){resultUpdateMessage(t('Inspect the previous submission before replacing this editor. Other results remain readable.','替换编辑器前请先核对上次提交，其他结果仍可查看。'),true);renderResultUpdateResume();return;}
  if(window.clinxDraft&&!await window.clinxDraft.confirmReplaceAsync('result-feedback-update-form'))return;
 }
 if(resultFeedbackContext!==context||resultUpdateDraft!==previousDraft||resultUpdateBusy||previousDraft?.pending&&previousDraft.id!==context.id)return;
 if(!resultUpdateDraft||resultUpdateDraft.id!==context.id){
  resultUpdateRead++;resultUpdateDraft={version:1,taskId:context.history.taskId,id:context.id,title:context.history.report.title,baseSequence:context.history.latest.sequence,fields:{state:context.history.recordedState,actor:'',summary:'',next:''},references:[],pending:null};resultUpdateRecoveryState=null;resetResultUpdateReferences();resultUpdateHistory=context.history;
  fillResultUpdateForm();window.clinxDraft?.reset('result-feedback-update-form');persistResultUpdateDraft();
 }else{resultUpdateHistory=context.history;fillResultUpdateForm();}
 $('result-feedback-edit-slot').append($('result-feedback-update-form'));$('result-feedback-update-form').hidden=false;$('result-update-editor-title').focus?.({preventScroll:true});$('result-feedback-update-form').scrollIntoView?.({block:'start'});
 $('result-update-current-progress').hidden=true;resultUpdateMessage(t('Record what changed and how you checked it. References are selected explicitly; saving does not accept or release the requirement.','记录处理进展与核对方式，明确选择引用；保存不代表整个需求验收或发布。'));renderResultUpdateControls();
}
function showResultUpdateEditor(){
 if(!resultUpdateDraft)return;const form=$('result-feedback-update-form');$('result-update-parking').append(form);form.hidden=false;fillResultUpdateForm();$('result-update-editor-title').focus?.({preventScroll:true});form.scrollIntoView?.({block:'start'});return recoverResultUpdate();
}
async function recoverResultUpdate(){
 const draft=resultUpdateDraft;if(!draft||resultUpdateBusy||resultUpdateCorrupt)return;
 const request=++resultUpdateRead;resultUpdateBusy=true;resultUpdateRecoveryState=null;renderResultUpdateControls();resultUpdateMessage(t('Reading the original feedback history…','正在读取原反馈历史…'));
 try{
  const history=await api('/api/feedback/'+encodeURIComponent(draft.id));if(request!==resultUpdateRead||resultUpdateDraft!==draft)return;
  if(history.id!==draft.id||history.taskId!==draft.taskId||history.report?.id!==draft.id||history.integrity!=='consistent'||!Number.isInteger(history.latest?.sequence))throw new Error(t('The original feedback could not be matched. The draft is retained.','无法核对原反馈身份，草稿已保留。'));
  resultUpdateHistory=history;
  if(draft.pending){
   const state=feedbackUpdateRecovery(history,draft.pending);resultUpdateRecoveryState=state;
   if(state.kind==='recorded'){await finishResultUpdate(draft,draft.pending,state.sequence,false);return;}
   resultUpdateMessage(state.kind==='not-observed'?t('No matching update has been observed yet. A request may still be in flight. You may inspect again or explicitly retry the unchanged original submission.','暂未观察到此次更新，原请求仍可能在途。可再次核对，或明确重试内容不变的原提交。'):state.kind==='conflict'?t('Another update occupies the original sequence. Review the latest progress before explicitly reusing this draft at the new sequence.','原序号之后已有其他更新。先核对最新进展，再明确沿用草稿并更新依据。'):t('The previous submission remains unconfirmed. Keep the original draft and inspect again.','上次提交仍无法确认，保留原草稿后再次核对。'),state.kind!=='not-observed');
  }else resultUpdateMessage(history.latest.sequence===draft.baseSequence?t('Original history checked. Your draft and references are unchanged.','原历史已核对，草稿与引用选择保持不变。'):t('Feedback changed after this draft began. Review the latest progress, then explicitly use the new record as its basis.','草稿开始后反馈已有变化。请核对最新进展，再明确使用新记录作为依据。'),history.latest.sequence!==draft.baseSequence);
  const progress=$('result-update-current-progress');progress.textContent=history.latest.event.kind==='update'?history.latest.event.update.summary+(history.latest.event.update.next?' → '+history.latest.event.update.next:''):t('No handling update yet.','尚无处理更新。');progress.hidden=false;
 }catch(error){if(request===resultUpdateRead&&resultUpdateDraft===draft){resultUpdateHistory=null;resultUpdateMessage(error.message,true);}}
 finally{if(request===resultUpdateRead){resultUpdateBusy=false;renderResultUpdateReferences();renderResultUpdateControls();}}
}
async function adoptResultUpdateBasis(){
 const d=resultUpdateDraft,h=resultUpdateHistory;if(!d||!h||resultUpdateBusy||!currentResults?.capabilities?.allowFeedback||h.id!==d.id||h.latest.sequence<=d.baseSequence||h.latest.sequence>=256||d.pending&&resultUpdateRecoveryState?.kind!=='conflict')return;
 d.baseSequence=h.latest.sequence;d.pending=null;resultUpdateRecoveryState=null;persistResultUpdateDraft();fillResultUpdateForm();resultUpdateMessage(t('The draft now uses the reviewed record. Text and pinned references are retained; nothing was submitted.','草稿已改用刚核对的记录，文字与固定引用仍保留，尚未提交。'));
}
async function finishResultUpdate(draft,pending,sequence,refresh=true){
 if(resultUpdateDraft!==draft)return;
 const unchanged=JSON.stringify(resultUpdateInput(draft))===JSON.stringify(pending.input),context=resultFeedbackContext,generation=loadGeneration;
 if(unchanged){resultUpdateDraft=null;resultUpdateHistory=null;resetResultUpdateReferences();$('result-feedback-update-form').hidden=true;window.clinxDraft?.reset('result-feedback-update-form');}
 else{draft.pending=null;draft.baseSequence=sequence;resultUpdateHistory=null;resultUpdateRecoveryState=null;}
 const retained=persistResultUpdateDraft();resultUpdateBusy=false;renderResultUpdateControls();
 const saved=t('Update recorded at #','更新已记录为 #')+sequence+t('. Recorded resolution is not acceptance or release approval.','。记录为已解决不等于验收通过或发布授权。');
 resultUpdateMessage(saved+(unchanged?'':t(' Newer draft changes are retained; read the history before submitting them.','提交期间的新修改已保留，再次提交前先读取历史。'))+(retained?'':t(' Browser recovery data could not be cleared; inspect this history on reload.','浏览器恢复记录未能清理，重载后请核对此历史。')));
 $('result-update-refresh-results').hidden=false;
 if(refresh&&unchanged&&generation===loadGeneration&&context&&context===resultFeedbackContext&&context.id===draft.id){await refreshResultFeedback();if(generation+1===loadGeneration&&currentResults){$('result-update-refresh-results').hidden=true;}else resultUpdateMessage(saved+t(' Results summary still needs refresh.',' 结果摘要仍需刷新。'));}
}
async function sendResultUpdate(pending,draft){
 if(resultUpdateBusy||resultUpdateDraft!==draft||!currentResults?.capabilities?.allowFeedback)return;
 const priorPending=draft.pending;draft.pending=pending;resultUpdateRecoveryState=null;
 if(!persistResultUpdateDraft()){draft.pending=priorPending;resultUpdateMessage(t('Nothing was submitted. The draft could not be retained in this tab; keep it open and retry after storage is available.','尚未提交。无法在此标签页保留草稿；请保持本页打开，存储恢复后重试。'),true);renderResultUpdateReferences();renderResultUpdateControls();return;}
 resultUpdateBusy=true;renderResultUpdateReferences();renderResultUpdateControls();resultUpdateMessage(t('Saving this update…','正在保存此次更新…'));
 try{
  const response=await api('/api/feedback/'+encodeURIComponent(pending.id),{method:'PATCH',body:JSON.stringify(pending.input)});
  const acknowledgement=feedbackUpdateAcknowledgement(response,pending);
  if(acknowledgement.kind!=='confirmed'){resultUpdateMessage(t('The response did not confirm this update. Inspect the original submission before taking further action.','返回内容未能确认此次更新。请先核对原提交，再进行后续操作。'),true);return;}
  await finishResultUpdate(draft,pending,acknowledgement.sequence);
 }catch(error){
  if(resultUpdateDraft!==draft)return;
  if(error.status>=400&&error.status<500){pending.responseStatus=error.status;resultUpdateHistory=null;persistResultUpdateDraft();resultUpdateMessage(t('The server returned an error. The original submission is retained because an error alone cannot prove that nothing was recorded. Inspect its history before editing or retrying. ','服务端返回错误。错误本身不能证明没有写入，已保留原提交；请核对历史后再调整或重试。')+error.message,true);}
  else resultUpdateMessage(t('Save outcome unknown. The original submission is retained; inspect it before retrying. ','保存结果未知，原提交已保留；重试前请先核对。')+error.message,true);
 }finally{if(resultUpdateDraft===draft||resultUpdateDraft===null){resultUpdateBusy=false;renderResultUpdateReferences();renderResultUpdateControls();}}
}
function submitResultUpdate(event){
 event?.preventDefault();const draft=resultUpdateDraft;if(!draft||resultUpdateBusy||draft.pending||$('result-update-save').disabled||!$('result-feedback-update-form').reportValidity())return;
 resultUpdateChanged();const input=resultUpdateInput(draft);if(!input.actor||!input.summary||['open','investigating','awaiting-verification'].includes(input.state)&&!input.next)return;
 return sendResultUpdate({taskId:draft.taskId,id:draft.id,input},draft);
}
function editRejectedResultUpdate(){const draft=resultUpdateDraft;if(!draft?.pending?.responseStatus||resultUpdateRecoveryState?.kind!=='not-observed'||resultUpdateBusy||!currentResults?.capabilities?.allowFeedback)return;draft.pending=null;resultUpdateRecoveryState=null;persistResultUpdateDraft();fillResultUpdateForm();resultUpdateMessage(t('The failed request is finished and its update was not found in the inspected history. Edit this draft using the same original sequence; saving will still detect concurrent changes.','失败请求已返回，所核对历史中未发现此次更新。可调整草稿，继续保留原序号；保存时仍会检查并发变化。'));}
function retryResultUpdate(){const draft=resultUpdateDraft;if(!draft?.pending||resultUpdateRecoveryState?.kind!=='not-observed')return;return sendResultUpdate(draft.pending,draft);}
async function discardResultUpdate(){
 const original=resultUpdateDraft;if(!original||resultUpdateBusy||original.pending)return;
 if(window.clinxDraft&&!await window.clinxDraft.confirmReplaceAsync('result-feedback-update-form'))return;
 if(resultUpdateDraft!==original||resultUpdateBusy||original.pending)return;resultUpdateDraft=null;resultUpdateHistory=null;resultUpdateRead++;resetResultUpdateReferences();persistResultUpdateDraft();parkResultFeedbackUpdate();window.clinxDraft?.reset('result-feedback-update-form');renderResultUpdateControls();resultUpdateMessage(t('Local draft discarded. Recorded feedback is unchanged.','已放弃本地草稿，已记录的反馈保持不变。'));
}
${resultUpdateReferencesScript}
$('result-feedback-update-form').onsubmit=submitResultUpdate;$('result-feedback-update-form').oninput=resultUpdateChanged;$('result-feedback-update-form').onchange=resultUpdateChanged;
$('result-feedback-edit').onclick=beginResultFeedbackUpdate;$('result-update-resume-open').onclick=showResultUpdateEditor;$('result-update-hide').onclick=()=>parkResultFeedbackUpdate();$('result-update-recover').onclick=recoverResultUpdate;$('result-update-adopt').onclick=adoptResultUpdateBasis;$('result-update-retry-submit').onclick=retryResultUpdate;$('result-update-discard').onclick=discardResultUpdate;$('result-update-edit-rejected').onclick=editRejectedResultUpdate;
$('result-update-refresh-results').onclick=async()=>{await loadResults();if(currentResults)$('result-update-refresh-results').hidden=true;};
$('result-update-reset-storage').onclick=()=>{if(!window.confirm?.(t('Clear only this unreadable local draft? This cannot undo an update that may already have been recorded. Inspect feedback history before submitting again.','仅清除此不可读的本地草稿？这无法撤回可能已记录的更新。再次提交前请先核对反馈历史。')))return;try{sessionStorage.removeItem(resultUpdateKey);resultUpdateCorrupt=false;renderResultUpdateResume();}catch{resultUpdateMessage(t('Draft storage is still unavailable.','草稿存储仍不可用。'),true);}};
try{const raw=sessionStorage.getItem(resultUpdateKey);if(raw!==null){resultUpdateDraft=parseResultUpdateDraft(raw);fillResultUpdateForm();resultUpdateMessage(resultUpdateDraft.pending?t('An unconfirmed submission was restored. No request was replayed.','已恢复结果未确认的提交，没有重放请求。'):t('Draft restored in this tab. Read the original feedback before submitting.','已恢复此标签页草稿，提交前先读取原反馈。'));}}catch{resultUpdateCorrupt=true;resultUpdateMessage(t('Stored feedback draft could not be read. It was not applied, overwritten or submitted.','已存反馈草稿无法读取，未应用、覆盖或提交。'),true);}renderResultUpdateResume();
`;

export const resultFeedbackUpdateCss = `${resultUpdateReferencesCss}
.result-update-banner{margin:12px 0;padding:12px 16px;border:1px solid #d9d2ec;border-radius:8px;background:#faf8ff;display:flex;gap:12px;align-items:center;flex-wrap:wrap}.result-update-banner p{margin:0;flex:1;min-width:200px}.result-update-editor{padding:22px;background:#fff;border:1px solid #d6d0e6;border-radius:10px;margin:20px 0;scroll-margin-top:90px}.result-update-editor header{display:flex;align-items:start;justify-content:space-between;gap:12px}.result-update-editor label{display:block;margin:12px 0}.result-update-editor input:not([type=checkbox]),.result-update-editor textarea,.result-update-editor select{display:block;width:100%;font:inherit;padding:9px 10px;border:1px solid #cdd1df;border-radius:7px}.result-update-editor textarea{min-height:86px;resize:vertical}.result-update-editor fieldset{border:0;padding:0;margin:0;min-width:0}.result-update-editor .update-fields-row{display:grid;grid-template-columns:1fr 1fr;gap:16px}.result-update-editor .update-editor-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}.result-update-editor #result-update-save{background:#6652b2;color:white}.result-update-editor #result-update-edit-state{font-size:12px;color:#697086}#result-update-message,#result-update-local-message{white-space:pre-wrap;padding:10px 0;font-size:13px}#result-update-message.error,#result-update-local-message.error{color:#9e382e}#result-update-message:empty,#result-update-local-message:empty{display:none}#result-update-current-progress{padding:12px;background:#f6f5fa;white-space:pre-wrap}@media(max-width:760px){.result-update-editor{padding:16px}.result-update-editor .update-fields-row{grid-template-columns:1fr;gap:0}}
`;

export function resultFeedbackUpdateHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="result-update-resume" class="result-update-banner" aria-label="${t('Retained feedback work', '保留的反馈更新')}" hidden><p id="result-update-resume-text"></p><button id="result-update-resume-open" type="button"></button><button id="result-update-reset-storage" type="button" hidden>${t('Clear unreadable local draft', '清除不可读本地草稿')}</button></section><p id="result-update-message" role="status" aria-live="polite"></p><button id="result-update-refresh-results" type="button" hidden>${t('Refresh saved feedback summary', '刷新已保存反馈的摘要')}</button><div id="result-update-parking"><form id="result-feedback-update-form" class="result-update-editor" data-track-draft data-draft-notice="inline" hidden><header><h2 id="result-update-editor-title" tabindex="-1"></h2><button id="result-update-hide" type="button">${t('Hide and keep draft', '收起并保留草稿')}</button></header><p id="result-update-edit-state"></p><p id="result-update-local-message" role="status" aria-live="polite"></p><p id="result-update-current-progress" hidden></p><fieldset id="result-update-fields"><div class="update-fields-row"><label>${t('Handling state', '处理状态')}<select id="result-update-state"><option value="open">${t('Open', '待处理')}</option><option value="investigating">${t('Investigating', '处理中')}</option><option value="awaiting-verification">${t('Awaiting verification', '待复验')}</option><option value="resolved">${t('Record as resolved', '记录为已解决')}</option><option value="dismissed">${t('Record as dismissed', '记录为已关闭')}</option></select></label><label>${t('Recorded by', '记录人')}<input id="result-update-actor" required maxlength="16384" autocomplete="name"></label></div><label>${t('Progress and review outcome', '处理进展与核对结论')}<textarea id="result-update-summary" required maxlength="16384" placeholder="${t('What changed, or how did you review the original issue?', '做了什么处理，或如何核对了原问题？')}"></textarea></label><label id="result-update-next-label">${t('Next step', '下一步')}<input id="result-update-next" maxlength="16384" placeholder="${t('The concrete next action for this issue', '后续要具体完成什么')}"></label><p id="result-update-resolution-note" class="muted" hidden>${t('Resolution requires every selected reference to support current local resolution conditions. Review the reported behavior yourself; this does not accept or release the whole requirement.', '记录为已解决时，每条所选引用都必须支持当前本地解决条件。请自行核对原问题的实际行为；这不表示整个需求验收或发布。')}</p>${resultUpdateReferencesHtml(locale)}</fieldset><div class="update-editor-actions"><button id="result-update-save" type="submit">${t('Save update', '保存更新')}</button><button id="result-update-recover" type="button">${t('Read original history', '核对原反馈历史')}</button><button id="result-update-retry-submit" type="button" hidden>${t('Retry unchanged submission', '重试内容不变的原提交')}</button><button id="result-update-edit-rejected" type="button" hidden>${t('Adjust draft after inspection', '核对后调整草稿')}</button><button id="result-update-adopt" type="button" hidden>${t('Keep draft and use reviewed record', '沿用草稿并使用已核对的新记录')}</button><button id="result-update-discard" type="button">${t('Discard local draft', '放弃本地草稿')}</button></div></form></div>`;
}
