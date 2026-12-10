// Scheduled producer: bounded, restart-safe discovery; never allocates a card or voucher.
export function activationCutoff(env) {
  const value=Date.parse(env.NOTIFICATION_ACTIVATED_AT??'');
  return Number.isFinite(value)&&value>0?Math.floor(value/1000):null;
}
export async function discoverNotifications(env) {
  const cutoff=activationCutoff(env);
  if(env.NOTIFICATION_ENABLED!=='true'||cutoff===null)return;
  const db=env.REGISTRATION_DB;
  // Each lane has its own limit so unpaid registrations cannot starve paid ones.
  for(const type of ['N01','N02','N03','N04']){
    const unpaid=type==='N01'||type==='N02';
    const predicate=unpaid?"p.registration_id IS NULL AND "+(type==='N02'?"unixepoch(r.created_at)+3600<=unixepoch()":"1=1"):"p.status='paid'"+(type==='N04'?" AND c.card_code IS NOT NULL AND c.voucher_code IS NOT NULL AND c.card_qr_png IS NOT NULL AND c.voucher_qr_png IS NOT NULL":"");
    await db.prepare(`
      INSERT OR IGNORE INTO registration_notification_outbox(job_id,registration_id,registration_seq,notification_type,due_at)
      SELECT lower(hex(randomblob(16))),r.id,r.seq,?,unixepoch()
      FROM registrations r JOIN registration_sessions s ON s.registration_id=r.id
      LEFT JOIN registration_payments p ON p.registration_id=r.id
      LEFT JOIN registration_cards c ON c.registration_id=r.id
      WHERE unixepoch(r.created_at)>=? AND r.status NOT IN ('rejected','cancelled')
      AND json_extract(s.transfer_json,'$.simulation') IS NOT 1
      AND r.email IS NOT NULL AND r.email<>''
      AND (${predicate}) AND NOT EXISTS (
        SELECT 1 FROM registration_notification_outbox o WHERE o.registration_seq=r.seq AND o.notification_type=?
      ) ORDER BY r.seq LIMIT 200
    `).bind(type,cutoff,type).run();
  }
}
export async function dispatchNotifications(env){
  if(env.NOTIFICATION_ENABLED!=='true'||activationCutoff(env)===null||!env.NOTIFICATION_QUEUE)return;
  const db=env.REGISTRATION_DB;
  // Never automatically retry a job whose provider call might have succeeded.
  await db.prepare("UPDATE registration_notification_outbox SET state='review' WHERE state='sending' AND lease_until<=unixepoch()").run();
  const {results}=await db.prepare(`
    SELECT job_id FROM registration_notification_outbox
    WHERE due_at<=unixepoch() AND (state='pending' OR (state='queued' AND lease_until<=unixepoch()))
    ORDER BY due_at,CASE notification_type WHEN 'N03' THEN 0 WHEN 'N04' THEN 1 WHEN 'N01' THEN 2 ELSE 3 END,job_id LIMIT 100
  `).all();
  for(const job of results){
    const claimed=await db.prepare(`
      UPDATE registration_notification_outbox SET state='queued',lease_until=unixepoch()+900
      WHERE job_id=? AND due_at<=unixepoch() AND (state='pending' OR (state='queued' AND lease_until<=unixepoch()))
    `).bind(job.job_id).run();
    if((claimed.meta?.changes??claimed.changes)!==1)continue;
    // Queue payload contains only opaque job ID. Lost enqueue is recovered after lease expiry.
    try{await env.NOTIFICATION_QUEUE.send({jobId:job.job_id});}
    catch{console.warn('Notification enqueue pending lease recovery');}
  }
}
