import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHandler} from '../dist/server/index.js';
import {createFeloProvider} from '../server/felo-provider.mjs';
const IISHKO='fixture-iishko-not-real',FELO='fk-only-synthetic-felo-test';
const origin='https://harledy.test';
const handle=(worker,provider,path,body,extra={})=>worker.fetch(new Request(origin+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'oai-authenticated-user-id':'fixture','X-Harledy-Provider':provider,...extra},body:JSON.stringify(body)}),{IISHKO_API_KEY:IISHKO,FELO_API_KEY:FELO});
test('separate provider catalogs and completions; no cross-key, no auto fallback',async()=>{
 const requests=[];
 const fetcher=async(url,opt)=>{
  const isFelo=url.startsWith('https://openapi.felo.ai/api/v1/');
  requests.push([url,opt]);
  assert.equal(opt.headers.Authorization,'Bearer '+(isFelo?FELO:IISHKO));
  if(url.endsWith('/models'))return Response.json({data:isFelo?[{id:'free-test-model',model_kind:'chat'},{id:'intellect-4:free',model_kind:'chat'},{id:'no-image',model_kind:'image_generation'},{id:'excluded:batch',model_kind:'chat'}]:[{id:'old-iishko-model'}]});
  if(url.endsWith('/messages')){
   const payload=JSON.parse(opt.body);assert.equal(payload.model,'intellect-4:free');assert.ok(payload.tools?.some(x=>x.name==='list_files'&&x.input_schema));
   if(!payload.messages.some(m=>m.content.some(x=>x.type==='tool_result')))return Response.json({content:[{type:'thinking',thinking:'fixture thinking',signature:'fixture-signature'},{type:'tool_use',id:'toolu_01',name:'list_files',input:{}}],stop_reason:'tool_use',usage:{input_tokens:4,output_tokens:3}});
   const assistant=payload.messages.find(m=>m.role==='assistant');assert.ok(assistant.content.some(x=>x.type==='thinking'&&x.signature==='fixture-signature'));assert.ok(assistant.content.some(x=>x.type==='tool_use'&&x.id==='toolu_01'));
   return Response.json({content:[{type:'text',text:'Finished'}],stop_reason:'end_turn',usage:{input_tokens:9,output_tokens:2}});
  }
  return Response.json({choices:[{message:{role:'assistant',content:'Hello'},finish_reason:'stop'}],usage:{total_tokens:5}});
 };
 const felo=createFeloProvider({key:FELO,enabled:true,fetcher});const w=createHandler(fetcher,{felo,pace:false});
 let r=await handle(w,'bogus','models',{});assert.equal(r.status,400);assert.equal(requests.length,0);
 r=await handle(w,'iishko','models',{});assert.deepEqual(await r.json(),{models:['old-iishko-model']});
 r=await handle(w,'felo','models',{}, {'X-Harledy-Key':'fixture-other-key'});assert.equal(r.status,200);assert.deepEqual((await r.json()).models,['free-test-model','intellect-4:free']);
 r=await handle(w,'felo','hamer',{model:'free-test-model',messages:[{role:'user',content:'Hello'}]});assert.equal((await r.json()).message.content,'Hello');assert.ok(requests.at(-1)[0].endsWith('/chat/completions'));
 const seed=[{role:'user',content:'Read files'}];
 r=await handle(w,'felo','chat',{model:'intellect-4:free',messages:seed});const d=await r.json();assert.equal(d.message.tool_calls[0].function.name,'list_files');assert.ok(!JSON.stringify(d).includes('fixture thinking'));
 const history=[...seed,d.message,{role:'tool',tool_call_id:'toolu_01',content:'{ "files": [] }'}];
 r=await handle(w,'felo','chat',{model:'intellect-4:free',messages:history});assert.equal((await r.json()).message.content,'Finished');
 const n=requests.length;r=await handle(w,'felo','chat',{model:'old-iishko-model',messages:seed});assert.equal(r.status,400);assert.equal(requests.length,n);
 r=await handle(w,'iishko','chat',{model:'old-iishko-model',messages:seed});assert.equal((await r.json()).message.content,'Hello');assert.equal(requests.at(-1)[0],'https://api.iishko.com/v1/chat/completions');
});
test('Felo 429 stops stage, and disabled Felo does not send its key or substitute Iishko',async()=>{
 let calls=0;const fetcher=async(url)=>{calls++;assert.ok(url.startsWith('https://openapi.felo.ai/'));return url.endsWith('/models')?Response.json({data:[{id:'free-test-model',model_kind:'chat'}]}):Response.json({error:{type:'rate_limit_error'}},{status:429,headers:{'Retry-After':'60'}})};
 let w=createHandler(fetcher,{felo:createFeloProvider({key:FELO,enabled:false,fetcher}),pace:false});
 assert.equal((await handle(w,'felo','models',{})).status,403);assert.equal(calls,0);
 w=createHandler(fetcher,{felo:createFeloProvider({key:FELO,enabled:true,fetcher}),pace:false});
 await handle(w,'felo','models',{});const req={model:'free-test-model',messages:[{role:'user',content:'Hello'}]};
 const r=await handle(w,'felo','chat',req);assert.equal(r.status,429);assert.equal((await r.json()).retry_after,60);
 assert.equal((await handle(w,'felo','chat',req)).status,429);assert.equal(calls,2);
});
