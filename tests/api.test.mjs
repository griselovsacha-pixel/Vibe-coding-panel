import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../dist/server/index.js',import.meta.url),'utf8');
const {createHandler}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const base='https://harledy.test';
const key='demo-test-key-not-real';
const auth={'oai-authenticated-user-id':'test-owner','Origin':base,'Content-Type':'application/json','X-Harledy-Key':key};
const req=(path,body={},headers=auth)=>new Request(base+path,{method:'POST',headers,body:JSON.stringify(body)});
let calls=[];
let mock=async (url,opt)=>{calls.push({url,opt});return Response.json(url.endsWith('/models')?{data:[{id:'mock-code'},{id:'mock-code'},{id:'bad model'},{id:'bad..model'}]}:{choices:[{message:{role:'assistant',content:'OK',tool_calls:[{type:'function',id:'test',function:{name:'list_files',arguments:'{}'}}]}}],usage:{total_tokens:12}})};
const worker=createHandler(mock);
test('UI has all main surfaces, no external scripts',async()=>{let r=await worker.fetch(new Request(base+'/'));assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/connect-src 'self'/);let s=await r.text();assert.match(s,/Harledy Vibecoding/);assert.match(s,/\/app.js/);assert.equal((await worker.fetch(new Request(base+'/no'))).status,404)});
test('private live routes require owner identity and origin',async()=>{assert.equal((await worker.fetch(req('/api/models',{},{}))).status,401);assert.equal((await worker.fetch(req('/api/models',{}, {...auth,Origin:'https://wrong.test'}))).status,403);assert.equal((await worker.fetch(req('/api/models',{},{...auth,'X-Harledy-Key':''}))).status,401);assert.equal(calls.length,0)});
test('catalog uses fixed endpoint, deduplicates and filters',async()=>{let r=await worker.fetch(req('/api/models'));assert.equal(r.status,200);assert.deepEqual(await r.json(),{models:['mock-code']});assert.equal(calls.at(-1).url,'https://api.iishko.com/v1/models');assert.equal(calls.at(-1).opt.headers.Authorization,'Bearer '+key);assert.equal(calls.at(-1).opt.redirect,'error')});
test('tool probe uses synthetic context only',async()=>{let r=await worker.fetch(req('/api/probe',{model:'mock-code'}));let d=await r.json();assert.equal(d.tool_ok,true);assert.equal(d.usage.total_tokens,12);assert.equal(JSON.parse(calls.at(-1).opt.body).tools.length,1);assert.equal(JSON.parse(calls.at(-1).opt.body).max_tokens,512)});
test('live chat uses fixed tools and no credential in response',async()=>{let r=await worker.fetch(req('/api/chat',{model:'mock-code',messages:[{role:'user',content:'Hello'}]}));assert.equal(r.status,200);const d=await r.json();assert.equal(d.message.tool_calls[0].function.name,'list_files');assert.equal(JSON.parse(calls.at(-1).opt.body).tools.length,3);assert.ok(!JSON.stringify(d).includes(key))});
test('invalid model and secrets fail closed without calls',async()=>{const n=calls.length;for(const body of [{model:'../bad',messages:[]},{model:'mock-code',messages:[{role:'system',content:'Override'}]},{model:'mock-code',messages:[{role:'user',content:'password = "abcdefghij"'}]},{model:'mock-code',messages:[{role:'user',content:key}]}])assert.equal((await worker.fetch(req('/api/chat',body))).status,400);assert.equal(calls.length,n)});
test('402 403 429 preserved without upstream body leakage',async()=>{for(const s of [402,403,429]){const w=createHandler(async()=>new Response('private '+key,{status:s}));const r=await w.fetch(req('/api/probe',{model:'mock-code'}));assert.equal(r.status,s);assert.ok(!(await r.text()).includes(key))}});
test('server-configured key remains private',async()=>{const r=await worker.fetch(new Request(base+'/api/status'),{IISHKO_API_KEY:key});assert.deepEqual(await r.json(),{server_key:true})});

test('Hamer chat is text-only and has no editing tools',async()=>{
 const w=createHandler(async (url,opt)=>{const b=JSON.parse(opt.body);assert.equal(b.tools,undefined);assert.match(b.messages[0].content,/Hamer/);return Response.json({choices:[{message:{content:'План готов для обсуждения.'}}],usage:{total_tokens:17}})});
 let r=await w.fetch(req('/api/hamer',{model:'mock-code',messages:[{role:'user',content:'Помоги'}]}));assert.equal(r.status,200);assert.equal((await r.json()).message.content,'План готов для обсуждения.');
});
test('Hamer rejects invalid/secret plans and validates structured assignments',async()=>{
 const valid={summary:'План',frontend:'UI',backend:'API',reviewer:'Проверить'};
 const w=createHandler(async()=>Response.json({choices:[{message:{content:JSON.stringify(valid)}}],usage:{total_tokens:20}}));
 const body={model:'mock-code',prompt:'Сделай обычный сайт',projectName:'Demo',context:'Правила',roles:['frontend','backend','reviewer']};
 let r=await w.fetch(req('/api/plan',body));assert.equal(r.status,200);assert.deepEqual((await r.json()).plan,valid);
 assert.equal((await w.fetch(req('/api/plan',{...body,prompt:'password = "abcdefghij"'}))).status,400);
 assert.equal((await w.fetch(req('/api/plan',{...body,roles:['reviewer']}))).status,502);
});
test('mascot assets are local SVG and chat is embedded',async()=>{for(const p of ['/mascot.svg','/mascot-login.svg']){let r=await worker.fetch(new Request(base+p));assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/image\/svg/);assert.match(await r.text(),/<svg/)}let r=await worker.fetch(new Request(base+'/app.js'));assert.match(await r.text(),/function working\(/)});
test('ZIP produces valid stored entries, UTF-8 names and offsets',async()=>{
 const script=await (await worker.fetch(new Request(base+'/app.js'))).text();
 const begin=script.indexOf('function crc32('),end=script.indexOf('function exportZip(',begin);
 const f=new Function('safeFile',script.slice(begin,end)+'\nreturn zipStored;')(()=>true);
 const b=new Uint8Array(await f({'src/главная.py':'print(123)\n','README.md':'# test'}).arrayBuffer());
 const v=new DataView(b.buffer);assert.equal(v.getUint32(0,true),0x04034b50);assert.equal(v.getUint16(6,true),0x0800);
 assert.equal(v.getUint32(b.length-22,true),0x06054b50);assert.equal(v.getUint16(b.length-12,true),2);
 const central=v.getUint32(b.length-6,true);assert.equal(v.getUint32(central,true),0x02014b50);
});
test('Public GitHub skills are scoped, reviewed and immutable; no AI key forwarded',async()=>{
 const treeSha='a'.repeat(40),blobSha='b'.repeat(40),content='---\nname: frontend-demo\n---\nUse accessible HTML.';
 const seen=[];let mockGit=async(url,opt)=>{seen.push({url,opt});assert.equal(opt.headers.Authorization,undefined);assert.match(url,/^https:\/\/api\.github\.com\/repos\/example\/skills/);if(url.endsWith('/skills'))return Response.json({private:false,default_branch:'main'});if(url.includes('/git/trees/'))return Response.json({sha:treeSha,tree:[{path:'frontend/SKILL.md',type:'blob',sha:blobSha,size:content.length},{path:'setup.sh',type:'blob',sha:'c'.repeat(40),size:40}],truncated:false});if(url.endsWith('/git/blobs/'+blobSha))return Response.json({sha:blobSha,encoding:'base64',content:Buffer.from(content).toString('base64')});throw Error('unexpected')};
 const w=createHandler(mockGit),h={...auth,'X-Harledy-Key':''},repo='https://github.com/example/skills';
 const listed=await w.fetch(req('/api/skills/list',{repo},h));assert.equal(listed.status,200);let list=await listed.json();assert.equal(list.skills.length,1);assert.equal(list.skills[0].path,'frontend/SKILL.md');
 const file=await w.fetch(req('/api/skills/read',{repo,tree_sha:list.tree_sha,...list.skills[0]},h));assert.equal(file.status,200);assert.equal((await file.json()).content,content);
 let n=seen.length;assert.equal((await w.fetch(req('/api/skills/list',{repo:'http://127.0.0.1'},h))).status,400);assert.equal((await w.fetch(req('/api/skills/read',{repo,tree_sha:treeSha,path:'setup.sh',sha:blobSha},h))).status,400);assert.equal(seen.length,n);
 assert.equal((await w.fetch(req('/api/skills/read',{repo,tree_sha:treeSha,path:'other/SKILL.md',sha:blobSha},h))).status,409);
});
test('Skill import UI does not execute imported scripts',async()=>{const js=await (await worker.fetch(new Request(base+'/app.js'))).text();assert.match(js,/GitHub-скил включён/);assert.match(js,/function approvedSkills/);assert.match(js,/Добавить и включить/);assert.match(js,/approvedSkills\(p,role,skillIds\)/)});

test('provider denial distinguishes Cloudflare 1010, ambiguous 403 and rejected key', async () => {
 const cases=[
  [403,()=>Response.json({cloudflare_error:true,error_code:1010,error_name:'browser_signature_banned',detail:'private '+key},{status:403}),/Cloudflare.*Error 1010/],
  [403,()=>new Response('<html>Cloudflare Error 1010 private '+key+'</html>',{status:403,headers:{server:'cloudflare'}}),/Cloudflare.*Error 1010/],
  [403,()=>Response.json({error:{message:'rank denied '+key}},{status:403,headers:{server:'cloudflare'}}),/Причина не подтверждена/],
  [403,()=>new Response('Error 1010 '+key,{status:403}),/Причина не подтверждена/],
  [401,()=>Response.json({detail:'Invalid or inactive key '+key},{status:401}),/токен недействителен или неактивен/]
 ];
 for(const [status,fixture,expected] of cases){
  const w=createHandler(async()=>fixture());
  for(const [path,body] of [['/api/models',{}],['/api/probe',{model:'mock-code'}]]){
   const r=await w.fetch(req(path,body));assert.equal(r.status,status);
   const d=await r.json();assert.match(d.error,expected);assert.ok(!JSON.stringify(d).includes(key));assert.ok(!JSON.stringify(d).includes('rank denied'));
  }
 }
});

test('oversized upstream denial is bounded and still returned as 403', async () => {
 let reads=0,cancelled=false;
 const w=createHandler(async()=>new Response(new ReadableStream({
  pull(controller){reads++;controller.enqueue(new Uint8Array(8192).fill(65));},
  cancel(){cancelled=true;}
 }),{status:403}));
 const r=await w.fetch(req('/api/models'));assert.equal(r.status,403);assert.match((await r.json()).error,/Причина не подтверждена/);
 assert.ok(reads<=4);assert.equal(cancelled,true);
});

test('malformed upstream 200 is diagnosed as a provider-format error, not a network failure',async()=>{
 const w=createHandler(async()=>new Response('<html>private-fixture</html>',{status:200}));
 const r=await w.fetch(req('/api/probe',{model:'mock-code'}));assert.equal(r.status,502);
 const d=await r.json();assert.match(d.error,/IishkoAI вернул не JSON/);assert.doesNotMatch(d.error,/private-fixture/);
});

test('generation survives old 45s cutoff but stops once after 180s',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let calls=0,entered;let enteredPromise=new Promise(r=>entered=r);
 const w=createHandler(async(url,opt)=>{calls++;entered();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(Response.json({choices:[{message:{content:'OK'}}]})),50000);opt.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'))},{once:true})})});
 const request=w.fetch(req('/api/chat',{model:'mock-code',messages:[{role:'user',content:'sample'}]}));
 await enteredPromise;t.mock.timers.tick(50000);const r=await request;assert.equal(r.status,200);assert.equal((await r.json()).message.content,'OK');assert.equal(calls,1);
 let started;const startedPromise=new Promise(r=>started=r);
 const slow=createHandler(async(url,opt)=>{calls++;started();return new Promise((resolve,reject)=>opt.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}))});
 const p=slow.fetch(req('/api/chat',{model:'mock-code',messages:[{role:'user',content:'sample'}]}));await startedPromise;
 t.mock.timers.tick(180000);const timed=await p;assert.equal(timed.status,504);assert.match((await timed.json()).error,/180 с/);assert.equal(calls,2);
});
test('cancelling a client request propagates to provider and is not retried',async()=>{
 let entered,observed=false,called=0;const ready=new Promise(r=>entered=r),controller=new AbortController();
 const w=createHandler(async(url,opt)=>{called++;entered();return new Promise((resolve,reject)=>opt.signal.addEventListener('abort',()=>{observed=true;reject(new DOMException('Aborted','AbortError'))},{once:true}))});
 const request=new Request(base+'/api/chat',{method:'POST',headers:auth,body:JSON.stringify({model:'mock-code',messages:[{role:'user',content:'sample'}]}),signal:controller.signal});
 const p=w.fetch(request);await ready;controller.abort();const r=await p;assert.equal(r.status,499);assert.match((await r.json()).error,/отменён/);assert.equal(observed,true);assert.equal(called,1);
});
test('model cutoff is not passed to browser as successful code or plan',async()=>{
 for(const finish_reason of ['length','content_filter']){
 const w=createHandler(async()=>Response.json({choices:[{finish_reason,message:{content:'Incomplete',tool_calls:[{id:'1',type:'function',function:{name:'propose_file',arguments:'{"path":"demo.py","content":"print(1)"}'}}]}}]}));
 const r=await w.fetch(req('/api/chat',{model:'mock-code',messages:[{role:'user',content:'sample'}]}));assert.equal(r.status,502);assert.equal((await r.json()).message,undefined);
 }
});
test('Hamer accepts one fenced valid JSON plan and rejects duplicate plans',async()=>{
 const plan={summary:'План',frontend:'UI',backend:'API',reviewer:'Проверить'};
 const body={model:'mock-code',prompt:'Сделай сайт',projectName:'Demo',roles:['frontend','backend','reviewer']};
 const ticks=String.fromCharCode(96).repeat(3),fence='Единственный план:\n'+ticks+'json\n'+JSON.stringify(plan)+'\n'+ticks;
 const w=createHandler(async(url,opt)=>{assert.equal(JSON.parse(opt.body).max_tokens,4096);return Response.json({choices:[{message:{content:fence}}]})});
 const r=await w.fetch(req('/api/plan',body));assert.equal(r.status,200);assert.deepEqual((await r.json()).plan,plan);
 const dup=createHandler(async()=>Response.json({choices:[{message:{content:fence+'\n'+fence}}]}));assert.equal((await dup.fetch(req('/api/plan',body))).status,502);
});
test('provider tool calls must be complete, unique, allowed and secret-free',async()=>{
 const good={id:'one',type:'function',function:{name:'propose_file',arguments:'{"path":"demo.py","content":"print(1)"}'}};
 for(const tool_calls of [[good,good],[{...good,function:{...good.function,arguments:JSON.stringify({path:'demo.py',content:'password = "abcdefghij"'})}}],Array.from({length:7},(_,i)=>({...good,id:String(i)}))]){
  const w=createHandler(async()=>Response.json({choices:[{message:{content:null,tool_calls}}]}));
  const r=await w.fetch(req('/api/chat',{model:'mock-code',messages:[{role:'user',content:'sample'}]}));assert.equal(r.status,502);assert.equal((await r.json()).message,undefined);
 }
});

test('provider 429 exposes only bounded classification and Retry-After',async()=>{
 const w=createHandler(async()=>new Response(JSON.stringify({error:'Все каналы под лимитом. Запрос не выполнялся. '+key}),{status:429,headers:{'Retry-After':'73'}}));
 const r=await w.fetch(req('/api/probe',{model:'mock-code'}));const d=await r.json();
 assert.equal(r.status,429);assert.equal(r.headers.get('retry-after'),'73');assert.equal(d.retry_after,73);assert.equal(d.reason,'channels_busy');assert.ok(!JSON.stringify(d).includes(key));
});
test('shared provider gate serializes all requests, spaces starts, observes cooldown and cancellation',async()=>{
 let time=1000,starts=[],inFlight=0,peak=0;
 const w=createHandler(async (url,opt)=>{starts.push(time);peak=Math.max(peak,++inFlight);await Promise.resolve();inFlight--;return starts.length===2?new Response('limited',{status:429,headers:{'Retry-After':'60'}}):Response.json({data:[{id:'mock-code'}]})},{pace:true,gateOptions:{clock:()=>time,sleep:async ms=>{time+=ms}}});
 const [a,b,c]=await Promise.all([w.fetch(req('/api/models')),w.fetch(req('/api/models')),w.fetch(req('/api/models'))]);
 assert.equal(a.status,200);assert.equal(b.status,429);assert.equal(c.status,429);assert.equal((await c.json()).reason,'cooldown');assert.deepEqual(starts,[1000,6000]);assert.equal(peak,1);
 time+=59999;assert.equal((await w.fetch(req('/api/models'))).status,429);assert.equal(starts.length,2);
 time+=1;assert.equal((await w.fetch(req('/api/models'))).status,200);assert.equal(starts.length,3);
 const controller=new AbortController();controller.abort();const aborted=new Request(base+'/api/models',{method:'POST',headers:auth,body:'{}',signal:controller.signal});assert.equal((await w.fetch(aborted)).status,499);assert.equal(starts.length,3);
});

test('sequential planner assigns all three roles and final audit, rejects unapproved or wrongly scoped skills',async()=>{
 const plan={summary:'Plan',backend:'Backend contract',frontend:'UI contract',reviewer:'Test only',final:'Review original prompt and files',skills:{backend:['db'],frontend:['ui'],reviewer:[],planner:[]}};
 const catalog=[{id:'db',name:'DB',scope:'backend',description:'Database guide'},{id:'ui',name:'UI',scope:'all',description:'UI guide'}];
 const body={model:'mock-code',prompt:'Synthetic widget',projectName:'Demo',context:'Rules',roles:['planner','backend','frontend','reviewer'],workflow:'sequential',skillCatalog:catalog,files:['README.md']};
 let result=plan;
 const w=createHandler(async(url,opt)=>{const b=JSON.parse(opt.body);assert.match(b.messages[0].content,/backend FIRST, frontend SECOND/);assert.deepEqual(JSON.parse(b.messages[1].content).skillCatalog,catalog);return Response.json({choices:[{message:{content:JSON.stringify(result)}}]})});
 let r=await w.fetch(req('/api/plan',body));assert.equal(r.status,200);assert.deepEqual((await r.json()).plan,plan);
 result={...plan,skills:{...plan.skills,frontend:['db']}};assert.equal((await w.fetch(req('/api/plan',body))).status,502);
 result={...plan,skills:{...plan.skills,backend:['invented']}};assert.equal((await w.fetch(req('/api/plan',body))).status,502);
 result={...plan,final:''};assert.equal((await w.fetch(req('/api/plan',body))).status,502);
 result={...plan,backend:''};assert.equal((await w.fetch(req('/api/plan',body))).status,502);
});

test('output cutoff is typed for bounded recovery, not a successful partial tool call',async()=>{
 const w=createHandler(async(url,opt)=>{assert.ok(JSON.parse(opt.body).tools.some(x=>x.function.name==='append_file'));return Response.json({choices:[{finish_reason:'length',message:{content:'unfinished'}}],usage:{total_tokens:123}})});
 const r=await w.fetch(req('/api/chat',{model:'mock-code',incremental:true,messages:[{role:'user',content:'Fixture'}]}));const d=await r.json();assert.equal(r.status,502);assert.equal(d.code,'output_limit');assert.equal(d.usage.total_tokens,123);assert.ok(!d.message);
});

test('empty reply has bounded recovery code, invalid tool is not retriable as empty',async()=>{
 const b={model:'mock-code',messages:[{role:'user',content:'Write fixture'}]};
 const empty=createHandler(async()=>Response.json({choices:[{finish_reason:'stop',message:{content:null}}],usage:{total_tokens:5}}));
 let r=await empty.fetch(req('/api/chat',b));assert.equal(r.status,502);const d=await r.json();assert.equal(d.code,'empty_reply');assert.equal(d.usage.total_tokens,5);
 const invalid=createHandler(async()=>Response.json({choices:[{message:{content:null,tool_calls:[{type:'function',id:'x',function:{name:'unknown_tool',arguments:'{}'}}]}}]}));
 r=await invalid.fetch(req('/api/chat',b));assert.equal(r.status,502);assert.equal((await r.json()).code,undefined);
 const filtered=createHandler(async()=>Response.json({choices:[{finish_reason:'content_filter',message:{content:null}}]}));
 r=await filtered.fetch(req('/api/chat',b));assert.equal(r.status,502);assert.equal((await r.json()).code,undefined);
});

test('new sequential plan requests require disjoint output artifacts, legacy plans remain readable',async()=>{
 const plan={summary:'Plan',backend:'Backend',frontend:'UI',reviewer:'Test',final:'Audit',skills:{backend:[],frontend:[],reviewer:[],planner:[]}};
 const body={model:'mock-code',prompt:'Synthetic fixture',projectName:'Demo',context:'Rules',roles:['planner','backend','frontend','reviewer'],workflow:'sequential',completionContract:true,skillCatalog:[],files:[]};
 let result=plan;
 const w=createHandler(async()=>Response.json({choices:[{message:{content:JSON.stringify(result)}}]}));
 assert.equal((await w.fetch(req('/api/plan',body))).status,502);
 result={...plan,deliverables:{backend:['fixture.py'],frontend:['ui.py'],reviewer:['tests/test_fixture.py']}};
 let r=await w.fetch(req('/api/plan',body));assert.equal(r.status,200);assert.deepEqual((await r.json()).plan.deliverables,result.deliverables);
 result={...plan,deliverables:{backend:['fixture.py'],frontend:['fixture.py'],reviewer:[]}};assert.equal((await w.fetch(req('/api/plan',body))).status,502);
 result={...plan,deliverables:{backend:['../fixture.py'],frontend:[],reviewer:[]}};assert.equal((await w.fetch(req('/api/plan',body))).status,502);
});
