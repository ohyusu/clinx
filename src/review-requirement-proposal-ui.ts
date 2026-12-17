// Read-only interpretation and an explicit declaration save share one task page.
// Pending submissions retain their original identity and are only read on recovery.
export const requirementProposalScript = String.raw`
function createRequirementProposalUI({base,token,request,agreement,dirty,afterSave,onLock,initialSelectors}){
 const get=id=>document.getElementById('rp-'+id),zh=document.documentElement.lang==='zh-CN',t=(en,cn)=>zh?cn:en;
 const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value),digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 const taskId=base.split('/')[2],storageKey='clinx-requirement-adoption:'+base+':'+token;
 const node=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=String(text);return el;};
 let selected=null,read=null,preview=null,pending=null,preparedInvestigation=null,busy=false,generation=0,initialized=false,storageBroken=false,saved=false,canLeaveChanged=false,readValidated=false;
 const selections=initialSelectors.getAll('proposalOperation'),invalidSelection=selections.length>1||selections.length===1&&!uuid(selections[0]);
 if(!invalidSelection)selected=selections[0]||null;
 function notice(text,error=false){get('status').textContent=text;get('status').classList.toggle('error',error);}
 function detail(text){get('error').textContent=text||'';get('details').hidden=!text;}
 function retain(value){
  try{if(value)sessionStorage.setItem(storageKey,JSON.stringify({version:1,taskId,operation:selected,pending:value}));else sessionStorage.removeItem(storageKey);return true;}
  catch{storageBroken=true;notice(t('Recovery could not be retained. Keep this page open; no new save will be sent.','无法保留恢复记录，请保持本页打开；不会发送新的保存。'),true);controls();return false;}
 }
 function validPending(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  if(value.kind==='adoption')return typeof value.submission==='string'&&value.submission.length<160&&digest(value.requestDigest)&&value.input?.submission===value.submission&&value.input?.source?.operation===selected&&digest(value.input.expectedProposalDigest)&&digest(value.input.expectedPreviewDigest);
  return value.kind==='investigation'&&uuid(value.id)&&value.body?.id===value.id&&value.body?.requirement?.operation===selected&&digest(value.body?.expectedProposalDigest);
 }
 const matchesAgreement=value=>value&&digest(value.configDigest)&&digest(value.contractDigest)&&value.configDigest===agreement()?.workspace?.configDigest&&value.contractDigest===agreement()?.contractDigest;
 const revision=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
 const savedBasis=()=>t('This is the retained source of the saved understanding; implementation and acceptance still need separate evidence.','这是已保存需求理解的来源记录；实施与验收仍需各自证据。');
 function clearNext(){preparedInvestigation=null;get('next').hidden=true;get('next').removeAttribute('href');}
 function showSaved(){
  clearNext();saved=true;preview=null;canLeaveChanged=false;get('basis').textContent=savedBasis();notice(t('Requirement understanding recorded. Continue with this saved version; no implementation or acceptance was performed.','需求理解已记录。后续将使用此保存版本；本次未实施或验收。'));detail('');get('next').hidden=false;get('next').href=base+'/work#delivery=prepare&focus=build';get('next').textContent=t('Prepare delivery from this requirement','按此需求准备交付');controls();
 }
 async function restoreSaved(data,version){
  const current=agreement(),reference=current?.task?.requirementAdoption;if(!reference)return false;
  const expected={revision:reference.revision,digest:reference.digest,contractDigest:current.contractDigest};
  if(!revision(expected.revision)||!digest(expected.digest)||!digest(expected.contractDigest))throw Error(t('The saved understanding reference could not be checked.','已保存需求理解的引用暂不可核对。'));
  const result=await request('/api/agreement/proposals/submissions/'+encodeURIComponent(expected.revision));if(version!==generation)return true;
  const latest=agreement(),adoption=result.adoption;
  if(result.taskId!==taskId||result.submission!==expected.revision||result.reference?.revision!==expected.revision||result.reference?.digest!==expected.digest||result.contractDigest!==expected.contractDigest||latest?.contractDigest!==expected.contractDigest||latest?.task?.requirementAdoption?.revision!==expected.revision||latest?.task?.requirementAdoption?.digest!==expected.digest||adoption?.taskId!==taskId||adoption?.submission!==expected.revision||!uuid(adoption?.source?.operation)||!digest(adoption?.proposalDigest)||!digest(result.requestDigest)||adoption.requestDigest!==result.requestDigest)throw Error(t('The retained adoption no longer matches the current requirement. The original proposal is kept for inspection.','保留的采用记录与当前需求不再匹配，原建议仍保留供核对。'));
  if(adoption.source.operation!==selected)return false;
  if(result.state!=='saved'||result.saved!==true||adoption.proposalDigest!==data.proposalDigest)throw Error(result.issue||t('This proposal is retained as history; its adoption is not the unchanged current requirement.','这份建议作为历史保留，其采用结果并非未变化的当前需求。'));
  readValidated=false;showSaved();return true;
 }
 function controls(){
  const enabled=!busy&&!pending&&!storageBroken;onLock?.(Boolean(pending)||storageBroken);
  get('save').hidden=!read||read.proposal.questions.length>0||saved;
  get('save').disabled=!enabled||!preview||!matchesAgreement(preview)||!agreement()?.allowTaskWrites||dirty();
  get('investigate').hidden=!read?.proposal.questions.length||saved||!!preparedInvestigation;
  get('investigate').disabled=!enabled||!!preparedInvestigation||!readValidated||read?.current!=='current'||!matchesAgreement(read)||!agreement()?.allowTaskWrites||dirty();
  get('retry').hidden=!selected||saved;get('retry').disabled=!enabled;
  get('recover').hidden=!pending;get('recover').disabled=busy||storageBroken;get('leave-changed').hidden=!canLeaveChanged;get('leave-changed').disabled=busy||storageBroken;get('current').hidden=!pending;get('current').href=base+'/';
  get('generate').hidden=!!pending||saved;get('generate').href=base+'/work#purpose=requirement&focus=contract';
  get('generate').textContent=read?t('Update this understanding','更新需求理解'):t('Let AI understand this requirement','让 AI 梳理需求');
  get('history').disabled=!enabled;
  get('blocked').hidden=!dirty();get('blocked').textContent=t('You have unfinished requirement edits. Keep those edits; finish reviewing them before adopting another understanding.','还有未完成的需求编辑，请保留并先处理这些修改，再采用另一份需求理解。');
  for(const button of get('candidates').querySelectorAll('button'))button.disabled=!enabled;
 }
 function render(){
  get('content').hidden=!read;if(!read){controls();return;}
  const proposal=read.proposal;get('summary').textContent=proposal.summary;get('outcome').textContent=proposal.agreement.outcome;get('title').textContent=proposal.agreement.title;
  for(const [key,label] of [['scope',t('Included behavior','包含的行为')],['invariants',t('Behavior to preserve','必须保持的行为')],['nonGoals',t('Outside this requirement','本次不包含')]]){
   const section=get(key);section.replaceChildren();if(!proposal.agreement[key]?.length){section.hidden=true;continue;}section.hidden=false;section.append(node('h3',label));const list=node('ul');for(const value of proposal.agreement[key])list.append(node('li',value));section.append(list);
  }
  get('verification').replaceChildren();
  if(proposal.verification){get('verification').append(node('h3',t('Proposed acceptance','拟议验收')));for(const claim of proposal.verification.claims||[])get('verification').append(node('p',typeof claim==='string'?claim:claim.description||claim.title||claim.id));}
  if(proposal.scenarios?.length){get('verification').append(node('h3',t('Consumer scenarios','业务场景')));for(const scene of proposal.scenarios)get('verification').append(node('p',scene.title||scene.id));}
  get('questions').replaceChildren();for(const question of proposal.questions)get('questions').append(node('li',question));
  get('questions-block').hidden=!proposal.questions.length;
  get('questions-label').textContent=t('System investigation remaining · ','系统仍需查证 · ')+proposal.questions.length;
  get('basis').textContent=saved?savedBasis():readValidated&&read.current==='current'?t('Original reply and current inputs match. This is a proposed interpretation, not implementation or acceptance.','原回复与当前输入匹配。这是拟议理解，不代表已实施或验收。'):t('This is a historical proposal. Its current inputs changed or could not be checked; it cannot be adopted.','这是历史建议，当前依据已变化或暂不可核对，不能采用。');
  get('sources').replaceChildren();for(const result of read.citations||[]){const ref=result.citation;get('sources').append(node('li',(ref.kind==='intake'?t('Original request text','原始需求文字'):(ref.source?ref.source+' · ':'')+ref.path)+' · '+({current:t('bytes match','字节匹配'),changed:t('changed','已变化'),unavailable:t('unavailable','暂不可读')}[result.state]||result.state)+(result.issue?' · '+result.issue:'')));}
  get('raw').textContent=read.rawReply||'';get('original').href=base+'/agent#operation='+encodeURIComponent(selected);
  get('changes').replaceChildren();
  if(preview){
   const before=agreement().task,after=preview.candidate;
   for(const [field,label] of [['title',t('Name','名称')],['outcome',t('Intended result','目标结果')],['scope',t('Scope','范围')],['invariants',t('Preserved behavior','保持的行为')],['nonGoals',t('Excluded work','排除的工作')],['claims',t('Acceptance claims','验收声明')],['defaultClaim',t('Default acceptance claim','默认验收声明')],['obligations',t('Required checks and observations','所需检查与观察')],['scenarios',t('Scenarios','场景')]]){
    if(JSON.stringify(before[field]??null)===JSON.stringify(after?.[field]??null))continue;
    const row=node('details'),title=node('summary',label),old=node('pre',JSON.stringify(before[field]??null,null,2)),next=node('pre',JSON.stringify(after?.[field]??null,null,2));row.append(title,node('strong',t('Saved before','此前保存')),old,node('strong',t('Proposed','拟议变化')),next);get('changes').append(row);
   }
  }
  get('changes-block').hidden=!preview;controls();
 }
 async function inspect(){
  if(!selected||busy||pending||storageBroken)return;const version=++generation;busy=true;preview=null;saved=false;readValidated=false;clearNext();render();controls();notice(t('Reading the original understanding and checking its sources…','正在读取原始需求理解并核对来源…'));detail('');
  try{
   const data=await request('/api/agreement/proposals/read',{method:'POST',body:JSON.stringify({operation:selected})});
   if(version!==generation)return;
   if(data.proposal?.kind!=='clinx-requirement-proposal'||data.proposal.taskId!==taskId||data.origin?.operation!==selected||!digest(data.proposalDigest)||!['current','changed','unavailable'].includes(data.current)||!data.proposal.agreement||!Array.isArray(data.proposal.questions))throw Error(t('The returned proposal identity does not match this request.','返回的建议身份与本次请求不符。'));
   read=data;readValidated=true;render();detail(data.issue||(data.issues||[]).join('\n'));
   if(await restoreSaved(data,version))return;
   if(data.current!=='current'){notice(t('The original proposal is retained. Update it against the current requirement before adoption.','原建议仍保留，请根据当前需求更新后再采用。'),true);return;}
   if(!matchesAgreement(data))throw Error(t('The saved requirement changed after this page loaded. Read the saved requirement again before adopting.','页面载入后已保存需求发生变化，请先重新读取当前需求，再采用建议。'));
   if(data.proposal.questions.length){notice(t('Some facts still need investigation. You do not need to turn them into form answers.','还有事实需要继续查证，无需把这些问题逐项填成表单答案。'));return;}
   const next=await request('/api/agreement/proposals/preview',{method:'POST',body:JSON.stringify({source:{operation:selected}})});
   if(version!==generation)return;
   if(next.proposalDigest!==data.proposalDigest||next.configDigest!==data.configDigest||next.contractDigest!==data.contractDigest||!matchesAgreement(next)||!digest(next.previewDigest)||!digest(next.requestDigest)||next.saveInput?.submission!==next.submission||next.saveInput?.source?.operation!==selected||next.saveInput?.expectedProposalDigest!==data.proposalDigest||next.saveInput?.expectedPreviewDigest!==next.previewDigest)throw Error(t('The proposed changes no longer match the inspected source. Read them again.','拟议变化与刚才读取的原件不再一致，请重新核对。'));
   preview=next;render();notice(t('Review the proposed behavior below. Adopt it when it matches your requirement; no fields need to be copied.','以下是根据原需求整理的理解。符合预期即可采用，无需逐项填写。'));
  }catch(error){if(version===generation){preview=null;readValidated=false;render();notice(t('This understanding cannot be adopted yet. The original requirement is retained.','这份理解暂不能采用，原需求仍保留。'),true);detail(error.message);}}
  finally{if(version===generation){busy=false;controls();}}
 }
 function settled(result,original){
  if(result.taskId!==taskId||result.submission!==original.submission||result.requestDigest&&result.requestDigest!==original.requestDigest)throw Error(t('The recovery record does not match the original submission.','恢复记录与原提交不符。'));
  if(result.state==='saved'&&result.saved===true&&result.requestDigest===original.requestDigest){
   if(!retain(null))return;pending=null;showSaved();afterSave?.();controls();return;
  }
  canLeaveChanged=result.state==='changed'&&result.requestDigest===original.requestDigest;notice(t('The original submission is retained. Its current result needs inspection; nothing was resubmitted.','原提交已保留，当前结果仍需核对；未重新提交。'),true);detail(result.issue||result.state);controls();
 }
 async function save(){
  if(busy||pending||storageBroken||!preview||!matchesAgreement(preview)||!agreement()?.allowTaskWrites||dirty())return;
  const original={kind:'adoption',submission:preview.submission,requestDigest:preview.requestDigest,input:preview.saveInput};
  if(!validPending(original)||!retain(original))return;pending=original;busy=true;controls();notice(t('Recording this understanding…','正在记录这份需求理解…'));
  try{settled(await request('/api/agreement/proposals/save',{method:'POST',body:JSON.stringify(original.input)}),original);}
  catch(error){notice(t('The save is unconfirmed. Check this same submission; do not send it again.','保存尚未确认，请核对同一次提交，不要重发。'),true);detail(error.message);}
  finally{busy=false;controls();}
 }
 function investigationReady(result,original){
  if(result.taskId!==taskId||result.selection?.id!==original.id||!digest(result.selection.digest)||result.request?.requirement?.operation!==selected||result.request?.expectedProposalDigest!==original.body.expectedProposalDigest)throw Error(t('The prepared investigation does not match these original questions.','准备的调查与原始问题不符。'));
  if(!retain(null))return;pending=null;preparedInvestigation={operation:selected,proposalDigest:original.body.expectedProposalDigest,selection:{id:result.selection.id,digest:result.selection.digest}};const query=new URLSearchParams({purpose:'investigate',focus:'discover',investigation:JSON.stringify(preparedInvestigation.selection)});get('next').href=base+'/work#'+query;get('next').textContent=t('Continue this investigation','继续这次调查');get('next').hidden=false;notice(t('These exact questions and sources are prepared. Continue in the AI session; no work has been sent.','已准备这组准确问题与来源，可继续到 AI 会话；尚未发送工作。'));detail('');controls();try{location.assign(get('next').href);}catch(error){notice(t('The investigation is prepared. This page could not open its destination; use the retained investigation link to continue.','调查已准备完成。本页未能打开目标页面，可使用保留的调查入口继续。'),true);detail(error.message);}
 }
 async function investigate(){
  if(busy||pending||storageBroken||preparedInvestigation||!readValidated||read?.current!=='current'||!matchesAgreement(read)||!read.proposal.questions.length||!agreement()?.allowTaskWrites||dirty())return;
  const id=crypto.randomUUID(),original={kind:'investigation',id,body:{id,requirement:{operation:selected},expectedProposalDigest:read.proposalDigest}};
  if(!retain(original))return;pending=original;busy=true;controls();
  try{investigationReady(await request('/api/investigations/inputs',{method:'POST',body:JSON.stringify(original.body)}),original);}
  catch(error){notice(t('Investigation preparation is unconfirmed. Check the original preparation before doing anything else.','调查准备尚未确认，请先核对原准备结果。'),true);detail(error.message);}
  finally{busy=false;controls();}
 }
 async function recover(){
  if(busy||!pending||storageBroken)return;const original=pending;busy=true;controls();notice(t('Checking the original submission…','正在核对原提交…'));
  try{if(original.kind==='adoption')settled(await request('/api/agreement/proposals/submissions/'+encodeURIComponent(original.submission)),original);else investigationReady(await request('/api/investigations/inputs/'+encodeURIComponent(original.id)),original);}
  catch(error){notice(t('The original result remains unconfirmed. Its identity is retained and nothing was resent.','原结果仍待核对，已保留身份，未重新发送。'),true);detail(error.message);}
  finally{busy=false;controls();}
 }
 async function candidates(){
  if(busy||pending||storageBroken)return;busy=true;controls();
  try{const data=await request('/api/agreement/proposals');if(data.taskId!==taskId||!Array.isArray(data.candidates))throw Error(t('Proposal history identity mismatch.','建议历史身份不符。'));get('candidates').replaceChildren();for(const item of data.candidates){if(!uuid(item.operation))continue;const row=node('div'),button=node('button',t('Read this understanding','读取这次理解'));button.type='button';button.onclick=()=>{if(busy||pending||storageBroken)return;selected=item.operation;history.replaceState(null,'',location.pathname+'#proposalOperation='+selected);read=null;preview=null;void inspect();};row.append(node('span',item.createdAt+' · '+item.state),button);get('candidates').append(row);}notice(data.candidates.length?t('Choose the exact result to inspect. None has been adopted.','请选择要核对的准确结果，尚未采用。'):t('No requirement understanding was found in this page of history.','本页历史中没有需求理解结果。'));detail((data.issues||[]).map(value=>JSON.stringify(value)).join('\n')+(data.truncated?t('\nThe list is partial. Open the result from its original AI work.','\n列表未覆盖全部结果，可从原 AI 工作打开准确结果。'):''));}
  catch(error){notice(t('Could not read understanding history.','未能读取需求理解历史。'),true);detail(error.message);}
  finally{busy=false;controls();}
 }
 get('leave-changed').onclick=()=>{if(busy||!canLeaveChanged||!pending||!retain(null))return;pending=null;location.assign(base+'/agreement');};get('save').onclick=save;get('investigate').onclick=investigate;get('retry').onclick=inspect;get('recover').onclick=recover;get('history').onclick=candidates;
 return {update(){
  if(!agreement()?.task)return;get('section').hidden=false;controls();if(initialized)return;initialized=true;
  if(invalidSelection){notice(t('This understanding link is invalid. Open the exact result from its AI work.','需求理解链接无效，请从原 AI 工作打开准确结果。'),true);return;}
  try{const raw=sessionStorage.getItem(storageKey);if(raw){if(raw.length>32768)throw Error();const value=JSON.parse(raw);if(value.version!==1||value.taskId!==taskId||!uuid(value.operation))throw Error();if(selected&&selected!==value.operation){storageBroken=true;notice(t('Another understanding has an unconfirmed submission in this tab. Return to that original result before changing it.','本标签页另一份需求理解仍有未确认提交，请先返回原结果核对。'),true);get('resume-original').href=base+'/agreement#proposalOperation='+value.operation;get('resume-original').hidden=false;controls();return;}selected=value.operation;if(!validPending(value.pending))throw Error();pending=value.pending;void recover();return;}}
  catch{storageBroken=true;notice(t('The retained submission could not be read. It was not removed or replayed. Keep this page and inspect the original task history.','保留的提交记录不可读，未删除或重放，请保留本页并核对原任务历史。'),true);controls();return;}
  if(selected)void inspect();
 }};
}
`;

export function requirementProposalHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="rp-section" class="requirement-proposal" hidden>
<h2>${t('Requirement understanding', '需求理解')}</h2>
<p id="rp-status" role="status" aria-live="polite"></p><a id="rp-resume-original" hidden>${t('Return to the original submission', '返回原提交')}</a>
<div id="rp-content" hidden><h3 id="rp-title"></h3><p id="rp-outcome"></p><details><summary>${t('Why AI proposed this understanding', '理解依据')}</summary><p id="rp-summary"></p><p id="rp-basis"></p><ul id="rp-sources"></ul><a id="rp-original">${t('Original AI work', '原 AI 工作')}</a><details><summary>${t('Original output', '原始输出')}</summary><pre id="rp-raw"></pre></details></details><div id="rp-scope"></div><div id="rp-invariants"></div><div id="rp-nonGoals"></div><div id="rp-verification"></div>
<details id="rp-questions-block" hidden><summary id="rp-questions-label"></summary><p>${t('These are questions for investigation, not fields for you to fill. Only genuine business decisions should require your answer.', '这些是需要调查的问题，不是要求你填写的字段。只有真正的业务判断才需要你回答。')}</p><ul id="rp-questions"></ul></details>
<details id="rp-changes-block" hidden><summary>${t('Changes to the saved requirement', '相对已保存需求的变化')}</summary><div id="rp-changes"></div></details></div>
<p id="rp-blocked" hidden></p><div class="rp-actions"><button id="rp-save" type="button" class="primary" hidden>${t('Adopt this understanding', '采用这份理解')}</button><button id="rp-investigate" type="button" class="primary" hidden>${t('Continue investigating', '继续查证')}</button><button id="rp-recover" type="button" hidden>${t('Check the original submission', '核对原提交')}</button><button id="rp-leave-changed" type="button" hidden>${t('Keep the historical record and read the current requirement', '保留历史记录，读取当前需求')}</button><a id="rp-current" hidden>${t('Inspect the current task', '查看当前任务')}</a><a id="rp-next" class="primary-link" hidden>${t('Continue with this requirement', '按此需求继续')}</a><a id="rp-generate">${t('Let AI understand this requirement', '让 AI 梳理需求')}</a><button id="rp-retry" type="button" hidden>${t('Read again', '重新读取')}</button></div>
<details id="rp-details" hidden><summary>${t('Read details', '读取详情')}</summary><pre id="rp-error"></pre></details>
<details><summary>${t('Earlier understanding', '此前的需求理解')}</summary><button id="rp-history" type="button">${t('Read history', '读取历史')}</button><div id="rp-candidates"></div></details></section>`;
}

export const requirementProposalCss = `.requirement-proposal{margin:20px 0;padding:22px;border:1px solid #e1dcec;border-radius:14px;background:#fbfaff}.requirement-proposal h2{margin-top:0}.requirement-proposal h3{font-size:16px;margin:14px 0 6px}.requirement-proposal p,.requirement-proposal li{white-space:pre-wrap;overflow-wrap:anywhere}.requirement-proposal details{margin:12px 0}.requirement-proposal summary{cursor:pointer;color:#616b7b}.requirement-proposal pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto;font-size:12px}.rp-actions{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:16px}.requirement-proposal .primary,.requirement-proposal .primary-link{color:white;background:#6550b5;border-color:#6550b5;text-decoration:none;font-weight:600}.requirement-proposal .primary-link{padding:9px 12px;border-radius:6px}.requirement-proposal [hidden]{display:none!important}.requirement-proposal .error{color:#a33b3b}#rp-candidates>div{display:flex;gap:12px;align-items:center;justify-content:space-between;margin:10px 0}#rp-candidates span{font-size:12px;color:#647084}`;
