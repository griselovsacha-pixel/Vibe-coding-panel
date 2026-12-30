import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const code=readFileSync(new URL('../ui/sync.js',import.meta.url),'utf8'),compiled=readFileSync(new URL('../dist/server/index.js',import.meta.url),'utf8');
const {createHandler}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const c=vm.createContext({crypto:webcrypto,TextEncoder,Uint8Array});vm.runInContext(code,c);
const arr=x=>JSON.parse(JSON.stringify(x));
test('three-way sync updates clean files, keeps concurrent and local-only edits, flags remote deletes',()=>{
 const base={'f:clean.py':'a','f:edited.py':'a','f:conflict.py':'a','f:deleted.py':'a','f:removed-local.py':'a','f:local-deleted-conflict.py':'a'},local={'f:clean.py':'a','f:edited.py':'local','f:conflict.py':'local','f:deleted.py':'a','f:local-only.py':'mine'},remote={'f:clean.py':'b','f:edited.py':'a','f:conflict.py':'b','f:new.py':'b','f:removed-local.py':'a','f:local-deleted-conflict.py':'b'};
 const p=c.syncPlan(base,local,remote);assert.deepEqual(arr(p.apply),['f:clean.py','f:new.py']);assert.deepEqual(arr(p.conflicts),['f:conflict.py','f:local-deleted-conflict.py']);assert.deepEqual(arr(p.deleted),['f:deleted.py']);assert.ok(!p.apply.includes('f:removed-local.py'));
 const again=c.syncPlan(remote,local,remote,p.pending);assert.ok(again.pending.includes('f:conflict.py'));assert.ok(again.pending.includes('f:deleted.py'));
});
test('first connect never overwrites existing different files; hash compares code and assets',async()=>{
 const remote=await c.syncHashes({'main.py':'remote','new.py':'x'},{'logo.png':{data:'AAE='}}),local=await c.syncHashes({'main.py':'local'},{'logo.png':{data:'AAE='}});const p=c.syncPlan({},local,remote);assert.deepEqual(arr(p.apply),['f:new.py']);assert.deepEqual(arr(p.conflicts),['f:main.py']);assert.equal(c.syncUnchanged({files:{'main.py':'local'},assets:{}},{'main.py':'other'},{}),false);
});
const base='https://harledy.test',repo='https://github.com/example/repo',sha='a'.repeat(40),token='github_pat_synthetic_12345678901234567890123456789';
const headers={'oai-authenticated-user-id':'owner','Origin':base,'Content-Type':'application/json','X-Harledy-Github-Token':token,'X-Harledy-Key':'mock-ai-key'};
const req=(body,h=headers)=>new Request(base+'/api/repository/head',{method:'POST',headers:h,body:JSON.stringify(body)});
test('GitHub head resolves default branch, authenticated metadata only, rejects arbitrary refs',async()=>{
 let calls=[];const w=createHandler(async(url,opt)=>{calls.push(url);assert.equal(opt.headers.Authorization,'Bearer '+token);assert.equal(opt.method,'GET');assert.ok(!JSON.stringify(opt).includes('mock-ai-key'));return url.endsWith('/repo')?Response.json({private:true,default_branch:'main'}):Response.json([{sha}]);});
 const r=await w.fetch(req({repo}));assert.equal(r.status,200);assert.deepEqual(await r.json(),{repo,ref:'main',sha});assert.equal(calls.length,2);
 calls=[];const r2=await w.fetch(req({repo,ref:'feature/foo'}));assert.equal(r2.status,200);assert.deepEqual(calls,['https://api.github.com/repos/example/repo/commits?per_page=1&sha=feature%2Ffoo']);
 assert.equal((await w.fetch(req({repo,ref:'../bad'}))).status,400);assert.equal((await w.fetch(req({repo:'https://evil.test/a/b'}))).status,400);assert.equal((await w.fetch(req({repo},{}))).status,401);
});
