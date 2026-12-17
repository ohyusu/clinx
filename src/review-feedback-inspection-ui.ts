// Shared by generated review pages. A selection pins the bytes the user read.
export const feedbackSelectionScript = String.raw`
function validFeedbackSelection(value){return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')==='digest,sequence'&&Number.isInteger(value.sequence)&&value.sequence>=1&&value.sequence<=256&&typeof value.digest==='string'&&/^[a-f0-9]{64}$/.test(value.digest);}
function inspectedFeedbackSelection(history){const value={sequence:history?.latest?.sequence,digest:history?.latestEventSha256};return validFeedbackSelection(value)?value:null;}
function feedbackSelectionMessage(){return zh?'反馈版本无法核对，请重新读取原反馈后再继续。':'The feedback version cannot be matched. Read the original feedback again before continuing.';}
function parseFeedbackSelection(params){const values=params.getAll('feedbackSelection'),ids=params.getAll('feedback');try{if(ids.length>1||ids.length===1&&!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(ids[0]))throw Error();if(!values.length)return {selection:null,error:''};if(values.length!==1||ids.length!==1||values[0].length>256)throw Error();const selection=JSON.parse(values[0]);if(!validFeedbackSelection(selection))throw Error();return {selection,error:''};}catch{return {selection:null,error:feedbackSelectionMessage()};}}
function bindFeedbackSelection(input,id,selection){if(selection){if(input.feedback!==id||!validFeedbackSelection(selection))throw Error(feedbackSelectionMessage());input.feedbackSelection={...selection};}return input;}
function feedbackSelectionParams(params,id,selection){if(selection){bindFeedbackSelection({feedback:params.get('feedback')},id,selection);params.set('feedbackSelection',JSON.stringify(selection));}return params;}
function assertPreparedFeedback(input,id,selection){if(!input||(input.feedback||null)!==(id||null)||!selection&&input.feedbackSelection!==undefined||selection&&(!validFeedbackSelection(input.feedbackSelection)||input.feedbackSelection.sequence!==selection.sequence||input.feedbackSelection.digest!==selection.digest))throw Error(feedbackSelectionMessage());}
`;

// Feedback inspection stays beside the selected result. The stable update form
// is parked before result or scenario rendering replaces its containing nodes.
export const feedbackInspectionScript = String.raw`${feedbackSelectionScript}
let resultFeedbackRequest=0,resultFeedbackContext=null;
function closeResultFeedback(restoreFocus=true){
 const previous=resultFeedbackContext;resultFeedbackRequest++;resultFeedbackContext=null;parkResultFeedbackUpdate();$('result-feedback-edit').hidden=true;
 $('result-feedback-parking').append($('result-feedback-panel'));$('result-feedback-panel').hidden=true;$('result-feedback-panel').setAttribute('aria-busy','false');
 $('result-feedback-body').replaceChildren();$('result-feedback-continue').hidden=true;$('result-feedback-continue').removeAttribute('href');
 if(restoreFocus&&previous?.trigger?.isConnected!==false){previous?.trigger?.focus?.({preventScroll:true});previous?.trigger?.scrollIntoView?.({block:'nearest'});}
}
function feedbackInspectorLink(parent,label,id,cls){
 const anchor=link(parent,label,base+'/#feedback='+encodeURIComponent(id),cls);
 anchor.onclick=event=>{if(event?.metaKey||event?.ctrlKey||event?.shiftKey||event?.altKey||event?.button>0)return;event?.preventDefault();return openResultFeedback(id,anchor,parent);};return anchor;
}
function sameFeedbackSnapshot(index,history){
 const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
 return !!index&&index.sequence===history.latest.sequence&&index.recordedState===history.recordedState&&JSON.stringify(stable(index.report))===JSON.stringify(stable(history.report))&&JSON.stringify(stable(index.latest))===JSON.stringify(stable(history.latest));
}
function feedbackField(parent,title,value){const field=node('div',undefined,'feedback-field');field.append(node('h3',title),node('p',value));parent.append(field);}
function feedbackDisclosure(parent,title){const box=node('details');box.append(node('summary',title));parent.append(box);return box;}
function inspectedFeedbackContinuation(data,history){
 const query=new URLSearchParams({feedback:history.id,feedbackSelection:JSON.stringify(inspectedFeedbackSelection(history)),focus:['open','investigating'].includes(history.recordedState)?'build':'verify'}),scene=data.delivery.task.scenarios?.find(s=>s.id===history.report.scenario),proof=data.receiptDetails;
 if(scene)query.set('scenario',scene.id);
 if(proof)query.set('verification',JSON.stringify({receipt:proof.path,claim:proof.claim,digest:proof.receiptDigest}));
 return continuationLink(data,query);
}
async function continueResultFeedback(id,trigger,parent){
 const data=currentResults,generation=loadGeneration;
 await openResultFeedback(id,trigger,parent);
 const context=resultFeedbackContext;
 if(currentResults!==data||generation!==loadGeneration||!context||context.id!==id||context.data!==data||!context.current||!inspectedFeedbackSelection(context.history))return;
 location.href=inspectedFeedbackContinuation(data,context.history);
}
function feedbackContinuationAction(anchor,id,parent){
 if(currentResults&&resultContinuationState(currentResults).kind==='inspect'){anchor.href=continuationLink(currentResults,new URLSearchParams());return anchor;}
 anchor.href=base+'/#feedback='+encodeURIComponent(id);
 anchor.onclick=event=>{if(event?.metaKey||event?.ctrlKey||event?.shiftKey||event?.altKey||event?.button>0)return;event?.preventDefault();return continueResultFeedback(id,anchor,parent);};
 return anchor;
}
async function openResultFeedback(id,trigger,parent){
 if(!currentResults||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id))return;
 const index=currentResults.delivery.feedback.records.find(record=>record.id===id);if(!index)return;
 parkResultFeedbackUpdate();resultFeedbackContext={id,data:currentResults,index,generation:loadGeneration,trigger};
 const panel=$('result-feedback-panel');(parent||$('review-brief')).append(panel);panel.hidden=false;
 $('result-feedback-title').textContent=index.report.title;$('result-feedback-title').focus?.({preventScroll:true});panel.scrollIntoView?.({block:'start'});
 return readResultFeedback();
}
async function readResultFeedback(){
 const context=resultFeedbackContext;if(!context)return;
 const request=++resultFeedbackRequest,panel=$('result-feedback-panel'),body=$('result-feedback-body'),action=$('result-feedback-continue');
 const active=()=>request===resultFeedbackRequest&&resultFeedbackContext===context&&context.generation===loadGeneration&&currentResults===context.data&&!panel.hidden;
 context.current=false;context.history=null;$('result-feedback-edit').hidden=true;panel.setAttribute('aria-busy','true');body.replaceChildren();action.hidden=true;action.removeAttribute('href');
 $('result-feedback-state').textContent=t('Reading this feedback and checking its latest references…','正在读取此反馈并核对最新引用…');
 $('result-feedback-error').hidden=true;$('result-feedback-retry').hidden=true;$('result-feedback-refresh').hidden=true;
 $('result-feedback-note').textContent='';$('result-feedback-full').href=base+'/#feedback='+encodeURIComponent(context.id);
 try{
  const history=await api('/api/feedback/'+encodeURIComponent(context.id));if(!active())return;
  if(history.id!==context.id||history.taskId!==context.data.delivery.task.id||history.report?.id!==context.id||history.integrity!=='consistent'||!history.latest||!Array.isArray(history.events)||!history.events.length||!Array.isArray(history.references)||!Array.isArray(history.issues))throw new Error(t('This response cannot be matched to the selected feedback. Read the same record again.','返回内容无法与所选反馈核对，请重新读取同一记录。'));
  $('result-feedback-title').textContent=history.report.title;
  const current=sameFeedbackSnapshot(context.index,history),scene=context.data.delivery.task.scenarios?.find(s=>s.id===history.report.scenario);
  context.history=history;context.current=current;$('result-feedback-edit').hidden=!current||!context.data.capabilities?.allowFeedback||history.latest.sequence>=256;
  $('result-feedback-state').textContent=(labels[history.recordedState]||history.recordedState)+' · '+t('Record #','记录 #')+history.latest.sequence+(scene?' · '+scene.title:history.report.scenario?t(' · Former scenario',' · 原场景已移除'):t(' · No scenario assigned',' · 未关联场景'));
  feedbackField(body,t('Actual problem','实际问题'),history.report.actual);feedbackField(body,t('Expected behavior','预期行为'),history.report.expected);
  const latest=history.latest.event;if(latest.kind==='update'){feedbackField(body,t('Latest progress','最近处理进展'),latest.update.summary);if(latest.update.next)feedbackField(body,t('Recorded next step','已记录的下一步'),latest.update.next);body.append(node('small',latest.update.actor+' · '+resultTime(history.latest.createdAt)));}else body.append(node('p',t('No handling progress has been recorded yet.','尚未记录处理进展。'),'muted'));
  const reproduction=feedbackDisclosure(body,t('Reproduction and observed target','复现步骤与观察目标')),steps=node('ol');for(const step of history.report.steps)steps.append(node('li',step));reproduction.append(steps);
  const target=history.report.target;for(const [title,value] of [[t('Target','目标'),target.identity],[t('Version','版本'),target.revision],[t('Environment','环境'),target.environment],[t('Data identity','数据身份'),target.dataIdentity],[t('Reported by / time','报告者与时间'),history.report.reporter+' · '+resultTime(history.report.reportedAt)]])feedbackField(reproduction,title,value||t('Not recorded','未记录'));
  if(history.report.scenario&&!scene)feedbackField(reproduction,t('Former scenario ID','原场景编号'),history.report.scenario);
  const checks=feedbackDisclosure(body,t('Evidence and current applicability','关联证据与当前适用性'));
  const bindings={matches:t('Latest recorded inputs match current local inputs.','最新记录的输入与当前本地输入匹配。'),changed:t('Local inputs changed since the latest record.','最新记录之后，本地输入已变化。'),unknown:t('Current local inputs could not be checked.','当前本地输入无法核对。')};checks.append(node('p',bindings[history.localBinding]||t('Local applicability is unknown.','本地适用性未知。')));
  const bases={'not-specified':t('The report did not specify its viewed requirement revision.','报告未指定当时查看的需求版本。'),'matches-capture':t('The viewed requirement revision matched the initial capture.','查看的需求版本与首次记录时一致。'),'different-from-capture':t('The viewed requirement revision differed from the initial capture.','查看的需求版本与首次记录时不同。')};checks.append(node('p',bases[history.reportBasis]||t('Report basis is unknown.','报告依据未知。')));
  checks.append(node('p',history.reviewRequired?t('Local follow-up is still required.','仍需本地复查。'):t('No pending local condition was found; this does not establish that the problem is resolved.','未发现待处理的本地条件；这不能判定实际问题已解决。')));
  checks.append(node('small',t('Only references in the latest event are checked here.','这里只核对最新事件的引用。')));
  for(const ref of history.references){const row=node('article',undefined,'feedback-reference');row.append(node('strong',ref.integrity==='invalid'?t('Reference changed or unavailable','引用已变化或不可读'):ref.supportsResolution?t('Local resolution conditions supported','本地解决条件得到支持'):t('Reference needs review','引用仍需核对')),node('p',ref.reason));const details=feedbackDisclosure(row,t('Recorded reference','引用记录'));details.append(node('code',ref.reference.kind==='receipt'?ref.reference.path:ref.reference.id));checks.append(row);}if(!history.references.length)checks.append(node('p',t('The latest event has no references.','最新事件没有引用记录。')));
  for(const issue of history.issues)checks.append(node('p',issue));
  if(history.report.codeReview){const origin=history.report.codeReview,code=feedbackDisclosure(body,t('Original code review context','原代码审阅依据'));code.append(node('p',origin.path+(origin.movePath?' → '+origin.movePath:'')),node('pre',origin.excerpt+(origin.truncated?'\n'+t('[Partial recorded diff]','[部分差异记录]'):'')));link(code,t('View the original AI output','查看原 AI 产出'),base+'/results#work='+encodeURIComponent(origin.selection.operation),'result-link');}
  const timeline=feedbackDisclosure(body,t('Handling history','处理历史'));for(const entry of [...history.events].reverse()){const row=node('article',undefined,'feedback-event');row.append(node('strong','#'+entry.sequence+' · '+resultTime(entry.createdAt)));if(entry.event.kind==='report')row.append(node('p',entry.event.report.reporter+' · '+t('Problem recorded','记录问题')));else row.append(node('p',(labels[entry.event.update.state]||entry.event.update.state)+' · '+entry.event.update.actor),node('p',entry.event.update.summary),...(entry.event.update.next?[node('small',entry.event.update.next)]:[]));timeline.append(row);}timeline.append(node('small',t('The local history chain is consistent; it does not attest remote behavior or prove that no history was deleted.','本地历史链一致；这不认证远端实际行为，也不证明历史未被删除。')));
  if(!current){$('result-feedback-error').textContent=t('This feedback differs from the results snapshot. Refresh results to review the same issue with an updated summary before continuing.','此反馈与结果快照不一致。请刷新结果，核对同一问题及更新后的摘要，再继续处理。');$('result-feedback-error').hidden=false;$('result-feedback-refresh').hidden=false;}
  else if(!inspectedFeedbackSelection(history)){$('result-feedback-error').textContent=feedbackSelectionMessage();$('result-feedback-error').hidden=false;$('result-feedback-retry').hidden=false;}
  else{
   const kind=resultContinuationState(context.data).kind;
   action.href=inspectedFeedbackContinuation(context.data,history);action.hidden=false;
   action.textContent=kind==='inspect'?t('Inspect original work','核对原工作'):kind==='previous'&&!context.data.capabilities?.allowHostTurns?t('Review original work and context','核对原工作与上下文'):context.data.capabilities?.allowHostTurns?(['open','investigating'].includes(history.recordedState)?t('Continue handling this issue','继续处理此问题'):t('Prepare follow-up review','准备复核此问题')):t('Prepare feedback context','准备问题上下文');
   $('result-feedback-note').textContent=kind==='inspect'?t('Inspect the selected work before preparing a follow-up. Your result selection stays here.','准备后续工作前先核对所选工作，当前结果选择仍保留在此。'):t('Preparation checks this exact feedback version again. The selected work and check record stay with this context; opening it does not start AI work.','准备时会重新核对这份反馈的准确版本，并保留所选工作与检查记录；打开入口不会启动 AI。');
   if(history.report.scenario&&history.report.scenario!==currentScenario)$('result-feedback-note').textContent+=' '+(scene?t('The follow-up concerns the feedback’s scenario; your current result view is unchanged.','后续工作围绕反馈所属场景，当前结果视图不变。'):t('The former scenario is retained in the feedback history; it is not assigned to the current scenario.','原场景保留在反馈历史中，不会绑定到当前场景。'));
  }
 }catch(error){if(!active())return;body.replaceChildren();$('result-feedback-state').textContent=t('Feedback could not be read','反馈暂时无法读取');$('result-feedback-error').textContent=error.message;$('result-feedback-error').hidden=false;$('result-feedback-retry').hidden=false;}
 finally{if(active())panel.setAttribute('aria-busy','false');}
}
async function refreshResultFeedback(){
 const context=resultFeedbackContext;if(!context)return;const pending=loadResults(),generation=loadGeneration;await pending;
 if(generation!==loadGeneration||!currentResults)return;
 if(currentResults.delivery.feedback.records.some(record=>record.id===context.id))return openResultFeedback(context.id,$('review-feedback-title'),$('review-brief'));
 resultFeedbackContext={...context,data:currentResults,index:null,history:null,current:false,generation,trigger:$('review-feedback-title')};
 const panel=$('result-feedback-panel');$('review-brief').append(panel);panel.hidden=false;
 $('result-feedback-state').textContent=t('Results refreshed · this feedback is absent from the current index','结果已刷新 · 当前索引不再包含此反馈');
 $('result-feedback-error').textContent=t('The bounded index no longer contains this feedback. This does not establish that it was removed or resolved. You can still inspect its original full record.','当前有界索引不再包含此反馈，不能据此判定已删除或已解决。仍可打开原完整记录核对。');
 $('result-feedback-error').hidden=false;$('result-feedback-refresh').hidden=true;$('result-feedback-retry').hidden=true;$('result-feedback-note').textContent='';
 $('result-feedback-title').focus?.({preventScroll:true});panel.scrollIntoView?.({block:'start'});
}
$('result-feedback-close').onclick=()=>closeResultFeedback();$('result-feedback-retry').onclick=readResultFeedback;$('result-feedback-refresh').onclick=refreshResultFeedback;
$('result-feedback-panel').onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();closeResultFeedback();}};
`;

export const feedbackInspectionCss = `
.feedback-inspector{margin:18px 0 4px;padding:22px;border:1px solid #b9addd;border-radius:10px;background:#fcfbff;box-shadow:0 4px 16px #3b27570a;scroll-margin-top:90px;overflow-wrap:anywhere}.feedback-inspector header{display:flex;gap:16px;justify-content:space-between;align-items:flex-start}.feedback-inspector h2{font-size:18px;margin:4px 0}.feedback-inspector h2:focus{outline:2px solid #b3a5ed;outline-offset:4px}.feedback-inspector header button{flex-shrink:0}.feedback-inspector .feedback-field{margin:14px 0}.feedback-inspector .feedback-field h3{font-size:12px;color:#697086;margin:0}.feedback-inspector .feedback-field p{white-space:pre-wrap;margin:4px 0;font-size:14px;color:#252836}.feedback-inspector details{margin-top:12px;border-top:1px solid #e7e2f1;padding-top:10px}.feedback-inspector details details{border-top:0}.feedback-inspector details p{font-size:13px}.feedback-reference,.feedback-event{margin:10px 0;padding:10px 0;border-bottom:1px solid #e7e2f1}.feedback-inspector footer{margin-top:20px;padding-top:16px;border-top:1px solid #e7e2f1}.feedback-inspector footer .feedback-actions{display:flex;flex-wrap:wrap;gap:14px;align-items:center}.feedback-inspector footer p{font-size:12px;color:#697086}.feedback-inspector a.feedback-primary{display:inline-block;padding:10px 16px;border-radius:7px;background:#6652b2;color:#fff;text-decoration:none;font-weight:600}#result-feedback-error{padding:12px;border-radius:7px;background:#fff4e6;color:#805521;white-space:pre-wrap}@media(max-width:760px){.feedback-inspector{padding:16px}.feedback-inspector header{gap:8px}.feedback-inspector h2{font-size:16px}.feedback-inspector .feedback-actions a{max-width:100%}}
`;

export function feedbackInspectionHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<div id="result-feedback-parking"><section id="result-feedback-panel" class="feedback-inspector" aria-labelledby="result-feedback-title" hidden><header><div><span class="eyebrow">${t('FEEDBACK DETAILS', '问题详情')}</span><h2 id="result-feedback-title" tabindex="-1"></h2></div><button id="result-feedback-close" type="button">${t('Close details', '收起详情')}</button></header><p id="result-feedback-state" class="muted" role="status" aria-live="polite"></p><p id="result-feedback-error" role="alert" hidden></p><button id="result-feedback-retry" type="button" hidden>${t('Retry reading this feedback', '重试读取此反馈')}</button><button id="result-feedback-refresh" type="button" hidden>${t('Refresh results and this feedback', '刷新结果并核对此反馈')}</button><div id="result-feedback-body"></div><footer><div class="feedback-actions"><a id="result-feedback-continue" class="feedback-primary" hidden></a><button id="result-feedback-edit" type="button" hidden>${t('Record handling progress', '记录处理进展')}</button><a id="result-feedback-full">${t('Open full feedback record', '打开完整反馈记录')}</a></div><p id="result-feedback-note"></p></footer><div id="result-feedback-edit-slot"></div></section></div>`;
}
