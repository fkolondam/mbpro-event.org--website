import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync,readdirSync } from 'node:fs';

const source = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('voucher hot paths never materialize inventory and use indexed lookups only for preprinted codes',()=>{
 const db=new DatabaseSync(':memory:');
 for(const path of readdirSync(new URL('../migrations/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())db.exec(source('migrations/'+path));
 assert.equal(db.prepare('SELECT count(*) n FROM tenant_batch_vouchers').get().n,9999);
 // Simulate a large historical inventory without allocating anything in live D1.
 db.exec("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10000) INSERT INTO participant_batch_vouchers(voucher_number) SELECT printf('FSP-V-P-A%05d',x) FROM n");
 const paths=['registration-sessions','notification-engine','registration-card-delivery','drive','index'];
 let checked=0;
 for(const file of paths){
  const text=source('worker/'+file+'.mjs');
  assert.doesNotMatch(text,/registration_batch_vouchers/);
  for(const match of text.matchAll(/\.prepare\(`([\s\S]*?)`\)/g)){
   const sql=match[1];
   if(!sql.includes("c.voucher_code GLOB 'FSP26-A-*'"))continue;
   const args=Array((sql.match(/\?/g)||[]).length).fill(null);
   const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(x=>x.detail).join('\n');
   assert.doesNotMatch(plan,/MATERIALIZE|SCAN (?:tenant_batch_vouchers|participant_batch_vouchers)/i, file+'\n'+plan);
   for(const table of ['tenant_batch_vouchers','participant_batch_vouchers'])assert.match(plan,new RegExp('SEARCH '+table+' USING INDEX'),file+'\n'+plan);
   checked++;
  }
 }
 assert.equal(checked,7);
 const sql=source('worker/registration-sessions.mjs').match(/const original = await env\.REGISTRATION_DB\.prepare\(`([\s\S]*?)`\)/)[1];
 db.exec("INSERT INTO registrations(event,kind,id,nik_fingerprint,full_name,email,whatsapp,payload_json,document_key,status) VALUES('fespang-2026','peserta','FSP-P-00001','synthetic','Synthetic','test@example.invalid','','{}','synthetic','pending_review'); INSERT INTO registration_sessions(registration_id,token_hash,transfer_json,expires_at) VALUES('FSP-P-00001','synthetic-token','{}',unixepoch()+3600)");
 const session=db.prepare(sql).get('synthetic-token',0,'peserta');
 assert.equal(session.id,'FSP-P-00001');assert.equal(session.voucher_number,null);
 db.exec("INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES('FSP-P-00001',200000,'synthetic','synthetic-token','Synthetic'); UPDATE registration_payments SET status='paid' WHERE registration_id='FSP-P-00001'");
 const paid=db.prepare(sql).get('synthetic-token',0,'peserta');
 assert.equal(paid.voucher_number,'FSP-V-P-00001');assert.match(paid.voucher_code,/^FSP26-V-/);
});
