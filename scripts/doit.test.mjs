import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {doitClient} from '../worker/doit-client.mjs';
import {handleDoitWebhook,verifyDoitSignature} from '../worker/doit-webhook.mjs';
const env = {DOIT_MODE:'sandbox',DOIT_API_KEY:'pb_test_fixture'};
test('client rejects live keys',()=>assert.throws(()=>doitClient({...env,DOIT_API_KEY:'pb_live_fixture'})));
test('create sends stable idempotency and BCA transfer fields',async()=>{
 const calls=[];
 const client=doitClient(env,async(url,opts)=>{calls.push({url,opts});return Response.json({id:'pay_fixture'});});
 const body={amount:200000,reference:'FESPANG-SANDBOX-001'};
 await client.createPayment(body,body.reference);await client.createPayment(body,body.reference);
 assert.equal(calls[0].url,'https://pay.doit.id/v1/payments');
 assert.equal(calls[0].opts.headers['Idempotency-Key'],calls[1].opts.headers['Idempotency-Key']);
 assert.equal(JSON.parse(calls[0].opts.body).va_bank,'bca');
 await client.getPayment('pay_fixture');assert.equal(calls[2].opts.method,'GET');
});
const secret='fixture-secret';
const raw=JSON.stringify({id:'evt_fixture',type:'payment.paid',data:{id:'pay_fixture',status:'paid'}});
const sign=(body)=>'t=123,v1='+createHmac('sha256',secret).update('123.'+body).digest('hex');
test('signature checks exact bytes and rejects malformed or forged headers',async()=>{
 const bytes=new TextEncoder().encode(raw);
 assert.equal(await verifyDoitSignature(bytes,sign(raw),secret),true);
 assert.equal(await verifyDoitSignature(bytes,sign(raw+' '),secret),false);
 assert.equal(await verifyDoitSignature(bytes,'t=123,v1=00',secret),false);
});
test('webhook duplicates acknowledged, forged signature rejected, storage failure retried',async()=>{
 const rows=new Map();
 const db={prepare(sql){return {bind(...args){return {async run(){if(!rows.has(args[0]))rows.set(args[0],args[5]);},async first(){return {body_hash:rows.get(args[0])};}}}}}};
 const cfg={...env,DOIT_ENABLED:'true',DOIT_SANDBOX_HOST:'sandbox.example.com',DOIT_WEBHOOK_SECRET:secret,DOIT_SANDBOX_DB:db};
 const req=(body=raw,signature=sign(body))=>new Request('https://sandbox.example.com/api/fespang/v1/payments/doit/webhook',{method:'POST',body,headers:{'PayBridge-Signature':signature}});
 assert.equal((await handleDoitWebhook(req(),cfg)).status,204);
 assert.equal((await handleDoitWebhook(req(),cfg)).status,204);
 assert.equal(rows.size,1);
 assert.equal((await handleDoitWebhook(req(raw,'invalid'),cfg)).status,401);
 assert.equal((await handleDoitWebhook(req(raw+' '),cfg)).status,409);
 assert.equal((await handleDoitWebhook(req(),{...cfg,DOIT_ENABLED:'false'})).status,404);
 assert.equal((await handleDoitWebhook(req(),{...cfg,DOIT_SANDBOX_DB:{prepare(){throw Error('offline');}}})).status,503);
});
