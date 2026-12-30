// Render adapter. The Cloudflare Site continues to use its own auth boundary.
// All provider access is behind a single-user password-authenticated HTTPS session.
import http from 'node:http';
import {createHmac,randomBytes,scryptSync,scrypt,timingSafeEqual,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHandler} from '../dist/server/index.js';
import {runFeloDiagnostics} from './felo-diagnostics.mjs';
import {createFeloProvider} from './felo-provider.mjs';
const derive=promisify(scrypt);
const loginScript=readFileSync(new URL('./login.js',import.meta.url));
const COOKIE='harledy_session', LOGIN_COOKIE='__Host-harledy_login', TTL=8*60*60, LOGIN_TTL=600;
const headers={
 'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
 'Content-Security-Policy':"default-src 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
 'Permissions-Policy':'camera=(), microphone=(), geolocation=()', 'X-Frame-Options':'DENY',
 'X-Robots-Tag':'noindex, nofollow, noarchive'
};
const hash=s=>createHash('sha256').update(String(s)).digest();
function equal(a,b){return a.length===b.length&&timingSafeEqual(a,b)}
function loginPage(message='',csrf=''){return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Вход — Harledy Vibecoding</title><link rel="stylesheet" href="/style.css"><script src="/login.js" defer></script></head><body data-view="welcome"><div class="shell"><div class="workspace"><main id="main"><div class="welcome-brand"><span>&gt;_</span><span>HARLEDY<br>VIBECODING</span></div><div class="welcome-layout"><div class="welcome-text"><h1>Вход в админку</h1><p>Введи учётные данные собственного кабинета Harledy.</p>${message?'<div class="notice warn">'+message+'</div>':''}<form id="login-form" action="/login" method="post"><input type="hidden" name="csrf" value="${csrf}"><div class="field"><label for="username">Логин</label><input id="username" name="username" type="text" autocomplete="username" required maxlength="150"></div><div class="field"><label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256"></div><button class="btn primary" type="submit">Подтвердить вход</button><div id="login-result" role="status" aria-live="polite"></div></form><p><a href="/basic-login">Альтернативный вход через браузер</a></p><span class="welcome-caption">Harledy Vibecoding / приватный доступ</span></div><img class="welcome-mascot" src="/mascot-login.svg" alt="Hamer"></div></main></div></div></body></html>`}
const send=(res,status,body,type='text/plain; charset=utf-8',extra={})=>{res.writeHead(status,{...headers,'Content-Type':type,...extra});res.end(body)};
// JSON limits count bytes, not UTF-16 code units. A 180k-character context
// can occupy up to 540k UTF-8 bytes; keep a bounded 600k transport envelope.
const API_BODY_MAX=600000;
async function readBody(req,max){let n=0,parts=[];const oversized=()=>Object.assign(Error('too large'),{status:413});if(Number(req.headers['content-length']||0)>max){req.resume();throw oversized()}for await(const c of req.iterator({destroyOnReturn:false})){n+=c.length;if(n>max){req.resume();throw oversized()}parts.push(c)}return Buffer.concat(parts)}
function cookieValue(req,name=COOKIE){const v=String(req.headers.cookie||'').split(';').map(s=>s.trim()).find(x=>x.startsWith(name+'='));return v?v.slice(name.length+1):''}
export function createRenderServer({origin,adminUser,adminPassword,sessionSecret,iishkoKey='',githubReadToken='',feloKey='',feloLiveEnabled=false,fetcher=fetch,allowHttpForTest=false}={}){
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
 const cookie=(value,sec)=>COOKIE+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+sec+secure;
 // The browser may omit Origin on older engines or privacy-filtered connections.
 // A signed, short-lived double-submit challenge protects login even in this case.
 const loginCookie=(value,sec)=>LOGIN_COOKIE+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+sec+secure;
 function challenge(){const p=(Math.floor(Date.now()/1000)+LOGIN_TTL)+'.'+randomBytes(24).toString('base64url');return p+'.'+signature('login:'+p)}
 function loginResponse(res,status,message='',extra={}){const token=challenge();return send(res,status,loginPage(message,token),'text/html; charset=utf-8',{'Set-Cookie':loginCookie(token,LOGIN_TTL),...extra})}
 function validChallenge(token){if(typeof token!=='string'||!/^\d{10}\.[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(token))return false;const [time,nonce,sig]=token.split('.');if(Number(time)<Math.floor(Date.now()/1000))return false;return equal(Buffer.from(sig),Buffer.from(signature('login:'+time+'.'+nonce)))}
 function validLoginToken(req,token){return validChallenge(token)&&equal(Buffer.from(token),Buffer.from(cookieValue(req,LOGIN_COOKIE)))}
 function originAllowed(req){const o=req.headers.origin;return req.headers['sec-fetch-site']!=='cross-site'&&(!o||o==='null'||o===base)}
 let basicDigest=null,basicExpires=0;
 function basicSignedIn(req){const a=req.headers.authorization;return !!basicDigest&&basicExpires>Date.now()&&typeof a==='string'&&a.length<=2048&&equal(hash(a),basicDigest)}
 function isAuthorized(req){return signedIn(req)||basicSignedIn(req)}
 const csrfFor=req=>signedIn(req)?signature('csrf:'+cookieValue(req)):signature('basic-csrf:'+basicDigest.toString('hex'));
 function validSessionCsrf(req,token){return isAuthorized(req)&&typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token)&&equal(Buffer.from(token),Buffer.from(csrfFor(req)))}
 const felo=createFeloProvider({key:feloKey,enabled:feloLiveEnabled,fetcher});
 const worker=createHandler(fetcher,{felo});
 let attempts=[],loginBusy=0;
 const publicAsset=new Set(['/style.css','/mascot-login.svg','/mascot.svg']);
 const server=http.createServer(async(req,res)=>{try{
  if(!req.url?.startsWith('/')||req.url.startsWith('//'))return send(res,400,'Bad request');
  const u=new URL(req.url,base);if(u.origin!==base)return send(res,400,'Bad request');
  if(u.pathname==='/healthz'&&req.method==='GET')return send(res,200,'ok');
  if(String(req.headers.host||'').toLowerCase()!==host.toLowerCase())return send(res,400,'Invalid Host');
  const authorized=isAuthorized(req);
  if(u.pathname==='/basic-login'){
   if(req.method!=='GET')return send(res,405,'Method not allowed');
   const a=req.headers.authorization;
   const challengeBasic=()=>send(res,401,loginPage('Введи логин и пароль в окне браузера.'),'text/html; charset=utf-8',{'WWW-Authenticate':'Basic realm="Harledy Vibecoding", charset="UTF-8"'});
   if(typeof a!=='string'||a.length>2048||!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(a))return challengeBasic();
   const t=Date.now();attempts=attempts.filter(x=>t-x<60000);
   if(attempts.length>=5||loginBusy>=2)return send(res,429,'Слишком много попыток. Повтори через минуту.','text/plain; charset=utf-8',{'Retry-After':'60'});
   const decoded=Buffer.from(a.slice(6),'base64').toString('utf8'),sep=decoded.indexOf(':');
   if(sep<1)return challengeBasic();const name=decoded.slice(0,sep),pass=decoded.slice(sep+1);
   attempts.push(t);if(name.length>150||pass.length>256)return challengeBasic();
   loginBusy++;let candidate;try{candidate=await derive(pass,salt,32)}finally{loginBusy--}
   if(!equal(candidate,passwordHash)||!equal(hash(name),adminHash))return challengeBasic();
   attempts=[];basicDigest=hash(a);basicExpires=Date.now()+TTL*1000;
   return send(res,303,'','text/plain',{Location:'/','Set-Cookie':cookie(issue(),TTL)});
  }
  if(u.pathname==='/login.js'&&req.method==='GET')return send(res,200,loginScript,'text/javascript; charset=utf-8');
  if(u.pathname==='/login'){
   if(req.method==='GET')return authorized?send(res,303,'','text/plain',{Location:'/'}):loginResponse(res,200);
   const type=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase(),jsonLogin=type==='application/json';
   const failed=(status,message,extra={})=>jsonLogin?send(res,status,JSON.stringify({error:message,csrf:challenge()}),'application/json; charset=utf-8',extra):loginResponse(res,status,message,extra);
   // A JSON request with a custom header cannot be issued by a foreign web
   // origin without a CORS preflight; this server never grants CORS access.
   if(req.method!=='POST'||!originAllowed(req)||!['application/json','application/x-www-form-urlencoded'].includes(type))return failed(403,'Запрос на вход отклонён. Открой кабинет напрямую по HTTPS.');
   const t=Date.now();attempts=attempts.filter(a=>t-a<60000);
   if(attempts.length>=5||loginBusy>=2)return failed(429,'Слишком много попыток. Повтори через минуту.',{'Retry-After':'60'});
   const body=await readBody(req,8192);let name,password;
   if(jsonLogin){
    if(!validChallenge(req.headers['x-harledy-login']))return failed(403,'Защитный код устарел. Повтори вход.');
    let form;try{form=JSON.parse(body.toString('utf8'))}catch{return failed(400,'Некорректный запрос.')}
    if(!form||typeof form.username!=='string'||typeof form.password!=='string')return failed(400,'Некорректный запрос.');
    name=form.username;password=form.password;
   }else{
    const form=new URLSearchParams(body.toString('utf8'));
    if(!validLoginToken(req,form.get('csrf')))return failed(403,'Защитный код формы устарел или cookies отключены. Повтори вход на этой странице.');
    name=form.get('username')||'';password=form.get('password')||'';
   }
   // Re-check concurrency after awaiting the request body.
   attempts=attempts.filter(a=>Date.now()-a<60000);if(attempts.length>=5||loginBusy>=2)return failed(429,'Слишком много попыток. Повтори через минуту.',{'Retry-After':'60'});
   attempts.push(Date.now());if(name.length>150||password.length>256)return failed(401,'Неверные учётные данные.');
   loginBusy++;let candidate;try{candidate=await derive(password,salt,32)}finally{loginBusy--}
   if(!equal(candidate,passwordHash)||!equal(hash(name),adminHash))return failed(401,'Неверные учётные данные.');
   attempts=[];const cookies={'Set-Cookie':[cookie(issue(),TTL),loginCookie('',0)]};
   return jsonLogin?send(res,200,JSON.stringify({ok:true}),'application/json; charset=utf-8',cookies):send(res,303,'','text/plain',{Location:'/',...cookies});
  }
  if(u.pathname==='/logout'){
   if(req.method!=='POST'||!originAllowed(req))return send(res,403,'Forbidden');
   const form=new URLSearchParams((await readBody(req,8192)).toString('utf8'));
   if(!validSessionCsrf(req,form.get('csrf')))return send(res,403,'Forbidden');
   const nonce=cookieValue(req).split('.')[1];if(signedIn(req))sessions.delete(nonce);basicDigest=null;basicExpires=0;
   return send(res,303,'','text/plain',{Location:'/login','Set-Cookie':cookie('',0)});
  }
  if(!authorized&&!publicAsset.has(u.pathname)){
   if(u.pathname.startsWith('/api/'))return send(res,401,JSON.stringify({error:'Войдите в кабинет Harledy.'}),'application/json');
   return send(res,303,'','text/plain',{Location:'/login'});
  }
  if(!['GET','HEAD','POST'].includes(req.method))return send(res,405,'Method not allowed');
  if(req.method==='POST'&&(!originAllowed(req)||!validSessionCsrf(req,req.headers['x-harledy-csrf'])))return send(res,403,JSON.stringify({error:'Защитный код запроса не подтверждён. Обнови страницу.'}),'application/json');
  // Separate, owner-only Felo diagnostics. No upstream requests are performed.
  if(u.pathname==='/api/felo/diagnostics'){
   if(req.method!=='GET'||!authorized||!originAllowed(req))return send(res,403,JSON.stringify({error:'Диагностика недоступна.'}),'application/json');
   return send(res,200,JSON.stringify({...runFeloDiagnostics(feloKey),...felo.snapshot()}),'application/json; charset=utf-8');
  }
  if(['/api/felo/models','/api/felo/probe','/api/felo/metrics'].includes(u.pathname)){
   if(req.method!=='POST'||!authorized)return send(res,403,JSON.stringify({error:'Нужен защищённый POST.'}),'application/json');
   if(String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json')return send(res,400,JSON.stringify({error:'Требуется JSON.'}),'application/json');
   let input;try{input=JSON.parse((await readBody(req,2048)).toString('utf8'))}catch(e){if(e?.status===413)throw e;return send(res,400,JSON.stringify({error:'Некорректный JSON.'}),'application/json')}
   if(!input||typeof input!=='object'||Array.isArray(input))return send(res,400,JSON.stringify({error:'Некорректный запрос.'}),'application/json');
   const controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort()});
   const result=u.pathname.endsWith('/models')?await felo.list(controller.signal):u.pathname.endsWith('/metrics')?await felo.metrics(input.model,controller.signal):await felo.probe(input.model,input.allow_generation,controller.signal);
   if(res.destroyed)return;
   return send(res,result.status,JSON.stringify(result.body),'application/json; charset=utf-8',result.body.retry_after?{'Retry-After':String(result.body.retry_after)}:{});
  }
  // Never forward spoofable identity, Host, Cookie, Authorization or proxy headers.
  const h=new Headers();for(const name of ['origin','content-type','x-harledy-key','x-harledy-github-token','x-harledy-provider'])if(req.headers[name])h.set(name,String(req.headers[name]));
  if(authorized){h.set('oai-authenticated-user-id','render-owner');if(req.method==='POST')h.set('origin',base)}
  const body=req.method==='POST'?await readBody(req,API_BODY_MAX):null;
  let controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort()});
  const request=new Request(base+u.pathname+u.search,{method:req.method,headers:h,...(body?{body}:{}),signal:controller.signal});
  const r=await worker.fetch(request,{IISHKO_API_KEY:iishkoKey,GITHUB_READ_TOKEN:githubReadToken,FELO_API_KEY:feloKey});
  if(res.destroyed)return;let out=Buffer.from(await r.arrayBuffer());if(authorized&&u.pathname==='/'&&req.method==='GET'){out=Buffer.from(out.toString('utf8').replace('<body>','<body data-auth="render" data-csrf="'+csrfFor(req)+'">'))}
  const rh=Object.fromEntries(r.headers);delete rh['content-length'];delete rh['referrer-policy'];const csp=String(rh['content-security-policy']||headers['Content-Security-Policy']).replace(/frame-ancestors[^;]*/,"frame-ancestors 'none'");
  res.writeHead(r.status,{...headers,...rh,'Content-Security-Policy':csp,'X-Frame-Options':'DENY','Strict-Transport-Security':'max-age=31536000'});res.end(out);
 }catch(e){if(!res.headersSent){const status=e?.status===413?413:500;const isApi=req.url?.startsWith('/api/');const message=status===413?'Превышен допустимый объём запроса. Разбей задачу на части.':'Внутренняя ошибка Harledy. Повтори позже.';if(isApi)send(res,status,JSON.stringify({error:message}),'application/json; charset=utf-8');else send(res,status,message)}else res.end()}});
 server.requestTimeout=60000;server.headersTimeout=10000;server.keepAliveTimeout=5000;return server;
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 try{const server=createRenderServer({origin:process.env.HARLEDY_ORIGIN||process.env.RENDER_EXTERNAL_URL,adminUser:process.env.HARLEDY_ADMIN_USER,adminPassword:process.env.HARLEDY_ADMIN_PASSWORD,sessionSecret:process.env.HARLEDY_SESSION_SECRET,iishkoKey:process.env.IISHKO_API_KEY||'',githubReadToken:process.env.GITHUB_READ_TOKEN||'',feloKey:process.env.FELO_API_KEY||'',feloLiveEnabled:process.env.FELO_LIVE_ENABLED==='true'});
 let port=Number(process.env.PORT||10000);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
 server.listen(port,'0.0.0.0',()=>console.log('Harledy ready on PORT '+port));process.once('SIGTERM',()=>server.close(()=>process.exit(0)));
 }catch(e){console.error('Harledy configuration error: '+(e instanceof Error?e.message:'invalid configuration'));process.exitCode=1}
}
