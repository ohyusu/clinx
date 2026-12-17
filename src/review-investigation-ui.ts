import { sha256 } from './files.js';
import { workbenchClientScript } from './review-workbench-client.js';
import { sessionDraftScript } from './review-session-draft.js';
import {
  investigationDelegationHtml,
  investigationDelegationScript,
} from './review-investigation-delegation-ui.js';

const client = String.raw`
const $=id=>document.getElementById(id),zh=document.documentElement.lang==='zh-CN',say=(en,cn)=>zh?cn:en;
const route=location.pathname.split('/'),base=route[1]==='tasks'&&route.length===4?'/tasks/'+route[2]:'';
const navigation=new URLSearchParams(location.hash.slice(1));
let token=navigation.get('token');try{token ||= sessionStorage.getItem('clinx-review-token');if(token)sessionStorage.setItem('clinx-review-token',token);}catch{}
const validOperation=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const validInvestigationSelection=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===2&&Object.hasOwn(value,'id')&&Object.hasOwn(value,'digest')&&validOperation(value.id)&&sha(value.digest);
const validInvestigationPrevious=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===2&&Object.hasOwn(value,'operation')&&Object.hasOwn(value,'reportDigest')&&validOperation(value.operation)&&sha(value.reportDigest);
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value!==null&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
let operation=navigation.get('operation'),selectedReportDigest=navigation.get('reportDigest'),loaded=null,version=0,writing=false,draft=null,draftCorrupt=false,store=null,reading=false,readFailed=false;
let refreshDelegationControls=()=>{},delegationContinuationGuard=()=>({blocked:false,note:''}),decisionContinuation=null;
let investigationReportFollow=navigation.get('follow')==='1',investigationReportFollowId=null,investigationReportFollowOrigin=null,investigationReportFollowAttempt=null;
$('back').href=base+'/';
function notice(text,error=false){$('investigation-status').textContent=text;$('investigation-status').classList.toggle('error',error);}
function node(tag,text){const value=document.createElement(tag);if(text!==undefined)value.textContent=text;return value;}
function validChoice(value){
 if(!value||!Number.isInteger(value.questionIndex)||value.questionIndex<0||value.questionIndex>=32||Object.keys(value).length!==2)return false;
 return Object.hasOwn(value,'option')?typeof value.option==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value.option):Object.hasOwn(value,'value')&&(typeof value.value==='number'?Number.isFinite(value.value):typeof value.value==='string'&&value.value.length<=1024&&value.value.trim().length>0&&!value.value.includes('\0'));
}
function validDraft(value){return value?.version===1&&value.operation===operation&&sha(value.reportDigest)&&(value.configDigest===null||sha(value.configDigest))&&(value.contractDigest===null||sha(value.contractDigest))&&Array.isArray(value.choices)&&value.choices.length<=32&&value.choices.every(validChoice)&&new Set(value.choices.map(choice=>choice.questionIndex)).size===value.choices.length&&typeof value.pending==='boolean'&&(value.fields===undefined||Array.isArray(value.fields)&&value.fields.length<=32&&value.fields.every(field=>Number.isInteger(field.questionIndex)&&field.questionIndex>=0&&field.questionIndex<32&&['number','text'].includes(field.kind)&&typeof field.text==='string'&&field.text.length<=16384)&&new Set(value.fields.map(field=>field.questionIndex)).size===value.fields.length);}
function setupStore(){draft=null;draftCorrupt=false;store=sessionDraftStore('investigation-decisions',(token||'')+':'+base+':'+operation,validDraft,()=>{draftCorrupt=true;notice(say('Your retained choices are unavailable. They were not applied or overwritten; keep this page open.','已保留选择暂不可读，未应用或覆盖；请保持本页打开。'),true);});draft=store.read();}
function sameBasis(data,value=draft){return !!value&&value.reportDigest===data.reportDigest&&value.configDigest===data.configDigest&&value.contractDigest===data.contractDigest;}
function decisions(){return (loaded?.report?.findings||[]).filter(finding=>finding.classification==='decision');}
function selectedChoices(){return draft?.choices||[];}
function citationIssues(finding){const declared=finding.citations||[],states=(loaded?.citations||[]).filter(value=>value.questionIndex===finding.questionIndex);return declared.map(citation=>states.find(value=>canonical(value.citation)===canonical(citation))).filter(value=>!value||value.state!=='current');}
function classificationLabel(value){return ({fact:say('AI finding','AI 调查判断'),decision:say('Proposed business decision','待确认业务事项'),access:say('Reported access gap','接入缺口'),conflict:say('Reported conflict','依据冲突'),'follow-up':say('Further investigation','后续查证')})[value]||value;}
function systemFinding(finding){return finding.classification!=='decision'&&(['follow-up','access','conflict'].includes(finding.classification)||citationIssues(finding).length>0);}
function followUpQuestion(finding){const questions=loaded?.followUp?.questions;if(!Array.isArray(questions))return null;const matches=questions.filter(value=>value?.identity?.reportDigest===loaded.reportDigest&&value.identity.questionIndex===finding.questionIndex&&value.classification===finding.classification);return matches.length===1?matches[0]:null;}
function validComparison(value){const kinds=['fact','decision','access','conflict','follow-up'],validCitation=citation=>citation&&typeof citation.path==='string'&&sha(citation.sha256)&&(citation.source===undefined||typeof citation.source==='string');return value&&kinds.includes(value.previousClassification)&&typeof value.classificationChanged==='boolean'&&typeof value.wordingChanged==='boolean'&&value.citations&&['added','removed','retained'].every(key=>Array.isArray(value.citations[key])&&value.citations[key].length<=16&&value.citations[key].every(validCitation));}
function appendComparison(card,finding,expanded){
 const previous=loaded?.followUp?.previous,comparison=followUpQuestion(finding)?.comparison;if(previous?.status!=='available'||!validInvestigationPrevious(previous.reference)||!validComparison(comparison))return;
 const details=node('details');details.dataset.evidenceKey='comparison-'+finding.questionIndex;details.open=expanded.has(details.dataset.evidenceKey);details.append(node('summary',say('Compare investigation records','调查记录对照')));
 details.append(node('p',say('Record differences only; they do not establish new facts, resolved issues or delivery progress.','仅对照记录差异，不据此判断新增事实、问题已解决或交付进展。')));
 details.append(node('p',say('AI classification: ','AI 分类：')+classificationLabel(comparison.previousClassification)+' → '+classificationLabel(finding.classification)));
 details.append(node('p',comparison.wordingChanged?say('Recorded wording or options differ.','记录表述或选项有差异。'):say('Recorded wording and options are identical.','记录表述与选项相同。')));
 for(const [key,en,cn] of [['added','Added citation declarations','新增引用声明'],['removed','Removed citation declarations','移除引用声明'],['retained','Retained citation declarations','保留引用声明']]){const citations=comparison.citations[key];details.append(node('p',say(en,cn)+' · '+citations.length));if(key!=='retained')for(const citation of citations)details.append(node('p',(citation.source?citation.source+' · ':'')+citation.path+' · '+citation.sha256));}
 card.append(details);
}
function renderPrevious(){
 const previous=loaded?.followUp?.previous,container=$('investigation-previous-detail');container.replaceChildren();
 if(previous?.status==='available'&&validInvestigationPrevious(previous.reference)){$('investigation-previous-heading').textContent=say('Previous investigation record','前次调查记录');container.append(node('p',say('One explicitly linked report was checked. Per-question comparisons describe record differences only; matching citations do not prove the conclusion.','已核对明确关联的一份前次报告。各问题的对照只描述记录差异，引用匹配不代表结论已证实。')));}
 else if(previous?.status==='unavailable'){$('investigation-previous-heading').textContent=say('Previous record comparison unavailable','前次记录暂不可对照');container.append(node('p',say('The linked previous report could not be checked. No change or progress was inferred.','关联的前次报告暂无法核对，未判断变化或进展。')));if(typeof previous.issue==='string')container.append(node('p',previous.issue));}
 else{$('investigation-previous-heading').textContent=say('No previous record comparison','暂无前次记录对照');container.append(node('p',previous?.status==='none'?say('This report has no explicit previous-report reference. That does not establish that no earlier work exists.','本报告未明确关联前次报告，不代表此前没有调查工作。'):say('This read did not provide a previous-record comparison. No change or progress was inferred.','本次读取未提供前次记录对照，未判断变化或进展。')));}
 if(validInvestigationPrevious(previous?.reference))container.append(node('p',say('Previous operation: ','前次操作：')+previous.reference.operation),node('p',say('Previous report digest: ','前次报告摘要：')+previous.reference.reportDigest));
}
function inputIssue(input,raw){
 if(!raw.trim())return say('Enter this business value.','请填写本次业务值。');
 if(input.kind==='text')return raw.length>1024||raw.includes('\0')?say('Use at most 1024 characters of plain text.','请填写不超过 1024 字的文本。'):'';
 const value=Number(raw);if(!Number.isFinite(value))return say('Enter a finite number.','请填写有效数字。');
 if(input.integer===true&&!Number.isInteger(value))return say('Enter a whole number.','请填写整数。');
 if(input.minimum!==undefined&&value<input.minimum)return say('Use a value of at least ','数值不能小于 ')+input.minimum;
 if(input.maximum!==undefined&&value>input.maximum)return say('Use a value no greater than ','数值不能大于 ')+input.maximum;
 return '';
}
function matchesFinding(finding,choice){
 if(choice.questionIndex!==finding.questionIndex||!validChoice(choice))return false;
 if(!finding.input)return Object.hasOwn(choice,'option')&&finding.options?.some(option=>option.id===choice.option);
 return Object.hasOwn(choice,'value')&&typeof choice.value===(finding.input.kind==='number'?'number':'string')&&!inputIssue(finding.input,String(choice.value));
}
function allSelected(){return decisions().every(finding=>selectedChoices().some(choice=>matchesFinding(finding,choice)));}
function choiceText(finding,choice){return Object.hasOwn(choice,'value')?String(choice.value)+(typeof choice.value==='number'&&finding?.input?.unit?' '+finding.input.unit:''):finding?.options?.find(option=>option.id===choice.option)?.label||choice.option;}
function inheritedDecisions(){
 const value=loaded?.inheritedDecisions,findings=decisions();
 if(!value||value.state!=='recorded'||!validInvestigationPrevious(value.target)||value.target.operation!==loaded.operation||value.target.reportDigest!==loaded.reportDigest||!sha(value.configDigest)||value.configDigest!==loaded.configDigest||!sha(value.contractDigest)||value.contractDigest!==loaded.contractDigest||!validInvestigationPrevious(value.provenance)||!Array.isArray(value.choices)||!findings.length||value.choices.length!==findings.length||new Set(value.choices.map(choice=>choice?.questionIndex)).size!==findings.length||!findings.every(finding=>value.choices.some(choice=>choice&&matchesFinding(finding,choice))))return null;
 return value;
}
function savedDecisions(){return loaded?.recordedDecisions?.state==='recorded'?loaded.recordedDecisions:inheritedDecisions();}
function inheritedDecisionUncertain(){return !!loaded?.inheritedDecisions&&loaded.inheritedDecisions.state!=='none'&&!inheritedDecisions();}

function blockedReason(){
 if(!loaded?.report)return say('The investigation result is not available yet.','调查结果尚不可读。');
 if(savedDecisions())return '';
 if(inheritedDecisionUncertain())return say('Your earlier answers could not be matched to this report. They were not overwritten. Read the investigation state before making another choice.','此前答案暂时无法与本报告核对，原答案未被覆盖。请先读取查证状态，无需重复填写。');
 if(readFailed)return say('The current read failed. Read the result again before saving choices.','本次读取失败，保存选择前请重新读取结果。');
 if(draft?.pending&&!draft.recoveryChecked)return say('Inspect the preceding save before retrying the same choices.','重试同一选择前，请先核对上次保存结果。');
 if(loaded.allowTaskWrites!==true)return say('This workbench is read-only; choices cannot be saved here.','本次工作台为只读，暂不能保存选择。');
 if(loaded.current!=='current'||!sha(loaded.configDigest)||!sha(loaded.contractDigest))return say('Task inputs changed or are unavailable. This historical report remains readable; prepare a new investigation before saving choices.','任务依据已变化或暂不可读。历史报告仍可查看，保存选择前需重新调查。');
 if(draftCorrupt)return say('The retained choice draft could not be checked. Nothing will be submitted.','已保留的选择草稿无法核对，不会提交。');
 if(draft&&!sameBasis(loaded))return say('Your earlier choices retain a different basis and were not applied to this report.','此前选择保留原依据，未应用到这份调查。');
 if(['partial','conflict','unavailable'].includes(loaded.recordedDecisions?.state))return loaded.recordedDecisions.issue||say('The preceding choice record needs review before another save.','此前选择记录需要先核对，再决定如何保存。');
 if(decisions().some(finding=>citationIssues(finding).length))return say('Evidence for a decision changed or is unavailable. Reconcile it before saving.','决定所依据的证据已变化或暂不可读，需先核对后再保存。');
 if(!allSelected())return decisions().some(finding=>finding.input)?say('Complete the business values and choices needed for this request.','请补充本次需要的业务值或选择。'):say('Choose an option for each decision. Recommendations are not selected for you.','请为每个待决定事项选择一个选项，推荐不会替你代选。');
 return '';
}
function canChoose(){return !writing&&!reading&&!readFailed&&loaded?.allowTaskWrites===true&&loaded.current==='current'&&!draft?.pending&&!draftCorrupt&&(!draft||sameBasis(loaded))&&!savedDecisions()&&!inheritedDecisionUncertain();}
function readDecisionContinuation(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||!['queued','continued','not-owned','not-applicable','blocked'].includes(value.state)||!Object.keys(value).every(key=>['state','delegation','issue'].includes(key))||(value.delegation!==undefined&&!validOperation(value.delegation))||(value.issue!==undefined&&value.issue!==null&&(typeof value.issue!=='string'||value.issue.length>8192))||(['queued','continued'].includes(value.state)&&!validOperation(value.delegation)))return {state:'unconfirmed'};
 return {state:value.state,delegation:value.delegation};
}
function renderDecisionContinuation(){
 const observed=loaded?.decisionIntentStatus;
 const retained=observed?.decision==='saved'?(observed.notification==='manual'?'not-owned':observed.claim==='claimed'?'continued':'unconfirmed'):observed?.decision==='unknown'||loaded?.decisionIntentIssue?'unconfirmed':null;
 const element=$('decision-continuation'),state=decisionContinuation?.state||retained;
 element.hidden=!state;const messages={queued:say('Your answers are saved. Follow the investigation state below for subsequent progress.','答案已保存，后续进展以下方查证状态为准。'),continued:say('Your answers are saved and linked to this investigation. Check its progress below.','答案已保存并已关联到本次查证，可在下方查看继续进展。'),'not-owned':say('Your answers are saved. There is no active investigation here to continue them.','答案已保存，当前没有可直接继续的查证过程。'),'not-applicable':say('Your answers are saved. They were not applied to another investigation.','答案已保存，未应用到其他查证过程。'),blocked:say('Your answers are saved, but the investigation could not continue. Inspect its state below; do not submit the answers again.','答案已保存，但本次查证暂不能继续。请查看下方状态，无需再次提交答案。'),unconfirmed:say('Your answers are saved. The continuation state is unconfirmed; read the retained investigation state without submitting again.','答案已保存，继续状态尚未确认。请读取现有查证状态，无需再次提交答案。')};element.textContent=messages[state]||'';
}
function continuation(){
 if(!loaded?.report)return {href:null,note:''};
 if(reading||writing)return {href:null,note:''};
 if(readFailed)return {href:null,note:say('Read this result again before preparing further work. The retained report is historical; your choices are preserved.','准备后续工作前请重新读取结果。当前保留的是历史报告，你的选择仍保留。')};
 if(draft?.pending)return {href:null,note:say('Resolve the preceding choice save before preparing further work. Your original choices are retained.','准备后续工作前请先核对并完成上次选择保存，原选择仍保留。')};
 const delegated=delegationContinuationGuard();if(delegated.blocked)return {href:null,note:delegated.note};
 const investigate=loaded.current!=='current'||loaded.report.findings.some(finding=>['follow-up','access','conflict'].includes(finding.classification)||citationIssues(finding).length);
 if(!investigate){if(loaded.input?.proposal?.kind==='clinx-requirement-proposal'){const reference={operation,reportDigest:loaded.reportDigest};if(!validInvestigationPrevious(reference))return {href:null,note:say('Read the original report before updating the requirement.','更新需求前请重新读取原报告。')};return {href:base+'/work#'+new URLSearchParams({purpose:'requirement',focus:'contract',requirementInvestigation:JSON.stringify(reference)}),investigate:false,label:say('Update requirement understanding','更新需求理解'),note:say('This exact investigation and saved business answers will accompany the original requirement.','将携带本次准确调查和已保存业务答案，重新核对原始需求。')};}return {href:base+'/work',investigate:false,label:say('Prepare next work','准备下一步'),note:''};}
 const selection=loaded.input?.selection,previous={operation,reportDigest:loaded.reportDigest};
 if(!validInvestigationSelection(selection)||!validInvestigationPrevious(previous))return {href:null,note:say('The original investigation reference is unavailable. Read this result again or inspect its original AI work; a new investigation was not guessed.','原调查引用暂不可用，请重新读取结果或查看原 AI 工作；未猜测新的调查入口。')};
 const query=new URLSearchParams({purpose:'investigate',focus:'discover',investigation:JSON.stringify({id:selection.id,digest:selection.digest}),investigationPrevious:JSON.stringify(previous)});
 return {href:base+'/work#'+query,investigate:true,label:say('Prepare further investigation','准备继续调查'),note:loaded.current==='current'?(decisions().length&&loaded.recordedDecisions?.state!=='recorded'?say('You can continue investigating before answering business questions. Unsaved choices are not applied.','不填写业务答案也可先继续查证；未保存选择不会被应用。'):say('Prepare with these questions and this exact report. Opening the next page does not send AI work.','携带原问题和本次精确报告准备上下文，打开下一页不会发送 AI 工作。')):say('Prepare from this historical report and recheck current sources. Opening the next page does not send AI work or apply unsaved choices.','携带这份历史报告准备上下文，并重新核对当前来源。打开下一页不会发送 AI 工作，也不会应用未保存选择。')};
}
function renderContinuation(){
 const count=decisions().length,recorded=!!savedDecisions(),next=continuation();
 for(const id of ['continue-investigation','continue','saved-continue']){const link=$(id);if(next.href){link.href=next.href;link.textContent=next.label;}else link.removeAttribute('href');}
 $('continue-investigation').hidden=!next.href||!next.investigate||!count||recorded;$('continue-investigation').classList.toggle('primary-link',false);
 $('continue').hidden=!next.href||count>0||recorded;$('saved-continue').hidden=!next.href||!recorded;
 $('continuation-note').textContent=next.note;$('continuation-note').hidden=!next.note;
}
function controls(){
 const count=decisions().length,recorded=!!savedDecisions(),reason=blockedReason();
 $('investigation-system-read-status').hidden=!loaded||(!reading&&!readFailed);$('investigation-system-read-status').textContent=readFailed?say('These are retained records from the preceding read. Current sources could not be checked.','这里保留上次读取的记录，当前来源尚未核对。'):say('Rechecking sources; the preceding records remain visible.','正在重新核对来源，暂时保留上次读取的记录。');
 renderContinuation();renderDecisionContinuation();
 $('save-decisions').hidden=!count||recorded;$('save-decisions').disabled=writing||reading||!!reason;$('save-decisions').textContent=writing?say('Saving…','正在保存…'):draft?.pending?say('Retry the same choices','重试同一选择'):say('Confirm choices','确认选择');$('decision-note').textContent=reason;$('decision-note').hidden=!reason;$('decision-recover').hidden=!draft?.pending;$('decision-recover').disabled=reading||writing;$('retry-read').disabled=reading||writing;$('saved-choice-record').hidden=!recorded;for(const radio of $('investigation-attention').querySelectorAll('input'))radio.disabled=!canChoose();
 refreshDelegationControls();
}
function persist(){if(!store||draftCorrupt||!draft||!store.save(draft))return false;return true;}
function choose(finding,option){if(!canChoose())return;if(!draft)draft={version:1,operation,reportDigest:loaded.reportDigest,configDigest:loaded.configDigest,contractDigest:loaded.contractDigest,choices:[],pending:false};draft.choices=draft.choices.filter(choice=>choice.questionIndex!==finding.questionIndex);draft.choices.push({questionIndex:finding.questionIndex,option});draft.choices.sort((a,b)=>a.questionIndex-b.questionIndex);persist();controls();}
function changeBusinessInput(finding,control,error){
 if(!canChoose())return;
 if(!draft)draft={version:1,operation,reportDigest:loaded.reportDigest,configDigest:loaded.configDigest,contractDigest:loaded.contractDigest,choices:[],pending:false};
 const raw=control.value,issue=inputIssue(finding.input,raw);draft.fields=(draft.fields||[]).filter(field=>field.questionIndex!==finding.questionIndex);draft.fields.push({questionIndex:finding.questionIndex,kind:finding.input.kind,text:raw});
 draft.choices=draft.choices.filter(choice=>choice.questionIndex!==finding.questionIndex);
 if(!issue)draft.choices.push({questionIndex:finding.questionIndex,value:finding.input.kind==='number'?Number(raw):raw});
 draft.choices.sort((a,b)=>a.questionIndex-b.questionIndex);error.textContent=issue;error.hidden=!issue;persist();controls();
}
function renderFinding(finding,expanded){
 const system=systemFinding(finding);
 const card=node('article'),title=node('h3'),badge=node('span'),answer=node('p',finding.answer),impact=node('p',finding.impact);
 card.className='investigation-card'+(system?' investigation-system-card':'');card.dataset.question=String(finding.questionIndex);badge.className='classification';badge.textContent=({fact:say('AI finding · review its basis','AI 调查判断 · 需核对依据'),decision:say('AI proposed decision','AI 提出的待确认事项'),access:say('AI reported access question','AI 提出的接入问题'),conflict:say('AI reported conflict','AI 报告的冲突'), 'follow-up':say('Further investigation','可继续调查')})[finding.classification]||finding.classification;
 const originalQuestion=loaded.input.questions[finding.questionIndex]||say('Question ','问题 ')+(finding.questionIndex+1),businessInput=finding.classification==='decision'&&finding.input;
 title.id='investigation-question-'+finding.questionIndex;title.textContent=businessInput?finding.input.label:originalQuestion;impact.className='muted';card.append(badge,title);
 const compact=finding.classification==='decision'||system,body=compact?node('details'):card;
 if(compact){body.dataset.evidenceKey='basis-'+finding.questionIndex;body.open=expanded.has(body.dataset.evidenceKey);body.append(node('summary',say('Investigation basis and impact','调查依据与影响')));}
 if(businessInput||system)body.append(node('strong',say('Original investigation question','原始调查问题')),node('p',originalQuestion));
 body.append(answer,impact);
 if(finding.recommendation){const recommendation=finding.options?.find(option=>option.id===finding.recommendation.option),p=node('p');p.className='recommendation';p.textContent=say('AI recommends: ','AI 建议：')+(recommendation?.label||finding.recommendation.option);card.append(p);body.append(node('p',say('Recommendation reason: ','推荐理由：')+finding.recommendation.reason));}
 if(finding.classification==='decision'&&!savedDecisions()&&!inheritedDecisionUncertain()){
  const group=node('fieldset');group.className='decision-options';
  if(finding.input){const spec=finding.input,label=node('label'),copy=node('span'),control=node('input'),error=node('p');label.className='business-input-label';control.type=spec.kind==='number'?'number':'text';control.name='question-'+finding.questionIndex;control.setAttribute('aria-labelledby',title.id);control.dataset.businessInput=String(finding.questionIndex);control.maxLength=spec.kind==='text'?1024:16384;if(spec.kind==='number'){control.step=spec.integer===true?'1':'any';if(spec.minimum!==undefined)control.min=String(spec.minimum);if(spec.maximum!==undefined)control.max=String(spec.maximum);}const field=sameBasis(loaded)?draft?.fields?.find(field=>field.questionIndex===finding.questionIndex&&field.kind===spec.kind):null,choice=sameBasis(loaded)?selectedChoices().find(choice=>matchesFinding(finding,choice)):null;control.value=field?field.text:choice&&Object.hasOwn(choice,'value')?String(choice.value):'';control.disabled=!canChoose();error.className='business-input-error';error.hidden=!field||!inputIssue(spec,field.text);error.textContent=field?inputIssue(spec,field.text):'';control.oninput=()=>changeBusinessInput(finding,control,error);copy.append(control);if(spec.kind==='number'&&spec.unit)copy.append(node('small',say('Unit: ','单位：')+spec.unit));label.append(copy);group.append(label,error);}
  else{group.append(node('legend',say('Choose one option','请选择一个选项')));
  for(const option of finding.options||[]){const label=node('label'),radio=node('input'),copy=node('span'),strong=node('strong',option.label),tradeoff=node('small',option.tradeoff);radio.type='radio';radio.name='question-'+finding.questionIndex;radio.value=option.id;radio.checked=sameBasis(loaded)&&selectedChoices().some(choice=>choice.questionIndex===finding.questionIndex&&choice.option===option.id);radio.disabled=!canChoose();radio.onchange=()=>{if(radio.checked)choose(finding,option.id);};copy.append(strong,tradeoff);label.append(radio,copy);group.append(label);}}card.append(group);
 }
 if(finding.action){const action=say('AI proposed next action: ','AI 建议的后续动作：')+finding.action,next=node('p',action);if(system){next.className='system-next';body.append(node('p',action));}card.append(next);}else if(system&&!citationIssues(finding).length){const next=node('p',finding.answer);next.className='system-next';card.append(next);}
 const gaps=citationIssues(finding),citations=finding.citations||[];
 if(gaps.length){const gap=node('p',say('Some supporting evidence changed or is unavailable. Inspect the read details.','部分依据已变化或暂不可读，请查看证据详情。'));gap.className='evidence-gap';card.append(gap);}
 if(compact)card.append(body);
 const evidence=node('details'),summary=node('summary',say('Evidence and read status','证据与读取状态'));evidence.dataset.evidenceKey=String(finding.questionIndex);evidence.open=expanded.has(String(finding.questionIndex));evidence.append(summary);
 for(const citation of citations){const status=(loaded.citations||[]).find(value=>value.questionIndex===finding.questionIndex&&canonical(value.citation)===canonical(citation)),p=node('p');p.textContent=(citation.source?citation.source+' · ':'')+citation.path+' · '+({current:say('Bytes match · conclusion still needs review','字节匹配 · 结论仍需核对'),changed:say('Bytes changed','字节已变化'),unavailable:say('Unavailable','暂不可读')})[['current','changed','unavailable'].includes(status?.state)?status.state:'unavailable']+(status?.issue?' · '+status.issue:'');evidence.append(p);}if(!citations.length)evidence.append(node('p',say('No file citation was provided.','没有提供文件引用。')));card.append(evidence);appendComparison(card,finding,expanded);return card;
}
function render(){
 const data=loaded,report=data.report,expanded=new Set([...document.querySelectorAll('[data-evidence-key]')].filter(node=>node.open).map(node=>node.dataset.evidenceKey));
 $('investigation-content').hidden=false;$('investigation-task-title').textContent=data.taskTitle||data.taskId;$('investigation-summary').textContent=report.summary;
 const businessCount=decisions().length,systemCount=report.findings.filter(systemFinding).length,businessSaved=!!savedDecisions();
 $('investigation-overview').textContent=(businessSaved?say('Saved business choices: ','已保存业务选择：'):say('Business decisions: ','业务待确认：'))+businessCount+say(' · System investigation: ',' · 系统待查证：')+systemCount;
 $('basis-status').textContent=data.current==='current'?say('Current task inputs match this investigation request. AI conclusions and file citations still need review.','当前任务输入与本次调查请求匹配，AI 判断和文件引用仍需核对。'):data.current==='changed'?say('Task inputs changed. This is a historical investigation; new choices cannot be saved against its old basis.','任务依据已变化。这里保留历史调查，不能按旧依据保存新选择。'):say('Current task inputs could not be read. The historical investigation remains available.','当前任务依据暂不可读，历史调查仍可查看。');
 $('investigation-read-issue').textContent=data.issue||'';$('investigation-read-details').hidden=!data.issue;$('basis-status').hidden=data.current==='current'&&!data.issue;
 const attention=$('investigation-attention'),system=$('investigation-system'),other=$('investigation-other');attention.replaceChildren();system.replaceChildren();other.replaceChildren();let otherCount=0;
 for(const finding of report.findings){const card=renderFinding(finding,expanded);if(finding.classification==='decision')attention.append(card);else if(systemFinding(finding))system.append(card);else{other.append(card);otherCount++;}}
 $('attention-heading').textContent=businessSaved?say('Saved business choices','已保存的业务选择'):say('Business decisions','需要你确认的业务事项');$('attention-empty').hidden=businessCount>0;$('investigation-system-section').hidden=!systemCount;$('investigation-system-heading').textContent=say('System investigation remaining · ','系统仍需查证 · ')+systemCount;$('investigation-other-section').hidden=!otherCount;$('investigation-other-heading').textContent=say('Other AI investigation records · ','其他 AI 调查记录 · ')+otherCount;renderPrevious();
 const inherited=inheritedDecisions(),recorded=savedDecisions();$('saved-choice-record').replaceChildren();if(recorded?.state==='recorded'){const heading=node('strong',say('Your choices are saved','你的选择已保存'));$('saved-choice-record').append(heading);for(const choice of recorded.choices||[]){const finding=report.findings.find(value=>value.questionIndex===choice.questionIndex),text=choiceText(finding,choice),label=finding?.classification==='decision'&&finding.input?finding.input.label:data.input.questions[choice.questionIndex]||say('Question','问题');$('saved-choice-record').append(node('p',label+' · '+text));}if(inherited&&data.recordedDecisions?.state!=='recorded'){const source=node('a',say('View your original answers','查看原始答案'));source.href=base+'/investigation#operation='+encodeURIComponent(inherited.provenance.operation);$('saved-choice-record').append(node('p',say('These exact answers were recorded earlier in this investigation. They have not been saved again.','本次查证沿用此前已明确保存的相同答案，没有再次写入。')),source);}if(data.recordedDecisions?.state==='recorded'&&draft?.pending&&canonical(recorded.choices)===canonical(draft.choices)){if(store.clear())draft=null;}}
 controls();renderInvestigationDelegation(data);
}
async function api(path,options={},stillCurrent=()=>true){const request=version,selected=operation,current=()=>request===version&&selected===operation&&stillCurrent(),{response,result:data,busy}=await workbenchJsonRequest(base+path,{...options,headers:{Authorization:'Bearer '+(token||''),...(options.body?{'Content-Type':'application/json'}:{})}},{current,waiting:()=>{if(current())notice(say('The workbench is finishing another request. Retrying this read automatically; your choices are retained.','工作台仍在处理其他请求，正在自动重新读取，你的选择仍保留。'));}});if(!response.ok){const error=Error(busy?say('The workbench is still processing another request. Automatic reading retries have paused; read this result again when ready. Your choices are retained.','工作台仍在处理其他请求，自动重读已暂停。稍后可重新读取结果，你的选择仍保留。'):data.error||response.statusText);error.status=response.status;throw error;}return data;}
function validDecision(finding){
 if(Object.hasOwn(finding,'input')){
  const input=finding.input;if(!input||finding.options!==undefined||finding.recommendation!==undefined||typeof input.label!=='string'||!input.label.trim())return false;
  if(input.kind==='text')return Object.keys(input).every(key=>['kind','label'].includes(key));
  return input.kind==='number'&&Object.keys(input).every(key=>['kind','label','unit','minimum','maximum','integer'].includes(key))&&(input.unit===undefined||typeof input.unit==='string')&&(input.minimum===undefined||Number.isFinite(input.minimum))&&(input.maximum===undefined||Number.isFinite(input.maximum))&&(input.integer===undefined||typeof input.integer==='boolean')&&(input.minimum===undefined||input.maximum===undefined||input.minimum<=input.maximum);
 }
 return Array.isArray(finding.options)&&finding.options.length>=2&&finding.options.length<=8&&new Set(finding.options.map(option=>option.id)).size===finding.options.length&&finding.options.every(option=>typeof option.label==='string'&&typeof option.tradeoff==='string'&&validChoice({questionIndex:finding.questionIndex,option:option.id}))&&finding.recommendation&&finding.options.some(option=>option.id===finding.recommendation.option)&&typeof finding.recommendation.reason==='string';
}
function validReport(data,expectedOperation=operation){return data?.operation===expectedOperation&&(!base||data.taskId===decodeURIComponent(route[2]))&&data.report?.kind==='clinx-investigation'&&data.report.version===1&&typeof data.report.summary==='string'&&Array.isArray(data.report.findings)&&Array.isArray(data.input?.questions)&&data.report.findings.length===data.input.questions.length&&new Set(data.report.findings.map(finding=>finding.questionIndex)).size===data.report.findings.length&&sha(data.reportDigest)&&['current','changed','unavailable'].includes(data.current)&&Array.isArray(data.citations)&&data.report.findings.every(finding=>Number.isInteger(finding.questionIndex)&&finding.questionIndex>=0&&finding.questionIndex<data.input.questions.length&&['fact','decision','access','conflict','follow-up'].includes(finding.classification)&&typeof finding.answer==='string'&&typeof finding.impact==='string'&&Array.isArray(finding.citations)&&(finding.classification!=='fact'||finding.citations.length>=1)&&(finding.classification!=='conflict'||finding.citations.length>=2)&&(finding.classification!=='decision'||validDecision(finding)));}
function validReportNavigation(value){return value.getAll('operation').length===1&&validOperation(value.get('operation'))&&[...value.keys()].every(key=>['token','operation','reportDigest','follow'].includes(key))&&value.getAll('token').length<=1&&value.getAll('reportDigest').length<=1&&(!value.has('reportDigest')||sha(value.get('reportDigest')))&&value.getAll('follow').length<=1&&(!value.has('follow')||value.get('follow')==='1');}
function reportNavigationHash(){return '#'+new URLSearchParams({operation,...(selectedReportDigest===null?{}:{reportDigest:selectedReportDigest}),...(investigationReportFollow?{follow:'1'}:{})});}
function beginInvestigationReportFollow(id,origin){if(!validOperation(id)||!validInvestigationPrevious(origin))return;investigationReportFollow=true;investigationReportFollowId=id;investigationReportFollowOrigin={...origin};investigationReportFollowAttempt=null;history.replaceState(null,'',location.pathname+reportNavigationHash());}
function acceptsInvestigationReportFollowView(view){return !investigationReportFollow||investigationReportFollowId===null||!!view&&view.id===investigationReportFollowId&&canonical(view.origin)===canonical(investigationReportFollowOrigin);}
function currentInvestigationReportDelegation(){
 const view=investigationDelegationView;
 return investigationDelegationCanFollow(view)?view:null;
}
async function followInvestigationReport(view){
 if(!investigationReportFollow||!view||view!==currentInvestigationReportDelegation())return;
 if(investigationReportFollowId===null){investigationReportFollowId=view.id;investigationReportFollowOrigin={...view.origin};}
 if(!acceptsInvestigationReportFollowView(view))return;
 const next=view.latestReport;
 if(view.id!==investigationReportFollowId||!validInvestigationPrevious(next)||!loaded||(next.operation===operation&&next.reportDigest===loaded.reportDigest)||reading||writing||readFailed||draft||draftCorrupt)return;
 const generation=version,selected=operation,prior=loaded,key=generation+':'+view.id+':'+next.operation+':'+next.reportDigest;
 if(investigationReportFollowAttempt?.key===key)return;const attempt={key};investigationReportFollowAttempt=attempt;
 const current=()=>{const latest=currentInvestigationReportDelegation();return investigationReportFollow&&investigationReportFollowId===view.id&&investigationReportFollowAttempt===attempt&&version===generation&&operation===selected&&loaded===prior&&!writing&&!reading&&!readFailed&&!draft&&!draftCorrupt&&latest?.id===view.id&&canonical(latest.origin)===canonical(view.origin)&&latest.latestReport?.operation===next.operation&&latest.latestReport?.reportDigest===next.reportDigest;};
 try{
  const data=await api('/api/investigations/'+encodeURIComponent(next.operation),{},current);
  if(!current())return;
  if(!validReport(data,next.operation)||data.reportDigest!==next.reportDigest||canonical(data.input.selection)!==canonical(prior.input.selection)||canonical(data.input.questions)!==canonical(prior.input.questions))throw Error('Latest investigation report identity does not match');
  version++;operation=next.operation;selectedReportDigest=next.reportDigest;loaded=data;readFailed=false;decisionContinuation=null;setupStore();
  history.replaceState(null,'',location.pathname+reportNavigationHash());$('native-work').href=base+'/agent#operation='+encodeURIComponent(operation);render();
  notice(say('Updated to the latest investigation findings. Your business answers were not changed.','已自动显示最新查证结果，业务答案未改动。'));
 }catch{if(current())notice(say('The new report could not be read. Your current report is retained; use the results link to read it again.','新报告暂不可读，已保留当前内容，可通过查证结果入口重新读取。'),true);}
 finally{if(investigationReportFollowAttempt===attempt&&!current())investigationReportFollowAttempt=null;}
}
async function loadReport(){
 if(!validOperation(operation)||reading||writing)return;const request=++version,selected=operation,expectedReportDigest=selectedReportDigest;reading=true;readFailed=false;controls();notice(say('Reading this investigation result…','正在读取本次调查结果…'));
 try{const data=await api('/api/investigations/'+encodeURIComponent(selected));if(request!==version||operation!==selected||selectedReportDigest!==expectedReportDigest)return;if(!validReport(data))throw Error(say('A complete investigation result is not available. Read the original AI work or retry this read.','尚未取得完整调查结果，可查看原 AI 工作或重试读取。'));if(expectedReportDigest!==null&&data.reportDigest!==expectedReportDigest)throw Error(say('The returned report does not match the exact report selected in this link.','返回报告与此链接选定的准确报告摘要不一致。'));loaded=data;if(data.decisionIntentStatus||data.decisionIntentIssue)decisionContinuation=null;if(draft?.pending&&data.recordedDecisions?.state==='none'&&sameBasis(data)){draft.recoveryChecked=true;persist();}render();notice(savedDecisions()?say('Your previous choices are recorded. Continue without submitting them again.','此前明确选择已保存，可直接继续，无需重复提交。'):say('Investigation records read. Business choices and remaining system investigation are shown separately.','调查记录已读取，业务选择与系统仍需查证的内容已分开展示。'));}
 catch(error){if(request===version&&operation===selected){readFailed=true;notice(say('Could not read the investigation result. Your choices are retained; reading again will not resend AI work. ','调查结果暂不可读，选择仍保留；重试读取不会重新发送 AI 工作。 ')+error.message,true);}}
 finally{if(request===version){reading=false;controls();}}
}
async function saveDecisions(){
 if(writing||reading||blockedReason()||!decisions().length||savedDecisions())return;
 const record=draft;if(!record||!sameBasis(loaded))return;record.pending=true;record.recoveryChecked=false;if(!persist()){record.pending=false;controls();return;}
 const input={expectedReportDigest:record.reportDigest,expectedConfigDigest:record.configDigest,expectedContractDigest:record.contractDigest,choices:record.choices.map(choice=>({...choice}))};let confirmed=false;writing=true;controls();
 try{const result=await api('/api/investigations/'+encodeURIComponent(operation)+'/decisions',{method:'POST',body:JSON.stringify(input)});if(result.saved!==true||result.taskId!==loaded.taskId||canonical(result.decisions)!==canonical(input.choices))throw Error(say('The save receipt is not confirmed.','保存回执尚未确认。'));loaded.recordedDecisions={state:'recorded',choices:input.choices};confirmed=true;decisionContinuation=loaded.delegationEnabled===true||result.decisionContinuation!==undefined?readDecisionContinuation(result.decisionContinuation):null;if(store.clear())draft=null;render();notice(say('Your explicit choices are saved. AI findings and delivery acceptance remain separate.','已保存你的明确选择；AI 判断与交付验收仍分别核对。'));}
 catch(error){if(confirmed){notice(say('Your answers are saved. The next state could not be displayed; read the existing investigation without submitting again.','答案已保存，后续状态暂时无法展示。请读取现有查证，无需再次提交。'),true);}else notice(say('The save is unconfirmed. Your original choices and basis are retained. Inspect the saved result before retrying. ','本次保存尚未确认，已保留原选择和依据。请先核对保存结果，再决定重试。 ')+error.message,true);}
 finally{writing=false;controls();}
 if(confirmed){if(loaded?.delegationEnabled===true){await loadReport();return;}const next=continuation();if(next.href)try{location.assign(next.href);}catch{notice(say('Choices are saved. Use the preparation link to proceed.','选择已保存，可点击准备入口继续。'));}}
}
$('retry-read').onclick=loadReport;$('decision-recover').onclick=loadReport;$('save-decisions').onclick=saveDecisions;
async function readReportNavigation(){
 const next=new URLSearchParams(location.hash.slice(1)),selected=next.get('operation'),nextReportDigest=next.get('reportDigest');
 const valid=validReportNavigation(next)&&(!next.has('token')||next.get('token')===token);
 if(!valid||writing||draftCorrupt||(draft&&!persist())){history.replaceState(null,'',location.pathname+(validOperation(operation)?reportNavigationHash():''));notice(!valid?say('This report link is invalid. The current report and choices are retained.','报告链接无效，已保留当前报告和选择。'):writing?say('The choice save is still being checked. Stay on this report until its response is read.','正在核对选择保存，请先等待本次回执。'):say('Your current choices could not be retained. Keep this report open; no work was sent.','当前选择暂时无法保留，请保持本报告打开；未发送工作。'),true);return;}
 investigationReportFollow=next.get('follow')==='1';investigationReportFollowId=null;investigationReportFollowOrigin=null;investigationReportFollowAttempt=null;
 if(selected===operation&&nextReportDigest===selectedReportDigest){if(investigationReportFollow&&typeof readInvestigationDelegation==='function')void readInvestigationDelegation();return;}
 version++;operation=selected;selectedReportDigest=nextReportDigest;loaded=null;reading=false;readFailed=false;decisionContinuation=null;renderDecisionContinuation();setupStore();renderInvestigationDelegation(null);
 $('investigation-content').hidden=true;$('investigation-task-title').textContent='';$('native-work').href=base+'/agent#operation='+encodeURIComponent(operation);
 history.replaceState(null,'',location.pathname+reportNavigationHash());
 if(token)await loadReport();else notice(say('Connect this browser before reading the report.','请先连接当前浏览器，再读取报告。'),true);
}
if(typeof addEventListener==='function')addEventListener('hashchange',()=>{void readReportNavigation();});
const validNavigation=validReportNavigation(navigation);
history.replaceState(null,'',location.pathname+(validNavigation?reportNavigationHash():''));
if(validNavigation){$('native-work').href=base+'/agent#operation='+encodeURIComponent(operation);setupStore();if(token)void loadReport();else notice(say('Open the complete workbench URL first.','请先打开完整工作台地址。'),true);}else{operation=null;selectedReportDigest=null;$('retry-read').disabled=true;notice(say('Open an investigation from its original AI work. This link has an invalid report identity.','请从原 AI 工作打开调查结果，当前链接的报告身份无效。'),true);}
`;
const script = `${workbenchClientScript}
${sessionDraftScript}
${client}
${investigationDelegationScript}
refreshDelegationControls=investigationDelegationControls;
delegationContinuationGuard=investigationDelegationContinuationGuard;`;
export const investigationPolicy = `default-src 'none'; script-src 'sha256-${Buffer.from(sha256(script), 'hex').toString('base64')}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function investigationHtml(locale: 'en' | 'zh-CN'): string {
  const t = (en: string, cn: string) => (locale === 'zh-CN' ? cn : en);
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>clinx · ${t('Investigation results', '调查结果')}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f9;color:#253146;font:14px/1.65 system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:28px}a{color:#6250b5;text-decoration:none}h1{font-size:26px;margin:14px 0 6px}h2{font-size:18px;margin:24px 0 14px}h3{font-size:16px;margin:8px 0}p{white-space:pre-wrap;overflow-wrap:anywhere}.muted{color:#6b7484;font-size:12px}.investigation-header>p{max-width:700px}.investigation-overview{font-size:14px;font-weight:550;margin:12px 0}#investigation-read-details,#investigation-summary-details{font-size:12px;color:#687387;margin:8px 0}#investigation-read-details>summary,#investigation-summary-details>summary{cursor:pointer}#investigation-summary{white-space:pre-wrap}.investigation-card{background:white;border:1px solid #e0e4ed;border-radius:12px;padding:22px;margin:14px 0}.investigation-system-card{padding:16px 20px;margin:10px 0}.investigation-system-card h3{font-size:14px}.investigation-system-card h3,.investigation-system-card .system-next{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.investigation-system-card .system-next{font-size:13px;margin:8px 0}.investigation-system-card details{margin-top:10px}.classification{font-size:11px;color:#75629f}.recommendation{font-size:13px;padding:10px 12px;border-left:3px solid #b4a6db;background:#f8f6ff}.decision-options{display:grid;gap:10px;border:0;padding:0;margin:16px 0}.decision-options legend{font-size:12px;color:#687387;margin-bottom:8px}.decision-options label{display:flex;align-items:flex-start;gap:12px;border:1px solid #e0e4ed;border-radius:9px;padding:14px;cursor:pointer}.decision-options label:has(input:checked){border-color:#8a75c8;background:#faf8ff}.decision-options input{margin-top:5px;accent-color:#6a54b8}.decision-options .business-input-label{display:block;padding:0;border:0;cursor:default}.business-input-label input{display:block;width:min(100%,360px);margin-top:8px;padding:10px 12px;border:1px solid #cfd5df;border-radius:7px;font:inherit;color:inherit;background:white}.business-input-label input:disabled{background:#f6f7f9;color:#6b7484}.business-input-error{margin:0;color:#a04635;font-size:12px}.decision-options span{min-width:0}.decision-options strong,.decision-options small{display:block;white-space:pre-wrap;overflow-wrap:anywhere}.decision-options small{font-size:12px;color:#6b7484;margin-top:4px}.evidence-gap{padding:9px 12px;background:#fff9ec;border:1px solid #f1e2bd;border-radius:7px;font-size:12px;color:#896122}.investigation-card details{font-size:12px;margin-top:16px;color:#687387}.investigation-card summary{cursor:pointer}.investigation-actions{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:20px 0}button,.primary-link{font:inherit;padding:10px 16px;border-radius:7px;border:1px solid #d5d9e3;background:white;cursor:pointer}button:disabled{opacity:.5;cursor:default}#save-decisions:enabled,#continue-investigation.primary-link,#saved-continue.primary-link,#continue.primary-link{color:white;background:#6a54b8;border-color:#6a54b8}#basis-status,#investigation-status,#decision-note{font-size:12px;color:#6b7484}.error{color:#a04635!important}#saved-choice-record{border:1px solid #d2e4db;background:#f6faf7;padding:16px;border-radius:10px}#investigation-previous{margin:18px 0;font-size:12px;color:#687387}#investigation-previous>summary{cursor:pointer}#investigation-previous-detail p{overflow-wrap:anywhere}#investigation-other-section>summary{cursor:pointer;font-size:13px;color:#687387}#attention-empty{font-size:13px;color:#687387}[hidden]{display:none!important}:focus-visible{outline:3px solid #9b88d4;outline-offset:3px}@media(max-width:650px){main{padding:18px}.investigation-card{padding:17px}h1{font-size:22px}.investigation-actions{gap:10px}}
</style><body><main><a id="back">${t('Decide later · back to task', '暂不决定，返回任务')}</a><header class="investigation-header"><p id="investigation-task-title" class="muted"></p><h1>${t('Investigation results', '调查结果')}</h1><p class="muted">${t('Confirm business choices when needed. Remaining engineering investigation is shown separately; you do not need to fill it in.', '按需确认业务选择；剩余工程查证单独列出，不需要你逐项填写。')}</p></header><p id="investigation-status" role="status" aria-live="polite"></p><div class="investigation-actions"><button id="retry-read" type="button">${t('Read result again', '重新读取结果')}</button><a id="native-work">${t('Original AI work', '查看原 AI 工作')}</a></div><section id="investigation-content" hidden><p id="investigation-overview" class="investigation-overview"></p><p id="basis-status"></p><details id="investigation-read-details" hidden><summary>${t('Read details', '读取详情')}</summary><p id="investigation-read-issue"></p></details><details id="investigation-summary-details"><summary>${t('Investigation summary', '调查摘要')}</summary><p id="investigation-summary"></p></details><h2 id="attention-heading"></h2><p id="attention-empty">${t('No business choice was proposed in this report.', '本次报告未提出需要你选择的业务事项。')}</p><div id="investigation-attention"></div><section id="saved-choice-record" hidden></section><p id="decision-note" role="status"></p><p id="decision-continuation" role="status" aria-live="polite" hidden></p><div class="investigation-actions"><button id="save-decisions" type="button" hidden>${t('Confirm choices', '确认选择')}</button><button id="decision-recover" type="button" hidden>${t('Check saved choices', '核对保存结果')}</button></div>${investigationDelegationHtml(locale)}<details class="muted"><summary>${t('Manual continuation (advanced)', '手工续接（高级）')}</summary><p>${t('Use the existing preparation link when a different session or broader work is needed.', '需要选择其他会话或推进不同范围工作时，使用原有准备入口。')}</p><p id="continuation-note" class="muted" hidden></p><div class="investigation-actions"><a id="continue-investigation" hidden>${t('Prepare further investigation', '准备继续调查')}</a><a id="saved-continue" hidden>${t('Prepare next work', '准备下一步')}</a><a id="continue" hidden>${t('Prepare next work', '准备下一步')}</a></div></details><section id="investigation-system-section" hidden><h2 id="investigation-system-heading"></h2><p class="muted">${t('The system still needs to check these items. This list does not mean work is running or that you need to answer each item.', '这些内容仍需系统查证；列出不代表正在执行，也不需要你逐项回答。')}</p><p id="investigation-system-read-status" class="muted" hidden></p><div id="investigation-system"></div></section><details id="investigation-previous"><summary id="investigation-previous-heading"></summary><div id="investigation-previous-detail"></div></details><details id="investigation-other-section" hidden><summary id="investigation-other-heading"></summary><div id="investigation-other"></div></details><p class="muted">${t('AI classifications, matching file bytes and saved choices do not establish business truth, acceptance or release authorization.', 'AI 分类、文件字节匹配和已保存选择均不代表业务事实已证实、验收通过或获得发布授权。')}</p></section></main><script>${script}</script></body></html>`;
}
