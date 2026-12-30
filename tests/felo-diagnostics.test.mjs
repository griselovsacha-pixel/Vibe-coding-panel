import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import {feloKeyStatus,runFeloDiagnostics} from '../server/felo-diagnostics.mjs';
import {createRenderServer} from '../server/render-server.mjs';
const testKey='fk-only-a-synthetic-fixture-12345';
test('Felo checks key shape only; no key disclosure',()=>{
 assert.equal(feloKeyStatus(''),'missing');
 assert.equal(feloKeyStatus('https://example.test/'+testKey),'invalid_format');
 assert.equal(feloKeyStatus('fk-admin-not-real-fixture'),'invalid_format');
 assert.equal(feloKeyStatus(testKey+'\n'),'invalid_format');
 const d=runFeloDiagnostics(testKey);
 assert.equal(d.key_status,'configured');assert.equal(d.key_verified,false);assert.equal(d.live_enabled,false);
 assert.equal(d.passed,d.total);assert.equal(d.total,14);
 assert.ok(!JSON.stringify(d).includes(testKey));
});
test('Felo endpoint is authenticated, local-only, read-only, and ignores supplied secrets',async t=>{
 const origin='https://harledy.test',adminUser='qa',adminPassword='synthetic-qa-password',sessionSecret='s'.repeat(40);
 let calls=0;
 const server=createRenderServer({origin,adminUser,adminPassword,sessionSecret,feloKey:testKey,
  fetcher:async()=>{calls++;throw Error('No upstream expected')}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const q=(path,headers={},method='GET',body)=>new Promise((resolve,reject)=>{
  const req=http.request('http://127.0.0.1:'+server.address().port+path,{method,headers:{Host:'harledy.test',...headers}},res=>{
   let parts=[];res.on('data',c=>parts.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(parts).toString()}))});
  req.on('error',reject);req.end(body);
 });
 assert.equal((await q('/api/felo/diagnostics')).status,401);
 const Authorization='Basic '+Buffer.from(adminUser+':'+adminPassword).toString('base64');
 assert.equal((await q('/basic-login',{Authorization})).status,303);
 const home=await q('/',{Authorization});assert.equal(home.status,200);
 const csrf=home.body.match(/data-csrf="([^"]+)"/)[1];
 assert.equal((await q('/api/felo/diagnostics',{Authorization,Origin:'https://foreign.example'})).status,403);
 assert.equal((await q('/api/felo/diagnostics',{Authorization,'X-Harledy-Key':'fk-forged-not-real'})).status,200);
 const r=await q('/api/felo/diagnostics',{Authorization});const data=JSON.parse(r.body);
 assert.equal(data.key_status,'configured');assert.equal(data.offline,true);assert.equal(data.live_enabled,false);assert.equal(data.passed,14);
 assert.ok(!r.body.includes(testKey));
 assert.equal((await q('/api/felo/diagnostics',{Authorization,'X-Harledy-CSRF':csrf,'Content-Type':'application/json'},'POST','{}')).status,403);
 assert.equal((await q('/api/felo/chat',{Authorization,'X-Harledy-CSRF':csrf,'Content-Type':'application/json'},'POST','{}')).status,404);
 assert.equal(calls,0);
});
test('enabled live catalog/probe routes enforce owner session and CSRF, with one mock Felo request', async t=>{
 const origin='https://harledy.test',adminUser='qa',adminPassword='synthetic-qa-password',sessionSecret='s'.repeat(40);
 const calls=[];const server=createRenderServer({origin,adminUser,adminPassword,sessionSecret,feloKey:testKey,feloLiveEnabled:true,fetcher:async(url,opts)=>{
  calls.push({url,opts});assert.equal(opts.headers.Authorization,'Bearer '+testKey);
  if(url.endsWith('/models'))return Response.json({data:[{id:'fixture-chat',model_kind:'chat'}]});
  if(url.includes('/api/platform/model-catalog/metrics?model='))return Response.json({data:{model:'fixture-chat',channels:[{code:'standard',status:'partial',uptime:{value:90,unit:'percent',statistic:'mean_success_rate'}}]}});
  return Response.json({choices:[{message:{content:'OK'},finish_reason:'stop'}]});
 }});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const q=(path,headers={},method='GET',body)=>new Promise((resolve,reject)=>{
  const req=http.request('http://127.0.0.1:'+server.address().port+path,{method,headers:{Host:'harledy.test',...headers}},res=>{
   let parts=[];res.on('data',c=>parts.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(parts).toString()}))});
  req.on('error',reject);req.end(body);
 });
 assert.equal((await q('/api/felo/models',{},'POST','{}')).status,401);
 const Authorization='Basic '+Buffer.from(adminUser+':'+adminPassword).toString('base64');
 assert.equal((await q('/basic-login',{Authorization})).status,303);
 const csrf=(await q('/',{Authorization})).body.match(/data-csrf="([^"]+)"/)[1];
 assert.equal((await q('/api/felo/models',{Authorization},'POST','{}')).status,403);
 assert.equal((await q('/api/felo/models',{Authorization})).status,403);
 const h={Authorization,'X-Harledy-CSRF':csrf,'Content-Type':'application/json'};
 assert.equal((await q('/api/felo/models',{...h,Origin:'https://foreign.test'},'POST','{}')).status,403);
 assert.equal(calls.length,0);
 const catalog=await q('/api/felo/models',h,'POST','{}');assert.equal(catalog.status,200);assert.equal(JSON.parse(catalog.body).models[0].id,'fixture-chat');assert.ok(!catalog.body.includes(testKey));
 assert.equal((await q('/api/felo/probe',h,'POST',JSON.stringify({model:'fixture-chat'}))).status,400);assert.equal(calls.length,1);
 const probe=await q('/api/felo/probe',h,'POST',JSON.stringify({model:'fixture-chat',allow_generation:true}));assert.equal(probe.status,200);assert.equal(JSON.parse(probe.body).exact_ok,true);
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.url.startsWith('https://openapi.felo.ai/api/v1/')));
 assert.equal((await q('/api/felo/metrics',{},'POST',JSON.stringify({model:'fixture-chat'}))).status,401);
 assert.equal((await q('/api/felo/metrics',{Authorization},'POST',JSON.stringify({model:'fixture-chat'}))).status,403);
 assert.equal(calls.length,2);
 const metrics=await q('/api/felo/metrics',h,'POST',JSON.stringify({model:'fixture-chat'}));assert.equal(metrics.status,200);assert.equal(JSON.parse(metrics.body).channels[0].uptime.value,90);assert.ok(!metrics.body.includes(testKey));assert.equal(calls.length,3);assert.equal(calls[2].opts.method,'GET');

});
