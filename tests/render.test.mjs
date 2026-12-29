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
 const formType={'Content-Type':'application/x-www-form-urlencoded'};
 const authForm=async()=>{let r=await q('/login');assert.equal(r.status,200);assert.equal(r.headers.get('referrer-policy'),'same-origin');const html=await r.text();assert.match(html,/Подтвердить вход/);const csrf=html.match(/name="csrf" value="([^"]+)"/)[1],cookie=r.headers.get('set-cookie').split(';')[0];assert.match(cookie,/^__Host-harledy_login=/);assert.match(r.headers.get('set-cookie'),/HttpOnly/);assert.match(r.headers.get('set-cookie'),/Secure/);return {csrf,cookie}};
 let challenge=await authForm();
 const postLogin=(challenge,extra={},overrides={})=>q('/login',{method:'POST',headers:{...formType,Cookie:challenge.cookie,...extra},body:new URLSearchParams({username,password,csrf:challenge.csrf,...overrides})});
 r=await postLogin(challenge,{Origin:'https://other.test'});assert.equal(r.status,403);
 r=await postLogin(challenge,{'Sec-Fetch-Site':'cross-site'});assert.equal(r.status,403);
 r=await postLogin(challenge,{Cookie:''});assert.equal(r.status,403);
 r=await postLogin(challenge,{Origin:'null'},{csrf:'tampered'});assert.equal(r.status,403);
 r=await postLogin(challenge,{Origin:origin},{password:'bad-value'});assert.equal(r.status,401);
 // Both omitted and opaque Origin are supported only with a valid signed login challenge.
 for(const originHeader of [{Origin:'null'},{},{Origin:origin}]){
   challenge=await authForm();r=await postLogin(challenge,originHeader);assert.equal(r.status,303);
   let cookie=r.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);assert.match(cookie,/Secure/);let session=cookie.split(';')[0];assert.match(session,/^harledy_session=/);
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
