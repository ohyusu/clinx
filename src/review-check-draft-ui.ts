// Read an original execution and pin its receipt before explicitly importing a
// check into feedback. Opening the link neither publishes nor executes anything.
export const reviewCheckDraftScript = String.raw`
let checkDraft,checkDraftRequest=0,checkDraftBusy=false;
function clearCheckDraft(){checkDraftRequest++;checkDraft=undefined;checkDraftBusy=false;$('check-draft').hidden=true;$('check-draft-detail').replaceChildren();$('check-draft-add').disabled=true;}
async function loadCheckDraft(operationId,checkId,expectedDigest){
 clearCheckDraft();const request=checkDraftRequest,navigation=panelVersion;
 $('check-draft').hidden=false;$('check-draft-status').textContent=say('Reading the original operation and check receipt…','正在读取原操作与检查记录…');
 const active=()=>request===checkDraftRequest&&navigation===panelVersion;
 try{
  const operation=await api('/api/executions/'+encodeURIComponent(operationId));if(!active())return;
  if(operation.request?.input.id!==operationId||!operation.receiptAvailable)throw new Error(say('The original operation has no readable receipt. Inspect it before preparing feedback.','原操作没有可读验证记录，请先核对操作。'));
  const data=await api('/api/receipt-artifacts?'+new URLSearchParams({receipt:operation.receipt}));if(!active())return;
  if(data.receiptDigest!==expectedDigest||operation.receiptDigest!==expectedDigest)throw new Error(say('Receipt changed since the execution view. Inspect the original operation again.','验证记录自执行页面核对后已变化，请重新核对原操作。'));
  if(data.runId!==operation.request.runId||data.taskDigest!==operation.request.taskDigest||data.taskDigest!==current?.taskDigest)throw new Error(say('Operation, receipt and current task basis differ. Inspect their original records.','操作、验证记录与当前任务依据不一致，请核对原记录。'));
  const check=data.checks.find(c=>c.id===checkId);if(!check)throw new Error(say('Check is not in this receipt.','此验证记录不含所选检查。'));
  const conditions=(current.task.obligations||[]).filter(o=>(o.checks||[]).includes(check.id));
  const scenario=operation.request.scenario;
  const mappedScenario=scenario&&conditions.some(o=>scenario.obligations.includes(o.id))?scenario.id:undefined;
  checkDraft={data,check,mappedScenario,expectation:conditions.map(o=>o.description).join('\n')};
  const parent=$('check-draft-detail');
  for(const [label,value]of[[say('Original operation','原操作'),operationId],[say('Recorded operation state','记录中的操作状态'),operation.state],[say('Check','检查'),check.id],[say('Execution / recorded result','执行 / 记录结果'),check.execution+' / '+check.observation],[say('Recorded reason','记录原因'),check.reason],[say('Receipt','验证记录'),data.path],[say('Scenario association','场景关联'),mappedScenario||say('Not inferred from the operation focus','不从操作关注场景推断')]])details(parent,label,value);
  if(check.outputTruncated)details(parent,say('Output limit','输出限制'),say('Saved output was truncated. Inspect retained files and their limits.','已保存输出被截断，请核对保留文件及其限制。'));
  $('check-draft-add').disabled=reportAccessDisabled||reportWriting;
  $('check-draft-status').textContent=say('Record bytes pinned for this preview; artifact integrity and current applicability are not established here. Add explicitly, supply the actual target, then review before saving.','本预览已固定记录字节；此处未核对产物完整性或当前适用性。请明确带入草稿，补充实际目标并审阅后保存。');
 }catch(error){if(active()){checkDraft=undefined;$('check-draft-detail').replaceChildren();$('check-draft-add').disabled=true;$('check-draft-status').textContent=error.message;}}
}
async function addCheckDraft(){
 const selected=checkDraft;if(!selected||checkDraftBusy||reportAccessDisabled||reportWriting)return;
 const request=checkDraftRequest,navigation=panelVersion;checkDraftBusy=true;$('check-draft-add').disabled=true;
 try{
  const fresh=await api('/api/receipt-artifacts?'+new URLSearchParams({receipt:selected.data.path}));
  if(request!==checkDraftRequest||navigation!==panelVersion)return;
  if(fresh.receiptDigest!==selected.data.receiptDigest||fresh.taskDigest!==selected.data.taskDigest)throw new Error(say('Receipt changed since inspection. Reopen the original operation link.','验证记录自核对后已变化，请重新打开原操作链接。'));
  draftFromCheck(selected.data,selected.check,receiptArtifactsVersion,selected.data.taskDigest,selected.expectation,selected.mappedScenario);
 }catch(error){if(request===checkDraftRequest&&navigation===panelVersion){checkDraft=undefined;$('check-draft-detail').replaceChildren();$('check-draft-status').textContent=error.message;}}
 finally{if(request===checkDraftRequest){checkDraftBusy=false;$('check-draft-add').disabled=reportAccessDisabled||reportWriting||!checkDraft;}}
}
$('check-draft-add').addEventListener('click',addCheckDraft);
`;
