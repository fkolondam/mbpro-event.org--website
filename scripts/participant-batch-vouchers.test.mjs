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
 for(const f of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort())sqlite.exec(readFileSync(new URL(f,dir),'utf8'));
 const db={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {first:async()=>stmt.get(...args),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),all:async()=>({results:stmt.all(...args)})}},first:async()=>stmt.get(),run:async()=>({meta:{changes:Number(stmt.run().changes)}}),all:async()=>({results:stmt.all()})}}};
 return {sqlite,db};
}
function insert(sqlite,id,kind,number){
 return sqlite.prepare("INSERT INTO registrations(event,kind,id,nik_fingerprint,full_name,email,whatsapp,payload_json,document_key,status) VALUES('fespang-2026',?,?,?,?,?,?,?,?,'pending_review')").run(kind,id,id,'Synthetic',id+'@example.invalid','080000',JSON.stringify(number?{batchVoucherNumber:number}:{}),'synthetic');
}
const seed=sqlite=>sqlite.prepare("INSERT INTO participant_batch_vouchers(voucher_number) VALUES('FSP-V-P-A00001') RETURNING voucher_number,qr_token").get();
const payment=(sqlite,id)=>{
 sqlite.prepare("INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES(?,200000,?,?,?)").run(id,'proof-'+id,'token-'+id,'Synthetic');
 sqlite.prepare("UPDATE registration_payments SET status='paid',paid_at=CURRENT_TIMESTAMP WHERE registration_id=?").run(id);
};
test('migration allocates zero participant vouchers; invalid and cross-lane scans, one atomic claim, active only after paid, immutable existing QR',async()=>{
 const {sqlite,db}=setup();
 assert.equal(sqlite.prepare('SELECT count(*) n FROM participant_batch_vouchers').get().n,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM tenant_batch_vouchers').get().n,9999);
 insert(sqlite,'FSP-T-00001','tenant','FSP-V-T-A0001');payment(sqlite,'FSP-T-00001');
 const old=sqlite.prepare("SELECT * FROM registration_cards WHERE registration_id='FSP-T-00001'").get();
 const b=seed(sqlite);const url=batchVoucherQR(b.qr_token,origin);assert.equal(voucherScanCode(url,origin),b.qr_token);
 const invoke=u=>handleBatchVoucherPage(new Request(u),db);
 assert.equal((await invoke(origin+'/api/fespang/v1/registrations/voucher/batch?code=bad')).status,404);
 const page=await (await invoke(url)).text();assert.match(page,/Buka Registrasi Peserta/);
 const grant=new URL(page.match(/href="([^"]+)"/)[1].replaceAll('&amp;','&'),origin);
 const wrong=new URL(grant);wrong.pathname='/events/fespang-2026/registrasi/tenant/';assert.equal((await invoke(wrong)).status,409);
 const expired=new URL(grant);expired.searchParams.set('grant','1000000000.'+grant.searchParams.get('grant').split('.')[1]);assert.equal((await invoke(expired)).status,409);
 const linked=await invoke(grant);assert.equal(linked.status,303);const cookie=linked.headers.get('Set-Cookie').split(';')[0];
 const req=new Request(origin+'/api/fespang/v1/registrations',{headers:{Cookie:cookie}});
 const claim=await readBatchVoucherCookie(req,db,'peserta');assert.equal(claim.number,b.voucher_number);assert.equal(await readBatchVoucherCookie(req,db,'tenant'),undefined);
 assert.throws(()=>insert(sqlite,'FSP-T-00002','tenant',b.voucher_number),/voucher unavailable/);
 const outcomes=await Promise.allSettled(['FSP-P-00001','FSP-P-00002'].map(id=>Promise.resolve().then(()=>insert(sqlite,id,'peserta',b.voucher_number))));
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
 const id=sqlite.prepare('SELECT registration_id FROM participant_batch_vouchers').get().registration_id;
 assert.equal(sqlite.prepare('SELECT count(*) n FROM registration_cards WHERE registration_id=?').get(id).n,0);
 assert.match(await (await invoke(url)).text(),/belum diaktifkan/);assert.equal((await invoke(grant)).status,409);
 payment(sqlite,id);const c=sqlite.prepare('SELECT * FROM registration_cards WHERE registration_id=?').get(id);assert.equal(c.voucher_code,b.qr_token);assert.equal(c.event_date,'2026-12-27');assert.match(await (await invoke(url)).text(),/Nomor voucher valid\.<\/p>/);
 assert.throws(()=>sqlite.exec('UPDATE participant_batch_vouchers SET registration_id=NULL'),/already claimed/);
 sqlite.prepare("UPDATE registration_payments SET status='pending_payment_verification' WHERE registration_id=?").run(id);sqlite.prepare("UPDATE registration_payments SET status='paid' WHERE registration_id=?").run(id);
 assert.deepEqual(sqlite.prepare('SELECT * FROM registration_cards WHERE registration_id=?').get(id),c);
 assert.deepEqual(sqlite.prepare("SELECT * FROM registration_cards WHERE registration_id='FSP-T-00001'").get(),old);
});
test('participant reserved voucher N04 outbox uses real reserved number, no duplicate send, bounce classification',async()=>{
 const {sqlite,db}=setup();const b=seed(sqlite);const id='FSP-P-00001';insert(sqlite,id,'peserta',b.voucher_number);payment(sqlite,id);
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
