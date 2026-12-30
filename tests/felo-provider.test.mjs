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
 const r=await c.list();assert.equal(r.status,200);assert.equal(r.body.models.length,3);assert.equal(r.body.models.filter(x=>x.chat_probe).length,1);assert.equal(c.snapshot().catalog_verified,true);
 assert.ok(!JSON.stringify(r.body).includes(KEY));
 assert.equal(calls[0].url,'https://openapi.felo.ai/api/v1/models');assert.equal(calls[0].opt.method,'GET');assert.equal(calls[0].opt.headers.Authorization,'Bearer '+KEY);assert.equal(calls[0].opt.redirect,'error');
 for(const [model,consent] of [['text-probe:free',false],['unknown',true],['image-example',true],['messages-only',true]])assert.equal((await c.probe(model,consent)).status,400);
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
