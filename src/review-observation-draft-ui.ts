// Included in the task page's CSP-hashed script. Navigation only reads a pinned
// observation; an explicit action imports it into the existing unsaved draft.
export const reviewObservationDraftScript = String.raw`
let observationDraft,observationDraftRequest=0;
function clearObservationDraft(){observationDraftRequest++;observationDraft=undefined;$('observation-draft').hidden=true;$('observation-draft-detail').replaceChildren();$('observation-draft-add').disabled=true;}
async function loadObservationDraft(id,digest){
 clearObservationDraft();const request=observationDraftRequest,navigation=panelVersion;
 $('observation-draft').hidden=false;$('observation-draft-status').textContent=say('Checking the linked observation…','正在核对关联观察…');
 try{const data=await api('/api/observations/'+encodeURIComponent(id));if(request!==observationDraftRequest||navigation!==panelVersion)return;
 const entry=data.records[0];if(!entry?.record||entry.record.id!==id||entry.recordSha256!==digest)throw new Error(say('Observation changed or is unavailable. Inspect the original observation before preparing feedback.','观察已变化或不可读取；准备反馈前请重新核对原观察。'));
 observationDraft=entry;const o=entry.record.observation,parent=$('observation-draft-detail');
 for(const [label,value] of [[say('Observed summary','观察摘要'),o.summary],[say('Recorded outcome','记录的结果'),o.outcome],[say('Target / revision','目标 / 版本'),o.target.identity+' / '+o.target.revision],[say('Environment','环境'),o.target.environment||say('Not recorded','未记录')],[say('Data identity','数据身份'),o.target.dataIdentity||say('Not recorded','未记录')],[say('Observed by / time','观察者 / 时间'),o.observer+' / '+o.observedAt],[say('Archive integrity','归档完整性'),entry.integrity],[say('Local binding','本地绑定'),entry.localBinding]])details(parent,label,value);
 if(o.experience){details(parent,say('Recorded preview','记录的预览'),o.experience.title+' · '+o.experience.url);}
 for(const [label,value]of observationAssessmentRows(o.assessment,zh?'zh-CN':'en'))details(parent,label,value);
 for(const reason of entry.reasons)details(parent,say('Issue','问题'),reason);for(const limitation of o.limitations)details(parent,say('Limitation','限制'),limitation);
 const link=document.createElement('a');link.href=apiBase+'/observations#observation='+encodeURIComponent(id);link.textContent=say('Inspect original files','核对原始附件');parent.append(link);
 $('observation-draft-add').disabled=reportAccessDisabled||reportWriting;
 $('observation-draft-status').textContent=say('Read-only inspection. Add this record explicitly to the draft; nothing has been published. A saved outcome does not prove acceptance.','只读核对。明确选择后才将此记录带入草稿；尚未发布反馈，记录结果不证明验收通过。');
 }catch(error){if(request===observationDraftRequest&&navigation===panelVersion){observationDraft=undefined;$('observation-draft-detail').replaceChildren();$('observation-draft-add').disabled=true;$('observation-draft-status').textContent=error.message;}}
}
function draftFromObservation(){
 const entry=observationDraft;if(!entry||reportAccessDisabled||reportWriting)return;
 if(pendingReport){message(say('Inspect the uncertain submission before changing its evidence.','请先核对结果未知的提交，再更改其证据。'),true);return;}
 const record=entry.record,o=record.observation,basis=record.capturedInputs.taskDigest;
 if(reportBasis&&reportBasis.digest!==basis){message(say('This draft has a different task basis. Keep it, or explicitly reset it before starting from this observation.','当前草稿的任务依据不同。请保留草稿，或明确重置后再从此观察起草。'),true);return;}
 const existing=reportReferences.find(x=>x.kind==='observation'&&x.id===record.id);
 if(existing&&existing.sha256!==entry.recordSha256){message(say('The draft references different bytes for this observation. Inspect and explicitly remove the earlier reference first.','草稿已引用此观察的另一份字节；请先核对并显式移除原引用。'),true);return;}
 if(!existing&&reportReferences.length>=8){message(say('A report supports at most eight references.','一份报告最多引用八条证据。'),true);return;}
 if(!reportBasis)reportBasis={digest:basis};
 if(!existing)reportReferences.push({kind:'observation',id:record.id,sha256:entry.recordSha256});
 if(o.scenario&&!$('scenario').value){if(![...$('scenario').options].some(x=>x.value===o.scenario))$('scenario').append(option(o.scenario,o.scenario+say(' (historical observation scenario)','（历史观察场景）')));$('scenario').value=o.scenario;}
 if(!$('report-title').value.trim())$('report-title').value=say('Review observed behavior: ','核对观察行为：')+(o.experience?.title||record.id);
 if(!$('actual').value.trim())$('actual').value=o.summary;
 const targetFields=['target','revision','target-environment','target-data'];
 if(targetFields.every(id=>!$(id).value.trim())){const values=[o.target.identity,o.target.revision,o.target.environment||'',o.target.dataIdentity||''];targetFields.forEach((id,i)=>$(id).value=values[i]);}
 renderReportDraft();persistReportDraft();showPanel('report-panel');
 message(say('Observation attached to this unsaved draft. Existing text and target fields were preserved. Review the historical target and supply reporter, expected behavior and reproduction before saving.','观察已带入未保存草稿，已有文字与目标字段保持不变。请核对历史目标，补充报告者、预期行为和复现步骤后再保存。'));
}
$('observation-draft-add').addEventListener('click',draftFromObservation);
`;
