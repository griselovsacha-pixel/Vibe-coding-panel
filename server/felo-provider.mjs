// Official Felo Model API. This adapter has no alternative host, proxy or
// retry/fallback route. Live requests are explicitly enabled by the operator.
import {feloKeyStatus} from './felo-diagnostics.mjs';
const BASE='https://openapi.felo.ai/api/v1';
const ID=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,149}$/;
const safeId=(v,key)=>typeof v==='string'&&ID.test(v)&&!v.includes('..')&&!/^fk-|^sk-/i.test(v)&&!(key&&v.includes(key));
const problem=(status,error,code,extra={})=>({status,body:{error,code,...extra}});
const ok=body=>({status:200,body});
const noSecrets=(v,key)=>typeof v==='string'&&!(key&&v.includes(key))&&!/(?:fk-|sk-|ghp_|github_pat_)[A-Za-z0-9_-]{8,}/i.test(v);
const safeRay=(v,key)=>noSecrets(v,key)&&/^[a-f0-9]{8,64}(?:-[A-Z]{3,8})?$/i.test(v)?v:null;
const safeRequestId=(v,key)=>noSecrets(v,key)&&/^[A-Za-z0-9._:-]{1,120}$/.test(v)?v:null;
function responseMeta(r,key,doc){
 const ray=safeRay(r.headers.get('cf-ray'),key);
 const req=safeRequestId(r.headers.get('x-request-id')||doc?.request_id,key);
 return {...(ray?{cf_ray:ray}:{}),...(req?{request_id:req}:{})};
}
function isCloudflare1010(raw,r){
 let d;try{d=JSON.parse(raw)}catch{}
 return (String(d?.error_code)==='1010'&&(d?.cloudflare_error===true||d?.error_name==='browser_signature_banned'))||
 (/browser_signature_banned/i.test(raw)&&/1010/.test(raw))||
 (/cloudflare/i.test(raw)&&/error\s*(?:code\s*[:#]?\s*)?1010\b/i.test(raw))||
 ((!!r.headers.get('cf-ray')||/cloudflare/i.test(r.headers.get('server')||''))&&/error\s*(?:code\s*[:#]?\s*)?1010\b/i.test(raw));
}

const retryAfter=(v,now)=>{const n=/^\d+$/.test(v||'')?Number(v):Math.ceil((Date.parse(v||'')-now)/1000);return Number.isSafeInteger(n)&&n>=0?Math.max(1,n):60};
const knownKinds=new Set(['chat','image_generation','video_generation','decisions','audio','embedding']);
const safeProtocols=x=>Array.isArray(x)?x.filter(v=>typeof v==='string'&&/^[a-zA-Z0-9_.:/-]{1,60}$/.test(v)).slice(0,12):[];
const supportsChat=(kind,protocols)=>kind==='chat'&&(!protocols.length||protocols.some(x=>/chat[_.:/-]?completions|^openai$/i.test(x)));
function catalog(data,key){
 if(!Array.isArray(data?.data))return null;
 const models=new Map();
 for(const row of data.data){
  if(!safeId(row?.id,key)||models.has(row.id))continue;
  const kind=knownKinds.has(row.model_kind)?row.model_kind:'unknown';
  const protocols=safeProtocols(row.supported_protocols).filter(x=>!x.includes(key));
  models.set(row.id,{id:row.id,kind,chat_probe:supportsChat(kind,protocols),protocols});
  if(models.size>=2000)break;
 }
 return [...models.values()];
}
async function boundedText(response,max){
 const reader=response.body?.getReader();if(!reader)return '';
 let total=0,raw='';const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max)throw Error('too large');raw+=decoder.decode(value,{stream:true})}return raw+decoder.decode()}
 finally{reader.cancel().catch(()=>{})}
}
export function createFeloProvider({key='',enabled=false,fetcher=fetch,clock=Date.now,timeout=30000}={}){
 let busy=false,blocked='',blockMeta={},cooldown=0,models=[],catalogAt=null;
 const snapshot=()=>({live_enabled:enabled===true,key_status:feloKeyStatus(key),catalog_verified:catalogAt!==null,blocked:!!blocked,...blockMeta});
 async function call(path,body,signal){
  if(enabled!==true)return problem(403,'Живой API Felo выключен до разрешённого подключения.','disabled');
  if(feloKeyStatus(key)!=='configured')return problem(401,'FELO_API_KEY не настроена или формат неверный.','key_format');
  if(blocked)return problem(403,'Felo отклонил доступ. Новые запросы остановлены; проверь разрешение у провайдера.','access_blocked',blockMeta);
  if(cooldown>clock())return problem(429,'Дождитесь окончания ограничения Felo.','rate_limited',{retry_after:Math.ceil((cooldown-clock())/1000)});
  if(busy)return problem(409,'Один запрос Felo уже выполняется.','busy');
  if(signal?.aborted)return problem(499,'Запрос отменён.','cancelled');
  busy=true;const ac=new AbortController();let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;ac.abort()},timeout);
  const abort=()=>ac.abort();signal?.addEventListener('abort',abort,{once:true});
  const start=clock();
  try{
   const r=await fetcher(BASE+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:ac.signal});
   if(r.status===403){
    let raw='';try{raw=await boundedText(r,16384)}catch{}
    const cf=isCloudflare1010(raw,r);let doc;try{doc=JSON.parse(raw)}catch{}
    blockMeta=responseMeta(r,key,doc);
    blocked=cf?'cloudflare_1010':'forbidden';models=[];catalogAt=null;
    return problem(403,cf?'Felo отклонил HTTP-клиент (Cloudflare 1010). Статус ключа неизвестен.':'Felo отклонил запрос. Причина и статус ключа не подтверждены.',blocked,blockMeta);
   }
   if(r.status===401||r.status===402){models=[];catalogAt=null;return problem(r.status,r.status===401?'Felo отклонил аутентификацию. Проверь ключ.':'Felo сообщил о недостатке кредитов.',r.status===401?'invalid_auth':'insufficient_credits',responseMeta(r,key))}
   if(r.status===429){const seconds=retryAfter(r.headers.get('retry-after'),clock());cooldown=clock()+seconds*1000;return problem(429,'Достигнут лимит Felo. Повтор только вручную после паузы.','rate_limited',{retry_after:seconds,...responseMeta(r,key)})}
   if(!r.ok){r.body?.cancel().catch(()=>{});return problem(r.status>=400&&r.status<500?r.status:r.status===504?504:502,'Felo вернул ошибку. Повтор автоматически не выполняется.','provider_error',responseMeta(r,key))}
   let doc;try{doc=JSON.parse(await boundedText(r,body?262144:8000000))}catch{if(timedOut)return problem(504,'Felo не завершил запрос вовремя.','timeout');return problem(502,'Felo вернул некорректный или слишком большой ответ.','invalid_response',responseMeta(r,key))}
   return {status:200,doc,elapsed_ms:Math.max(0,clock()-start),meta:responseMeta(r,key,doc)};
  }catch{return problem(timedOut?504:signal?.aborted?499:502,timedOut?'Тайм-аут Felo; автоматического повторения нет.':signal?.aborted?'Запрос отменён.':'Ошибка связи с Felo.','transport')}
  finally{busy=false;clearTimeout(timer);signal?.removeEventListener('abort',abort)}
 }
 async function list(signal){
  const r=await call('/models',null,signal);
  if(r.status!==200)return r;
  const data=catalog(r.doc,key);if(!data)return problem(502,'Ответ каталога Felo не соответствует документированной структуре.','catalog_schema');
  models=data;catalogAt=clock();
  return ok({provider:'felo',catalog_verified:true,models,elapsed_ms:r.elapsed_ms,...r.meta,notice:'Каталог не гарантирует доступность каждой модели для генерации.'});
 }
 async function probe(model,consent,signal){
  if(consent!==true)return problem(400,'Подтверди возможное списание кредита за один тест.','consent_required');
  if(!safeId(model,key)||catalogAt===null||clock()-catalogAt>10*60*1000||!models.some(x=>x.id===model&&x.chat_probe))return problem(400,'Сначала обнови каталог и выбери текстовую модель Chat Completions из него.','model_not_catalogued');
  const r=await call('/chat/completions',{model,messages:[{role:'user',content:'Reply with exactly OK.'}],max_tokens:16,stream:false},signal);
  if(r.status!==200)return r;
  const choice=r.doc?.choices?.[0],content=choice?.message?.content;
  if(typeof content!=='string'||!content.trim()||['length','content_filter'].includes(choice.finish_reason))return problem(502,'Модель не вернула полный текстовый ответ.','incomplete_reply');
  const usage=r.doc?.usage?.total_tokens;
  const preview=content.slice(0,1000);
  const response_text=noSecrets(preview,key)?preview:'[Ответ скрыт: возможный секрет]';
  return ok({provider:'felo',model,http_status:200,elapsed_ms:r.elapsed_ms,exact_ok:content.trim()==='OK',response_chars:content.length,response_text,...r.meta,total_tokens:Number.isSafeInteger(usage)&&usage>=0?usage:null});
 }
 return {snapshot,list,probe};
}
