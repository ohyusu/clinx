import { workbenchClientScript } from './review-workbench-client.js';
import { sha256 } from './files.js';

const script = String.raw`${workbenchClientScript}
const $=id=>document.getElementById(id),zh=document.documentElement.lang==='zh-CN',say=(en,cn)=>zh?cn:en;
const endpoint='/api/workspace-definition',maxDefinitionBytes=256*1024;
let token=new URLSearchParams(location.hash.slice(1)).get('token')||sessionStorage.getItem('clinx-review-token');
if(token)sessionStorage.setItem('clinx-review-token',token);
history.replaceState(null,'',location.pathname);
let catalog=null,definition=null,preview=null,busy=false,generation=0;
const bindings=new Map();
function message(text,error=false){$('message').textContent=text;$('message').classList.toggle('error',error);}
function detail(parent,label,value){const line=document.createElement('p'),name=document.createElement('strong');name.textContent=label+': ';line.append(name,document.createTextNode(String(value)));parent.append(line);}
function controls(){
 $('definition-fields').disabled=busy||!catalog;
 $('binding-fields').disabled=busy||!definition||!catalog?.allowApply;
 $('load-definition').disabled=busy||!catalog;
 $('preview-button').disabled=busy||!definition||!catalog?.allowApply;
 $('confirm').disabled=busy||!preview||!catalog?.allowApply;
 $('save').disabled=busy||!preview||!catalog?.allowApply||!$('confirm').checked;
 $('reload').disabled=busy;
 $('use-current').disabled=busy||!catalog?.definition;
 $('download').disabled=busy||!catalog?.definition;
}
function invalidate(){generation++;preview=null;$('confirm').checked=false;$('preview-result').replaceChildren();$('saved').hidden=true;controls();}
function editingDefinition(){definition=null;invalidate();$('bindings-state').textContent=say('Read the edited definition before binding directories.','修改定义后，请重新读取，再核对本机目录。');}
async function api(path,options={}){
 const {response,result}=await workbenchJsonRequest(path,{...options,headers:{Authorization:'Bearer '+(token||''),...(options.body?{'Content-Type':'application/json'}:{})},cache:'no-store',redirect:'error'});
 if(!response.ok)throw Error([result.error||response.statusText,...(result.issues||[]).map(issue=>issue.path+': '+issue.message)].join('\n'));
 return result;
}
function catalogView(){
 $('current').replaceChildren();
 if(!catalog){$('export-section').hidden=true;return;}
 const states={absent:say('No configuration recorded','尚未登记配置'),valid:say('Configuration recorded','已登记配置'),invalid:say('Configuration needs attention','配置需要处理')};
 detail($('current'),say('Current workspace','当前工作区'),states[catalog.state]||catalog.state);
 if(catalog.issue)detail($('current'),say('Issue','问题'),catalog.issue);
 if(catalog.definition){detail($('current'),say('Project','项目'),catalog.definition.name);detail($('current'),say('Sources / checks','工程 / 检查'),catalog.definition.sources.length+' / '+catalog.definition.checks.length);}
 $('export-section').hidden=!catalog.definition;
 $('export-json').value=catalog.definition?JSON.stringify(catalog.definition,null,2):'';
 $('access').textContent=catalog.allowApply?say('Preview the definition and local bindings, then explicitly save.','预览定义和本机绑定后，明确保存。'):say('This workbench is read-only for importing definitions. Existing configuration remains readable.','当前工作台未启用定义导入，仍可查看已有配置。');
}
async function load(){
 if(busy)return;
 const request=++generation;preview=null;catalog=null;busy=true;$('confirm').checked=false;$('preview-result').replaceChildren();controls();
 message(say('Reading current configuration…','正在读取当前配置…'));
 try{
  const data=await api(endpoint);
  if(request!==generation)return;
  if(!['absent','valid','invalid'].includes(data.state)||typeof data.allowApply!=='boolean'||!(data.configDigest===null||typeof data.configDigest==='string'))throw Error(say('Unexpected configuration response. Reload before continuing.','配置响应不完整，请重新读取后继续。'));
  catalog=data;catalogView();
  message(data.state==='invalid'?say('Repair the current configuration before importing a definition. Your draft is retained.','请先修复当前配置，再导入定义。当前草稿已保留。'):say('Current configuration loaded. Imported content and local paths are retained; nothing was saved or executed.','已读取当前配置。导入内容和本机路径保留，尚未保存或执行。'),data.state==='invalid');
 }catch(error){if(request===generation){catalog=null;catalogView();message(error.message,true);}}
 finally{busy=false;controls();}
}
function readDefinition(){
 if(busy||!catalog)return;
 invalidate();
 try{
  const raw=$('definition-json').value;
  if(new TextEncoder().encode(raw).length>maxDefinitionBytes)throw Error(say('Use a definition of at most 256 KiB.','定义文件不能超过 256 KiB。'));
  const parsed=JSON.parse(raw),value=parsed?.definition??parsed;
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||typeof value.name!=='string'||!Array.isArray(value.sources)||!value.sources.length||value.sources.length>64||!Array.isArray(value.context)||!Array.isArray(value.checks))throw Error(say('Use a workspace definition exported by clinx.','请使用 clinx 导出的工作区定义。'));
  const seen=new Set();
  for(const source of value.sources){if(!source||typeof source.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(source.id)||seen.has(source.id)||!Array.isArray(source.inputs)||!Array.isArray(source.exclude)||source.inputs.some(item=>typeof item!=='string')||source.exclude.some(item=>typeof item!=='string')||Object.hasOwn(source,'path'))throw Error(say('Sources need distinct identifiers and input paths, with no local directory bindings.','工程需有不同标识与输入范围，定义中不应包含本机目录绑定。'));seen.add(source.id);}
  const previous=new Map(bindings);bindings.clear();definition=value;$('bindings').replaceChildren();
  for(const source of definition.sources){
   const signature=JSON.stringify([definition.name,source.id,source.inputs,source.exclude]),old=previous.get(source.id),section=document.createElement('section'),heading=document.createElement('h3'),label=document.createElement('label'),input=document.createElement('input');
   section.className='definition-source';heading.textContent=source.id;section.append(heading);
   detail(section,say('Input scope','输入范围'),source.inputs.join(' · '));
   if(source.exclude.length)detail(section,say('Excluded paths','排除路径'),source.exclude.join(' · '));
   label.textContent=say('Existing directory on this machine','本机已有工程目录');input.type='text';input.maxLength=16384;input.autocomplete='off';input.dataset.source=source.id;input.id='binding-'+source.id;input.value=old?.signature===signature?old.input.value:'';input.oninput=invalidate;label.append(input);section.append(label);$('bindings').append(section);bindings.set(source.id,{signature,input});
  }
  $('definition-summary').replaceChildren();detail($('definition-summary'),say('Project','项目'),definition.name);detail($('definition-summary'),say('Sources / context entries / checks','工程 / 资料入口 / 检查'),definition.sources.length+' / '+definition.context.length+' / '+definition.checks.length);
  $('bindings-state').textContent=say('Bind every source to an existing local directory. Shared input scope and checks are retained.','为每个工程绑定本机已有目录，共享的输入范围与检查会保留。');
  message(say('Definition read. Review its commands and references, then bind local directories and preview.','定义已读取。请核对命令和资料引用，绑定本机目录后预览。'));
 }catch(error){definition=null;$('bindings').replaceChildren();$('definition-summary').replaceChildren();message(error instanceof SyntaxError?say('The definition is not valid JSON. Keep the text and correct it.','定义不是有效 JSON，请保留内容并修正。'):error.message,true);}
 controls();
}
function renderPreview(data){
 const panel=$('preview-result');panel.replaceChildren();
 const title=document.createElement('h2');title.textContent=say('Review before saving','保存前核对');panel.append(title);
 detail(panel,say('Configuration change','配置变化'),({create:say('Create the local workspace configuration','创建本机工作区配置'),replace:say('Replace the current configuration after review','审阅后替换当前配置'),unchanged:say('Matches the current configuration','与当前配置相同')})[data.mode]||data.mode);
 const planned=data.plannedConfiguration;
 for(const source of data.sources)detail(panel,source.id,source.root+' · '+source.files+(planned?.selectedBySources.includes(source.id)?say(' input files, including planned configuration bytes',' 个输入文件，包含待写配置'):say(' selected input files',' 个所选输入文件')));
 if(planned){const status=({create:say(' is planned for creation and has not been written.',' 为待创建的配置字节，尚未落盘。'),replace:say(' has proposed replacement bytes that have not been applied; the current file is retained.',' 为拟替换的配置字节，尚未应用；原文件仍保留。'),unchanged:say(' matches the current configuration; no write is needed.',' 与当前配置相同，无需写入。')})[data.mode]||say(' contains planned configuration bytes.',' 表示计划配置字节。');detail(panel,say('Planned configuration','待写配置'),planned.path+status+say(' Included by sources: ',' 纳入此配置的工程：')+(planned.selectedBySources.join(' · ')||say('none','无')));}
 const changes=data.changes;
 for(const [scope,group]of [[say('Sources','工程'),changes.sources],[say('Checks','检查'),changes.checks]])for(const [key,label]of [['added',say('added','新增')],['removed',say('removed','移除')],['changed',say('changed','定义变化')],['rebound',say('local directory changed','本机目录变化')]])if(group[key]?.length)detail(panel,scope+' · '+label,group[key].join(' · '));
 if(changes.name)detail(panel,say('Project name','项目名称'),say('Changed','已变化'));
 if(changes.context)detail(panel,say('Context references','资料引用'),say('Changed','已变化'));
 detail(panel,say('Existing requirements','已有需求'),data.taskScope.inspected+say(' inspected; source scope is preserved.',' 项已核对；工程范围保持。'));
 const methods=document.createElement('details'),heading=document.createElement('summary');heading.textContent=say('Review shared references and check commands','核对共享资料与检查命令');methods.append(heading);
 for(const item of data.context)detail(methods,(item.source||say('Workspace','工作区'))+' · '+item.path,item.state==='excluded'?say('Excluded from active context','不纳入当前上下文'):item.resolved);
 for(const check of data.checks){detail(methods,check.id,check.source+' · '+check.cwd);const code=document.createElement('pre');code.textContent=JSON.stringify(check.command);methods.append(code);if(check.sideEffects==='external')detail(methods,say('Effects','影响'),say('This check declares external effects; running it requires its existing authorization.','此检查声明外部影响，运行时仍需原有授权。'));}
 panel.append(methods);
 detail(panel,say('Readiness','运行条件'),say('Local paths and selected inputs inspected. Checks, host access and consumer behavior have not been tested.','已核对本机路径与所选输入；尚未验证检查执行、宿主访问或消费者行为。'));
}
async function inspect(){
 if(busy||!definition||!catalog?.allowApply)return;
 const input={definition,bindings:[...bindings].map(([source,value])=>({source,path:value.input.value.trim()})),expectedConfigDigest:catalog.configDigest,reason:$('reason').value.trim()};
 invalidate();const request=generation;
 if(input.bindings.some(item=>!item.path)||!input.reason){message(say('Bind every source and explain this configuration change before previewing.','请绑定每个工程，并填写本次配置变更说明后预览。'),true);return;}
 busy=true;controls();message(say('Inspecting local bindings and configuration changes…','正在核对本机绑定与配置变化…'));
 try{const data=await api(endpoint+'/preview',{method:'POST',body:JSON.stringify(input)});if(request!==generation)return;preview={input,digest:data.digest};renderPreview(data);message(say('Review the resolved directories, references and commands. Saving will not run them.','请核对实际目录、资料引用与命令。保存不会执行这些命令。'));}
 catch(error){if(request===generation){preview=null;message(error.message,true);}}
 finally{busy=false;controls();}
}
async function save(){
 if(busy||!preview||!catalog?.allowApply||!$('confirm').checked)return;
 const current=preview,request=generation;preview=null;busy=true;controls();
 try{
  const result=await api(endpoint,{method:'POST',body:JSON.stringify({...current.input,expectedPreviewDigest:current.digest})});
  catalog=null;$('confirm').checked=false;
  if(request!==generation){message(say('The reviewed configuration was saved. Your newer draft is retained; refresh configuration before continuing.','已保存此前审阅的配置。较新的草稿保留，请刷新配置后继续。'));return;}
  window.clinxDraft?.reset('definition-form');$('saved').hidden=false;$('saved').focus();
  detail($('preview-result'),say('Saved configuration','已保存配置'),result.path);
  message(result.unchanged?say('Configuration already matches this preview. No new revision or execution was created.','当前配置已与预览相同，没有创建新修订或执行。'):say('Local bindings and the shared definition are saved. Continue with a requirement or review the configured checks. No check or AI work started.','本机绑定与共享定义已保存。可以继续处理需求或查看检查配置，尚未运行检查或启动 AI 工作。'));
 }catch(error){catalog=null;preview=null;$('confirm').checked=false;message(error.message+say(' The save result is not confirmed. Refresh current configuration before preparing another preview; this write is not retried automatically.',' 尚未确认保存结果。请先刷新当前配置，再准备新的预览；此写入不会自动重试。'),true);}
 finally{busy=false;controls();}
}
async function importFile(){
 if(busy||!catalog)return;
 const file=$('definition-file').files?.[0];if(!file)return;
 if(file.size>maxDefinitionBytes){message(say('Use a definition file of at most 256 KiB.','定义文件不能超过 256 KiB。'),true);$('definition-file').value='';return;}
 if(window.clinxDraft?.confirmReplaceAsync&&!await window.clinxDraft.confirmReplaceAsync('definition-form')){$('definition-file').value='';return;}
 invalidate();const request=generation;let loaded=false;busy=true;controls();
 try{const text=await file.text();if(request!==generation)return;$('definition-json').value=text;definition=null;preview=null;$('confirm').checked=false;loaded=true;}
 catch(error){if(request===generation)message(error.message,true);}
 finally{busy=false;$('definition-file').value='';controls();}
 if(loaded&&request===generation)readDefinition();
}
function download(){
 if(busy||!catalog?.definition)return;
 const blob=new Blob([JSON.stringify(catalog.definition,null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download='clinx-workspace-definition.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
 message(say('Definition downloaded. Review commands and references before sharing; only local source paths are omitted.','定义已下载。共享前请核对命令和资料引用；导出仅移除了工程的本机路径。'));
}
$('definition-form').onsubmit=event=>event.preventDefault();
$('definition-json').oninput=editingDefinition;$('definition-file').onchange=importFile;$('load-definition').onclick=readDefinition;$('reason').oninput=invalidate;$('confirm').onchange=controls;
$('use-current').onclick=()=>{if(busy||!catalog?.definition)return;$('definition-json').value=JSON.stringify(catalog.definition,null,2);readDefinition();};
$('download').onclick=download;$('preview-button').onclick=inspect;$('save').onclick=save;$('reload').onclick=load;
controls();if(token)load();else message(say('Open the complete workbench connection link first.','请先打开工作台的完整连接链接。'),true);
`;

export const workspaceDefinitionPolicy = `default-src 'none'; script-src 'sha256-${Buffer.from(sha256(script), 'hex').toString('base64')}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function workspaceDefinitionHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t('clinx reusable project setup', 'clinx 复用工程接入')}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f7f8fb;color:#1d2939;font:15px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}main{max-width:1040px;margin:auto;padding:28px}h1{font-size:28px;line-height:1.4}h2{font-size:19px}h3{font-size:16px}p{overflow-wrap:anywhere}a{color:#6455d9}section.box,details.box,form{background:white;border:1px solid #e5e9f0;border-radius:10px;padding:23px;margin:20px 0}fieldset{border:0;padding:0;min-width:0}label{display:block;margin:14px 0;font-weight:550}input,textarea,button{font:inherit;color:inherit;background:white;border:1px solid #cdd4df;border-radius:7px;padding:9px 12px;max-width:100%}input:not([type=checkbox]),textarea{display:block;width:100%;margin-top:7px}textarea{resize:vertical}button{cursor:pointer}button:disabled{opacity:.45;cursor:not-allowed}#save{background:#6455d9;color:white;border-color:#6455d9}.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:18px}.muted{color:#677489;font-size:13px}#message{white-space:pre-wrap}#message.error{background:#fff2f2;color:#a93442;border:1px solid #f2d1d6;border-radius:7px;padding:12px}.definition-source{border-left:3px solid #e7e2fa;padding:5px 16px;margin:18px 0}.definition-source p{font-size:13px;color:#677489}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f7f8fb;border:1px solid #e5e9f0;border-radius:7px;padding:12px;font-size:12px}summary{cursor:pointer}#saved{border:1px solid #b9d4c6;background:#f0f7f2;border-radius:8px;padding:19px;margin-top:20px}[hidden]{display:none!important}:focus-visible{outline:3px solid #a498ef;outline-offset:3px}@media(max-width:650px){main{padding:18px}section.box,details.box,form{padding:18px}h1{font-size:24px}.actions{align-items:stretch;flex-direction:column}.actions button{width:100%}}
</style><body><main><a href="/workspace">${t('Project setup', '工程接入')}</a> · <a href="/sources">${t('Repositories', '工程与来源')}</a> · <a href="/checks">${t('Check configuration', '检查配置')}</a><h1>${t('Reuse project setup', '复用工程接入')}</h1><p>${t('Bring a reviewed project definition to this machine, bind its existing directories, and keep the shared input scope, references and checks.', '将已审阅的项目定义带到这台机器，绑定已有目录，复用输入范围、资料入口和检查。')}</p><button id="reload" type="button">${t('Refresh configuration status', '刷新配置状态')}</button><p id="message" role="status" aria-live="polite"></p><p id="access" class="muted"></p><section class="box"><h2>${t('Current workspace', '当前工作区')}</h2><div id="current"></div></section>
<details id="export-section" class="box" hidden><summary>${t('Export the current project definition', '导出当前项目定义')}</summary><p>${t('Local source directories are omitted. Commands and references are kept exactly; review them before sharing this file.', '导出会移除工程的本机目录，命令和资料引用会原样保留，请核对后再共享文件。')}</p><label>${t('Definition JSON', '定义 JSON')}<textarea id="export-json" rows="8" readonly data-draft-ignore></textarea></label><div class="actions"><button id="download" type="button" disabled>${t('Download definition', '下载定义')}</button><button id="use-current" type="button" data-replace-draft="definition-form" disabled>${t('Use this definition below', '使用此定义进行绑定')}</button></div></details>
<form id="definition-form" data-track-draft><h2>${t('1. Read a project definition', '1. 读取项目定义')}</h2><fieldset id="definition-fields" disabled><label>${t('Choose a JSON definition file', '选择 JSON 定义文件')}<input id="definition-file" type="file" accept=".json,application/json" data-draft-ignore></label><label>${t('Or paste the definition', '或粘贴定义')}<textarea id="definition-json" rows="9" maxlength="262144" spellcheck="false"></textarea></label></fieldset><button id="load-definition" type="button" disabled>${t('Read definition', '读取定义')}</button><div id="definition-summary"></div><h2>${t('2. Bind directories on this machine', '2. 绑定本机目录')}</h2><p id="bindings-state" class="muted">${t('Read a definition to see the project directories to bind.', '读取定义后，将显示需要绑定的工程。')}</p><fieldset id="binding-fields" disabled><div id="bindings"></div><label>${t('Change description', '变更说明')}<textarea id="reason" rows="2" maxlength="16384" placeholder="${t('For example: Connect this machine using the team project definition', '例如：使用团队项目定义接入这台机器')}"></textarea></label></fieldset><button id="preview-button" type="button" disabled>${t('Preview configuration and local inputs', '预览配置与本机输入')}</button><div id="preview-result" aria-live="polite"></div><label><input id="confirm" type="checkbox" disabled data-draft-ignore> ${t('I reviewed the local directories, references, checks and configuration changes.', '已核对本机目录、资料引用、检查与配置变化。')}</label><button id="save" type="button" disabled>${t('Save reviewed setup', '保存已核对的接入配置')}</button></form>
<section id="saved" hidden tabindex="-1"><h2>${t('Setup saved', '接入配置已保存')}</h2><p>${t('Registration and local bindings are recorded. Verify the checks and host capabilities needed by the next requirement before relying on them.', '已记录项目定义与本机绑定。下一项需求开始前，继续核验实际需要的检查与宿主能力。')}</p><div class="actions"><a href="/">${t('Open requirements', '查看需求')}</a><a href="/checks">${t('Review configured checks', '查看检查配置')}</a></div></section></main><script>${script}</script></body></html>`;
}
