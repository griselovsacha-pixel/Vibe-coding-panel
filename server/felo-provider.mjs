// Official Felo Model API. This adapter has no alternative host, proxy or
// retry/fallback route. Live requests are explicitly enabled by the operator.
import {feloKeyStatus} from './felo-diagnostics.mjs';
import {createHash} from 'node:crypto';
const ORIGIN='https://openapi.felo.ai';
const BASE=ORIGIN+'/api/v1';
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
// Upstream bodies can include credentials or arbitrary provider text. Never
// forward the body; retain only documented/safe error categories and metadata.
const safeErrorCodes=new Set([
 'not_found','not_found_error','model_not_found','unknown_model','route_not_found',
 'endpoint_not_found','no_endpoints_found','model_unavailable','no_available_provider',
 'no_available_channel','unsupported_protocol','model_kind_mismatch','invalid_request_error',
 'invalid_model','authentication_error','unauthorized','permission_error','forbidden',
 'insufficient_credits','insufficient_quota','rate_limit_error','rate_limited',
 'upstream_error','provider_error','api_error','overloaded_error','service_unavailable',
 'invalid_api_key','invalid_request','bad_request','server_error','resource_not_found'
]);
function explainUpstream(doc){
 const e=doc?.error&&typeof doc.error==='object'?doc.error:{};
 const code=[e.code,e.type,doc?.code,doc?.type].find(x=>typeof x==='string'&&safeErrorCodes.has(x.toLowerCase()));
 const msg=[e.message,doc?.message,doc?.detail].filter(x=>typeof x==='string').join(' ').slice(0,4096);
 let reason='';
 if(/upstream provider rate limit|upstream.*rate limit/i.test(msg))reason='Лимит вышестоящего провайдера';
 else if(/no (?:available |eligible |compatible )?(?:endpoints?|channels?|providers?|routes?)|no provider(?:s)? available|no route(?:s)? (?:found|available)|no endpoints? found/i.test(msg))reason='Felo сообщает об отсутствии доступного маршрута';
 else if(/model.*(?:not found|does not exist|unknown|not available|unsupported)|unknown model/i.test(msg))reason='Felo сообщает, что модель не найдена или недоступна';
 else if(/(?:endpoint|path|route).*(?:not found|does not exist|unknown)|404 page not found/i.test(msg))reason='Felo сообщает, что endpoint/маршрут не найден';
 else if(/unsupported protocol|protocol.*not (?:supported|available)/i.test(msg))reason='Felo сообщает о несовместимом протоколе';
 else if(/insufficient (?:credits|balance|quota)|balance.*(?:zero|insufficient)/i.test(msg))reason='Felo сообщает о недостатке кредитов или квоты';
 else if(/rate limit|too many requests/i.test(msg))reason='Felo сообщает об ограничении частоты';
 return { ...(code?{upstream_code:code.toLowerCase()}:{}), ...(reason?{upstream_reason:reason}:{}), response_format:doc?'json':'unknown' };
}
function diagnosticSuffix(endpoint,body,d){
 return ' · '+(body?'POST ':'GET ')+endpoint+(d.upstream_code?' · '+d.upstream_code:'')+(d.upstream_reason?' · '+d.upstream_reason:'')+(d.response_format==='unknown'?' · Нет распознанного JSON-кода':'');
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
// Exact routes documented by Felo's model pages; catalog metadata wins when
// it explicitly rules out Messages. This is selection before the first request,
// not an error-driven fallback or retry.
const recommendedMessages=new Set([
 'flint-v1.0:free','flint-v1.1:free','xing4.0-29b-a4b:free',
 'ernie-5.5-flash-preview:free','lfm-3-1.7b:free','ling-3.2-flash:free',
 'dots-3-note-preview:free','inkling-2-small:free','toolcall:free'
]);
const explicitMessages=id=>recommendedMessages.has(id)||/^(?:nemotron-3(?:\.5)?-(?:ultra|lightning|super-vl)|intellect-4)(?:[-:]|$)/i.test(id);
function codingProtocol(id,kind,protocols,recommended){
 if(kind!=='chat'||/:batch$|(?:image|precise-edit|video|transcrib|tts)(?:[-:/]|$)/i.test(id))return null;
 const open=protocols.some(x=>/chat[_.:/-]?completions|^openai$/i.test(x)),messages=protocols.some(x=>/^(?:anthropic[_.:/-]?)?messages$/i.test(x));
 if(recommended==='messages'&&(!protocols.length||messages))return 'messages';
 if(recommended==='chat_completions'&&(!protocols.length||open))return 'chat';
 if(explicitMessages(id)&&(!protocols.length||messages))return 'messages';
 if(open||!protocols.length)return 'chat';
 return messages?'messages':null;
}
function toMessages(body,recall=()=>[]){
 const system=body.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n\n');
 const rows=[];
 const add=(role,blocks)=>{const last=rows.at(-1);if(last?.role===role)last.content.push(...blocks);else rows.push({role,content:blocks})};
 for(const m of body.messages){
  if(m.role==='system')continue;
  if(m.role==='tool'){add('user',[{type:'tool_result',tool_use_id:m.tool_call_id,content:m.content||''}]);continue}
  let blocks=m.role==='assistant'&&m.tool_calls?.length?recall(m):[];if(typeof m.content==='string'&&m.content)blocks.push({type:'text',text:m.content});
  for(const c of m.tool_calls||[]){let input;try{input=JSON.parse(c.function.arguments)}catch{throw Error('invalid tool history')};blocks.push({type:'tool_use',id:c.id,name:c.function.name,input})}
  if(!blocks.length)blocks=[{type:'text',text:' '}];add(m.role,blocks);
 }
 if(!rows.length||rows[0].role!=='user')throw Error('Messages requires user input');
 return {model:body.model,system,messages:rows,max_tokens:body.max_tokens,stream:false,...(body.tools?.length?{tools:body.tools.map(t=>({name:t.function.name,description:t.function.description,input_schema:t.function.parameters})),tool_choice:{type:'auto'}}:{})};
}
function fromMessages(doc){
 if(!Array.isArray(doc?.content))return null;
 const text=doc.content.filter(x=>x?.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n');
 const calls=doc.content.filter(x=>x?.type==='tool_use').map(x=>({id:x.id,type:'function',function:{name:x.name,arguments:JSON.stringify(x.input??{})}}));
 const finish=doc.stop_reason==='max_tokens'?'length':doc.stop_reason==='refusal'?'content_filter':calls.length?'tool_calls':'stop';
 const input=doc.usage?.input_tokens,output=doc.usage?.output_tokens;
 return {choices:[{message:{role:'assistant',content:text||null,...(calls.length?{tool_calls:calls}:{})},finish_reason:finish}],usage:{prompt_tokens:input,completion_tokens:output,total_tokens:Number.isFinite(input)&&Number.isFinite(output)?input+output:undefined}};
}

function catalog(data,key){
 if(!Array.isArray(data?.data))return null;
 const models=new Map();
 for(const row of data.data){
  if(!safeId(row?.id,key)||models.has(row.id))continue;
  const kind=knownKinds.has(row.model_kind)?row.model_kind:'unknown';
  const protocols=safeProtocols(row.supported_protocols).filter(x=>!x.includes(key));
  const protocol=codingProtocol(row.id,kind,protocols,row.recommended_protocol);models.set(row.id,{id:row.id,kind,chat_probe:!!protocol,agent_protocol:protocol,protocols});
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
 const thinkingCache=new Map();
 const thinkingKey=(body,m)=>createHash('sha256').update(JSON.stringify([body.model,body.messages.find(x=>x.role==='user')?.content,m.tool_calls])).digest('hex');
 const recall=(body,m)=>{const k=thinkingKey(body,m),entry=thinkingCache.get(k);return entry&&clock()-entry.at<=20*60*1000?entry.blocks.map(x=>({...x})):[]};
 function rememberThinking(body,doc,d){const m=d?.choices?.[0]?.message;if(!m?.tool_calls?.length)return;const blocks=(doc?.content||[]).filter(x=>x?.type==='thinking'&&typeof x.thinking==='string'&&typeof x.signature==='string'&&x.thinking.length<=30000&&x.signature.length<=30000&&noSecrets(x.thinking,key)&&noSecrets(x.signature,key)).slice(0,4).map(x=>({type:'thinking',thinking:x.thinking,signature:x.signature}));if(!blocks.length)return;while(thinkingCache.size>=64)thinkingCache.delete(thinkingCache.keys().next().value);thinkingCache.set(thinkingKey(body,m),{at:clock(),blocks})}
 const snapshot=()=>({live_enabled:enabled===true,key_status:feloKeyStatus(key),catalog_verified:catalogAt!==null,blocked:!!blocked,...blockMeta});
 async function call(path,body,signal,deadline=timeout,metrics=false){
  const endpoint=metrics?'/api/platform/model-catalog/metrics':'/api/v1'+path;
  if(enabled!==true)return problem(403,'Живой API Felo выключен до разрешённого подключения.','disabled');
  if(feloKeyStatus(key)!=='configured')return problem(401,'FELO_API_KEY не настроена или формат неверный.','key_format');
  if(blocked)return problem(403,'Felo отклонил доступ. Новые запросы остановлены; проверь разрешение у провайдера.','access_blocked',blockMeta);
  if(cooldown>clock())return problem(429,'Дождитесь окончания ограничения Felo.','rate_limited',{retry_after:Math.ceil((cooldown-clock())/1000)});
  if(busy)return problem(409,'Один запрос Felo уже выполняется.','busy');
  if(signal?.aborted)return problem(499,'Запрос отменён.','cancelled');
  busy=true;const ac=new AbortController();let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;ac.abort()},deadline);
  const abort=()=>ac.abort();signal?.addEventListener('abort',abort,{once:true});
  const start=clock();
  try{
   const r=await fetcher((metrics?ORIGIN:BASE)+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:ac.signal});
   if(r.status===403){
    let raw='';try{raw=await boundedText(r,16384)}catch{}
    const cf=isCloudflare1010(raw,r);let doc;try{doc=JSON.parse(raw)}catch{}
    blockMeta=responseMeta(r,key,doc);
    blocked=cf?'cloudflare_1010':'forbidden';models=[];catalogAt=null;
    return problem(403,cf?'Felo отклонил HTTP-клиент (Cloudflare 1010). Статус ключа неизвестен.':'Felo отклонил запрос. Причина и статус ключа не подтверждены.',blocked,blockMeta);
   }
   if(!r.ok){
    let doc;try{doc=JSON.parse(await boundedText(r,16384));if(!doc||typeof doc!=='object'||Array.isArray(doc))doc=null}catch{}
    const details=explainUpstream(doc),suffix=diagnosticSuffix(endpoint,body,details),meta={...responseMeta(r,key,doc),...details,upstream_status:r.status,endpoint};
    if(r.status===401||r.status===402){models=[];catalogAt=null;return problem(r.status,(r.status===401?'Felo отклонил аутентификацию. Проверь ключ.':'Felo сообщил о недостатке кредитов.')+suffix,r.status===401?'invalid_auth':'insufficient_credits',meta)}
    if(r.status===429){const seconds=retryAfter(r.headers.get('retry-after'),clock());cooldown=clock()+seconds*1000;return problem(429,'Достигнут лимит Felo. Повтор только вручную после паузы.'+suffix,'rate_limited',{retry_after:seconds,...meta})}
    return problem(r.status>=400&&r.status<500?r.status:r.status===504?504:502,'Felo вернул ошибку. Повтор автоматически не выполняется.'+suffix,'provider_error',meta);
   }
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
 // Historical upstream observations, read-only; no generation or auto-routing.
 async function metrics(model,signal){
  if(!safeId(model,key)||catalogAt===null||clock()-catalogAt>10*60*1000||!models.some(x=>x.id===model))return problem(400,'Сначала обнови каталог и выбери модель из него.','model_not_catalogued');
  const r=await call('/api/platform/model-catalog/metrics?model='+encodeURIComponent(model),null,signal,timeout,true);
  if(r.status!==200)return r;
  const rows=r.doc?.data?.channels;if(!Array.isArray(rows))return problem(502,'Felo вернул некорректные метрики.','metrics_schema');
  function metric(x,unit){
   if(!x||x.unit!==unit||!['p50','mean','mean_success_rate','available_minutes_ratio'].includes(x.statistic))return null;
   const value=Number.isFinite(x.value)&&x.value>=0&&(unit!=='percent'||x.value<=100)?x.value:null;
   return {value,unit,statistic:x.statistic,window_seconds:Number.isSafeInteger(x.window_seconds)&&x.window_seconds>0?x.window_seconds:null};
  }
  const channels=rows.slice(0,20).filter(x=>x&&safeId(x.code,key)).map(x=>({
   code:x.code,status:['available','partial','unavailable'].includes(x.status)?x.status:'unknown',
   fetched_at:typeof x.fetched_at==='string'&&/^\d{4}-\d\d-\d\dT/.test(x.fetched_at)&&Number.isFinite(Date.parse(x.fetched_at))?new Date(x.fetched_at).toISOString():null,
   latency:metric(x.latency,'ms'),throughput:metric(x.throughput,'tokens/s'),uptime:metric(x.uptime,'percent')
  }));
  return ok({provider:'felo',model,channels,...r.meta,notice:'Исторические метрики провайдера, не гарантия свободной мощности или доступности генерации.'});
 }
 async function probe(model,consent,signal){
  if(consent!==true)return problem(400,'Подтверди возможное списание кредита за один тест.','consent_required');
  if(!safeId(model,key)||catalogAt===null||clock()-catalogAt>10*60*1000||!models.some(x=>x.id===model&&x.chat_probe))return problem(400,'Сначала обнови каталог и выбери текстовую модель Chat Completions из него.','model_not_catalogued');
  const protocol=models.find(x=>x.id===model).agent_protocol;
  const body={model,messages:[{role:'user',content:'Reply with exactly OK.'}],max_tokens:256,stream:false};
  const r=await call(protocol==='messages'?'/messages':'/chat/completions',protocol==='messages'?body:{...body,max_tokens:16},signal);
  if(r.status!==200)return r;
  const doc=protocol==='messages'?fromMessages(r.doc):r.doc;
  const choice=doc?.choices?.[0],content=choice?.message?.content;
  if(typeof content!=='string'||!content.trim()||['length','content_filter'].includes(choice.finish_reason))return problem(502,'Модель не вернула полный текстовый ответ.','incomplete_reply');
  const usage=doc?.usage?.total_tokens;
  const preview=content.slice(0,1000);
  const response_text=noSecrets(preview,key)?preview:'[Ответ скрыт: возможный секрет]';
  return ok({provider:'felo',model,http_status:200,elapsed_ms:r.elapsed_ms,exact_ok:content.trim()==='OK',response_chars:content.length,response_text,...r.meta,total_tokens:Number.isSafeInteger(usage)&&usage>=0?usage:null});
 }
 async function completion(body,signal){
  const entry=models.find(m=>m.id===body?.model&&m.agent_protocol);
  if(!entry||catalogAt===null||clock()-catalogAt>30*60*1000)return {status:400,error:'Обнови каталог Felo и выбери доступную модель для кодинга.',provider:'felo'};
  const protocol=entry.agent_protocol;
  let payload;
  try{payload=protocol==='messages'?toMessages(body,m=>recall(body,m)):body}catch{return {status:400,error:'История не соответствует протоколу Messages.',provider:'felo'}}
  const r=await call(protocol==='messages'?'/messages':'/chat/completions',payload,signal,180000);
  if(r.status!==200)return {status:r.status,error:r.body.error,code:r.body.code,retryAfter:r.body.retry_after,provider:'felo',cf_ray:r.body.cf_ray,request_id:r.body.request_id};
  const d=protocol==='messages'?fromMessages(r.doc):r.doc;if(protocol==='messages')rememberThinking(body,r.doc,d);
  if(!d||!Array.isArray(d.choices))return {status:502,error:'Felo вернул некорректный ответ модели.',provider:'felo'};
  if(d.choices[0]?.finish_reason==='length')return {status:502,error:'Felo: лимит вывода, неполный ответ не принят.',code:'output_limit',usage:d.usage,provider:'felo'};
  if(d.choices[0]?.finish_reason==='content_filter')return {status:502,error:'Felo остановил генерацию.',provider:'felo'};
  return {status:200,data:d};
 }
 return {snapshot,list,metrics,probe,completion};
}
