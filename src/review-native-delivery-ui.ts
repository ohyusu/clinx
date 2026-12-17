// Native goal presentation has its own provenance. It never creates a legacy turn record.
export const nativeDeliveryScript = String.raw`
const nativeDeliveryRows=new Map();
let nativeDeliveryOutputSignature='',nativeDeliveryOutputGeneration=0,nativeDeliveryOutputReading=false,nativeDeliveryOutput=null,nativeDeliveryOutputIssue='';
let nativeDeliveryOutputRetry,nativeDeliveryOutputRetryKey='',nativeDeliveryOutputRetryCount=0;
let nativeDeliveryRenderedOutput=null;
const nativeDeliveryOutputRows=new Map();
function nativeDelivery(value=deliveryView){return value?.driver==='native-goal'&&value.version===2;}
function nativeDeliveryNeedsPoll(value){
 if(!nativeDelivery(value))return false;
 if(['authorizing','preparing'].includes(value.state))return true;
 const goal=value.nativeGoal;
 if(!value.observationConnected||!goal?.connected||value.issue||goal.nativeIssue)return false;
 if(['running','awaiting-decision'].includes(value.state))return true;
 if(typeof goal.threadId!=='string'||!goal.threadId||!deliveryDigest(goal.goalIdentityDigest))return false;
 const history=goal.history;
 if(history?.automatic!==true||!deliveryDigest(history.snapshot))return false;
 if(goal.historyPending===true)return true;
 return value.state==='unknown'&&value.nativeState==='complete'&&goal.state==='complete'&&goal.goal?.status==='complete'&&goal.goal.threadId===goal.threadId&&goal.thread?.id===goal.threadId&&goal.thread?.status?.type==='active'&&goal.historyComplete===true&&!goal.historyIssue;
}
function nativeDeliveryPreview(value=preview){return value?.delivery?.input?.version===2&&value.delivery.input.selection?.driver==='native-goal';}
function nativeDeliveryPreviewValid(value=preview){return nativeDeliveryPreview(value)||Boolean(value&&Number.isFinite(Date.parse(value.expiresAt))&&Date.parse(value.expiresAt)>Date.now());}
function nativeDeliveryPrepareInput(input){
 const raw=$('native-delivery-budget').value.trim(),budget=raw?Number(raw):undefined;
 if(budget!==undefined&&(!Number.isSafeInteger(budget)||budget<=0))throw Error(t('Enter a positive whole-token budget or leave it empty.','请填写正整数 token 预算，或留空。'));
 if(nativeFeedbackContinuationValues.length&&!linkedNativeFeedbackContinuation)throw Error(t('Return to results and choose the saved feedback again.','请返回成果页重新选择已记录的问题。'));
 return {driver:'native-goal',locale:input.locale,...(input.source?{source:input.source}:{}),...(input.instruction?{instruction:input.instruction}:{}),...(linkedNativeFeedbackContinuation?{feedbackContinuation:linkedNativeFeedbackContinuation}:{}),...(budget===undefined?{}:{tokenBudget:budget})};
}
function renderNativeDeliveryPreparation(){
 const active=deliveryPreparing()&&!linkedDeliveryContinuation,box=$('native-delivery-prepare');box.hidden=!active;
 if(!active)return;
 // A fresh request waits behind the connection action; retained work stays visible.
 box.hidden=!allowed&&!preview&&!linkedNativeFeedbackContinuation&&!deliveryIssue&&!initialPending&&!pendingFollowup&&!operation&&!$('operation').value&&!creationPending&&!creationStorageBlocked&&!entryContextError;
 $('native-delivery-prepare-heading').textContent=linkedNativeFeedbackContinuation?t('Improve the selected result','改进这份成果'):t('Deliver this requirement','交付这份需求');
 $('native-delivery-feedback-context').hidden=!linkedNativeFeedbackContinuation;$('native-delivery-feedback-context').textContent=linkedNativeFeedbackContinuation?t('Your saved problem and the original result will be included. Review the scope, then start the next improvement without repeating the requirement.','已带上你记录的问题与原成果。核对范围后即可开始下一次改进，无需重新描述需求。'):'';
 $('native-delivery-feedback-original').hidden=!linkedNativeFeedbackContinuation;if(linkedNativeFeedbackContinuation)$('native-delivery-feedback-original').href=base+'/results#'+new URLSearchParams({delivery:linkedNativeFeedbackContinuation.delivery,...(linkedNativeFeedbackContinuation.originalTurn?{goalTurn:linkedNativeFeedbackContinuation.originalTurn.turnId}:{})});
 $('session-picker').hidden=true;$('remembered-session').hidden=true;$('host-steps').hidden=true;
 $('instruction-options').hidden=false;if($('host-instruction-form').parentElement!==$('native-delivery-instructions'))$('native-delivery-instructions').append($('host-instruction-form'));
 $('compose-section').hidden=true;$('entry-context').hidden=!entryContextError;if(entryContextError)$('entry-context').textContent=entryContextError;$('entry-previous-work').hidden=true;$('work-history').hidden=true;
 const source=$('source'),select=$('native-delivery-source'),signature=Array.from(source.options||[]).map(item=>[item.value,item.textContent,item.disabled]);
 if(select.dataset.options!==JSON.stringify(signature)){select.replaceChildren(...Array.from(source.options||[]).map(item=>{const option=document.createElement('option');option.value=item.value;option.textContent=item.textContent;option.disabled=item.disabled;return option;}));select.dataset.options=JSON.stringify(signature);}
 select.value=source.value;select.disabled=deliveryBusy||deliveryReading||preparationBusy||Boolean(preview);
 $('native-delivery-project').textContent=sourceDisplay(source.value)||t('Task workspace','任务工作区');
 $('native-delivery-prepare-button').hidden=Boolean(preview?.delivery);
 $('native-delivery-prepare-button').disabled=!allowed||deliveryBusy||deliveryReading||preparationBusy||Boolean(initialPending)||Boolean(entryContextError)||Boolean(deliveryIssue);
 $('native-delivery-budget').disabled=deliveryBusy||deliveryReading||preparationBusy;
}
function renderNativeDeliveryPreview(data){
 const source=data.input?.source||'';
 $('preview-session').textContent=t('A dedicated delivery for this requirement','本需求的专属交付');
 $('preview-project').textContent=sourceDisplay(source)||t('Task workspace','任务工作区');
 $('preview-scope').textContent=t('Investigation, implementation, authorized checks, repair and results.','调查、实现、已授权检查、修复与成果整理。');
 $('preview-session-id').textContent=t('Created when you explicitly start.','明确开始时建立。');
 $('preview-instruction').textContent=data.input?.instruction||nativeInfo?.task?.objective||t('Deliver the original requirement included below.','交付下方已包含的原始需求。');
 $('preview-next').hidden=true;
 $('policy-summary').replaceChildren();
 const p=document.createElement('p');p.textContent=t('The host’s current permissions will be checked before any model work starts. Existing project and task restrictions still apply.','任何模型工作开始前，系统会核对宿主当前权限；工程和任务已有约束继续生效。');$('policy-summary').append(p);
 $('policy').textContent=JSON.stringify({project:data.cwd,execution:'native-goal',tokenBudget:data.input?.tokenBudget??null},null,2);
 const settings=$('policy').parentElement;if(settings?.tagName==='DETAILS'){const label=settings.querySelector('summary');if(label)label.textContent=t('Delivery settings','交付设置');}
 $('expires').textContent=t('No clinx time or turn limit. The requirement and authorized scope are rechecked when you start.','clinx 不设时长或轮数上限；开始时会重新核对需求与授权范围。');
}
function clearConfirmedNativeDeliveryDraft(input,text,draftId){
 if(input.version!==2||input.selection?.driver!=='native-goal'||initialDraftId!==draftId||$('instruction').value!==text||text.trim()!==(input.selection.instruction||'').trim())return;
 if(!textDraftStore(draftId).clear())return;
 clearSubmittedInitialText(text);window.clinxDraft?.reset('host-instruction-form');pendingDraftControls();textDraftNotice(t('Submitted text cleared from draft recovery.','已提交文字已从草稿恢复中移除。'));
}
function assertNativeDelivery(value,expected){
 if(!nativeDelivery(value)||value.kind!=='delivery-delegation'||value.id!==expected||value.taskId!==nativeInfo?.task?.id||!deliveryDigest(value.requestDigest)||!deliveryDigest(value.inputDigest)||value.operation!==null||value.operationReady!==false||!Array.isArray(value.rounds)||value.rounds.length!==0||value.budget!==null||typeof value.ownerPresent!=='boolean'||typeof value.observationConnected!=='boolean'||typeof value.message!=='string'||!['authorizing','preparing','running','awaiting-decision','awaiting-review','stopped','unknown','failed'].includes(value.state)||deliveryTicket&&deliveryTicket.inputDigest!==value.inputDigest||deliveryView&&deliveryView.requestDigest!==value.requestDigest)throw Error(t('The native delivery does not match this saved start.','原生交付与已保留的开始身份不符。'));
 const goal=value.nativeGoal;
 if(goal!==null&&goal!==undefined&&(!goal.request||goal.request.id!==value.id||goal.request.taskId!==value.taskId||!deliveryDigest(goal.requestDigest)||typeof goal.connected!=='boolean'||!Array.isArray(goal.pending)||!Array.isArray(goal.turns)||goal.goalIdentityDigest!==null&&goal.goalIdentityDigest!==undefined&&!deliveryDigest(goal.goalIdentityDigest)))throw Error(t('The native goal identity could not be verified.','无法核对原生目标身份。'));
}
function clearNativeDeliveryOutput(){clearTimeout(nativeDeliveryOutputRetry);nativeDeliveryOutputRetry=undefined;nativeDeliveryOutputRetryKey='';nativeDeliveryOutputRetryCount=0;nativeDeliveryOutputGeneration++;nativeDeliveryOutputSignature='';nativeDeliveryOutputReading=false;nativeDeliveryOutput=null;nativeDeliveryOutputIssue='';nativeDeliveryRenderedOutput=null;nativeDeliveryOutputRows.clear();$('native-delivery-output-list').replaceChildren();}
function nativeDeliveryOutputKey(value){const goal=value?.nativeGoal;return goal?.threadId&&goal?.goalIdentityDigest?JSON.stringify([value.id,goal.threadId,goal.goalIdentityDigest,goal.state,goal.turns,goal.history?.snapshot??null,goal.historyComplete===true,goal.historyIssue??null,goal.nativeIssue??null]):'';}
function renderNativeDeliveryOutput(){
 const panel=$('native-delivery-output'),list=$('native-delivery-output-list');panel.hidden=!nativeDelivery(deliveryView)||!deliveryView.nativeGoal?.threadId;
 $('native-delivery-output-status').textContent=nativeDeliveryOutputIssue||(!nativeDeliveryOutput?t('Reading retained output…','正在读取已归档输出…'):nativeDeliveryOutput.historyIssue||nativeDeliveryOutput.nativeIssue||(!nativeDeliveryOutput.historyComplete?t('Only part of the native history has been observed.','目前只观测到部分宿主历史。'):''));
 if(!nativeDeliveryOutput||nativeDeliveryRenderedOutput===nativeDeliveryOutput)return;
 const turns=nativeDeliveryOutput.turns||[],identity=JSON.stringify([nativeDeliveryOutput.delivery,nativeDeliveryOutput.threadId,nativeDeliveryOutput.goalIdentityDigest]),rows=new Map(),nodes=[],restore=[],listPosition=[list.scrollTop,list.scrollLeft];
 for(let index=0;index<turns.length;index++){
  const turn=turns[index],key=JSON.stringify([identity,turn.turnId]),signature=JSON.stringify([turn.state,turn.issue,turn.output]);let row=nativeDeliveryOutputRows.get(key);
  if(!row){const details=document.createElement('details');details.className='native-goal-output-turn';details.open=index===0;row={details,signature:null,messages:new Map()};}
  const details=row.details;restore.push([details,details.scrollTop,details.scrollLeft]);
  if(row.signature!==signature){
   const summary=document.createElement('summary'),children=[summary],positions=new Map([...row.messages].map(([id,body])=>[id,[body.scrollTop,body.scrollLeft]])),messages=new Map(),occurrences=new Map();
   const names={inProgress:t('In progress','进行中'),completed:t('Turn completed','回合已结束'),failed:t('Turn failed','回合失败'),interrupted:t('Interrupted','已中断')};
   summary.textContent=t('AI reply','AI 回复')+' · '+(names[turn.state]||t('Recorded work','已记录工作'));summary.title=t('Original turn ID: ','原回合标识：')+turn.turnId;
   if(turn.issue||turn.output?.incomplete){const note=document.createElement('p');note.textContent=turn.issue||t('This output is incomplete.','本次输出尚不完整。');children.push(note);}
   for(const message of turn.output?.messages||[]){const occurrence=occurrences.get(message.id)||0;occurrences.set(message.id,occurrence+1);const id=JSON.stringify([message.id,occurrence]),body=document.createElement('div');body.className='host-output-message';renderMessageBody(body,message.text);const original=document.createElement('details'),originalLabel=document.createElement('summary'),raw=document.createElement('pre');original.className='message-original';raw.className='message-original-text';originalLabel.textContent=t('Original text','原始文本');raw.textContent=message.text;original.append(originalLabel,raw);children.push(body,original);messages.set(id,body);const position=positions.get(id);if(position)restore.push([body,...position]);if(message.truncated){const note=document.createElement('p');note.textContent=t('This displayed message is shortened; the archived original remains available.','此处缩短了消息展示，归档原文仍保留。');children.push(note);}}
   details.replaceChildren(...children);row.signature=signature;row.messages=messages;
  }
  rows.set(key,row);nodes.push(details);
 }
 if(!turns.length){const empty=document.createElement('p');empty.textContent=t('No native turn output has been observed yet.','尚未观测到原生回合输出。');nodes.push(empty);}
 if(list.children.length!==nodes.length||nodes.some((node,index)=>list.children[index]!==node))list.replaceChildren(...nodes);
 for(const [node,top,left]of restore){node.scrollTop=top;node.scrollLeft=left;}list.scrollTop=listPosition[0];list.scrollLeft=listPosition[1];
 nativeDeliveryOutputRows.clear();for(const [key,row]of rows)nativeDeliveryOutputRows.set(key,row);nativeDeliveryRenderedOutput=nativeDeliveryOutput;
}
async function readNativeDeliveryOutput(value){
 const signature=nativeDeliveryOutputKey(value);if(!signature||nativeDeliveryOutputReading||signature===nativeDeliveryOutputSignature)return;
 if(nativeDeliveryOutputRetryKey!==signature){clearTimeout(nativeDeliveryOutputRetry);nativeDeliveryOutputRetry=undefined;nativeDeliveryOutputRetryKey=signature;nativeDeliveryOutputRetryCount=0;}
 const generation=++nativeDeliveryOutputGeneration;nativeDeliveryOutputReading=true;nativeDeliveryOutputSignature=signature;nativeDeliveryOutputIssue='';
 try{
  const data=await api('/api/results?delivery='+encodeURIComponent(value.id));
  if(generation!==nativeDeliveryOutputGeneration||!nativeDelivery(deliveryView)||nativeDeliveryOutputKey(deliveryView)!==signature)return;
  const goal=data?.nativeGoal;
  if(!goal||goal.delivery!==value.id||goal.threadId!==value.nativeGoal.threadId||goal.goalIdentityDigest!==value.nativeGoal.goalIdentityDigest||!Array.isArray(goal.turns))throw Error(t('The retained output does not match this native goal.','归档输出与本原生目标不符。'));
  nativeDeliveryOutput=goal;
 }catch(error){if(generation===nativeDeliveryOutputGeneration){nativeDeliveryOutputIssue=error.message;nativeDeliveryOutputSignature='';if(nativeDelivery(deliveryView)&&nativeDeliveryOutputKey(deliveryView)===signature&&nativeDeliveryOutputRetryCount<1){nativeDeliveryOutputRetryCount++;nativeDeliveryOutputRetry=setTimeout(()=>{nativeDeliveryOutputRetry=undefined;if(nativeDelivery(deliveryView)&&nativeDeliveryOutputKey(deliveryView)===signature)void readNativeDeliveryOutput(deliveryView);},400);}}}
 finally{if(generation===nativeDeliveryOutputGeneration){nativeDeliveryOutputReading=false;renderNativeDeliveryOutput();if(nativeDelivery(deliveryView)&&nativeDeliveryOutputKey(deliveryView)!==signature)void readNativeDeliveryOutput(deliveryView);}}
}
function nativeDeliveryReplyIdentity(value,request){return JSON.stringify([value.id,value.requestDigest,value.nativeGoal.requestDigest,value.nativeGoal.goalIdentityDigest,request.request,request.turn,request.method,request.basisDigest,request.params]);}
function nativeDeliveryReplyCurrent(value,request,row){
 if(!nativeDelivery(deliveryView)||deliveryIssue||deliveryBusy||deliveryReading||!allowed||!deliveryView.observationConnected||!deliveryView.nativeGoal?.connected||nativeDeliveryRows.get(row.key)!==row||row.submitting||row.submitted)return false;
 return deliveryView.id===value.id&&deliveryView.requestDigest===value.requestDigest&&deliveryView.nativeGoal.pending.some(item=>item.canReply===true&&item.replyState==='unanswered'&&nativeDeliveryReplyIdentity(deliveryView,item)===row.signature);
}
function nativeDeliveryReplyStorage(value,request){return 'clinx-native-goal-reply:'+base+':'+value.id+':'+JSON.stringify([request.request,request.turn,request.basisDigest]);}
function renderNativeDeliveryRequests(value){
 const goal=value.nativeGoal,complete=value.state==='awaiting-review'&&value.nativeState==='complete',pending=complete?[]:goal?.pending||[],keys=new Set();$('native-delivery-requests').hidden=pending.length===0;
 for(const request of pending){
  if(!request||typeof request.request!=='string'||typeof request.turn!=='string'||typeof request.method!=='string'||!request.params||typeof request.params!=='object')continue;
  const key=JSON.stringify([value.id,request.request,request.turn,request.basisDigest]),signature=nativeDeliveryReplyIdentity(value,request);keys.add(key);let row=nativeDeliveryRows.get(key);
  if(row&&row.signature!==signature){row.box.remove();nativeDeliveryRows.delete(key);row=null;}
  if(!row){
   const box=document.createElement('section'),heading=document.createElement('h4'),notice=document.createElement('p');box.className='approval-panel';notice.setAttribute('role','status');
   const question=request.method==='item/tool/requestUserInput',approval=['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(request.method);
   heading.textContent=question?t('Your input is needed','需要你补充信息'):approval?t('Review this requested action','核对本次操作申请'):t('Inspect this native request','请核对本次原生请求');box.append(heading);
   row={key,box,signature,controls:[],submitting:false,submitted:false,notice};const retained=row;
   try{row.submitted=sessionStorage.getItem(nativeDeliveryReplyStorage(value,request))===signature;}catch{row.submitted=true;notice.textContent=t('Reply state cannot be retained in this tab. Recheck the native request before responding.','无法在本标签页保留回复状态，请先核对原生请求。');}
   const send=async answer=>{
    if(!nativeDeliveryReplyCurrent(value,request,retained))return;
    try{sessionStorage.setItem(nativeDeliveryReplyStorage(value,request),signature);if(sessionStorage.getItem(nativeDeliveryReplyStorage(value,request))!==signature)throw Error();}catch{notice.textContent=t('The reply identity could not be saved. Nothing was sent.','未能保存回复身份，尚未发送。');return;}
    retained.submitting=true;retained.submitted=true;deliveryBusy=true;renderNativeDeliveryRequests(deliveryView);
    try{const updated=await api('/api/deliveries/'+encodeURIComponent(value.id)+'/reply',{requestDigest:value.requestDigest,request:request.request,turn:request.turn,basisDigest:request.basisDigest,...answer});if(deliveryView?.id===value.id&&deliveryView.requestDigest===value.requestDigest)acceptDelivery(updated);}
    catch(error){if(deliveryView?.id===value.id){deliveryIssue=t('Reply receipt is unconfirmed. Read this same goal before another action. ','回复回执未确认，请先重新读取同一目标。')+error.message;notice.textContent=deliveryIssue;}}
    finally{retained.submitting=false;deliveryBusy=false;renderDeliveryDelegation();}
   };
   if(question&&Array.isArray(request.params.questions)&&request.params.questions.length){
    const answers=[];
    for(const q of request.params.questions){
     if(!q||typeof q.id!=='string'||typeof q.question!=='string')continue;
     const fieldset=document.createElement('fieldset'),legend=document.createElement('legend'),input=document.createElement('textarea');legend.textContent=q.question;fieldset.append(legend);input.setAttribute('aria-label',q.question);input.maxLength=8192;
     if(Array.isArray(q.options)){const choices=document.createElement('div');choices.className='native-choice-list';for(const choice of q.options){if(typeof choice?.label!=='string')continue;const button=document.createElement('button');button.type='button';button.textContent=choice.label;if(typeof choice.description==='string')button.title=choice.description;button.onclick=()=>{input.value=choice.label;retained.refresh?.();};choices.append(button);retained.controls.push(button);}fieldset.append(choices);}
     fieldset.append(input);box.append(fieldset);answers.push({id:q.id,input});retained.controls.push(input);input.oninput=()=>retained.refresh?.();
    }
    const button=document.createElement('button');button.type='button';button.textContent=t('Send answers','发送回答');button.onclick=()=>{if(answers.length!==request.params.questions.length||answers.some(item=>!item.input.value.trim()))return;void send({answers:Object.fromEntries(answers.map(item=>[item.id,item.input.value.trim()]))});};box.append(button);retained.controls.push(button);
    retained.refresh=()=>{const usable=nativeDeliveryReplyCurrent(value,request,retained);for(const control of retained.controls)control.disabled=!usable;button.disabled=!usable||answers.length!==request.params.questions.length||answers.some(item=>!item.input.value.trim());};
   }else if(approval){
    const presentation=document.createElement('div');box.append(presentation);renderHostApproval(presentation,{...request,key:request.request},{events:[]});
    const actions=document.createElement('div');actions.className='approval-actions';for(const [decision,en,zhText] of [['accept','Allow this request','允许本次请求'],['decline','Decline','拒绝'],['cancel','Cancel request','取消请求']]){const button=document.createElement('button');button.type='button';button.textContent=t(en,zhText);button.onclick=()=>void send({decision});actions.append(button);retained.controls.push(button);}box.append(actions);
   }else{const original=document.createElement('pre');original.textContent=JSON.stringify(request.params,null,2);box.append(original);notice.textContent=t('Use the native host to respond to this request type.','请在原生宿主中处理此类请求。');}
   box.append(notice);$('native-delivery-request-list').append(box);nativeDeliveryRows.set(key,retained);
  }
  if(request.replyState==='attempted')row.submitted=true;
  if(row.submitted)row.notice.textContent=request.continuation?.notification==='not-attempted'?t('Decision retained; dispatch was not attempted. Inspect the original native request before manual continuation.','决定已保存，未尝试派发。请在原生宿主核对后手动继续。'):t('A response was requested. Recheck the goal; this response will not be sent again.','已请求发送回复，请重新核对目标；此回复不会再次发送。');
  const usable=nativeDeliveryReplyCurrent(value,request,row);for(const control of row.controls)control.disabled=!usable;row.refresh?.();
 }
 for(const [key,row] of nativeDeliveryRows)if(!keys.has(key)){row.box.remove();nativeDeliveryRows.delete(key);}
}
function nativeDeliveryNote(value){
 if(value.nativeWaiting?.requiresNativeClient)return t('The host is waiting for input. This connection has no replyable original request; handle it in the native host without creating another delivery.','AI 正在等待输入。本连接没有可回复的原始请求，请到原生 AI 中处理，无需新建交付。');
 if(value.state==='awaiting-decision')return t('Respond to the question or permission request below. This same delivery retains its context.','请处理下方具体问题或权限申请，同一次交付会保留上下文继续。');
 if(['authorizing','preparing'].includes(value.state))return t('Preparing the original requirement and this delivery. Work starts automatically after the current scope is checked; no second start is needed.','正在整理原始需求并准备本次交付，核对当前范围后会自动开始，无需再次启动。');
 if(value.nativeState==='paused'&&value.state!=='stopped')return t('Future goal work is paused, but stopping the current turn is not confirmed. Read the host progress to check it.','已暂停后续工作，当前回合是否停止尚未确认，请读取 AI 进展核对。');
 if(value.state==='stopped')return t('The goal is paused and its current work is confirmed inactive. The original output remains available.','已确认目标暂停，当前工作不再运行；原始产出仍可查看。');
 if(value.nativeState==='complete'&&value.state==='awaiting-review')return t('The host reports this goal complete. Review this delivery’s output and actual checks against your requirement.','AI 报告本目标已完成，请对照需求审阅本次产出与实际检查。');
 if(['budgetLimited','usageLimited'].includes(value.nativeState))return t('The native host reports a usage limit. Review its configured budget or service availability before continuing the same goal.','原生 AI 报告用量受限，请核对其预算或服务额度后，继续同一目标。');
 if(value.nativeState==='blocked')return t('The native goal is blocked. Review the recorded output to see what needs attention.','本目标遇到阻塞，请查看已记录的产出与待处理事项。');
 if(value.state==='running')return value.observationConnected?t('This goal remains active within the original authorization. Follow progress and results here; respond only when needed.','本目标在原授权范围内持续推进，在这里查看进展与成果，需要时再介入。'):t('The last observed goal was active. Recheck the original host for its current progress.','上次观测的目标仍处于激活状态，请读取原 AI 的当前进展。');
 return t('The original delivery and its output are retained. Recheck this same goal before another action.','原始交付与产出已保留，请先核对同一目标，再采取下一步操作。');
}
function renderNativeDelivery(value){
 const goal=value.nativeGoal,names={authorizing:t('Starting delivery','正在开始交付'),preparing:t('Preparing delivery','正在准备交付'),running:t('Delivery in progress','正在交付'),'awaiting-decision':t('Your response is needed','需要你处理'),'awaiting-review':value.nativeState==='complete'?t('Results are ready for review','成果待审阅'):t('Delivery needs attention','交付需要处理'),stopped:t('Delivery stopped','交付已停止'),unknown:t('Delivery progress needs checking','交付进展待核对'),failed:t('Delivery could not continue','交付未能继续')};
 $('native-delivery-state').hidden=false;$('delivery-heading').textContent=deliveryIssue?t('Delivery status needs checking','交付状态待核对'):names[value.state]||names.unknown;
 $('delivery-note').textContent=deliveryIssue||nativeDeliveryNote(value);
 $('native-delivery-connection').textContent=value.observationConnected?t('Connected to this delivery.','已连接本次交付。'):t('Showing retained observations. Read host progress to check the original goal.','当前展示已保留的观测；读取宿主进展可核对原目标。');
 $('native-delivery-scope').textContent=t('No clinx time or turn limit. The original authorization and the host’s own configuration apply.','clinx 不设时长或轮数上限；原授权范围和宿主自身配置继续生效。');
 if(nativeInfo?.connection?.executionLifetime==='local-process')$('native-delivery-scope').textContent+=' '+t('This host runs in the current local process; keep that process running while delivery continues.','此宿主随当前本地进程运行，持续交付期间请保持该进程运行。');
 const usage=goal?.goal;$('native-delivery-usage').hidden=!(Number.isSafeInteger(usage?.tokensUsed)&&usage.tokensUsed>0||Number.isSafeInteger(usage?.tokenBudget));$('native-delivery-usage').textContent=usage?t('Native token usage: ','AI 已用 token：')+(Number.isSafeInteger(usage.tokensUsed)?usage.tokensUsed.toLocaleString():'—')+(Number.isSafeInteger(usage.tokenBudget)?t(' · Host budget: ',' · 宿主预算：')+usage.tokenBudget.toLocaleString():''):'';
 $('native-delivery-observed').textContent=goal?.observedAt?t('Last observed: ','上次观测：')+new Date(goal.observedAt).toLocaleString():t('Waiting for the first native observation.','等待首次宿主观测。');
 $('native-delivery-boundary').textContent=value.state==='awaiting-review'&&value.nativeState==='complete'?t('The host reports its goal complete. Review the actual result and checks before accepting the business outcome.','宿主报告目标完成；请核对实际成果与检查，再确认业务验收。'):t('Progress reports and completed turns do not establish business acceptance.','进展报告和回合结束不代表业务验收完成。');
 $('delivery-recorded-progress').hidden=true;$('delivery-selected-results').hidden=true;$('delivery-round-history').hidden=true;$('delivery-decisions').hidden=true;
 $('delivery-detail').textContent=[value.message,goal?.nativeIssue,goal?.historyIssue,goal?.threadId?t('Native session: ','原生会话：')+goal.threadId:'',goal?.goalIdentityDigest?t('Goal identity: ','目标身份：')+goal.goalIdentityDigest:''].filter(Boolean).join('\n');
 $('delivery-stop').hidden=!(goal?.goalIdentityDigest||['authorizing','preparing'].includes(value.state))||!['running','awaiting-decision','unknown','preparing','authorizing'].includes(value.state);$('delivery-stop').disabled=deliveryBusy||deliveryReading||!allowed;
 $('delivery-refresh').textContent=t('Read host progress','读取宿主进展');$('delivery-refresh').disabled=deliveryBusy||deliveryReading||!allowed;
 $('delivery-continue').hidden=true;$('delivery-results').hidden=!goal?.threadId;$('delivery-results').href=base+'/results#delivery='+encodeURIComponent(value.id);
 for(const id of ['host-steps','compose-section','session-picker','remembered-session','preview-section','followup-section','work-next','work-section'])$(id).hidden=true;
 $('host-work-state').textContent=$('delivery-heading').textContent;$('host-introduction').textContent=$('delivery-note').textContent;
 $('previous-operation').hidden=true;$('return-operation').hidden=true;
 renderNativeDeliveryRequests(value);renderNativeDeliveryOutput();void readNativeDeliveryOutput(value);
}
async function observeNativeDelivery(){
 const value=deliveryView;if(!nativeDelivery(value)||deliveryBusy||deliveryReading)return;
 const generation=++deliveryGeneration;deliveryReading=true;clearTimeout(deliveryPoll);renderDeliveryDelegation();
 try{const updated=await api('/api/deliveries/'+encodeURIComponent(value.id)+'/observe',{});if(generation!==deliveryGeneration)return;nativeDeliveryOutputSignature='';acceptDelivery(updated);}
 catch(error){if(generation===deliveryGeneration)deliveryIssue=error.message;}
 finally{if(generation===deliveryGeneration){deliveryReading=false;renderDeliveryDelegation();}}
}
$('native-delivery-prepare-button').onclick=()=>prepare();
$('native-delivery-source').onchange=()=>{$('source').value=$('native-delivery-source').value;invalidate();renderNativeDeliveryPreparation();};
$('native-delivery-budget').oninput=()=>{invalidate();renderNativeDeliveryPreparation();};
`;

export function nativeDeliveryHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return (
    '<section id="native-delivery-prepare" hidden aria-label="' +
    t('Prepare continuous delivery', '准备持续交付') +
    '"><h2 id="native-delivery-prepare-heading">' +
    t('Deliver this requirement', '交付这份需求') +
    '</h2><p>' +
    t(
      'Start once. The host continues investigation, implementation and authorized checks, asking for your input when needed.',
      '明确开始后，宿主持续推进调查、实现和已授权检查，需要时请你介入。',
    ) +
    '</p><p id="native-delivery-feedback-context" hidden></p><p><a id="native-delivery-feedback-original" hidden>' +
    t('Review the original result', '查看原成果') +
    '</a></p><label>' +
    t('Project', '工程') +
    '<select id="native-delivery-source"></select></label><p id="native-delivery-project" class="muted"></p><details><summary>' +
    t('Optional usage budget', '可选用量预算') +
    '</summary><label>' +
    t('Token budget', 'Token 预算') +
    '<input id="native-delivery-budget" type="number" min="1" step="1" inputmode="numeric" autocomplete="off"></label><p class="muted">' +
    t(
      'Leave empty to add no clinx budget. The host may have its own limits.',
      '留空则不添加 clinx 预算；宿主可能有自身的用量设置。',
    ) +
    '</p></details><div id="native-delivery-instructions"></div><button id="native-delivery-prepare-button" class="host-primary-action" type="button">' +
    t('Review delivery scope', '核对交付范围') +
    '</button></section>'
  );
}
export function nativeDeliveryProgressHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return (
    '<section id="native-delivery-state" hidden><p id="native-delivery-connection" role="status" aria-live="polite"></p><p id="native-delivery-scope"></p><p id="native-delivery-usage" class="muted" hidden></p><p id="native-delivery-observed" class="muted"></p><p id="native-delivery-boundary" class="muted"></p><section id="native-delivery-requests" hidden aria-label="' +
    t('Your response is needed', '需要你处理') +
    '"><h3>' +
    t('Your response is needed', '需要你处理') +
    '</h3><div id="native-delivery-request-list"></div></section><section id="native-delivery-output" hidden aria-label="' +
    t('Native progress and output', '原生进展与输出') +
    '"><h3>' +
    t('Progress and output', '进展与输出') +
    '</h3><p id="native-delivery-output-status" role="status"></p><div id="native-delivery-output-list"></div></section></section>'
  );
}
