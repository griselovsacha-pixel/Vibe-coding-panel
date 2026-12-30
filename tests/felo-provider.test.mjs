import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFeloProvider} from '../server/felo-provider.mjs';
const KEY='fk-only-synthetic-fixture-12345';
const models={object:'list',data:[
 {id:'text-probe:free',model_kind:'chat',supported_protocols:['chat_completions']},
 {id:'image-example',model_kind:'image_generation'},
 {id:'messages-only',model_kind:'chat',supported_protocols:['messages']},
 {id:KEY,model_kind:'chat'},
 {id:'text-probe:free',model_kind:'chat'},
]};
test('Felo stays disabled by default, never executes a request',async()=>{
 let calls=0;const c=createFeloProvider({key:KEY,fetcher:async()=>{calls++;throw Error()}});
 const r=await c.list();assert.equal(r.status,403);assert.equal(calls,0);
});
test('official catalog, bounded confirmed synthetic probe, no arbitrary model or credential response',async()=>{
 const calls=[];const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url,opt)=>{
  calls.push({url,opt});return url.endsWith('/models')?Response.json(models):Response.json({choices:[{message:{content:'OK'},finish_reason:'stop'}],usage:{total_tokens:9}});
 }});
 assert.equal((await c.probe('text-probe:free',true)).status,400);assert.equal(calls.length,0);
 const r=await c.list();assert.equal(r.status,200);assert.equal(r.body.models.length,3);assert.equal(r.body.models.filter(x=>x.chat_probe).length,2);assert.equal(c.snapshot().catalog_verified,true);
 assert.ok(!JSON.stringify(r.body).includes(KEY));
 assert.equal(calls[0].url,'https://openapi.felo.ai/api/v1/models');assert.equal(calls[0].opt.method,'GET');assert.equal(calls[0].opt.headers.Authorization,'Bearer '+KEY);assert.equal(calls[0].opt.redirect,'error');
 for(const [model,consent] of [['text-probe:free',false],['unknown',true],['image-example',true]])assert.equal((await c.probe(model,consent)).status,400);
 assert.equal(calls.length,1);
 const p=await c.probe('text-probe:free',true);assert.equal(p.status,200);assert.equal(p.body.exact_ok,true);assert.equal(p.body.total_tokens,9);
 const request=calls[1];assert.equal(request.url,'https://openapi.felo.ai/api/v1/chat/completions');assert.equal(request.opt.redirect,'error');assert.equal(request.opt.headers.Authorization,'Bearer '+KEY);
 assert.deepEqual(JSON.parse(request.opt.body),{model:'text-probe:free',messages:[{role:'user',content:'Reply with exactly OK.'}],max_tokens:16,stream:false});
 assert.equal(calls.length,2);
});
test('403 Cloudflare denial opens circuit, no retry or alternate route',async()=>{
 let n=0;const c=createFeloProvider({key:KEY,enabled:true,fetcher:async()=>{n++;return new Response('<html>Cloudflare Error 1010</html>',{status:403})}});
 const r=await c.list();assert.equal(r.status,403);assert.equal(r.body.code,'cloudflare_1010');assert.equal(c.snapshot().blocked,true);
 assert.equal((await c.list()).body.code,'access_blocked');assert.equal(n,1);
});
test('429 respects Retry-After without automatic repeated calls',async()=>{
 let n=0,now=100000;const c=createFeloProvider({key:KEY,enabled:true,clock:()=>now,fetcher:async()=>{n++;return n===1?Response.json({error:{}},{status:429,headers:{'Retry-After':'60'}}):Response.json(models)}});
 const r=await c.list();assert.equal(r.body.retry_after,60);assert.equal(n,1);assert.equal((await c.list()).status,429);assert.equal(n,1);now+=60000;assert.equal((await c.list()).status,200);assert.equal(n,2);
});
test('402 and 401 remain distinct; key errors cannot leak upstream body',async()=>{
 for(const status of [401,402]){const c=createFeloProvider({key:KEY,enabled:true,fetcher:async()=>Response.json({error:{message:KEY}},{status})});const r=await c.list();assert.equal(r.status,status);assert.ok(!JSON.stringify(r.body).includes(KEY));}
});
test('catalog failure and refusal never report verified inference',async()=>{
 const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url)=>url.endsWith('/models')?Response.json(models):Response.json({choices:[{message:{content:''},finish_reason:'length'}]})});
 await c.list();assert.equal((await c.probe('text-probe:free',true)).status,502);
});
test('CF-Ray is preserved on 1010, generic 403 is not called invalid auth, circuit retains safe metadata',async()=>{
 const ray='8a34abcdef123456-FRA';
 let n=0;const c=createFeloProvider({key:KEY,enabled:true,fetcher:async()=>{n++;return Response.json({cloudflare_error:true,error_code:1010,error_name:'browser_signature_banned',request_id:'abc123'},{status:403,headers:{'CF-Ray':ray}})}});
 let r=await c.list();assert.equal(r.body.code,'cloudflare_1010');assert.equal(r.body.cf_ray,ray);assert.equal(r.body.request_id,'abc123');assert.match(r.body.error,/Статус ключа неизвестен/);
 r=await c.list();assert.equal(r.body.cf_ray,ray);assert.equal(n,1);assert.equal(c.snapshot().cf_ray,ray);
 const plain=createFeloProvider({key:KEY,enabled:true,fetcher:async()=>Response.json({error:{code:'forbidden'}},{status:403,headers:{'CF-Ray':ray}})});
 r=await plain.list();assert.equal(r.body.code,'forbidden');assert.equal(r.body.cf_ray,ray);assert.match(r.body.error,/не подтверждены/);
});
test('success preserves safe response text and CF-Ray, credentials redacted',async()=>{
 const ray='aabbccdd11223344-LHR';
 let modelResponse='OK';const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url)=>url.endsWith('/models')?Response.json(models):Response.json({choices:[{message:{content:modelResponse},finish_reason:'stop'}]}, {headers:{'CF-Ray':ray,'X-Request-Id':'fixture-id'}})});
 await c.list();let r=await c.probe('text-probe:free',true);assert.equal(r.body.response_text,'OK');assert.equal(r.body.cf_ray,ray);
 modelResponse=KEY;r=await c.probe('text-probe:free',true);assert.ok(!JSON.stringify(r.body).includes(KEY));assert.match(r.body.response_text,/скрыт/);
});

test('documented Messages routes work without protocol metadata; explicit incompatible metadata wins',async()=>{
 const ids=['flint-v1.0:free','flint-v1.1:free','xing4.0-29b-a4b:free','ernie-5.5-flash-preview:free','lfm-3-1.7b:free','ling-3.2-flash:free','dots-3-note-preview:free','inkling-2-small:free','toolcall:free'];
 const calls=[];
 const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url,opt)=>{
  calls.push(url);
  if(url.endsWith('/models'))return Response.json({data:ids.map(id=>({id,model_kind:'chat'})).concat([{id:'unrelated:free',model_kind:'chat'},{id:'nemotron-3.5-lightning:free',model_kind:'chat',supported_protocols:['chat_completions']}])});
  assert.equal(url,'https://openapi.felo.ai/api/v1/messages');
  assert.ok(ids.includes(JSON.parse(opt.body).model));
  return Response.json({content:[{type:'text',text:'OK'}],stop_reason:'end_turn'});
 }});
 const r=await c.list();
 assert.deepEqual(r.body.models.slice(0,ids.length).map(x=>x.agent_protocol),ids.map(()=> 'messages'));
 assert.deepEqual(r.body.models.slice(-2).map(x=>x.agent_protocol),['chat','chat']);
 const reply=await c.probe('xing4.0-29b-a4b:free',true);
 assert.equal(reply.status,200);assert.equal(reply.body.exact_ok,true);
 assert.equal(calls.length,2);
});

test('404 diagnostic retains route, recognized provider reason, and request ID without raw body or keys',async()=>{
 const model='xing4.0-29b-a4b:free';let n=0;
 const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url,opt)=>{
  n++;if(url.endsWith('/models'))return Response.json({data:[{id:model,model_kind:'chat'}]});
  assert.equal(url,'https://openapi.felo.ai/api/v1/messages');
  assert.deepEqual(JSON.parse(opt.body),{model,messages:[{role:'user',content:'Reply with exactly OK.'}],max_tokens:256,stream:false});
  return Response.json({error:{type:'not_found_error',message:'No endpoints found. '+KEY+' '+ 'unknown private data'},request_id:'probe-404-id'},{status:404});
 }});
 await c.list();const r=await c.probe(model,true);
 assert.equal(r.status,404);assert.equal(r.body.upstream_code,'not_found_error');
 assert.match(r.body.error,/POST \/api\/v1\/messages/);assert.match(r.body.error,/отсутствии доступного маршрута/);
 assert.equal(r.body.request_id,'probe-404-id');assert.equal(r.body.upstream_status,404);
 assert.ok(!JSON.stringify(r.body).includes(KEY));assert.ok(!JSON.stringify(r.body).includes('unknown private data'));assert.equal(n,2);
});
test('unrecognized upstream strings and HTML are never returned',async()=>{
 const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url)=>url.endsWith('/models')?Response.json(models):new Response('<html>unknown private data '+KEY+'</html>',{status:404})});
 await c.list();const r=await c.probe('text-probe:free',true);
 assert.equal(r.status,404);assert.match(r.body.error,/Нет распознанного JSON-кода/);assert.ok(!JSON.stringify(r.body).includes(KEY));assert.ok(!JSON.stringify(r.body).includes('unknown private data'));
});
test('catalog recommendation respects advertised supported protocols',async()=>{
 const c=createFeloProvider({key:KEY,enabled:true,fetcher:async()=>Response.json({data:[
 {id:'recommended-messages',model_kind:'chat',recommended_protocol:'messages',supported_protocols:['chat_completions','messages']},
 {id:'incompatible-messages',model_kind:'chat',recommended_protocol:'messages',supported_protocols:['chat_completions']},
 {id:'recommended-chat',model_kind:'chat',recommended_protocol:'chat_completions',supported_protocols:['messages','chat_completions']}
 ]})});
 const r=await c.list();assert.deepEqual(r.body.models.map(x=>x.agent_protocol),['messages','chat','chat']);
});

test('historical metrics make one read-only documented request and expose bounded known fields',async()=>{
 const model='xing4.0-29b-a4b:free',requests=[];
 const c=createFeloProvider({key:KEY,enabled:true,fetcher:async(url,opt)=>{
  requests.push([url,opt]);if(url.endsWith('/models'))return Response.json({data:[{id:model,model_kind:'chat'}]});
  assert.equal(url,'https://openapi.felo.ai/api/platform/model-catalog/metrics?model='+encodeURIComponent(model));assert.equal(opt.method,'GET');assert.equal(opt.body,undefined);
  return Response.json({data:{model,channels:[{code:'standard',status:'available',fetched_at:'2026-12-30T12:00:00Z',uptime:{value:97,unit:'percent',statistic:'mean_success_rate',window_seconds:3600},latency:{value:250,unit:'ms',statistic:'p50'},throughput:{value:null,unit:'tokens/s',statistic:'mean'},internal:KEY},{code:KEY,status:'available'}]}});
 }});
 assert.equal((await c.metrics(model)).status,400);assert.equal(requests.length,0);
 await c.list();assert.equal((await c.metrics('unknown')).status,400);assert.equal(requests.length,1);
 const r=await c.metrics(model);assert.equal(r.status,200);assert.equal(r.body.channels.length,1);assert.equal(r.body.channels[0].uptime.value,97);assert.equal(r.body.channels[0].throughput.value,null);assert.ok(!JSON.stringify(r.body).includes(KEY));assert.equal(requests.length,2);
});
