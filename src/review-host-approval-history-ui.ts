// Local request/response metadata only. This view never offers approval actions,
// reads native history, or treats a socket send as permission being applied.
export const hostApprovalHistoryScript = String.raw`
const hostApprovalHistoryView=(()=>{
 let operation=null,signature='';
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
 const box=()=>$('approval-history'),content=()=>$('approval-history-content');
 const clear=()=>{operation=null;signature='';box().hidden=true;box().open=false;content().replaceChildren();};
 const field=(parent,label,value)=>{const row=el('p');row.append(el('strong',label+' '),el('span',value));parent.append(row);};
 function render(data){
  const id=data?.request?.input?.id;
  if(!id){clear();return;}
  if(operation!==id){clear();operation=id;}
  const history=data.approvalHistory,next=JSON.stringify([data.turn,data.request.taskId,data.request.input.session,history??null]);
  if(signature===next)return;
  signature=next;
  const open=new Set([...content().querySelectorAll('details')].filter(node=>node.open).map(node=>node.dataset.request));
  content().replaceChildren();box().hidden=false;
  const entries=Array.isArray(history?.entries)?history.entries:[];
  const valid=entries.every(entry=>entry?.request?.id===id&&entry.request.taskId===data.request.taskId&&entry.request.threadId===data.request.input.session&&entry.request.turnId===data.turn);
  const available=history?.status==='available'&&valid;
  $('approval-history-title').textContent=t('Permission response records','权限处理记录')+(available?' · '+entries.length:'');
  if(!available){
   const absent=!history||history.status==='missing';
   content().append(el('p',absent?t('No request summaries were retained for this work. This does not establish that no permission requests occurred.','本轮没有保留权限请求摘要，不能据此认定没有发生过权限请求。'):t('Permission records could not be read or matched to this work. No older records were substituted.','权限记录无法读取或与本轮对应，未用旧记录替代。')));
   if(!absent&&history?.issue)field(content(),t('Read issue','读取问题'),history.issue);
   return;
  }
  content().append(el('p',t('These local records show requests and response attempts. Native application remains unknown. Command, reason and path text are not retained; inspect the original native request to check its full scope.','以下本地记录仅说明请求与回复尝试，宿主是否采纳仍未知。命令、原因与路径正文未保存；核对完整范围仍需查看原生请求。')));
  for(const entry of entries){
   const request=entry.request,reply=entry.reply,article=el('article'),kind=request.method==='item/fileChange/requestApproval'?t('File change request','文件修改请求'):t('Command request','命令请求');
   const decisions={accept:t('Allow this request','允许本次请求'),decline:t('Decline','拒绝'),cancel:t('Cancel request','取消请求')};
   article.append(el('strong',kind));
   const stages={'not-recorded':t('No local response recorded','尚未记录本地回复'),reserved:t('Response recorded; sending is unconfirmed','已记录回复，是否发送尚未确认'),'send-attempted':t('Response send attempted; native application unknown','已尝试发送回复，宿主是否采纳未知'),unavailable:t('Response record unavailable','回复记录不可读')};
   article.append(el('p',stages[reply?.state]||t('Response state unknown','回复状态未知')));
   if(reply?.decision&&decisions[reply.decision])field(article,t('Recorded choice:','已记录选择：'),decisions[reply.decision]);
   if(reply?.issue)field(article,t('Read issue:','读取问题：'),reply.issue);
   const detail=el('details'),summary=el('summary',t('Request identity and retained metadata','请求身份与已保留信息'));
   detail.dataset.request=request.requestKey;detail.open=open.has(request.requestKey);detail.append(summary);
   field(detail,t('Request recorded:','请求记录时间：'),request.recordedAt);
   if(reply?.reservedAt)field(detail,t('Response recorded:','回复记录时间：'),reply.reservedAt);
   if(reply?.attemptedAt)field(detail,t('Send attempted:','发送尝试时间：'),reply.attemptedAt);
   field(detail,t('Request ID:','请求标识：'),request.requestKey);
   field(detail,t('Native item:','原生条目：'),request.itemId);
   field(detail,t('Response type:','回复类型：'),t('Single-request decision; no session or future-rule option is offered here.','单次请求决定；本页不提供会话授权或未来规则选项。'));
   field(detail,t('Original parameters SHA-256:','原请求参数 SHA-256：'),request.paramsDigest);
   for(const [name,label]of [['command',t('Command','命令')],['reason',t('Reason','原因')],['cwd',t('Working directory','工作目录')],['grantRoot',t('Continuing write scope','持续写入范围')]]){
    const value=request[name];field(detail,label+':',value?.state==='omitted'?t('Text not retained; SHA-256 ','正文未保存；SHA-256 ')+value.digest:t('Not supplied in the retained summary','摘要未提供'));
   }
   const permissions=request.permissions;
   if(permissions?.status==='uninterpreted')detail.append(el('p',t('The extra permission format was not fully interpreted. Counts or flags below do not establish its full scope.','额外权限格式未完整解读，下列数量或开关不能说明完整范围。')));
   if(typeof permissions?.networkEnabled==='boolean')field(detail,t('Requested network flag:','申请的网络开关：'),permissions.networkEnabled?t('Enabled','启用'):t('Disabled in the requested overlay','申请覆盖值为关闭'));
   if(Number.isInteger(permissions?.readPathCount))field(detail,t('Readable path entries:','可读路径条目数：'),String(permissions.readPathCount));
   if(Number.isInteger(permissions?.writePathCount))field(detail,t('Writable path entries:','可写路径条目数：'),String(permissions.writePathCount));
   if(request.networkDestinationPresent)detail.append(el('p',t('A network destination was supplied; its text was not retained.','原请求提供了网络目标，正文未保存。')));
   if(request.futureRulesPresent)detail.append(el('p',t('Future rules were proposed; the proposal text was not retained. This does not establish that any rule was applied.','宿主曾提议未来规则，提议正文未保存；不代表任何规则已应用。')));
   if(request.extraParameters)detail.append(el('p',t('Other native request fields were present but their text was not retained. This summary cannot reconstruct the full requested scope.','原生请求还含其他字段，正文未保留；本摘要不能还原完整申请范围。')));
   article.append(detail);content().append(article);
  }
 }
 return {render,clear};
})();
`;

export function hostApprovalHistoryHtml(locale: string) {
  return `<details id="approval-history" class="host-settings" hidden><summary id="approval-history-title">${locale === 'zh-CN' ? '权限处理记录' : 'Permission response records'}</summary><div id="approval-history-content" class="muted"></div></details>`;
}
