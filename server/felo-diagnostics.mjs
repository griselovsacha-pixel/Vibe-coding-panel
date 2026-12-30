// Felo configuration and protocol smoke-test. Deliberately offline.
// No generation, upstream request, or key value appears in this module's result.
const BASE='https://openapi.felo.ai/api/v1';
export function feloKeyStatus(raw){
 const key=typeof raw==='string'?raw:'';
 if(!key.trim())return 'missing';
 if(key!==key.trim()||!/^fk-[A-Za-z0-9_-]{8,200}$/.test(key)||key.startsWith('fk-admin-'))return 'invalid_format';
 return 'configured';
}
function catalogIds(doc){
 const rows=Array.isArray(doc)?doc:doc?.data??doc?.models;
 if(!Array.isArray(rows))return null;
 return rows.map(m=>m?.id).filter(x=>typeof x==='string'&&/^[A-Za-z0-9._:/-]{1,150}$/.test(x)&&!/^fk-|^sk-/i.test(x));
}
function sampleChat(model){
 return {path:BASE+'/chat/completions',body:{model,messages:[{role:'user',content:'Reply with exactly OK.'}],max_tokens:16,stream:false}};
}
function sampleOutput(doc){
 const text=doc?.choices?.[0]?.message?.content;return typeof text==='string'&&text.trim()==='OK';
}
function describeError(status,body=''){
 if(status===403&&/1010|browser_signature_banned/i.test(body))return 'access_blocked_1010';
 return ({401:'invalid_auth',402:'insufficient_credits',403:'forbidden',429:'rate_limited',504:'timeout'})[status]||'unexpected_response';
}
export function runFeloDiagnostics(raw){
 // All cases below are constants. They exercise the contract, not a live provider.
 const fixtureKey='fk-test-fixture-not-real';
 const chat=sampleChat('fixture-model');
 const checks=[
  ['ordinary_key_format',feloKeyStatus(fixtureKey)==='configured'],
  ['missing_key',feloKeyStatus('')==='missing'],
  ['reject_admin_key',feloKeyStatus('fk-admin-fixture-not-real')==='invalid_format'],
  ['reject_key_in_url',feloKeyStatus('https://example.test/'+fixtureKey)==='invalid_format'],
  ['catalog_schema',catalogIds({data:[{id:'fixture-model'}]})?.join(',')==='fixture-model'],
  ['invalid_catalog',catalogIds({notData:[]})===null],
  ['chat_request',chat.path===BASE+'/chat/completions'&&chat.body.max_tokens===16&&chat.body.stream===false],
  ['chat_response',sampleOutput({choices:[{message:{content:'OK'}}]})],
  ['auth_401',describeError(401)==='invalid_auth'],
  ['credits_402',describeError(402)==='insufficient_credits'],
  ['access_403',describeError(403)==='forbidden'],
  ['cloudflare_1010',describeError(403,'Cloudflare Error 1010')==='access_blocked_1010'],
  ['rate_429',describeError(429)==='rate_limited'],
  ['timeout_504',describeError(504)==='timeout'],
 ];
 return {provider:'felo',key_status:feloKeyStatus(raw),key_verified:false,live_enabled:false,offline:true,passed:checks.filter(x=>x[1]).length,total:checks.length,checks:checks.map(([name,ok])=>({name,ok}))};
}
