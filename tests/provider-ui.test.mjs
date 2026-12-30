import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../ui/app.js',import.meta.url),'utf8');
function harness({key=true,models=['demo-model'],error=null,status=200}={}){
 const calls=[],notices=[],messages=[],dialogs=[];
 const c=vm.createContext({S:{agents:[],tasks:[]},persist:()=>{},sessionKey:'',connected:false,available:[],tested:{},serverKey:false,connecting:false,checkingStatus:true,connectionError:'',active:new Map(),plan:new Set(),chatCtrl:null,route:'chat',pendingEditor:null,chatSelection:'demo-model',flash:m=>notices.push(m),log:()=>{},render:()=>{},go:()=>{},$:()=>null,fetch:async()=>({ok:status===200,status,json:async()=>({server_key:key})}),api:async(path)=>{calls.push(path);if(error)throw Error(error);return {models}},read:()=>({id:'project',name:'Test'}),hasSecret:()=>false,addChat:(...m)=>messages.push(m),modal:(...m)=>dialogs.push(m),E:x=>x});
 vm.runInContext(source.slice(source.indexOf('const roleModelPreferences='),source.indexOf('const roles=')),c);
 vm.runInContext(source.slice(source.indexOf('async function connect('),source.indexOf('function stop(')),c);
 vm.runInContext(source.slice(source.indexOf('function planRequest('),source.indexOf('function launchDraft(')),c);
 return {c,calls,notices,messages,dialogs};
}
test('server key automatically loads models, no model inference on boot',async()=>{const h=harness();await h.c.bootProvider();assert.equal(h.c.connected,true);assert.deepEqual(h.calls,['models']);assert.equal(h.c.available[0],'demo-model');});
test('provider denial remains visible, real plan never falls back to demo',async()=>{const h=harness({error:'HTTP 403'});await h.c.bootProvider();assert.equal(h.c.connected,false);assert.match(h.c.connectionError,/403/);h.c.planRequest('Write a project');assert.equal(h.dialogs.length,0);assert.equal(h.messages[0][3].meta,'Задача не запущена');assert.deepEqual(h.calls,['models']);});
test('no configured key does not call provider or launch automatic demo',async()=>{const h=harness({key:false});await h.c.bootProvider();h.c.planRequest('Write a project');assert.deepEqual(h.calls,[]);assert.equal(h.dialogs.length,0);assert.equal(h.c.connected,false);});
test('empty catalog is not a successful connection',async()=>{const h=harness({models:[]});await h.c.bootProvider();assert.equal(h.c.connected,false);assert.match(h.c.connectionError,/не вернул доступных моделей/);});

test('API errors keep HTTP status even for non-JSON proxy replies and never show raw content',async()=>{
 const c=vm.createContext({hasSecret:s=>s.includes('private-fixture'),Error});
 vm.runInContext(source.slice(source.indexOf('async function parseApiResponse('),source.indexOf('async function api(')),c);
 for(const status of [401,403,413,429,502,503,504,200]){
  await assert.rejects(()=>c.parseApiResponse(new Response('<html>private-fixture</html>',{status})),e=>e.status===(status===200?502:status)&&e.message.includes('HTTP '+status)&&!e.message.includes('private-fixture'));
 }
 await assert.rejects(()=>c.parseApiResponse(Response.json({error:'Тестовый лимит'},{status:429})),e=>e.status===429&&e.message.includes('Тестовый лимит'));
 assert.deepEqual(await c.parseApiResponse(Response.json({message:{content:'OK'}})),{message:{content:'OK'}});
});

test('catalog refresh repairs obsolete agent and retryable task models, preserves valid choices and completed history',async()=>{
 const models=['bytedance-seed/seedream-5-0-flash','recraft/recraft-v4.1-flash','glm-5.4','glm-5.3','glm-5.3-flash','qwen3.8-omni-flash'];
 const h=harness({models});
 h.c.S.agents=[{id:'p',role:'planner',enabled:true,model:'gpt-6.3-astra'},{id:'f',role:'frontend',model:'qwen3.8-27b'},{id:'b',role:'backend',model:'qwen3.8-27b'},{id:'r',role:'reviewer',model:'glm-5.3-flash'},{id:'c',role:'custom',model:'qwen3.8-omni-flash'}];
 h.c.S.tasks=[{agent:'p',mode:'live',status:'failed',model:'gpt-6.3-astra'},{agent:'f',mode:'live',status:'queued',model:'qwen3.8-27b'},{agent:'b',mode:'live',status:'done',model:'gpt-6.3-astra'},{agent:'r',mode:'live',status:'queued',model:'glm-5.3'}];
 h.c.chatSelection='gpt-6.3-astra';
 await h.c.bootProvider();
 assert.equal(h.c.connected,true);assert.equal(h.c.chatSelection,'glm-5.3');
 assert.deepEqual(h.c.S.agents.map(a=>a.model),['glm-5.3','qwen3.8-omni-flash','qwen3.8-omni-flash','glm-5.3-flash','qwen3.8-omni-flash']);
 assert.deepEqual(h.c.S.tasks.map(t=>t.model),['glm-5.3','qwen3.8-omni-flash','gpt-6.3-astra','glm-5.3']);
 assert.equal(h.c.available.length,4);assert.ok(!h.c.available.some(m=>m.includes('seedream')||m.includes('recraft')));
});
test('unknown future text model is used only if present; image-only key cannot start coding',async()=>{
 let h=harness({models:['future-text-model']});h.c.S.agents=[{id:'a',role:'planner',model:'gpt-6.3-astra'}];await h.c.bootProvider();assert.equal(h.c.S.agents[0].model,'future-text-model');
 h=harness({models:['recraft/recraft-v4.1-flash']});await h.c.bootProvider();assert.equal(h.c.connected,false);assert.match(h.c.connectionError,/нет доступных текстовых моделей/);
});

test('coding task cannot report success when model has not actually proposed a file',async()=>{
 const task={id:'x',agent:'a',project:'p',prompt:'write file',patches:[],calls:0},stats={calls:0,tokens:0};
 const c=vm.createContext({agent:()=>({role:'backend',description:'code'}),project:()=>({name:'demo'}),depIds:()=>[],S:{settings:{perTask:3,cap:20},tasks:[task]},metaContexts:new Map(),refSnapshots:new Map(),day:()=>stats,persist:()=>{},log:()=>{},isModal:true,route:'working',wait:async()=>{},patchDiagnostics:()=>[],modelFor:()=> 'mock-code',api:async()=>({message:{content:'Работа якобы готова'}}),hasSecret:()=>false,DOMException,JSON});
 vm.runInContext(source.slice(source.indexOf('async function requestWithCooldown('),source.indexOf('async function start(')),c);
 await assert.rejects(()=>c.runLive(task,new AbortController().signal),/не предложил ни одного файла/);
 assert.equal(task.patches.length,0);
});
test('partial review keeps incomplete status and blocks conflict overwrite',()=>{
 const path='demo.py',p={files:{[path]:'old'},history:[]},t={id:'x',project:'p',agent:'a',status:'failed',note:'timeout',patches:[{path,before:'old',after:'new'}]};
 const c=vm.createContext({S:{tasks:[t]},project:()=>p,agent:()=>({name:'QA'}),syncEditor:()=>true,patchDiagnostics:()=>[],safeFile:()=>true,fits:()=>true,now:()=>'' ,log:()=>{},render:()=>{},persist:()=>{},flash:()=>{},schedulePump:()=>{},rememberReport:()=>{throw Error('partial cannot mark a report complete')}});
 vm.runInContext(source.slice(source.indexOf('function apply('),source.indexOf('function schedulePump(')),c);
 p.files[path]='other';c.apply('x',true);assert.equal(p.files[path],'other');assert.equal(t.patches.length,1);
 p.files[path]='old';c.apply('x',true);assert.equal(p.files[path],'new');assert.equal(t.status,'failed');assert.equal(t.patches.length,0);assert.equal(p.history.length,1);
});

test('429 pauses once, resumes with same proposed files and respects cancellation',async()=>{
 const notes=[],waits=[],t={id:'test',patches:[{path:'fixture.py',after:'print(1)'}]},signal=new AbortController().signal;
 const c=vm.createContext({log:(...v)=>notes.push(v),persist:()=>{},refreshRunProgress:()=>{},wait:async()=>{},Error});
 vm.runInContext(source.slice(source.indexOf('async function requestWithCooldown('),source.indexOf('function refreshRunProgress(')),c);
 let n=0;const limited=Object.assign(Error('limited'),{status:429,retryAfter:7});
 const result=await c.requestWithCooldown(t,async()=>{if(++n===1)throw limited;return 'ok'},signal,async ms=>{waits.push(ms);assert.equal(t.patches[0].after,'print(1)');assert.match(t.note,/ожидание лимита/);});
 assert.equal(result,'ok');assert.equal(n,2);assert.deepEqual(waits,[7000]);assert.equal(t.rateRetryUsed,true);
 await assert.rejects(()=>c.requestWithCooldown(t,async()=>{n++;throw limited},signal,async()=>{throw Error('must not wait twice')}),/limited/);assert.equal(n,3);
 const stopped={id:'stop',patches:[]};await assert.rejects(()=>c.requestWithCooldown(stopped,async()=>{throw limited},signal,async()=>{throw new DOMException('Aborted','AbortError')}),e=>e.name==='AbortError');
 const long={id:'long',patches:[]};await assert.rejects(()=>c.requestWithCooldown(long,async()=>{throw Object.assign(Error('long'),{status:429,retryAfter:3600})},signal,async()=>{throw Error('must not shorten Retry-After')}),/long/);
});

test('pipeline has deterministic role order, selected skills and each stage sees only approved earlier tasks',()=>{
 const roles=['planner','backend','frontend','reviewer'];const s={agents:roles.map(role=>({enabled:true,id:role,role,model:'fixture'})),tasks:[],tabs:[]};
 const p={id:'p',name:'Fixture',githubSkills:[{id:'b',scope:'backend',name:'Backend',content:'rules',path:'SKILL.md',enabled:true},{id:'x',scope:'all',name:'Off',content:'rules',path:'SKILL.md',enabled:false}]};
 let id=0;const c=vm.createContext({S:s,available:['fixture'],uid:()=>String(++id),now:()=>'',githubSkillList:p=>p.githubSkills,hasSecret:()=>false,pickRoleModel:()=> 'fixture',modelFor:t=>t.model,plan:new Set(),log:()=>{},agent:x=>s.agents.find(a=>a.id===x),addChat:()=>{},persist:()=>{},schedulePump:()=>{},render:()=>{},scrollChat:false});
 vm.runInContext(source.slice(source.indexOf('function teamTaskTemplate('),source.indexOf('function planRequest(')),c);
 const team=c.buildTeam(p,'Widget','original prompt','live',{summary:'plan',backend:'Data',frontend:'Interface',reviewer:'Tests',final:'Review',skills:{backend:['b','x'],frontend:['b'],reviewer:[],planner:[]}},'fixture',true);
 assert.deepEqual(Array.from(team,t=>t.pipelineStage),['plan','backend','frontend','reviewer','final']);
 assert.deepEqual(Array.from(team,t=>t.depends.length),[0,1,2,3,4]);assert.deepEqual(Array.from(team[1].skillIds),['b']);assert.equal(team[2].skillIds.length,0);
 assert.equal(team[4].originalPrompt,'original prompt');assert.equal(team[4].model,'fixture');assert.equal(team[4].autoApply,true);
});
test('pipeline prevents overwrite of accepted previous files, reviewer restricted to test paths; final refuses unread or changed files',()=>{
 const previous={id:'a',status:'done',pipeline:'p',patches:[{path:'backend.py'}]},t={id:'z',project:'pr',pipeline:'p',pipelineStage:'reviewer',depends:['a'],result:'',patches:[]};
 const files={'backend.py':'a'},contexts=new Map([['z',{...files}]]),messages=[];
 const c=vm.createContext({S:{tasks:[previous,t]},depIds:t=>t.depends,contexts,HarledyPython:{checkPython:()=>[]},project:()=>({files}),addChat:(...v)=>messages.push(v),hasSecret:()=>false,projection:()=>null,safeFile:()=>true});
 vm.runInContext(source.slice(source.indexOf('function priorPipelineFiles('),source.indexOf('function tool(')),c);
 assert.match(c.stagePatch(t,'backend.py','b').error,/принадлежит/);assert.match(c.stagePatch(t,'other.py','b').error,/тестовые/);assert.equal(c.isTestPath('tests/test_demo.py'),true);
 vm.runInContext(source.slice(source.indexOf('function finalVerdict('),source.indexOf('async function start(')),c);
 t.pipelineStage='final';t.result=JSON.stringify({verdict:'pass',summary:'OK',missing:[]});assert.throws(()=>c.finalVerdict(t),/непроверенные/);
 t.readFiles=['backend.py'];t.result=JSON.stringify({verdict:'pass',summary:'OK',missing:[]});c.finalVerdict(t);assert.equal(t.verdict,'pass');assert.equal(t.verification,'static_only');assert.match(t.result,/выполнение тестов не подтверждено/);
 files['backend.py']='changed';t.result=JSON.stringify({verdict:'pass',summary:'OK',missing:[]});assert.throws(()=>c.finalVerdict(t),/непроверенные/);
});

test('syntax parser detects indentation and unfinished definitions, without executing code',()=>{
 const c=vm.createContext({});vm.runInContext(readFileSync(new URL('../ui/vendor/python-syntax-1.1.18.js',import.meta.url),'utf8'),c);
 assert.equal(c.HarledyPython.checkPython('def bad():\n    if x:\n    lines = [1]\n')[0].line,3);
 assert.equal(c.HarledyPython.checkPython('def valid():\n    return 42\n').length,0);
 assert.ok(c.HarledyPython.checkPython('def unfinished(\n').length>0);
 assert.equal(c.HarledyPython.checkPython('raise RuntimeError("not executed")\n').length,0);
});

test('retry preserves proposals unless conflict, reopens only descendants of that pipeline',()=>{
 const t={id:'b',pipeline:'p',patches:[{path:'fixture.py',before:'old',after:'new'}]},s={tasks:[t,{id:'f',status:'queued',pipeline:'p',depends:['b']},{id:'z',status:'queued',pipeline:'other',depends:['b']},{id:'unrelated',status:'queued',pipeline:'p',depends:[]}]};
 const c=vm.createContext({S:s,depIds:t=>t.depends,plan:new Set()});
 vm.runInContext(source.slice(source.indexOf('function reopenPipeline('),source.indexOf('async function start(')),c);
 c.reopenPipeline(t);assert.deepEqual([...c.plan],['f']);assert.equal(c.retryConflict(t,{files:{'fixture.py':'old'}}),undefined);assert.equal(c.retryConflict(t,{files:{'fixture.py':'edited'}}).path,'fixture.py');
});
test('output exhaustion retries once with a smaller section and retains context, then stops on another cutoff',async()=>{
 const t={id:'x',agent:'a',project:'p',prompt:'write file',patches:[],calls:0},stats={calls:0,tokens:0},errors=[],body=[];
 const c=vm.createContext({agent:()=>({role:'backend',description:'code'}),project:()=>({name:'demo'}),depIds:()=>[],S:{settings:{perTask:5,cap:20},tasks:[t]},metaContexts:new Map(),refSnapshots:new Map(),day:()=>stats,persist:()=>{},log:(...x)=>errors.push(x),isModal:true,route:'working',wait:async()=>{},patchDiagnostics:()=>[],modelFor:()=> 'mock-code',api:async(path,b)=>{body.push(structuredClone(b));throw Object.assign(Error('output cut'),{status:502,code:'output_limit',usage:{total_tokens:3}})},hasSecret:()=>false,DOMException,JSON});
 vm.runInContext(source.slice(source.indexOf('async function requestWithCooldown('),source.indexOf('async function start(')),c);
 await assert.rejects(()=>c.runLive(t,new AbortController().signal),/output cut/);assert.equal(body.length,2);assert.match(body[1].messages.at(-1).content,/ОДИН вызов/);assert.equal(stats.calls,2);assert.equal(t.outputRecoveryUsed,true);
});

test('same invalid proposal is stopped at third attempt without losing draft, distinct fixes progress',()=>{
 const c=vm.createContext({Error});
 vm.runInContext(source.slice(source.indexOf('function createProgressGuard('),source.indexOf('async function runLive(')),c);
 const guard=c.createProgressGuard(),args={path:'fixture.py',content:'broken'};
 const invalid={staged:true,path:'fixture.py',diagnostics:[{line:1,message:'syntax',source:'bad'}]};
 assert.equal(guard('propose_file',args,invalid),'');
 assert.match(guard('propose_file',args,invalid),/Повторилась/);
 assert.throws(()=>guard('propose_file',args,invalid),/повторяет одну/);
 const fixed=c.createProgressGuard();
 fixed('propose_file',args,invalid);
 assert.equal(fixed('propose_file',{...args,content:'ok'},{staged:true,path:'fixture.py',diagnostics:[]}), '');
 assert.equal(fixed('propose_file',args,invalid),'');
});

test('identical writes are not proposals; line-specific diagnostic and correction preserve other lines',()=>{
 const path='fixture.py',previous='print(1)\n',t={id:'x',mode:'live',patches:[]};
 const c=vm.createContext({contexts:new Map([['x',{[path]:previous}]]),S:{tasks:[]},depIds:()=>[],projection:t=>Object.assign({[path]:previous},Object.fromEntries(t.patches.map(x=>[x.path,x.after]))),safeFile:()=>true,fits:()=>true,log:()=>{}});
 vm.runInContext(readFileSync(new URL('../ui/vendor/python-syntax-1.1.18.js',import.meta.url),'utf8'),c);
 vm.runInContext(source.slice(source.indexOf('function replaceLineRange('),source.indexOf('function tool(')),c);
 const unchanged=c.stagePatch(t,path,previous);assert.equal(unchanged.unchanged,true);assert.equal(t.patches.length,0);
 let result=c.stagePatch(t,path,'def bad():\n    if x:\n    print(2)\n');assert.equal(result.diagnostics[0].line,3);assert.equal(result.diagnostics[0].source,'    print(2)');
 result=c.stagePatch(t,path,'        print(2)', 'indent',3,3);
 assert.equal(result.diagnostics.length,0);assert.equal(t.patches[0].after,'def bad():\n    if x:\n        print(2)\n');
 const result2=c.stagePatch(t,path,previous);assert.equal(result2.reverted,true);assert.equal(t.patches.length,0);
});

test('manifest skips redundant discovery and empty reply resumes only once with same draft',async()=>{
 const t={id:'t',agent:'a',project:'p',prompt:'fixture',patches:[{path:'fixture.py',after:'print(1)'}],calls:0},stats={calls:0,tokens:0},requests=[];
 const c=vm.createContext({agent:()=>({role:'backend',description:'code'}),project:()=>({name:'demo'}),projection:()=>({'fixture.py':'print(1)'}),projectFilePage:()=>({files:[{path:'fixture.py',size:8}],total:1}),depIds:()=>[],S:{settings:{perTask:5,cap:20},tasks:[t]},metaContexts:new Map(),refSnapshots:new Map(),day:()=>stats,persist:()=>{},log:()=>{},isModal:true,route:'working',wait:async()=>{},patchDiagnostics:()=>[],modelFor:()=> 'mock-code',api:async(path,b)=>{requests.push(structuredClone(b));throw Object.assign(Error('empty'),{status:502,code:'empty_reply',usage:{total_tokens:2}})},hasSecret:()=>false,DOMException,JSON});
 vm.runInContext(source.slice(source.indexOf('async function requestWithCooldown('),source.indexOf('async function start(')),c);
 await assert.rejects(()=>c.runLive(t,new AbortController().signal),/empty/);
 assert.equal(requests.length,2);assert.equal(t.patches.length,1);assert.match(requests[0].messages[0].content,/Текущий список безопасных файлов.*fixture.py/);assert.match(requests[1].messages.at(-1).content,/уже предложенных файлов/);
});

test('sequential stage requires a real completion receipt with every expected artifact',()=>{
 const c=vm.createContext({hasSecret:()=>false});
 vm.runInContext(source.slice(source.indexOf('function stageNeedsReceipt('),source.indexOf('function compactManifest(')),c);
 const t={pipeline:'p',pipelineStage:'backend',requiredPaths:['fixture.py','requirements.txt'],patches:[{path:'fixture.py'}]};
 assert.match(c.stageReceipt(t,'Секция 2').error,/Нет структурированного/);
 const receipt=(files,remaining=[])=>JSON.stringify({status:'complete',summary:'ready',files,remaining});
 assert.match(c.stageReceipt(t,receipt(['fixture.py'])).error,/requirements.txt/);
 assert.match(c.stageReceipt(t,receipt(['fixture.py','requirements.txt'])).error,/реально предложенные/);
 t.patches.push({path:'requirements.txt'});
 assert.match(c.stageReceipt(t,receipt(['fixture.py','requirements.txt'],['missing'])).error,/незавершённые/);
 assert.equal(c.stageReceipt(t,receipt(['fixture.py','requirements.txt'])).summary,'ready');
 t.acceptedPaths=['fixture.py'];t.patches=[{path:'requirements.txt'}];assert.equal(c.stageReceipt(t,receipt(['fixture.py','requirements.txt'])).summary,'ready');
});

test('completed stage can be reopened only before descendants have changes',()=>{
 const t={id:'b',status:'done',mode:'live',pipeline:'p',pipelineStage:'backend',patches:[{path:'fixture.py'}],prompt:'old'},f={id:'f',status:'stopped',pipeline:'p',depends:['b'],patches:[]},last={id:'last',status:'queued',pipeline:'p',depends:['b','f'],patches:[]};
 const p={files:{'fixture.py':'print(1)'}},dialogs=[],c=vm.createContext({S:{tasks:[t,f,last]},depIds:x=>x.depends||[],stageNeedsReceipt:()=>true,stageRequiredPaths:()=>[],project:()=>p,active:new Map(),starting:new Set(),chatCtrl:null,syncEditor:()=>true,hasSecret:()=>false,validPath:()=>true,plan:new Set(['last']),log:()=>{},persist:()=>{},render:()=>{},flash:()=>{},area:()=>'',modal:(...args)=>dialogs.push(args)});
 vm.runInContext(source.slice(source.indexOf('function canRepairStage('),source.indexOf('function retryConflict(')),c);
 assert.equal(c.canRepairStage(t),true);
 f.patches=[{path:'ui.py'}];assert.equal(c.canRepairStage(t),false);f.patches=[];
 c.repairStage('b');dialogs[0][2]({repairPrompt:'finish',requiredFiles:'fixture.py\nrequirements.txt'});
 assert.equal(t.status,'failed');assert.equal(t.patches.length,0);assert.deepEqual(Array.from(t.acceptedPaths),['fixture.py']);assert.equal(f.status,'queued');assert.equal(last.status,'queued');assert.equal(c.plan.size,0);assert.equal(p.files['fixture.py'],'print(1)');
});

test('premature prose cannot unlock next stage; one recovery asks to finish missing files',async()=>{
 const t={id:'b',agent:'a',project:'p',pipeline:'pipeline',pipelineStage:'backend',originalPrompt:'build fixture with deps',prompt:'create fixture and deps',patches:[{path:'fixture.py',after:'print(1)'}],requiredPaths:['fixture.py','requirements.txt'],calls:0},stats={calls:0,tokens:0},requests=[];
 const c=vm.createContext({agent:()=>({role:'backend',description:'code'}),project:()=>({name:'demo'}),priorPipelineFiles:()=>[],depIds:()=>[],S:{settings:{perTask:5,cap:20},tasks:[t]},metaContexts:new Map(),refSnapshots:new Map(),day:()=>stats,persist:()=>{},log:()=>{},isModal:true,route:'working',wait:async()=>{},patchDiagnostics:()=>[],modelFor:()=> 'mock-code',api:async(path,b)=>{requests.push(structuredClone(b));return {message:{content:requests.length===1?'Section two':JSON.stringify({status:'complete',summary:'done',files:['fixture.py'],remaining:[]})}}},hasSecret:()=>false,DOMException,JSON});
 vm.runInContext(source.slice(source.indexOf('async function requestWithCooldown('),source.indexOf('async function start(')),c);
 await assert.rejects(()=>c.runLive(t,new AbortController().signal),/requirements.txt/);
 assert.equal(requests.length,2);assert.equal(t.patches.length,1);assert.match(requests[1].messages.at(-1).content,/Этап нельзя принять/);
});

test('Felo settings card shows offline-only diagnostic and never sends API keys',async()=>{
 const box={textContent:'',isConnected:true},calls=[];
 const c=vm.createContext({$:s=>s==='#felo-diagnostic-state'?box:null,section:(name,body)=>name+body,btn:(label,action)=>label+action,parseApiResponse:async r=>r.json(),fetch:async(path,opts)=>{calls.push([path,opts]);return {json:async()=>({provider:'felo',key_status:'configured',key_verified:false,live_enabled:false,offline:true,passed:14,total:14})}}});
 vm.runInContext(source.slice(source.indexOf('let feloOnline='),source.indexOf('function logs(')),c);
 assert.match(c.feloDiagnosticsCard(),/FELO_API_KEY/);assert.match(c.feloDiagnosticsCard(),/может расходовать кредиты/i);
 assert.match(source,/'felo-diagnostics':feloDiagnostics/);assert.match(source,/\+feloDiagnosticsCard\(\)/);
 await c.feloDiagnostics();
 assert.equal(calls.length,1);assert.equal(calls[0][0],'/api/felo/diagnostics');
 assert.equal(calls[0][1].headers,undefined);assert.match(box.textContent,/подлинность ключа не подтверждена/);assert.match(box.textContent,/14\/14/);
});
test('Felo credentials are excluded from project context by UI secret guard',()=>{
 const c=vm.createContext({});
 vm.runInContext(source.slice(source.indexOf('function hasSecret('),source.indexOf('function safeFile(')),c);
 assert.equal(c.hasSecret('fk-'+ 'Y'.repeat(40)),true);
 assert.equal(c.hasSecret('FELO_API_KEY'),false);
});
test('Felo live UI lists catalog, asks confirmation, sends only synthetic model probe',async()=>{
 const boxes={'#felo-diagnostic-state':{textContent:'',isConnected:true},'#felo-list-button':{disabled:true},'#felo-live-result':{textContent:'',isConnected:true},'#felo-catalog':{textContent:'',innerHTML:'',isConnected:true},'#felo-model':{value:'fixture-chat'}};
 const calls=[],dialogs=[],scheduled=[];
 const c=vm.createContext({$:s=>boxes[s],section:(name,body)=>name+body,btn:(label,action)=>label+action,E:x=>String(x),modal:(...v)=>dialogs.push(v),setTimeout:fn=>scheduled.push(fn),document:{body:{dataset:{auth:'render',csrf:'fixture-csrf'}}},hasSecret:()=>false,parseApiResponse:async r=>r.json(),fetch:async(path,opts)=>{calls.push({path,opts});return {ok:true,status:200,json:async()=>path.endsWith('/diagnostics')?{provider:'felo',offline:true,key_status:'configured',live_enabled:true,passed:14,total:14}:path.endsWith('/models')?{provider:'felo',catalog_verified:true,models:[{id:'fixture-chat',kind:'chat',chat_probe:true}],elapsed_ms:5}:path.endsWith('/metrics')?{provider:'felo',model:'fixture-chat',channels:[{code:'standard',status:'available',uptime:{value:98,unit:'percent'}}]}:{provider:'felo',http_status:200,exact_ok:true,elapsed_ms:8,total_tokens:10}}}});
 vm.runInContext(source.slice(source.indexOf('let feloOnline='),source.indexOf('function logs(')),c);
 await c.feloDiagnostics();assert.equal(boxes['#felo-list-button'].disabled,false);await c.feloList();
 assert.match(boxes['#felo-catalog'].innerHTML,/fixture-chat/);assert.equal(calls.length,2);c.feloProbe();
 assert.equal(dialogs.length,1);assert.equal(calls.length,2);assert.match(dialogs[0][1],/возможна оплата/i);
 dialogs[0][2]();await scheduled[0]();assert.equal(calls.length,3);assert.equal(calls[2].path,'/api/felo/probe');
 assert.deepEqual(JSON.parse(calls[2].opts.body),{model:'fixture-chat',allow_generation:true});assert.equal(calls[2].opts.headers.Authorization,undefined);assert.match(boxes['#felo-live-result'].textContent,/HTTP 200/);
 await c.feloMetrics();assert.equal(calls.length,4);assert.equal(calls[3].path,'/api/felo/metrics');assert.deepEqual(JSON.parse(calls[3].opts.body),{model:'fixture-chat'});assert.match(boxes['#felo-live-result'].textContent,/98 percent/);assert.match(boxes['#felo-live-result'].textContent,/не гарантирует/);
});
test('Felo UI error preserves HTTP and sanitized CF-Ray',async()=>{
 const c=vm.createContext({document:{body:{dataset:{auth:'render',csrf:'fixture'}}},hasSecret:()=>false,fetch:async()=>({ok:false,status:403,json:async()=>({error:'Cloudflare 1010',cf_ray:'8a34abcdef123456-FRA',request_id:'abc123'})})});
 vm.runInContext(source.slice(source.indexOf('async function feloRequest('),source.indexOf('function feloCatalogHtml(')),c);
 await assert.rejects(()=>c.feloRequest('models',{}),e=>e.status===403&&/HTTP 403/.test(e.message)&&/CF-Ray: 8a34abcdef123456-FRA/.test(e.message));
});

test('empirical team preset updates enabled Iishko roles and only untouched queued tasks',()=>{
 const h=harness(),state={agents:[{id:'lead',role:'planner',enabled:true,model:'glm-5.3'},{id:'back',role:'backend',enabled:true,model:'glm-5.3'},{id:'front',role:'frontend',enabled:true,model:'glm-5.4'},{id:'review',role:'reviewer',enabled:true,model:'glm-5.3-flash'},{id:'custom',role:'custom',enabled:true,model:'custom-model'}],tasks:[
 {agent:'back',mode:'live',status:'queued',model:'glm-5.3',calls:0,patches:[]},
 {agent:'review',mode:'live',status:'failed',model:'glm-5.3-flash',calls:2},
 {agent:'back',mode:'live',status:'done',model:'glm-5.3'},
 {agent:'front',mode:'live',status:'queued',model:'felo-model',provider:'felo'},
 {agent:'front',mode:'live',status:'queued',model:'glm-5.4',patches:[{path:'x'}]}
 ]};
 const r=h.c.optimizeTeamModels(state,['gemini-3.1-flash-lite','qwen3.8-omni-flash','custom-model']);assert.equal(r.agents,4);assert.equal(r.queued,1);assert.equal(r.chat,'gemini-3.1-flash-lite');
 assert.deepEqual(state.agents.map(x=>x.model),['gemini-3.1-flash-lite','qwen3.8-omni-flash','qwen3.8-omni-flash','qwen3.8-omni-flash','custom-model']);
 assert.deepEqual(state.tasks.map(x=>x.model),['qwen3.8-omni-flash','glm-5.3-flash','glm-5.3','felo-model','glm-5.4']);
 const before=state.agents[1].model;h.c.optimizeTeamModels(state,[]);assert.equal(state.agents[1].model,before);
});
test('model performance attributes actual attempts and budgets instead of current model labels',()=>{
 const h=harness(),tasks=[{id:'t',mode:'live',project:'p',model:'later'},{id:'f',mode:'live',project:'p',provider:'felo'},{id:'x',mode:'live',project:'other'}];
 const ordered=[['t','Задача запущена','title / qwen'],['t','Запрос к модели','qwen / 1 · waiting'],['t','Ответ модели','qwen / 1000 мс'],['t','Ошибка','Достигнут лимит запросов на задачу.'],['t','Частичные изменения приняты','1 файлов'],['t','Задача запущена','title / gemini'],['t','Запрос к модели','gemini / 1 · waiting'],['t','Ответ модели','gemini / 500 мс'],['t','Изменения применены','1 файлов'],['f','Запрос к модели','ignored / 1'],['x','Запрос к модели','ignored / 1']].map(([tid,title,detail])=>({tid,title,detail})).reverse();
 const r=h.c.modelPerformance(ordered,tasks,'p');assert.equal(r.length,2);assert.equal(r[0].model,'gemini');assert.equal(r[0].complete,1);assert.equal(r[0].medianMs,500);assert.equal(r[1].localLimit,1);assert.equal(r[1].partial,1);assert.equal(r[1].requests,1);
});
test('partial accept refuses syntax errors instead of publishing invalid file',()=>{
 const p={files:{'bad.py':'old'},history:[]},t={id:'x',project:'p',agent:'a',status:'failed',note:'timeout',patches:[{path:'bad.py',before:'old',after:'invalid'}]};
 const c=vm.createContext({S:{tasks:[t]},project:()=>p,agent:()=>({name:'QA'}),syncEditor:()=>true,patchDiagnostics:()=>[{path:'bad.py',line:3}],persist:()=>{},render:()=>{},flash:()=>{},safeFile:()=>true,fits:()=>true});
 vm.runInContext(source.slice(source.indexOf('function apply('),source.indexOf('function schedulePump(')),c);
 c.apply('x',true);assert.equal(p.files['bad.py'],'old');assert.equal(t.patches.length,1);assert.match(t.note,/bad.py:3/);
});

test('audit repair opens a scoped draft without changing completed pipeline',()=>{
 const t={id:'final',status:'failed',mode:'live',pipelineStage:'final',project:'p',result:'missing test',originalPrompt:'build a safe demo'},s={tasks:[t],agents:[{id:'backend',role:'backend',enabled:true}]};
 const calls=[];const c=vm.createContext({S:s,newTask:(...a)=>calls.push(a),flash:()=>{}});
 vm.runInContext(source.slice(source.indexOf('function repairAudit('),source.indexOf('function repairStage(')),c);
 c.repairAudit('final');assert.equal(calls.length,1);assert.deepEqual(calls[0].slice(0,3),['backend','p',false]);assert.match(calls[0][3],/missing test/);assert.equal(t.status,'failed');
});
test('read_file reports actual coverage and next line for long responses; final never counts clipped line',()=>{
 const c=vm.createContext({projection:()=>({'x.py':Array.from({length:100},(_,i)=>'# '+i+' '+ 'a'.repeat(198)).join('\n')}),safeFile:()=>true,persist:()=>{},log:()=>{}});
 vm.runInContext(source.slice(source.indexOf('function tool('),source.indexOf('const wait=')),c);
 const t={pipelineStage:'final',id:'a'};let r=c.tool(t,'read_file',{path:'x.py',start_line:1,end_line:100});assert.equal(r.truncated,true);assert.ok(r.end_line<100);assert.equal(r.next_start_line,r.end_line+1);assert.equal(t.readFiles?.length||0,0);
 const next=c.tool(t,'read_file',{path:'x.py',start_line:r.next_start_line,end_line:100});assert.equal(next.truncated,false);assert.equal(t.readFiles[0],'x.py');
});
