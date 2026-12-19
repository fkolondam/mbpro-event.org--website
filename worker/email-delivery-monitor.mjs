export async function monitorEmailDelivery(env){
 if(typeof env.LARK_DRAFTS?.readDelivery!=='function')return;
 const db=env.REGISTRATION_DB;
 const {results:jobs}=await db.prepare(`SELECT e.job_id,e.provider_message_id AS messageId,COALESCE(h.recipient,r.email) AS recipient
 FROM registration_email_receipts e JOIN registration_notification_outbox o ON o.job_id=e.job_id JOIN registrations r ON r.seq=o.registration_seq
 LEFT JOIN registration_email_recipient_history h ON h.job_id=e.job_id LEFT JOIN registration_email_delivery d ON d.job_id=e.job_id
 WHERE trim(COALESCE(h.recipient,r.email,''))<>'' AND (d.next_check IS NULL OR d.next_check<=unixepoch())
 ORDER BY COALESCE(d.next_check,0),e.sent_at LIMIT 20`).all();
 if(!jobs.length)return;
 const expected=jobs.map(j=>({jobId:j.job_id,messageId:j.messageId,to:j.recipient}));
 const reply=await env.LARK_DRAFTS.readDelivery(expected);
 for(const v of reply?.verified??[]){
  if(!expected.some(e=>e.jobId===v.jobId&&e.to.toLowerCase()===v.to.toLowerCase()))continue;
  await db.prepare('INSERT OR IGNORE INTO registration_email_recipient_history(job_id,recipient) VALUES(?,?)').bind(v.jobId,v.to.toLowerCase()).run();
  // Persist a pending observation and avoid starvation if provider has no status.
  await db.prepare(`INSERT INTO registration_email_delivery(job_id,recipient,state,source,next_check) VALUES(?,?,'pending','lark-metadata',unixepoch()+300)
    ON CONFLICT(job_id) DO UPDATE SET next_check=unixepoch()+300 WHERE state='pending'`).bind(v.jobId,v.to.toLowerCase()).run();
 }
 for(const d of reply?.results??[]){
  if(!expected.some(e=>e.jobId===d.jobId&&e.to.toLowerCase()===d.to.toLowerCase())||!['pending','delivered','bounce','failed'].includes(d.state)||!['lark-status','dsn'].includes(d.source))continue;
  await db.prepare(`INSERT INTO registration_email_delivery(job_id,recipient,state,source,reason,next_check) VALUES(?,?,?,?,?,unixepoch()+?)
    ON CONFLICT(job_id) DO UPDATE SET state=excluded.state,source=excluded.source,reason=excluded.reason,checked_at=CURRENT_TIMESTAMP,next_check=excluded.next_check
    WHERE registration_email_delivery.recipient=excluded.recipient AND
      (registration_email_delivery.state NOT IN ('bounce','failed') OR excluded.source='dsn' OR registration_email_delivery.source<>'dsn')
      AND NOT(registration_email_delivery.source='dsn' AND registration_email_delivery.state IN ('bounce','failed') AND excluded.state='pending')`)
    .bind(d.jobId,d.to.toLowerCase(),d.state,d.source,d.reason??null,d.state==='pending'?300:3600).run();
 }
}
