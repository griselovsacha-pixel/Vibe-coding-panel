import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../ui/app.js',import.meta.url),'utf8');
function harness({key=true,models=['demo-model'],error=null,status=200}={}){
 const calls=[],notices=[],messages=[],dialogs=[];
 const c=vm.createContext({sessionKey:'',connected:false,available:[],tested:{},serverKey:false,connecting:false,checkingStatus:true,connectionError:'',active:new Map(),plan:new Set(),chatCtrl:null,route:'chat',pendingEditor:null,chatSelection:'demo-model',flash:m=>notices.push(m),log:()=>{},render:()=>{},go:()=>{},$:()=>null,fetch:async()=>({ok:status===200,status,json:async()=>({server_key:key})}),api:async(path)=>{calls.push(path);if(error)throw Error(error);return {models}},read:()=>({id:'project',name:'Test'}),hasSecret:()=>false,addChat:(...m)=>messages.push(m),modal:(...m)=>dialogs.push(m),E:x=>x});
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
