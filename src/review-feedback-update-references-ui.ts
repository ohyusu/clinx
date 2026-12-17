// Evidence choices for the inline feedback editor. Discovery is not selection:
// only an explicit checkbox pins bytes, and later reads never replace that pin.
export const resultUpdateReferencesScript = String.raw`
let resultUpdateReferenceEpoch=0,resultUpdateReferenceSerial=0;
const resultUpdateReferenceRows=new Map();
const resultUpdateReferenceKey=ref=>ref.kind+':'+(ref.kind==='receipt'?ref.path:ref.id);
const resultUpdateReferenceDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function resetResultUpdateReferences(){
 resultUpdateReferenceEpoch++;resultUpdateReferenceRows.clear();
 $('result-update-reference-list').replaceChildren();$('result-update-reference-draft').value=JSON.stringify(resultUpdateDraft?.references||[]);
 $('result-update-reference-count').textContent='';
}
function resultUpdateReferencesEnabled(){const history=resultUpdateReferenceHistory();return !!resultUpdateDraft&&currentResults?.delivery?.task?.id===resultUpdateDraft.taskId&&!!currentResults?.capabilities?.allowFeedback&&!resultUpdateBusy&&!resultUpdateDraft.pending&&history?.latest?.sequence===resultUpdateDraft.baseSequence;}
function resultUpdateReferenceHistory(){return resultUpdateHistory?.id===resultUpdateDraft?.id&&resultUpdateHistory?.taskId===resultUpdateDraft?.taskId?resultUpdateHistory:null;}
function resultUpdateReferenceStatus(ref){
 const row=resultUpdateReferenceRows.get(resultUpdateReferenceKey(ref));
 if(!resultUpdateReferenceDigest(ref.sha256))return {supported:false,text:t('This saved choice has no byte identity. Remove it and inspect the record before selecting it again.','此保存的选择缺少字节身份，请移除并核对后重新选择。')};
 if(row?.assessment&&row.assessment.results===currentResults){
  if(row.assessment.digest!==ref.sha256)return {supported:false,text:t('The record now has different bytes. Your original selection is retained; review it before changing the reference.','记录字节已变化，原选择仍保留；请核对后再更换引用。')};
  return {supported:row.assessment.supported,text:row.assessment.text};
 }
 const prior=resultUpdateReferenceHistory()?.references?.find(item=>resultUpdateReferenceKey(item.reference)===resultUpdateReferenceKey(ref)&&item.reference.sha256===ref.sha256);
 if(prior?.supportsResolution===false)return {supported:false,text:t('The latest feedback inspection did not support resolution with this reference. Recheck the evidence before resolving. ','最近反馈核对未确认此引用支持解决，请重新核对证据后再记录为已解决。 ')+prior.reason};
 return {supported:null,text:t('This pinned record has not been checked against the current results. Saving will recheck it; no resolution support is established here.','此固定记录尚未按当前结果核对；保存时将重新检查，此处尚未确认是否支持记录为已解决。')};
}
function resultUpdateReferencesBlockResolution(){return !resultUpdateDraft?.references?.length||resultUpdateDraft.references.some(ref=>resultUpdateReferenceStatus(ref).supported===false);}
function resultUpdateReferenceRow(ref,label){
 const key=resultUpdateReferenceKey(ref);let row=resultUpdateReferenceRows.get(key);
 if(!row){row={key,reference:ref,label,uid:'result-update-reference-'+(++resultUpdateReferenceSerial),busy:false,request:0,inspection:null,assessment:null,error:null};resultUpdateReferenceRows.set(key,row);}
 return row;
}
function resultUpdateReferenceChoices(){
 const available=new Map(),draft=resultUpdateDraft;if(!draft||currentResults?.delivery?.task?.id!==draft.taskId)return available;
 const proof=currentResults.receiptDetails,receipt=currentResults.delivery.receipt;
 if(proof&&resultUpdateReferenceDigest(proof.receiptDigest)){
  const ref={kind:'receipt',path:proof.path},row=resultUpdateReferenceRow(ref,t('Current engineering check: ','当前工程检查：')+proof.claim),verdict=receipt?.path===proof.path&&receipt.verdict?.claim===proof.claim?receipt.verdict:null;
  row.label=t('Current engineering check: ','当前工程检查：')+proof.claim;
  row.inspection={digest:proof.receiptDigest,kind:'receipt',claim:proof.claim,results:currentResults};
  const supported=verdict?verdict.decision==='supported'&&verdict.applicability==='current':null;
  const decisions={supported:t('Claim supported','声明得到支持'),failed:t('Claim not met','声明未满足'),unresolved:t('Claim unresolved','声明尚待确认')},applies={current:t('Current local inputs match','当前本地输入匹配'),stale:t('Local inputs changed','本地输入已变化'),unknown:t('Current applicability unknown','当前适用性未知')};
  row.assessment={results:currentResults,digest:proof.receiptDigest,supported,text:verdict?(decisions[verdict.decision]||verdict.decision)+' · '+(applies[verdict.applicability]||verdict.applicability):t('Current check assessment unavailable; saving will recheck it.','当前检查判断不可用，保存时将重新核对。')};
  available.set(row.key,row);
 }
 for(const entry of currentResults.delivery.evidence?.records||[]){
  const ref={kind:'observation',id:entry.id},row=resultUpdateReferenceRow(ref,entry.observation.summary);row.candidate=entry;
  if(!row.inspection)row.label=entry.observation.summary;available.set(row.key,row);
 }
 return available;
}
function chooseResultUpdateReference(key,checked){
 if(!resultUpdateReferencesEnabled())return;
 const row=resultUpdateReferenceRows.get(key),draft=resultUpdateDraft;if(!row||row.busy)return;
 const selected=draft.references.find(ref=>resultUpdateReferenceKey(ref)===key);
 if(checked){
  if(selected)return;
  if(!row.inspection||row.inspection.results!==currentResults||!resultUpdateReferenceDigest(row.inspection.digest)){renderResultUpdateReferences();return;}
  if(draft.references.length>=8){resultUpdateMessage(t('Choose at most eight references for one update.','一次更新最多选择八条引用。'),true);renderResultUpdateReferences();return;}
  draft.references=[...draft.references,{...row.reference,sha256:row.inspection.digest}];
 }else draft.references=draft.references.filter(ref=>resultUpdateReferenceKey(ref)!==key);
 persistResultUpdateDraft();renderResultUpdateReferences();renderResultUpdateControls();
 $('result-update-reference-draft').dispatchEvent(new Event('input',{bubbles:true}));
}
function resultUpdateReferenceDetail(parent,label,value){const p=node('p');p.append(node('strong',label+': '),document.createTextNode(value));parent.append(p);}
function renderResultUpdateReferenceRow(row,available){
 const selected=resultUpdateDraft.references.find(ref=>resultUpdateReferenceKey(ref)===row.key),inspection=row.inspection,box=node('article',undefined,'result-update-reference'),enabled=resultUpdateReferencesEnabled();box.setAttribute('aria-busy',String(row.busy));
 const label=node('label',undefined,'result-update-reference-choice'),input=node('input');input.type='checkbox';input.id=row.uid+'-choice';input.dataset.draftIgnore='';input.checked=!!selected;
 input.disabled=!enabled||row.busy||(!selected&&(!inspection||inspection.results!==currentResults));input.onchange=()=>chooseResultUpdateReference(row.key,input.checked);label.append(input,node('span',row.label));box.append(label);
 const info=selected?resultUpdateReferenceStatus(selected):row.assessment?.results===currentResults?row.assessment:null;
 if(info)box.append(node('p',info.text,info.supported===false?'result-update-reference-warning':'muted'));
 if(!available)box.append(node('small',t('Outside the current index. This retained choice is not proof that the record remains available.','当前索引未列出。保留此选择不代表记录仍可用。')));
 if(row.reference.kind==='observation'){
  const o=inspection?.observation||row.candidate?.observation;
  const outcomes={pass:t('Observed pass','观察通过'),fail:t('Observed failure','观察失败'),blocked:t('Observation blocked','观察受阻'),inconclusive:t('Observation inconclusive','观察无定论')};
  if(o)box.append(node('p',(outcomes[o.outcome]||o.outcome)+(o.scenario?' · '+t('Scenario: ','场景：')+o.scenario:''),'muted'));
  const button=node('button',row.busy?t('Checking observation…','正在核对观察…'):inspection?t('Recheck this observation','重新核对此观察'):t('Read and inspect observation','读取并核对观察'));button.id=row.uid+'-inspect';button.type='button';button.disabled=!enabled||row.busy;button.onclick=()=>inspectResultUpdateObservation(row.key);box.append(button);
  if(!inspection)box.append(node('small',t('Inspect the archived record before selecting it. The list alone does not check integrity or local binding.','核对归档记录后方可选择；列表本身不检查完整性或本地绑定。')));
  else if(inspection.results!==currentResults)box.append(node('small',t('This earlier read needs a fresh inspection before selection; any previous pin is retained.','此旧读取需要重新核对后才能选择；已有固定引用仍保留。')));
  if(inspection){
   const details=node('details');details.dataset.referenceDetail=row.key;details.append(node('summary',t('Observation and original feedback target','观察内容与原反馈目标')));
   resultUpdateReferenceDetail(details,t('Observed by / time','观察者 / 时间'),inspection.observation.observer+' / '+inspection.observation.observedAt);
   const bindings={matches:t('matches current inputs','与当前输入匹配'),changed:t('local inputs changed','本地输入已变化'),unknown:t('unknown','未知')},integrities={intact:t('intact','完整'),invalid:t('invalid','无效'),'not-checked':t('not checked','未检查')};
   resultUpdateReferenceDetail(details,t('Archive integrity / local binding','归档完整性 / 本地绑定'),(integrities[inspection.integrity]||inspection.integrity)+' / '+(bindings[inspection.localBinding]||inspection.localBinding));
   const report=resultUpdateReferenceHistory()?.report;
   for(const [field,en,zh] of [['identity','Target identity','目标身份'],['revision','Version','版本'],['environment','Environment','环境'],['dataIdentity','Data identity','数据身份']]){
    const before=report?.target?.[field],after=inspection.observation.target?.[field],same=before&&after?(before===after?t('same recorded value','记录值相同'):t('different recorded values','记录值不同')):t('comparison incomplete','比较信息不全');
    resultUpdateReferenceDetail(details,t(en,zh),t('Original feedback: ','原反馈：')+(before||t('Not recorded','未记录'))+' → '+t('Observation: ','观察：')+(after||t('Not recorded','未记录'))+' · '+same);
   }
   resultUpdateReferenceDetail(details,t('Linked conditions','关联条件'),inspection.observation.obligations.join(' · ')||t('None recorded','未记录'));
   for(const text of [...inspection.reasons,...inspection.observation.limitations])details.append(node('p',text));
   details.append(node('small',t('A repaired version may differ. Equal target values do not prove equivalent conditions, and local checks do not verify remote behavior or acceptance.','修复后版本可能不同；目标记录值相同不代表条件等价，本地检查也不验证远端行为或验收。')));box.append(details);
  }
 }
 if(row.error){const error=node('p',row.error,'result-update-reference-warning');error.setAttribute('role','alert');box.append(error);}
 const digest=selected?.sha256||inspection?.digest;
 if(digest){const identity=node('details');identity.dataset.referenceDetail=row.key+':identity';identity.append(node('summary',selected?t('Pinned record identity','已固定的记录身份'):t('Inspected record identity','已核对的记录身份')),node('code',(row.reference.kind==='receipt'?row.reference.path:row.reference.id)+'\nSHA-256 '+digest));box.append(identity);}
 return box;
}
function renderResultUpdateReferences(){
 const parent=$('result-update-reference-list'),draft=resultUpdateDraft,focus=document.activeElement?.id,open=new Set([...parent.querySelectorAll('details[open]')].map(el=>el.dataset.referenceDetail));
 parent.replaceChildren();$('result-update-reference-draft').value=JSON.stringify(draft?.references||[]);
 $('result-update-reference-count').textContent=(draft?.references.length||0)+' / 8 '+t('selected','已选择');
 if(!draft)return;
 const available=resultUpdateReferenceChoices(),selectedKeys=new Set(draft.references.map(resultUpdateReferenceKey));
 for(const ref of draft.references)resultUpdateReferenceRow({kind:ref.kind,...(ref.kind==='receipt'?{path:ref.path}:{id:ref.id})},ref.kind==='receipt'?t('Previously selected check record','此前选择的检查记录'):t('Previously selected observation','此前选择的观察'));
 if(selectedKeys.size){parent.append(node('h4',t('Selected for this update','本次更新已选引用')));for(const ref of draft.references){const row=resultUpdateReferenceRows.get(resultUpdateReferenceKey(ref));parent.append(renderResultUpdateReferenceRow(row,available.has(row.key)));}}
 const originalScene=resultUpdateReferenceHistory()?.report?.scenario,primary=[],other=[];
 for(const row of available.values()){if(selectedKeys.has(row.key))continue;if(row.reference.kind==='receipt'||(originalScene&&row.candidate?.observation.scenario===originalScene))primary.push(row);else other.push(row);}
 if(primary.length){parent.append(node('h4',originalScene?t('Current check and observations for the original scenario','当前检查与原反馈场景的观察'):t('Current check','当前检查')));for(const row of primary)parent.append(renderResultUpdateReferenceRow(row,true));}
 if(other.length){const details=node('details');details.dataset.referenceDetail='other';details.append(node('summary',t('Other observations','其他观察')+' · '+other.length),node('small',t('These records are not automatically related to the original problem. Review their target and conditions before selecting.','这些记录不会自动关联原问题，请核对目标与条件后选择。')));for(const row of other)details.append(renderResultUpdateReferenceRow(row,true));parent.append(details);}
 if(!available.size&&!selectedKeys.size)parent.append(node('p',t('No reference candidates are in the current results. You can record handling progress without references; resolving requires supporting evidence.','当前结果暂无引用候选；可先记录处理进展，记录为已解决需要支持证据。'),'muted'));
 const index=currentResults?.delivery?.evidence;if(index?.truncated||index?.issues?.length)parent.append(node('small',t('The observation index is bounded or has reading issues. Absence here does not establish that no evidence exists.','观察索引存在截断或读取问题，此处未列出不代表没有证据。')));
 for(const details of parent.querySelectorAll('details'))if(open.has(details.dataset.referenceDetail))details.open=true;
 if(focus)document.getElementById(focus)?.focus?.({preventScroll:true});
}
async function inspectResultUpdateObservation(key){
 if(!resultUpdateReferencesEnabled())return;
 const row=resultUpdateReferenceRows.get(key);if(!row||row.reference.kind!=='observation'||row.busy)return;
 const draft=resultUpdateDraft,epoch=resultUpdateReferenceEpoch,request=++row.request,results=currentResults;
 const active=()=>resultUpdateDraft===draft&&epoch===resultUpdateReferenceEpoch&&resultUpdateReferenceRows.get(key)===row&&request===row.request&&currentResults===results;
 row.busy=true;row.error=null;renderResultUpdateReferences();
 try{
  const data=await api('/api/observations/'+encodeURIComponent(row.reference.id));if(!active())return;
  const entry=data?.records?.[0],record=entry?.record;
  if(!record||record.id!==row.reference.id||record.taskId!==draft.taskId||!resultUpdateReferenceDigest(entry.recordSha256)||!record.observation||!Array.isArray(record.observation.obligations)||!Array.isArray(record.observation.limitations)||!Array.isArray(entry.reasons)||!['intact','invalid','not-checked'].includes(entry.integrity)||!['matches','changed','unknown'].includes(entry.localBinding))throw new Error(t('The response cannot be matched to this observation. Your existing selections are unchanged.','返回内容无法与此观察核对，已有选择保持不变。'));
  const o=record.observation,supported=entry.integrity==='intact'&&entry.localBinding==='matches'&&o.outcome==='pass';
  row.inspection={kind:'observation',digest:entry.recordSha256,results,observation:o,integrity:entry.integrity,localBinding:entry.localBinding,reasons:entry.reasons};row.label=o.summary;
  row.assessment={results,digest:entry.recordSha256,supported,text:supported?t('Local conditions support recording resolution. Check that this evidence addresses the original problem.','本地条件支持记录为已解决，仍需核对此证据是否回应原问题。'):t('This observation does not currently support recording resolution: it must pass, have intact files and match current local inputs.','此观察当前不支持记录为已解决：需要观察通过、归档完整且与当前本地输入匹配。')};
 }catch(error){if(active()){
  const pinned=draft.references.find(ref=>resultUpdateReferenceKey(ref)===key),knownUnsupported=pinned&&resultUpdateReferenceStatus(pinned).supported===false;
  row.error=error.message;if(!knownUnsupported)row.assessment=null;
  if(row.inspection)row.inspection={...row.inspection,results:null};
 }}
 finally{if(active()){row.busy=false;renderResultUpdateReferences();renderResultUpdateControls();}else if(resultUpdateDraft===draft&&epoch===resultUpdateReferenceEpoch&&resultUpdateReferenceRows.get(key)===row&&request===row.request){row.busy=false;row.assessment=null;renderResultUpdateReferences();renderResultUpdateControls();}}
}
`;

export const resultUpdateReferencesCss = `
.result-update-references{margin:16px 0;border-top:1px solid #e5dff0;padding-top:12px}.result-update-references>summary{cursor:pointer;font-weight:600}.result-update-references h4{font-size:13px;margin:16px 0 8px}.result-update-reference{padding:12px;margin:8px 0;border:1px solid #e5dff0;border-radius:7px;background:#fff;overflow-wrap:anywhere}.result-update-reference-choice{display:flex!important;align-items:flex-start;gap:9px;font-weight:600;font-size:13px!important}.result-update-reference-choice input{width:auto!important;margin:3px 0!important;flex-shrink:0}.result-update-reference p{font-size:12px;margin:8px 0;white-space:pre-wrap}.result-update-reference small{display:block;margin:7px 0}.result-update-reference button{margin:6px 0}.result-update-reference details{font-size:12px}.result-update-reference code{display:block;white-space:pre-wrap;word-break:break-all}.result-update-reference-warning{color:#89561f}.result-update-reference-count{font-weight:400;margin-left:10px;color:#697086}
`;

export function resultUpdateReferencesHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<details class="result-update-references"><summary>${t('Supporting evidence', '支持证据')}<span id="result-update-reference-count" class="result-update-reference-count" aria-live="polite"></span></summary><p class="muted">${t('Choose evidence explicitly. Only recording resolution requires references; all selected references must support it. Saving rechecks the pinned bytes and current local conditions; it does not accept the requirement.', '请明确选择引用。仅记录为已解决时必填，且每条引用都必须支持解决。保存时将重新核对固定字节和当前本地条件，不会据此验收需求。')}</p><input type="hidden" id="result-update-reference-draft" value="[]"><div id="result-update-reference-list"></div></details>`;
}
