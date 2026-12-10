import test from 'node:test';
import assert from 'node:assert/strict';
import {doitClient} from '../worker/doit-client.mjs';
const env={DOIT_MODE:'sandbox',DOIT_API_KEY:'pb_test_fixture'};
test('transport failures omit underlying potentially sensitive error text',async()=>{
 const client=doitClient(env,async()=>{throw new Error('sensitive fixture');});
 await assert.rejects(client.methods(),e=>e.category==='transport'&&e.message==='Doit transport failed'&&!e.cause);
});
test('timeout is classified',async()=>{
 const client=doitClient(env,async()=>{throw new DOMException('fixture','TimeoutError');});
 await assert.rejects(client.methods(),e=>e.category==='timeout');
});
test('non-JSON success response preserves HTTP status',async()=>{
 const client=doitClient(env,async()=>new Response('html',{status:200}));
 await assert.rejects(client.methods(),e=>e.category==='invalid-json'&&e.status===200);
});
