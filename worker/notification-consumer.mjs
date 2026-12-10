import { notificationTemplate } from './notification-templates.mjs';
import { issueRecoveryLink } from './registration-recovery.mjs';
import { renderRegistrationCard } from './registration-card-art.mjs';

const changes=r=>r.meta?.changes??r.changes??0;
async function load(db,id){
  return db.prepare(`
    SELECT o.*,r.full_name,r.email,r.kind,r.created_at,r.status AS registration_status,
      s.transfer_json,p.status AS payment_status,p.registration_id AS proof_id,
      p.amount_idr,p.proof_submitted_at,p.paid_at,c.card_code,c.voucher_code,c.voucher_number,
      c.card_qr_png IS NOT NULL AS card_ready,c.voucher_qr_png IS NOT NULL AS voucher_ready,
      (SELECT state FROM registration_notification_outbox n WHERE n.registration_seq=o.registration_seq AND n.notification_type='N03') AS n03_state
    FROM registration_notification_outbox o JOIN registrations r ON r.id=o.registration_id AND r.seq=o.registration_seq
    JOIN registration_sessions s ON s.registration_id=r.id
    LEFT JOIN registration_payments p ON p.registration_id=r.id
    LEFT JOIN registration_cards c ON c.registration_id=r.id WHERE o.job_id=?
  `).bind(id).first();
}
export function eligibility(row){
  if(!row||['rejected','cancelled'].includes(row.registration_status))return 'cancel';
  if(['N01','N02'].includes(row.notification_type))return row.proof_id?'cancel':'ready';
  if(row.payment_status!=='paid')return 'cancel';
  if(row.notification_type==='N04'){
    if(!row.card_code||!row.voucher_code||!row.voucher_number||!row.card_ready||!row.voucher_ready)return 'wait';
    if(row.n03_state!=='sent')return 'wait';
  }
  return 'ready';
}
async function finish(db,id,attempt,state,stage,delay=0,messageId=null){
  await db.batch([
    db.prepare(`UPDATE registration_notification_outbox SET state=?,due_at=unixepoch()+?,lease_until=0,message_id=COALESCE(?,message_id),
      sent_at=CASE WHEN ?='sent' THEN CURRENT_TIMESTAMP ELSE sent_at END
      WHERE job_id=? AND attempts=? AND state='sending'`).bind(state,delay,messageId,state,id,attempt),
    db.prepare('UPDATE registration_notification_attempts SET stage=?,updated_at=unixepoch() WHERE job_id=? AND attempt=?').bind(stage,id,attempt)
  ]);
}
export async function processNotification(env,id){
  if(env.NOTIFICATION_ENABLED!=='true'||!env.NOTIFICATION_MAIL||!/^[a-f0-9]{32}$/.test(id??''))return;
  const db=env.REGISTRATION_DB;
  const cap=Number(env.NOTIFICATION_DAILY_LIMIT);
  if(!Number.isSafeInteger(cap)||cap<1)return;
  const claim=await db.prepare(`UPDATE registration_notification_outbox SET state='sending',attempts=attempts+1,lease_until=unixepoch()+600
    WHERE job_id=? AND state='queued' AND due_at<=unixepoch() RETURNING attempts`).bind(id).first();
  if(!claim)return;
  const attempt=claim.attempts;
  let dispatching=false;
  try{
    await db.prepare("INSERT INTO registration_notification_attempts(job_id,attempt,stage,updated_at) VALUES (?,?,'preparing',unixepoch())").bind(id,attempt).run();
    const row=await load(db,id);
    const eligible=eligibility(row);
    if(eligible==='cancel'){await finish(db,id,attempt,'cancelled','cancelled');return;}
    if(eligible==='wait'){await finish(db,id,attempt,'pending','retry',300);return;}
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email??'')){await finish(db,id,attempt,'failed','cancelled');return;}
    const resumeUrl=['N01','N02'].includes(row.notification_type)?await issueRecoveryLink(env,row):undefined;
    const mail=notificationTemplate(row.notification_type,row,{resumeUrl,logoUrl:env.NOTIFICATION_LOGO_URL});
    if(row.notification_type==='N04'){
      const card=await renderRegistrationCard(env,row);
      const voucher=await renderRegistrationCard(env,row,true);
      mail.attachments=[
        {filename:'Kartu-'+row.registration_id+'.png',content:card.buffer,type:'image/png',disposition:'attachment'},
        {filename:'Voucher-'+row.voucher_number+'.png',content:voucher.buffer,type:'image/png',disposition:'attachment'}
      ];
    }
    // Reserve the budget atomically, before touching the external provider.
    const reserved=await db.prepare(`INSERT INTO registration_notification_budget(utc_day,reserved) VALUES (date('now'),1)
      ON CONFLICT(utc_day) DO UPDATE SET reserved=reserved+1 WHERE reserved<?`).bind(cap).run();
    if(changes(reserved)!==1){await finish(db,id,attempt,'pending','retry',900);return;}
    const fresh=await load(db,id);
    if(fresh?.state!=='sending'||fresh.attempts!==attempt||eligibility(fresh)!=='ready'||fresh.email!==row.email){
      await finish(db,id,attempt,'cancelled','cancelled');return;
    }
    const marked=await db.prepare(`UPDATE registration_notification_attempts SET stage='dispatching',updated_at=unixepoch()
      WHERE job_id=? AND attempt=? AND EXISTS(SELECT 1 FROM registration_notification_outbox WHERE job_id=? AND attempts=? AND state='sending' AND lease_until>unixepoch())`).bind(id,attempt,id,attempt).run();
    if(changes(marked)!==1)return;
    dispatching=true;
    const {messageId}=await env.NOTIFICATION_MAIL.send(mail);
    if(!messageId)throw new Error('Unacknowledged send');
    await finish(db,id,attempt,'sent','sent',0,messageId);
  }catch{
    // Once the provider call is possible, never retry automatically: acceptance may be ambiguous.
    await finish(db,id,attempt,dispatching?'review':attempt>=5?'failed':'pending',dispatching?'review':'retry',Math.min(3600,60*2**Math.min(attempt,6)));
  }
}
