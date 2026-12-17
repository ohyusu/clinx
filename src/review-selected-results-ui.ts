// A presentation of the exact report references, separate from task-wide history.
export const selectedResultsScript = String.raw`
function selectedDeliveryResultsView(data){
 const empty={present:false,report:null,delivery:null,records:[],issue:''},value=data?.selectedDelivery;
 if(!value)return empty;
 const invalid=t('This work’s selected materials could not be verified. Read its original work or refresh the results.','本次工作选定的材料无法核对，请查看原工作或刷新结果。');
 const bad=issue=>({...empty,present:true,issue:typeof issue==='string'&&issue?issue:invalid});
 if(value.issue)return bad(value.issue);
 const work=data.work,report=value.report,uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v),digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),text=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
 if(!uuid(value.operation)||value.operation!==data.selection.work||work?.request?.input?.id!==value.operation||work.state!=='completed'||work.result?.id!==value.operation||work.result.state!=='completed'||work.result.error!==null||work.connected||work.pending?.length!==0||work.continuationIssue||work.outputIssue||work.nativeRecoveryIssue||!uuid(value.delivery)||!digest(value.progressDigest)||!report||![1,2,3].includes(report.version)||report.kind!=='clinx-delivery-progress'||report.taskId!==work.request.taskId||report.operation!==value.operation||report.delivery!==value.delivery||report.basisDigest!==work.request.input.expectedDigest||!['review','continue','blocked'].includes(report.disposition)||!text(report.summary,4096)||!Array.isArray(report.remaining)||report.remaining.length>16||report.remaining.some(v=>!text(v,2048))||!Array.isArray(report.blockers)||report.blockers.length>16||report.blockers.some(v=>!v||!['decision','access','conflict','unknown'].includes(v.kind)||!text(v.description,2048)))return bad();
 const references=report.version===1?[]:report.results||[],selected=value.results;
 if(!Array.isArray(references)||references.length>8||references.some(v=>!v||!uuid(v.id)||!digest(v.sha256)))return bad();
 if(!references.length)return selected===null?{...empty,present:true,report,delivery:value.delivery}:bad();
 if(!selected||selected.operation!==value.operation||selected.progressDigest!==value.progressDigest||selected.meaning!=='agent-selected-observations'||selected.businessAcceptance!=='not-evaluated'||!Array.isArray(selected.records)||selected.records.length!==references.length)return bad();
 const ids=new Set();for(let i=0;i<selected.records.length;i++){
  const row=selected.records[i],reference=row?.reference,observation=row?.observation;
  if(!reference||reference.id!==references[i].id||reference.sha256!==references[i].sha256||ids.has(reference.id)||!['intact','invalid','not-checked'].includes(row.integrity)||!['matches','changed','unknown'].includes(row.localBinding)||row.remoteState!=='not-checked'||!Array.isArray(row.issues)||row.issues.some(v=>!text(v,2048))||observation!==null&&(!observation||!text(observation.summary,16384)||!['pass','fail','inconclusive'].includes(observation.outcome)||!text(observation.target?.identity,16384)||!text(observation.target?.revision,16384)||observation.experience!==undefined&&!materialExperience(row)))return bad();
  ids.add(reference.id);
 }
 return {present:true,report,delivery:value.delivery,records:selected.records,issue:''};
}
function selectedResultsNeedAttention(view){return !!view.report&&(view.report.disposition!=='review'||view.report.remaining.length>0||view.report.blockers.length>0);}
function selectedResultPreview(row){return row.observation&&row.integrity==='intact'&&row.localBinding==='matches'?materialExperience(row):null;}
function selectedResultsNextAction(data,state,candidateReady){
 if(!['select-run','check-plan','requirements','scenarios','recheck','conditions','scope'].includes(state.next))return null;
 const view=selectedDeliveryResultsView(data),knownFailure=data.delivery.receipt.verdict?.decision==='failed'||['failed','interrupted','not-started'].includes(data.work?.state)||view.records.some(row=>row.observation?.outcome==='fail');
 if(knownFailure||view.issue)return null;
 if(selectedResultsNeedAttention(view))return [t('This delivery still needs attention','本次交付仍有事项待处理'),t('The report retains unfinished work or dependencies. Open the same delivery to review its current progress and any decisions.','报告仍记录未完成工作或依赖，请回到同一次交付核对当前进展与所需决定。'),t('Review this delivery','核对本次交付'),base+'/work#delivery='+encodeURIComponent(view.delivery)];
 if(candidateReady)return [t('Try the selected result','体验这次成果'),t('Open a component above and describe any problem there. Check conclusions and acceptance scope remain visible below.','打开上方对应端即可体验，遇到问题可原位反馈。检查结论与验收范围仍在下方保留。'),t('View this result','查看这次成果'),'#candidate-results'];
 if(view.records.some(selectedResultPreview))return [t('Open this work’s recorded preview','打开本次工作记录的预览'),t('The completed report selected the preview and materials above. Its current deployment and business acceptance still need review.','已结束报告明确选择了上方预览与材料，当前部署和业务验收仍需核对。'),t('View selected preview','查看本次预览'),'#selected-results'];
 if(view.records.some(row=>row.observation&&row.integrity==='intact'))return [t('Review this work’s materials','查看本次工作选定的材料'),t('Read the exact reports or evidence selected by this work. These materials do not establish a runnable result or acceptance.','直接读取本次工作选定的报告或证据；这些材料不代表已有可运行成果或验收通过。'),t('Read selected materials','阅读本次材料'),'#selected-results'];
 return null;
}
function renderSelectedMaterial(data,row,parent){
  const observation=row.observation,experience=observation?materialExperience(row):null,preview=selectedResultPreview(row),card=node('article',undefined,'available-material selected-result');
  card.dataset.observation=row.reference.id;card.dataset.kind=experience?'preview':observation?'material':'unavailable';card.dataset.outcome=observation?.outcome||'unknown';
  card.append(node('small',experience?t('Preview','预览'):observation?t('Report and evidence','报告与证据'):t('Material unavailable','材料暂不可用'),'selected-result-kind'));
  card.append(node('h3',experience?.title||(observation?t('Recorded material','已记录材料'):t('Original material could not be read','原材料无法读取'))));
  if(observation&&(!experience||observation.summary!==experience.title)){const body=node('div',undefined,'selected-material-body');renderMessageBody(body,observation.summary);card.append(body);}
  const integrity={intact:t('Archive intact','归档完整'),invalid:t('Archive damaged','归档损坏'),'not-checked':t('Archive not verified','归档未核对')},binding={matches:t('Local inputs match','本地输入匹配'),changed:t('Local inputs changed','本地输入已变化'),unknown:t('Local applicability unknown','本地适用性未知')};
  if(row.integrity!=='intact'||row.localBinding!=='matches'||observation?.outcome==='fail')card.append(node('p',[row.integrity!=='intact'?integrity[row.integrity]:'',row.localBinding!=='matches'?binding[row.localBinding]:'',observation?.outcome==='fail'?t('The recorded check failed','已记录检查未通过'):''].filter(Boolean).join(' · '),'material-limit'));
  for(const issue of row.issues)card.append(node('p',issue,'material-limit'));
  const actions=node('div',undefined,'material-actions'),active=event=>{if(currentResults!==data||!card.isConnected){event?.preventDefault();return false;}return true;};
  if(preview){const open=link(actions,t('Open preview','打开预览'),preview.url,'material-preview');open.target='_blank';open.rel='noopener noreferrer';open.onclick=active;}
  else if(experience)card.append(node('p',t('This preview needs intact originals and matching local inputs before opening. Inspect the original record.','此预览须先核对原件完整且本地输入一致，请查看原记录。'),'material-limit'));
  const details=node('details',undefined,'selected-result-details');details.append(node('summary',t('Source and checks','来源与检查')));
  details.append(node('p',integrity[row.integrity]+' · '+binding[row.localBinding],'material-outcome'));
  if(observation){
   details.append(node('p',(labels[observation.outcome]||observation.outcome)+' · '+observation.target.identity+' · '+observation.target.revision));
   if(observation.artifacts?.length)details.append(node('small',observation.artifacts.length+t(' recorded attachments · open the original record to read them',' 份已记录附件 · 打开原记录阅读')));
  }
  details.append(node('p',t('Exact material: ','准确材料：')+row.reference.id+' · '+row.reference.sha256,'selected-result-identity'));
  const original=link(preview?details:actions,preview?t('Read original material','阅读原材料'):t('Read report','阅读报告'),base+'/observations#observation='+encodeURIComponent(row.reference.id),'selected-result-original');original.onclick=active;
  if(observation&&data.capabilities?.allowFeedback){const feedback=link(actions,t('Request changes','提出修改'),base+'/#observation='+encodeURIComponent(row.reference.id)+'&observation-digest='+row.reference.sha256,'selected-result-feedback');feedback.onclick=event=>{if(!active(event))return;event.preventDefault();return startResultIssue({kind:'observation',id:row.reference.id,sha256:row.reference.sha256},experience?.title||observation.summary,card);};}
  card.append(actions);
  if(experience)card.append(node('small',t('Recorded link; current availability and deployed version are not checked.','已记录入口；当前可用性与部署版本未核对。'),'material-entry-note'));
  card.append(details);parent.append(card);
}
function clearSelectedResults(){ $('selected-results').hidden=true;$('selected-results-list').replaceChildren();$('selected-results-summary').textContent='';$('selected-results-status').textContent='';$('selected-results-progress').replaceChildren(); }
function renderSelectedResults(data){
 const view=selectedDeliveryResultsView(data),box=$('selected-results'),parent=$('selected-results-list'),attention=$('selected-results-progress');
 parent.replaceChildren();attention.replaceChildren();box.hidden=!view.present||!view.issue&&!view.records.length&&!selectedResultsNeedAttention(view);
 $('selected-results-summary').textContent=view.report?.summary||'';$('selected-results-status').textContent=view.issue;
 if(box.hidden)return;
 if(selectedResultsNeedAttention(view)){
  attention.append(node('strong',t('Remaining work and dependencies','剩余工作与依赖')));
  const items=node('ul');for(const item of view.report.remaining)items.append(node('li',item));for(const blocker of view.report.blockers)items.append(node('li',blocker.description));attention.append(items);
  link(attention,t('Read current delivery progress','查看当前交付进展'),base+'/work#delivery='+encodeURIComponent(view.delivery),'result-link');
 }
 for(const row of view.records)renderSelectedMaterial(data,row,parent);
}
`;

export function selectedResultsHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="selected-results" class="result-panel" tabindex="-1" hidden aria-labelledby="selected-results-title"><h2 id="selected-results-title">${t('Results and materials', '本次成果与材料')}</h2><p id="selected-results-summary"></p><p id="selected-results-status" role="status" aria-live="polite"></p><div id="selected-results-progress"></div><div id="selected-results-list" class="available-materials-list"></div><details class="result-source-details"><summary>${t('About these materials', '材料来源与范围')}</summary><p class="result-footnote">${t('These exact references come from the completed work report. Reports and evidence remain distinct from experience entries; none establishes business acceptance.', '这些准确引用来自已结束工作报告。报告与证据和体验入口分别呈现，均不据此判定业务验收通过。')}</p></details></section>`;
}
export const selectedResultsCss =
  '#selected-results{scroll-margin-top:100px}#selected-results-status:empty,#selected-results-progress:empty{display:none}#selected-results-status:not(:empty),#selected-results-progress:not(:empty){padding:12px;margin-bottom:14px;border-radius:8px;background:#fff4e6;color:#805521}.selected-result[data-outcome=fail]{border-left:3px solid #ba4c48}.selected-result-kind{margin-bottom:6px}.selected-result h3{white-space:pre-wrap;font-size:18px;line-height:1.55;margin:6px 0 10px}.selected-result>.material-actions{margin:16px 0 10px}.selected-result-details{margin-top:14px;padding-top:10px;border-top:1px solid var(--wb-line,#e4e8ef);font-size:12px;color:var(--wb-muted,#687386)}.selected-result-details>summary{cursor:pointer}.selected-result-details p{margin:8px 0;overflow-wrap:anywhere}.selected-result-identity{font:11px/1.7 ui-monospace,monospace}.result-source-details{font-size:12px;color:var(--wb-muted,#687386);margin-top:20px}.result-source-details>summary{cursor:pointer}.selected-result .selected-result-feedback{font-weight:600}';
