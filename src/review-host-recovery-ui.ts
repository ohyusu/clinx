// Explicit native-history observation. This view never retries work or prepares a turn.
export const hostRecoveryScript = String.raw`
function nativeRecoveryConfirmed(data){const recovery=data?.nativeRecovery,input=data?.request?.input;return !!recovery&&!!input&&!data.nativeRecoveryIssue&&!data.connected&&['completed','failed','interrupted'].includes(data.state)&&recovery.state===data.state&&recovery.id===input.id&&recovery.taskId===data.request.taskId&&recovery.threadId===input.session&&recovery.turnId===data.turn&&recovery.requestDigest===data.requestDigest&&/^[a-f0-9]{64}$/.test(recovery.ackDigest||'')&&recovery.cwd===data.request.cwd&&typeof recovery.cwd==='string'&&typeof recovery.errorPresent==='boolean'&&(recovery.state!=='completed'||recovery.errorPresent===false)&&typeof recovery.observedAt==='string'&&Number.isFinite(Date.parse(recovery.observedAt))&&(!data.result||data.result.state==='unknown');}
const hostRecoveryView=(()=>{
 let current=null,generation=0,busy=false;
 const button=()=>$('native-recovery-check');
 const identity=data=>typeof data?.request?.taskId==='string'&&typeof data.request.input?.session==='string'&&/^[a-f0-9-]{36}$/.test(data.request.input?.id||'')&&/^[a-f0-9]{64}$/.test(data.requestDigest||'')&&typeof data.turn==='string'&&data.turn.length>0&&data.turn.length<=128?JSON.stringify([data.request.taskId,data.request.input.id,data.request.input.session,data.requestDigest,data.turn]):null;
 function clear(){generation++;current=null;busy=false;$('native-recovery').hidden=true;button().disabled=true;$('native-recovery-issue').textContent='';}
 function render(data){
  generation++;busy=false;current=data;
  const recovery=data?.nativeRecovery,unknown=data?.state==='unknown',issue=data?.nativeRecoveryIssue||data?.recoveryCheck?.reason||data?.reconcileReason||'';
  const visible=!!recovery||unknown||!!data?.nativeRecoveryIssue;
  $('native-recovery').hidden=!visible;button().hidden=!!recovery||!unknown;
  button().disabled=!(data?.canReconcile===true&&identity(data)&&!data.connected&&recordFresh&&allowed);
  $('native-recovery-issue').textContent=issue;$('native-recovery-details').hidden=!issue;
  const states={completed:t('This turn completed','本轮已完成'),failed:t('This turn failed','本轮执行失败'),interrupted:t('This turn was interrupted','本轮已中断')};
  if(nativeRecoveryConfirmed(data)){
   $('native-recovery-title').textContent=t('Confirmed in native history: ','原生历史已确认：')+states[recovery.state];
   $('native-recovery-description').textContent=t('The saved confirmation belongs to this exact session and turn. Review the retained output and current checks before continuing.','已保存与原会话、原回合对应的核对结果。继续前请审阅已保留产出和当前检查。');
   $('native-recovery-time').textContent=t('Checked at ','核对时间：')+recovery.observedAt;
  }else{
   $('native-recovery-title').textContent=data?.nativeRecoveryIssue?t('Saved confirmation needs inspection','已保存核对记录需要检查'):t('Check what happened to this work','核对这次工作的实际结果');
   $('native-recovery-description').textContent=data?.canReconcile===true?t('Read this turn’s status from the connected AI host. The original work will not be sent again.','从已连接的 AI 宿主读取原回合状态，不会重新发送原工作。'):t('Retain this work while checking the original AI connection and history. The result is still unconfirmed.','请保留这次工作，核对原 AI 连接与历史；当前结果仍未确认。');
   $('native-recovery-time').textContent='';
  }
 }
 button().onclick=async()=>{
  const selected=current,key=identity(selected);
  if(busy||!key||selected?.canReconcile!==true||selected.connected||!recordFresh||!allowed)return;
  const epoch=generation,id=selected.request.input.id,version=++recordVersion;
  busy=true;clearTimeout(poll);button().disabled=true;
  $('native-recovery-description').textContent=t('Reading the original turn from native history…','正在读取原回合的原生历史…');
  try{
   const data=await api('/api/host-turns/'+encodeURIComponent(id)+'/reconcile',{requestDigest:selected.requestDigest,turn:selected.turn});
   if(epoch!==generation||version!==recordVersion||identity(current)!==key)return;
   if(identity(data)!==key||!['confirmed','unresolved'].includes(data?.recoveryCheck?.state))throw Error(t('The returned confirmation does not match this work. Read the original operation again.','返回的核对结果与本次工作不符，请重新读取原操作。'));
   if(data.recoveryCheck.state==='confirmed'&&!nativeRecoveryConfirmed(data)&&!(data.result?.id===id&&data.result.state===data.state&&['completed','failed','interrupted'].includes(data.state)&&!data.nativeRecoveryIssue))throw Error(t('The response has no matching confirmed outcome. Read the original operation again.','响应没有与原操作匹配的已确认结果，请重新读取原操作。'));
   renderWorkRecovery(data);
  }catch(error){
   if(epoch!==generation||version!==recordVersion||identity(current)!==key)return;
   $('native-recovery-description').textContent=t('The check was not confirmed. Read this operation again to inspect any saved confirmation.','本次核对未确认完成。请重新读取本操作，核对是否已保存结果。');
   $('native-recovery-issue').textContent=error.message;$('native-recovery-details').hidden=false;
   button().disabled=true;$('retry-read').hidden=false;
  }finally{if(epoch===generation)busy=false;}
 };
 return {clear,render};
})();
function renderWorkRecovery(data){render(data);void loadWorkHistory();const parent=deliveryTicket?.id||linkedDelivery;if(data.recoveryCheck?.state==='confirmed'&&parent&&deliveryView?.id===parent&&deliveryView.taskId===data.request.taskId&&deliveryView.operation===data.request.input.id)void readDeliveryDelegation();}
`;

export function hostRecoveryHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<aside id="native-recovery" class="native-recovery" hidden aria-labelledby="native-recovery-title"><h3 id="native-recovery-title"></h3><p id="native-recovery-description" role="status" aria-live="polite"></p><p id="native-recovery-time" class="muted"></p><button id="native-recovery-check" type="button" disabled>${t('Check native result', '核对原生结果')}</button><details id="native-recovery-details" hidden><summary>${t('Check details', '查看核对详情')}</summary><p id="native-recovery-issue"></p></details></aside>`;
}

export const hostRecoveryCss =
  '.native-recovery{border:1px solid #d9dfed;border-radius:10px;background:#f7f9fc;padding:16px 18px;margin:14px 0}.native-recovery h3{margin:0 0 6px}.native-recovery p{margin:6px 0;overflow-wrap:anywhere}.native-recovery button{margin:8px 0}.native-recovery details{margin-top:8px}';
