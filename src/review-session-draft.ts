// Browser-only, tab-scoped recovery. Callers validate their own private shape.
// Retention never restores an execution preview, permission or automatic dispatch.
export const sessionDraftScript = String.raw`
function sessionDraftStore(name,scope,validate,notice){
 const key='clinx-text-draft:'+name+':'+scope,limit=256*1024;
 let blocked=false;
 function parse(raw){if(typeof raw!=='string'||raw.length>limit)throw Error('size');const data=JSON.parse(raw);if(!validate(data))throw Error('shape');return data;}
 function issue(action){notice(action,true);}
 return {
  read(){try{const raw=sessionStorage.getItem(key);if(raw===null)return null;return parse(raw);}catch{blocked=true;issue('read');return null;}},
  save(data){if(blocked){issue('read');return false;}try{const raw=JSON.stringify(data);parse(raw);sessionStorage.setItem(key,raw);return true;}catch{issue('save');return false;}},
  clear(){try{sessionStorage.removeItem(key);blocked=false;return true;}catch{issue('clear');return false;}}
 };
}
const draftObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const draftKeys=(value,keys)=>draftObject(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
`;
