import { doitClient } from './doit-client.mjs';
const host='feature-fespang-doit-payment-verificat-mbpro-event-org--website.franky-11a.workers.dev';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
async function authorized(request, secret) {
  if (typeof secret!=='string'||secret.length<32) return false;
  const supplied=request.headers.get('Authorization')??'';
  if(supplied.length>512) return false;
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const expected=await crypto.subtle.sign('HMAC',key,enc.encode('Bearer '+secret));
  return crypto.subtle.verify('HMAC',key,expected,enc.encode(supplied));
}
export async function handleDoitCertification(request,env,transport=(...args)=>globalThis.fetch(...args)) {
  const url=new URL(request.url);
  if(url.hostname!==host||env.DOIT_SANDBOX_HOST!==host||env.REGISTRATION_LIVE==='true'||env.DOIT_MODE!=='sandbox'||env.DOIT_ENABLED!=='true'||!/^pb_test_\S+$/.test(env.DOIT_API_KEY??''))return json({error:'not-found'},404);
  if(request.method!=='POST')return json({error:'method-not-allowed'},405);
  if(!await authorized(request,env.DOIT_CERTIFICATION_KEY))return json({error:'unauthorized'},401);
  const action=url.searchParams.get('action');
  const rail=url.searchParams.get('rail')??'transfer';
  const attempt=url.searchParams.get('attempt')??'001';
  if(!['methods','create','expire'].includes(action)||!['transfer','qris'].includes(rail)||!/^00[1-3]$/.test(attempt))return json({error:'invalid-parameters'},400);
  let stage='methods';
  try {
    const client=doitClient(env,transport);
    if(action==='methods'){
      const methods=await client.methods();
      return json({ok:true,stage,methods});
    }
    const reference='FESPANG-SANDBOX-'+action.toUpperCase()+'-'+rail.toUpperCase()+'-'+attempt;
    const body={amount:200000,reference,rail,expires_in:action==='expire'?60:3600};
    stage='create';
    const first=await client.createPayment(body,reference);
    if(typeof first.id!=='string'||!first.id)throw Error('missing-payment-id');
    stage='idempotency';
    const second=await client.createPayment(body,reference);
    if(second.id!==first.id)throw Error('idempotency-mismatch');
    stage='get';
    const read=await client.getPayment(first.id);
    if(read.id!==first.id||read.reference!==reference||read.amount!==body.amount)throw Error('payment-mismatch');
    return json({ok:true,create:'PASS',idempotency:'PASS',get:'PASS',id:read.id,reference:read.reference,amount:read.amount,total_amount:read.total_amount,status:read.status,expires_at:read.expires_at});
  }catch(error){return json({ok:false,stage,provider_status:Number.isInteger(error.status)?error.status:null, ...(error.category ? {category:error.category}: {}), ...(error.detail ? {detail:error.detail}: {})},502);}
}
