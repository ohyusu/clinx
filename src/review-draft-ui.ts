// Private browser state, not a public evidence format or a server write operation.
// Included in the review page's hashed script so storage never authorizes execution.
export const reviewDraftScript = String.raw`
const reportDraftFields=['report-title','reporter','scenario','target','revision','target-environment','target-data','expected','actual','steps'];
const legacyReportDraftFields=reportDraftFields.filter(id=>id!=='target-environment'&&id!=='target-data');
const reportDraftKey='clinx-review-report-draft:'+token+':'+apiBase;
const reportDraftLimit=256*1024;
function draftNotice(text,error=false){$('report-draft-status').textContent=text;$('report-draft-status').classList.toggle('error',error);}
function recoveryIdentity(){const id=pendingReport?.id;$('report-recover-submission').hidden=!id;$('report-recover-submission').textContent=id?say('Inspect previous submission: ','核对上次提交：')+id:'';}
function reportDraftSnapshot(){return {version:1,fields:Object.fromEntries(reportDraftFields.map(id=>[id,$(id).value])),basis:reportBasis??null,references:reportReferences,pending:pendingReport?{id:pendingReport.id,reportedAt:pendingReport.reportedAt,observedTaskDigest:pendingReport.observedTaskDigest}:null};}
function parseReportDraft(raw){
 if(typeof raw!=='string'||new TextEncoder().encode(raw).byteLength>reportDraftLimit)throw new Error('Invalid draft size');
 const data=JSON.parse(raw),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const keys=(v,names)=>object(v)&&Object.keys(v).length===names.length&&names.every(k=>Object.hasOwn(v,k));
 const digest=v=>v===null||typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
 if(!keys(data,['version','fields','basis','references','pending'])||data.version!==1)throw new Error('Invalid draft fields');
 // Read the original version-1 shape without discarding an uncertain submission.
 // Missing target context stays blank; never infer it from the current scenario.
 if(keys(data.fields,legacyReportDraftFields))data.fields={...data.fields,'target-environment':'','target-data':''};
 if(!keys(data.fields,reportDraftFields)||!reportDraftFields.every(id=>typeof data.fields[id]==='string'&&data.fields[id].length<=16384))throw new Error('Invalid draft fields');
 if(data.fields.scenario&&!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(data.fields.scenario))throw new Error('Invalid draft scenario');
 if(data.basis!==null&&(!keys(data.basis,['digest'])||!digest(data.basis.digest)))throw new Error('Invalid draft context');
 if(!Array.isArray(data.references)||data.references.length>8)throw new Error('Invalid draft references');
 const paths=new Set();for(const r of data.references){
 const receipt=keys(r,['kind','path','sha256'])&&r.kind==='receipt'&&typeof r.path==='string'&&r.path.length<=4096&&r.path&&!r.path.includes('\0');
 const observation=keys(r,['kind','id','sha256'])&&r.kind==='observation'&&typeof r.id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(r.id);
 if((!receipt&&!observation)||typeof r.sha256!=='string'||!digest(r.sha256))throw new Error('Invalid draft reference');
 const key=r.kind+':'+(receipt?r.path:r.id);if(paths.has(key))throw new Error('Invalid draft reference');paths.add(key);
 }
 const p=data.pending;if(p!==null&&(!keys(p,['id','reportedAt','observedTaskDigest'])||typeof p.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.id)||typeof p.reportedAt!=='string'||p.reportedAt.length>64||!Number.isFinite(Date.parse(p.reportedAt))||!digest(p.observedTaskDigest)||!data.basis||p.observedTaskDigest!==data.basis.digest))throw new Error('Invalid submission identity');
 return data;
}
function persistReportDraft(){
 recoveryIdentity();if(!$('report-remember').checked)return true;
 try{const raw=JSON.stringify(reportDraftSnapshot());parseReportDraft(raw);sessionStorage.setItem(reportDraftKey,raw);draftNotice(pendingReport?say('Draft and submission identity retained. Inspect the original report ID to confirm whether it was published.','草稿与提交身份已保留，请核对原报告 ID 确认是否已经发布。'):say('Draft retained in this tab for this review session. It has not been published.','草稿已保留在此标签页的本次审阅会话中，尚未作为反馈发布。'));return true;}
 catch{draftNotice(say('Draft could not be retained. Keep this page open; retry storage or turn retention off before submitting.','无法保留草稿。请保持页面打开；提交前重试保留，或关闭此选项。'),true);return false;}
}
function forgetReportDraft(){
 try{sessionStorage.removeItem(reportDraftKey);draftNotice(say('No draft retained in this tab. Current form contents stay until reset or saved.','此标签页未保留草稿；当前填写内容在重置或保存反馈前仍保留。'));return true;}
 catch{draftNotice(say('Stored draft could not be removed. It may reappear on reload; inspect any previous report ID before submitting.','无法移除已存草稿，重载后可能再次出现；再次提交前请核对已有报告 ID。'),true);return false;}
}
function restoreReportDraft(){
 let raw;try{raw=sessionStorage.getItem(reportDraftKey);}catch{draftNotice(say('Tab storage unavailable. Draft recovery is not active.','标签页存储不可用，草稿恢复未启用。'),true);return;}
 if(raw===null)return;
 let data;try{data=parseReportDraft(raw);}catch{draftNotice(say('Stored draft is invalid or too large; it was not applied or deleted. Use Reset draft to explicitly remove it.','已存草稿格式错误或过大，未应用也未删除。可使用“重置草稿”显式移除。'),true);return;}
 for(const id of reportDraftFields){if(id==='scenario'&&data.fields[id]&&![...$('scenario').options].some(x=>x.value===data.fields[id]))$('scenario').append(option(data.fields[id],data.fields[id]));$(id).value=data.fields[id];}
 reportBasis=data.basis??undefined;reportReferences=data.references;pendingReport=data.pending;$('report-remember').checked=true;renderReportDraft();recoveryIdentity();
 draftNotice(pendingReport?say('Draft restored with an uncertain submission. Inspect its original report ID before retrying. No request was replayed.','已恢复草稿及结果未知的提交，请先核对原报告 ID 再重试。没有重放请求。'):say('Draft restored. Review its task context and evidence before saving feedback.','草稿已恢复，保存反馈前请核对任务依据和证据。'));
}
function resetReportDraft(){if(reportWriting)return;pendingReport=null;reportBasis=undefined;reportReferences=[];$('report-form').reset();$('report-remember').checked=false;forgetReportDraft();renderReportDraft();recoveryIdentity();window.clinxDraft?.reset('report-form');message(say('Draft reset; an uncertain previous submission may already exist. Inspect history before submitting again.','草稿已重置；结果不确定的上次提交可能已经存在，再次提交前请检查历史。'));}
`;
