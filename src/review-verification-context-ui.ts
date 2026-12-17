/** Shared URL selection handling. Browser validation is for guidance; the server
 * validates the exact selection and original record again before preparing work. */
export const verificationContextScript = String.raw`
let linkedVerification,verificationSelectionError='';
const verificationValues=new URLSearchParams(location.hash.slice(1)).getAll('verification');
if(verificationValues.length){try{
 if(verificationValues.length!==1||verificationValues[0].length>512)throw new Error();
 const value=JSON.parse(verificationValues[0]);
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='claim,digest,receipt'||typeof value.receipt!=='string'||!/^\.clinx\/runs\/[a-f0-9-]{36}\/receipt\.json$/.test(value.receipt)||typeof value.claim!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value.claim)||typeof value.digest!=='string'||!/^[a-f0-9]{64}$/.test(value.digest))throw new Error();
 linkedVerification=value;
}catch{verificationSelectionError=document.documentElement.lang==='zh-CN'?'结果链接不完整或无效，请返回结果页重新选择。':'The result link is incomplete or invalid. Return to results and select it again.';}}
function verificationParams(query){if(verificationSelectionError)throw new Error(verificationSelectionError);if(linkedVerification)query.set('verification',JSON.stringify(linkedVerification));return query;}
function verificationLocation(){const query=new URLSearchParams();if(verificationSelectionError)query.set('verification','invalid');else if(linkedVerification){query.set('verification',JSON.stringify(linkedVerification));const original=new URLSearchParams(location.hash.slice(1));for(const key of ['focus','scenario','feedback'])for(const value of original.getAll(key))query.append(key,value);}return location.pathname+(query.size?'#'+query:'');}
function renderVerificationContext(value=linkedVerification){const panel=document.getElementById('verification-context');if(!panel)return;panel.hidden=!value&&!verificationSelectionError;document.getElementById('verification-context-label').textContent=verificationSelectionError||(document.documentElement.lang==='zh-CN'?'已带入本次选择的检查结果，核对后继续。范围：':'The selected check result is included for review. Scope: ')+(value?.claim||'');const link=document.getElementById('verification-context-return');link.href=base+'/results'+(value?'#'+new URLSearchParams({receipt:value.receipt,claim:value.claim}):'');}
renderVerificationContext();
`;

export function verificationContextHtml(locale: 'en' | 'zh-CN') {
  const zh = locale === 'zh-CN';
  return `<aside id="verification-context" hidden style="margin:16px 0;padding:14px 18px;border:1px solid #c8c0e9;border-radius:10px;background:#faf8ff"><strong>${zh ? '从检查结果继续' : 'Continue from a check result'}</strong><p id="verification-context-label"></p><a id="verification-context-return">${zh ? '返回结果核对原记录' : 'Review the original result'}</a></aside>`;
}
