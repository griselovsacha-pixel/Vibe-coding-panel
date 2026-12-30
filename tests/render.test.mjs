import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import {createRenderServer} from '../server/render-server.mjs';
const origin='https://harledy.test',username='test-admin',password='test-only-long-password',sessionSecret='test-only-secret-0123456789012345678901234';
test('Render authentication is fail-closed',()=>{assert.throws(()=>createRenderServer({origin,adminUser:username,adminPassword:'short',sessionSecret}));assert.throws(()=>createRenderServer({origin:'http://harledy.test',adminUser:username,adminPassword:password,sessionSecret}));assert.throws(()=>createRenderServer({origin,adminUser:username,adminPassword:password,sessionSecret:'short'}))});
test('Render login, forged identity, provider access, cookies, CSRF and logout',async t=>{
 let upstreamCalls=0;const server=createRenderServer({origin,adminUser:username,adminPassword:password,sessionSecret,iishkoKey:'fake-provider-key',fetcher:async(url,opt)=>{upstreamCalls++;assert.equal(url,'https://api.iishko.com/v1/models');assert.equal(opt.headers.Authorization,'Bearer fake-provider-key');return Response.json({data:[{id:'demo-code'}]})}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const local='http://127.0.0.1:'+server.address().port;
 const q=(p,opts={})=>new Promise((resolve,reject)=>{let body=opts.body==null?null:String(opts.body);let r=http.request(local+p,{method:opts.method||'GET',headers:{Host:'harledy.test',...opts.headers,...(body?{'Content-Length':Buffer.byteLength(body)}:{})}},res=>{let parts=[];res.on('data',x=>parts.push(x));res.on('end',()=>{const h=new Headers();for(const [k,v] of Object.entries(res.headers))if(v!=null)h.set(k,Array.isArray(v)?v.join('; '):v);resolve(new Response(Buffer.concat(parts),{status:res.statusCode,headers:h}))})});r.on('error',reject);r.end(body)});
 let r=await q('/healthz');assert.equal(r.status,200);
 r=await q('/');assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/login');
 r=await q('/api/models',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','oai-authenticated-user-id':'spoof'},body:'{}'});assert.equal(r.status,401);assert.equal(upstreamCalls,0);
 const formType={'Content-Type':'application/x-www-form-urlencoded'};
 // Browser-native Basic fallback works even if no cookies are retained,
 // but only after explicit successful login; logout revokes both paths.
 const basic='Basic '+Buffer.from(username+':'+password).toString('base64');
 r=await q('/',{headers:{Authorization:basic}});assert.equal(r.status,303);
 r=await q('/basic-login');assert.equal(r.status,401);assert.match(r.headers.get('www-authenticate'),/^Basic realm=/);
 r=await q('/basic-login',{headers:{Authorization:'Basic '+Buffer.from(username+':wrong').toString('base64')}});assert.equal(r.status,401);
 r=await q('/basic-login',{headers:{Authorization:basic}});assert.equal(r.status,303);
 r=await q('/',{headers:{Authorization:basic}});assert.equal(r.status,200);
 const basicCsrf=(await r.text()).match(/data-csrf="([^"]+)"/)[1];
 r=await q('/api/models',{method:'POST',headers:{Authorization:basic,'Content-Type':'application/json'},body:'{}'});assert.equal(r.status,403);
 r=await q('/api/models',{method:'POST',headers:{Authorization:basic,'X-Harledy-CSRF':basicCsrf,'Content-Type':'application/json',Origin:'null'},body:'{}'});assert.equal(r.status,200);
 r=await q('/logout',{method:'POST',headers:{Authorization:basic,...formType},body:new URLSearchParams({csrf:basicCsrf})});assert.equal(r.status,303);
 r=await q('/',{headers:{Authorization:basic}});assert.equal(r.status,303);

 r=await q('/login.js');assert.equal(r.status,200);assert.match(await r.text(),/X-Harledy-Login/);
 r=await q('/login',{method:'OPTIONS',headers:{Origin:'https://other.test','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'x-harledy-login,content-type'}});assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null);

 const authForm=async()=>{let r=await q('/login');assert.equal(r.status,200);assert.equal(r.headers.get('referrer-policy'),'same-origin');const html=await r.text();assert.match(html,/Подтвердить вход/);const csrf=html.match(/name="csrf" value="([^"]+)"/)[1],cookie=r.headers.get('set-cookie').split(';')[0];assert.match(cookie,/^__Host-harledy_login=/);assert.match(r.headers.get('set-cookie'),/HttpOnly/);assert.match(r.headers.get('set-cookie'),/Secure/);return {csrf,cookie}};
 let challenge=await authForm();
 // Modern form submission has no dependency on the login cookie.
 const jsonPost=(token,extra={},creds={username,password})=>q('/login',{method:'POST',headers:{'Content-Type':'application/json','X-Harledy-Login':token,...extra},body:JSON.stringify(creds)});
 r=await jsonPost(challenge.csrf,{Origin:'https://other.test'});assert.equal(r.status,403);assert.equal(r.headers.get('set-cookie'),null);
 r=await jsonPost('forged');assert.equal(r.status,403);assert.equal(r.headers.get('set-cookie'),null);
 r=await jsonPost(challenge.csrf,{Origin:'null'},{username,password:'bad-password'});assert.equal(r.status,401);
 r=await jsonPost(challenge.csrf);assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true});
 const jsSession=r.headers.get('set-cookie').split(';')[0];assert.match(jsSession,/^harledy_session=/);
 r=await q('/api/status',{headers:{Cookie:jsSession}});assert.equal(r.status,200);
 r=await q('/api/status');assert.equal(r.status,401);
 r=await q('/',{headers:{Cookie:jsSession}});assert.equal(r.status,200);const jsCsrf=(await r.text()).match(/data-csrf="([^"]+)"/)[1];
 r=await q('/logout',{method:'POST',headers:{Cookie:jsSession,...formType},body:new URLSearchParams({csrf:jsCsrf})});assert.equal(r.status,303);
 
 const postLogin=(challenge,extra={},overrides={})=>q('/login',{method:'POST',headers:{...formType,Cookie:challenge.cookie,...extra},body:new URLSearchParams({username,password,csrf:challenge.csrf,...overrides})});
 r=await postLogin(challenge,{Origin:'https://other.test'});assert.equal(r.status,403);
 r=await postLogin(challenge,{'Sec-Fetch-Site':'cross-site'});assert.equal(r.status,403);
 r=await postLogin(challenge,{Cookie:''});assert.equal(r.status,403);
 r=await postLogin(challenge,{Origin:'null'},{csrf:'tampered'});assert.equal(r.status,403);
 r=await postLogin(challenge,{Origin:origin},{password:'bad-value'});assert.equal(r.status,401);
 // Both omitted and opaque Origin are supported only with a valid signed login challenge.
 for(const originHeader of [{Origin:'null'},{},{Origin:origin}]){
   challenge=await authForm();r=await postLogin(challenge,originHeader);assert.equal(r.status,303);
   let cookie=r.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Lax/);assert.match(cookie,/Secure/);let session=cookie.split(';')[0];assert.match(session,/^harledy_session=/);
   r=await q('/',{headers:{Cookie:session}});assert.equal(r.status,200);assert.equal(r.headers.get('referrer-policy'),'same-origin');const html=await r.text();assert.match(html,/data-auth="render"/);const csrf=html.match(/data-csrf="([^"]+)"/)[1];
   for(const badHeaders of [{Origin:'https://other.test','X-Harledy-CSRF':csrf},{Origin:'null'},{'X-Harledy-CSRF':'wrong-token'},{'Sec-Fetch-Site':'cross-site','X-Harledy-CSRF':csrf}]){
    r=await q('/api/models',{method:'POST',headers:{Cookie:session,'Content-Type':'application/json',...badHeaders},body:'{}'});assert.equal(r.status,403);
   }
   const prev=upstreamCalls;r=await q('/api/models',{method:'POST',headers:{Cookie:session,'Content-Type':'application/json','X-Harledy-CSRF':csrf,...originHeader},body:'{}'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{models:['demo-code']});assert.equal(upstreamCalls,prev+1);
   r=await q('/logout',{method:'POST',headers:{Cookie:session,...formType},body:'csrf=wrong'});assert.equal(r.status,403);
   r=await q('/logout',{method:'POST',headers:{Cookie:session,...formType,...originHeader},body:new URLSearchParams({csrf})});assert.equal(r.status,303);
   r=await q('/api/models',{method:'POST',headers:{Cookie:session,...originHeader,'Content-Type':'application/json','X-Harledy-CSRF':csrf},body:'{}'});assert.equal(r.status,401);
 }
});

test('large UTF-8 tool history passes through; oversized requests return JSON',async t=>{
 let calls=0;const server=createRenderServer({origin,adminUser:username,adminPassword:password,sessionSecret,iishkoKey:'fake-provider-key',fetcher:async(url,opt)=>{calls++;assert.equal(url,'https://api.iishko.com/v1/chat/completions');return Response.json({choices:[{message:{content:'Готово'}}]})}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const local='http://127.0.0.1:'+server.address().port;
 const q=(p,opts={})=>new Promise((resolve,reject)=>{const r=http.request(local+p,{method:opts.method||'GET',headers:{Host:'harledy.test',...opts.headers,...(opts.body?{'Content-Length':Buffer.byteLength(opts.body)}:{})}},res=>{let chunks=[];res.on('data',v=>chunks.push(v));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}))});r.on('error',reject);r.end(opts.body)});
 const basic='Basic '+Buffer.from(username+':'+password).toString('base64');
 assert.equal((await q('/basic-login',{headers:{Authorization:basic}})).status,303);
 const csrf=(await q('/',{headers:{Authorization:basic}})).body.match(/data-csrf="([^"]+)"/)[1];
 const post=messages=>q('/api/chat',{method:'POST',headers:{Authorization:basic,'X-Harledy-CSRF':csrf,'Content-Type':'application/json'},body:JSON.stringify({model:'mock-code',messages})});
 const messages=Array.from({length:3},()=>({role:'user',content:'ф'.repeat(40000)}));
 const r=await post(messages);assert.equal(r.status,200);assert.equal(JSON.parse(r.body).message.content,'Готово');
 const oversized=await post([{role:'user',content:'ф'.repeat(350000)}]);assert.equal(oversized.status,413);assert.match(oversized.headers['content-type'],/application\/json/);assert.match(JSON.parse(oversized.body).error,/контекст|объём|размер/i);assert.equal(calls,1);
 const invalid=await post(Array.from({length:4},()=>({role:'user',content:'ф'.repeat(50000)})));assert.equal(invalid.status,400);assert.equal(calls,1);
});
