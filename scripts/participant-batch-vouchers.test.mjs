import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync,readFileSync } from 'node:fs';
import { batchVoucherQR, voucherScanCode, handleBatchVoucherPage, readBatchVoucherCookie } from '../worker/tenant-batch-vouchers.mjs';
import { runNotificationDrafts,runAutomaticEmailSend } from '../worker/notification-engine.mjs';
import { emailCells } from '../worker/email-sheet-status.mjs';
const dir=new URL('../migrations/',import.meta.url);
const origin='https://mbpro-event.org';
function setup(){
 const sqlite=new DatabaseSync(':memory:');
 for(const f of readdirSync(dir).filter(x=>x.endsWith('.sql') && !x.startsWith('0023_')).sort())sqlite.exec(readFileSync(new URL(f,dir),'utf8'));
 const db={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {first:async()=>stmt.get(...args),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),all:async()=>({results:stmt.all(...args)})}},first:async()=>stmt.get(),run:async()=>({meta:{changes:Number(stmt.run().changes)}}),all:async()=>({results:stmt.all()})}}};
 return {sqlite,db};
}
function insert(sqlite,id,kind,number){
 return sqlite.prepare("INSERT INTO registrations(event,kind,id,nik_fingerprint,full_name,email,whatsapp,payload_json,document_key,status) VALUES('fespang-2026',?,?,?,?,?,?,?,?,'pending_review')").run(kind,id,id,'Synthetic',id+'@example.invalid','080000',JSON.stringify(number?{batchVoucherNumber:number}:{}),'synthetic');
}
const migrate=sqlite=>sqlite.exec(readFileSync(new URL('0023_isolate_tenant_batch_vouchers.sql',dir),'utf8'));
const seed=sqlite=>sqlite.prepare("INSERT INTO participant_batch_vouchers(voucher_number) VALUES('FSP-V-P-A00001') RETURNING voucher_number,qr_token").get();
const payment=(sqlite,id)=>{
 sqlite.prepare("INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES(?,200000,?,?,?)").run(id,'proof-'+id,'token-'+id,'Synthetic');
 sqlite.prepare("UPDATE registration_payments SET status='paid',paid_at=CURRENT_TIMESTAMP WHERE registration_id=?").run(id);
};
test('participant batch disabled; historical issued QR remains verifiable and tenant special case unchanged',async()=>{
 const {sqlite,db}=setup();
 assert.equal(sqlite.prepare('SELECT count(*) n FROM participant_batch_vouchers').get().n,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM tenant_batch_vouchers').get().n,9999);
 const b=seed(sqlite);const url=batchVoucherQR(b.qr_token,origin);
 assert.equal(voucherScanCode(url,origin),b.qr_token);
 const invoke=u=>handleBatchVoucherPage(new Request(u),db);
 assert.equal((await invoke(url)).status,404);
 assert.equal((await invoke(origin+'/events/fespang-2026/registrasi/peserta/?source=voucher-valid-inactive')).status,409);
 const req=new Request(origin+'/api/fespang/v1/registrations',{headers:{Cookie:'fespang_participant_voucher=FSP-V-P-A00001:invalid'}});
 assert.equal(await readBatchVoucherCookie(req,db,'peserta'),undefined);
 // Existing claim from pre-hotfix schema is only a backwards-compatibility fixture.
 insert(sqlite,'FSP-P-00001','peserta',b.voucher_number);migrate(sqlite);payment(sqlite,'FSP-P-00001');
 assert.throws(()=>insert(sqlite,'FSP-P-00003','peserta',b.voucher_number),/participant preprinted vouchers disabled/);
 const old=sqlite.prepare("SELECT * FROM registration_cards WHERE registration_id='FSP-P-00001'").get();
 assert.equal(old.voucher_code,b.qr_token);
 assert.match(await (await invoke(url)).text(),/Nomor voucher valid\.<\/p>/);
 insert(sqlite,'FSP-P-00002','peserta');payment(sqlite,'FSP-P-00002');
 assert.match(sqlite.prepare("SELECT voucher_code FROM registration_cards WHERE registration_id='FSP-P-00002'").get().voucher_code,/^FSP26-V-/);
 insert(sqlite,'FSP-T-00001','tenant','FSP-V-T-A0001');payment(sqlite,'FSP-T-00001');
 const t=sqlite.prepare("SELECT qr_token FROM tenant_batch_vouchers WHERE voucher_number='FSP-V-T-A0001'").get();
 assert.match(await (await invoke(batchVoucherQR(t.qr_token,origin))).text(),/Nomor voucher valid\.<\/p>/);
 assert.deepEqual(sqlite.prepare("SELECT * FROM registration_cards WHERE registration_id='FSP-P-00001'").get(),old);
});
test('historical participant reserved voucher N04 outbox uses real reserved number, no duplicate send, bounce classification',async()=>{
 const {sqlite,db}=setup();const b=seed(sqlite);const id='FSP-P-00001';insert(sqlite,id,'peserta',b.voucher_number);migrate(sqlite);payment(sqlite,id);
 sqlite.exec("UPDATE registration_payments SET paid_at=datetime('now','-4 hours'); UPDATE registration_cards SET issued_at=datetime('now','-4 hours')");
 const jobs=[];const sent=[];
 const env={REGISTRATION_DB:db,REGISTRATION_LIVE:'true',NOTIFICATION_MODE:'lark-auto',NOTIFICATION_BACKFILL:'all',REGISTRATION_RECOVERY_ENABLED:'true',NOTIFICATION_ACTIVATED_AT:new Date(Date.now()-7200000).toISOString(),REGISTRATION_RECOVERY_EXPIRES_AT:new Date(Date.now()+86400000).toISOString(),NOTIFICATION_DAILY_LIMIT:'20',LARK_DRAFTS:{async createDraft(job){jobs.push(job);return {draftId:'draft-'+job.jobId}},async sendCapability(){return {available:true,enabled:true}},async sendDraft(job){sent.push(job);return {state:'sent',messageId:'message-'+job.jobId,sentAt:new Date().toISOString()}}}};
 const png=new Uint8Array([137,80,78,71,13,10,26,10]);let rendered;
 const render=async(_env,record,voucher)=>{if(voucher)rendered=record;return png;};
 await runNotificationDrafts(env,render);await runNotificationDrafts(env,render);
 assert.equal(jobs.length,1);assert.equal(jobs[0].type,'N04');assert.equal(rendered.voucher_number,b.voucher_number);assert.equal(rendered.voucher_code,b.qr_token);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM registration_notification_outbox').get().n,1);
 await runAutomaticEmailSend(env);await runAutomaticEmailSend(env);assert.equal(sent.length,1);assert.equal(sent[0].type,'N04');assert.equal(sqlite.prepare('SELECT count(*) n FROM registration_email_receipts').get().n,1);
 assert.equal(emailCells({email:'test@example.invalid',sent_stage:4,delivery_state:'bounce'}).validity,'Gagal terkirim (bounce)');
});
