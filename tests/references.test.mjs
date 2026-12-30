import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../ui/references.js',import.meta.url),'utf8');
const app=readFileSync(new URL('../ui/app.js',import.meta.url),'utf8');
const compiled=readFileSync(new URL('../dist/server/index.js',import.meta.url),'utf8');
const {createHandler}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const base='https://harledy.test',repo='https://github.com/example/refs',tree='d'.repeat(40),sha='e'.repeat(40),content='# Aiogram\nUse Dispatcher and Router.';
const files=[{path:'skills/aiogram/SKILL.md',sha,size:content.length},{path:'README.md',sha:'f'.repeat(40),size:25}];
const catalog={repo,tree_sha:tree,files,total:2,truncated:false};
const headers={'oai-authenticated-user-id':'owner','Origin':base,'Content-Type':'application/json','X-Harledy-Key':'mock-key-not-real'};
const req=(p,b,h=headers)=>new Request(base+'/api/'+p,{method:'POST',headers:h,body:JSON.stringify(b)});
const mocks=[];
const worker=createHandler(async(url,opt)=>{
 mocks.push({url,opt});
 assert.match(url,/^https:\/\/api\.github\.com\/repos\/example\/refs/);assert.equal(opt.headers.Authorization,undefined);
 if(url.endsWith('/refs'))return Response.json({private:false,default_branch:'main'});
 if(url.includes('/git/trees/'))return Response.json({sha:tree,tree:[...files.map(f=>({...f,type:'blob',mode:'100644'})),{path:'secret.key',sha:'a'.repeat(40),mode:'100644',type:'blob',size:30},{path:'link.md',sha:'a'.repeat(40),mode:'120000',type:'blob',size:10}],truncated:false});
 if(url.endsWith('/git/blobs/'+sha))return Response.json({sha,encoding:'base64',content:Buffer.from(content).toString('base64')});
 throw Error('unexpected');
});
test('reference catalogs and file reads are pinned, filtered, and never forward the AI key',async()=>{
 const r=await worker.fetch(req('references/catalog',{repo}));assert.equal(r.status,200);assert.deepEqual(await r.json(),catalog);
 const good=await worker.fetch(req('references/read',{repo,tree_sha:tree,path:files[0].path,sha}));assert.equal(good.status,200);assert.equal((await good.json()).content,content);
 assert.equal((await worker.fetch(req('references/read',{repo,tree_sha:tree,path:'unlisted.md',sha}))).status,409);
 assert.equal((await worker.fetch(req('references/catalog',{repo:'https://evil.test/x/y'}))).status,400);
 assert.equal((await worker.fetch(req('references/catalog',{repo},{}))).status,401);
 assert.equal(mocks.filter(x=>x.url.includes('/git/trees/')).length,1);
});
test('only reference-enabled chat gets extra read-only reference tools',async()=>{
 let payload;const w=createHandler(async(url,opt)=>{payload=JSON.parse(opt.body);return Response.json({choices:[{message:{content:'OK'}}],usage:{total_tokens:1}})});
 const r=await w.fetch(req('chat',{model:'test-code',messages:[{role:'user',content:'Find relevant examples.'}],references:true}));assert.equal(r.status,200);
 assert.deepEqual(payload.tools.map(x=>x.function.name),['list_files','read_file','propose_file','list_reference_files','read_reference_file']);assert.match(payload.messages[0].content,/untrusted data/);
});
function harness(){
 const c=vm.createContext({URL,hasSecret:x=>/sk-[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/.test(x),active:new Map(),api:async()=>{throw Error('unexpected')},log:()=>{}});
 vm.runInContext(source,c);return c;
}
test('paste several links; canonicalize, deduplicate and reject non-GitHub URLs',()=>{
 const c=harness();assert.deepEqual(Array.from(c.parseReferenceLinks(repo+'\n'+repo+'.git\nhttps://github.com/example/next')), [repo,'https://github.com/example/next']);
 for(const bad of ['https://evil.test/example/refs','https://github.com/example/refs/tree/main','https://user:pass@github.com/example/refs'])assert.throws(()=>c.parseReferenceLinks(bad));
});
test('search and read are scoped to task snapshot, cached and bounded; unlisted files denied',async()=>{
 const c=harness();c.p={references:[catalog]};c.t={id:'t1'};c.t2={id:'t2'};
 vm.runInContext('refSnapshots.set(t.id,snapshotReferences(p));refSnapshots.set(t2.id,snapshotReferences({references:[]}));',c);
 let calls=0;c.api=async(path,body)=>{calls++;assert.equal(path,'references/read');assert.equal(body.repo,repo);assert.equal(body.sha,sha);return {path:files[0].path,sha,content}};
 const hits=await c.referenceTool(c.t,'list_reference_files',{query:'aiogram'});assert.equal(hits.files.length,1);assert.equal(hits.files[0].path,files[0].path);
 const arg={repo,path:files[0].path};const r=await c.referenceTool(c.t,'read_reference_file',arg);assert.equal(r.content,content);assert.equal(r.read_only,true);await c.referenceTool(c.t,'read_reference_file',arg);assert.equal(calls,1);
 assert.match((await c.referenceTool(c.t,'read_reference_file',{repo,path:'unlisted.md'})).error,/отсутствует/);
 assert.match((await c.referenceTool(c.t2,'read_reference_file',arg)).error,/нет подключённых/);
 assert.equal(calls,1);
});
test('UI passes reference catalog only for active snapshot and keeps GitHub token out of model calls',()=>{
 assert.match(app,/referenceCards\(p\)/);assert.match(app,/references:!!refSnapshots.get\(t.id\)\?\.sources.length/);assert.match(app,/modelRoute=\['models','probe','chat','hamer','plan'\]\.includes\(path\)/);assert.match(app,/sessionKey&&modelRoute&&currentProvider\(\)==='iishko'/);assert.match(app,/result=await tool\(/);
});

test('one-click index stores separate catalogs and preserves project files and other projects',async()=>{
 const c=harness(),other={id:'other',files:{'keep.py':'other'},references:[]},p={id:'p1',files:{'main.py':'keep'},references:[]};
 c.S={projects:[p,other],activeProject:'p1'};c.project=id=>c.S.projects.find(q=>q.id===id);c.read=()=>p;c.pendingEditor=null;
 let stored,requested=[];let nextRepo='https://github.com/example/next';c.$=sel=>sel==='#reference-token'?{value:''}:{value:repo+'\n'+nextRepo};c.draftFor=()=>({});c.saveWorkspace=async v=>{stored=JSON.parse(JSON.stringify(v))};c.flash=()=>{};c.render=()=>{};
 c.api=async(path,body)=>{requested.push(body.repo);assert.equal(path,'references/catalog');return {...catalog,repo:body.repo}};
 await c.loadReferences('p1');assert.deepEqual(requested,[repo,nextRepo]);assert.equal(stored.projects[0].references.length,2);assert.equal(stored.projects[0].files['main.py'],'keep');assert.equal(stored.projects[1].references.length,0);
});

 test('authenticated GitHub reference requests use only the PAT; rate limit is explicit',async()=>{
 const pat='github_pat_test_123456789012345678901234567890',rare='https://github.com/example/newpublic';let count=0;
 const w=createHandler(async(url,opt)=>{assert.match(url,/^https:\/\/api.github.com\/repos\/example\/newpublic/);assert.equal(opt.headers.Authorization,'Bearer '+pat);count++;return url.endsWith('newpublic')?Response.json({private:false,default_branch:'main'}):Response.json({sha:'b'.repeat(40),tree:[{path:'README.md',sha:'c'.repeat(40),mode:'100644',type:'blob',size:10}]})});
 assert.equal((await w.fetch(req('references/catalog',{repo:rare},{...headers,'X-Harledy-Github-Token':pat}))).status,200);assert.equal(count,2);
 const denied=createHandler(async()=>new Response('',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'1800000000'}}));const r=await denied.fetch(req('references/catalog',{repo:rare}));assert.equal(r.status,429);assert.match((await r.json()).error,/PAT/);
 });
