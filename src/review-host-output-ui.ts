import {
  workingChangesScript,
  workingChangesHtml,
  workingChangesCss,
} from './review-working-changes-ui.js';
import { codeReviewScript, codeReviewHtml, codeReviewCss } from './review-code-review-ui.js';
import { resultIssueScript, resultIssueCss } from './review-result-feedback-ui.js';
import { messageBodyScript, messageBodyCss } from './review-message-body.js';
/** Parse only recorded unified hunks. No filesystem lookup or applied-change
 * inference. Inconsistent or incomplete hunks never receive inferred line numbers. */
export function parseRecordedPatch(text: string) {
  type Row = {
    text: string;
    kind: 'meta' | 'add' | 'remove' | 'context';
    before: number | null;
    after: number | null;
  };
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const rows: Row[] = [];
  let hunks = 0,
    incompleteHunks = 0;
  let hunk: {
    before: number;
    after: number;
    oldLeft: number;
    newLeft: number;
    valid: boolean;
    rows: Row[];
  } | null = null;
  const finish = () => {
    if (hunk && (!hunk.valid || hunk.oldLeft !== 0 || hunk.newLeft !== 0)) {
      incompleteHunks++;
      for (const row of hunk.rows) {
        row.before = null;
        row.after = null;
      }
    }
    hunk = null;
  };
  for (const text of lines.slice(0, 800)) {
    const row: Row = { text, kind: 'meta', before: null, after: null };
    rows.push(row);
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(text);
    if (match) {
      finish();
      hunks++;
      const before = Number(match[1]),
        oldLeft = Number(match[2] ?? 1),
        after = Number(match[3]),
        newLeft = Number(match[4] ?? 1);
      hunk = {
        before,
        after,
        oldLeft,
        newLeft,
        rows: [],
        valid:
          [before, oldLeft, after, newLeft, before + oldLeft, after + newLeft].every(
            Number.isSafeInteger,
          ) &&
          (before > 0 || oldLeft === 0) &&
          (after > 0 || newLeft === 0),
      };
      continue;
    }
    if (text === '\\ No newline at end of file') continue;
    if (
      hunk &&
      hunk.oldLeft === 0 &&
      hunk.newLeft === 0 &&
      /^(?:diff |--- |\+\+\+ |index |Binary files |GIT binary patch|@@)/.test(text)
    )
      finish();
    if (!hunk && /^(?:diff |--- |\+\+\+ |index |Binary files |GIT binary patch|@@)/.test(text))
      continue;
    const marker = text[0];
    if (!['+', '-', ' '].includes(marker ?? '')) {
      finish();
      continue;
    }
    row.kind = marker === '+' ? 'add' : marker === '-' ? 'remove' : 'context';
    if (!hunk) continue;
    hunk.rows.push(row);
    if (marker !== '+') {
      if (hunk.oldLeft <= 0) hunk.valid = false;
      row.before = hunk.before++;
      hunk.oldLeft--;
    }
    if (marker !== '-') {
      if (hunk.newLeft <= 0) hunk.valid = false;
      row.after = hunk.after++;
      hunk.newLeft--;
    }
  }
  finish();
  return { rows, hunks, incompleteHunks, omittedLines: Math.max(0, lines.length - 800) };
}

export const hostOutputScript =
  messageBodyScript +
  `const parseRecordedPatch = ${parseRecordedPatch.toString()};\n` +
  resultIssueScript +
  codeReviewScript +
  workingChangesScript +
  String.raw`
let outputOperation=null,outputSignature=null,outputContextRequest=null,outputContextGeneration=0,outputData=null;const outputCards=new Map();
function clearHostOutput(){parkResultIssueEditor();clearWorkingChanges();if(typeof latestWorkUpdate==='function')latestWorkUpdate(null,null);keepCodeReviewDraft();$('code-review-editor').hidden=true;clearOutputContext();outputContextRequest=null;outputOperation=null;outputSignature=null;outputData=null;outputCards.clear();for(const id of ['output-messages','output-files','output-diff'])$(id).replaceChildren();$('work-output').hidden=true;$('output-summary').textContent='';$('output-issue').textContent='';$('output-empty').textContent='';$('work-progress').hidden=false;$('output-file-tools').hidden=true;$('output-file-search').value='';$('output-file-status').value='all';$('output-file-count').textContent='';}
function outputCard(key,parent,label,text,kind){
 let card=outputCards.get(key);if(!card){const box=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement(kind==='message'?'div':'pre');box.className='output-card';body.className=kind==='message'?'output-message':'output-patch';box.append(summary,body);parent.append(box);card={box,summary,body};if(kind==='message'){const original=document.createElement('details'),label=document.createElement('summary'),raw=document.createElement('pre');original.className='message-original';raw.className='message-original-text';label.textContent=t('Original text','原始文本');original.append(label,raw);box.append(original);card.originalText=raw;}outputCards.set(key,card);}
 card.summary.textContent=label;if(kind==='message'){if(card.messageText!==text){renderMessageBody(card.body,text);card.originalText.textContent=text;card.messageText=text;}}else if(card.body.textContent!==text)card.body.textContent=text;card.box.dataset.status=kind||'';return card;
}
// A dedicated progress block is a presentation detail only after the current
// completed output agrees with the independently read delivery projection.
function deliveryFinalPresentation(data,item){
 if(typeof deliveryRecordedProgress!=='function'||typeof deliveryView==='undefined'||!deliveryView)return null;
 const value=deliveryView,progress=deliveryRecordedProgress(value).report,input=data.request.input,out=data.output;
 if(!progress||value.operation!==input.id||input.focus!=='build'||input.purpose||data.state!=='completed'||data.connected||data.outputIssue||data.continuationIssue||data.result?.state!=='completed'||data.result.id!==input.id||data.result.error!==null||!data.result.outputDigest||!data.result.turn||!out||out.incomplete||out.id!==input.id||out.taskId!==value.taskId||out.turn!==data.result.turn||item.phase!=='final_answer'||item.truncated||out.messages.filter(message=>message.phase==='final_answer').length!==1||typeof item.text!=='string'||new TextEncoder().encode(item.text).length>32768)return null;
 const raw=item.text,trimmed=raw.trim();let report,block=null;
 try{
  if(trimmed.startsWith('{'))report=JSON.parse(trimmed);
  else{const markers=raw.match(/\x60{3,}clinx-delivery-progress\b/g)||[];block=raw.match(/^(\x60{3,})clinx-delivery-progress[\t ]*\r?\n([\s\S]*?)\r?\n\1[\t ]*(?=\r?$)/m);if(markers.length!==1||!block)return null;report=JSON.parse(block[2]);}
  if(!report||typeof report!=='object'||Array.isArray(report)||Object.keys(report).some(key=>!['version','kind','taskId','delivery','operation','basisDigest','disposition','summary','remaining','blockers','independent','verification',...(report.version!==1?['results']:[]),...(report.version===3?['candidates']:[])].includes(key))||![1,2,3].includes(report.version)||report.kind!=='clinx-delivery-progress'||report.taskId!==value.taskId||report.delivery!==value.id||report.operation!==input.id||!deliveryDigest(report.basisDigest)||report.basisDigest!==input.expectedDigest||typeof report.summary!=='string'||!Array.isArray(report.remaining)||report.remaining.some(text=>typeof text!=='string')||!Array.isArray(report.blockers)||report.blockers.some(row=>!row||typeof row.description!=='string'||Object.keys(row).some(key=>!(report.version!==1&&row.kind==='decision'?['kind','description','decision']:['kind','description']).includes(key))))return null;
  if(report.verification!==undefined&&(!report.verification||typeof report.verification!=='object'||Array.isArray(report.verification)||Object.keys(report.verification).some(key=>!['execution','requestDigest'].includes(key))||!operationId(report.verification.execution)||!deliveryDigest(report.verification.requestDigest)))return null;
  if(report.version!==1){const questions=report.blockers.filter(row=>row.kind==='decision').map(row=>row.decision);if(questions.length>8||questions.length&&!report.remaining.length||questions.some(question=>typeof validDeliveryDecisionQuestion!=='function'||!validDeliveryDecisionQuestion(question))||new Set(questions.map(question=>question.id)).size!==questions.length)return null;}
  const refs=(rows,key)=>Array.isArray(rows)&&rows.length<=8&&new Set(rows.map(row=>row?.id)).size===rows.length&&rows.every(row=>row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).every(k=>['id',key].includes(k))&&operationId(row.id)&&deliveryDigest(row[key]));
  if(report.results!==undefined&&!refs(report.results,'sha256'))return null;
  if(report.candidates!==undefined&&(!Array.isArray(report.candidates)||report.candidates.length>8||new Set(report.candidates.map(row=>row?.id)).size!==report.candidates.length||report.candidates.some(row=>!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['id','digest','observations'].includes(key))||!operationId(row.id)||!deliveryDigest(row.digest)||row.observations!==undefined&&!refs(row.observations,'digest'))))return null;
  const projection={disposition:report.disposition,summary:report.summary.trim(),remaining:report.remaining.map(text=>text.trim()),blockers:report.blockers.map(row=>({kind:row.kind,description:row.description.trim()})),...(report.independent!==undefined?{independent:report.independent}:{})};
  if(!deliveryRecordedProgress({...value,progress:projection}).report||JSON.stringify([projection.disposition,projection.summary,projection.remaining,projection.blockers,projection.independent])!==JSON.stringify([progress.disposition,progress.summary,progress.remaining,progress.blockers,progress.independent]))return null;
 }catch{return null;}
 // Keep raw unchanged. Extract surrounding prose only after all identity,
 // completeness, schema and projection checks above have succeeded.
 return {prose:block?[raw.slice(0,block.index).trim(),raw.slice(block.index+block[0].length).trim()].filter(Boolean).join('\n\n'):''};
}
function syncDeliveryOutputPresentation(){
 if(!outputData||outputData.request.input.id!==outputOperation)return;
 for(const card of outputCards.values()){
  if(!card.message)continue;const presentation=deliveryFinalPresentation(outputData,card.message);
  if(presentation){
   if(!card.deliveryProse){const box=document.createElement('div'),label=document.createElement('strong'),body=document.createElement('div');box.className='output-delivery-prose';label.textContent=t('AI work summary','AI 工作说明');body.className='output-message';box.append(label,body);card.box.parentElement.append(box,card.box);card.deliveryProse=box;card.deliveryProseBody=body;}
   card.deliveryProse.hidden=!presentation.prose;if(card.deliveryProseText!==presentation.prose){renderMessageBody(card.deliveryProseBody,presentation.prose);card.deliveryProseText=presentation.prose;}
   card.summary.textContent=t('Original AI output, including the progress record','AI 原始输出（含进展记录）');
   if(!card.deliveryPresentationApplied){if(!card.disclosureChosen)card.box.open=false;card.deliveryPresentationApplied=true;}card.deliveryPresentation=true;
  }else{
   if(card.deliveryProse){card.deliveryProse.hidden=true;card.deliveryProseBody.textContent='';card.deliveryProseText=null;}
   if(card.deliveryPresentation){card.summary.textContent=card.messageLabel;card.box.open=true;card.deliveryPresentation=false;}
  }
 }
}
function renderRecordedPatch(card){
 const current=card.currentComparison===true,parsed=parseRecordedPatch(card.patchText);card.patchView.replaceChildren();
 const note=document.createElement('p');note.className='output-patch-note';
 note.textContent=(!card.patchText?t('The host retained no patch text for this entry.','宿主未为此记录保留差异正文。'):parsed.hunks?(current?t('Line numbers compare the baseline and current file.','行号对应基线文件与当前文件。'):t('Line numbers come from complete recorded hunks.','行号来自完整的已记录差异区块。')):t('No standard hunk headers; line numbers are not inferred.','没有标准差异区块头，未推算行号。'))+(parsed.incompleteHunks?t(' Inconsistent or incomplete hunks have no line numbers.',' 不完整或格式不一致的区块不显示推算行号。'):'')+(parsed.omittedLines?t(' Only the first 800 lines are displayed; expand the recorded text for more.',' 此视图仅显示前 800 行，更多内容可展开记录原文。'):'')+(card.patchTruncated?t(' The recorded patch was truncated.',' 此差异记录已截断。'):'');card.patchView.append(note);
 const scroll=document.createElement('div');scroll.className='output-patch-scroll';scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label',current?t('Current file comparison','当前文件差异'):t('Recorded code diff','已记录代码差异'));
 const table=document.createElement('table');table.className='output-patch-table';const head=document.createElement('thead'),header=document.createElement('tr');for(const label of [t('Before','原行'),t('After','新行'),current?t('Current diff','当前差异'):t('Recorded diff','记录差异')]){const cell=document.createElement('th');cell.scope='col';cell.textContent=label;header.append(cell);}head.append(header);table.append(head);const body=document.createElement('tbody');
 for(const row of parsed.rows){const tr=document.createElement('tr');tr.dataset.kind=row.kind;for(const value of [row.before??'',row.after??'',row.text]){const td=document.createElement('td');td.textContent=String(value);tr.append(td);}body.append(tr);}table.append(body);scroll.append(table);card.patchView.append(scroll);card.patchRendered=true;
}
function enhanceRecordedPatch(card,text,truncated){
 if(!card.patchView){card.patchView=document.createElement('div');const raw=document.createElement('details'),label=document.createElement('summary');raw.className='output-raw';label.textContent=t('Recorded patch text','差异记录原文');card.body.remove();raw.append(label,card.body);card.box.append(card.patchView,raw);card.box.addEventListener('toggle',()=>{if(card.box.open&&!card.patchRendered)renderRecordedPatch(card);});}
 if(card.patchText!==text||card.patchTruncated!==truncated){card.patchText=text;card.patchTruncated=truncated;card.patchRendered=false;card.patchView.replaceChildren();if(card.box.open)renderRecordedPatch(card);}
}
function filterOutputFiles(){
 const query=$('output-file-search').value.trim().toLowerCase(),status=$('output-file-status').value||'all';let total=0,shown=0;
 for(const [key,card] of outputCards){if(!key.startsWith('file:'))continue;total++;card.box.hidden=!(card.pathLabel.toLowerCase().includes(query)&&(status==='all'||card.box.dataset.status===status));if(!card.box.hidden)shown++;}
 $('output-file-tools').hidden=total===0;$('output-file-count').textContent=shown+t(' of ',' / ')+total+t(' recorded file-change entries shown.',' 条文件改动记录。')+(total&&shown===0?t(' Clear the search or change the status filter.',' 可清空搜索或更换状态筛选。'):'');
}
$('output-file-search').addEventListener('input',filterOutputFiles);$('output-file-status').addEventListener('change',filterOutputFiles);
function clearOutputContext(){outputContextGeneration++;$('output-context-status').textContent=t('Not compared yet. This check uses the context from before submission.','尚未比较。此处核对的是提交前上下文。');$('output-context-details').replaceChildren();$('output-context-check').disabled=false;}
async function compareOutputContext(){
 if(!outputContextRequest)return;
 const request=outputContextRequest,identity=JSON.stringify(request),generation=++outputContextGeneration;$('output-context-check').disabled=true;$('output-context-details').replaceChildren();$('output-context-status').textContent=t('Reading current declared inputs…','正在读取当前已声明输入…');
 try{const value=await api('/api/host-turns/'+encodeURIComponent(request.input.id)+'/inputs');if(generation!==outputContextGeneration)return;
 if(JSON.stringify(value.request)!==identity||value.baseline!=='before-submission'||!['same','changed','unavailable'].includes(value.state)||!['same','changed','unavailable'].includes(value.directory))throw new Error(t('The inspected operation changed. Reload before comparing.','所核对操作已变化，请刷新后重新比较。'));
 const states={same:t('Recorded context matches the pre-submission context.','记录上下文与提交前一致。'),changed:t('Context changed since submission. Code edits or updated requirement records can cause this; it is not a failure verdict.','上下文相较提交前已变化。代码修改或需求记录更新都可能导致变化，这不是失败结论。'),unavailable:t('The input comparison is unavailable.','无法完成输入比较。')};
 $('output-context-status').textContent=states[value.state];
 const lines=[t('Compared at: ','核对时间：')+value.observedAt,t('Project location: ','工程位置：')+({same:t('Same recorded directory','与提交时一致'),changed:t('Different from the submitted directory','与提交时不同'),unavailable:t('Could not be read','无法读取')}[value.directory])];if(value.currentDirectory)lines.push(value.currentDirectory);if(value.issue)lines.push(value.issue);for(const text of lines){const p=document.createElement('p');p.textContent=text;$('output-context-details').append(p);}
 }catch(error){if(generation===outputContextGeneration){$('output-context-status').textContent=t('Could not compare inputs: ','无法核对输入：')+error.message;$('output-context-details').replaceChildren();}}finally{if(generation===outputContextGeneration)$('output-context-check').disabled=false;}
}
$('output-context-check').addEventListener('click',compareOutputContext);
function showOutputContext(request){
 if(JSON.stringify(outputContextRequest)!==JSON.stringify(request)){clearOutputContext();outputContextRequest=request;}
 $('output-context-recorded').textContent=t('Before submission: ','提交前：')+request.createdAt+' · '+request.cwd;
 const checkout=request.checkout;$('output-context-version').textContent=checkout?.state==='observed'?t('Recorded Git version: ','已记录 Git 版本：')+(checkout.branch||t('Detached HEAD','分离 HEAD'))+' · '+checkout.commit:t('No readable Git version was recorded before submission.','提交前未记录到可读取的 Git 版本。');
}
function renderHostOutput(data){
 const id=data.request.input.id;if(outputOperation!==id){clearHostOutput();outputOperation=id;}
 outputData=data;
 $('work-output').hidden=false;bindWorkingChanges(data);showOutputContext(data.request);const out=data.outputIssue?null:data.output;
 const signature=JSON.stringify([out||null,data.outputIssue||null,data.outputSource||'unavailable',!!data.connected]);if(signature===outputSignature){syncDeliveryOutputPresentation();return;}if(outputSignature!==null)clearOutputContext();outputSignature=signature;
 $('output-issue').textContent=data.outputIssue?t('Work output could not be verified: ','工作产出无法核对：')+data.outputIssue:out?.incomplete?t('Only part of the output is retained. Inspect native history for omitted or truncated content.','这里只保留了部分内容；遗漏或截断的产出请查看原生历史。'):'';
 $('output-issue').hidden=!$('output-issue').textContent;
 $('output-summary').textContent=out?(data.outputSource==='archive'?t('Restored from this operation’s local archive','已从本操作的本地归档恢复'):t('Received from this native turn','来自当前原生回合')):t('No reviewable output retained for this operation','本操作暂无可审阅的产出记录');
 $('output-empty').hidden=!!out&&(out.messages.length>0||out.fileChanges.some(x=>x.changes.length>0)||!!out.diff);
 $('output-empty').textContent=data.connected?t('Waiting for completed work messages or file updates. Missing output does not mean no changes were made.','等待完整工作说明或文件更新；尚无记录不代表没有发生改动。'):t('Completed messages and file diffs are unavailable here. Check native history; this is not evidence of no changes.','这里没有可读取的完整说明或文件差异，请核对原生历史；不能据此认定没有改动。');
 const latest=typeof latestWorkUpdate==='function'?latestWorkUpdate(data,out):null;
 if(!out){for(const id of ['output-messages','output-files','output-diff'])$(id).replaceChildren();outputCards.clear();$('work-progress').hidden=false;filterOutputFiles();return;}
 const active=new Set();$('work-progress').hidden=out.messages.length>0;
 for(const item of out.messages){if(item===latest)continue;const key='message:'+item.id;active.add(key);const rawInvestigation=item.phase==='final_answer'&&['investigate','requirement'].includes(data.request.input.purpose),label=rawInvestigation?t('Original AI output','AI 原始输出'):item.phase==='final_answer'?t('AI work summary','AI 工作说明'):item.phase==='commentary'?t('Earlier work update','过程说明'):t('AI message','AI 消息');const card=outputCard(key,$('output-messages'),label+(item.truncated?t(' · truncated',' · 已截断'):''),item.text,'message');if(!card.initialized){card.box.open=!rawInvestigation&&item.phase!=='commentary';card.summary.addEventListener('click',()=>{card.disclosureChosen=true;});card.summary.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' ')card.disclosureChosen=true;});card.initialized=true;}card.message=item;card.messageLabel=label+(item.truncated?t(' · truncated',' · 已截断'):'');card.body.className='output-message clinx-message-body';}
 const status={completed:t('Host reports completed','宿主报告已完成'),failed:t('Host reports failed','宿主报告失败'),declined:t('Host reports declined','宿主报告已拒绝'),inProgress:t('Host reports in progress','宿主报告进行中')},kinds={add:t('Added','新增'),delete:t('Deleted','删除'),update:t('Updated','修改')};
 for(const group of out.fileChanges)for(const [index,item] of group.changes.entries()){const key='file:'+group.id+':'+index;active.add(key);const label=item.path+(item.movePath?' → '+item.movePath:'')+' · '+kinds[item.kind]+' · '+status[group.status]+(item.truncated?t(' · truncated',' · 已截断'):'');const card=outputCard(key,$('output-files'),label,item.diff||t('The host returned no diff text for this file.','宿主未返回此文件的差异正文。'),group.status);card.pathLabel=item.path+(item.movePath?' '+item.movePath:'');enhanceRecordedPatch(card,item.diff,item.truncated);attachCodeReviewAction(card,data.outputSource==='archive'&&data.result?.outputDigest?{operation:id,outputDigest:data.result.outputDigest,itemId:group.id,changeIndex:index}:null);}
 if(out.diff){const key='aggregate';active.add(key);const card=outputCard(key,$('output-diff'),t('Turn-wide diff reported by the host','宿主报告的回合汇总差异')+(out.diff.truncated?t(' · truncated',' · 已截断'):''),out.diff.text||t('The host reported an empty aggregate diff. This does not rule out other changes.','宿主报告的汇总差异为空，不能据此排除其他改动。'),'aggregate');enhanceRecordedPatch(card,out.diff.text,out.diff.truncated);}
 for(const [key,card] of outputCards)if(!active.has(key)){card.box.remove();card.deliveryProse?.remove();outputCards.delete(key);}
 syncDeliveryOutputPresentation();
 filterOutputFiles();
}
`;

export const hostOutputCss =
  messageBodyCss +
  resultIssueCss +
  codeReviewCss +
  workingChangesCss +
  `.work-latest-update{padding:14px 18px;margin:18px 0;background:#f6f4fc;border:1px solid #e3def2;border-radius:9px}.work-latest-update>strong{font-size:12px;color:#63528c}.work-latest-update>p{margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;font-size:14px}.output-context{margin:12px 0;padding:12px 14px;background:#f7f8fb;border:1px solid #e1e5ef;border-radius:8px;font-size:12px}.output-context p{overflow-wrap:anywhere}.output-context summary{cursor:pointer;font-weight:600}#output-context-details{white-space:pre-wrap}.output-file-filters{display:flex;gap:16px;flex-wrap:wrap;align-items:end}.output-file-filters label{flex:1;min-width:160px;font-size:12px}.output-file-filters input,.output-file-filters select{display:block;width:100%;font:inherit;border:1px solid #d2d6e3;border-radius:7px;padding:9px 12px;margin-top:6px}.output-patch-note{padding:8px 14px;font-size:12px;color:#687284}.output-patch-scroll{max-height:480px;overflow:auto}.output-patch-table{border-collapse:collapse;width:100%;font:12px/1.7 ui-monospace,monospace}.clinx-app .output-patch-table th{text-align:left;font-weight:400;background:#f4f5f8;padding:5px 10px;position:sticky;top:0}.clinx-app .output-patch-table td{white-space:pre;vertical-align:top;padding:0 10px}.output-patch-table td:nth-child(-n+2){width:1%;min-width:42px;text-align:right;color:#667386;user-select:none;border-right:1px solid #e6e9ef}.output-patch-table tr[data-kind=add]{background:#eaf7ee}.output-patch-table tr[data-kind=remove]{background:#fff0ee}.output-patch-table tr[data-kind=meta]{color:#5e5a8e;background:#f4f3fb}.output-raw{border-top:1px solid #e3e6ef}.output-raw>summary{padding:10px 14px;font-size:12px}.output-patch-scroll:focus-visible{outline:2px solid #6955c4;outline-offset:-2px}#work-output{margin-top:24px;padding-top:12px;border-top:1px solid #e6e8f0}.output-heading{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px}.output-heading h3{margin:10px 0}.output-card{border:1px solid #e0e4ed;border-radius:8px;margin:10px 0;overflow:hidden}.output-card>summary{padding:12px 14px;overflow-wrap:anywhere;font-size:13px;background:#f7f8fb}.output-card>summary:focus-visible{outline:2px solid #6955c4;outline-offset:-3px}.output-card[data-status=failed]>summary,.output-card[data-status=declined]>summary{background:#fff2ef;color:#893925}.output-card[data-status=inProgress]>summary{background:#fff9e9;color:#785418}.output-card pre{margin:0;padding:16px;max-height:440px;overflow:auto}.output-card .output-patch{white-space:pre;overflow-wrap:normal;background:#fcfcfe;tab-size:2}.output-card>.output-message{padding:20px 24px}.message-original{margin:12px 0;font-size:12px;color:var(--wb-muted,#687386)}.message-original>summary{cursor:pointer;padding:8px 0}.message-original>pre{font:12px/1.7 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:440px;overflow:auto}.output-card>.message-original{margin:0;padding:0 24px 12px}.output-warning{padding:12px 14px;background:#fff8e8;color:#745020;border-radius:7px}.output-delivery-prose{margin:12px 0;padding:14px 16px;border:1px solid #e0e4ed;border-radius:8px}.output-delivery-prose>strong{font-size:13px}.output-delivery-prose>.output-message{margin:12px 0 0}`;

export function hostOutputHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<div id="work-output" hidden><div class="output-heading"><h3>${t('Work output', '本次工作产出')}</h3><p id="output-summary" class="muted"></p></div><p id="output-issue" class="output-warning" role="status" hidden></p><p id="output-empty" class="muted"></p><details class="output-context"><summary>${t('Project and submitted input version', '工程与提交前输入版本')}</summary><p id="output-context-recorded"></p><p id="output-context-version"></p><button id="output-context-check" type="button">${t('Compare current inputs', '核对当前输入')}</button><p id="output-context-status" role="status"></p><div id="output-context-details"></div><p class="muted">${t('This is an explicit read against the pre-submission context, not an after-turn code snapshot. Matching inputs do not verify patches or acceptance; subsequent file changes are not monitored. Current Git state is not read by this check.', '这是与提交前上下文的显式比较，不是回合结束后的代码快照。输入一致不证明补丁或验收通过，后续文件变化不会自动监测；此核对也不读取当前 Git 状态。')}</p></details>${workingChangesHtml(locale)}<div id="output-messages"></div><div id="output-file-tools" hidden><h4>${t('Recorded file changes', '已记录文件改动')}</h4><div class="output-file-filters"><label>${t('Find a file', '查找文件')}<input id="output-file-search" type="search" placeholder="${t('File name or path', '文件名或路径')}"></label><label>${t('Host-reported status', '宿主报告状态')}<select id="output-file-status"><option value="all">${t('All records', '全部记录')}</option><option value="completed">${t('Completed', '已完成')}</option><option value="failed">${t('Failed', '失败')}</option><option value="declined">${t('Declined', '已拒绝')}</option><option value="inProgress">${t('In progress', '进行中')}</option></select></label></div><p id="output-file-count" class="muted" role="status"></p></div><div id="output-files"></div><div id="output-diff"></div>${codeReviewHtml(locale)}<details class="host-rule"><summary>${t('AI output records · acceptance still requires review', 'AI 产出记录 · 验收仍需核对')}</summary><p>${t('Host-reported statements and changes. Files may have changed since; these records do not verify the current code, cover all changes, or establish acceptance.', '说明与差异来自宿主，文件之后可能已变化；这些记录不代表当前代码已核对、全部改动已覆盖或业务已通过验收。')}</p></details></div>`;
}
