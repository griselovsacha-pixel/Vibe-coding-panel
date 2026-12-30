// Local workspace database; migrate legacy LocalStorage only after a successful durable write.
let workspaceDB=null;
function validWorkspace(data){return data&&['projects','agents','tasks','logs','tabs'].every(k=>Array.isArray(data[k]));}
function openWorkspaceDB(){
 if(typeof indexedDB==='undefined')return Promise.resolve(null);
 return new Promise((resolve,reject)=>{const req=indexedDB.open('harledy-workspace-v2',1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('workspace'))req.result.createObjectStore('workspace');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||Error('IndexedDB unavailable'));req.onblocked=()=>reject(Error('Закрой другие вкладки Harledy и обнови страницу.'));});
}
function saveWorkspace(value){
 if(!workspaceDB){try{localStorage.setItem('harledy-v1',JSON.stringify(value));return Promise.resolve()}catch(e){return Promise.reject(e)}}
 return new Promise((resolve,reject)=>{let tx;try{tx=workspaceDB.transaction('workspace','readwrite');tx.objectStore('workspace').put(value,'state');}catch(e){reject(e);return;}tx.oncomplete=()=>resolve();tx.onabort=tx.onerror=()=>reject(tx.error||Error('Не удалось записать рабочую область'));});
}
async function loadWorkspace(){
 workspaceDB=await openWorkspaceDB();if(!workspaceDB)return;
 const existing=await new Promise((resolve,reject)=>{const tx=workspaceDB.transaction('workspace','readonly'),req=tx.objectStore('workspace').get('state');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
 if(validWorkspace(existing))S=existing;
 else await saveWorkspace(S); // keep legacy backup; no deleting data after migration
}
