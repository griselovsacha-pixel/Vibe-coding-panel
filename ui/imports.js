// Project import: archive stays in the browser. Only approved text files enter the AI workspace.
const ZIP_CAP=20*1024*1024, ZIP_ENTRIES=15000, PROJECT_FILES=500, PROJECT_TEXT=4000000, FILE_TEXT=250000, ASSET_CAP=16*1024*1024, ASSET_FILE_CAP=8*1024*1024;
let importingProject=false;
function zipError(){return Error('Архив повреждён или формат ZIP не поддерживается.')}
function archivePath(path){
 return path.length>0&&path.length<=260&&!/[\\:\x00-\x1f\x7f]/.test(path)&&!path.startsWith('/')&&!path.split('/').some(x=>!x||x==='.'||x==='..'||['__proto__','constructor','prototype'].includes(x));
}
function inflateZipEntry(bytes,declared){
 if(!globalThis.fflate||typeof globalThis.fflate.Inflate!=='function')throw Error('Распаковщик недоступен.');
 let chunks=[],size=0;const inf=new globalThis.fflate.Inflate((part)=>{size+=part.length;if(size>declared||size>ASSET_FILE_CAP)throw zipError();chunks.push(part.slice());});
 for(let i=0;i<bytes.length;i+=1024)inf.push(bytes.subarray(i,i+1024),i+1024>=bytes.length);
 if(!bytes.length||size!==declared)throw zipError();
 const result=new Uint8Array(size);let off=0;for(const part of chunks){result.set(part,off);off+=part.length;}return result;
}
function parseProjectZip(input,{stripRoot=false}={}){
 const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
 if(bytes.byteLength>ZIP_CAP)throw Error('ZIP больше 20 МиБ. Удали сборки, зависимости и медиа.');
 if(bytes.length<22)throw zipError();
 const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u16=i=>dv.getUint16(i,true),u32=i=>dv.getUint32(i,true),decoder=new TextDecoder('utf-8',{fatal:true});
 let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){if(u32(i)===0x06054b50&&i+22+u16(i+20)===bytes.length){end=i;break;}}
 if(end<0||u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10))throw zipError();
 const count=u16(end+10),centralSize=u32(end+12),centralStart=u32(end+16);
 if(count>ZIP_ENTRIES||count===65535||centralStart+centralSize!==end)throw zipError();
 let entries=[],seen=new Set(),pos=centralStart;
 for(let i=0;i<count;i++){
  if(pos+46>end||u32(pos)!==0x02014b50)throw zipError();
  const flags=u16(pos+8),method=u16(pos+10),crc=u32(pos+16),compressed=u32(pos+20),size=u32(pos+24),nl=u16(pos+28),xl=u16(pos+30),cl=u16(pos+32),disk=u16(pos+34),attrs=u32(pos+38),lo=u32(pos+42),next=pos+46+nl+xl+cl;
  if(next>end||!nl||disk||[compressed,size,lo].includes(0xffffffff))throw zipError();
  let raw;try{raw=decoder.decode(bytes.subarray(pos+46,pos+46+nl))}catch{throw zipError();}
  const dir=raw.endsWith('/'),path=dir?raw.slice(0,-1):raw;
  if(!archivePath(path)||seen.has(path))throw Error('ZIP содержит небезопасные или повторяющиеся пути.');
  seen.add(path);pos=next;if(dir)continue;
  const type=(attrs>>>16)&0xf000;
  entries.push({path,flags,method,crc,compressed,size,lo,nl,type,raw});
 }
 if(pos!==end)throw zipError();
 let prefix='';
 if(stripRoot&&entries.length){const root=entries[0].path.split('/')[0];if(entries.every(x=>x.path.startsWith(root+'/')))prefix=root+'/';}
 const files=Object.create(null),assets=Object.create(null);let added=0,total=0,assetBytes=0,assetCount=0,skipped=0,limited=0;
 for(const e of entries){
  const path=e.path.slice(prefix.length),isText=validPath(path),isAsset=validAssetPath(path);
  if((!isText&&!isAsset)||e.type===0xa000||(e.type!==0&&e.type!==0x8000)||(e.flags&1)||![0,8].includes(e.method)){skipped++;continue;}
  if(added+assetCount>=PROJECT_FILES||(isText&&total>=PROJECT_TEXT)||(isAsset&&assetBytes+e.size>ASSET_CAP)||e.size>(isText?FILE_TEXT*4:ASSET_FILE_CAP)){limited++;continue;}
  const lo=e.lo;if(lo+30>centralStart||u32(lo)!==0x04034b50||u16(lo+6)!==e.flags||u16(lo+8)!==e.method)throw zipError();
  const lnl=u16(lo+26),lxl=u16(lo+28),beg=lo+30+lnl+lxl,finish=beg+e.compressed;
  if(beg>centralStart||finish>centralStart||decoder.decode(bytes.subarray(lo+30,lo+30+lnl))!==e.raw)throw zipError();
  if(e.method===0&&e.compressed!==e.size)throw zipError();
  const data=e.method===0?bytes.subarray(beg,finish):inflateZipEntry(bytes.subarray(beg,finish),e.size);
  if(data.length!==e.size||crc32(data)!==e.crc)throw zipError();
  if(isAsset&&!isText){assets[path]={data:encodeAsset(data),size:data.length};assetCount++;assetBytes+=data.length;continue;}
  let content;try{content=decoder.decode(data)}catch{skipped++;continue;}
  if(!safeFile(path,content)){skipped++;continue;}
  if(total+content.length>PROJECT_TEXT){limited++;continue;}
  files[path]=content;added++;total+=content.length;
 }
 return {files,assets,added,assetCount,assetBytes,skipped,limited};
}
function encodeAsset(bytes){let parts=[];for(let i=0;i<bytes.length;i+=16384)parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));return btoa(parts.join(''))}
function decodeAsset(asset){if(!asset||typeof asset.data!=='string'||!Number.isSafeInteger(asset.size)||asset.size<0||asset.size>ASSET_FILE_CAP||asset.data.length>Math.ceil(ASSET_FILE_CAP/3)*4)throw Error('Повреждённый ресурс.');const bytes=Uint8Array.from(atob(asset.data),c=>c.charCodeAt(0));if(bytes.length!==asset.size)throw Error('Повреждённый ресурс.');return bytes}
function assetTree(p){const assets=Object.entries(p.assets||{});return assets.length?'<details class="tree-folder"><summary>Ресурсы / '+assets.length+'</summary>'+assets.map(([n,a])=>'<button class="file" title="'+E(n)+'" data-action="download-asset" data-id="'+E(n)+'">'+E(n)+' · '+Math.ceil(a.size/1024)+' КБ ↓</button>').join('')+'</details>':''}
function downloadProjectAsset(path){const p=read(),a=p?.assets?.[path];if(!a||!validAssetPath(path))return;const bytes=decodeAsset(a),u=URL.createObjectURL(new Blob([bytes])),el=document.createElement('a');el.href=u;el.download=path.split('/').pop();el.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}
function archiveProjectName(name){
 const clean=String(name||'Проект').replace(/\.zip$/i,'').trim().slice(0,80);
 return !clean||hasSecret(clean)?'Импортированный проект':clean;
}
async function finishProjectImport(archive,name,source,repo='',connection=null){
 if(!archive.added&&!archive.assetCount)throw Error('В архиве нет подходящих безопасных файлов.');
 if(!syncEditor())throw Error('Сначала сохрани текущий файл.');
 // Always create a separate project; never silently overwrite existing files or rules.
 const p={id:uid(),name:archiveProjectName(name),desc:source,files:{...archive.files},assets:{...archive.assets},history:[],repo};
 if(connection&&!archive.limited)p.githubSync={repo:connection.repo,ref:connection.ref,revision:connection.sha,base:{...await syncHashes(p.files,p.assets)},pending:[],auto:false,last:now()};
 const next={...S,projects:[...S.projects,p],activeProject:p.id};
 const previous=S;S=next;try{await saveWorkspace(next)}catch{if(S===next)S=previous;throw Error('Недостаточно локального места. Скачай копию проекта и освободи хранилище.')}
 selectedFile='';materialTab='files';log('Проект импортирован',archive.added+' файлов кода, '+archive.assetCount+' ресурсов, '+archive.skipped+' пропущено, '+archive.limited+' по лимиту');
 go('projects');flash(archive.added+' файлов кода, '+archive.assetCount+' ресурсов; '+archive.skipped+' пропущено; '+archive.limited+' по лимиту.');
}
function previewProjectImport(archive,name,source,repo='',connection=null){
 if(!archive.added&&!archive.assetCount)throw Error('В архиве нет подходящих безопасных файлов.');
 const report='<div class="notice neutral">Код: '+archive.added+' · ресурсы: '+archive.assetCount+' · пропущено: '+archive.skipped+' · не поместилось: '+archive.limited+'. Новый отдельный проект, старые файлы не изменяются. Ресурсы сохраняются без передачи модели. Секреты, сессии, базы, ключи и опасные файлы не импортируются.</div>';
 const list='<div class="file-tree" style="max-height:200px;overflow:auto">'+[...Object.keys(archive.files),...Object.keys(archive.assets)].map(p=>'<div><code>'+E(p)+'</code></div>').join('')+'</div>';
 modal('Проверить импорт',field('name','Название проекта',archiveProjectName(name),'text','required maxlength="80"')+report+list,d=>finishProjectImport(archive,d.name,source,repo,connection),'Создать проект');
}
function importZipProject(){
 if(importingProject||!syncEditor())return;
 const el=document.createElement('input');el.type='file';el.accept='.zip,application/zip';el.onchange=async()=>{
  const f=el.files?.[0];if(!f)return;importingProject=true;
  try{if(f.size>ZIP_CAP)throw Error('ZIP больше 20 МиБ.');flash('Распаковываю ZIP…');const archive=parseProjectZip(await f.arrayBuffer());previewProjectImport(archive,f.name,'Импорт ZIP');}catch(e){flash(e.message||'Не удалось импортировать ZIP.')}finally{importingProject=false;}
 };el.click();
}
async function githubArchive(repo,ref,token){
 const res=await fetch('/api/repository/zip',{method:'POST',headers:{'Content-Type':'application/json',...(document.body.dataset.auth==='render'?{'X-Harledy-CSRF':document.body.dataset.csrf}:{})},body:JSON.stringify({repo,ref,token})});
 if(!res.ok){let d;try{d=await res.json()}catch{}throw Error(d?.error||'GitHub вернул ошибку '+res.status)}
 const reader=res.body?.getReader();if(!reader)throw Error('Пустой архив GitHub.');
 let n=0,parts=[];while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>ZIP_CAP){await reader.cancel();throw Error('Архив GitHub больше 20 МиБ.')}parts.push(value)}
 const b=new Uint8Array(n);let offset=0;for(const part of parts){b.set(part,offset);offset+=part.length;}return b;
}
function importGithubProject(){
 if(importingProject||!syncEditor())return;
 modal('Импорт GitHub',field('repo','Ссылка на репозиторий',read()?.repo||'','url','required maxlength="250"')+field('ref','Ветка или SHA (пусто = основная ветка)','','text','maxlength="160"')+field('token','Fine-grained PAT (только для приватного репозитория)','','password','maxlength="512" autocomplete="off"')+'<div class="notice neutral">Для приватного репозитория достаточно Contents: Read. Токен отправляется только GitHub и не сохраняется в проекте. Импортируется отдельная рабочая копия; изменения можно проверить и скачать ZIP. Записи в удалённый репозиторий нет.</div>',d=>{
  const repo=d.repo.trim(),ref=d.ref.trim(),token=d.token.trim();
  const re=/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}\/?$/;
  if(!re.test(repo)||hasSecret(repo)||hasSecret(ref))throw Error('Укажи точную ссылку https://github.com/owner/repo.');
  const name=repo.replace(/\/$/,'').split('/').pop().replace(/\.git$/i,'');
  const fieldEl=$('#form-body input[name="token"]');if(fieldEl)fieldEl.value='';
  importingProject=true;
  setTimeout(async()=>{try{flash('Загружаю архив GitHub…');if(token){if(!/^(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(token))throw Error('Неверный формат PAT.');githubSessionToken=token;}const canonical=parseReferenceLinks(repo)[0],head=await githubHead(canonical,ref);const bytes=await githubArchive(canonical,head.sha,token||githubSessionToken);const archive=parseProjectZip(bytes,{stripRoot:true});previewProjectImport(archive,name,'Рабочая копия GitHub · '+head.ref,canonical,head);}catch(e){flash(e.message||'Ошибка импорта GitHub.')}finally{importingProject=false;}},0);
 },'Загрузить рабочую копию');
}
