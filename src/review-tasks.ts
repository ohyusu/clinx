import { workbenchClientScript } from './review-workbench-client.js';
import { requirementIntakeScript } from './review-intake-ui.js';
import { sha256 } from './files.js';

const script = `${workbenchClientScript}
${requirementIntakeScript}

const $=id=>document.getElementById(id);
const zh=document.documentElement.lang==='zh-CN';
const say=(en,cn)=>zh?cn:en;
const homeSelectors=new URLSearchParams(location.hash.slice(1));
let token=homeSelectors.get('token')||'';try{token ||= sessionStorage.getItem('clinx-review-token');if(token)sessionStorage.setItem('clinx-review-token',token);}catch{}
const queryParams=new URLSearchParams(location.search||''),queueStates=['all','active','blocked','handoff','unknown','attention'];
let activeQuery=(queryParams.get('q')||'').trim(),activeState=queryParams.get('state')||'all';
let invalidSelection=queryParams.getAll('q').length>1||queryParams.getAll('state').length>1||!queueStates.includes(activeState)||(queryParams.has('state')&&!queryParams.get('state'))||activeQuery.length>200||/[\\u0000-\\u001f\\u007f]/.test(activeQuery);
$('filter').value=activeQuery;
const searching=()=>Boolean(activeQuery)||activeState!=='all';
function searchUrl(){const params=new URLSearchParams();if(activeQuery)params.set('q',activeQuery);if(activeState!=='all')params.set('state',activeState);const retained=new URLSearchParams();for(const value of homeSelectors.getAll('intake'))retained.append('intake',value);history.replaceState(null,'',location.pathname+(params.size?'?'+params:'')+(retained.size?'#'+retained:''));if(token)try{sessionStorage.setItem('clinx-review-task-filter',params.toString());}catch{}}
if(!invalidSelection)searchUrl();else{const retained=new URLSearchParams();for(const value of homeSelectors.getAll('intake'))retained.append('intake',value);history.replaceState(null,'',location.pathname+(location.search||'')+(retained.size?'#'+retained:''));}
let page={tasks:[],nextAfter:null},after,requestVersion=0,entryVersion=0,pageLoaded=false,listBusy=false,listController,resumeCursor,canResume=false;
let searchProgress={scanned:0,unreadable:0,issues:[]};

let homeEntryData=null,homeIntakeBusy=false,homeDraft=null,homeComposerRequested=homeSelectors.has('new'),homeComposerDismissed=false;
function homeIntakeNotice(text,error=false){$('home-intake-status').textContent=text;$('home-intake-status').classList.toggle('error',error);}
async function homeIntakeRequest(path,options={}){const {response,result}=await workbenchJsonRequest(path,{...options,headers:{Authorization:'Bearer '+(token||''),...(options.body?{'Content-Type':'application/json'}:{})}});if(!response.ok)throw Object.assign(Error(result.error?.message||result.error||response.statusText),{status:response.status});return result;}
const homeIntake=token?createRequirementIntake({token,locale:zh?'zh-CN':'en',selectors:homeSelectors.getAll('intake'),request:homeIntakeRequest,notice:homeIntakeNotice}):null;
if(homeIntake){homeDraft=homeIntake.read();if(homeDraft)$('home-intake-text').value=homeDraft.fields['intake-text'];}
function homeSnapshot(){const draft=homeDraft||homeIntake.fresh();return {...draft,fields:{...draft.fields,'intake-text':$('home-intake-text').value}};}
function homeHasDraft(){return Boolean(homeDraft&&(homeDraft.pending||homeDraft.simple===false||String(homeDraft.fields?.['intake-text']||'').trim()));}
function syncHomeLayout(){
 const firstWork=pageLoaded&&!listBusy&&!searching()&&after===undefined&&!page.nextAfter&&!page.tasks.length&&!page.issues?.length;
 const retained=homeHasDraft(),mustShow=Boolean(homeDraft?.pending||homeIntake?.blocked),show=homeComposerRequested||firstWork||mustShow||retained&&!homeComposerDismissed;
 $('new-requirement').hidden=!show;
 $('home-new-work').hidden=show;
 $('home-new-work').textContent=retained?say('Continue draft','继续草稿'):say('New work','新建工作');
 $('home-intake-close').hidden=firstWork;
 $('home-intake-close').disabled=homeIntakeBusy||mustShow;
 $('home-work-list').hidden=firstWork;
 $('home-page-title').textContent=firstWork?say('Start with a goal','从一个需求开始'):say('My work','我的工作');
 $('home-page-description').textContent=firstWork?say('Describe what you want to accomplish. You can add materials along the way.','描述想完成的事，资料可以随后补充。'):say('Follow progress, respond where needed, and keep your results together.','查看进展、处理待办，或开始一项新工作。');
}
function openHomeComposer(){homeComposerRequested=true;homeComposerDismissed=false;syncHomeLayout();$('home-intake-text').focus?.();}
$('home-new-work').addEventListener('click',openHomeComposer);
$('home-intake-close').addEventListener('click',()=>{if(homeIntakeBusy||homeDraft?.pending||homeIntake?.blocked)return;homeComposerRequested=false;homeComposerDismissed=true;syncHomeLayout();$('home-new-work').focus?.();});
if(typeof window!=='undefined')window.addEventListener?.('hashchange',()=>{if(!new URLSearchParams(location.hash.slice(1)).has('new'))return;openHomeComposer();searchUrl();});

function syncHomeIntake(){
 const state=homeEntryData?.workspace?.state,pending=Boolean(homeDraft?.pending),structured=homeDraft?.simple===false;
 $('home-intake-text').disabled=homeIntakeBusy||!token||pending||structured||Boolean(homeIntake?.confirmed);$('home-intake-text').required=!pending&&!structured;
 $('home-intake-submit').disabled=homeIntakeBusy||!homeIntake||homeIntake.blocked||homeIntake.confirmed||(!pending&&!structured&&(!homeEntryData||!homeEntryData.allowTaskWrites||state==='absent'&&!homeEntryData.allowWorkspaceSetup));
 $('home-intake-submit').textContent=homeIntakeBusy?say('Preparing your request…','正在准备这项需求…'):pending?say('Inspect the preceding save','核对上次保存'):structured?say('Continue the saved draft','继续已有草稿'):state==='invalid'?say('Inspect configuration','查看配置问题'):state==='unavailable'?say('Review project locations','核对工程位置'):state&&state!=='recorded'?say('Continue · choose projects','继续，确认工程'):say('Create work','创建工作');
 $('home-intake-edit').disabled=homeIntakeBusy||!homeIntake||homeIntake.blocked||homeIntake.confirmed||pending;
 $('home-intake-note').textContent=pending?say('This request already has an unconfirmed save. Read that same task before continuing.','这项需求已有待确认的保存，请先核对同一任务。'):structured?say('Your detailed draft is retained. Continue editing it without replacing its fields.','已保留整理中的详细草稿，继续编辑会沿用原字段。'):state==='absent'?say('Write the request first. It stays in this tab while you choose the project.','先写需求，接入工程时会保留在此标签页。'):state==='invalid'||state==='unavailable'?say('Your draft stays in this tab while you review the project issue.','核对工程问题时，需求草稿会保留在此标签页。'):homeEntryData&&!homeEntryData.allowTaskWrites?say('This workbench is read-only. Open a workbench with editing enabled to save a requirement.','当前工作台为只读，请使用启用编辑的工作台保存需求。'):say('Next, review the project scope and start this work with Codex.','下一步，在这项工作中确认工程范围并开始。');
 for(const preset of document.querySelectorAll('[data-home-preset]'))preset.disabled=homeIntakeBusy||!homeIntake||homeIntake.blocked||homeIntake.confirmed||pending||structured||Boolean($('home-intake-text').value.trim());
 syncHomeLayout();
}
function keepHomeDraft(){if(!homeIntake||homeIntakeBusy||homeIntake.blocked||homeDraft?.pending||homeDraft?.simple===false)return false;const draft=homeSnapshot();if(homeIntake.save(draft)){homeDraft=draft;homeIntakeNotice(say('Draft kept in this tab.','草稿已保留在此标签页。'));return true;}return false;}
function homeProjectPath(){return homeEntryData?.workspace?.state==='unavailable'?'/sources':'/workspace';}
function moveHomeDraft(path){if(!homeIntake)return;const draft=homeSnapshot(),href=homeIntake.handoff(draft,path);if(href){homeDraft=draft;window.clinxDraft?.reset('home-intake-form');location.assign(href);}}
async function submitHomeIntake(event){
 event?.preventDefault();if(homeIntakeBusy||!homeIntake||homeIntake.blocked||homeIntake.confirmed)return;
 if(homeDraft?.pending){await inspectHomeIntake();return;}
 if(homeDraft?.simple===false){moveHomeDraft('/new');return;}
 if(!$('home-intake-text').value.trim()){homeIntakeNotice(say('Describe what you want to accomplish.','先写下你想完成的事。'),true);$('home-intake-text').focus?.();return;}
 if(!homeEntryData?.allowTaskWrites)return;
 if(homeEntryData.workspace?.state!=='recorded'){if(homeEntryData.allowWorkspaceSetup||['invalid','unavailable'].includes(homeEntryData.workspace?.state))moveHomeDraft(homeProjectPath());else homeIntakeNotice(say('Open the project setup instructions to continue. Your draft is retained.','请查看工程接入说明后继续，需求草稿已保留。'),true);return;}
 if(!keepHomeDraft())return;homeIntakeBusy=true;syncHomeIntake();
 try{const context=await homeIntakeRequest('/api/agreement');if(context.task!==null||!context.allowTaskWrites||!context.workspace?.configDigest||!Array.isArray(context.workspace.sources))throw Error(say('The current project scope could not be confirmed. Your request is retained.','无法确认当前工程范围，需求草稿仍保留。'));
  const draft=homeSnapshot(),workspace=context.workspace;
  if(draft.configDigest&&draft.configDigest!==workspace.configDigest){homeIntakeNotice(say('The connected projects changed. Review the original draft and its scope before saving.','已接入工程发生变化，请先核对原草稿与范围。'),true);homeIntakeBusy=false;moveHomeDraft('/new');return;}
  draft.configDigest=workspace.configDigest;if(!homeDraft?.configDigest)draft.sources=workspace.sources.map(source=>source.id);
  homeDraft=draft;const saved=await homeIntake.submit(draft);homeDraft=homeIntake.current||draft;if(!saved)return;
  finishHomeIntake(saved);
 }catch(error){homeDraft=homeIntake.current||homeDraft;homeIntakeNotice(error.message+say(' Your request is kept; inspect the same task if the save was sent.',' 需求仍保留；若已提交保存，请核对同一任务。'),true);}
 finally{homeIntakeBusy=false;syncHomeIntake();}
}

function finishHomeIntake(saved){window.clinxDraft?.reset('home-intake-form');$('home-intake-saved').href=saved.href;$('home-intake-saved').hidden=false;if(saved.cleared)location.assign(saved.href);}
async function inspectHomeIntake(){
 if(homeIntakeBusy||!homeIntake)return;homeIntakeBusy=true;syncHomeIntake();$('home-intake-retry').hidden=true;
 try{const result=await homeIntake.inspectOriginal();if(!result)return;if(result.state==='saved'){finishHomeIntake(result);return;}
  $('home-intake-recovery').hidden=false;$('home-intake-recovery-status').textContent=result.message;$('home-intake-frozen').textContent=homeIntake.current?.fields['intake-text']||'';$('home-intake-frozen-scope').textContent=say('Original project scope: ','原工程范围：')+(homeIntake.current?.sources||[]).join(' · ');$('home-intake-retry').hidden=!result.canRetryOriginal;
  if(result.taskHref){$('home-intake-saved').href=result.taskHref;$('home-intake-saved').hidden=false;}
 }catch(error){homeIntakeNotice(error.message,true);}finally{homeIntakeBusy=false;syncHomeIntake();}
}
async function retryHomeIntake(){
 if(homeIntakeBusy||!homeIntake)return;homeIntakeBusy=true;$('home-intake-retry').hidden=true;syncHomeIntake();
 try{const saved=await homeIntake.retryOriginal();if(saved)finishHomeIntake(saved);}
 catch(error){homeIntakeNotice(error.message+say(' The original request remains unchanged. Inspect it again before another retry.',' 原请求保持不变；再次重试前请重新核对。'),true);}
 finally{homeIntakeBusy=false;syncHomeIntake();}
}
$('home-intake-retry').addEventListener('click',retryHomeIntake);

$('home-intake-form').addEventListener('submit',submitHomeIntake);
$('home-intake-text').addEventListener('input',()=>{keepHomeDraft();syncHomeIntake();});
$('home-intake-edit').addEventListener('click',()=>moveHomeDraft('/new'));
for(const preset of document.querySelectorAll('[data-home-preset]'))preset.addEventListener('click',()=>{if(preset.disabled||$('home-intake-text').value.trim()||homeDraft?.pending||homeDraft?.simple===false)return;$('home-intake-text').value=preset.dataset.homePreset;keepHomeDraft();syncHomeIntake();$('home-intake-text').focus?.();});
$('entry-action').addEventListener('click',event=>{if(!$('home-intake-text').value.trim()&&!homeDraft)return;if(homeDraft?.pending||homeIntake?.blocked){event.preventDefault();homeIntakeNotice(say('Inspect the retained draft before changing the project context.','切换工程前请先核对保留的草稿。'),true);return;}event.preventDefault();moveHomeDraft(homeEntryData?.workspace?.state==='recorded'?'/new':homeProjectPath());});
syncHomeIntake();

function entryAction(label,href){const action=$('entry-action');action.textContent=label;action.href=href;action.hidden=false;}
async function loadEntry(){
 const request=++entryVersion;homeEntryData=null;syncHomeIntake();$('workspace-entry').dataset.state='loading';$('entry-action').hidden=true;$('entry-detail').hidden=true;$('entry-error').textContent='';$('entry-retry').hidden=true;
 $('entry-title').textContent=say('Checking project setup…','正在核对工程接入…');$('entry-description').textContent=say('You can still open existing requirements below.','仍可在下方打开已有需求。');
 try{const response=await fetch('/api/workspace/entry',{headers:{Authorization:'Bearer '+(token||'')}}),data=await response.json();if(request!==entryVersion)return;if(!response.ok)throw new Error(data.error||response.statusText);
 const state=data.workspace;homeEntryData=data;
 if(state.state==='absent'){
 $('entry-title').textContent=say('Connect your projects first','先接入要处理的工程');
 $('entry-description').textContent=data.allowWorkspaceSetup?say('Choose existing project directories and the files AI work should use. Then record your first requirement.','选择已有工程目录和要使用的文件范围，保存后即可记录第一条需求。'):say('Project setup has not been recorded. This session cannot save setup; open the setup page for the required launch option.','尚未记录工程接入。本会话未启用保存配置，可打开工程接入查看所需启动选项。');
 entryAction(data.allowWorkspaceSetup?say('Connect projects','接入工程'):say('View setup instructions','查看接入说明'),'/workspace');
 }else if(state.state==='invalid'){
 $('entry-title').textContent=say('Project configuration needs attention','工程配置需要修复');$('entry-description').textContent=say('The saved configuration could not be read. Inspect it before creating a requirement; existing records remain below.','现有配置无法读取。先查看并修复配置，再新建需求；下方仍可访问已有记录。');entryAction(say('Inspect configuration','查看配置问题'),'/workspace');
 }else if(state.state==='unavailable'){
 $('entry-title').textContent=say('A recorded project directory is unavailable','已记录的工程目录不可用');$('entry-description').textContent=say('Check the recorded locations before continuing with code. Existing requirements remain accessible below.','先核对工程位置，再继续处理代码。下方仍可访问已有需求。');entryAction(say('Review project locations','核对工程位置'),'/sources');
 }else if(state.state==='recorded'){
 $('entry-title').textContent=state.name;
 $('entry-description').textContent=state.sourceCount+say(' project directories found.',' 个工程目录可定位。')+(data.allowTaskWrites?'':say(' This session can browse existing requirements; creating requirements is disabled.','本会话可浏览已有需求，未启用新建需求。'));
 entryAction(data.allowTaskWrites?say('Adjust scope','调整范围'):say('Browse requirements','查看已有需求'),data.allowTaskWrites?'/new':'#requirements');
 }else throw new Error(say('Unrecognized project setup response.','无法识别工程接入状态。'));
 $('workspace-entry').dataset.state=state.state;syncHomeIntake();
 if(state.issue){$('entry-error').textContent=state.issue;$('entry-detail').hidden=false;}
 }catch(error){if(request!==entryVersion)return;homeEntryData=null;syncHomeIntake();$('workspace-entry').dataset.state='error';$('entry-action').hidden=true;$('entry-title').textContent=say('Could not read project setup','暂时无法读取工程接入状态');$('entry-description').textContent=say('Retry this read, or open an existing requirement below. No setup changes were made.','可重试读取，或打开下方已有需求。本次未更改接入配置。');$('entry-error').textContent=error.message;$('entry-detail').hidden=false;$('entry-retry').hidden=false;}
}
$('entry-retry').addEventListener('click',loadEntry);
const modeLabel=value=>say(({implementation:'Implementation',design:'Design',diagnosis:'Diagnosis',review:'Review'})[value]||value,({implementation:'实施',design:'设计',diagnosis:'诊断',review:'审阅'})[value]||value);
const stateLabel=value=>say(({all:'All',active:'In progress',blocked:'Blocked',handoff:'Needs handoff',unknown:'No progress yet',attention:'Read issues'})[value]||value,({all:'全部',active:'进行中',blocked:'受阻',handoff:'待交接',unknown:'尚无进度',attention:'读取异常'})[value]||value);
const stateTone=value=>queueStates.includes(value)?value:'unknown';
const focusLabel=value=>zh?({discover:'调查工程',contract:'澄清约定',build:'实施工作',verify:'核对结果',learn:'沉淀知识'}[value]||value):({discover:'Investigate',contract:'Clarify',build:'Build',verify:'Verify',learn:'Learn'}[value]||value);
function message(text,error=false){$('message').textContent=text;$('message').classList.toggle('error',error);}
function inspectCapabilities(usePreset=false){
 const rows=[...document.querySelectorAll('[data-capability]')],preset=$('workflow').value;
 if(usePreset)for(const row of rows)row.querySelector('input').checked=row.dataset.presets.split(' ').includes(preset);
 const selected=rows.filter(row=>row.querySelector('input').checked),missing=selected.filter(row=>row.dataset.enabled!=='true');
 $('capability-summary').textContent=selected.length===0?say('Read-only browsing and continuation preparation need no write flags.','只读浏览和准备续接说明不需要写入开关。'):missing.length?say('Not enabled for the selected workflow: ','所选流程尚未启用 ')+missing.length+say(' of ',' / ')+selected.length+say(' capabilities.',' 项能力。'):say('All ','所选 ')+selected.length+say(' selected capabilities are enabled in this server. Environment and task readiness remain unverified.',' 项能力已在此服务启用；环境和任务是否就绪仍未核验。');
 $('capability-summary').dataset.state=missing.length?'missing':'configured';
 $('capability-steps').replaceChildren();
 for(const row of selected){const p=document.createElement('p'),name=document.createElement('strong');name.textContent=row.dataset.label+': ';p.append(name,document.createTextNode(row.dataset.enabled==='true'?say('Enabled in this server','此服务已启用'):say('Not enabled — ','尚未启用 — ')));if(row.dataset.enabled!=='true'){const code=document.createElement('code');code.textContent=row.dataset.capability;p.append(code);}$('capability-steps').append(p);}
 $('capability-flags').textContent=missing.map(row=>row.dataset.capability).join(' ');$('capability-restart').hidden=missing.length===0;
}
$('workflow').addEventListener('change',()=>inspectCapabilities(true));
$('capability-options').addEventListener('change',()=>{$('workflow').value='custom';inspectCapabilities();});
inspectCapabilities(true);
let summaryVersion=0,summaryController;
const workSummaries=new Map(),summaryRows=new Map();
function applyWorkSummary(id,summary){
 const row=summaryRows.get(id);if(!row)return;
 const base='/tasks/'+encodeURIComponent(id),fallback=base+'/',entry=workbenchWorkEntry(summary,base,id),valid=Boolean(entry);
 window.clinxWorkNavigation?.update(id,summary);
 row.summary=valid?summary:null;
 row.article.dataset.liveState=valid?summary.state:'reconcile';
 row.badge.textContent=valid?summary.title:say('Needs a look','待查看');
 row.badge.className='task-state task-state-live task-live-'+(valid?summary.state:'reconcile');
 row.next.textContent=valid?summary.description:say('Open this work to read its current progress.','打开这项工作，查看当前进展。');
 row.open.href=entry?.href||fallback;
 row.open.textContent=entry?.label||say('Open work','打开工作');
 row.open.setAttribute('aria-label',row.open.textContent+' · '+row.title);
 if(row.titleLink){row.titleLink.href=row.open.href;row.titleLink.setAttribute('aria-label',row.open.textContent+' · '+row.title);}
}
function renderWorkAttention(){
 const priority=['needs-input','reconcile','follow-up','handoff','review'];
 const rows=[...summaryRows.values()].filter(row=>row.summary&&priority.includes(row.summary.state)).sort((a,b)=>priority.indexOf(a.summary.state)-priority.indexOf(b.summary.state)).slice(0,3);
 const list=$('home-attention-list');list.replaceChildren();$('home-attention').hidden=!rows.length;
 $('home-attention-scope').hidden=!(searching()||after!==undefined||page.nextAfter||page.tasks.length>12);
 for(const row of rows){
  const card=document.createElement('article'),state=document.createElement('p'),title=document.createElement('h3'),description=document.createElement('p'),action=document.createElement('a');
  card.className='home-attention-card';card.dataset.liveState=row.summary.state;state.className='home-attention-state';state.textContent=row.summary.title;title.textContent=row.title;description.className='home-attention-description';description.textContent=row.summary.description;
  action.className='home-attention-action';action.href=row.open.href;action.textContent=row.open.textContent;action.setAttribute('aria-label',row.open.textContent+' · '+row.title);
  card.append(state,title,description,action);list.append(card);
 }
}
async function loadWorkSummaries(){
 const version=++summaryVersion;summaryController?.abort();const controller=new AbortController();summaryController=controller;
 const ids=page.tasks.filter(task=>task.title&&!task.recovery&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(task.id)).slice(0,12).map(task=>task.id);
 let cursor=0;
 async function worker(){while(cursor<ids.length&&version===summaryVersion&&!controller.signal.aborted){const id=ids[cursor++];try{
  const {response,result}=await workbenchJsonRequest('/tasks/'+encodeURIComponent(id)+'/api/work-summary',{headers:{Authorization:'Bearer '+(token||'')},signal:controller.signal},{current:()=>version===summaryVersion&&!controller.signal.aborted});
  if(version!==summaryVersion||controller.signal.aborted)return;
  const summary=response.ok?result:null;workSummaries.set(id,summary);applyWorkSummary(id,summary);
 }catch{if(version!==summaryVersion||controller.signal.aborted)return;workSummaries.set(id,null);applyWorkSummary(id,null);}}}
 await Promise.all([worker(),worker()]);
 if(version===summaryVersion&&!controller.signal.aborted)renderWorkAttention();
}
function render(){
 const query=activeQuery,tasks=page.tasks,filtered=searching();
 syncHomeLayout();
 $('home-recorded-scope').hidden=activeState==='all';
 $('home-recorded-state').textContent=stateLabel(activeState);
 if(activeState!=='all')$('home-recorded-filters').open=true;
 for(const state of queueStates)$('task-state-'+state).setAttribute('aria-pressed',String(!invalidSelection&&activeState===state));
 $('tasks').replaceChildren();summaryRows.clear();$('home-attention').hidden=true;$('home-attention-list').replaceChildren();
 for(const task of tasks){
  const recovery=task.recovery,checkpoint=task.checkpoint,state=task.issues.length?'attention':checkpoint?.state||'unknown',validId=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(task.id);
  const article=document.createElement('article'),heading=document.createElement('h2'),title=task.title||(recovery?task.id:say('Work record unavailable','工作记录不可用'));
  article.className='wb-task-card';article.dataset.state=stateTone(state);
  const top=document.createElement('div');top.className='task-card-top';
  let titleLink=null;
  if((task.title||recovery)&&validId){const link=document.createElement('a');link.href='/tasks/'+encodeURIComponent(task.id)+(recovery?'/recovery':'/');link.textContent=title;heading.append(link);titleLink=link;}else heading.textContent=title;
  const badge=document.createElement('span');badge.className='task-state task-state-live';badge.textContent=recovery?(recovery.state==='missing-contract'?say('Needs recovery','需要恢复'):say('Inspect history','核对历史')):task.issues.length?say('Needs a look','待查看'):say('Read progress','查看进展');
  top.append(heading,badge);article.append(top);
  const next=document.createElement('p');next.className='task-card-next';
  next.textContent=recovery?.state==='unverified-history'?say('Inspect the retained history before recovering this work.','先核对保留的历史，再决定如何恢复这项工作。'):recovery?say('The current requirement is missing. Review its saved history to recover it.','当前需求文件缺失，可对照保存的历史恢复。'):task.issues.length?say('Some records need attention. Open this work to inspect them.','部分记录需要核对，打开工作查看详情。'):say('Open this work to read its current progress.','打开这项工作，查看当前进展。');
  article.append(next);
  const people=document.createElement('div');people.className='task-card-people';
  for(const [key,label]of [['owner',say('Owner','负责人')],['reviewer',say('Reviewer','审阅人')],['recipient',say('Hand off to','接手人')]]){const value=checkpoint?.responsibility?.[key];if(value){const person=document.createElement('span');person.textContent=label+' · '+value;people.append(person);}}
  if(people.children.length)article.append(people);
  const actions=document.createElement('div');actions.className='task-card-actions';
  if((task.title||recovery)&&validId){const open=document.createElement('a');open.className='primary-link task-open-link';open.href='/tasks/'+encodeURIComponent(task.id)+(recovery?'/recovery':'/');open.textContent=recovery?say('Review and recover','核对并恢复'):say('Open work','打开工作');open.setAttribute('aria-label',open.textContent+' · '+title);actions.append(open);if(!recovery)summaryRows.set(task.id,{article,badge,next,open,title,titleLink});}
  const metadata=document.createElement('details'),summary=document.createElement('summary');metadata.className='task-record-details';summary.textContent=recovery?say('Saved history','保留历史'):say('Recorded context','交接记录');metadata.append(summary);actions.append(metadata);article.append(actions);
  const add=(label,value)=>{const p=document.createElement('p'),b=document.createElement('strong');b.textContent=label+': ';p.append(b,document.createTextNode(value));metadata.append(p);};
  add(say('Task ID','任务 ID'),task.id);
  if(task.mode)add(say('Recorded mode','记录模式'),modeLabel(task.mode));
  if(checkpoint){
   if(checkpoint.summary)add(say('Recorded summary','交接摘要'),checkpoint.summary);
   add(say('Recorded handoff state','记录的交接状态'),stateLabel(checkpoint.state));
   if(checkpoint.next)add(say('Recorded next step','已记录下一步'),checkpoint.next);
   if(checkpoint.focus)add(say('Focus','当前关注'),focusLabel(checkpoint.focus));
   if(checkpoint.createdAt){const time=document.createElement('time');time.dateTime=checkpoint.createdAt;time.textContent=say('Handoff saved · ','交接保存于 · ')+new Date(checkpoint.createdAt).toLocaleString(zh?'zh-CN':'en',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});time.title=checkpoint.createdAt;metadata.append(time);}
   if(checkpoint.blockers?.length)add(say('Recorded blockers','已记录阻塞'),checkpoint.blockers.join(' · '));
   if(checkpoint.shortened||checkpoint.blockersOmitted)add(say('Full handoff','完整交接'),say('Open the work for the full saved handoff.','打开工作查看完整交接记录。'));
  }else add(say('Handoff','交接'),say('No readable checkpoint','暂无可读交接记录'));
  if(recovery){
   add(say('Recovery status','恢复状态'),recovery.state==='missing-contract'?say('Matching history found. Inspect its contents and permissions before restoring.','已找到身份匹配的历史，请先核对内容和权限。'):say('No matching record has been established.','尚未确认身份匹配的记录。'));
   for(const record of recovery.records||[])add(say('Retained record','保留记录'),record.path);
   for(const issue of recovery.issues||[])add(say('Read issue','读取问题'),issue.path+': '+issue.error);
   if(recovery.truncated)add(say('Inspection limit','读取范围'),say('More history remains unexamined.','其余历史尚未核对。'));
   add(say('Execution','执行'),say('Nothing was restored or restarted. Historical records do not restore authorization.','尚未恢复任务或启动工作，历史记录不会恢复执行授权。'));
  }
  for(const issue of task.issues){const p=document.createElement('p');p.className='error';p.textContent=issue.error;metadata.append(p);}
  $('tasks').append(article);
  if(workSummaries.has(task.id))applyWorkSummary(task.id,workSummaries.get(task.id));
 }
 $('list-tools').hidden=!(filtered||pageLoaded&&(tasks.length||after!==undefined));$('count').hidden=!pageLoaded;
 $('pagination').hidden=(!page.nextAfter||filtered&&tasks.length<50)&&after===undefined;
 $('search-clear').hidden=!query;$('search-stop').hidden=!listBusy||!filtered;$('search-more').hidden=!filtered||listBusy||!canResume||tasks.length>=50;
 const selection=(query?say('Search “','搜索“')+query+say('”: ','”：'):'')+(activeState!=='all'?say('Recorded state: ','交接记录：')+stateLabel(activeState)+' · ':'');
 $('count').textContent=filtered?selection+tasks.length+say(' matches shown; inspected ',' 条匹配；本轮已检查 ')+searchProgress.scanned+say(' records.',' 条记录。')+(canResume?say(' More records remain to search.',' 还有记录尚未搜索。'):say(' Reached the end of the records.',' 已搜索至记录末尾。'))+(searchProgress.unreadable?say(' Records with read failures: ',' 读取不完整的记录：')+searchProgress.unreadable+say('. Some matches may be missing.',' 条，可能遗漏匹配结果。'):''):say('Showing ','本页 ')+tasks.length+say(' work items',' 项工作');
 $('empty').hidden=!pageLoaded||tasks.length>0||listBusy;$('empty-actions').hidden=true;
 $('empty').textContent=page.issues?.length?say('Some saved history could not be read. Inspect the read issues before treating this workspace as empty.','部分历史记录无法读取，请先查看读取问题，不能据此认为工作区为空。'):filtered?(canResume||searchProgress.unreadable?say('No matches in the readable records inspected so far. Continue searching or review read issues.','目前已读取的记录中暂无匹配，可继续搜索或查看读取问题。'):say('No requirements match these filters in the searched range. Change the status or search words.','本次搜索范围中没有符合筛选条件的需求，可更改交接状态或关键词。')):page.nextAfter?say('No requirements found on this page. Continue to the next records.','本页尚未发现需求，请继续查看后续记录。'):after!==undefined?say('No more requirements on this page. Return to the first page.','本页没有更多需求，可返回首页。'):say('Your work starts here. Describe a goal above to create your first work item.','从这里开始。写下一个目标，创建你的第一项工作。');
 $('search-issues').hidden=!(filtered&&searchProgress.unreadable)&&!page.issues?.length;$('search-issue-list').replaceChildren();
 for(const issue of page.issues||[]){const p=document.createElement('p');p.textContent=issue.path+': '+issue.error;$('search-issue-list').append(p);}
 for(const issue of searchProgress.issues){const p=document.createElement('p');p.textContent=issue.id+': '+issue.error;$('search-issue-list').append(p);}
 $('search-issue-note').textContent=searchProgress.unreadable>searchProgress.issues.length?say('Showing up to ten read issues from this search segment.','这里只列出本轮最多十条读取问题。'):'';
 $('next').hidden=filtered&&tasks.length<50;$('next').disabled=listBusy||page.nextAfter===null;$('first').disabled=listBusy||after===undefined;
}
async function loadPage(cursor,append=false){
 const request=++requestVersion;listController?.abort();summaryVersion++;summaryController?.abort();workSummaries.clear();const controller=new AbortController();listController=controller;listBusy=true;
 if(!append){after=cursor;pageLoaded=false;page={tasks:[],nextAfter:null};searchProgress={scanned:0,unreadable:0,issues:[]};}
 const filtered=searching();resumeCursor=cursor;canResume=filtered;render();
 message(filtered?say('Searching workspace requirements…','正在搜索工作区需求…'):say('Reading task records…','正在读取任务记录…'));
 try{
 for(let batch=0;batch<(filtered?10:1);batch++){
 const query=new URLSearchParams({limit:String(filtered?50-page.tasks.length:50)});if(resumeCursor!==undefined)query.set('after',resumeCursor);if(activeQuery)query.set('q',activeQuery);if(activeState!=='all')query.set('state',activeState);
 const response=await fetch('/api/tasks?'+query,{headers:{Authorization:'Bearer '+(token||'')},signal:controller.signal}),result=await response.json();
 if(request!==requestVersion)return;if(controller.signal.aborted)throw new DOMException('Stopped','AbortError');
 if(!response.ok)throw new Error(result.error||response.statusText);
 if(filtered){
 if(!result.search||result.search.query!==activeQuery||(result.search.state||'all')!==activeState||result.nextAfter!==null&&result.nextAfter===resumeCursor)throw new Error(say('Search progress could not be verified. Retry this segment.','无法核对搜索进度，请重试当前范围。'));
 page.tasks.push(...result.tasks);page.nextAfter=result.nextAfter;if(result.issues?.length)page.issues=result.issues;searchProgress.scanned+=result.search.scanned;searchProgress.unreadable+=result.search.unreadable;searchProgress.issues.push(...result.search.issues.slice(0,10-searchProgress.issues.length));
 }else page=result;
 pageLoaded=true;canResume=result.nextAfter!==null;resumeCursor=result.nextAfter??undefined;render();
 if(!filtered||!canResume||page.tasks.length>=50)break;
 message(say('Searching… inspected ','搜索中…本轮已检查 ')+searchProgress.scanned+say(' records.',' 条记录。'));
 }
 message(filtered?(canResume?say('Results updated. Continue to search the remaining records.','结果已更新，可继续搜索剩余记录。'):say('Search reached the end of the records.','本次搜索已到记录末尾。')):say('Workspace records updated.','工作区记录已更新。'));
 }catch(error){if(request!==requestVersion)return;message(error.name==='AbortError'?say('Search stopped. Current results are kept; you can continue from here.','搜索已停止，已读取结果保留，可从这里继续。'):error.message,error.name!=='AbortError');
 }finally{if(request===requestVersion){listBusy=false;render();if(pageLoaded)void loadWorkSummaries();}}
}
$('search-form').addEventListener('submit',event=>{event.preventDefault();const value=$('filter').value.trim();if(value.length>200||/[\\u0000-\\u001f\\u007f]/.test(value)){message(say('Use at most 200 characters without control characters.','请输入最多 200 个字符，不包含控制字符。'),true);return;}activeQuery=value;if(!queueStates.includes(activeState))activeState='all';invalidSelection=false;searchUrl();loadPage(undefined);});
$('search-clear').addEventListener('click',()=>{$('filter').value='';activeQuery='';if(!queueStates.includes(activeState))activeState='all';invalidSelection=false;searchUrl();loadPage(undefined);});
$('home-clear-recorded').addEventListener('click',()=>{activeState='all';invalidSelection=false;searchUrl();loadPage(undefined);});
$('search-stop').addEventListener('click',()=>listController?.abort());
$('search-more').addEventListener('click',()=>loadPage(resumeCursor,true));
$('refresh').addEventListener('click',()=>{loadEntry();if(!invalidSelection)loadPage(after);});
$('first').addEventListener('click',()=>loadPage(undefined));
$('next').addEventListener('click',()=>{if(page.nextAfter!==null)loadPage(page.nextAfter);});
for(const state of queueStates)$('task-state-'+state).addEventListener('click',()=>{if(state===activeState&&!invalidSelection)return;activeState=state;invalidSelection=false;searchUrl();loadPage(undefined);});

$('known-task').addEventListener('submit',event=>{event.preventDefault();const id=$('task-id').value.trim();if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id)){message(say('Enter a valid existing task ID.','请输入有效的已有任务 ID。'),true);return;}location.assign('/tasks/'+encodeURIComponent(id)+'/');});
if(token){loadEntry();if(invalidSelection){$('list-tools').hidden=false;message(say('Invalid or repeated filters in the link. Choose a recorded status or submit a new search.','链接中的筛选无效或重复，请重新选择交接状态或提交搜索。'),true);}else loadPage(undefined);}else{$('entry-title').textContent=say('Open your workspace access link','请使用工作台访问链接');$('entry-description').textContent=say('Use the complete local URL printed when this server started.','请打开此服务启动时输出的完整本地地址。');message($('entry-description').textContent,true);}
`;
const hash = Buffer.from(sha256(script), 'hex').toString('base64');
export const taskBrowserPolicy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function taskBrowserHtml(
  locale: 'en' | 'zh-CN',
  allowFeedback = false,
  allowTaskWrites = false,
  allowChecks = false,
  extra: {
    allowHostTurns?: boolean;
    allowAttachments?: boolean;
    allowCheckWrites?: boolean;
    allowWorkspaceSetup?: boolean;
    allowSourceRegistration?: boolean;
    allowSourceRelocation?: boolean;
  } = {},
) {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  const enabled = [
    extra.allowHostTurns ? t('explicit native browser turns', '显式原生浏览器续接') : '',
    allowTaskWrites ? t('task editing', '任务编辑') : '',
    allowFeedback ? t('feedback writes', '反馈写入') : '',
    allowChecks ? t('explicit project checks', '显式工程检查') : '',
    extra.allowAttachments ? t('observation capture', '观察附件保存') : '',
    extra.allowCheckWrites ? t('check definition edits', '检查定义编辑') : '',
    extra.allowSourceRegistration ? t('source registration', '来源登记') : '',
    extra.allowSourceRelocation ? t('source relocation', '来源位置迁移') : '',
    extra.allowWorkspaceSetup ? t('first-time workspace setup', '首次工作区接入') : '',
  ].filter(Boolean);
  const capabilities = [
    [
      '--allow-task-writes',
      allowTaskWrites,
      'delivery',
      t('Record requirements and acceptance plans', '记录需求与验收计划'),
      t(
        'Edits recorded intent and conditions; does not implement or execute work.',
        '编辑意图和条件，不实施或执行工作。',
      ),
    ],
    [
      '--allow-check-writes',
      extra.allowCheckWrites,
      'delivery',
      t('Register actual check commands', '登记实际检查命令'),
      t(
        'Changes shared check definitions; existing definitions can be used without this permission.',
        '修改共享检查定义；使用已有定义不需要此权限。',
      ),
    ],
    [
      '--allow-checks',
      allowChecks,
      'delivery checks',
      t('Run reviewed checks', '执行已核对检查'),
      t(
        'Each execution still requires its own preview and confirmation; commands inherit OS permissions.',
        '每次执行仍须单独预览确认；命令沿用系统权限。',
      ),
    ],
    [
      '--allow-feedback',
      allowFeedback,
      'delivery checks observations',
      t('Save feedback and reviewed updates', '保存反馈与审阅更新'),
      t(
        'Reports stay on the task; saving does not dispatch an agent or approve a result.',
        '反馈保留在任务；保存不分发 agent 或批准结果。',
      ),
    ],
    [
      '--allow-attachments',
      extra.allowAttachments,
      'observations',
      t('Archive observation attachments', '归档观察附件'),
      t(
        'Retains reviewed local files and observer assertions, not remote truth.',
        '保留已审阅本地文件与观察陈述，不证明远端事实。',
      ),
    ],
    [
      '--allow-workspace-setup',
      extra.allowWorkspaceSetup,
      '',
      t('Create a missing workspace configuration', '创建缺失的工作区配置'),
      t(
        'Only needed when configuration is absent. Inspect Project setup first.',
        '仅在配置不存在时需要，请先查看工程接入。',
      ),
    ],
    [
      '--allow-source-registration',
      extra.allowSourceRegistration,
      '',
      t('Add an existing source directory', '新增已有来源目录'),
      t(
        'Only needed to add a source to an existing configuration; does not create projects.',
        '仅为已有配置添加来源时需要，不创建工程。',
      ),
    ],
    [
      '--allow-source-relocation',
      extra.allowSourceRelocation,
      '',
      t('Change an existing source location', '修改已有来源位置'),
      t(
        'Only needed to revise a recorded locator; does not move files.',
        '仅在修订已记录位置时需要，不移动文件。',
      ),
    ],
    [
      '--allow-host-turns',
      extra.allowHostTurns,
      '',
      t('Submit a native browser agent turn', '提交原生浏览器 Agent 回合'),
      t(
        'Also requires a configured host connection and a reviewed session. This flag does not prove connection, account access or model readiness. Preparing continuation text needs no such flag.',
        '还需配置宿主连接并核对会话；此开关不证明连接、账号或模型就绪。准备续接文字不需要此开关。',
      ),
    ],
  ] as const;
  const preflight = `<section class="box" aria-labelledby="capability-title"><h2 id="capability-title">${t('Check the workflow before starting', '开始前核对流程能力')}</h2><p>${t('Choose what you intend to do. This checks only this server’s startup flags; it does not inspect source availability, tools, accounts, environments or acceptance.', '选择本次要做的事。这里只核对当前服务的启动开关，不核验来源可用性、工具、账号、环境或验收结果。')}</p><label for="workflow">${t('Intended workflow', '本次操作流程')}</label><select id="workflow"><option value="review">${t('Read records and prepare continuation', '读取记录与准备续接')}</option><option value="delivery">${t('New requirement → checks → feedback', '新需求 → 登记检查 → 执行 → 反馈')}</option><option value="checks">${t('Run existing planned checks → feedback', '执行已有计划的检查 → 反馈')}</option><option value="observations">${t('Capture observations → feedback', '保存观察 → 反馈')}</option><option value="custom">${t('Choose individual capabilities', '逐项选择能力')}</option></select><p id="capability-summary" role="status" aria-live="polite"></p><div id="capability-steps"></div><div id="capability-restart" hidden><p>${t('Missing flags for your intended launch configuration:', '预期启动配置尚缺少的开关：')}</p><code id="capability-flags"></code><p class="muted">${t('Review these options with the person starting clinx. They are suggestions, not an executed command. Preserve the intended workspace, task scope and other options. Changing this selection grants nothing; a differently configured review needs a new server session. Inspect running operations before stopping their server.', '请与启动 clinx 的人员核对这些选项。这里只提供建议，不执行命令；保留预期工作区、任务范围及其他选项。更改选择不授予权限，配置不同的审阅需要新服务会话。停止现有服务前先核对其运行中操作。')}</p></div><details id="capability-options"><summary>${t('Adjust steps and optional capabilities', '调整步骤与可选能力')}</summary>${capabilities.map(([flag, active, presets, label, description]) => `<div class="capability-option" data-capability="${flag}" data-enabled="${active === true}" data-presets="${presets}" data-label="${label}"><label><input type="checkbox"> ${label}</label><p>${active ? t('Enabled', '已启用') : t('Not enabled', '未启用')} · <code>${flag}</code></p><p class="muted">${description}</p></div>`).join('')}</details><noscript><p>${t('Interactive selection requires JavaScript. The capability list above still shows startup settings.', '交互选择需要 JavaScript；上方能力列表仍展示启动配置。')}</p></noscript></section>`;
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t('clinx · My work', 'clinx · 我的工作')}</title><style>*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;color:#202936;background:#f7f9fc;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}.error{color:#b44545}.muted{color:#667085}.home-header{display:none}.home-sr-only,.home-list-message:not(.error){position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
.clinx-app.wb-workspace-home{background:#f7f9fc}.home-dashboard{display:flex;align-items:center;justify-content:space-between;gap:24px;margin:2px 0 27px}.home-dashboard h1{font-size:29px;line-height:1.35;letter-spacing:-.6px;margin:0 0 9px;font-weight:680}.home-dashboard p{font-size:14px;line-height:1.7;margin:0;color:#667085}.clinx-app #home-new-work{flex-shrink:0;min-height:41px;padding:9px 18px;font-size:14px;border-radius:9px;background:var(--wb-accent);border-color:var(--wb-accent);color:#fff}
.home-composer{margin:0 0 26px;padding:24px;border:1px solid #e1e6ef;border-radius:14px;background:#fff;box-shadow:0 5px 20px #26354a04}.home-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 0 17px}.home-heading h2{font-size:20px;letter-spacing:-.3px;line-height:1.4;margin:0;font-weight:650}.clinx-app #home-intake-close{padding:5px 9px;min-height:30px;border:0;background:transparent;color:#667085;font-size:13px}
.clinx-app #home-intake-form{padding:0;border:1px solid #d8deea;border-radius:11px;background:#fff;margin:0;overflow:hidden}.clinx-app #home-intake-form:focus-within{border-color:#889be2;box-shadow:0 0 0 3px #5266d60b}.clinx-app #home-intake-text{display:block;width:100%;min-height:130px;padding:18px 18px 10px;border:0;border-radius:0;background:transparent;font:inherit;font-size:15px;line-height:1.8;resize:vertical;color:#293444;box-shadow:none;outline:none}.clinx-app #home-intake-text:focus-visible{outline:none}#home-intake-text::placeholder{color:#7e899b}
.home-intake-actions{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 12px 12px}.clinx-app #home-intake-submit{min-height:38px;border-radius:8px;padding:8px 18px;font-size:13px;background:var(--wb-accent);border-color:var(--wb-accent);color:#fff}.clinx-app #home-intake-edit{padding:6px 8px;min-height:32px;border:0;background:transparent;color:#59697e;font-size:13px;font-weight:500}.home-intake-note{font-size:12px;color:#718096;line-height:1.7;margin:10px 0 0}.home-starters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:14px}.home-starters>span{font-size:12px;color:#667085;margin-right:3px}.clinx-app .home-starters button{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:450;min-height:32px;padding:5px 11px;border:1px solid #e2e7ef;border-radius:7px;color:#52627a;background:#fafbfe}.home-starters button span{font-size:13px;color:#8290a7}.clinx-app .home-starters button:disabled{opacity:.45}
.home-context{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:18px;padding:14px 0 0;border-top:1px solid #edf0f5;background:none}.home-context>div:first-child{min-width:0}.home-context-label{font-size:12px;color:#7a8799;margin-right:10px}.clinx-app .home-context h2{display:inline;font-size:13px;font-weight:550;margin:0;color:#4b5b70}.home-context #entry-description{font-size:13px;color:#667085;margin:5px 0}.home-context[data-state=recorded] #entry-description{display:none}.clinx-app .home-context .actions{margin:0;flex-shrink:0}.clinx-app .home-context .primary-link{color:#5266b7;background:transparent;border:0;padding:0;min-height:26px;font-size:12px;font-weight:500;box-shadow:none}.home-context:not([data-state=recorded]):not([data-state=loading]){padding:14px 16px;border:1px solid #dce4f3;border-radius:9px;background:#f7f9ff}.home-context:not([data-state=recorded]) h2{font-size:14px;color:#425b81}.home-context #entry-detail{margin-top:8px}.home-context #entry-retry{font-size:12px;min-height:32px;padding:5px 11px}
#home-intake-status{font-size:13px;margin:10px 0 0}#home-intake-status:empty{display:none}.home-recovery{margin-top:16px;padding:18px;background:#fffaf0;border:1px solid #ebddbd;border-radius:9px}.home-recovery h2{font-size:16px}.home-recovery pre{max-height:180px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:13px}
.home-attention{margin:0 0 27px}.home-attention-heading{display:flex;align-items:baseline;gap:12px;margin:0 0 13px}.clinx-app .home-attention-heading h2{font-size:17px;font-weight:650;line-height:1.5;margin:0}.home-attention-heading p{font-size:12px;color:#667085;margin:0}.home-attention-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}.home-attention-card{padding:19px 20px;border:1px solid #dfe5f0;border-radius:11px;background:#fff;min-width:0;display:flex;align-items:flex-start;flex-direction:column;box-shadow:0 4px 16px #26354a03}.home-attention-card .home-attention-state{font-size:12px;color:#906720;margin:0 0 7px;font-weight:550}.home-attention-card[data-live-state=review] .home-attention-state{color:#34724f}.home-attention-card[data-live-state=reconcile] .home-attention-state{color:#8e5770}.clinx-app .home-attention-card h3{font-size:16px;line-height:1.6;font-weight:630;margin:0 0 7px;overflow-wrap:anywhere;color:#29384c}.home-attention-description{font-size:13px;line-height:1.8;color:#607087;margin:0 0 15px;white-space:pre-wrap;overflow-wrap:anywhere}.clinx-app .home-attention-action{margin-top:auto;display:inline-flex;align-items:center;gap:8px;min-height:34px;padding:5px 10px;border:1px solid #dce4f1;border-radius:7px;background:#f7f9ff;color:#4561a2;font-size:13px;font-weight:550;text-decoration:none}.home-attention-action::after{content:"→";color:#8095b1}.home-attention-action:hover{background:#eef2ff}.home-attention-scope{margin:10px 0 0;font-size:12px;color:#738298}
.home-work-list{border:1px solid #e1e6ef;border-radius:13px;background:#fff;overflow:hidden;box-shadow:0 4px 20px #26354a03}.clinx-app #requirements{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0;padding:21px 22px 15px}.clinx-app #requirements h2{font-size:17px;font-weight:650;margin:0}.clinx-app #refresh{border:1px solid #e2e7ee;min-height:33px;padding:5px 12px;font-size:12px;font-weight:500;color:#5e6c80;background:#fff}
.clinx-app #list-tools{display:flex;align-items:center;gap:12px;margin:0 22px 17px}.clinx-app #search-form{padding:0;margin:0;border:0;background:none;box-shadow:none;max-width:540px;width:100%}.wb-search-row{display:flex;align-items:center;gap:8px}.clinx-app #filter{font-size:13px;min-height:37px;padding:8px 12px;border:1px solid #e0e5ed;background:#fafbfd;flex:1;min-width:0}.clinx-app #search-form button{min-height:37px;font-size:12px;padding:7px 13px;background:#fff;color:#52627a;border:1px solid #e0e5ed;font-weight:500}.clinx-app #search-form>label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
.clinx-app #home-recorded-scope{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 22px 16px;padding:10px 13px;border:1px solid #e0e5ef;border-radius:8px;background:#f8faff;font-size:12px;color:#52627a}.clinx-app #home-clear-recorded{border:0;background:none;padding:0 3px;min-height:25px;font-size:12px;color:var(--wb-accent)}
.clinx-app #tasks{display:grid;gap:0;clear:both}.clinx-app #tasks .wb-task-card{display:grid;grid-template-columns:minmax(0,1fr) 174px;column-gap:28px;position:relative;padding:22px;border:0;border-top:1px solid #e9edf3;border-radius:0;box-shadow:none;margin:0;background:transparent;min-width:0}.clinx-app #tasks .wb-task-card:hover{background:#fafbfe}.task-card-top{display:flex;align-items:center;gap:12px;min-width:0;grid-column:1}.clinx-app #tasks .task-card-top h2{font-size:16px;font-weight:630;margin:0;line-height:1.6;min-width:0;overflow-wrap:anywhere}.clinx-app #tasks h2 a{color:#29384c;text-decoration:none}.clinx-app #tasks h2 a:hover{color:var(--wb-accent)}
.task-state{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;white-space:nowrap;background:#f1f3f7;border-radius:5px;font-size:11px;line-height:1.6;color:#69778d;font-weight:500;flex-shrink:0}.task-state::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor}.task-live-working{background:#edf1ff;color:#465eaf}.task-live-review{background:#eaf6ee;color:#34724f}.task-live-needs-input,.task-live-follow-up,.task-live-handoff{background:#fff4df;color:#8a621d}.task-live-reconcile{background:#f5eef2;color:#8e5770}.task-live-ready{background:#f0f3f8;color:#5d6d85}
.clinx-app #tasks .task-card-next{grid-column:1;color:#607087;font-size:13px;line-height:1.8;margin:7px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}.task-card-people{display:flex;flex-wrap:wrap;gap:16px;grid-column:1;margin-top:9px;color:#718096;font-size:12px}.task-card-actions{grid-column:2;grid-row:1/span 3;display:flex;align-items:flex-end;justify-content:center;flex-direction:column;gap:9px;min-width:0}.clinx-app #tasks .task-open-link{min-height:36px;padding:7px 13px;font-size:13px;font-weight:550;background:#fff;border:1px solid #d9e1ed;color:#476290;border-radius:8px;box-shadow:none;max-width:100%}.task-open-link::after{content:"→";margin-left:7px;color:#8095b1}.clinx-app #tasks .task-open-link:hover{background:#f0f4ff;border-color:#bac9e8;color:#3c56a0}
.task-record-details{width:100%;text-align:right;position:relative}.task-record-details>summary{font-size:11px;color:#7c899c;list-style:none}.task-record-details>summary::-webkit-details-marker{display:none}.task-record-details>summary::after{content:"⌄";margin-left:6px}.task-record-details[open]{text-align:left;grid-column:1/-1;position:relative;padding:14px 0 0}.task-record-details[open]>summary{font-size:12px;color:#52627a}.task-record-details p{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;margin:7px 0;line-height:1.7;color:#62728a}.task-record-details p strong{font-weight:550}.task-record-details time{display:block;font-size:11px;color:#738399}.wb-task-card:has(.task-record-details[open]) .task-card-actions{grid-column:1/-1;grid-row:auto;align-items:flex-start;padding-top:14px}
.home-list-footer{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:15px 22px;margin:0;border-top:1px solid #edf0f5;background:#fcfdff}.clinx-app #count{margin:0;font-size:12px;color:#718096;line-height:1.7}.clinx-app #pagination{margin:0;display:flex;gap:8px;flex-shrink:0}.clinx-app #pagination button{font-size:12px;min-height:32px;padding:5px 10px;color:#52627a;border-color:#e1e7f0;background:#fff}#empty{clear:both;padding:34px 24px;margin:0;color:#667085;font-size:14px;text-align:center}#search-issues{font-size:12px;margin:16px 22px}#search-issue-list p{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}.clinx-app .home-list-message.error{margin:0 22px 16px}.clinx-app .home-search-progress{margin:0 22px}.home-search-progress:has(>button:not([hidden])){margin-bottom:14px}
.home-advanced{display:flex;align-items:flex-start;gap:22px;margin-top:24px}.clinx-app .home-advanced>details{margin:0;flex:1;min-width:0}.clinx-app .home-advanced>details>summary{font-size:12px;color:#738298;font-weight:450}.home-advanced>details[open]{padding:16px;border:1px solid #e0e6ef;border-radius:9px;background:#fff}.home-advanced form{padding:12px 0 0;border:0}.home-advanced input{display:block;width:100%;margin-top:7px}.home-advanced p{font-size:12px}.task-state-filters{display:flex;flex-wrap:wrap;gap:7px;margin:12px 0}.clinx-app .task-state-filters button{border-radius:7px;border:1px solid #e0e5ef;background:#fff;font-size:12px;min-height:32px;padding:5px 10px;font-weight:450}.clinx-app .task-state-filters button[aria-pressed=true]{background:#eef1ff;border-color:#cad5f4;color:#465db0}.queue-scope{font-size:12px;line-height:1.7;margin:12px 0 0;color:#667085}
@media(max-width:800px){.home-dashboard h1{font-size:26px}.home-dashboard p{font-size:13px}.home-composer{padding:20px}.clinx-app #tasks .wb-task-card{grid-template-columns:minmax(0,1fr) 145px;gap:8px 18px}.task-card-top{flex-wrap:wrap;gap:7px 10px}.home-advanced{flex-wrap:wrap}.home-advanced>details{flex-basis:calc(50% - 16px)}}
@media(max-width:540px){.home-dashboard{align-items:flex-start;gap:12px;margin-bottom:22px}.home-dashboard h1{font-size:24px}.clinx-app #home-new-work{min-height:38px;padding:8px 12px;font-size:12px}.home-dashboard p{font-size:12px}.home-composer{padding:16px}.home-heading h2{font-size:18px}.clinx-app #home-intake-text{font-size:14px;padding:15px;min-height:130px}.home-intake-actions{padding:6px 9px 10px}.clinx-app #home-intake-edit{font-size:12px}.home-context:not([data-state=recorded]){align-items:flex-start;flex-direction:column;gap:9px}.home-starters>span{display:none}.clinx-app #requirements{padding:17px 16px 14px}.clinx-app #list-tools{margin:0 16px 15px}.clinx-app #tasks .wb-task-card{grid-template-columns:minmax(0,1fr);padding:18px 16px;gap:5px}.task-card-actions{grid-column:1;grid-row:auto;align-items:center;justify-content:flex-start;flex-direction:row;margin-top:10px}.task-record-details{width:auto;margin-left:auto}.wb-task-card:has(.task-record-details[open]) .task-card-actions{flex-wrap:wrap}.task-record-details[open]{flex-basis:100%;margin-left:0}.home-list-footer{align-items:flex-start;padding:14px 16px}.home-advanced{display:block}.clinx-app .home-advanced>details{margin-top:16px}}
</style><body><header class="home-header"><p>${t('PERSONAL WORKBENCH', '个人工作台')}</p></header><main><header class="home-dashboard"><div><h1 id="home-page-title">${t('My work', '我的工作')}</h1><p id="home-page-description">${t('Follow progress, respond where needed, and keep your results together.', '查看进展、处理待办，或开始一项新工作。')}</p></div><button type="button" id="home-new-work" class="primary-button" aria-controls="new-requirement">${t('New work', '新建工作')}</button></header><section class="home-composer" id="new-requirement" aria-labelledby="home-intake-title" hidden><div class="home-heading"><h2 id="home-intake-title">${t('New work', '新建工作')}</h2><button id="home-intake-close" type="button">${t('Collapse', '收起')}</button></div><form id="home-intake-form" data-track-draft><label class="home-sr-only" for="home-intake-text">${t('Your requirement', '你的需求')}</label><textarea id="home-intake-text" maxlength="16384" rows="3" required placeholder="${t('Describe what you want to build, solve or explore…', '描述你想做的功能、要解决的问题，或者需要调研的方向…')}"></textarea><div class="home-intake-actions"><button id="home-intake-edit" type="button">${t('Materials and scope', '添加资料 · 调整范围')}</button><button id="home-intake-submit" type="submit" disabled>${t('Create work', '创建工作')}</button></div></form><p id="home-intake-note" class="home-intake-note"></p><div class="home-starters" aria-label="${t('Start with an example', '从一个方向开始')}"><span>${t('Or start with', '也可以从这里开始')}</span><button type="button" data-home-preset="${t('I want to build a feature: ', '我想开发一个功能：')}"><span aria-hidden="true">＋</span>${t('Build a feature', '开发功能')}</button><button type="button" data-home-preset="${t('Help me investigate and fix this issue: ', '帮我排查并解决这个问题：')}"><span aria-hidden="true">⌁</span>${t('Solve a problem', '排查问题')}</button><button type="button" data-home-preset="${t('Research the options and recommend a practical approach for: ', '请调研并给出可落地的方案：')}"><span aria-hidden="true">↗</span>${t('Explore an idea', '调研方案')}</button></div><p id="home-intake-status" role="status" aria-live="polite"></p><a id="home-intake-saved" class="primary-link" hidden>${t('Open this saved requirement', '打开这项已保存需求')}</a><section id="home-intake-recovery" class="home-recovery" hidden><h2>${t('Inspect the original request', '核对原保存请求')}</h2><p id="home-intake-recovery-status" role="status"></p><pre id="home-intake-frozen"></pre><p id="home-intake-frozen-scope" class="muted"></p><p class="muted">${t('Retry keeps this original text, task identity and project version. It cannot replace an existing task with different content.', '重试沿用这份原文、原任务标识和原工程版本，不会覆盖内容不同的已有任务。')}</p><button id="home-intake-retry" type="button" hidden>${t('Retry this exact original save', '按原内容重试这次保存')}</button></section><section id="workspace-entry" class="wb-entry home-context" data-state="loading" aria-labelledby="entry-title"><div><span class="home-context-label">${t('PROJECT', '工程')}</span><h2 id="entry-title">${t('Reading the current project…', '正在读取当前工程…')}</h2><p id="entry-description" aria-live="polite"></p><details id="entry-detail" hidden><summary>${t('Read details', '查看读取详情')}</summary><p id="entry-error" class="error"></p></details></div><div class="actions"><a id="entry-action" class="primary-link" hidden></a><button id="entry-retry" type="button" hidden>${t('Retry', '重试读取')}</button></div></section></section><section id="home-attention" class="home-attention" aria-labelledby="home-attention-title" hidden><div class="home-attention-heading"><h2 id="home-attention-title">${t('Needs your attention', '需要你关注')}</h2></div><div id="home-attention-list" class="home-attention-list"></div><p id="home-attention-scope" class="home-attention-scope" hidden>${t('From the progress read for the current list.', '这里列出当前列表已读取进展中的待办。')}</p></section><section id="home-work-list" class="home-work-list" aria-labelledby="home-list-title"><div id="requirements" class="wb-section-heading"><div><h2 id="home-list-title">${t('Work', '工作')}</h2></div><button id="refresh">${t('Refresh', '刷新')}</button></div><p id="message" class="home-list-message" role="status" aria-live="polite"></p><p id="home-recorded-scope" hidden><span>${t('Saved-record filter:', '历史记录筛选：')} <strong id="home-recorded-state"></strong></span><button id="home-clear-recorded" type="button">${t('Clear status filter', '清除状态筛选')}</button></p><div id="list-tools" class="wb-workspace-tools" hidden><form id="search-form" role="search"><label for="filter">${t('Search workspace requirements', '搜索所有需求')}</label><div class="wb-search-row"><input id="filter" type="search" maxlength="200" placeholder="${t('Search work or people…', '搜索工作或负责人…')}"><button type="submit">${t('Search', '搜索')}</button><button id="search-clear" type="button" hidden>${t('Clear', '清除')}</button></div></form></div><div class="actions home-search-progress"><button id="search-stop" hidden>${t('Stop search', '停止搜索')}</button><button id="search-more" hidden>${t('Continue searching', '继续搜索')}</button></div><details id="search-issues" hidden><summary>${t('Records that could not be fully read', '查看读取不完整的记录')}</summary><p id="search-issue-note" class="muted"></p><div id="search-issue-list"></div></details><p id="empty" hidden></p><div id="empty-actions" hidden></div><div id="tasks"></div><div class="home-list-footer"><p id="count" class="muted" role="status" aria-live="polite"></p><div id="pagination" class="actions" hidden><button id="first" disabled>${t('First page', '首页')}</button><button id="next" disabled>${t('Next page', '下一页')}</button></div></div></section><div class="home-advanced"><details id="home-recorded-filters"><summary>${t('Filter saved records', '历史记录筛选')}</summary><nav class="task-state-filters" aria-label="${t('Recorded progress status', '进度记录状态')}" id="task-state-filters"><button type="button" id="task-state-all" data-task-state="all" aria-pressed="true">${t('All', '全部')}</button><button type="button" id="task-state-active" data-task-state="active" aria-pressed="false">${t('In progress', '进行中')}</button><button type="button" id="task-state-blocked" data-task-state="blocked" aria-pressed="false">${t('Blocked', '受阻')}</button><button type="button" id="task-state-handoff" data-task-state="handoff" aria-pressed="false">${t('Needs handoff', '待交接')}</button><button type="button" id="task-state-unknown" data-task-state="unknown" aria-pressed="false">${t('No progress yet', '尚无进度')}</button><button type="button" id="task-state-attention" data-task-state="attention" aria-pressed="false">${t('Read issues', '读取异常')}</button></nav><p class="queue-scope muted">${t('These filters use saved handoffs. Current progress is read separately for displayed work items.', '筛选依据保存的交接记录；列表另行读取当前工作进展。')}</p></details><details class="wb-workspace-footer"><summary>${t('Open by identifier', '按标识打开工作')}</summary><form id="known-task"><label for="task-id">${t('Requirement identifier', '需求标识')}</label><input id="task-id" required maxlength="96" autocomplete="off"><div class="actions"><button type="submit">${t('Open requirement', '打开需求')}</button></div></form></details><details class="wb-settings"><summary>${t('Advanced session settings', '高级会话设置')}</summary><p class="muted">${enabled.length ? t('Enabled in this session: ', '本会话已启用：') + enabled.join(' · ') : t('Read-only browsing. Editing and execution are disabled.', '当前为只读浏览，未启用编辑或执行。')}</p>${preflight}<p class="muted">${t('Directory availability does not establish file scope, AI connection, test or deployment readiness.', '目录可定位不代表文件范围、AI 连接、测试或部署环境已就绪。')}</p><p class="muted">${t('Pages are ordered by identifier. Search reads recorded titles, identifiers, modes, saved responsibility labels and handoff summaries across the workspace, in bounded batches. It does not search source code or document bodies; concurrent changes are not a snapshot. Recorded handoffs do not establish current acceptance.', '按标识分页，分批搜索工作区的需求名称、标识、模式、已记录的协作人和交接摘要；不搜索源码或文档正文，并发修改不构成固定快照。已记录的交接状态不代表当前验收结论。')}</p></details></div></main><script>${script}</script></body></html>`;
}
