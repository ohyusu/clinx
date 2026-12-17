// Part of the CSP-hashed task page. A refresh discovers candidates; it never
// replaces the bytes explicitly inspected and selected for a feedback update.
export const reviewUpdateReferencesScript = String.raw`
let updateWriting=false,updateReferenceEpoch=0,updateObservationIndex=null,updateObservationIndexRequest=0;
const updateReferenceRows=new Map();
const updateReferenceKey=r=>r.kind+':'+(r.kind==='receipt'?r.path:r.id);
function clearUpdateReferences(){updateReferenceEpoch++;updateObservationIndexRequest++;updateObservationIndex=null;updateReferenceRows.clear();$('references').replaceChildren();$('update-observations-status').textContent='';$('update-observations-load').disabled=false;}
function updateReferenceValues(){return [...updateReferenceRows.values()].filter(r=>r.checked&&r.pinned).map(r=>({...r.reference,sha256:r.pinned}));}
function chooseUpdateReference(key,checked){
 const row=updateReferenceRows.get(key);if(!row||!row.pinned||row.busy||updateWriting||reportWriting||reportAccessDisabled||!selected)return;
 if(checked&&!row.checked&&updateReferenceValues().length>=8){message(say('An update supports at most eight references.','一次更新最多引用八条证据。'),true);renderUpdateReferences();return;}
 row.checked=checked;renderUpdateReferences();
}
function renderUpdateReferences(){
 $('update-reference-draft').value=JSON.stringify(updateReferenceValues());
 const parent=$('references');parent.replaceChildren();
 const available=new Map();
 if(current?.receipt.path){const reference={kind:'receipt',path:current.receipt.path};available.set(updateReferenceKey(reference),{reference,label:say('Selected receipt: ','所选检查记录：')+reference.path});}
 for(const record of updateObservationIndex?.records||current?.evidence.records||[]){const reference={kind:'observation',id:record.id};available.set(updateReferenceKey(reference),{reference,label:record.observation.summary+' · '+record.observation.outcome+' · '+record.id});}
 for(const [key,item] of available)if(!updateReferenceRows.has(key))updateReferenceRows.set(key,{...item,checked:false,pinned:null,lines:[],busy:false,request:0});
 for(const [key,row] of updateReferenceRows){
  if(!available.has(key)&&!row.pinned&&!row.busy&&!row.known){updateReferenceRows.delete(key);continue;}
  const box=document.createElement('article'),heading=document.createElement('h4'),button=document.createElement('button');
  heading.textContent=row.pinned?row.label:(available.get(key)?.label||row.label);box.append(heading);
  if(!available.has(key))details(box,say('Discovery','发现范围'),say('Not in the displayed index. The inspected selection is retained; this is not proof of availability.','当前索引未列出，保留已核对的选择；这不证明记录仍可用。'));
  button.type='button';button.textContent=row.busy?say('Inspecting…','正在核对…'):say('Inspect for this update','为本次更新核对此证据');
  button.disabled=!selected||row.busy||row.checked||updateWriting||reportWriting;
  button.onclick=()=>inspectUpdateReference(key);box.append(button);
  for(const [label,value] of row.lines)details(box,label,value);
  if(row.error)details(box,say('Inspection issue','核对问题'),row.error);
  if(row.reference.kind==='observation'){const link=document.createElement('a');link.href=apiBase+'/observations#observation='+encodeURIComponent(row.reference.id);link.textContent=say('Open original observation and files','打开原观察及附件');box.append(link);}
  if(row.pinned){
   const identity=document.createElement('details'),summary=document.createElement('summary'),hash=document.createElement('p');summary.textContent=say('Inspected record identity','已核对的记录身份');hash.textContent='SHA-256 '+row.pinned;identity.append(summary,hash);box.append(identity);
   const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.dataset.draftIgnore='';input.checked=row.checked;input.disabled=reportAccessDisabled||!selected||row.busy||updateWriting||reportWriting;input.onchange=()=>chooseUpdateReference(key,input.checked);label.append(input,document.createTextNode(say('Use these inspected bytes in this update','在本次更新中引用这份已核对的记录')));box.append(label);
  }
  parent.append(box);
 }
 const index=updateObservationIndex||current?.evidence;
 details(parent,say('Selected references','已选引用'),updateReferenceValues().length+' / 8');
 if(index?.truncated||index?.issues?.length)details(parent,say('Discovery limits','发现限制'),say('The observation index is incomplete or has issues. Absence here does not mean no evidence exists.','观察索引存在截断或问题；此处未列出不代表没有证据。'));
}
async function loadUpdateObservations(){
 if(!selected||updateWriting||reportWriting)return;
 const request=++updateObservationIndexRequest,epoch=updateReferenceEpoch;
 $('update-observations-load').disabled=true;$('update-observations-status').textContent=say('Reading task observation metadata…','正在读取任务观察元数据…');
 try{const index=await api('/api/observations');if(request!==updateObservationIndexRequest||epoch!==updateReferenceEpoch)return;
 updateObservationIndex=index;renderUpdateReferences();$('update-observations-status').textContent=say('Task observation index loaded. No claim filter and no automatic selection. Listed records: ','已读取任务观察索引，不按验收声明筛选，也不自动选择。列出记录数：')+index.records.length+(index.truncated?say(' · Index truncated; use a known observation UUID below.',' · 索引已截断，可在下方输入已知观察 UUID。'):'')+(index.issues.length?' · '+index.issues.map(x=>x.error).join(' · '):'');
 }catch(error){if(request===updateObservationIndexRequest&&epoch===updateReferenceEpoch)$('update-observations-status').textContent=say('Index unavailable; previous candidates are retained. ','索引读取失败，保留此前候选项。')+error.message;}
 finally{if(request===updateObservationIndexRequest&&epoch===updateReferenceEpoch)$('update-observations-load').disabled=false;}
}
function inspectKnownUpdateObservation(){
 if(!selected||updateWriting||reportWriting)return;
 const id=$('update-observation-id').value.trim();if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)){message(say('Enter a valid observation UUID.','请输入有效的观察 UUID。'),true);return;}
 const reference={kind:'observation',id},key=updateReferenceKey(reference);
 if(!updateReferenceRows.has(key))updateReferenceRows.set(key,{reference,label:say('Known observation: ','已知观察：')+id,known:true,checked:false,pinned:null,lines:[],busy:false,request:0});
 return inspectUpdateReference(key);
}
$('update-observations-load').onclick=loadUpdateObservations;
$('update-observation-inspect').onclick=inspectKnownUpdateObservation;
async function inspectUpdateReference(key){
 const row=updateReferenceRows.get(key);if(!row||!selected||row.checked||updateWriting||reportWriting)return;
 const epoch=updateReferenceEpoch,selection=inspectionRequest,request=++row.request,report=selected.report;
 row.busy=true;row.pinned=null;row.lines=[];row.error=null;renderUpdateReferences();
 const active=()=>epoch===updateReferenceEpoch&&selection===inspectionRequest&&request===row.request&&updateReferenceRows.get(key)===row;
 try{
  const r=row.reference;let digest,lines=[];
  if(r.kind==='observation'){
   const data=await api('/api/observations/'+encodeURIComponent(r.id));if(!active())return;
   const entry=data.records[0];if(!entry?.record||entry.record.id!==r.id)throw new Error(say('Observation unavailable; no reference selected.','观察不可用，未选择引用。'));
   digest=entry.recordSha256;const o=entry.record.observation;row.label=o.summary+' · '+o.outcome+' · '+r.id;
   lines.push([say('Observed result','观察结果'),o.outcome+' · '+o.summary],[say('Observed by / time','观察者 / 时间'),o.observer+' / '+o.observedAt],[say('Archive integrity / local binding','归档完整性 / 本地绑定'),entry.integrity+' / '+bindingLabel(entry.localBinding)]);
   for(const [field,en,cn] of [['identity','Target identity','目标身份'],['revision','Target revision','目标版本'],['environment','Environment','环境'],['dataIdentity','Data identity','数据身份']]){
    const before=report.target[field],after=o.target[field],status=before&&after?(before===after?say('same recorded value','记录值相同'):say('different recorded values','记录值不同')):say('comparison incomplete','比较信息不全');
    lines.push([say(en,cn),say('Original report: ','原反馈：')+(before||say('Not recorded','未记录'))+' → '+say('Observation: ','本次观察：')+(after||say('Not recorded','未记录'))+' · '+status]);
   }
   lines.push([say('Obligations at capture','采集时的条件'),o.obligations.join(' · ')],[say('Task basis','任务依据'),say('Original report: ','原反馈：')+(report.observedTaskDigest||say('Not recorded','未记录'))+' → '+say('Observation: ','本次观察：')+entry.record.capturedInputs.taskDigest]);
   for(const reason of entry.reasons)lines.push([say('Issue','问题'),reason]);
   for(const limitation of o.limitations)lines.push([say('Limitation','限制'),limitation]);
  }else{
   const data=await api('/api/receipt-artifacts?'+new URLSearchParams({receipt:r.path}));if(!active())return;
   if(data.path!==r.path)throw new Error(say('Receipt identity mismatch.','检查记录身份不一致。'));
   digest=data.receiptDigest;lines.push([say('Declared claim','声明范围'),data.claim]);
   for(const check of data.checks)lines.push([check.id,check.execution+say(' · Exit code: ',' · 退出码：')+check.exitCode+(check.signal?' · '+check.signal:'')]);
   lines.push([say('Review scope','核对范围'),say('Record identity and execution metadata only. Artifact integrity and current verdict are checked separately; target equivalence is not established.','此处核对记录身份和执行元数据；附件完整性和当前验证结论另行检查，目标等价性尚未建立。')]);
  }
  if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw new Error(say('Missing record digest; no reference selected.','缺少记录摘要，未选择引用。'));
  lines.push([say('Before recording resolution','记录为已解决前'),say('Review the original expected behavior and reproduction against this evidence. Differences may be intentional after repair; equal values do not prove equivalent conditions. This inspection does not close feedback.','请对照原反馈的预期和复现步骤审阅证据。修复后版本不同可能符合预期；记录值相同也不证明条件等价。核对此记录不会关闭反馈。')]);
  row.pinned=digest;row.lines=lines;
 }catch(error){if(active())row.error=error.message;}
 finally{if(active()){row.busy=false;renderUpdateReferences();}}
}
`;
