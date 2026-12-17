// Private browser draft and natural-language creation flow shared by the home and requirement pages.
// This uses the existing task intake API; retaining or restoring a draft never creates work.
export const requirementIntakeScript = String.raw`
function createRequirementIntake({token,locale,selectors=[],request,notice}){
 const say=(en,zh)=>locale==='zh-CN'?zh:en,key='clinx-text-draft:requirement:'+token+':/new',limit=256*1024;
 const fields=['task-id','intake-text','edit-title','edit-outcome','edit-scope','edit-mode','edit-invariants','edit-nonGoals','edit-authority'];
 const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 const keys=(value,names)=>object(value)&&Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
 const id=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value);
 function valid(value){return keys(value,['version','fields','sources','context','simple','configDigest','pending'])&&value.version===1&&keys(value.fields,fields)&&fields.every(name=>typeof value.fields[name]==='string'&&value.fields[name].length<=16384)&&id(value.fields['task-id'])&&typeof value.simple==='boolean'&&typeof value.pending==='boolean'&&typeof value.configDigest==='string'&&value.configDigest.length<=128&&Array.isArray(value.sources)&&value.sources.length<=256&&value.sources.every(value=>typeof value==='string'&&value.length<=96)&&Array.isArray(value.context)&&value.context.length<=128&&value.context.every(ref=>object(ref)&&Object.keys(ref).every(name=>['source','path','why','role','use'].includes(name))&&['path','why'].every(name=>typeof ref[name]==='string'&&ref[name].length<=16384)&&(!Object.hasOwn(ref,'source')||typeof ref.source==='string'&&ref.source.length<=96)&&(!Object.hasOwn(ref,'role')||['requirement','visual','reference','derived'].includes(ref.role))&&(!Object.hasOwn(ref,'use')||['include','exclude'].includes(ref.use)));}
 let current=null,read=false,blocked=false,busy=false,confirmed=false,inspection=null;
 const selected=selectors.length===1&&id(selectors[0])?selectors[0]:null,invalidSelector=selectors.length>0&&!selected;
 function issue(text){notice?.(text,true);}
 function payload(draft){return {expectedConfigDigest:draft.configDigest,expectedContractDigest:null,intake:{id:draft.fields['task-id'],text:draft.fields['intake-text'],sources:draft.sources,locale:locale==='zh-CN'?'zh-CN':'en'}};}
 function readDraft(){
  if(read)return current;read=true;
  if(invalidSelector){blocked=true;issue(say('This draft link is invalid. No other draft was selected. Open the original page to continue.','此草稿链接无效，没有改选其他草稿。请从原页面继续。'));return null;}
  try{const raw=sessionStorage.getItem(key);if(raw!==null){if(raw.length>limit)throw Error();const value=JSON.parse(raw);if(!valid(value))throw Error();current=value;}
   if(selected&&current?.fields['task-id']!==selected){blocked=true;issue(say('The selected draft is unavailable in this tab. No other draft was opened or replaced. Return to the original tab.','此标签页找不到指定草稿，没有打开或覆盖其他草稿。请回到原标签页。'));return null;}
   return current;
  }catch{blocked=true;issue(say('The retained draft is unavailable or invalid. It was not applied or overwritten.','已保留草稿不可用或格式错误，未应用或覆盖。'));return null;}
 }
 function fresh(text=''){return {version:1,fields:Object.fromEntries(fields.map(name=>[name,name==='task-id'?'task-'+crypto.randomUUID():name==='intake-text'?text:name==='edit-mode'?'implementation':''])),sources:[],context:[],simple:true,configDigest:'',pending:false};}
 function save(draft,knownNotRecorded=false){
  readDraft();if(blocked||confirmed)return false;
  if(!knownNotRecorded&&current?.pending&&(draft.fields?.['task-id']!==current.fields['task-id']||JSON.stringify(payload(draft))!==JSON.stringify(payload(current))||!draft.pending||draft.simple!==current.simple)){issue(say('The preceding save is unconfirmed. Inspect the same task before changing this request; its original text and identity are retained.','上次保存尚未确认。修改前请核对同一任务；原正文与标识仍保留。'));return false;}
  try{if(!valid(draft)||selected&&draft.fields['task-id']!==selected)throw Error();const raw=JSON.stringify(draft);if(raw.length>limit)throw Error();sessionStorage.setItem(key,raw);if(sessionStorage.getItem(key)!==raw)throw Error();current=JSON.parse(raw);inspection=null;return true;}
  catch{issue(say('Could not retain this draft. Keep the page open; no navigation or creation was sent.','无法保留草稿，请保持本页打开；没有跳转或提交创建。'));return false;}
 }
 function clear(){
  try{sessionStorage.removeItem(key);if(sessionStorage.getItem(key)!==null)throw Error();current=null;blocked=false;inspection=null;return true;}
  catch{issue(say('Could not remove the retained draft; it may reappear on reload. Inspect the same saved task before another submission.','无法移除已保留草稿，刷新后可能再次出现。再次提交前请核对同一已保存任务。'));return false;}
 }
 function canonical(value){if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(object(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';return JSON.stringify(value);}
 function originalTask(draft){const text=draft.fields['intake-text'];return {version:1,id:draft.fields['task-id'],title:Array.from((text.trim().split(/[\r\n\u2028\u2029]/,1)[0]||'').replace(/\s+/g,' ')).slice(0,80).join(''),outcome:text,intake:{text,state:'needs-review'},sources:draft.sources,invariants:[],authority:[],decisions:[],context:[],nonGoals:[],mode:'design',scope:[locale==='zh-CN'?'梳理原始需求，提出可审阅的改动范围、待澄清问题与验收草案。':'Clarify the original request and propose scope, open questions and acceptance criteria for review.']};}
 function destination(draft){return '/tasks/'+encodeURIComponent(draft.fields['task-id'])+'/work#delivery=prepare&focus=build';}
 function finish(result,draft){if(result?.task!==draft.fields['task-id'])throw Error(say('The response did not confirm this task. Keep its original identity and inspect the preceding save.','返回结果未确认这项任务。请保留原标识并核对上次保存。'));confirmed=true;const cleared=clear();return {state:'saved',result,cleared,href:destination(draft)};}
 async function sendOriginal(draft,retry){
  busy=true;inspection=null;
  try{return finish(await request('/api/tasks',{method:'POST',body:JSON.stringify(payload(draft))}),draft);}
  catch(error){
   // This exact error is thrown before addTask writes, both before and inside its lock.
   // A later retry conflict cannot prove whether the original uncertain request wrote.
   if(!retry&&error.status===409&&error.message==='Workspace configuration changed since inspection; reload before saving'){
    if(save({...draft,pending:false},true))error.intakeRejected=true;
   }
   throw error;
  }finally{busy=false;}
 }
 async function submit(draft){
  readDraft();if(busy||blocked||confirmed)return null;
  if(current?.pending||draft.pending){issue(say('The preceding save is unconfirmed. Inspect its original task before another submission.','上次保存尚未确认，请先核对原任务；不会再次提交。'));return null;}
  if(!draft.simple||!draft.fields['intake-text'].trim()||!draft.sources.length||!/^[a-f0-9]{64}$/.test(draft.configDigest))throw Error(say('Review the request and connected projects before saving.','保存前请核对需求和已接入工程。'));
  const pending={...draft,pending:true};if(!save(pending))return null;return sendOriginal(pending,false);
 }
 async function inspectOriginal(){
  readDraft();if(busy||blocked||confirmed||!current?.pending||!current.simple)return null;
  const draft=JSON.parse(JSON.stringify(current)),identity=JSON.stringify(payload(draft));busy=true;inspection=null;
  try{
   const result=await request('/tasks/'+encodeURIComponent(draft.fields['task-id'])+'/api/agreement');
   if(!current?.pending||JSON.stringify(payload(current))!==identity)return null;
   if(/^[a-f0-9]{64}$/.test(result?.contractDigest||'')&&canonical(result.task)===canonical(originalTask(draft)))return finish({task:draft.fields['task-id']},draft);
   return {state:'different',canRetryOriginal:false,message:say('The original task was read, but its content differs from this request. Open that task to inspect its history; this draft was not cleared.','已读取原任务，但当前内容与本次请求不同。请打开原任务核对历史；没有清除草稿。'),taskHref:'/tasks/'+encodeURIComponent(draft.fields['task-id'])+'/agreement'};
  }catch(error){
   if(!current?.pending||JSON.stringify(payload(current))!==identity)return null;
   const canRetryOriginal=error.status===400||error.status===404;
   inspection={identity,canRetryOriginal};
   return {state:'unknown',canRetryOriginal,message:say('The original save has not been confirmed. ','原保存仍未确认。')+error.message,draft};
  }finally{busy=false;}
 }
 async function retryOriginal(){
  readDraft();if(busy||blocked||confirmed||!current?.pending||!current.simple||!inspection?.canRetryOriginal||inspection.identity!==JSON.stringify(payload(current)))return null;
  // Explicit retry keeps the original ID and byte-equivalent request. addTask compares
  // canonical content under its lock and uses writeNew; it never overwrites another task.
  return sendOriginal(JSON.parse(JSON.stringify(current)),true);
 }
 function handoff(draft,path){if(busy||draft.pending||confirmed)return null;if(!save(draft))return null;return path+'#intake='+encodeURIComponent(draft.fields['task-id']);}
 return {read:readDraft,fresh,save:draft=>save(draft),clear,submit,inspectOriginal,retryOriginal,handoff,get current(){return current;},get blocked(){return blocked;},get busy(){return busy;},get confirmed(){return confirmed;}};
}
`;
