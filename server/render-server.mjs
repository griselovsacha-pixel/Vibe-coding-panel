// Render adapter. The Cloudflare Site continues to use its own auth boundary.
// All provider access is behind a single-user password-authenticated HTTPS session.
import http from 'node:http';
import {createHmac,randomBytes,scryptSync,scrypt,timingSafeEqual,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {createHandler} from '../dist/server/index.js';
const derive=promisify(scrypt);
const COOKIE='harledy_session', TTL=8*60*60;
const headers={
 'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
 'Content-Security-Policy':"default-src 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
 'Permissions-Policy':'camera=(), microphone=(), geolocation=()', 'X-Frame-Options':'DENY',
 'X-Robots-Tag':'noindex, nofollow, noarchive'
};
const hash=s=>createHash('sha256').update(String(s)).digest();
function equal(a,b){return a.length===b.length&&timingSafeEqual(a,b)}
function loginPage(message=''){return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Вход — Harledy Vibecoding</title><link rel="stylesheet" href="/style.css"></head><body data-view="welcome"><div class="shell"><div class="workspace"><main id="main"><div class="welcome-brand"><span>&gt;_</span><span>HARLEDY<br>VIBECODING</span></div><div class="welcome-layout"><div class="welcome-text"><h1>Вход в админку</h1><p>Введи учётные данные собственного кабинета Harledy.</p>${message?'<div class="notice warn">'+message+'</div>':''}<form action="/login" method="post"><div class="field"><label for="username">Логин</label><input id="username" name="username" type="text" autocomplete="username" required maxlength="150"></div><div class="field"><label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256"></div><button class="btn primary" type="submit">Подтвердить вход</button></form><span class="welcome-caption">Harledy Vibecoding / приватный доступ</span></div><img class="welcome-mascot" src="/mascot-login.svg" alt="Hamer"></div></main></div></div></body></html>`}
const send=(res,status,body,type='text/plain; charset=utf-8',extra={})=>{res.writeHead(status,{...headers,'Content-Type':type,...extra});res.end(body)};
async function readBody(req,max){let n=0,parts=[];for await(const c of req){n+=c.length;if(n>max){const err=Error('too large');err.status=413;throw err}parts.push(c)}return Buffer.concat(parts)}
function cookieValue(req){const v=String(req.headers.cookie||'').split(';').map(s=>s.trim()).find(x=>x.startsWith(COOKIE+'='));return v?v.slice(COOKIE.length+1):''}
export function createRenderServer({origin,adminUser,adminPassword,sessionSecret,iishkoKey='',fetcher=fetch,allowHttpForTest=false}={}){
 const parsed=new URL(origin);if((parsed.protocol!=='https:'&&!allowHttpForTest)||parsed.username||parsed.password||parsed.pathname!=='/'||parsed.search||parsed.hash)throw Error('Valid HTTPS HARLEDY_ORIGIN or RENDER_EXTERNAL_URL required.');
 if(typeof adminUser!=='string'||!adminUser.trim()||adminUser.length>150||typeof adminPassword!=='string'||adminPassword.length<12||adminPassword.length>256||typeof sessionSecret!=='string'||sessionSecret.length<32)throw Error('Configure HARLEDY_ADMIN_USER, HARLEDY_ADMIN_PASSWORD (>=12 characters), HARLEDY_SESSION_SECRET (>=32 characters).');
 const host=parsed.host,base=parsed.origin,salt=randomBytes(16),adminHash=hash(adminUser),passwordHash=scryptSync(adminPassword,salt,32);
 // HMAC signatures invalidated on password rotation even if the session secret stays the same.
 const sessionKey=createHmac('sha256',sessionSecret).update(hash(adminPassword)).digest();
 const sessions=new Map();
 const signature=p=>createHmac('sha256',sessionKey).update(p).digest('base64url');
 function issue(){const expiry=Math.floor(Date.now()/1000)+TTL,nonce=randomBytes(24).toString('base64url'),p=String(expiry)+'.'+nonce;for(const [n,x] of sessions)if(x<Math.floor(Date.now()/1000))sessions.delete(n);while(sessions.size>=32)sessions.delete(sessions.keys().next().value);sessions.set(nonce,expiry);return p+'.'+signature(p)}
 function signedIn(req){const t=cookieValue(req);if(!/^[0-9]{10}\.[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(t))return false;const [time,nonce,sig]=t.split('.');if(Number(time)<Math.floor(Date.now()/1000)||sessions.get(nonce)!==Number(time))return false;return equal(Buffer.from(sig),Buffer.from(signature(time+'.'+nonce)))}
 const secure=parsed.protocol==='https:'?'; Secure':'';
 const cookie=(value,sec)=>COOKIE+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+sec+secure;
 const worker=createHandler(fetcher);
 let attempts=[],loginBusy=0;
 const publicAsset=new Set(['/style.css','/mascot-login.svg','/mascot.svg']);
 const server=http.createServer(async(req,res)=>{try{
  if(!req.url?.startsWith('/')||req.url.startsWith('//'))return send(res,400,'Bad request');
  const u=new URL(req.url,base);if(u.origin!==base)return send(res,400,'Bad request');
  if(u.pathname==='/healthz'&&req.method==='GET')return send(res,200,'ok');
  if(String(req.headers.host||'').toLowerCase()!==host.toLowerCase())return send(res,400,'Invalid Host');
  const authorized=signedIn(req);
  if(u.pathname==='/login'){
   if(req.method==='GET')return authorized?send(res,303,'','text/plain',{Location:'/'}):send(res,200,loginPage(),'text/html; charset=utf-8');
   if(req.method!=='POST'||req.headers.origin!==base||!String(req.headers['content-type']||'').startsWith('application/x-www-form-urlencoded'))return send(res,403,loginPage('Запрос на вход отклонён. Открой кабинет напрямую по HTTPS и повтори попытку.'),'text/html; charset=utf-8');
   const t=Date.now();attempts=attempts.filter(a=>t-a<60000);
   if(attempts.length>=5||loginBusy>=2)return send(res,429,loginPage('Слишком много попыток. Повтори через минуту.'),'text/html; charset=utf-8',{'Retry-After':'60'});
   attempts.push(t);let body=await readBody(req,8192);const form=new URLSearchParams(body.toString('utf8'));let name=form.get('username')||'',password=form.get('password')||'';if(name.length>150||password.length>256)return send(res,401,loginPage('Неверные учётные данные.'),'text/html; charset=utf-8');
   loginBusy++;let candidate;try{candidate=await derive(password,salt,32)}finally{loginBusy--}
   if(!equal(candidate,passwordHash)||!equal(hash(name),adminHash))return send(res,401,loginPage('Неверные учётные данные.'),'text/html; charset=utf-8');
   attempts=[];return send(res,303,'','text/plain',{Location:'/','Set-Cookie':cookie(issue(),TTL)});
  }
  if(u.pathname==='/logout'){
   if(req.method!=='POST'||req.headers.origin!==base)return send(res,403,'Forbidden');
   const nonce=cookieValue(req).split('.')[1];if(signedIn(req))sessions.delete(nonce);
   return send(res,303,'','text/plain',{Location:'/login','Set-Cookie':cookie('',0)});
  }
  if(!authorized&&!publicAsset.has(u.pathname)){
   if(u.pathname.startsWith('/api/'))return send(res,401,JSON.stringify({error:'Войдите в кабинет Harledy.'}),'application/json');
   return send(res,303,'','text/plain',{Location:'/login'});
  }
  if(!['GET','HEAD','POST'].includes(req.method))return send(res,405,'Method not allowed');
  if(req.method==='POST'&&req.headers.origin!==base)return send(res,403,'Forbidden');
  // Never forward spoofable identity, Host, Cookie, Authorization or proxy headers.
  const h=new Headers();for(const name of ['origin','content-type','x-harledy-key'])if(req.headers[name])h.set(name,String(req.headers[name]));
  if(authorized)h.set('oai-authenticated-user-id','render-owner');
  const body=req.method==='POST'?await readBody(req,200000):null;
  let controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort()});
  const request=new Request(base+u.pathname+u.search,{method:req.method,headers:h,...(body?{body}:{}),signal:controller.signal});
  const r=await worker.fetch(request,{IISHKO_API_KEY:iishkoKey});
  let out=Buffer.from(await r.arrayBuffer());if(authorized&&u.pathname==='/'&&req.method==='GET'){out=Buffer.from(out.toString('utf8').replace('<body>','<body data-auth="render">'))}
  const rh=Object.fromEntries(r.headers);delete rh['content-length'];delete rh['referrer-policy'];const csp=String(rh['content-security-policy']||headers['Content-Security-Policy']).replace(/frame-ancestors[^;]*/,"frame-ancestors 'none'");
  res.writeHead(r.status,{...headers,...rh,'Content-Security-Policy':csp,'X-Frame-Options':'DENY','Strict-Transport-Security':'max-age=31536000'});res.end(out);
 }catch(e){if(!res.headersSent)send(res,e.status===413?413:500,e.status===413?'Request too large':'Server error');else res.end()}});
 server.requestTimeout=60000;server.headersTimeout=10000;server.keepAliveTimeout=5000;return server;
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 try{const server=createRenderServer({origin:process.env.HARLEDY_ORIGIN||process.env.RENDER_EXTERNAL_URL,adminUser:process.env.HARLEDY_ADMIN_USER,adminPassword:process.env.HARLEDY_ADMIN_PASSWORD,sessionSecret:process.env.HARLEDY_SESSION_SECRET,iishkoKey:process.env.IISHKO_API_KEY||''});
 let port=Number(process.env.PORT||10000);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
 server.listen(port,'0.0.0.0',()=>console.log('Harledy ready on PORT '+port));process.once('SIGTERM',()=>server.close(()=>process.exit(0)));
 }catch(e){console.error('Harledy configuration error: '+(e instanceof Error?e.message:'invalid configuration'));process.exitCode=1}
}
