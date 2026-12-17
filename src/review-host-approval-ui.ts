// Display-only adapters for the native app-server approval protocol. File
// approval params do not carry changes: they refer to a fileChange item emitted
// by item/started. The bridge retains that item's JSON in its bounded events.
// This module creates no controls, requests, decisions or permission overrides.
export const hostApprovalScript = String.raw`
const renderHostApproval = (() => {
 const views = new WeakMap();
 const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
 const text = value => typeof value === 'string' && value.length > 0;
 const node = (tag, value, className) => { const el=document.createElement(tag); if(value!==undefined)el.textContent=value; if(className)el.className=className; return el; };
 const json = value => { try{return JSON.stringify(value,null,2)??'null';}catch{return t('The original value cannot be serialized.','原始值无法序列化。');} };
 const field = (parent,label,value,scroll=false) => {const row=node('div',undefined,'approval-field'),body=node('pre',value);if(scroll){row.className+=' approval-command-field';body.className='approval-command';body.tabIndex=0;body.setAttribute('role','region');body.setAttribute('aria-label',label);}row.append(node('strong',label),body);parent.append(row);};
 const note = (parent,en,cn) => parent.append(node('p',t(en,cn),'approval-note'));
 const disclosure = (parent,label) => {const box=node('details',undefined,'approval-original');box.dataset.detailKey=label;box.append(node('summary',label));parent.append(box);return box;};
 const details = (parent,label,value) => {const box=disclosure(parent,label);box.append(node('pre',value));return box;};
 const extra = (parent,value,known) => {const keys=Object.keys(value).filter(key=>!known.includes(key));if(keys.length)note(parent,'Additional fields are shown in the original details: '+keys.join(', '),'其他字段请查看原始详情：'+keys.join('、'));};
 const accessExtra = (parent,value,known) => {const keys=Object.keys(value).filter(key=>!known.includes(key));if(keys.length){note(parent,'Additional access fields are not interpreted; review the host values below.','无法解读以下额外访问字段，请核对宿主原值。');field(parent,t('Additional access fields · host values','额外访问字段 · 宿主原值'),json(Object.fromEntries(keys.map(key=>[key,value[key]]))));}};
 const reason = (parent,params) => {if(text(params.reason))field(parent,t('Why this request is needed','申请原因'),params.reason);else if(params.reason!==undefined&&params.reason!==null)note(parent,'The request reason has an unrecognized format.','申请原因的格式无法识别。');};
 const stringList = (parent,label,value) => {if(Array.isArray(value)&&value.every(text))field(parent,label,value.join('\n')||t('Empty list supplied','返回空列表'));else field(parent,label,t('Unrecognized format; host value follows.','格式无法识别；以下为宿主原值。')+'\n'+json(value));};
 function access(parent,params){
  if(params.networkApprovalContext!==undefined&&params.networkApprovalContext!==null){const network=object(params.networkApprovalContext);if(network&&text(network.host)&&text(network.protocol)){field(parent,t('Requested network destination','申请访问的网络目标'),network.protocol+' · '+network.host);accessExtra(parent,network,['host','protocol']);}else{note(parent,'Network access details could not be interpreted; review the host value below.','无法解读网络访问范围，请核对以下宿主原值。');field(parent,t('Requested network destination · host value','申请访问的网络目标 · 宿主原值'),json(params.networkApprovalContext));}}
  if(params.additionalPermissions!==undefined&&params.additionalPermissions!==null){
   parent.append(node('h4',t('Additional access requested','本次申请的额外访问权限'),'approval-access-heading'));
   const permissions=object(params.additionalPermissions);
   if(permissions){const network=object(permissions.network);if(network&&typeof network.enabled==='boolean'){field(parent,t('Requested network access','申请的网络访问'),network.enabled?t('Enabled','启用'):t('Disabled in the requested overlay','申请覆盖值为关闭'));accessExtra(parent,network,['enabled']);}else if(permissions.network!==undefined&&permissions.network!==null){note(parent,'Network permission details could not be interpreted.','网络权限细节无法解读。');field(parent,t('Network permissions · host value','网络权限 · 宿主原值'),json(permissions.network));}
    const fs=object(permissions.fileSystem);if(fs){if(fs.read!==undefined&&fs.read!==null)stringList(parent,t('Requested readable paths','申请可读路径'),fs.read);if(fs.write!==undefined&&fs.write!==null)stringList(parent,t('Requested writable paths','申请可写路径'),fs.write);if(fs.entries!==undefined)field(parent,t('Requested filesystem rules · host value','申请的文件系统规则 · 宿主原值'),json(fs.entries));if(fs.globScanMaxDepth!==undefined)field(parent,t('Requested glob scan depth · host value','申请的通配扫描深度 · 宿主原值'),json(fs.globScanMaxDepth));accessExtra(parent,fs,['read','write','entries','globScanMaxDepth']);}else if(permissions.fileSystem!==undefined&&permissions.fileSystem!==null){note(parent,'Filesystem permission details could not be interpreted.','文件系统权限细节无法解读。');field(parent,t('Filesystem permissions · host value','文件系统权限 · 宿主原值'),json(permissions.fileSystem));}accessExtra(parent,permissions,['network','fileSystem']);
   }else{note(parent,'Additional permission details could not be interpreted.','额外权限细节无法解读。');field(parent,t('Additional permissions · host value','额外权限 · 宿主原值'),json(params.additionalPermissions));}
  }
  const execRule=params.proposedExecpolicyAmendment!==undefined&&params.proposedExecpolicyAmendment!==null,networkRules=params.proposedNetworkPolicyAmendments!==undefined&&params.proposedNetworkPolicyAmendments!==null;
  if(execRule||networkRules){const label=execRule&&networkRules?t('Rules for future commands and network access · not applied here','未来命令与网络访问规则 · 此处不应用'):execRule?t('Rule for future commands · not applied here','未来命令规则 · 此处不应用'):t('Future network rules · not applied here','未来网络规则 · 此处不应用'),box=disclosure(parent,label);note(box,'These host proposals concern future commands or network access. This page offers no policy-change or session-wide permission option.','这些宿主提议涉及未来命令或网络访问；本页不提供修改策略或会话级权限选项。');if(execRule)field(box,t('Proposed command rule','拟议命令规则'),json(params.proposedExecpolicyAmendment));if(networkRules)field(box,t('Proposed network rules','拟议网络规则'),json(params.proposedNetworkPolicyAmendments));}
 }
 function hostDetails(parent,params){
  const environment=params.environmentId!==undefined&&params.environmentId!==null,actions=params.commandActions!==undefined&&params.commandActions!==null,decisions=params.availableDecisions!==undefined&&params.availableDecisions!==null;
  if(environment&&!text(params.environmentId))note(parent,'The execution environment identifier has an unrecognized format; inspect host details.','执行环境标识的格式无法识别，请核对宿主详情。');
  if(actions&&!Array.isArray(params.commandActions))note(parent,'Parsed action hints have an unrecognized format; inspect host details.','解析动作提示的格式无法识别，请核对宿主详情。');
  if(decisions&&!Array.isArray(params.availableDecisions))note(parent,'Native decision options have an unrecognized format; inspect host details.','原生审批选项的格式无法识别，请核对宿主详情。');
  if(!environment&&!actions&&!decisions)return;
  const box=disclosure(parent,t('Host details','宿主详情'));
  if(environment)field(box,t('Execution environment identifier','执行环境标识'),text(params.environmentId)?params.environmentId:json(params.environmentId));
  if(actions){field(box,t('Parsed action hints · host values','解析动作提示 · 宿主原值'),json(params.commandActions));note(box,'These hints are not a complete account of command effects.','这些提示不代表命令的全部影响。');}
  if(decisions){field(box,t('Native decision options · host values','原生审批选项 · 宿主原值'),json(params.availableDecisions));note(box,'The listed native options do not add approval options to this page.','列出的原生选项不会增加本页的审批选项。');}
 }
 function command(parent,params){
  const stdin=params.kind==='writeStdin',knownKind=params.kind===undefined||params.kind==='command'||stdin;
  if(!knownKind)note(parent,'This command approval kind is not recognized. Inspect the original request in the native host.','无法识别本次命令审批类型，请在原生宿主核对原请求。');
  reason(parent,params);
  field(parent,t('Working directory','工作目录'),text(params.cwd)?params.cwd:t('Not supplied in this request; no directory is inferred.','本请求未提供，不推断工作目录。'));
  field(parent,stdin?t('Input for an existing terminal','向已有终端发送的输入'):t('Requested command','本次申请执行的命令'),text(params.command)?params.command:t('No readable command or input was included in this approval request.','此审批请求未包含可读的命令或输入正文。'),true);
  if(stdin)note(parent,'This request concerns input to an existing process, not a new command launch.','本次请求向已有进程发送输入，并非启动一个新命令。');
  access(parent,params);
  hostDetails(parent,params);
  extra(parent,params,['threadId','turnId','itemId','startedAtMs','approvalId','kind','command','cwd','environmentId','reason','commandActions','networkApprovalContext','additionalPermissions','proposedExecpolicyAmendment','proposedNetworkPolicyAmendments','availableDecisions']);
 }
 function fileItem(request,state){
  const params=object(request.params),input=object(state?.request?.input);
  if(!params||!input||!text(state?.request?.taskId)||!text(input.id)||!text(input.session)||!text(state.turn)||!text(request.key)||state.connected!==true||!text(params.itemId)||params.threadId!==input.session||params.turnId!==state.turn||!Array.isArray(state.pending)||!state.pending.some(item=>item.key===request.key&&item.method===request.method&&json(item.params)===json(params)))return {issue:t('The task, turn and pending request could not be matched. No file item was borrowed from another operation.','无法对应当前任务、回合与待处理请求；不会借用其他操作的文件记录。')};
  let item=null,original='',issue='';
  for(const event of Array.isArray(state.events)?state.events:[]){
   if(!['item/started','item/completed'].includes(event.method))continue;
   let candidate;try{candidate=JSON.parse(event.text);}catch{item=null;original='';issue=t('A retained item event is incomplete or unreadable. Review the complete proposed changes in the native host.','保留的条目事件不完整或无法读取，请到原生宿主核对完整拟议改动。');continue;}
   if(!object(candidate)||!text(candidate.id)||!text(candidate.type)){item=null;original='';issue=t('A retained item event has an unrecognized shape. Review proposed changes in the native host.','保留的条目事件格式无法识别，请到原生宿主核对拟议改动。');continue;}
   if(candidate.id!==params.itemId)continue;
   item=null;original='';
   if(event.method!=='item/started'||candidate.type!=='fileChange'||candidate.status!=='inProgress'){issue=t('The matching item is not a current proposed file change. Review native state before deciding.','对应条目不是当前拟议文件改动，请核对原生状态后决定。');continue;}
   item=candidate;original=event.text;issue='';
  }
  return {item,original,issue:issue||(!item?t('No complete proposed file item was retained for this request. The approval parameters contain no file diff.','未保留与本请求对应的完整拟议文件条目；审批参数本身不包含文件差异。'):'')};
 }
 function patch(parent,value){
  if(typeof value!=='string'||value===''){note(parent,'No readable diff text was supplied for this file.','此文件未提供可读的差异正文。');return;}
  const lines=value.split('\n'),unified=/^(@@ |diff --git |--- |\+\+\+ )/m.test(value),pre=node('pre',undefined,'approval-diff');
  pre.setAttribute('aria-label',t('Host-proposed file content or diff','宿主拟议的文件内容或差异'));
  for(const [index,line]of lines.slice(0,1200).entries()){const kind=!unified?'plain':line.startsWith('@@')?'hunk':line.startsWith('+++')||line.startsWith('---')||line.startsWith('diff --git ')?'header':line.startsWith('+')?'added':line.startsWith('-')?'removed':'plain';pre.append(node('span',line+(index<lines.length-1?'\n':''),'approval-line approval-'+kind));}
  parent.append(pre);if(lines.length>1200)note(parent,'Only the first 1,200 lines are shown. The retained item is available in original details.','这里只展示前 1,200 行，保留的完整条目可在原始详情中查看。');
 }
 function files(parent,request,found){
  const params=request.params;reason(parent,params);
  if(params.grantRoot!==undefined&&params.grantRoot!==null){field(parent,t('Requested continuing write scope','请求的持续写入范围'),text(params.grantRoot)?params.grantRoot:t('Unrecognized format','格式无法识别'));note(parent,'The request contains grantRoot, whose native scope must be checked. This page offers no session-wide permission option.','请求包含 grantRoot，请在原生宿主核对其权限范围；本页不提供会话级权限选项。');}
  if(found.issue)note(parent,found.issue,found.issue);
  if(found.item){
   note(parent,'These proposed changes are linked by the exact native item ID. Retained events may be incomplete or outdated; they do not verify current files.','以下拟议改动按原生条目 ID 精确关联；保留的事件可能不完整或已过时，不代表当前文件已核对。');
   const changes=found.item.changes;
   if(!Array.isArray(changes)||!changes.length)note(parent,'No readable proposed file entries were included. This does not establish that there are no changes.','未包含可读的拟议文件条目，不能据此认定没有改动。');
   else{parent.append(node('p',changes.length+t(' proposed file entries',' 个拟议文件条目'),'approval-count'));for(const [index,raw]of changes.slice(0,64).entries()){
    const change=object(raw),kind=object(change?.kind),box=node('div',undefined,'approval-file');
    if(!change||!text(change.path)){note(box,'File entry '+(index+1)+' has no readable path. Inspect the original item.','文件条目 '+(index+1)+' 没有可读路径，请核对原始条目。');parent.append(box);continue;}
    const label=['add','delete','update'].includes(kind?.type)?{add:t('Add','新增'),delete:t('Delete','删除'),update:t('Update','修改')}[kind.type]:null;
    box.append(node('h4',change.path),node('p',label||t('Unrecognized change type','修改类型无法识别'),'approval-file-kind'));
    if(kind?.type==='update'&&kind.move_path!==undefined&&kind.move_path!==null)field(box,t('Proposed destination','拟议移动目标'),text(kind.move_path)?kind.move_path:t('Unrecognized format','格式无法识别'));
    patch(box,change.diff);extra(box,change,['path','kind','diff']);if(kind)extra(box,kind,['type',...(kind.type==='update'?['move_path']:[])]);parent.append(box);
   }if(changes.length>64)note(parent,'Only the first 64 file entries are shown. Inspect the original item for the remainder.','这里只展示前 64 个文件条目，其余请查看原始条目。');}
   extra(parent,found.item,['type','id','changes','status']);details(parent,t('Original linked file item','关联文件条目的原始内容'),found.original);
  }
  extra(parent,params,['threadId','turnId','itemId','startedAtMs','reason','grantRoot']);
 }
 return function(parent,request,state){
  const found=request?.method==='item/fileChange/requestApproval'?fileItem(request,state):null,signature=json([request?.method,request?.params,found]),previous=views.get(parent);
  if(previous?.signature===signature)return previous.content;
  const open=new Map([...(previous?.content.querySelectorAll('details')||[])].map(item=>[item.dataset.detailKey,item.open]));
  const content=node('div',undefined,'approval-review'),params=object(request?.params);
  if(params&&request.method==='item/commandExecution/requestApproval')command(content,params);
  else if(params&&request.method==='item/fileChange/requestApproval')files(content,request,found);
  else note(content,'This request cannot be interpreted by the approval view. Inspect the original request in the native host.','此审批视图无法解读该请求，请在原生宿主核对原请求。');
  details(content,t('Original approval request','原始审批请求'),json(request?.params));for(const item of content.querySelectorAll('details'))if(open.has(item.dataset.detailKey))item.open=open.get(item.dataset.detailKey);previous?.content.remove();parent.append(content);views.set(parent,{signature,content});return content;
 };
})();
`;

export const hostApprovalCss = `.approval-panel{position:relative}.approval-actions{position:sticky;bottom:12px;z-index:2;display:flex;flex-wrap:wrap;gap:8px;padding:12px;background:#fff;border:1px solid #dfe3ed;border-radius:9px;box-shadow:0 4px 18px #26365312}.approval-actions button{margin:0}.approval-actions button[data-decision=accept]{border-color:#6955c4;color:#5741a7}.approval-field>.approval-command{max-height:240px;overflow:auto;tab-size:2}.approval-command:focus-visible{outline:2px solid #6955c4;outline-offset:2px}.approval-review{margin:12px 0}.approval-access-heading{font-size:13px;margin:18px 0 0;color:#34415a}.approval-field{display:grid;grid-template-columns:minmax(9rem,24%) minmax(0,1fr);align-items:start;gap:4px 14px;margin:8px 0}.approval-field>strong{display:block;font-size:12px;line-height:1.7;color:#586479}.approval-field>pre{min-width:0;margin:0;padding:0;background:transparent;border:0;border-radius:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.65}.approval-command-field{display:block;margin:14px 0}.approval-command-field>strong{margin-bottom:5px}.approval-command-field>.approval-command{padding:12px;background:#fff;border:1px solid #e4e7ed;border-radius:7px;font-size:12px}.approval-note{font-size:12px;color:#7a5b25;padding:9px 12px;background:#fff6df;border-radius:6px}.approval-count{font-size:13px;font-weight:600}.approval-file{border:1px solid #e2e5ec;border-radius:8px;margin:12px 0;background:white;overflow:hidden}.approval-file h4{font-size:13px;margin:12px 14px 3px;overflow-wrap:anywhere}.approval-file-kind{font-size:12px;color:#667286;margin:0 14px 10px}.approval-file>.approval-field,.approval-file>.approval-note{margin:10px 14px}.approval-review .approval-diff{margin:0;padding:10px 0;background:#fafbfd;max-height:380px;overflow:auto;white-space:pre;overflow-wrap:normal;tab-size:2;line-height:1.65;unicode-bidi:plaintext}.approval-line{padding:0 14px}.approval-added{background:#e6f4ea;color:#1f6034}.approval-removed{background:#fff0ed;color:#993b32}.approval-hunk{background:#edf2fd;color:#485c91}.approval-header{font-weight:600;color:#516074}.approval-original{margin:14px 0;font-size:12px}.approval-original>pre,.approval-original .approval-field>pre{max-height:320px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}@media(max-width:650px){.approval-field{grid-template-columns:minmax(0,1fr);gap:2px;margin:10px 0}.approval-command-field{margin:14px 0}}`;
