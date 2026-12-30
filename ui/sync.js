// GitHub pull-only sync. Remote files are immutable snapshots; local modifications are never silently overwritten.
const syncBusy=new Set(),syncStates=new Map();
const SYNC_PERIOD=60000;
function syncInfo(p){const g=p?.githubSync;return g&&typeof g.repo==='string'&&typeof g.ref==='string'&&typeof g.revision==='string'&&g.base&&typeof g.base==='object'?g:null}
function syncState(p,text){syncStates.set(p.id,text);if(read()?.id===p.id){const el=$('#github-sync-status');if(el)el.textContent=text}}
function syncCard(p){
 const g=syncInfo(p);if(!p.repo&&!g)return '';
 return section('GitHub · синхронизация','<div class="section-body stack">'+(g?'<p><strong>'+E(g.repo.replace('https://github.com/',''))+'</strong><br><small>Ветка: '+E(g.ref)+' · '+E(g.revision?g.revision.slice(0,8):'не синхронизирована')+'</small></p>':'<p>Подключи рабочую ветку, чтобы обновлять файлы без повторного импорта.</p>')+'<div id="github-sync-status" class="notice neutral">'+E(syncStates.get(p.id)||(!g?'Синхронизация не настроена.':g.auto?'Автопроверка раз в минуту, пока вкладка открыта.':'Автопроверка выключена.'))+'</div>'+(g?'<div class="actions">'+btn('Обновить сейчас','github-sync-now',p.id,'primary')+btn(g.auto?'Пауза автообновления':'Включить автообновление','github-sync-toggle',p.id,'outline')+btn('Настройки','github-sync-config',p.id,'outline')+'</div><small>Чистые файлы обновляются автоматически. Локальные правки и удалённые на GitHub файлы остаются до решения владельца.</small>'+((g.pending||[]).length?btn('Проверить конфликты / '+g.pending.length,'github-sync-review',p.id,'outline'):''):btn('Подключить обновления','github-sync-config',p.id,'primary'))+'</div>');
}
function syncKey(kind,path){return kind+':'+path}
async function syncHashes(files={},assets={}){
 const entries=[...Object.entries(files).map(([path,txt])=>[syncKey('f',path),txt]),...Object.entries(assets).map(([path,a])=>[syncKey('a',path),a.data])];
 const enc=new TextEncoder(),out=Object.create(null);if(!crypto.subtle)throw Error('Для синхронизации нужен безопасный HTTPS-контекст.');
 for(let i=0;i<entries.length;i+=25)await Promise.all(entries.slice(i,i+25).map(async([k,value])=>{const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(String(value))));out[k]=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');}));
 return out;
}
function syncPlan(base,local,remote,oldPending=[]){
 const apply=[],conflicts=[],deleted=[],pending=new Set(oldPending||[]);
 for(const [k,r] of Object.entries(remote)){
  const l=local[k],b=base[k];if(l===r){pending.delete(k);continue;}
  if(l===b){apply.push(k);pending.delete(k);continue;}
  if(r===b){continue;}
  conflicts.push(k);pending.add(k);
 }
 for(const k of Object.keys(base))if(!Object.hasOwn(remote,k)&&Object.hasOwn(local,k)){deleted.push(k);pending.add(k);}
 for(const k of [...pending])if(!Object.hasOwn(local,k)&&!Object.hasOwn(remote,k))pending.delete(k);
 return {apply,conflicts,deleted,pending:[...pending].sort()};
}
function syncUnchanged(p,files,assets){const actual=p.files||{},media=p.assets||{};return Object.keys(actual).length===Object.keys(files).length&&Object.keys(media).length===Object.keys(assets).length&&Object.keys(files).every(k=>actual[k]===files[k])&&Object.keys(assets).every(k=>media[k]?.data===assets[k]?.data)}
function syncBlocked(p){
 const ed=pendingEditor?.pid===p.id?$('#editor'):null;
 return (ed&&ed.value!==p.files[pendingEditor.path])||S.tasks.some(t=>t.project===p.id&&['running','review'].includes(t.status))||!!(chatCtrl&&chatBusyProject===p.id);
}
async function githubHead(repo,ref=''){
 const d=await api('repository/head',{repo,ref});if(typeof d.ref!=='string'||!/^[a-f0-9]{40}$/.test(d.sha||'')||d.repo.toLowerCase()!==repo.toLowerCase())throw Error('Некорректный ответ GitHub.');return d;
}
async function persistSync(p,before){
 try{await saveWorkspace(S)}catch(e){Object.assign(p,before);throw Error('Хранилище не сохранило изменения; локальная копия не обновлена.')}
}
async function syncProject(pid,manual=false){
 const p=project(pid),g=syncInfo(p);if(!p||!g||syncBusy.has(pid))return;
 if(!manual&&(!g.auto||document.visibilityState!=='visible'||read()?.id!==pid||isModal))return;
 if(syncBlocked(p)){syncState(p,'Сохрани файл или прими/отклони текущую задачу перед обновлением.');return;}
 syncBusy.add(pid);syncState(p,'Проверяю версию GitHub…');
 try{
  const h=await githubHead(g.repo,g.ref);if(p.githubSync!==g||read()?.id!==pid)return;
  if(h.sha===g.revision){syncState(p,'Актуальная версия '+h.sha.slice(0,8)+' · '+new Date().toLocaleTimeString('ru-RU'));return;}
  const bytes=await githubArchive(g.repo,h.sha,githubSessionToken),archive=parseProjectZip(bytes,{stripRoot:true});
  if(archive.limited)throw Error('Удалённый проект не помещается в лимиты Harledy. Обновление отменено без изменений.');
  const remote=await syncHashes(archive.files,archive.assets);
  const localFiles={...p.files},localAssets={...(p.assets||{})};const local=await syncHashes(localFiles,localAssets);
  if(p.githubSync!==g||read()?.id!==pid||syncBlocked(p)||(!manual&&!g.auto)||!syncUnchanged(p,localFiles,localAssets)){syncState(p,'Обновление отложено: проект редактируется.');return;}
  // Hash once more only if editor/project changes after the awaited network/hash operations; all following changes are synchronous.
  const plan=syncPlan(g.base,local,remote,g.pending);
  const before={files:p.files,assets:p.assets,history:p.history,githubSync:p.githubSync};
  const files={...p.files},assets={...p.assets},history=[...(p.history||[])];
  for(const key of plan.apply){const path=key.slice(2);if(key.startsWith('f:')){if(Object.hasOwn(files,path))history.unshift({time:now(),path,before:files[path],source:'GitHub '+h.sha.slice(0,8)});files[path]=archive.files[path];}else assets[path]=archive.assets[path];}
  const total=Object.values(files).reduce((n,v)=>n+v.length,0),assetSize=Object.values(assets).reduce((n,a)=>n+a.size,0);
  if(Object.keys(files).length+Object.keys(assets).length>PROJECT_FILES||total>PROJECT_TEXT||assetSize>ASSET_CAP)throw Error('Обновление с локальными правками превышает лимит проекта.');
  Object.assign(p,{files,assets,history:history.slice(0,80),githubSync:{...g,ref:h.ref,revision:h.sha,base:{...remote},pending:plan.pending,last:now()}});
  await persistSync(p,before);
  syncState(p,'Версия '+h.sha.slice(0,8)+' · обновлено '+plan.apply.length+' · на проверке '+plan.pending.length);
  if(route==='projects'&&read()?.id===pid&&!syncBlocked(p))render();
  if(plan.apply.length||plan.pending.length){log('GitHub синхронизирован',p.name+' · '+plan.apply.length+' обновлено, '+plan.pending.length+' на проверке');flash('GitHub: '+plan.apply.length+' файлов обновлено; '+plan.pending.length+' сохранено для проверки.');}
 }catch(e){const message=String(e.message||'Ошибка GitHub').slice(0,250);syncState(p,message);if([401,403,404,429].includes(e.status)||/не помещается|лимит проекта|архив повреждён|недостаточно локального/i.test(message)){g.auto=false;persist();if(route==='projects'&&read()?.id===pid&&!syncBlocked(p))render();}if(manual)flash(message);}
 finally{syncBusy.delete(pid);}
}
function configureGithubSync(pid){
 const p=project(pid);if(!p||syncBusy.has(pid))return;const g=syncInfo(p);
 modal('GitHub · рабочая ветка',field('repo','Репозиторий',g?.repo||p.repo||'','url','required maxlength="250"')+field('ref','Ветка (пусто = основная)',g?.ref||'','text','maxlength="160"')+field('token','PAT Contents: Read (необязательно)','','password','maxlength="512" autocomplete="off"')+'<label class="inline-check"><input type="checkbox" name="auto" '+(!g||g.auto?'checked':'')+'> Автопроверка раз в минуту</label><div class="notice neutral">Синхронизация только на чтение. При первом подключении отличающиеся локальные файлы не перезаписываются.</div>',async d=>{
  const links=parseReferenceLinks(d.repo.trim());if(links.length!==1)throw Error('Укажи один репозиторий.');const repo=links[0],ref=d.ref.trim(),token=d.token.trim();
  if(token){if(!/^(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(token))throw Error('Неверный формат PAT.');githubSessionToken=token;const input=$('#form-body input[name=token]');if(input)input.value='';}
  const h=await githubHead(repo,ref),same=g&&g.repo.toLowerCase()===repo.toLowerCase()&&g.ref===h.ref;
  const before={repo:p.repo,githubSync:p.githubSync};p.repo=repo;p.githubSync={repo,ref:h.ref,auto:!!d.auto,revision:same?g.revision:'',base:same?g.base:{},pending:same?g.pending||[]:[]};
  await persistSync(p,before);setTimeout(()=>{render();syncProject(pid,true)},0);
 },'Подключить');
}
function toggleGithubSync(pid){const p=project(pid),g=syncInfo(p);if(!g)return;g.auto=!g.auto;persist();syncState(p,g.auto?'Автопроверка включена.':'Автопроверка выключена.');render();if(g.auto)syncProject(pid,true);}
async function reviewGithubSync(pid){
 const p=project(pid),g=syncInfo(p);if(!g?.pending?.length||syncBusy.has(pid)||syncBlocked(p))return flash('Сначала сохрани редактируемый файл и закончи текущую задачу.');
 syncBusy.add(pid);
 try{
  const archive=parseProjectZip(await githubArchive(g.repo,g.revision,githubSessionToken),{stripRoot:true});if(archive.limited)throw Error('Снимок не помещается в лимиты.');
  const localFiles={...p.files},localAssets={...(p.assets||{})};const local=await syncHashes(localFiles,localAssets),remote=await syncHashes(archive.files,archive.assets);
  if(p.githubSync!==g||read()?.id!==pid||syncBlocked(p)||!syncUnchanged(p,localFiles,localAssets))throw Error('Проект изменился. Открой проверку снова.');
  const list=g.pending.slice();
  const details=list.map((k,i)=>{const path=k.slice(2),exists=Object.hasOwn(remote,k);return '<label class="inline-check"><input type="checkbox" name="take_'+i+'"> '+E(path)+' — '+(exists?'принять версию GitHub':'удалить локальный файл (на GitHub нет доступной версии)')+'</label>'+(k.startsWith('f:')&&exists?'<details><summary>Локально / GitHub (начало файла)</summary><pre class="diff">'+E(String(p.files[path]??'').slice(0,1600))+'\n--- GitHub ---\n'+E(String(archive.files[path]).slice(0,1600))+'</pre></details>':'');}).join('');
  modal('Локальные изменения и удаления','<p>Отметь только те файлы, для которых хочешь принять удалённое состояние. Остальные останутся без изменений.</p><div class="stack">'+details+'</div>',async d=>{
   if(p.githubSync!==g||syncBlocked(p))throw Error('Проект изменился. Открой проверку снова.');const checked=list.filter((k,i)=>d['take_'+i]);if(!checked.length)return;
   const current=await syncHashes(p.files,p.assets||{});if(p.githubSync!==g||syncBlocked(p)||!syncUnchanged(p,localFiles,localAssets)||checked.some(k=>current[k]!==local[k]))throw Error('Файл изменился после просмотра. Открой проверку снова.');
   const before={files:p.files,assets:p.assets,history:p.history,githubSync:p.githubSync},files={...p.files},assets={...p.assets},history=[...(p.history||[])];
   for(const k of checked){const path=k.slice(2),map=k.startsWith('f:')?files:assets,src=k.startsWith('f:')?archive.files:archive.assets;if(k.startsWith('f:')&&Object.hasOwn(map,path))history.unshift({time:now(),path,before:map[path],source:'GitHub: принято вручную'});if(Object.hasOwn(remote,k))map[path]=src[path];else delete map[path];}
   if(Object.keys(files).length+Object.keys(assets).length>PROJECT_FILES||Object.values(files).reduce((n,v)=>n+v.length,0)>PROJECT_TEXT||Object.values(assets).reduce((n,a)=>n+a.size,0)>ASSET_CAP)throw Error('Изменения превышают лимит проекта.');
   Object.assign(p,{files,assets,history:history.slice(0,80),githubSync:{...g,pending:g.pending.filter(k=>!checked.includes(k))}});await persistSync(p,before);render();flash('Принято: '+checked.length);
  },'Применить выбранное');
 }catch(e){flash(e.message)}finally{syncBusy.delete(pid);}
}
function startSyncPolling(){setInterval(()=>{const p=read();if(p&&syncInfo(p)?.auto)syncProject(p.id,false)},SYNC_PERIOD)}
