import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import {createRenderServer} from '../server/render-server.mjs';
const origin='https://harledy.test',username='test-admin',password='test-only-long-password',sessionSecret='test-only-secret-0123456789012345678901234';
test('Render authentication is fail-closed',()=>{assert.throws(()=>createRenderServer({origin,adminUser:username,adminPassword:'short',sessionSecret}));assert.throws(()=>createRenderServer({origin:'http://harledy.test',adminUser:username,adminPassword:password,sessionSecret}));assert.throws(()=>createRenderServer({origin,adminUser:username,adminPassword:password,sessionSecret:'short'}))});
test('Render login, forged identity, provider access, cookies, CSRF and logout',async t=>{
 let upstreamCalls=0;const server=createRenderServer({origin,adminUser:username,adminPassword:password,sessionSecret,iishkoKey:'fake-provider-key',fetcher:async(url,opt)=>{upstreamCalls++;assert.equal(url,'https://reformboss.com/v1/models');assert.equal(opt.headers.Authorization,'Bearer fake-provider-key');return Response.json({data:[{id:'demo-code'}]})}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const local='http://127.0.0.1:'+server.address().port;
 const q=(p,opts={})=>new Promise((resolve,reject)=>{let body=opts.body==null?null:String(opts.body);let r=http.request(local+p,{method:opts.method||'GET',headers:{Host:'harledy.test',...opts.headers,...(body?{'Content-Length':Buffer.byteLength(body)}:{})}},res=>{let parts=[];res.on('data',x=>parts.push(x));res.on('end',()=>{const h=new Headers();for(const [k,v] of Object.entries(res.headers))if(v!=null)h.set(k,Array.isArray(v)?v.join('; '):v);resolve(new Response(Buffer.concat(parts),{status:res.statusCode,headers:h}))})});r.on('error',reject);r.end(body)});
 let r=await q('/healthz');assert.equal(r.status,200);
 r=await q('/');assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/login');
 r=await q('/api/models',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','oai-authenticated-user-id':'spoof'},body:'{}'});assert.equal(r.status,401);assert.equal(upstreamCalls,0);
 r=await q('/login');assert.equal(r.status,200);assert.equal(r.headers.get('referrer-policy'),'same-origin');assert.match(await r.text(),/Подтвердить вход/);
 const form=new URLSearchParams({username,password});
 r=await q('/login',{method:'POST',headers:{Origin:'https://other.test','Content-Type':'application/x-www-form-urlencoded'},body:form});assert.equal(r.status,403);assert.match(await r.text(),/Запрос на вход отклонён/);
 for(const missingOrNull of [{}, {Origin:'null'}]){r=await q('/login',{method:'POST',headers:{...missingOrNull,'Content-Type':'application/x-www-form-urlencoded'},body:form});assert.equal(r.status,403);assert.equal(r.headers.get('set-cookie'),null);}
 r=await q('/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username,password:'bad-value'})});assert.equal(r.status,401);
 r=await q('/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:form});assert.equal(r.status,303);let cookie=r.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);assert.match(cookie,/Secure/);let session=cookie.split(';')[0];
 r=await q('/',{headers:{Cookie:session}});assert.equal(r.status,200);assert.equal(r.headers.get('referrer-policy'),'same-origin');assert.match(await r.text(),/data-auth="render"/);
 r=await q('/api/models',{method:'POST',headers:{Cookie:session,Origin:origin,'Content-Type':'application/json'},body:'{}'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{models:['demo-code']});assert.equal(upstreamCalls,1);
 r=await q('/api/models',{method:'POST',headers:{Cookie:session,Origin:'https://other.test','Content-Type':'application/json'},body:'{}'});assert.equal(r.status,403);assert.equal(upstreamCalls,1);
 r=await q('/logout',{method:'POST',headers:{Cookie:session,Origin:origin}});assert.equal(r.status,303);
 r=await q('/api/models',{method:'POST',headers:{Cookie:session,Origin:origin,'Content-Type':'application/json'},body:'{}'});assert.equal(r.status,401);
});
