export const hostCreateScript = String.raw`
let creationPending=null,creationBusy=false,creationStorageBlocked=false,creationRetry=null;
function creationNotice(value){$('session-create-status').textContent=value;}
function creationProblem(error){$('session-create-error').textContent=typeof error==='string'?error:'';$('session-create-details').hidden=!error;}
const creationStore=sessionDraftStore('session-create',token+':'+base,value=>draftKeys(value,['id','source','expectedDigest','endpoint','directory'])&&operationId(value.id)&&typeof value.source==='string'&&typeof value.expectedDigest==='string'&&/^[a-f0-9]{64}$/.test(value.expectedDigest)&&typeof value.endpoint==='string'&&typeof value.directory==='string',()=>{creationStorageBlocked=true;creationNotice(t('Recovery storage is unavailable. Use an existing session, or restore browser storage and reload before creating one.','恢复记录不可用。请先使用已有会话，或恢复浏览器存储、刷新后再新建。'));creationControls();});
function creationControls(){
 const occupied=creationBusy||connected||preparationBusy||investigationDelegationBlocksWork();
 $('session-create-area').hidden=nativeInfo?.allowCreate!==true&&!creationPending&&!creationStorageBlocked;
 $('session-create').hidden=Boolean(creationPending);
 $('session-create').disabled=!allowed||nativeInfo?.allowCreate!==true||occupied||creationStorageBlocked||sessionsLoading||invalidFocus||Boolean(verificationSelectionError)||Boolean(initialPending)||!nativeInfo?.scopes?.some(x=>(x.source||'')===$('source').value&&x.directory);
 $('session-create-inspect').hidden=!creationPending;
 $('session-create-inspect').disabled=occupied;
 $('session-create-retry').hidden=!creationRetry||creationRetry!==creationPending?.id;
 $('session-create-retry').disabled=!allowed||nativeInfo?.allowCreate!==true||occupied||creationStorageBlocked||sessionsLoading||invalidFocus||Boolean(verificationSelectionError)||Boolean(initialPending);
 $('session-create-find').hidden=!creationPending||Boolean(creationRetry);
 $('session-create-find').disabled=!allowed||occupied||sessionsLoading;
 $('source').disabled=creationBusy;
}
function creationChosen(){if(creationPending&&creationStore.clear()){creationPending=null;creationRetry=null;creationNotice('');creationProblem(null);creationControls();}}
function applyCreatedSession(data,prepareNow){
 const saved=creationPending,request=data.request;
 if(!saved||request?.input?.id!==saved.id||request.input.expectedDigest!==saved.expectedDigest||(request.input.source||'')!==saved.source||request.cwd!==saved.directory||request.endpoint!==saved.endpoint)throw Error(t('Creation record does not match this request. Inspect it before continuing.','创建记录与当前请求不符，请先核对。'));
 creationRetry=null;creationProblem(data.result?.error);
 if(data.state==='not-created'&&data.result?.state==='not-created'&&data.result.id===saved.id&&data.result.dispatch==='not-sent'&&data.result.session===null&&typeof data.result.error==='string'){
  creationRetry=saved.id;
  creationNotice(t('No session was created: the request did not reach session creation. Restore the native connection, then retry here. Your work request is retained.','会话尚未创建：请求未进入宿主创建步骤。恢复原生连接后，可在这里重试；工作要求仍保留。'));
  creationControls();return;
 }
 if(data.state!=='created'||data.result?.state!=='created'||data.result.id!==saved.id||!operationId(data.result.session)){
  creationNotice(t('The host may already have created a session. Inspect the result or find existing sessions before continuing; nothing will be recreated automatically.','宿主可能已经创建了会话。请查看结果或查找已有会话后继续；不会自动重复创建。'));
  creationControls();return;
 }
 if(nativeInfo?.endpoint!==saved.endpoint||nativeInfo.digest!==saved.expectedDigest||$('source').value!==saved.source){creationNotice(t('A session was created for the earlier project. Return to that project and inspect the result before using it.','已为之前选择的工程创建会话。请切回对应工程，再查看创建结果。'));return;}
 invalidate();$('session').value=data.result.session;$('allow-load').checked=prepareNow;chosenSessionTitle=t('Session for this requirement','当前需求的专用会话');$('selected-session').textContent=chosenSessionTitle;
 const selection={version:1,host:'codex',endpoint:saved.endpoint,source:saved.source,directory:saved.directory,session:data.result.session,title:chosenSessionTitle};
 if(saveBrowserHostSelection(selectionKey,selection)){rememberedSession=selection;creationChosen();}renderRememberedSession();
 creationNotice(t('Your session is ready. Review the request and native settings before sending.','会话已就绪，请核对本次请求和原生设置后发送。'));
 if(prepareNow)return prepare();
}
async function inspectCreation(){
 if(!creationPending||creationBusy||connected||preparationBusy)return;
 creationBusy=true;creationRetry=null;preparationControls();
 try{applyCreatedSession(await api('/api/host-session-creations/'+creationPending.id),false);}
 catch(e){creationNotice(t('Could not confirm the creation result. No request was resent. Inspect native sessions before continuing.','无法确认创建结果，未重复发送请求。请检查原生会话后继续。'));creationProblem(e.message);}
 finally{creationBusy=false;preparationControls();}
}
$('session-create-inspect').onclick=inspectCreation;
$('session-create-find').onclick=()=>{if($('session-create-find').disabled)return;$('session-picker').open=true;return readSessions();};
async function createSessionNow(){
 if(investigationDelegationBlocksWork()||$('session-create').disabled||creationPending||creationStorageBlocked)return;
 const scope=nativeInfo?.scopes?.find(x=>(x.source||'')===$('source').value&&x.directory);
 if(!scope||!nativeInfo.digest)return;
 const saved={id:crypto.randomUUID(),source:$('source').value,expectedDigest:nativeInfo.digest,endpoint:nativeInfo.endpoint,directory:scope.directory};
 if(!creationStore.save(saved))return;
 creationPending=saved;creationRetry=null;creationBusy=true;invalidate();creationProblem(null);preparationControls();creationNotice(t('Creating a session in this project…','正在为当前工程创建会话…'));
 let data;try{data=await api('/api/host-session-creations',{id:saved.id,expectedDigest:saved.expectedDigest,...(saved.source?{source:saved.source}:{})});}
 catch(e){creationNotice(t('The creation result could not be confirmed. Inspect it before continuing; no automatic retry.','创建结果未能确认，请先查看结果；不会自动重试。'));creationProblem(e.message);}
 finally{creationBusy=false;preparationControls();}
 if(data){try{await applyCreatedSession(data,true);}catch(e){creationNotice(t('Could not use the creation result. Inspect its details before continuing.','创建结果无法使用，请先查看详情再继续。'));creationProblem(e.message);}finally{preparationControls();}}
}
$('session-create').onclick=createSessionNow;
$('session-create-retry').onclick=async()=>{
 if(investigationDelegationBlocksWork()||$('session-create-retry').disabled||!creationPending||creationRetry!==creationPending.id)return;
 const saved=creationPending;creationBusy=true;preparationControls();
 creationNotice(t('Checking the current project before retrying…','正在核对当前工程，准备重试…'));
 let retry=false;
 try{
  const fresh=await api('/api/host-turns'),scope=fresh.scopes?.find(x=>(x.source||'')===saved.source&&x.directory);
  if(creationPending!==saved||$('source').value!==saved.source||fresh.endpoint!==saved.endpoint||scope?.directory!==saved.directory||!fresh.enabled||!fresh.allowCreate)throw Error(t('Project or connection settings changed. Reload and review the current selection before creating a session.','工程或连接设置已变化，请刷新并核对当前选择后创建会话。'));
  nativeInfo=fresh;applyInvestigationDelegation(fresh);allowed=fresh.enabled===true;if(investigationDelegationBlocksWork())return;
  if(!creationStore.clear())return;
  creationPending=null;creationRetry=null;retry=true;
 }catch(e){creationNotice(t('Nothing was created. Check the current connection or project before retrying.','尚未创建会话，请检查当前连接或工程后再重试。'));creationProblem(e.message);}
 finally{creationBusy=false;preparationControls();}
 if(retry)return createSessionNow();
};
function restoreCreation(){creationPending=creationStore.read();creationRetry=null;if(creationPending)creationNotice(t('A previous session creation needs inspection. Your request was not resent.','上次创建会话的结果需要核对，未重复发送请求。'));creationControls();}
`;

export function hostCreateHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<div id="session-create-area" hidden><button id="session-create" type="button">${t('New session and prepare', '新建专用会话并准备')}</button><p class="muted">${t('Uses this project’s native settings and initialization. You review the request and permissions before work starts.', '沿用当前工程的原生设置并初始化；开始工作前会核对请求和权限。')}</p><p id="session-create-status" class="muted" role="status" aria-live="polite"></p><div><button id="session-create-retry" type="button" hidden>${t('Reconnect and create session', '重新连接并创建')}</button><button id="session-create-inspect" type="button" hidden>${t('Inspect creation result', '查看创建结果')}</button><button id="session-create-find" type="button" hidden>${t('Find existing sessions', '查找已有会话')}</button></div><details id="session-create-details" hidden><summary>${t('Failure details', '失败详情')}</summary><pre id="session-create-error"></pre></details></div>`;
}
