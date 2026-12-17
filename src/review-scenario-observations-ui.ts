import { workbenchClientScript } from './review-workbench-client.js';
import { observationAssessmentScript } from './observation-assessment.js';
import { sha256 } from './files.js';

const script = String.raw`${workbenchClientScript}
${observationAssessmentScript}
const $=id=>document.getElementById(id),zh=document.documentElement.lang==='zh-CN',say=(en,cn)=>zh?cn:en;
const parts=location.pathname.split('/'),base=parts[1]==='tasks'&&parts.length===4?'/tasks/'+parts[2]:'';
let token=new URLSearchParams(location.hash.slice(1)).get('token');try{token ||= sessionStorage.getItem('clinx-review-token');if(token)sessionStorage.setItem('clinx-review-token',token);}catch{}
history.replaceState(null,'',location.pathname);$('back').href=base+'/';$('edit').href=base+'/scenarios';$('observations').href=base+'/observations';
let data,request=0;
const surfaceLabel=value=>say(({web:'Web',service:'Service / events','dynamic-client':'Dynamic client',ios:'iOS',android:'Android'})[value]||value,({web:'Web',service:'服务端 / 事件','dynamic-client':'动态客户端',ios:'iOS',android:'Android'})[value]||value);
const outcome=value=>say('Observer assertion: '+value,({pass:'观察者记录为通过',fail:'观察者记录为失败',inconclusive:'观察者记录为不确定'})[value]||value);
function node(tag,text){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;}
function line(parent,label,value){const p=node('p'),b=node('strong',label+': ');p.append(b,document.createTextNode(value));parent.append(p);}
function link(text,href){const a=node('a',text);a.href=href;return a;}
const targetField=field=>say(({identity:'Target identity',revision:'Revision',environment:'Environment',dataIdentity:'Data identity'})[field]||field,({identity:'目标身份',revision:'版本',environment:'环境',dataIdentity:'数据身份'})[field]||field);
function targetComparison(parent,comparison){
 if(!comparison)return;
 const states={'same-recorded-values':say('Same recorded target values — not verified','目标记录值相同——尚未验证'),'different-recorded-values':say('Target records differ — review before reuse','目标记录值不同——复用前需核对'),incomplete:say('Target comparison incomplete','目标比较信息不全')};
 const title=node('p',states[comparison.state]);title.className=comparison.state==='same-recorded-values'?'note':'attention';parent.append(title);
 const differences=comparison.fields.filter(f=>f.state==='different'),missing=comparison.fields.filter(f=>f.state==='missing-declaration'||f.state==='missing-observation');
 if(differences.length)line(parent,say('Different fields','存在差异'),differences.map(f=>targetField(f.field)).join(' · '));
 if(missing.length)line(parent,say('Incomplete fields','信息缺失'),missing.map(f=>targetField(f.field)).join(' · '));
 const detail=node('details');detail.append(node('summary',say('Compare current declaration with this observation','对比当前声明与此观察')));
 for(const f of comparison.fields){const block=node('div');block.append(node('strong',targetField(f.field)));line(block,say('Current declaration','当前声明'),f.declared??say('Not declared','未声明'));line(block,say('Observation record','观察记录'),f.observed??say('Not recorded','未记录'));detail.append(block);}
 detail.append(node('p',say('Literal metadata comparison only. Same values do not verify the deployed version, environment, data, scenario behavior or archived evidence.','仅比较元数据文字；值相同不证明实际部署版本、环境、数据、场景行为或归档证据有效。')));parent.append(detail);
}
function records(parent,ids,comparisons=[]){
 for(const id of ids){const record=data.index.records.find(r=>r.id===id);if(!record)continue;const o=record.observation,item=node('li');
 item.append(link(o.summary,base+'/observations#observation='+encodeURIComponent(id)));line(item,say('Saved result','记录结果'),outcome(o.outcome)+' · '+o.observedAt);
 targetComparison(item,comparisons.find(c=>c.observationId===id));
 for(const [label,value]of observationAssessmentRows(o.assessment,zh?'zh-CN':'en').slice(0,2))line(item,label,value);
 const detail=node('details');detail.append(node('summary',say('Recorded target and identity','记录中的目标及标识')));
 line(detail,say('Observation UUID','观察 UUID'),id);line(detail,say('Recorded scenario','记录的场景'),o.scenario||say('Not specified','未指定'));
 for(const [key,en,cn] of [['identity','Actual target','实际目标'],['revision','Actual revision','实际版本'],['environment','Observed environment','观察环境'],['dataIdentity','Observed data identity','观察数据身份']])line(detail,say(en,cn),o.target[key]||say('Not recorded','未记录'));
 line(detail,say('Recorded conditions','记录的条件'),o.obligations.join(' · '));item.append(detail);parent.append(item);
 }
}
function render(){
 $('groups').replaceChildren();$('unassigned').replaceChildren();$('former').replaceChildren();if(!data)return;
 const selected=$('surface').value,groups=data.groups.filter(g=>!selected||g.scenario.surfaces.includes(selected));
 $('summary').textContent=say('Displayed scenarios: ','显示场景：')+groups.length+say(' · No explicit observation in this index: ',' · 当前索引未见明确关联观察：')+groups.filter(g=>!g.linked.length).length+say(' · No declared target: ',' · 未声明目标：')+groups.filter(g=>!g.scenario.target).length;
 if(!groups.length)$('groups').append(node('p',say('No scenario declarations match this view. This does not establish that no work is needed.','当前视图没有匹配的场景声明，不代表无需验证。')));
 for(const g of groups){const s=g.scenario,card=node('article');card.append(node('h2',s.title));line(card,say('Declared surfaces','声明涉及端'),s.surfaces.map(surfaceLabel).join(' · '));
 line(card,say('Recorded associations','记录中的明确关联'),String(g.linked.length)+say(' · applicability not checked',' · 尚未核对适用性'));
 if(!g.linked.length)card.append(node('p',say('No explicitly associated observation in the listed metadata. The index may be incomplete; this is not a statement that the scenario never ran.','已列出的元数据中没有明确关联观察。索引可能不完整，这不表示场景从未执行。')));
 const declared=node('details');declared.append(node('summary',say('Saved scenario declaration','已保存的场景声明')));line(declared,say('Scenario ID','场景 ID'),s.id);line(declared,say('Entry','入口'),s.entry);
 line(declared,say('Declared target','声明目标'),s.target?[s.target.identity,s.target.revision,s.target.environment,s.target.dataIdentity].join(' · '):say('Not declared — readiness gap','未声明——存在就绪缺口'));
 for(const [key,en,cn] of [['steps','Steps','步骤'],['expected','Expected','预期结果']]){declared.append(node('strong',say(en,cn)));const list=node('ol');for(const value of s[key])list.append(node('li',value));declared.append(list);}
 line(declared,say('Condition IDs','条件 ID'),s.obligations.join(' · ')||say('No mapped conditions','未关联条件'));card.append(declared);
 const linked=node('ul');records(linked,g.linked,g.targetComparisons);card.append(linked);
 if(g.candidates.length){const candidates=node('details');candidates.append(node('summary',say('Unassigned candidates sharing conditions: ','仅条件重叠的未归类候选：')+g.candidates.length),node('p',say('These records name no scenario. They may refer to other paths and are not counted as explicit associations.','这些记录未指定场景，可能来自其他路径，不计入明确关联。')));const list=node('ul');records(list,g.candidates);candidates.append(list);card.append(candidates);}
 card.append(link(say('Inspect related project checks','查看相关工程检查'),base+'/execution#scenario='+encodeURIComponent(s.id)),node('p'));
 card.append(link(say('Continue work on this scenario','围绕此场景继续'),base+'/work#scenario='+encodeURIComponent(s.id)),node('p'));card.append(link(say('Record an actual observation for this scenario','记录此场景的实际观察'),base+'/attachment#scenario='+encodeURIComponent(s.id)));$('groups').append(card);
 }
 records($('unassigned'),data.unassigned);records($('former'),data.formerScenarios);
 $('unassigned-count').textContent=String(data.unassigned.length);$('former-count').textContent=String(data.formerScenarios.length);
 $('issues').replaceChildren();for(const issue of data.index.issues)line($('issues'),say('Index issue','索引问题'),issue.path+' · '+issue.error);
 if(data.index.truncated)$('issues').append(node('p',say('Index truncated. Counts cover listed metadata only. Inspect known UUIDs on the observation page.','索引已截断，计数仅涵盖已列出元数据；可在观察页核对已知 UUID。')));
}
async function load(){
 const sequence=++request;data=undefined;render();$('summary').textContent='';$('task-title').textContent='';$('issues').replaceChildren();$('unassigned-count').textContent='';$('former-count').textContent='';$('message').textContent=say('Reading declarations and bounded observation metadata…','正在读取场景声明与有界观察元数据…');
 try{const r=await fetch(base+'/api/scenario-observations',{headers:{Authorization:'Bearer '+(token||'')}});const value=await r.json();if(sequence!==request)return;if(!r.ok)throw new Error(value.error||r.statusText);data=value;$('task-title').textContent=data.task.title;render();$('message').textContent=say('Read-only metadata view. Inspect individual records for archived bytes and current local binding. Nothing was executed or accepted.','只读元数据视图。需逐条核对归档字节及当前本地绑定；未执行目标或作出验收决定。');}
 catch(error){if(sequence===request){data=undefined;render();$('message').textContent=error.message;}}
}
$('reload').onclick=load;$('surface').onchange=render;
if(token)load();else $('message').textContent=say('Open the complete local review URL first.','请先打开完整本地审阅地址。');
`;

export const scenarioObservationsPolicy = `default-src 'none'; script-src 'sha256-${Buffer.from(sha256(script), 'hex').toString('base64')}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function scenarioObservationsHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t('clinx scenario observations', 'clinx 场景与观察')}</title><style>*{box-sizing:border-box}body{margin:0;background:#f3f6f5;color:#17303a;font:16px/1.7 system-ui,sans-serif}main{max-width:1200px;margin:auto;padding:24px}nav{display:flex;gap:20px;flex-wrap:wrap}a{color:#006d61}h1{font-size:28px}h2{font-size:21px}p,h2,li,summary{overflow-wrap:anywhere}button,select{font:inherit;padding:10px;border:1px solid #819ca3;border-radius:6px;background:white;max-width:100%}button,summary{cursor:pointer}#groups{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;margin:24px 0}article,section{background:white;border:1px solid #cddddd;padding:20px;border-radius:12px;min-width:0}section{margin:20px 0}details{margin:14px 0}li{margin-bottom:18px}ul,ol{padding-left:24px}#message{border-left:4px solid #007667;background:white;padding:12px}#issues{color:#932919}.attention{color:#825100;font-weight:600}.note{color:#526970}@media(max-width:700px){main{padding:16px}#groups{grid-template-columns:1fr}article,section{padding:16px}}</style><body><main><nav><a id="back" href="/">${t('Task overview', '任务概览')}</a><a id="edit" href="/scenarios">${t('Edit scenario declarations', '编辑场景声明')}</a><a id="observations" href="/observations">${t('Inspect observations', '核对观察记录')}</a></nav><h1>${t('Connect scenarios to actual observations', '将场景与实际观察连起来')}</h1><p id="task-title"></p><p class="note">${t('Grouping follows recorded scenario IDs, not semantic or version equivalence. Reused IDs and old records require review. Counts are not test coverage, platform readiness or acceptance; pass and fail assertions remain visible together.', '仅按记录中的场景 ID 归组，不证明语义或版本一致；复用 ID 和旧记录需要核对。数量不代表测试覆盖、平台就绪或验收，通过与失败陈述均保留。')}</p><p id="message" role="status" aria-live="polite"></p><button id="reload">${t('Reload metadata', '重新读取元数据')}</button><label for="surface">${t('Filter declared surface', '按声明端筛选')}</label><select id="surface"><option value="">${t('All surfaces', '全部端')}</option><option value="web">Web</option><option value="service">${t('Service / events', '服务端 / 事件')}</option><option value="dynamic-client">${t('Dynamic client', '动态客户端')}</option><option value="ios">iOS</option><option value="android">Android</option></select><p id="summary"></p><div id="issues"></div><div id="groups"></div><section><h2>${t('Unassigned observations — task-wide', '未指定场景的观察——任务范围')} (<span id="unassigned-count"></span>)</h2><p>${t('Condition overlap only offers candidates. Existing records are not relabeled.', '条件重叠仅提供候选线索，不重标已有记录。')}</p><ul id="unassigned"></ul></section><section><h2>${t('Observations naming absent scenarios — task-wide', '引用当前已不存在场景的观察——任务范围')} (<span id="former-count"></span>)</h2><p>${t('Historical associations remain visible. They are not reassigned to another current scenario.', '保留历史关联，不改派到其他当前场景。')}</p><ul id="former"></ul></section></main><script>${script}</script></body></html>`;
}
