// Literal, bounded preview navigation shared by current and historical log readers.
export const receiptDiagnosticScript = String.raw`
function junitSummary(data){
 const s=data.summary;
 let text=say('Complete retained JUnit file: ','完整保留的 JUnit 文件：')+s.total+say(' total · ',' 项 · ')+s.passed+say(' passed · ',' 通过 · ')+s.failed+say(' failed · ',' 失败 · ')+s.skipped+say(' skipped',' 跳过');
 text+='\n'+say('One report only. Reported cases are not proof of assertions, full execution or current acceptance. Saved command outcome and delivery verdict remain separate.','仅此报告。报告中的用例不证明断言、完整执行或当前验收；命令原结果和交付结论仍分别判断。');
 text+='\n'+say('At most 20 failed and 20 skipped cases; IDs at most 1,024 characters and details at most 2,000.','最多列出 20 项失败和 20 项跳过；标识最多 1,024 字符，详情最多 2,000 字符。');
 for(const c of data.cases)text+='\n\n'+(c.status==='fail'?say('FAIL','失败'):say('SKIP','跳过'))+' · '+c.id+'\n'+c.detail+(c.truncated?'\n'+say('Case text shortened; inspect the original bytes for full details.','用例文本已缩短；完整详情请查看原始字节。'):'');
 if(!data.cases.length)text+='\n'+say('No failed or skipped cases in this report. This does not make the check or business acceptance pass.','此报告没有失败或跳过项，不据此判定检查或业务验收通过。');
 if(data.omittedFailed||data.omittedSkipped)text+='\n\n'+say('Not listed: ','未列出：')+data.omittedFailed+say(' failed, ',' 项失败，')+data.omittedSkipped+say(' skipped.',' 项跳过。');
 return text;
}
function diagnosticSummary(text,truncated){
 // Only complete, matching lines in the displayed prefix are counted. This is
 // navigation for compiler output, never a test parser or a root-cause verdict.
 const lines=text.split('\n');if(truncated)lines.pop();const groups=new Map();let count=0,other=0;
 for(const line of lines){const m=/^(.{1,2048})\(\d+,\d+\): error (TS\d+): /.exec(line);if(!m)continue;count++;const key=m[1]+' · '+m[2];if(groups.has(key))groups.set(key,groups.get(key)+1);else if(groups.size<20)groups.set(key,1);else other++;}
 if(!count)return say('No matching TypeScript diagnostic lines in this preview; no conclusion about other formats or unseen output.','本预览未识别到匹配的 TypeScript 诊断行；不据此判断其他格式或未展示输出。');
 return say('TypeScript diagnostic lines in this preview: ','本预览中的 TypeScript 诊断行：')+count+say('. Counts are output lines, not distinct defects or tests.','。计数是输出行数，不是独立缺陷或测试数。')+'\n'+[...groups].map(([key,n])=>key+' · '+n).join('\n')+(other?'\n'+say('Diagnostic lines in unlisted groups: ','未列分组中的诊断行：')+other:'')+(truncated?'\n'+say('Partial preview; the final partial line and unseen suffix are excluded.','部分预览；末尾未完整显示的行及未展示后文不计入统计。'):'');
}
`;

export const operationLogScript = String.raw`
let operationLogSelection,operationLogVersion=0,operationLogFileVersion=0;
function clearOperationLogs(reset=true){operationLogVersion++;operationLogFileVersion++;if(reset)operationLogSelection=undefined;$('operation-log-list').replaceChildren();$('operation-log-preview').hidden=true;$('operation-log-text').textContent='';$('operation-log-diagnostics').textContent='';$('operation-log-status').textContent='';$('operation-logs-load').disabled=!operationLogSelection;}
function selectOperationLogs(data){const selected=data.receiptAvailable&&data.receiptDigest?{operation:data.request.input.id,path:data.receipt,digest:data.receiptDigest,taskDigest:data.request.taskDigest}:undefined;
 if(JSON.stringify(selected)!==JSON.stringify(operationLogSelection)){clearOperationLogs();operationLogSelection=selected;$('operation-logs-load').disabled=!selected;}}
async function readOperationLog(data,check,index,artifact,preview,button,version){
 const request=++operationLogFileVersion;$('operation-log-preview').hidden=true;$('operation-log-text').textContent='';$('operation-log-diagnostics').textContent='';$('operation-log-groups').hidden=preview==='junit';button.disabled=true;
 const current=()=>version===operationLogVersion&&request===operationLogFileVersion;
 $('operation-log-status').textContent=say('Checking the operation, receipt and full archived file…','正在核对原操作、验证记录及完整归档文件…');
 try{
  const query=new URLSearchParams({receipt:data.path,digest:data.receiptDigest,operation:data.basis.operation,operationDigest:data.basis.operationDigest,...(preview==='junit'?{junit:'1'}:preview?{preview:'1'}:{})});
  const r=await fetch(base+'/api/receipt-artifacts/'+check+'/'+index+'?'+query,{headers:{Authorization:'Bearer '+(token||'')}});
  if(!r.ok){const error=await r.json();throw new Error(error.error||r.statusText);}
  if(preview==='junit'){
   const report=await r.json();if(!current())return;
   $('operation-log-title').textContent=data.checks[check].id+' · '+artifact.path;
   $('operation-log-text').textContent=junitSummary(report);$('operation-log-preview').hidden=false;
   $('operation-log-status').textContent=say('Full file hash matches this original operation. JUnit navigation does not establish current acceptance.','完整文件摘要与原操作匹配。JUnit 导航不代表当前验收。');return;
  }
  const bytes=await r.arrayBuffer();if(!current())return;let note='';
  if(preview){
   const truncated=r.headers.get('x-clinx-preview-truncated')==='true',total=Number(r.headers.get('x-clinx-artifact-bytes'));
   if(bytes.byteLength>65536||!Number.isSafeInteger(total)||total<bytes.byteLength||total>8388608||truncated!==(total>bytes.byteLength))throw new Error(say('Invalid preview size metadata.','预览大小信息无效。'));
   const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:truncated});
   $('operation-log-title').textContent=data.checks[check].id+' · '+artifact.path;
   $('operation-log-text').textContent=text;$('operation-log-diagnostics').textContent=diagnosticSummary(text,truncated);$('operation-log-preview').hidden=false;
   note=(truncated?say('Partial preview: ','部分预览：'):say('Complete retained file: ','完整保留文件：'))+bytes.byteLength+' / '+total+say(' bytes. ',' 字节。');
  }else{const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'})),a=document.createElement('a');a.href=url;a.download=data.runId+'-'+check+'-'+index+'.bin';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
  $('operation-log-status').textContent=note+say('Full file hash matches this operation’s receipt. Historical reading does not establish current acceptance.','完整文件摘要与此原操作的验证记录匹配。查看历史不代表当前验收通过。');
 }catch(error){if(current())$('operation-log-status').textContent=say('File could not be shown. ','无法显示文件。')+error.message;}finally{button.disabled=false;}
}
async function loadOperationLogs(){
 const selected=operationLogSelection;clearOperationLogs(false);const version=operationLogVersion;if(!selected)return;$('operation-logs-load').disabled=true;
 $('operation-log-status').textContent=say('Reading files bound to this original operation…','正在读取与此原操作绑定的文件…');
 try{
  const data=await api('/api/receipt-artifacts?'+new URLSearchParams({receipt:selected.path,operation:selected.operation}));if(version!==operationLogVersion)return;
  if(data.receiptDigest!==selected.digest||data.taskDigest!==selected.taskDigest||data.basis?.operation!==selected.operation)throw new Error(say('Operation or receipt changed; inspect the original operation again.','原操作或验证记录已变化，请重新核对操作。'));
  const comparison={matches:say('Current task/context matches the recorded task basis; source applicability is not checked here.','当前任务/资料与当时任务依据匹配；此处未核对源码适用性。'),changed:say('The task or context changed. These files belong to the original operation, not current acceptance.','任务或资料已变化。以下文件属于原操作，不代表当前验收。'),unavailable:say('Current task/context comparison is unavailable. Only the historical operation binding is established.','无法比较当前任务/资料，仅核对了历史操作归属。')};
  const basis=document.createElement('p');basis.textContent=comparison[data.basis.currentTask]||comparison.unavailable;$('operation-log-list').append(basis);
  detail($('operation-log-list'),say('Original operation','原操作'),data.basis.operation);detail($('operation-log-list'),say('Receipt','验证记录'),data.path);
  for(const [checkIndex,check]of data.checks.entries()){
   const card=document.createElement('article'),h=document.createElement('h3');h.textContent=check.id+' · '+observationLabel(check.observation);card.append(h);
   if(check.outputTruncated)detail(card,say('Execution output limit','执行输出限制'),say('Only retained process output is available; complete process output was not saved.','这里只保留执行时截断后的输出，未保存完整进程输出。'));
   for(const [index,artifact]of check.artifacts.entries()){
    detail(card,say('File','文件'),artifact.path+' · SHA-256 '+artifact.sha256);
    for(const preview of [true,'junit',false]){const button=document.createElement('button');button.type='button';button.textContent=preview==='junit'?say('Read JUnit failures and skips','查看 JUnit 失败与跳过项'):preview?say('Preview text (up to 64 KiB)','预览文本（最多 64 KiB）'):say('Download original bytes (.bin)','下载原始字节（.bin）');button.onclick=()=>readOperationLog(data,checkIndex,index,artifact,preview,button,version);card.append(button);}
   }
   if(!check.artifacts.length)detail(card,say('Files','文件'),say('No artifacts recorded.','未记录附件。'));$('operation-log-list').append(card);
  }
  $('operation-log-status').textContent=say('Local operation binding only; each file hash is checked when opened. No checks are replayed and no acceptance is promoted.','仅核对本地操作归属；打开文件时逐个校验摘要。不重跑检查，不提升验收结论。');
 }catch(error){if(version===operationLogVersion){$('operation-log-list').replaceChildren();$('operation-log-status').textContent=error.message;}}
 finally{if(version===operationLogVersion)$('operation-logs-load').disabled=!operationLogSelection;}
}
$('operation-logs-load').onclick=loadOperationLogs;
`;

export function operationLogHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="operation-logs"><h2>${t('3. Read this operation’s archived logs', '3. 查看此原操作的归档日志')}</h2><p>${t('Use the saved operation binding to read historical files after a plan changes. Local records are not attestation. Current acceptance must be reviewed separately; no command is run here.', '计划变化后可通过已存操作归属查看历史文件。本地记录不构成真实性认证；当前验收需另行审阅，此处不执行命令。')}</p><button id="operation-logs-load" type="button" disabled>${t('Read original operation files', '读取原操作文件')}</button><p id="operation-log-status" role="status" aria-live="polite"></p><div id="operation-log-list"></div><section id="operation-log-preview" hidden><h3 id="operation-log-title"></h3><details id="operation-log-groups"><summary>${t('Inspect diagnostic groups in this preview', '查看此预览的诊断分组')}</summary><pre id="operation-log-diagnostics"></pre></details><pre id="operation-log-text" style="max-height:600px;overflow:auto"></pre></section></section>`;
}
