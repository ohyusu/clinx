// Tab-local convenience only. A remembered selection never carries permission
// to attach, a request instruction, linked feedback, or an operation to replay.
export const hostSelectionScript = String.raw`
function browserHostSelection(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['version','host','endpoint','source','directory','session','title'].includes(key)))return null;
 const bounded=(text,limit)=>typeof text==='string'&&text.length>0&&text.length<=limit&&!/[\u0000-\u001f\u007f]/.test(text);
 if(value.version!==1||value.host!=='codex'||!bounded(value.endpoint,4096)||!bounded(value.directory,4096)||typeof value.source!=='string'||value.source!==''&&!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value.source)||typeof value.session!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.session)||typeof value.title!=='string'||value.title.length>240||/[\u0000-\u001f\u007f]/.test(value.title))return null;
 return value;
}
function readBrowserHostSelection(key,info){try{const raw=sessionStorage.getItem(key);if(!raw||raw.length>20000)return null;const saved=browserHostSelection(JSON.parse(raw));return saved&&saved.endpoint===info?.endpoint&&info.scopes?.some(scope=>(scope.source||'')===saved.source&&scope.directory===saved.directory)?saved:null;}catch{return null;}}
function saveBrowserHostSelection(key,value){if(!browserHostSelection(value))return false;try{const raw=JSON.stringify(value);if(raw.length>20000)return false;sessionStorage.setItem(key,raw);return true;}catch{return false;}}
`;
