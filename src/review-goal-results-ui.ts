// Read-only presentation of real native goal turns and exact selected originals.
export const nativeGoalResultsScript = String.raw`
function nativeGoalResultsView(data){
 const selected=data?.selection?.delivery,value=data?.nativeGoal,empty={present:!!selected,valid:false,delivery:selected||null,state:'unknown',turns:[],selections:[],page:null,issue:'',historyIssue:''};
 if(!selected&&!value)return empty;
 const invalid=t('This delivery’s native originals could not be verified. Open the same delivery or refresh.','本次交付的原生原件无法核对，请打开同一次交付或刷新。'),bad=issue=>({...empty,present:true,issue:issue||invalid});
 if(!value)return bad((data.issues||[]).filter(item=>item.scope==='delivery').map(item=>item.message).join('\n'));
 const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v),digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),text=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max,turnId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v),issue=v=>v===null||typeof v==='string'&&v.length<=2048;
 if(value.version!==1||value.driver!=='native-goal'||!uuid(selected)||value.delivery!==selected||data.selection.work||value.taskId!==data.delivery.task.id||!digest(value.requestDigest)||!digest(value.nativeRequestDigest)||value.threadId!==null&&!uuid(value.threadId)||value.goalIdentityDigest!==null&&!digest(value.goalIdentityDigest)||!['active','paused','blocked','usageLimited','budgetLimited','complete','unknown','prepared','not-started'].includes(value.state)||typeof value.historyComplete!=='boolean'||!issue(value.nativeIssue)||!issue(value.historyIssue)||!Array.isArray(value.turns)||value.turns.length>80||!Array.isArray(value.selectedResults)||value.selectedResults.length>80||value.executed!==false)return bad();
 if(value.goal!==null&&(!value.goal||value.goal.threadId!==value.threadId||!value.goalIdentityDigest||!['active','paused','blocked','usageLimited','budgetLimited','complete'].includes(value.goal.status)||!value.nativeIssue&&value.state!==value.goal.status))return bad();
 if(value.page!==undefined&&value.page!==null&&(!value.page||typeof value.page!=='object'||Array.isArray(value.page)||Object.keys(value.page).sort().join(',')!=='cursor,nextCursor,snapshotDigest'||!text(value.page.cursor,2048)||value.page.nextCursor!==null&&!text(value.page.nextCursor,2048)||value.page.nextCursor===value.page.cursor||!digest(value.page.snapshotDigest)||value.turns.length>8))return bad();
 if(data.selection.goalCursor&&value.page?.cursor!==data.selection.goalCursor||data.selection.goalTurn&&(value.turns.length!==1||value.turns[0].turnId!==data.selection.goalTurn))return bad();
 const seen=new Set();for(const turn of value.turns){
  if(!turn||!turnId(turn.turnId)||seen.has(turn.turnId)||!digest(turn.digest)||!['inProgress','completed','failed','interrupted'].includes(turn.state)||!['full','summary','notLoaded'].includes(turn.itemsView)||![true,false,null].includes(turn.errorPresent)||!issue(turn.issue)||!turn.output||typeof turn.output.incomplete!=='boolean'||!Array.isArray(turn.output.messages)||turn.output.messages.length>64)return bad();
  if(turn.resultScanComplete!==undefined&&typeof turn.resultScanComplete!=='boolean')return bad();
  if(turn.resultDeclaration!==undefined&&turn.resultDeclaration!==null&&(!turn.resultDeclaration||typeof turn.resultDeclaration!=='object'||Array.isArray(turn.resultDeclaration)||Object.keys(turn.resultDeclaration).sort().join(',')!=='messageId,reportDigest'||!text(turn.resultDeclaration.messageId,128)||!digest(turn.resultDeclaration.reportDigest)))return bad();
  seen.add(turn.turnId);const messages=new Set();for(const message of turn.output.messages){if(!message||!text(message.id,128)||messages.has(message.id)||![null,'commentary','final_answer'].includes(message.phase)||typeof message.text!=='string'||message.text.length>65536||typeof message.truncated!=='boolean')return bad();messages.add(message.id);}
 }
 const selectedTurns=new Set();let count=0;for(const selection of value.selectedResults){
  const origin=selection?.origin,report=selection?.report,turn=value.turns.find(item=>item.turnId===origin?.turnId),finals=turn?.output.messages.filter(message=>message.phase==='final_answer')||[];
  if(!origin||origin.kind!=='native-goal-turn'||origin.delivery!==selected||origin.threadId!==value.threadId||origin.goalIdentityDigest!==value.goalIdentityDigest||origin.requestDigest!==value.nativeRequestDigest||!turn||turn.digest!==origin.turnDigest||turn.state!=='completed'||turn.itemsView!=='full'||turn.errorPresent!==false||(turn.resultDeclaration!==undefined?turn.resultDeclaration?.messageId!==origin.messageId||turn.resultDeclaration?.reportDigest!==selection.reportDigest:turn.output.incomplete||turn.issue||finals.length!==1||finals[0].id!==origin.messageId||finals[0].truncated)||selectedTurns.has(turn.turnId)||!digest(selection.reportDigest)||!report||report.version!==1||report.kind!=='clinx-goal-results'||report.taskId!==value.taskId||report.delivery!==selected||!text(report.summary,4096)||!Array.isArray(report.results)||report.results.length>8||selection.meaning!=='agent-selected-observations'||selection.businessAcceptance!=='not-evaluated'||!Array.isArray(selection.records)||selection.records.length!==report.results.length)return bad();
  selectedTurns.add(turn.turnId);const references=new Set();for(let i=0;i<report.results.length;i++){
   const reference=report.results[i],row=selection.records[i],observation=row?.observation;
   if(!reference||!uuid(reference.id)||!digest(reference.sha256)||references.has(reference.id)||row?.reference?.id!==reference.id||row.reference.sha256!==reference.sha256||!['intact','invalid','not-checked'].includes(row.integrity)||!['matches','changed','unknown'].includes(row.localBinding)||row.remoteState!=='not-checked'||!Array.isArray(row.issues)||row.issues.some(item=>!text(item,2048))||observation!==null&&(!observation||!text(observation.summary,16384)||!['pass','fail','inconclusive'].includes(observation.outcome)||!text(observation.target?.identity,16384)||!text(observation.target?.revision,16384)||observation.experience!==undefined&&!materialExperience(row)))return bad();
   references.add(reference.id);if(++count>64)return bad();
  }
 }
 if(value.turns.some(turn=>turn.resultDeclaration&&!selectedTurns.has(turn.turnId)))return bad();
 return {present:true,valid:true,delivery:selected,state:value.state,turns:value.turns,selections:value.selectedResults,page:value.page||null,issue:value.nativeIssue||'',historyIssue:value.historyIssue||(!value.historyComplete?t('This is a partial native history; other turns may exist.','原生历史尚不完整，可能还有其他回合。'):'')};
}
function nativeGoalPinnedMaterials(data){return nativeGoalResultsView(data).selections.flatMap(selection=>selection.records);}

function nativeGoalFeedbackBasis(data,origin){
 if(!data||!origin)return null;const view=nativeGoalResultsView(data),value=data.nativeGoal,basis=value?.feedbackContinuationBasis;
 if(!view.valid||view.state!=='complete'||view.issue||!['idle','notLoaded'].includes(value.threadState)||view.turns.some(turn=>turn.state==='inProgress')||!basis||Object.keys(basis).sort().join(',')!=='delivery,goalIdentityDigest,nativeRequestDigest,requestDigest'||basis.delivery!==value.delivery||basis.requestDigest!==value.requestDigest||basis.nativeRequestDigest!==value.nativeRequestDigest||basis.goalIdentityDigest!==value.goalIdentityDigest)return null;
 let selected=[];
 if(origin.kind==='observation'){
  selected=view.selections.filter(selection=>selection.report.results.some(reference=>reference.id===origin.id&&reference.sha256===origin.sha256)&&selection.records.some(row=>row.reference.id===origin.id&&row.reference.sha256===origin.sha256&&row.observation&&row.integrity==='intact'));
 }else if(origin.kind==='candidate'){
  const record=data.candidates?.records?.find(record=>record.reference.id===origin.id&&record.reference.digest===origin.digest),component=record?.components.find(component=>component.id===origin.component);
  if(!component||!resultIssueSame(component.feedback?.origin,origin))return null;
  selected=view.selections.filter(selection=>selection.report.candidates?.some(reference=>reference.id===origin.id&&reference.digest===origin.digest&&(!origin.observation||reference.observations?.some(item=>item.id===origin.observation.id&&item.digest===origin.observation.digest))));
 }else return null;
 // Repeated declarations do not choose one source by array position. The reader
 // can open a particular reply before continuing from its exact saved feedback.
 if(selected.length!==1)return null;
 const source=selected[0].origin;
 return {...basis,originalTurn:{turnId:source.turnId,turnDigest:source.turnDigest}};
}
resultIssueNextDeliveryContext=origin=>nativeGoalFeedbackBasis(currentResults,origin);

function nativeGoalNextAction(data,state,candidateReady){
 if(!data.selection.delivery)return null;
 if(['work-input','work-active','work-unknown','execution-active','execution-unknown'].includes(state.next))return null;
 const view=nativeGoalResultsView(data),original=base+'/work#delivery='+encodeURIComponent(data.selection.delivery);
 if(!view.valid||view.issue||['unknown','prepared','not-started'].includes(view.state))return [t('Check this delivery’s current state','核对本次交付当前状态'),view.issue||t('Its native outcome is not confirmed. Open the same delivery to inspect it.','原生结果尚未确认，请打开同一次交付核对。'),t('Open this delivery','查看本次交付'),original];
 if(view.state==='active'||view.turns.some(turn=>turn.state==='inProgress'))return [t('AI is continuing this delivery','AI 正在继续本次交付'),t('Earlier replies and selected materials remain readable below. Open the current delivery for live progress and requests.','下方保留已有答复与所选材料，当前进展和所需处理请回到本次交付查看。'),t('View current progress','查看当前进展'),original];
 if(view.state!=='complete')return [t('This delivery needs attention','本次交付需要处理'),t('The native goal is paused, blocked or limited. Review the original delivery and its requests before continuing.','原生目标已暂停、受阻或受限，请先查看原交付及其请求。'),t('Review this delivery','核对本次交付'),original];
 if(!['select-run','check-plan','requirements','scenarios','recheck','conditions','scope'].includes(state.next)||data.delivery.receipt.verdict?.decision==='failed')return null;
 const records=view.selections.flatMap(selection=>selection.records);
 if(records.some(row=>row.observation?.outcome==='fail'))return [t('Review the recorded problem','核对已记录问题'),t('A selected observation records a failure. Read its original material before further work.','所选观察记录了失败，请先阅读原材料再处理。'),t('Read the selected material','阅读所选材料'),'#native-goal-results'];
 if(candidateReady)return [t('Try this delivery’s selected result','体验本次交付选定的成果'),t('Open the selected component and record any problem there. Running-version evidence and acceptance remain visible separately.','打开选定组件即可体验，并可原位记录问题；运行版本证据与验收结论分别保留。'),t('View this result','查看这次成果'),'#candidate-results'];
 if(records.some(selectedResultPreview))return [t('Open this delivery’s recorded preview','打开本次交付记录的预览'),t('The native goal reported completion. Review the exact preview and material below; technical checks and business acceptance remain separate.','原生目标已报告结束，请打开下方准确预览和材料；工程检查与业务验收仍分别核对。'),t('View selected preview','查看本次预览'),'#native-goal-results'];
 if(records.some(row=>row.observation&&row.integrity==='intact'))return [t('Review this delivery’s materials','查看本次交付的材料'),t('The native replies selected these exact reports and evidence. Read them without first preparing another check plan.','原生答复选择了这些准确报告和证据，可直接阅读已有材料。'),t('Read selected materials','阅读本次材料'),'#native-goal-results'];
 if(view.page?.nextCursor)return [t('Earlier replies may contain this delivery’s materials','更早答复中可能有本次交付的材料'),t('This page has not selected a readable result. Continue through the same saved delivery history.','本页尚未列出可阅读成果，可继续查看同一次交付已保存的更早答复。'),t('View earlier replies and materials','查看更早答复与材料'),'#native-goal-navigation'];
 if(view.turns.some(turn=>turn.output.messages.length))return [t('Read the native delivery output','阅读原生交付产出'),t('The saved replies are available below. No usable preview is established by text alone.','下方可阅读已保存答复；答复文本本身不证明已有可用预览。'),t('Read the output','阅读产出'),'#native-goal-results'];
 return null;
}
function nativeGoalResultHref(delivery,turn){return base+'/results#'+new URLSearchParams({delivery,...(turn?{goalTurn:turn}:{})});}
function nativeGoalNavigationProtected(){
 try{return Boolean(window.clinxDraft?.hasChanges()||resultIssueBusy||resultIssueStorageBlocked||resultIssueDraft&&(resultIssueDraft.phase==='pending'||resultIssueDraft.phase==='draft'&&(resultIssueDraft.input.actual.trim()||resultIssueDraft.input.expected?.trim())));}catch{return true;}
}
function bindNativeGoalResultNavigation(anchor,data,turn){
 const view=nativeGoalResultsView(data),delivery=view.delivery,href=nativeGoalResultHref(delivery,turn),identity=nativeGoalSearchIdentity(data),turnDigest=turn?view.turns.find(item=>item.turnId===turn)?.digest:null;
 anchor.href=href;
 anchor.onclick=event=>{
  const now=nativeGoalResultsView(data);let sameHref=false;try{sameHref=new URL(anchor.href,location.origin).href===new URL(href,location.origin).href;}catch{}
  if(currentResults!==data||!anchor.isConnected||!now.valid||now.delivery!==delivery||nativeGoalSearchIdentity(data)!==identity||turn&&(!turnDigest||now.turns.find(item=>item.turnId===turn)?.digest!==turnDigest)||!sameHref){event?.preventDefault();return false;}
  if(event?.defaultPrevented)return false;
  if(event?.metaKey||event?.ctrlKey||event?.shiftKey||event?.altKey||event?.button>0||anchor.target&&anchor.target!=='_self')return;
  event?.preventDefault();
  if(nativeGoalNavigationProtected()){
   const note=t('Keep or finish the unsaved or unconfirmed edits before switching saved replies. Your current selection is unchanged.','当前有未保存或尚未确认的编辑，请先保存或处理后再切换答复。当前选择保持不变。');
   cancelNativeGoalSearch(note);$('results-state').textContent=note;return false;
  }
  cancelNativeGoalSearch();selection={delivery,...(turn?{goalTurn:turn}:{})};selectionError='';autoFindNativeMaterials=false;remember();return loadResults();
 };
 return anchor;
}
let nativeGoalSearch=null;
function nativeGoalHasMaterials(view){return view.selections.some(item=>item.report.results.length||item.report.candidates?.length);}
function nativeGoalSearchIdentity(data){const value=data.nativeGoal;return JSON.stringify([value.taskId,value.delivery,value.requestDigest,value.nativeRequestDigest,value.threadId,value.goalIdentityDigest,value.state,value.threadState,value.page?.snapshotDigest]);}
function nativeGoalSearchSourceIssue(data,view){
 if(!view.valid||view.issue||view.historyIssue)return view.issue||view.historyIssue||t('Saved reply sources could not be verified.','已保存答复来源无法核对。');
 if(data.candidates?.selection?.issue||data.candidates?.issues?.length)return data.candidates.selection?.issue||data.candidates.issues.join('\n');
 for(const turn of view.turns)if(turn.state!=='completed'||turn.itemsView!=='full'||turn.errorPresent!==false||!(turn.resultScanComplete===true||turn.resultScanComplete===undefined&&!turn.output.incomplete&&!turn.issue))return turn.issue||t('A saved reply is incomplete or its materials could not be checked.','某轮已保存答复尚不完整或其中材料无法核对。');
 return '';
}
function nativeGoalDraftProtected(){
 try{return Boolean(window.clinxDraft?.hasChanges()||resultIssueBusy||resultIssueDraft&&(resultIssueDraft.phase==='pending'||resultIssueDraft.phase==='draft'&&(resultIssueDraft.input.actual.trim()||resultIssueDraft.input.expected?.trim())||!$('result-issue-editor').hidden));}catch{return true;}
}
function cancelNativeGoalSearch(message=''){
 nativeGoalSearch=null;const stop=$('native-goal-search-stop');stop.hidden=true;stop.onclick=null;$('native-goal-search-status').textContent=message;$('native-goal-more').disabled=false;$('native-goal-page').disabled=false;
}
async function findEarlierNativeMaterials(data){
 if(currentResults!==data||nativeGoalSearch)return;
 const first=nativeGoalResultsView(data);if(!first.valid||!first.page?.nextCursor)return;
 const protectedNote=t('Material search stopped to preserve your open or unsaved feedback. Close or save it before searching again.','已停止查找材料，以保留你打开或尚未保存的反馈。请关闭或保存后再继续查找。');
 if(nativeGoalDraftProtected()){cancelNativeGoalSearch(protectedNote);return;}
 const sourceIssue=nativeGoalSearchSourceIssue(data,first);if(sourceIssue){cancelNativeGoalSearch(t('Material search stopped: ','材料查找已停止：')+sourceIssue);return;}
 const run={data,selection:{...selection},identity:nativeGoalSearchIdentity(data),generation:loadGeneration,draft:resultIssueDraft,issueGeneration:resultIssueGeneration,seen:new Set([first.page.cursor]),count:0};
 nativeGoalSearch=run;$('native-goal-more').disabled=true;$('native-goal-page').disabled=true;$('native-goal-search-stop').hidden=false;$('native-goal-search-stop').onclick=()=>cancelNativeGoalSearch(t('Material search cancelled. Your current page is unchanged.','已取消查找材料，当前所选页面保持不变。'));
 const current=()=>nativeGoalSearch===run&&currentResults===data&&loadGeneration===run.generation;
 const protectedNow=()=>nativeGoalDraftProtected()||resultIssueDraft!==run.draft||resultIssueGeneration!==run.issueGeneration;
 let cursor=first.page.nextCursor;
 try{while(cursor){
  if(!current())return;if(protectedNow()){cancelNativeGoalSearch(protectedNote);return;}
  if(run.seen.has(cursor))throw Error(t('The saved history repeats a page. Inspect this delivery before continuing.','已保存历史重复返回同一页，请先核对本次交付。'));run.seen.add(cursor);
  $('native-goal-search-status').textContent=t('Looking for this delivery’s materials… Checked replies: ','正在查找本次交付材料… 已核对答复：')+run.count;
  const requested={...run.selection,delivery:first.delivery,goalCursor:cursor};delete requested.goalTurn;
  const next=await api('/api/results?'+new URLSearchParams(requested));
  if(!current())return;if(protectedNow()){cancelNativeGoalSearch(protectedNote);return;}
  const view=nativeGoalResultsView(next);
  if(next.selection?.delivery!==first.delivery||next.selection?.goalCursor!==cursor||!view.valid||nativeGoalSearchIdentity(next)!==run.identity)throw Error(t('The returned page differs from this delivery or saved history. Refresh the same selection.','返回页面与本次交付或已保存历史不一致，请重新读取同一选择。'));
  const problem=nativeGoalSearchSourceIssue(next,view);if(problem)throw Error(problem);
  run.count+=view.turns.length;
  if(nativeGoalHasMaterials(view)||!view.page.nextCursor){
   const found=nativeGoalHasMaterials(view),note=found?(view.page.nextCursor?t('Found recorded materials. More earlier replies remain available to search.','已找到记录的材料，仍可继续查找更早答复。'):t('Found recorded materials. Their sources and acceptance limits remain visible below.','已找到记录的材料，下方保留其来源与验收范围。')):t('No material declaration was found in the replies checked by this search.','本次查找的答复中尚未发现材料声明。');
   nativeGoalSearch=null;selection={...requested,goalCursor:view.page.cursor};hideResult();renderResults(next);remember();$('results-state').textContent=t('Read at ','读取于 ')+resultTime(next.generatedAt);$('results-state').title=next.generatedAt;cancelNativeGoalSearch(note);return;
  }
  cursor=view.page.nextCursor;
 }
 }catch(error){if(current())cancelNativeGoalSearch(t('Material search stopped: ','材料查找已停止：')+error.message);}
 finally{if(nativeGoalSearch===run)cancelNativeGoalSearch();}
}
function renderNativeGoalPagination(data,view){
 const nav=$('native-goal-navigation'),more=$('native-goal-more'),page=$('native-goal-page'),latest=$('native-goal-current');nav.hidden=!view.valid||!view.page;more.hidden=page.hidden=!view.page?.nextCursor;more.disabled=page.disabled=!!nativeGoalSearch;more.onclick=page.onclick=latest.onclick=null;latest.href=nativeGoalResultHref(view.delivery||data.selection.delivery);
 if(!view.valid||!view.page)return;
 bindNativeGoalResultNavigation(latest,data);
 if(view.page.nextCursor){const expected=view.page.nextCursor;more.onclick=()=>currentResults===data&&findEarlierNativeMaterials(data);page.onclick=()=>{if(currentResults!==data||nativeGoalSearch||nativeGoalResultsView(currentResults).page?.nextCursor!==expected)return;selection={...selection,delivery:view.delivery,goalCursor:expected};delete selection.goalTurn;remember();return loadResults();};}
}
function clearNativeGoalResults(){ cancelNativeGoalSearch();resultIssueHideNextDelivery();$('native-goal-results').hidden=true;$('native-goal-navigation').hidden=true;$('native-goal-more').onclick=null;$('native-goal-current').onclick=null;$('native-goal-status').textContent='';$('native-goal-output').replaceChildren();$('native-goal-materials').replaceChildren(); }
function nativeGoalMessagePresentation(view,turn,message){
 const chosen=view.selections.find(item=>item.origin.turnId===turn.turnId&&item.origin.messageId===message.id);
 if(!view.valid||!chosen||message.truncated||message.phase!=='final_answer')return message.text;
 const raw=message.text,trimmed=raw.trim();let parsed,block=null;
 try{
  if(trimmed.startsWith('{'))parsed=JSON.parse(trimmed);
  else{const markers=raw.match(/\x60{3,}clinx-goal-results\b/g)||[];block=raw.match(/^(\x60{3,})clinx-goal-results[\t ]*\r?\n([\s\S]*?)\r?\n\1[\t ]*(?=\r?$)/m);if(markers.length!==1||!block)return raw;parsed=JSON.parse(block[2]);}
  if(!resultIssueSame(parsed,chosen.report))return raw;
 }catch{return raw;}
 // The exact selected declaration is already shown in its material cards.
 // Keep its unchanged original in source details, and read surrounding prose here.
 const prose=block?raw.slice(0,block.index)+raw.slice(block.index+block[0].length):'';
 return prose.trim()?prose:chosen.report.summary;
}
function renderNativeGoalResults(data){
 const view=nativeGoalResultsView(data),box=$('native-goal-results'),output=$('native-goal-output'),materials=$('native-goal-materials');box.hidden=!view.present;output.replaceChildren();materials.replaceChildren();renderNativeGoalPagination(data,view);if(!view.present)return;
 // Exact selected observations can stand on their own without a candidate manifest.
 // Explicit selection and all source issues remain visible.
 const candidates=data.candidates,explicit=selection.candidate||selection.observation||data.selection.candidate||data.selection.observation;
 if(view.valid&&view.state==='complete'&&!view.issue&&!view.historyIssue&&!explicit&&candidates?.selection?.kind==='none'&&!candidates.selection.issue&&!candidates.records?.length&&!candidates.history?.length&&!candidates.issues?.length&&!candidates.truncated&&view.selections.every(item=>item.records.every(row=>!row.issues.length))&&(view.selections.some(item=>item.records.some(selectedResultPreview))||!view.selections.length&&view.turns.some(turn=>turn.output.messages.length)||view.selections.some(item=>item.records.length)&&view.selections.every(item=>item.records.every(row=>row.observation&&row.integrity==='intact'&&row.localBinding==='matches'))||view.page?.nextCursor))$('candidate-results').hidden=true;
 const states={active:t('AI is continuing','AI 正在继续处理'),paused:t('Work paused','工作已暂停'),blocked:t('Work needs attention','工作需要处理'),usageLimited:t('Usage limit needs review','需要核对使用额度'),budgetLimited:t('Budget limit needs review','需要核对预算限制'),complete:t('AI work has finished; results are ready to review','AI 本次工作已结束，可以查看成果'),unknown:t('Work status is unconfirmed','工作状态尚未确认'),prepared:t('Ready to start','已准备，尚未开始'), 'not-started':t('Work has not started','工作尚未开始')};
 $('native-goal-status').textContent=[states[view.state],view.issue,view.historyIssue].filter(Boolean).join(' · ');$('native-goal-original').href=base+'/work#delivery='+encodeURIComponent(view.delivery||data.selection.delivery);$('native-goal-status').hidden=view.valid&&view.state==='complete'&&!view.issue&&!view.historyIssue;
 for(const selection of view.selections){
  const group=node('section',undefined,'goal-selected-group');group.dataset.turn=selection.origin.turnId;group.append(node('h3',selection.report.summary));const cards=node('div',undefined,'available-materials-list');for(const row of selection.records)renderSelectedMaterial(data,row,cards);group.append(cards);
  const source=node('details',undefined,'goal-turn-source');source.append(node('summary',t('Result source','成果来源')),node('small',t('Selected by native reply ','原生答复选择：')+selection.origin.turnId));bindNativeGoalResultNavigation(link(view.selections.length>1?group:source,t('View this result','查看这份成果'),nativeGoalResultHref(view.delivery,selection.origin.turnId),'result-link'),data,selection.origin.turnId);group.append(source);materials.append(group);
 }
 if(!view.selections.some(selection=>selection.records.length))materials.append(node('p',t('No readable material or preview is selected on this page. Other saved replies may contain results.','本页尚未列出可阅读材料或预览，其他已保存答复可能包含成果。'),'muted'));
 resultIssueRefreshContinuation();
 for(const turn of view.turns){
  const panel=node('details',undefined,'goal-turn'),labels={inProgress:t('AI is writing','AI 正在回复'),completed:t('AI reply','AI 答复'),failed:t('Reply ended with a failure','答复过程中出现失败'),interrupted:t('Reply interrupted','答复已中断')};panel.dataset.turn=turn.turnId;panel.open=!!data.selection.goalTurn||turn.output.messages.some(message=>message.phase==='final_answer'&&nativeGoalMessagePresentation(view,turn,message).trim())||view.turns.length===1&&!view.selections.some(item=>item.records.length);panel.append(node('summary',labels[turn.state]));
  const source=node('details',undefined,'goal-turn-source');source.append(node('summary',t('Original reply and source','原始答复与来源')),node('small',t('Original native turn: ','原生回合：')+turn.turnId));
  bindNativeGoalResultNavigation(link(source,t('Open this reply separately','单独查看这轮答复'),nativeGoalResultHref(view.delivery,turn.turnId),'result-link'),data,turn.turnId);
  if(turn.observedAt)source.append(node('small',t('Saved at ','保存于 ')+resultTime(turn.observedAt)));
  for(const message of turn.output.messages){const body=node('div',undefined,'goal-message-body');if(turn.output.messages.length>1)panel.append(node('strong',message.phase==='final_answer'?t('Final answer','最终答复'):message.phase==='commentary'?t('Progress update','进展说明'):t('AI message','AI 消息')));renderMessageBody(body,nativeGoalMessagePresentation(view,turn,message));panel.append(body);source.append(node('pre',message.text));if(message.truncated)panel.append(node('p',t('This displayed message was truncated.','此处展示的消息已截断。'),'material-limit'));}
  if(!turn.output.messages.length)panel.append(node('p',t('No readable agent message is present in this retained turn.','该回合保存的原件尚无可读 AI 消息。'),'muted'));
  if(turn.issue||turn.output.incomplete)panel.append(node('p',turn.issue||t('This output is incomplete.','该产出尚不完整。'),'material-limit'));panel.append(source);output.append(panel);
 }
}
`;

export function nativeGoalResultsHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="native-goal-results" class="result-panel" tabindex="-1" hidden aria-labelledby="native-goal-title"><h2 id="native-goal-title">${t('Results from this work', '本次成果')}</h2><p id="native-goal-status" role="status" aria-live="polite"></p><div id="native-goal-materials"></div><div id="native-goal-output"></div><nav id="native-goal-navigation" aria-label="${t('Saved delivery replies', '已保存交付答复')}" hidden><button type="button" id="native-goal-more" hidden>${t('Find earlier materials', '查找更早材料')}</button><button type="button" id="native-goal-page" hidden>${t('View the next page of replies', '逐页查看答复')}</button><button type="button" id="native-goal-search-stop" hidden>${t('Cancel material search', '取消查找材料')}</button><p id="native-goal-search-status" role="status" aria-live="polite"></p><a id="native-goal-current" class="result-link">${t('Read currently saved replies', '查看当前已保存答复')}</a></nav><details class="result-source-details"><summary>${t('Sources and review scope', '来源与审核范围')}</summary><a id="native-goal-original" class="result-link">${t('View work progress', '查看工作进展')}</a><p class="result-footnote">${t('Replies remain attached to their original native turns. Their order does not select a final deliverable, and recorded completion does not establish business acceptance.', '答复保留准确原生回合来源，排列顺序不决定最终交付；已记录结束也不代表业务验收通过。')}</p></details></section>`;
}
export const nativeGoalResultsCss =
  '#native-goal-results{scroll-margin-top:100px}.goal-turn{border-top:1px solid #e7e9f1;padding:12px 0}.goal-turn>strong{display:block;margin-top:18px}.goal-selected-group{margin:16px 0 22px}.goal-selected-group>small{display:block;margin-bottom:10px}.goal-selected-group>h3{white-space:pre-wrap;font-size:19px;line-height:1.6;margin:0 0 14px}.goal-turn>summary{cursor:pointer;font-size:14px;font-weight:600;padding:4px 0}.goal-message-body{padding:18px 0 12px}.goal-turn-source{font-size:12px;color:var(--wb-muted,#687386);margin-top:12px}.goal-turn-source>summary{cursor:pointer}.goal-turn-source>small{display:block;margin:8px 0;overflow-wrap:anywhere}.goal-turn-source>pre{font:12px/1.7 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:440px;overflow:auto}.goal-selected-group .goal-turn-source{padding-top:8px}.goal-selected-group>.result-link{display:inline-flex;margin-top:12px}';
