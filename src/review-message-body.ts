import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Reuse the pinned parser; render its tokens through DOM APIs only. Raw HTML,
// images and unsupported tokens stay literal, and links never load by themselves.
const require = createRequire(import.meta.url);
const markedBrowser = readFileSync(
  join(dirname(require.resolve('marked/package.json')), 'lib/marked.umd.js'),
  'utf8',
);

export const messageBodyScript =
  'const messageBodyMarkdown=(()=>{const module={exports:{}};const exports=module.exports;\n' +
  markedBrowser +
  '\nreturn module.exports;})();\n' +
  String.raw`
function messageBodyHref(value){
 if(typeof value!=='string'||!value||value.length>4096||/[\s\u0000-\u001f\u007f\\]/.test(value))return null;
 const absolute=/^https?:\/\//i.test(value),local=/^(?:\/(?!\/)|\.{1,2}\/|#|\?|[^:/?#]+(?:\/|[?#]|$))/.test(value);
 if(!absolute&&!local)return null;
 try{const current=new URL(location.href||location.pathname||'/',location.origin),url=new URL(value,current);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||local&&url.origin!==current.origin)return null;return {href:url.href,external:url.origin!==current.origin};}catch{return null;}
}
function renderMessageBody(parent,value){
 const original=typeof value==='string'?value:String(value??''),text=original.slice(0,65536);
 parent.replaceChildren();parent.classList?.add('clinx-message-body');let remaining=6000;
 const element=(tag,content)=>{if(--remaining<0)throw Error('message display budget');const child=document.createElement(tag);if(content!==undefined)child.textContent=String(content);return child;};
 const literal=(target,content)=>{if(--remaining<0)throw Error('message display budget');target.append(String(content??''));};
 const fallback=(target,token)=>literal(target,token.raw??token.text??'');
 function inline(target,tokens,depth=0){
  if(depth>16)throw Error('message nesting budget');
  for(const token of tokens||[]){
   if(!token||typeof token.type!=='string')continue;
   if(['strong','em','del'].includes(token.type)){const child=element(token.type);inline(child,token.tokens,depth+1);target.append(child);}
   else if(token.type==='codespan')target.append(element('code',token.text));
   else if(token.type==='br')target.append(element('br'));
   else if(token.type==='link'){const safe=messageBodyHref(token.href);if(!safe){fallback(target,token);continue;}const a=element('a');a.href=safe.href;a.rel='noopener noreferrer';if(safe.external)a.target='_blank';inline(a,token.tokens||[{type:'text',text:token.text}],depth+1);target.append(a);}
   else if(token.type==='text'&&token.tokens)inline(target,token.tokens,depth+1);
   else if(token.type==='text'||token.type==='escape')literal(target,token.text);
   else fallback(target,token);
  }
 }
 function blocks(target,tokens,depth=0){
  if(depth>16)throw Error('message nesting budget');
  for(const token of tokens||[]){
   if(!token||typeof token.type!=='string'||token.type==='space')continue;
   if(token.type==='heading'){const heading=element('h'+Math.min(6,Math.max(2,Number(token.depth)+1)));inline(heading,token.tokens,depth+1);target.append(heading);}
   else if(token.type==='paragraph'||token.type==='text'){const p=element('p');if(token.tokens)inline(p,token.tokens,depth+1);else literal(p,token.text);target.append(p);}
   else if(token.type==='code'){const pre=element('pre'),code=element('code',token.text);pre.className='clinx-message-code';pre.append(code);target.append(pre);}
   else if(token.type==='blockquote'){const quote=element('blockquote');blocks(quote,token.tokens,depth+1);target.append(quote);}
   else if(token.type==='list'){const list=element(token.ordered?'ol':'ul');if(token.ordered&&Number.isSafeInteger(token.start)&&token.start>=0)list.setAttribute('start',String(token.start));for(const item of token.items||[]){const li=element('li');if(item.task)literal(li,item.checked?'☑ ':'☐ ');blocks(li,item.tokens,depth+1);list.append(li);}target.append(list);}
   else if(token.type==='table'){
    if(!Array.isArray(token.header)||token.header.length>16||!Array.isArray(token.rows)||token.rows.length>200){fallback(target,token);continue;}
    const scroll=element('div'),table=element('table'),head=element('thead'),heading=element('tr'),body=element('tbody');scroll.className='clinx-message-table';
    const cell=(row,item,index,tag)=>{const td=element(tag);if(tag==='th')td.setAttribute('scope','col');if(['left','center','right'].includes(token.align?.[index]))td.dataset.align=token.align[index];inline(td,item.tokens||[{type:'text',text:item.text}],depth+1);row.append(td);};
    token.header.forEach((item,index)=>cell(heading,item,index,'th'));head.append(heading);table.append(head);
    for(const cells of token.rows){const row=element('tr');cells.slice(0,16).forEach((item,index)=>cell(row,item,index,'td'));body.append(row);}table.append(body);scroll.append(table);target.append(scroll);
   }
   else if(token.type==='hr')target.append(element('hr'));
   else{const p=element('p');fallback(p,token);target.append(p);}
  }
 }
 try{blocks(parent,messageBodyMarkdown.lexer(text,{gfm:true,breaks:false}));}
 catch{const plain=document.createElement('p');plain.textContent=text;parent.replaceChildren(plain);}
 if(original.length>text.length){const note=document.createElement('p');note.className='clinx-message-limit';note.textContent=document.documentElement?.lang==='zh-CN'?'正文显示已截断，请查看原始答复。':'The displayed text is truncated. Read the original reply for more.';parent.append(note);}
}
`;

export const messageBodyCss =
  '.clinx-message-body{font:14px/1.8 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;color:var(--wb-text,#20252d);overflow-wrap:anywhere;white-space:normal}.clinx-message-body>p{margin:0 0 12px;white-space:pre-wrap}.clinx-message-body>:last-child{margin-bottom:0}.clinx-message-body h2,.clinx-message-body h3,.clinx-message-body h4,.clinx-message-body h5,.clinx-message-body h6{margin:24px 0 10px;font-weight:650;line-height:1.5}.clinx-message-body h2{font-size:20px}.clinx-message-body h3{font-size:17px}.clinx-message-body h4,.clinx-message-body h5,.clinx-message-body h6{font-size:15px}.clinx-message-body>:first-child{margin-top:0}.clinx-message-body ul,.clinx-message-body ol{padding-left:24px;margin:10px 0 16px}.clinx-message-body li{margin:5px 0}.clinx-message-body li>p{margin:4px 0}.clinx-message-body blockquote{border-left:3px solid var(--wb-line,#dfe4ee);padding:2px 0 2px 16px;margin:16px 0;color:var(--wb-muted,#687386)}.clinx-message-body :not(pre)>code{font:12px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f1f3f7;border-radius:4px;padding:2px 5px}.clinx-message-body .clinx-message-code{background:#f6f7fa;border:1px solid var(--wb-line,#e2e6ed);border-radius:8px;padding:14px 16px;overflow-x:auto;white-space:pre;margin:14px 0;font:12px/1.75 ui-monospace,SFMono-Regular,Menlo,monospace}.clinx-message-code code{font:inherit;white-space:pre}.clinx-message-table{overflow-x:auto;margin:16px 0}.clinx-message-body table{width:100%;border-collapse:collapse;font-size:13px}.clinx-message-body th,.clinx-message-body td{padding:9px 12px;border:1px solid var(--wb-line,#e2e6ed);vertical-align:top}.clinx-message-body th{background:#f7f8fb;font-weight:600}.clinx-message-body [data-align=center]{text-align:center}.clinx-message-body [data-align=right]{text-align:right}.clinx-message-body hr{border:0;border-top:1px solid var(--wb-line,#e2e6ed);margin:20px 0}.clinx-message-body .clinx-message-limit{font-size:12px;color:#8b6632}';
