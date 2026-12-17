export type CandidateUiReference = { id: string; digest: string };

export type CandidateUiOrigin = {
  kind: 'candidate';
  id: string;
  digest: string;
  component: string;
  observation?: CandidateUiReference;
};

export type CandidateUiEntry =
  | { id: string; title: string; kind: 'web' | 'download'; url: string }
  | { id: string; title: string; kind: 'device'; locator: string };

export type CandidateUiComponent = {
  id: string;
  title: string;
  scope: string;
  entries: CandidateUiEntry[];
  runtime: {
    relation: 'recorded-match' | 'mismatch' | 'unknown';
    freshness: 'within-window' | 'expired' | 'unknown';
    observedAt?: string;
    expiresAt?: string;
    reason?: string;
    reference?: CandidateUiReference;
  };
  feedback?: { origin: CandidateUiOrigin; work?: CandidateUiReference };
  details?: unknown;
};

export type CandidateUiRecord = {
  reference: CandidateUiReference;
  title: string;
  summary?: string;
  components: CandidateUiComponent[];
  details?: unknown;
  issues?: string[];
};

export type CandidateUiHistory = {
  reference: CandidateUiReference;
  title: string;
  createdAt: string;
  producer: { kind: 'work' | 'native-goal' } | { kind: 'external'; identity: string };
  components: string[];
  originalIntegrity: 'not-checked';
};

export type CandidateUiProjection = {
  selection: {
    kind: 'explicit' | 'delivery' | 'none';
    candidate?: CandidateUiReference;
    issue?: string;
  };
  records: CandidateUiRecord[];
  history?: CandidateUiHistory[];
  issues: string[];
  truncated: boolean;
};

// This script renders the server's exact selection. It does not choose a recent
// manifest, infer a running version, fetch an entry, or turn checks into acceptance.
export const candidatesScript = String.raw`
let candidateResultsView=null,candidateHistorySelectionKey=null,candidateRuntimeTimer=null;
function candidateUiReference(value){return value&&typeof value==='object'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.id||'')&&/^[a-f0-9]{64}$/.test(value.digest||'');}
function candidateUiSame(left,right){return candidateUiReference(left)&&candidateUiReference(right)&&left.id===right.id&&left.digest===right.digest;}
function candidateUiEntry(value){if(typeof value!=='string'||!/^https?:\/\//i.test(value)||/[\s\u0000-\u001f\u007f\\]/.test(value))return null;try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}}
function candidateUiText(value){return typeof value==='string'?value:'';}
function candidateUiDetails(parent,label,value){if(value===undefined)return;const box=node('details',undefined,'candidate-details');box.append(node('summary',label));let text;try{text=typeof value==='string'?value:JSON.stringify(value,null,2);}catch{text=t('Details could not be read.','详情暂不可读。');}box.append(node('pre',String(text).slice(0,65536)));parent.append(box);}
function candidateUiSelectionKey(){return JSON.stringify([selection.candidate||'',selection.candidateDigest||'',selection.observation||'',selection.observationDigest||'',selection.work||'',selection.delivery||'']);}
function clearCandidateResults(){if(candidateRuntimeTimer!==null){clearTimeout(candidateRuntimeTimer);candidateRuntimeTimer=null;}if(typeof parkResultIssueEditor==='function')parkResultIssueEditor();candidateResultsView=null;const section=$('candidate-results');if(!section)return;section.hidden=true;for(const id of ['candidate-selected','candidate-history-list','candidate-issues'])$(id).replaceChildren();}
function candidateUiActive(view,element){return candidateResultsView===view&&currentResults===view.data&&element.isConnected&&candidateUiSelectionKey()===view.selectionKey;}
function candidateUiFeedback(record,component){const origin=component.feedback?.origin,observed=component.runtime?.reference;if(!origin||origin.kind!=='candidate'||origin.id!==record.reference.id||origin.digest!==record.reference.digest||origin.component!==component.id)return null;if(origin.observation!==undefined&&!candidateUiSame(origin.observation,observed))return null;if(observed!==undefined&&!candidateUiSame(origin.observation,observed))return null;return origin;}
function candidateUiTime(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value))return NaN;return Date.parse(value);}
function candidateUiNow(view){const wall=Date.now(),mono=globalThis.performance?.now?.()??wall;if(!Number.isFinite(wall)||!Number.isFinite(mono)||wall<view.wallAt||mono<view.monoAt)view.clockInvalid=true;if(view.clockInvalid)return NaN;view.elapsed=Math.max(view.elapsed,wall-view.wallAt,mono-view.monoAt);view.now=Math.max(view.now,wall,view.serverAt+view.elapsed);return view.now;}
function candidateUiRuntimeState(view,component){const runtime=component.runtime||{},coverage=component.details?.coverage,covered=['captured-bytes','reported-identity','mixed'].includes(coverage),observed=candidateUiTime(runtime.observedAt),expires=candidateUiTime(runtime.expiresAt),now=candidateUiNow(view);let freshness=['within-window','expired','unknown'].includes(runtime.freshness)?runtime.freshness:'unknown';if(freshness==='within-window'){const valid=Number.isFinite(observed)&&Number.isFinite(expires)&&Number.isFinite(view.serverAt)&&Number.isFinite(now)&&expires>observed&&expires-observed<=300000&&observed<=view.serverAt;freshness=!valid?'unknown':now>=expires?'expired':'within-window';}const relation=freshness==='within-window'&&['recorded-match','mismatch'].includes(runtime.relation)&&!(runtime.relation==='recorded-match'&&!covered)?runtime.relation:'unknown';return {relation,freshness,remaining:freshness==='within-window'?expires-now:null};}
function candidateUiRefreshRuntime(){if(candidateRuntimeTimer!==null){clearTimeout(candidateRuntimeTimer);candidateRuntimeTimer=null;}const view=candidateResultsView;if(!view||currentResults!==view.data||candidateUiSelectionKey()!==view.selectionKey)return;let remaining=Infinity;for(const row of view.runtimeViews){if(!row.box.isConnected)continue;const state=candidateUiRuntimeState(view,row.component);row.update(state);if(state.remaining!==null)remaining=Math.min(remaining,state.remaining);}if(Number.isFinite(remaining))candidateRuntimeTimer=setTimeout(candidateUiRefreshRuntime,Math.max(1,remaining));}
if(typeof document!=='undefined')document.addEventListener?.('visibilitychange',candidateUiRefreshRuntime);
globalThis.addEventListener?.('pageshow',candidateUiRefreshRuntime);
globalThis.addEventListener?.('focus',candidateUiRefreshRuntime);
function candidateUiRuntime(view,component,parent){const runtime=component.runtime||{},coverage=component.details?.coverage,box=node('div',undefined,'candidate-runtime'),title=node('strong'),notice=node('small');const matched=coverage==='captured-bytes'?t('Recorded files match','记录的文件一致'):coverage==='reported-identity'?t('Recorded version matches','记录的版本一致'):t('Recorded files and version match','记录的文件与版本一致');box.append(title);const date=typeof runtime.observedAt==='string'?new Date(runtime.observedAt):null;if(date&&!Number.isNaN(date.getTime()))box.append(node('small',t('Observed: ','观察于：')+date.toLocaleString(zh?'zh-CN':'en')));box.append(notice);const boundary=t('This compares the archived response files or reported version identifiers. It does not confirm which files a browser actually loaded, current entry availability, or business acceptance.','这里只比较已归档响应文件或记录的版本标识，尚未确认浏览器实际加载了哪些文件、入口当前是否可用，以及业务效果是否符合预期。');candidateUiDetails(box,t('Why this status','核对依据'),[candidateUiText(runtime.reason),boundary].filter(Boolean).join('\n\n'));const update=state=>{box.dataset.state=state.relation;title.textContent=state.relation==='recorded-match'?matched:state.relation==='mismatch'?t('The recorded result differs from this version','记录结果与这份成果不同'):t('Running version has not been confirmed','尚未核对运行版本');notice.hidden=state.freshness==='within-window';notice.textContent=state.freshness==='expired'?t('This observation has expired; the current situation needs checking.','观察记录已过期，当前情况待核对。'):state.freshness==='unknown'?t('Observation time is unconfirmed.','观察时间未确认。'):'';};view.runtimeViews.push({box,component,update});update(candidateUiRuntimeState(view,component));parent.append(box);}
function candidateUiComponent(view,record,component,parent){const card=node('article',undefined,'candidate-component');card.dataset.component=component.id;card.append(node('h3',candidateUiText(component.title)||component.id),node('p',candidateUiText(component.scope)||t('The available experience scope has not been described.','尚未说明可体验的范围。'),'candidate-scope'));const actions=node('div',undefined,'candidate-actions');let entries=0;for(const entry of Array.isArray(component.entries)?component.entries.slice(0,16):[]){if(entry?.kind==='device'&&candidateUiText(entry.locator)){const device=node('div',undefined,'candidate-device');device.append(node('strong',candidateUiText(entry.title)||t('On-device experience','设备体验')),node('p',entry.locator));card.append(device);entries++;continue;}if(!['web','download'].includes(entry?.kind))continue;const url=candidateUiEntry(entry.url);if(!url)continue;const action=node('a',entry.kind==='download'?t('Download to install','下载安装'):t('Open experience','打开体验'),'candidate-open');action.href=url;action.target='_blank';action.rel='noopener noreferrer';action.title=candidateUiText(entry.title)||url;action.append(node('span',candidateUiText(entry.title),'candidate-entry-label'));action.onclick=event=>{if(!candidateUiActive(view,card)){event.preventDefault();return false;}return true;};actions.append(action);entries++;}if(!entries)card.append(node('p',t('An experience entry has not been recorded for this part yet.','这部分尚未记录体验入口。'),'candidate-no-entry'));const origin=candidateUiFeedback(record,component);if(view.data.capabilities?.allowFeedback&&origin){const feedback=node('button',t('Request changes','提出修改'),'candidate-feedback');feedback.type='button';feedback.onclick=()=>{if(!candidateUiActive(view,card))return;return startResultIssue(origin,record.title+' · '+(component.title||component.id),card);};actions.append(feedback);}card.append(actions);candidateUiRuntime(view,component,card);candidateUiDetails(card,t('Version and original records','版本与原始记录'),component.details);parent.append(card);}
function candidateUiSelect(view,record,button){if(!candidateUiActive(view,button)||!candidateUiReference(record.reference))return;selection={...selection,candidate:record.reference.id,candidateDigest:record.reference.digest};for(const key of ['observation','observationDigest','execution','receipt','receiptDigest','claim'])delete selection[key];remember();loadResults();}
function candidateUiRecord(view,record,parent,issues){const selected=node('div',undefined,'candidate-bundle');selected.dataset.candidate=record.reference.id;selected.append(node('h2',candidateUiText(record.title)||t('Selected result','所选成果')));if(candidateUiText(record.summary))selected.append(node('p',record.summary,'candidate-summary'));const components=Array.isArray(record.components)?record.components:[],ids=components.map(component=>component?.id),validComponents=components.length>0&&components.length<=16&&ids.every(id=>typeof id==='string'&&id.length>0)&&new Set(ids).size===ids.length;if(validComponents){const grid=node('div',undefined,'candidate-components');for(const component of components)candidateUiComponent(view,record,component,grid);selected.append(grid);}else selected.append(node('p',t('The parts of this result could not be confirmed. Its original details remain available.','无法核对这份成果包含的各端，仍可查看原始详情。'),'candidate-notice'));candidateUiDetails(selected,t('Result identity and original records','成果身份与原始记录'),{reference:record.reference,...(record.details===undefined?{}:{details:record.details})});for(const issue of Array.isArray(record.issues)?record.issues:[])if(candidateUiText(issue))issues.append(node('p',issue));parent.append(selected);}
function renderCandidateResults(data){clearCandidateResults();const projection=data?.candidates;if(!projection)return;const section=$('candidate-results'),selected=$('candidate-selected'),issues=$('candidate-issues'),history=$('candidate-history-list'),records=Array.isArray(projection.records)?projection.records.slice(0,8):[],choice=projection.selection,view={data,selectionKey:candidateUiSelectionKey(),serverAt:candidateUiTime(data.generatedAt),wallAt:Date.now(),monoAt:globalThis.performance?.now?.()??Date.now(),elapsed:0,now:-Infinity,runtimeViews:[]};candidateResultsView=view;section.hidden=false;$('candidate-history').hidden=!records.length;$('candidate-issues-details').hidden=true;const selectedReference=choice?.candidate,explicit=selection.candidate?{id:selection.candidate,digest:selection.candidateDigest}:null,matches=candidateUiReference(selectedReference)?records.filter(record=>candidateUiSame(record?.reference,selectedReference)):[],validChoice=['explicit','delivery'].includes(choice?.kind)&&matches.length===1&&(!explicit||candidateUiSame(explicit,selectedReference)),record=validChoice?matches[0]:null,deliveredSet=choice?.kind==='delivery'&&!selectedReference&&!explicit&&records.length>0&&records.every(item=>candidateUiReference(item?.reference))&&new Set(records.map(item=>item.reference.id)).size===records.length,displayed=record?[record]:deliveredSet?records:[];view.displayed=displayed;
 if(displayed.length){for(const item of displayed)candidateUiRecord(view,item,selected,issues);}else selected.append(node('h2',t('Results to experience','可体验成果')),node('p',candidateUiText(choice?.issue)||(selectedReference||explicit?t('The selected result could not be confirmed. A different result was not substituted.','暂时无法核对所选成果，未自动改看其他版本。'):(projection.history?.length?t('Choose a saved result below to inspect its contents and experience entries.','选择下方已有成果，查看内容和体验入口。'):t('No exact result has been selected yet. Choose a recorded result below when available.','尚未指定可体验成果；有已有成果时，可在下方选择。'))),'candidate-notice'));
 const navigation=Array.isArray(projection.history)?projection.history.slice(0,32):[],choices=[...records,...navigation],seen=new Set();for(const item of choices){if(!candidateUiReference(item?.reference))continue;const key=item.reference.id+':'+item.reference.digest;if(seen.has(key))continue;seen.add(key);const button=node('button',candidateUiText(item.title)||t('Recorded result','已记录成果'),'candidate-history-choice');button.type='button';if(item.originalIntegrity==='not-checked'){const date=new Date(item.createdAt),labels=[Array.isArray(item.components)?item.components.filter(value=>typeof value==='string').join(' · '):'',!Number.isNaN(date.getTime())?date.toLocaleString(zh?'zh-CN':'en'):'',item.producer?.kind==='external'?t('External result','外部登记成果')+(candidateUiText(item.producer.identity)?' · '+item.producer.identity:''):t('Recorded AI work','已记录的 AI 工作')].filter(Boolean);button.append(node('small',labels.join(' · '),'candidate-history-meta'));}const chosen=!!record&&candidateUiSame(item.reference,record.reference);button.setAttribute('aria-pressed',String(chosen));button.disabled=chosen;button.onclick=()=>candidateUiSelect(view,item,button);history.append(button);}$('candidate-history').hidden=deliveredSet||!history.children.length||history.children.length===1&&!!record;$('candidate-history-title').textContent=record||deliveredSet?t('Other saved results','查看其他已保存成果'):t('Saved results — choose one to inspect','已有成果，选择查看');$('candidate-history-note').hidden=!navigation.length;if(candidateHistorySelectionKey!==view.selectionKey){$('candidate-history').open=!record&&!deliveredSet;candidateHistorySelectionKey=view.selectionKey;}for(const issue of Array.isArray(projection.issues)?projection.issues:[])if(candidateUiText(issue))issues.append(node('p',issue));if(projection.truncated)issues.append(node('p',t('Only part of the result history is listed.','这里只列出部分成果历史。')));$('candidate-issues-details').hidden=!issues.children.length;candidateUiRefreshRuntime();
}
`;

export function candidatesHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="candidate-results" class="result-panel candidate-results" hidden aria-label="${t('Experience the result', '体验成果')}"><span class="eyebrow">${t('EXPERIENCE THE RESULT', '先看实际效果')}</span><div id="candidate-selected"></div><details id="candidate-history" class="candidate-history" hidden><summary id="candidate-history-title">${t('Other saved results', '查看其他已保存成果')}</summary><p id="candidate-history-note" class="candidate-history-note" hidden>${t('Saved declarations only. Opening a result checks its original artifacts; listing does not establish runtime or acceptance.', '这里展示已保存的成果声明。打开时再核对原始产物；列出记录不代表已运行或通过验收。')}</p><div id="candidate-history-list"></div></details><details id="candidate-issues-details" class="candidate-details" hidden><summary>${t('Unavailable records', '不可用记录说明')}</summary><div id="candidate-issues"></div></details></section>`;
}

export const candidatesCss = `.candidate-results{border-top:3px solid #6652b2}.candidate-results h2{margin-top:6px}.candidate-bundle+.candidate-bundle{border-top:1px solid #e5e7ef;margin-top:24px;padding-top:20px}.candidate-summary,.candidate-scope{white-space:pre-wrap;overflow-wrap:anywhere}.candidate-summary{font-size:15px}.candidate-components{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:18px}.candidate-component{min-width:0;border:1px solid #e1e4ed;border-radius:10px;padding:18px}.candidate-runtime{padding:10px 12px;background:#f5f6fa;border-radius:7px;font-size:12px;margin:12px 0}.candidate-runtime strong,.candidate-runtime small{display:block}.candidate-runtime[data-state=mismatch]{background:#fff2e7;color:#805521}.candidate-runtime[data-state=recorded-match]{background:#f0f5f3;color:#355d4b}.candidate-runtime p{margin-bottom:0;white-space:pre-wrap;overflow-wrap:anywhere}.candidate-actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:14px}.candidate-open{display:inline-block;border-radius:7px;background:#6652b2;color:#fff;padding:9px 13px;text-decoration:none}.candidate-entry-label{display:block;font-size:11px;opacity:.85}.candidate-entry-label:empty{display:none}.candidate-feedback{font-size:13px}.candidate-details{font-size:12px;margin-top:14px}.candidate-history{margin-top:20px;border-top:1px solid #e5e7ef;padding-top:14px}.candidate-history-choice{display:block;text-align:left;margin-top:8px;width:100%}.candidate-history-meta{display:block;font-size:12px;font-weight:400;color:#697086;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:5px}.candidate-history-note{font-size:13px;color:#697086}.candidate-history-choice[aria-pressed=true]{border-color:#b4a5db;background:#f5f1ff}.candidate-notice,.candidate-no-entry{color:#697086;font-size:13px}.candidate-device{background:#f7f8fb;border-radius:7px;padding:10px 12px;overflow-wrap:anywhere}.candidate-device p{white-space:pre-wrap}@media(max-width:760px){.candidate-components{grid-template-columns:1fr}.candidate-component{padding:14px}.candidate-actions{align-items:stretch;flex-direction:column}.candidate-open{text-align:center}}`;
