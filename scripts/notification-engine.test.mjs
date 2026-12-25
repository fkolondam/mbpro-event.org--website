import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync,readFileSync } from 'node:fs';
import { activationCutoff,draftMode,discoverNotifications,processNotification,runNotificationDrafts,runAutomaticEmailSend } from '../worker/notification-engine.mjs';
import { makeNotificationMime } from '../worker/lark-draft-mime.mjs';
import { createLarkDraft, sendLarkDraft } from '../worker/lark-draft-gateway.mjs';
import { notificationTemplate } from '../worker/notification-templates.mjs';
const png=Uint8Array.from([137,80,78,71,13,10,26,10,0]);
const dir=new URL('../migrations/',import.meta.url);
const d1=sqlite=>({prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {first:async()=>stmt.get(...args),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),all:async()=>({results:stmt.all(...args)})}},first:async()=>stmt.get(),run:async()=>({meta:{changes:Number(stmt.run().changes)}}),all:async()=>({results:stmt.all()})}}});
function setup(){
 const sqlite=new DatabaseSync(':memory:');
 for(const f of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort())sqlite.exec(readFileSync(new URL(f,dir),'utf8'));
 const jobs=[];
 const env={REGISTRATION_DB:d1(sqlite),REGISTRATION_LIVE:'true',NOTIFICATION_MODE:'lark-draft',REGISTRATION_RECOVERY_ENABLED:'true',NOTIFICATION_ACTIVATED_AT:new Date(Date.now()-7200000).toISOString(),REGISTRATION_RECOVERY_EXPIRES_AT:new Date(Date.now()+86400000).toISOString(),NOTIFICATION_DAILY_LIMIT:'20',LARK_DRAFTS:{async createDraft(job){jobs.push(job);return {draftId:'draft-'+job.jobId}}}};
 return {sqlite,env,jobs};
}
const render=async()=>png;
function add(sqlite,id,createdAt,kind='peserta',payload='{}',session=true){
 sqlite.prepare("INSERT INTO registrations(event,kind,id,nik_fingerprint,full_name,email,whatsapp,payload_json,document_key,status,created_at) VALUES('fespang-2026',?,?,?,?,?,?,?,?,?,?)").run(kind,id,'nik-'+id,'Peserta Uji',id.toLowerCase()+'@example.invalid','080000',payload,'dummy','pending_review',createdAt);
 if(session)sqlite.prepare('INSERT INTO registration_sessions(registration_id,token_hash,transfer_json,expires_at) VALUES(?,?,?,unixepoch()+86400)').run(id,'hash-'+id,JSON.stringify({amount:200000,bank:'BCA',account:'0000000000',holder:'UJI',simulation:false}));
}
function pay(sqlite,id){
 sqlite.prepare("INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES(?,200000,?,?,?)").run(id,'proof-'+id,'proofhash-'+id,'UJI');
 sqlite.prepare("UPDATE registration_payments SET status='paid',paid_at=CURRENT_TIMESTAMP WHERE registration_id=?").run(id);
}
const rows=db=>db.prepare("SELECT registration_id,notification_type,state,draft_id,reason FROM registration_notification_outbox ORDER BY registration_id,notification_type").all();
test('all migrations: activation cutoff, disabled gate, no invented history and no duplicate jobs',async()=>{
 const {sqlite,env,jobs}=setup();
 add(sqlite,'FSP-P-00001',new Date(Date.now()-10800000).toISOString());pay(sqlite,'FSP-P-00001');
 add(sqlite,'FSP-P-00002',new Date(Date.now()-30000).toISOString());
 assert.ok(activationCutoff(env));assert.ok(draftMode(env));assert.equal(draftMode({...env,NOTIFICATION_MODE:'off'}),false);
 await runNotificationDrafts({...env,NOTIFICATION_MODE:'off'},render);assert.equal(rows(sqlite).length,0);
 await discoverNotifications(env);await discoverNotifications(env);
 assert.deepEqual(rows(sqlite).map(r=>[r.registration_id,r.notification_type]),[['FSP-P-00002','N01']]);
 await runNotificationDrafts(env,render);await runNotificationDrafts(env,render);
 assert.equal(jobs.length,1);assert.equal(jobs[0].mail.to,'fsp-p-00002@example.invalid');assert.equal(rows(sqlite)[0].state,'draft_ready');
 const token=jobs[0].mail.text.match(/resume#([a-f0-9]{64})/)?.[1];assert.ok(token);assert.notEqual(sqlite.prepare('SELECT token_hash FROM registration_recovery_tokens').get().token_hash,token);
});
test('N02 only after 1h and N01 draft; stale unpaid drafts flagged; N03 then N04 preserve tenant batch voucher',async()=>{
 const {sqlite,env,jobs}=setup();
 add(sqlite,'FSP-T-0099',new Date(Date.now()-3700000).toISOString(),'tenant',JSON.stringify({batchVoucherNumber:'FSP-V-T-A0009'}));
 await runNotificationDrafts(env,render);
 sqlite.exec("UPDATE registration_notification_outbox SET draft_created_at=datetime('now','-1 hour') WHERE notification_type='N01'");
 await runNotificationDrafts(env,render);
 assert.deepEqual(jobs.map(j=>j.type),['N01','N02']);
 pay(sqlite,'FSP-T-0099');
 await runNotificationDrafts(env,render);
 sqlite.exec("UPDATE registration_notification_outbox SET due_at=unixepoch() WHERE state='pending'");
 await runNotificationDrafts(env,render);
 assert.deepEqual(jobs.map(j=>j.type),['N01','N02','N03','N04']);
 const card=sqlite.prepare("SELECT event_date,voucher_code FROM registration_cards WHERE registration_id='FSP-T-0099'").get();
 assert.equal(card.event_date,'2026-12-27');assert.match(card.voucher_code,/^FSP26-A-/);
 const final=jobs.at(-1);
 assert.deepEqual(final.mail.attachments.map(x=>x.filename),['Kartu-FSP-T-0099.png','Voucher-FSP-V-T-A0009.png']);
 assert.ok(final.mail.html.includes('FSP-V-T-A0009'));
 assert.ok(rows(sqlite).filter(r=>['N01','N02'].includes(r.notification_type)).every(r=>r.state==='review'));
 assert.ok(rows(sqlite).filter(r=>['N03','N04'].includes(r.notification_type)).every(r=>r.state==='draft_ready'));
});
test('ambiguous call is never retried; paid manual registrations without sessions get N03 and N04',async()=>{
 const {sqlite,env}=setup();add(sqlite,'FSP-P-00003',new Date(Date.now()-30000).toISOString(),'peserta','{}',false);pay(sqlite,'FSP-P-00003');
 let calls=0;env.LARK_DRAFTS={async createDraft(){calls++;throw Error('network')}};await runNotificationDrafts(env,render);
 sqlite.exec("UPDATE registration_notification_outbox SET due_at=unixepoch() WHERE state='pending'");
 await runNotificationDrafts(env,render);
 assert.equal(calls,1);assert.equal(rows(sqlite).find(r=>r.notification_type==='N03').state,'review');
 assert.equal(rows(sqlite).find(r=>r.notification_type==='N04').state,'pending');
});
test('gateway generates native MIME, enforces single recipient and deduplicates provider calls',async()=>{
 const sqlite=new DatabaseSync(':memory:');sqlite.exec(readFileSync(new URL('../worker/lark-gateway/schema.sql',import.meta.url),'utf8'));
 const env={LARK_DRAFT_GATEWAY_ENABLED:'true',LARK_POC_DB:d1(sqlite)};
 const job={jobId:'a'.repeat(32),type:'N04',mail:notificationTemplate('N04',{full_name:'Test',registration_id:'FSP-P-00001',voucher_number:'FSP-V-P-00001',email:'test@example.invalid'})};
 job.mail.attachments=[{filename:'Kartu-FSP-P-00001.png',content:png},{filename:'Voucher-FSP-V-P-00001.png',content:png}];
 const mime=Buffer.from(makeNotificationMime(job),'base64url').toString();
 assert.match(mime,/From: Informasi FESPANG <info-fespang@mbpro-event.org>/);assert.match(mime,/multipart\/mixed/);assert.match(mime,/Voucher-FSP-V-P-00001.png/);
 assert.throws(()=>makeNotificationMime({...job,mail:{...job.mail,to:'a@example.invalid,b@example.invalid'}}));
 let count=0;const authorize=async()=>({t:{access_token:'fixture'}});
 const provider=async(url,options)=>{assert.equal(url,'https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts');assert.equal(options.method,'POST');count++;return Response.json({code:0,data:{draft:{id:'draft'}}});};
 await assert.rejects(createLarkDraft({...env,LARK_DRAFT_GATEWAY_ENABLED:'false'},job,authorize,provider));
 assert.deepEqual(await createLarkDraft(env,job,authorize,provider),{draftId:'draft'});
 assert.deepEqual(await createLarkDraft(env,job,authorize,provider),{draftId:'draft'});assert.equal(count,1);
});
test('historical backfill uses latest state including proof received, once per status',async()=>{
 const {sqlite,env,jobs}=setup();env.NOTIFICATION_BACKFILL='all';
 const old=new Date(Date.now()-86400000).toISOString();
 add(sqlite,'FSP-T-00001',old,'tenant');add(sqlite,'FSP-T-00002',old,'tenant');
 sqlite.prepare("INSERT INTO registration_payments(registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder) VALUES(?,200000,?,?,?)").run('FSP-T-00002','proof','proofhash','UJI');
 add(sqlite,'FSP-T-00003',old,'tenant');pay(sqlite,'FSP-T-00003');
 await runNotificationDrafts(env,render);sqlite.exec("UPDATE registration_notification_outbox SET due_at=unixepoch() WHERE state='pending'");await runNotificationDrafts(env,render);await runNotificationDrafts(env,render);
 assert.equal(jobs.length,4);
 const pending=jobs.find(j=>j.mail.to==='fsp-t-00002@example.invalid');
 assert.equal(pending.type,'N01');assert.match(pending.mail.text,/Menunggu verifikasi pembayaran/);assert.doesNotMatch(pending.mail.text,/Nomor rekening|resume#/);
 assert.equal(rows(sqlite).find(r=>r.registration_id==='FSP-T-00002').state,'draft_ready');
 assert.deepEqual(jobs.filter(j=>j.mail.to==='fsp-t-00003@example.invalid').map(j=>j.type),['N03','N04']);
});
test('date correction retains identifiers, Drive file IDs, previous mail and unaffected documents',()=>{
 const db=new DatabaseSync(':memory:');
 for(const f of readdirSync(dir).filter(x=>x.endsWith('.sql')&&!x.startsWith('0017')&&!x.startsWith('0018')).sort())db.exec(readFileSync(new URL(f,dir),'utf8'));
 add(db,'FSP-T-00007',new Date().toISOString(),'tenant');pay(db,'FSP-T-00007');
 db.exec("UPDATE registration_cards SET event_date='2026-12-20',mail_message_id='old-mail' WHERE registration_id='FSP-T-00007'");
 db.exec("INSERT INTO registration_drive_exports(registration_id,attachment_type,object_key,drive_file_id,exported_at) VALUES ('FSP-T-00007','card','card','drive-card',CURRENT_TIMESTAMP),('FSP-T-00007','voucher','voucher','drive-voucher',CURRENT_TIMESTAMP)");
 const before=db.prepare('SELECT * FROM registration_cards').get();
 db.exec(readFileSync(new URL('0017_reissue_event_date.sql',dir),'utf8'));
 const after=db.prepare('SELECT * FROM registration_cards').get();assert.deepEqual({...after},{...before,event_date:'2026-12-27'});
 assert.deepEqual(db.prepare("SELECT drive_file_id,exported_at FROM registration_drive_exports WHERE attachment_type IN ('card','voucher') ORDER BY attachment_type").all().map(r=>[r.drive_file_id,r.exported_at]),[['drive-card',null],['drive-voucher',null]]);
 assert.equal(db.prepare('SELECT count(*) AS n FROM registration_date_reissues').get().n,1);
});
test('automatic mode sends only one eligible draft; actual receipt unlocks reminder and N04',async()=>{
 const {sqlite,env}=setup();
 env.NOTIFICATION_MODE='lark-auto';
 add(sqlite,'FSP-P-01001',new Date(Date.now()-20000).toISOString());
 add(sqlite,'FSP-P-01002',new Date(Date.now()-20000).toISOString());pay(sqlite,'FSP-P-01002');
 const sent=[];env.LARK_DRAFTS.sendCapability=async()=>({available:true,enabled:true});
 env.LARK_DRAFTS.sendDraft=async job=>{sent.push(job);return {state:'sent',messageId:'msg-'+job.jobId,sentAt:new Date().toISOString()}};
 await runNotificationDrafts(env,render);await runAutomaticEmailSend(env);await runAutomaticEmailSend(env);
 assert.equal(sent.length,1);assert.equal(sent[0].type,'N01');assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM registration_email_receipts').get().n,1);
 await discoverNotifications(env);assert.equal(rows(sqlite).some(x=>x.notification_type==='N02'),false);
 sqlite.exec("UPDATE registration_auto_send_jobs SET attempted_at=datetime('now','-2 minutes')");
 await runNotificationDrafts(env,render);await runAutomaticEmailSend(env);assert.equal(sent.at(-1).type,'N03');
 sqlite.exec("UPDATE registration_auto_send_jobs SET attempted_at=datetime('now','-2 minutes')");
 await runAutomaticEmailSend(env);assert.equal(sent.length,2);
 sqlite.exec("UPDATE registration_email_receipts SET sent_at=datetime('now','-2 minutes') WHERE job_id=(SELECT job_id FROM registration_notification_outbox WHERE notification_type='N03')");
 sqlite.exec("UPDATE registration_notification_outbox SET due_at=unixepoch() WHERE state='pending'");
 await runNotificationDrafts(env,render);await runAutomaticEmailSend(env);assert.equal(sent.at(-1).type,'N04');
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM registration_email_receipts').get().n,3);
});
test('gateway send requires permission and confirmation, validates draft, never repeats ambiguous sends',async()=>{
 const sqlite=new DatabaseSync(':memory:');for(const name of ['schema.sql','auto-send-schema.sql'])sqlite.exec(readFileSync(new URL('../worker/lark-gateway/'+name,import.meta.url),'utf8'));
 const env={LARK_AUTO_SEND_ENABLED:'true',LARK_POC_DB:d1(sqlite)};
 const job={jobId:'b'.repeat(32),draftId:'draft',to:'test@example.invalid',type:'N01',subject:'Pendaftaran FESPANG 2026 berhasil — FSP-P-01001',attachments:[]};
 sqlite.prepare("INSERT INTO registration_lark_draft_jobs VALUES(?,'draft_ready',?)").run(job.jobId,job.draftId);
 let count=0;const scope='mail:user_mailbox.message:send mail:user_mailbox.message.address:read mail:user_mailbox.message.subject:read mail:user_mailbox.message.body:read';
 const authorize=async()=>({t:{access_token:'fixture',scope}});
 const provider=async(url,opts)=>{if(url.endsWith('/send')){count++;return Response.json({code:0,data:{message_id:'provider-id'}})}
 return Response.json({code:0,data:{draft:{id:'draft',message:{to:[{mail_address:job.to}],subject:job.subject}}}});};
 assert.equal((await sendLarkDraft({...env,LARK_AUTO_SEND_ENABLED:'false'},job,authorize,provider)).state,'unavailable');
 assert.equal((await sendLarkDraft(env,job,async()=>({t:{scope:''}}),provider)).state,'unavailable');
 assert.equal((await sendLarkDraft(env,{...job,to:'other@example.invalid'},authorize,provider)).state,'review');
 const receipt=await sendLarkDraft(env,job,authorize,provider);assert.equal(receipt.messageId,'provider-id');assert.equal((await sendLarkDraft(env,job,authorize,provider)).messageId,'provider-id');assert.equal(count,1);
 const second={...job,jobId:'c'.repeat(32),draftId:'draft2'};
 sqlite.prepare("INSERT INTO registration_lark_draft_jobs VALUES(?,'draft_ready',?)").run(second.jobId,second.draftId);
 const blocked=async(url)=>url.endsWith('/send')?(count++,Response.json({code:0,data:{automation_send_disable_reason:'blocked'}})):Response.json({code:0,data:{draft:{id:'draft2',message:{to:[{mail_address:second.to}],subject:second.subject}}}});
 assert.equal((await sendLarkDraft(env,second,authorize,blocked)).state,'review');assert.equal((await sendLarkDraft(env,second,authorize,blocked)).state,'review');assert.equal(count,2);
});
test('historical complete registration sends N04 directly without fake N03',async()=>{
 const {sqlite,env,jobs}=setup();
 env.NOTIFICATION_BACKFILL='all';
 add(sqlite,'FSP-P-00088',new Date(Date.now()-10800000).toISOString());pay(sqlite,'FSP-P-00088');
 sqlite.exec("UPDATE registration_payments SET paid_at=datetime('now','-4 hours'); UPDATE registration_cards SET issued_at=datetime('now','-4 hours')");
 await runNotificationDrafts(env,render);
 assert.deepEqual(rows(sqlite).map(x=>x.notification_type),['N04']);
 assert.equal(jobs.length,1);assert.equal(jobs[0].type,'N04');
 env.NOTIFICATION_MODE='lark-auto';env.LARK_DRAFTS.sendCapability=async()=>({available:true,enabled:true});
 env.LARK_DRAFTS.sendDraft=async()=>({state:'sent',messageId:'direct-n04',sentAt:new Date().toISOString()});
 await runAutomaticEmailSend(env);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM registration_email_receipts').get().n,1);
});

test('late historical correction cancels only unsent, unclaimed N03 on the next tick',async()=>{
 const {sqlite,env}=setup();
 env.NOTIFICATION_BACKFILL='all';
 for(const id of ['FSP-T-00001','FSP-T-00002','FSP-T-00003']){
  add(sqlite,id,new Date().toISOString(),'tenant','{}',false);
  pay(sqlite,id);
 }
 await discoverNotifications(env);
 assert.equal(rows(sqlite).length,6);
 sqlite.exec(`
  UPDATE registration_notification_outbox SET state='draft_ready' WHERE notification_type='N03';
  INSERT INTO registration_email_receipts(job_id,sent_at,provider_message_id)
   SELECT job_id,CURRENT_TIMESTAMP,'already-sent' FROM registration_notification_outbox
   WHERE registration_id='FSP-T-00002' AND notification_type='N03';
  INSERT INTO registration_auto_send_jobs(job_id,state)
   SELECT job_id,'attempting' FROM registration_notification_outbox
   WHERE registration_id='FSP-T-00003' AND notification_type='N03';
  UPDATE registration_payments SET paid_at=datetime('now','-4 hours');
  UPDATE registration_cards SET issued_at=datetime('now','-4 hours');
 `);
 await discoverNotifications(env);
 const snapshot=rows(sqlite);
 assert.deepEqual(snapshot.filter(x=>x.notification_type==='N03').map(x=>x.state),
  ['cancelled','draft_ready','draft_ready']);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM registration_notification_direct_n04').get().n,3);
 const before=sqlite.prepare('SELECT total_changes() n').get().n;
 await discoverNotifications(env);
 assert.equal(sqlite.prepare('SELECT total_changes() n').get().n,before);
 assert.deepEqual(rows(sqlite),snapshot);
});

test('backfill and pending Drive scans use partial indexes without forcing a migration dependency',async()=>{
 const {sqlite,env}=setup();
 env.NOTIFICATION_BACKFILL='all';
 const plans=[];
 env.REGISTRATION_DB={prepare(sql){
  return {run(){return this.bind().run()},bind(...args){return {async run(){
   plans.push(sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(x=>x.detail).join('\n'));
  }}}};
 }};
 await discoverNotifications(env);
 assert.match(plans[0],/notification_paid_cutoff_idx/);
 assert.match(plans[1],/notification_open_n03_idx/);
 const drive=readFileSync(new URL('../worker/drive.mjs',import.meta.url),'utf8');
 const sql=drive.split('const { results: jobs } = await db.prepare(`')[1].split('`')[0];
 const plan=sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(null,null,1,1,1);
 assert.ok(plan.some(x=>x.detail.includes('drive_unexported_idx')),JSON.stringify(plan));
 sqlite.exec('DROP INDEX notification_paid_cutoff_idx; DROP INDEX notification_open_n03_idx; DROP INDEX drive_unexported_idx');
 env.REGISTRATION_DB=d1(sqlite);
 await discoverNotifications(env);
});

test('optional acceptance table can appear between ticks without caching a negative lookup',async()=>{
 const {runParticipantLiveAcceptance}=await import('../worker/participant-live-acceptance.mjs');
 const {sqlite,env}=setup();
 await runParticipantLiveAcceptance(env);
 sqlite.exec("CREATE TABLE participant_live_acceptance(id TEXT,phase TEXT,lease_until INTEGER,not_before INTEGER)");
 const seen=[];
 const db=env.REGISTRATION_DB;
 env.REGISTRATION_DB={prepare(sql){seen.push(sql);return db.prepare(sql)}};
 await runParticipantLiveAcceptance(env);
 assert.ok(seen.some(sql=>sql.includes('FROM participant_live_acceptance')));
});
