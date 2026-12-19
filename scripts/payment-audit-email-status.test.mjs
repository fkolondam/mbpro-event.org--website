import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {planEmailColumns,emailCells} from '../worker/email-sheet-status.mjs';
import {matchSent} from '../worker/lark-draft-gateway.mjs';
const dir=new URL('../migrations/',import.meta.url);
test('invalid pending proof archived, current payment removed, reupload succeeds preserving number and old draft',()=>{
 const db=new DatabaseSync(':memory:');for(const f of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort())db.exec(readFileSync(new URL(f,dir),'utf8'));
 db.exec(`INSERT INTO registrations(event,kind,id,nik_fingerprint,full_name,email,whatsapp,payload_json,document_key,status) VALUES('fespang-2026','tenant','FSP-T-00006','test','Test','test@example.invalid','0800','{}','test','pending_review');
 INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES('FSP-T-00006',200000,'old','old-token','TEST');
 INSERT INTO registration_notification_outbox(job_id,registration_id,registration_seq,notification_type,state,due_at,draft_id) VALUES('abc','FSP-T-00006',1,'N01','draft_ready',unixepoch(),'old-draft');
 INSERT INTO registration_payment_proof_audit(registration_id,proof_key,amount_idr,previous_status,reason) VALUES('FSP-T-00006','old',200000,'pending_payment_verification','not-a-transfer');`);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM registration_payments').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM registration_payment_proof_audit').get().n,1);
 assert.equal(db.prepare('SELECT reason FROM registration_notification_outbox').get().reason,'invalid-proof-replace');
 assert.equal(db.prepare('SELECT draft_id FROM registration_notification_outbox').get().draft_id,'old-draft');
 db.exec("INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES('FSP-T-00006',200000,'new','old-token','TEST')");
 assert.equal(db.prepare('SELECT proof_key FROM registration_payments').get().proof_key,'new');
 db.exec("UPDATE registration_payments SET status='paid' WHERE registration_id='FSP-T-00006'");
 assert.throws(()=>db.exec("INSERT INTO registration_payment_proof_audit(registration_id,proof_key,amount_idr,previous_status,reason) VALUES('FSP-T-00006','new',200000,'paid','not-a-transfer')"));
});
test('safe status columns after WA without shifting core or overwriting existing data',()=>{
 const h=Array(16).fill('x');h[11]='Nomor Pendaftaran';h.push('Status WA','Other notes');
 let p=planEmailColumns([h],'tenant');assert.equal(p.status,17);assert.equal(p.insert,true);
 h.splice(17,0,'Status Email','Validitas Email');assert.equal(planEmailColumns([h],'tenant').existing,true);
 const h2=Array(16).fill('x');h2[11]='Nomor Pendaftaran';h2[3]='Status WA';p=planEmailColumns([h2],'tenant');assert.equal(p.status,16);assert.ok(p.waiver);
 assert.throws(()=>planEmailColumns([Array(20).fill('x')],'tenant'));
});
test('email status never counts drafts; preserves manual progress and confirmed bounce',()=>{
 assert.equal(emailCells({email:'x@y.z',sent_count:0},null,null).status,'Email terkirim 0/4');
 assert.equal(emailCells({email:'x@y.z',sent_count:2},'Email terkirim 1/4',null).status,'Email terkirim 2/4');
 assert.equal(emailCells({email:'x@y.z',sent_count:0},'Email terkirim 3/4','Gagal terkirim (bounce)').validity,'Gagal terkirim (bounce)');
 assert.deepEqual(emailCells({email:'',sent_count:0},'Email terkirim 1/4','Tidak ada alamat'),{status:'Email terkirim 0/4',validity:'Email tidak diisi/tidak valid'});
 assert.equal(emailCells({email:'bad',sent_count:0},null,'Format tidak valid').validity,'Email tidak diisi/tidak valid');
 assert.equal(emailCells({email:'x@y.z',sent_count:0},null,'Email tidak diisi/tidak valid').validity,'Belum diuji');
});
test('only positive Sent metadata matches correct recipient and time',()=>{
 const job={jobId:'a'.repeat(32),to:'x@y.z',subject:'Test',after:'2026-12-19T00:00:00Z',allowSubjectMatch:true};
 const m={message_id:'abc',message_state:2,internal_date:String(Date.parse('2026-12-19T01:00:00Z')),to:[{mail_address:'x@y.z'}],subject:'Test'};
 assert.equal(matchSent([m], [job]).length,1);
 assert.equal(matchSent([{...m,message_state:3},{...m,to:[{mail_address:'other@y.z'}]}],[job]).length,0);
});
test('paid proof replacement keeps settlement and only queues a new payment attachment',()=>{
 const db=new DatabaseSync(':memory:');for(const f of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort())db.exec(readFileSync(new URL(f,dir),'utf8'));
 db.exec(`INSERT INTO registrations(event,kind,id,nik_fingerprint,full_name,email,whatsapp,payload_json,document_key,status) VALUES('fespang-2026','tenant','FSP-T-00999','test','Test','test@example.invalid','0800','{}','test','pending_review');
 INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,status,paid_at) VALUES('FSP-T-00999',200000,'old','token','paid','2026-12-13');
 INSERT INTO registration_drive_exports(registration_id,attachment_type,object_key,drive_file_id,folder_id,exported_at) VALUES('FSP-T-00999','payment','old','old-drive','folder','2026-12-13');`);
 assert.throws(()=>db.exec("INSERT INTO registration_paid_proof_replacements(registration_id,old_key,new_key,old_drive_id,old_folder_id) VALUES('FSP-T-00999','old','new','wrong','folder')"));
 db.exec("INSERT INTO registration_paid_proof_replacements(registration_id,old_key,new_key,old_drive_id,old_folder_id) VALUES('FSP-T-00999','old','new','old-drive','folder')");
 const p=db.prepare('SELECT * FROM registration_payments').get();
 assert.equal(p.status,'paid');assert.equal(p.paid_at,'2026-12-13');assert.equal(p.amount_idr,200000);assert.equal(p.proof_key,'new');
 const d=db.prepare('SELECT * FROM registration_drive_exports').get();assert.equal(d.object_key,'new');assert.equal(d.drive_file_id,null);assert.equal(d.exported_at,null);
});
