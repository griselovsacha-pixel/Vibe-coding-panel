import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {deflateRawSync} from 'node:zlib';

const app=readFileSync(new URL('../ui/app.js',import.meta.url),'utf8');
const importer=readFileSync(new URL('../ui/imports.js',import.meta.url),'utf8');
const vendor=readFileSync(new URL('../ui/vendor/fflate-0.8.2.js',import.meta.url),'utf8');
const compiled=readFileSync(new URL('../dist/server/index.js',import.meta.url),'utf8');
const {createHandler}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
function context(){
 const c=vm.createContext({Uint8Array,Uint16Array,Uint32Array,Int32Array,DataView,TextEncoder,TextDecoder,Blob,atob,btoa});
 vm.runInContext(vendor,c);
 vm.runInContext(app.slice(app.indexOf('const secretPath='),app.indexOf('function download(')),c);
 vm.runInContext(app.slice(app.indexOf('function crc32('),app.indexOf('function exportZip(')),c);
 vm.runInContext(importer,c);
 return c;
}
function zip(entries,{method=8}={}){
 const c=context(),locals=[],central=[];let offset=0;
 for(const e of entries){
  let b=Buffer.from(e.content??''),n=Buffer.from(e.path),m=e.method??method,data=m===8?deflateRawSync(b):b,crc=e.crc??c.crc32(b),size=e.size??b.length,flags=e.flags??0x800;
  let l=Buffer.alloc(30+n.length);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(flags,6);l.writeUInt16LE(m,8);l.writeUInt32LE(crc,14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(size,22);l.writeUInt16LE(n.length,26);n.copy(l,30);
  let d=Buffer.alloc(46+n.length);d.writeUInt32LE(0x02014b50);d.writeUInt16LE(0x314,4);d.writeUInt16LE(20,6);d.writeUInt16LE(flags,8);d.writeUInt16LE(m,10);d.writeUInt32LE(crc,16);d.writeUInt32LE(data.length,20);d.writeUInt32LE(size,24);d.writeUInt16LE(n.length,28);d.writeUInt32LE(e.attrs??0,38);d.writeUInt32LE(offset,42);n.copy(d,46);
  locals.push(l,data);central.push(d);offset+=l.length+data.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(central.reduce((n,d)=>n+d.length,0),12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,...central,end]);
}
const arr=x=>JSON.parse(JSON.stringify(x));
test('ordinary DEFLATE archive imports nested UTF-8 code and preserves line endings',()=>{
 const c=context(),data=zip([{path:'проект/main.py',content:'print("привет")\r\n'},{path:'проект/ui/index.html',content:'<h1>OK</h1>'},{path:'проект/.env',content:'SECRET=1'},{path:'проект/img.png',content:'image'},{path:'проект/unsafe.py',content:'password = "supersecretvalue"'}]);
 const r=c.parseProjectZip(data);assert.equal(r.added,2);assert.equal(r.skipped,2);assert.equal(r.assetCount,1);assert.equal(r.files['проект/main.py'],'print("привет")\r\n');assert.equal(r.files['проект/ui/index.html'],'<h1>OK</h1>');
 const gh=c.parseProjectZip(data,{stripRoot:true});assert.deepEqual(arr(gh.files),{'main.py':'print("привет")\r\n','ui/index.html':'<h1>OK</h1>'});
});
test('stored ZIP exported by Harledy round trips; no destructive overwrite',async()=>{
 const c=context(),b=new Uint8Array(await c.zipStored({'src/main.py':'print(1)','README.md':'# Demo'}).arrayBuffer());
 assert.deepEqual(arr(c.parseProjectZip(b).files),{'src/main.py':'print(1)','README.md':'# Demo'});
 c.S={projects:[{id:'old',name:'Old',files:{'main.py':'keep'}}],activeProject:'old'};c.selectedFile='old';c.materialTab='memory';
 let saved;Object.assign(c,{syncEditor:()=>true,uid:()=>'new',saveWorkspace:async value=>{saved=JSON.parse(JSON.stringify(value))},log:()=>{},go:()=>{},flash:()=>{}});
 await c.finishProjectImport(c.parseProjectZip(b),'My project.zip','ZIP');assert.equal(saved.activeProject,'new');assert.equal(saved.projects[0].files['main.py'],'keep');assert.equal(saved.projects[1].files['src/main.py'],'print(1)');
 c.saveWorkspace=async()=>{throw Error('quota')};await assert.rejects(()=>c.finishProjectImport(c.parseProjectZip(b),'Another','ZIP'),/локального места/);assert.equal(c.S.projects.length,2);
});
test('traversal, backslash, absolute and duplicate paths fail closed',()=>{
 const c=context();for(const name of ['../main.py','/etc/main.py','C:/x.py','dir\\x.py','__proto__/x.py'])assert.throws(()=>c.parseProjectZip(zip([{path:name,content:'x'}])),/небезопасные/);
 assert.throws(()=>c.parseProjectZip(zip([{path:'x.py',content:'x'},{path:'x.py',content:'y'}])),/повторяющиеся/);
});
test('bad CRC and forged size fail; encrypted, links, unsupported, oversized excluded',()=>{
 const c=context();assert.throws(()=>c.parseProjectZip(zip([{path:'x.py',content:'hi',crc:0}])),/повреждён/);
 assert.throws(()=>c.parseProjectZip(zip([{path:'x.py',content:'A'.repeat(100000),size:10}])),/повреждён/);
 const r=c.parseProjectZip(zip([{path:'ok.py',content:'ok'},{path:'linked.py',content:'target',attrs:0xa0000000},{path:'encrypted.py',content:'x',flags:0x801},{path:'large.py',content:'A'.repeat(1100000)}]));
 assert.equal(r.added,1);assert.equal(r.skipped,2);assert.equal(r.limited,1);
});
test('project limit reports skipped count, not false complete import',()=>{
 const c=context(),r=c.parseProjectZip(zip(Array.from({length:505},(_,i)=>({path:'file'+i+'.py',content:'print(1)'}))));
 assert.equal(r.added,500);assert.equal(r.limited,5);
});
const base='https://harledy.test',token='github_pat_fake_test_token_only_1234567890123456789',repo='https://github.com/example/project';
const request=(body,headers={'oai-authenticated-user-id':'owner','Origin':base,'Content-Type':'application/json','X-Harledy-Key':'fake-ai-key'})=>new Request(base+'/api/repository/zip',{method:'POST',headers,body:JSON.stringify(body)});
test('GitHub public/private archive import uses fixed authenticated endpoint; no key to codeload',async()=>{
 const data=zip([{path:'example-project-abc/main.py',content:'print(42)'}]),calls=[];
 const w=createHandler(async(url,opt)=>{calls.push({url,opt});if(calls.length===1)return new Response(null,{status:302,headers:{location:'https://codeload.github.com/example/project/legacy.zip/refs/heads/main?token=TEMP'}});return new Response(data,{headers:{'content-type':'application/zip'}})});
 const r=await w.fetch(request({repo,ref:'main',token}),{IISHKO_API_KEY:'fake-ai-key'});assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/zip');
 assert.equal(calls[0].url,'https://api.github.com/repos/example/project/zipball/main');assert.equal(calls[0].opt.headers.Authorization,'Bearer '+token);assert.equal(calls[0].opt.redirect,'manual');assert.equal(calls[1].opt.headers.Authorization,undefined);assert.equal(calls[1].opt.redirect,'error');assert.ok(!JSON.stringify(calls).includes('fake-ai-key'));assert.deepEqual(arr(context().parseProjectZip(await r.arrayBuffer(),{stripRoot:true}).files),{'main.py':'print(42)'});
 const publicWorker=createHandler(async(url,opt)=>{assert.equal(opt.headers.Authorization,undefined);return new Response(data)});assert.equal((await publicWorker.fetch(request({repo,ref:''}))).status,200);
});
test('GitHub repo import rejects malicious URL, redirects, missing identity or token format',async()=>{
 let n=0;const w=createHandler(async()=>{n++;return new Response(null,{status:302,headers:{location:'https://evil.example/archive.zip'}})});
 for(const body of [{repo:'http://127.0.0.1'},{repo,ref:'../main'},{repo,token:'other-provider-secret'}])assert.equal((await w.fetch(request(body))).status,400);
 assert.equal((await w.fetch(request({repo},{}))).status,401);assert.equal(n,0);
 const denied=await w.fetch(request({repo,token}));assert.equal(denied.status,502);assert.equal(n,1);assert.ok(!(await denied.text()).includes(token));
 const w413=createHandler(async()=>new Response('big',{headers:{'content-length':String(21*1024*1024)}}));assert.equal((await w413.fetch(request({repo}))).status,413);
});
test('Materials buttons invoke the ZIP and GitHub import handlers',()=>{
 assert.match(app,/Импорт ZIP','import-zip'/);assert.match(app,/'import-zip':importZipProject/);assert.match(app,/'import-github':importGithubProject/);
});

 test('large real-world archive includes code, configs and opaque resources; binary bytes survive ZIP export',async()=>{
 const c=context(),image=Buffer.from([137,80,78,71,0,255,13,10]),entries=[{path:'Dockerfile',content:'FROM python:3.11'},{path:'.github/workflows/test.yml',content:'name: Test'},{path:'src/large.py',content:'# '+ 'x'.repeat(120000)},{path:'assets/logo.png',content:image},{path:'.env',content:'KEY=x'},{path:'data/session.db',content:'private'}];
 for(let i=0;i<155;i++)entries.push({path:'src/file'+i+'.py',content:'# '+ 'x'.repeat(3000)});
 const r=c.parseProjectZip(zip(entries));assert.equal(r.added,158);assert.equal(r.assetCount,1);assert.equal(r.skipped,2);assert.equal(r.limited,0);assert.deepEqual(Buffer.from(c.decodeAsset(r.assets['assets/logo.png'])),image);
 const out=new Uint8Array(await c.zipStored(r.files,r.assets).arrayBuffer()),round=c.parseProjectZip(out);assert.equal(round.added,158);assert.deepEqual(Buffer.from(c.decodeAsset(round.assets['assets/logo.png'])),image);
 });
