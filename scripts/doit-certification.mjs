import { doitClient } from '../worker/doit-client.mjs';
const client = doitClient(process.env);
const [action, reference, rail = 'transfer'] = process.argv.slice(2);
if (action === 'methods') {
  const result = await client.methods();
  console.log(JSON.stringify(result,null,2));
} else if (action === 'create' || action === 'expire') {
  const body = {amount:200000,reference,rail,expires_in:action === 'expire' ? 60 : 3600};
  const first = await client.createPayment(body,reference);
  const second = await client.createPayment(body,reference);
  if (!first.id || first.id !== second.id) throw new Error('Idempotency failed');
  const read = await client.getPayment(first.id);
  if (read.id !== first.id || read.reference !== reference || read.amount !== body.amount) throw new Error('GET payment mismatch');
  console.log(JSON.stringify({id:read.id,reference:read.reference,status:read.status,amount:read.amount,total_amount:read.total_amount,expires_at:read.expires_at,idempotency:'PASS'},null,2));
} else { throw new Error('Use methods, create or expire with a FESPANG-SANDBOX-* reference'); }
