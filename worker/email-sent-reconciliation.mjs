// No messages are sent here. The gateway reads only the dedicated mailbox.
const subjects={N01:'Pendaftaran FESPANG 2026 berhasil',N02:'Pengingat pembayaran pendaftaran FESPANG 2026',N03:'Pembayaran Anda berhasil diverifikasi',N04:'Kartu Pendaftaran dan Voucher Undian FESPANG 2026'};
export async function reconcileEmailSent(env){
 if(typeof env.LARK_DRAFTS?.readSent!=='function')return;
 const db=env.REGISTRATION_DB;
 const {results}=await db.prepare(`SELECT o.job_id,o.notification_type,o.registration_id,o.draft_created_at,r.email,
 EXISTS(SELECT 1 FROM registration_payment_proof_audit a WHERE a.registration_id=r.id) corrected
 FROM registration_notification_outbox o JOIN registrations r ON r.id=o.registration_id
 LEFT JOIN registration_email_receipts e ON e.job_id=o.job_id WHERE o.state='draft_ready' AND e.job_id IS NULL
 AND o.draft_created_at IS NOT NULL AND trim(r.email)<>'' ORDER BY o.draft_created_at LIMIT 100`).all();
 if(!results.length)return;
 const expect=results.map(r=>({jobId:r.job_id,to:r.email,subject:subjects[r.notification_type]+' — '+r.registration_id,after:r.draft_created_at.replace(' ','T')+'Z',allowSubjectMatch:!r.corrected}));
 const receipt=await env.LARK_DRAFTS.readSent(expect);
 if(!receipt?.available)return;
 for(const m of receipt.matches??[]){const e=expect.find(e=>e.jobId===m.jobId);if(!e)continue;await db.prepare('INSERT OR IGNORE INTO registration_email_receipts(job_id,sent_at,provider_message_id) VALUES(?,?,?)').bind(m.jobId,m.sentAt,m.messageId).run();await db.prepare('INSERT OR IGNORE INTO registration_email_recipient_history(job_id,recipient) VALUES(?,?)').bind(m.jobId,e.to.toLowerCase()).run();}
}
