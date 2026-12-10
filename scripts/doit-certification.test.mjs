import test from 'node:test';
import assert from 'node:assert/strict';
import { handleDoitCertification } from '../worker/doit-certification.mjs';
const host='feature-fespang-doit-payment-verificat-mbpro-event-org--website.franky-11a.workers.dev';
const secret='fixture-only-certification-secret-32';
const env={DOIT_SANDBOX_HOST:host,DOIT_MODE:'sandbox',DOIT_ENABLED:'true',DOIT_API_KEY:'pb_test_fixture',DOIT_CERTIFICATION_KEY:secret};
const req=(action='create',token=secret,hostname=host)=>new Request('https://'+hostname+'/api/fespang/v1/payments/doit/certification?action='+action,{method:'POST',headers:{Authorization:'Bearer '+token}});
test('certification rejects unauthorized and production requests before provider calls',async()=>{
 const transport=()=>{throw Error('unexpected provider call')};
 assert.equal((await handleDoitCertification(req('create','wrong'),env,transport)).status,401);
 assert.equal((await handleDoitCertification(req(),{...env,DOIT_CERTIFICATION_KEY:undefined},transport)).status,401);
 assert.equal((await handleDoitCertification(req('create',secret,'mbpro-event.org'),env,transport)).status,404);
 assert.equal((await handleDoitCertification(req(),{...env,REGISTRATION_LIVE:'true'},transport)).status,404);
 assert.equal((await handleDoitCertification(req(),{...env,DOIT_API_KEY:'pb_live_fixture'},transport)).status,404);
});
test('certification checks create, repeated idempotency and GET',async()=>{
 const calls=[];
 const payment={id:'pay_fixture',reference:'FESPANG-SANDBOX-CREATE-TRANSFER-001',amount:200000,status:'pending'};
 const transport=async(url,options)=>{calls.push({url,options});return Response.json(payment)};
 const res=await handleDoitCertification(req(),env,transport);
 assert.equal(res.status,200);
 assert.equal((await res.json()).get,'PASS');
 assert.equal(calls.length,3);
 assert.equal(calls[0].options.headers['Idempotency-Key'],calls[1].options.headers['Idempotency-Key']);
 assert.equal(calls[2].options.method,'GET');
});
test('expiration uses 60 seconds and provider failure does not report success',async()=>{
 const calls=[];
 const transport=async(url,options)=>{calls.push(options);return new Response(null,{status:422})};
 const res=await handleDoitCertification(req('expire'),env,transport);
 assert.equal(JSON.parse(calls[0].body).expires_in,60);
 assert.equal(res.status,502);
 assert.deepEqual(await res.json(),{ok:false,stage:'create',provider_status:422});
});
