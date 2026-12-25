import { notificationTemplate } from './notification-templates.mjs';
import { issueRecoveryLink } from './registration-recovery-link.mjs';

const changed = r => (r.meta?.changes ?? r.changes ?? 0) === 1;
export function activationCutoff(env) {
  const raw=env.NOTIFICATION_ACTIVATED_AT;
  if(typeof raw!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(raw))return null;
  const ts=Date.parse(raw);
  return Number.isFinite(ts)&&ts>0&&ts<=Date.now()?Math.floor(ts/1000):null;
}
export function draftMode(env) {
  const cap=Number(env.NOTIFICATION_DAILY_LIMIT);
  return env.REGISTRATION_LIVE==='true'&&['lark-draft','lark-auto'].includes(env.NOTIFICATION_MODE)&&
    env.REGISTRATION_RECOVERY_ENABLED==='true'&&activationCutoff(env)!==null&&
    Number.isSafeInteger(cap)&&cap>0&&cap<=1000&&typeof env.LARK_DRAFTS?.createDraft==='function'&&
    Date.parse(env.REGISTRATION_RECOVERY_EXPIRES_AT??'')>Date.now();
}
export async function discoverNotifications(env) {
  if(!draftMode(env))return;
  const db=env.REGISTRATION_DB,cutoff=env.NOTIFICATION_BACKFILL==='all'?0:activationCutoff(env);
  const auto=env.NOTIFICATION_MODE==='lark-auto';
  if(env.NOTIFICATION_BACKFILL==='all'){
    await db.prepare(`INSERT OR IGNORE INTO registration_notification_direct_n04(registration_id)
      SELECT r.id FROM registration_payments p CROSS JOIN registrations r ON r.id=p.registration_id CROSS JOIN registration_cards c ON c.registration_id=r.id
      WHERE r.event='fespang-2026' AND p.status='paid' AND unixepoch(p.paid_at)<? AND NOT EXISTS(
        SELECT 1 FROM registration_notification_direct_n04 b WHERE b.registration_id=p.registration_id
      ) AND unixepoch(c.issued_at)<? AND c.card_code IS NOT NULL AND c.voucher_code IS NOT NULL`)
      .bind(activationCutoff(env),activationCutoff(env)).run();
    await db.prepare(`UPDATE registration_notification_outbox SET state='cancelled',reason='historical-direct-n04'
      WHERE notification_type='N03' AND state IN ('pending','draft_ready') AND EXISTS (
        SELECT 1 FROM registration_notification_direct_n04 b
        WHERE b.registration_id=registration_notification_outbox.registration_id
      )
      AND NOT EXISTS(SELECT 1 FROM registration_email_receipts e WHERE e.job_id=registration_notification_outbox.job_id)
      AND NOT EXISTS(SELECT 1 FROM registration_auto_send_jobs a WHERE a.job_id=registration_notification_outbox.job_id)`).run();
  }
  for(const type of ['N01','N02','N03','N04']){
    // Manual imports need not have a session. Paid notifications still apply.
    const predicate=type==='N01'?"s.registration_id IS NOT NULL AND (p.registration_id IS NULL OR p.status='pending_payment_verification')":type==='N02'&&auto?"s.registration_id IS NOT NULL AND EXISTS(SELECT 1 FROM registration_notification_outbox n JOIN registration_email_receipts e ON e.job_id=n.job_id WHERE n.registration_seq=r.seq AND n.notification_type='N01' AND unixepoch(e.sent_at)+3600<=unixepoch())":type==='N02'?"s.registration_id IS NOT NULL AND EXISTS(SELECT 1 FROM registration_notification_outbox n WHERE n.registration_seq=r.seq AND n.notification_type='N01' AND n.state='draft_ready' AND unixepoch(n.draft_created_at)+3600<=unixepoch())":"p.status='paid'"+(type==='N04'?" AND c.card_code IS NOT NULL AND c.voucher_code IS NOT NULL":"");
    // Exclude existing jobs before delivery-history lookups. N02 can rule out
    // any payment by primary key before probing the N01 receipt.
    await db.prepare(`
      INSERT OR IGNORE INTO registration_notification_outbox(job_id,registration_id,registration_seq,notification_type,due_at)
      SELECT lower(hex(randomblob(16))),r.id,r.seq,?,unixepoch()
      FROM registrations r LEFT JOIN registration_sessions s ON s.registration_id=r.id
      ${type==='N02'?'':'LEFT JOIN registration_payments p ON p.registration_id=r.id'}
      ${type==='N04'?'LEFT JOIN registration_cards c ON c.registration_id=r.id':''}
      WHERE r.event='fespang-2026' AND unixepoch(r.created_at)>=? AND r.status NOT IN ('rejected','cancelled')
      AND NOT EXISTS (
        SELECT 1 FROM registration_notification_outbox o WHERE o.registration_seq=r.seq AND o.notification_type=?
      )
      ${type==='N02'?'AND NOT EXISTS(SELECT 1 FROM registration_payments paid WHERE paid.registration_id=r.id)':''}
      AND COALESCE(json_extract(s.transfer_json,'$.simulation'),0)=0
      AND NOT EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=r.id)
      AND r.email IS NOT NULL AND trim(r.email)<>''
      AND (${predicate}) AND (? <> 'N03' OR NOT EXISTS(SELECT 1 FROM registration_notification_direct_n04 b WHERE b.registration_id=r.id))
      AND NOT EXISTS(SELECT 1 FROM registration_email_delivery d JOIN registration_notification_outbox prior ON prior.job_id=d.job_id WHERE prior.registration_seq=r.seq AND lower(d.recipient)=lower(r.email) AND d.state='bounce')
      ORDER BY r.seq LIMIT 100
    `).bind(type,cutoff,type,type).run();
  }
}
async function load(db,id){
  return db.prepare(`
    SELECT o.*,r.full_name,r.email,r.kind,r.created_at,r.status AS registration_status,
      EXISTS(SELECT 1 FROM registration_notification_direct_n04 b WHERE b.registration_id=r.id) AS direct_n04,
      EXISTS(SELECT 1 FROM registration_email_delivery d JOIN registration_notification_outbox prior ON prior.job_id=d.job_id WHERE prior.registration_seq=r.seq AND lower(d.recipient)=lower(r.email) AND d.state='bounce') AS bounced,
      s.transfer_json,p.status AS payment_status,p.registration_id AS proof_id,
      EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=r.id) AS payment_hold,
      p.amount_idr,p.proof_submitted_at,p.paid_at,c.event_date,c.card_code,c.voucher_code,
      COALESCE(CASE WHEN c.voucher_code GLOB 'FSP26-A-*' THEN (SELECT voucher_number FROM tenant_batch_vouchers WHERE registration_id=c.registration_id) WHEN c.voucher_code GLOB 'FSP26-P-*' THEN (SELECT voucher_number FROM participant_batch_vouchers WHERE registration_id=c.registration_id) END,c.voucher_number) AS voucher_number,
      EXISTS(SELECT 1 FROM registration_date_reissues d WHERE d.registration_id=r.id) AS date_reissued,
      (SELECT state FROM registration_notification_outbox n WHERE n.registration_seq=o.registration_seq AND n.notification_type='N01') AS n01_state,
      (SELECT state FROM registration_notification_outbox n WHERE n.registration_seq=o.registration_seq AND n.notification_type='N03') AS n03_state
    FROM registration_notification_outbox o JOIN registrations r ON r.id=o.registration_id AND r.seq=o.registration_seq
    LEFT JOIN registration_sessions s ON s.registration_id=r.id
    LEFT JOIN registration_payments p ON p.registration_id=r.id
    LEFT JOIN registration_cards c ON c.registration_id=r.id
 WHERE o.job_id=?
  `).bind(id).first();
}
export function eligibility(row){
  if(!row||['rejected','cancelled'].includes(row.registration_status))return 'cancel';
  if(row.payment_hold||row.bounced)return 'wait';
  if(row.notification_type==='N03'&&row.direct_n04)return 'cancel';
  if(['N01','N02'].includes(row.notification_type)){
    if(!row.transfer_json||row.payment_status==='paid'||(row.notification_type==='N02'&&row.proof_id))return 'cancel';
    if(row.notification_type==='N02'&&row.n01_state!=='draft_ready')return 'wait';
    return 'ready';
  }
  if(row.payment_status!=='paid')return 'cancel';
  if(row.notification_type==='N04'&&(!row.card_code||!row.voucher_code||!row.voucher_number||row.event_date!=='2026-12-27'||(!row.direct_n04&&row.n03_state!=='draft_ready')))return 'wait';
  return 'ready';
}
const relevant=['email','full_name','registration_status','proof_id','payment_status','transfer_json','amount_idr','proof_submitted_at','paid_at','event_date','card_code','voucher_code','voucher_number','date_reissued','n01_state','n03_state','direct_n04','bounced'];
async function finish(db,id,attempt,from,state,reason,delay=0,draftId=null){
  await db.prepare(`UPDATE registration_notification_outbox
    SET state=?,reason=?,due_at=unixepoch()+?,lease_until=0,draft_id=COALESCE(?,draft_id),
      draft_created_at=CASE WHEN ?='draft_ready' THEN CURRENT_TIMESTAMP ELSE draft_created_at END
    WHERE job_id=? AND attempts=? AND state=?`).bind(state,reason,delay,draftId,state,id,attempt,from).run();
}
export async function processNotification(env,id,render){
  if(!draftMode(env)||!/^[a-f0-9]{32}$/.test(id??''))return;
  const db=env.REGISTRATION_DB,cap=Number(env.NOTIFICATION_DAILY_LIMIT);
  const claim=await db.prepare(`UPDATE registration_notification_outbox SET state='preparing',attempts=attempts+1,lease_until=unixepoch()+600
    WHERE job_id=? AND state='pending' AND due_at<=unixepoch() RETURNING attempts`).bind(id).first();
  if(!claim)return;
  let state='preparing';
  const attempt=claim.attempts;
  try{
    const row=await load(db,id);
    const eligible=eligibility(row);
    if(eligible==='cancel')return await finish(db,id,attempt,state,'cancelled','not-eligible');
    if(eligible==='wait')return await finish(db,id,attempt,state,'pending','waiting-predecessor',300);
    if(!/^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(row.email??''))return await finish(db,id,attempt,state,'failed','invalid-recipient');
    const resumeUrl=['N01','N02'].includes(row.notification_type)&&!row.proof_id?await issueRecoveryLink(env,row):undefined;
    const mail=notificationTemplate(row.notification_type,row,{resumeUrl});
    if (row.full_name==='UJI INTERNAL PESERTA - JANGAN BAYAR') {
      mail.subject='[UJI INTERNAL - JANGAN BAYAR] '+mail.subject;
      mail.text='SIMULASI INTERNAL, bukan pendaftaran atau tagihan asli. Abaikan.\n\n'+mail.text;
    }
    if(row.notification_type==='N04'){
      const card=await render(env,row,false);
      const voucher=await render(env,row,true);
      mail.attachments=[{filename:'Kartu-'+row.registration_id+'.png',content:card},{filename:'Voucher-'+row.voucher_number+'.png',content:voucher}];
    }
    const fresh=await load(db,id);
    if(fresh?.state!==state||fresh.attempts!==attempt)return;
    if(eligibility(fresh)!=='ready'||relevant.some(k=>fresh[k]!==row[k]))return await finish(db,id,attempt,state,'cancelled','changed-during-preparation');
    const reserve=await db.prepare(`INSERT INTO registration_notification_budget(utc_day,reserved) VALUES(date('now'),1)
      ON CONFLICT(utc_day) DO UPDATE SET reserved=reserved+1 WHERE reserved<?`).bind(cap).run();
    if(!changed(reserve))return await finish(db,id,attempt,state,'pending',row.reason==='invalid-proof-replace'?row.reason:'budget',900);
    const dispatch=await db.prepare(`UPDATE registration_notification_outbox SET state='dispatching'
      WHERE job_id=? AND attempts=? AND state='preparing' AND lease_until>unixepoch()`).bind(id,attempt).run();
    if(!changed(dispatch))return;
    state='dispatching';
    // Final dispatch is handled by the independent automatic send ledger.
    const response=row.reason==='invalid-proof-replace'&&row.draft_id
      ?await env.LARK_DRAFTS.replaceDraft({jobId:id,type:row.notification_type,mail,draftId:row.draft_id})
      :await env.LARK_DRAFTS.createDraft({jobId:id,type:row.notification_type,mail});
    if(!response?.draftId||typeof response.draftId!=='string')throw Error('unacknowledged draft');
    await finish(db,id,attempt,state,'draft_ready',row.notification_type==='N01'&&row.proof_id?'proof-received':null,0,response.draftId);
  }catch{
    await finish(db,id,attempt,state,state==='dispatching'?'review':attempt>=5?'failed':'pending',
      state==='dispatching'?'ambiguous-provider-operation':(await load(db,id))?.reason==='invalid-proof-replace'?'invalid-proof-replace':'preparation-failed',Math.min(3600,60*2**Math.min(attempt,6)));
  }
}
export async function runNotificationDrafts(env,render){
  if(!draftMode(env))return;
  const db=env.REGISTRATION_DB;
  await db.prepare("UPDATE registration_notification_outbox SET state='review',reason='ambiguous-provider-operation' WHERE state='dispatching' AND lease_until<=unixepoch()").run();
  await db.prepare("UPDATE registration_notification_outbox SET state='pending',reason=CASE WHEN reason='invalid-proof-replace' THEN reason ELSE 'preparation-lease-expired' END WHERE state='preparing' AND lease_until<=unixepoch()").run();
  // Keep the existing draft for humans to inspect; do not delete or send it.
  await db.prepare(`UPDATE registration_notification_outbox SET state='review',reason='payment-proof-now-present'
    WHERE state='draft_ready' AND notification_type IN ('N01','N02') AND NOT EXISTS(SELECT 1 FROM registration_email_receipts e WHERE e.job_id=registration_notification_outbox.job_id) AND EXISTS
    (SELECT 1 FROM registration_payments p WHERE p.registration_id=registration_notification_outbox.registration_id AND (p.status='paid' OR registration_notification_outbox.notification_type='N02' OR registration_notification_outbox.reason IS NULL))`).run();
  await discoverNotifications(env);
  const {results}=await db.prepare(`SELECT job_id FROM registration_notification_outbox
    WHERE state='pending' AND due_at<=unixepoch()
    AND NOT EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=registration_notification_outbox.registration_id)
    ORDER BY due_at,CASE notification_type WHEN 'N03' THEN 0 WHEN 'N04' THEN 1 WHEN 'N01' THEN 2 ELSE 3 END,job_id LIMIT 4`).all();
  for(const {job_id} of results)await processNotification(env,job_id,render);
}


// Automatic mode keeps the prior draft pipeline but sends without a staff click.
// Only one send per minute, with a separate daily send budget.
const autoSubjects={N01:'Pendaftaran FESPANG 2026 berhasil',N02:'Pengingat pembayaran pendaftaran FESPANG 2026',N03:'Pembayaran Anda berhasil diverifikasi',N04:'Kartu Pendaftaran dan Voucher Undian FESPANG 2026'};
export function automaticMode(env){
 return draftMode(env)&&env.NOTIFICATION_MODE==='lark-auto'&&typeof env.LARK_DRAFTS?.sendDraft==='function'&&typeof env.LARK_DRAFTS?.sendCapability==='function';
}
export async function runAutomaticEmailSend(env){
 if(!automaticMode(env))return;
 const db=env.REGISTRATION_DB;
 let capability;try{capability=await env.LARK_DRAFTS.sendCapability();}catch{return;}
 if(!capability?.available||!capability?.enabled)return;
 // A prior unknown send remains blocked; Sent reconciliation can still confirm it later.
 await db.prepare("UPDATE registration_auto_send_jobs SET state='sent',reason=NULL WHERE state<>'sent' AND EXISTS(SELECT 1 FROM registration_email_receipts e WHERE e.job_id=registration_auto_send_jobs.job_id)").run();
 const candidates=await db.prepare(`SELECT o.job_id FROM registration_notification_outbox o
 WHERE o.state='draft_ready' AND o.draft_id IS NOT NULL AND o.due_at<=unixepoch()
 AND NOT EXISTS(SELECT 1 FROM registration_email_receipts e WHERE e.job_id=o.job_id)
 AND NOT EXISTS(SELECT 1 FROM registration_auto_send_jobs s WHERE s.job_id=o.job_id)
 AND NOT EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=o.registration_id)
 AND (o.notification_type NOT IN ('N02','N04') OR (o.notification_type='N04' AND EXISTS(SELECT 1 FROM registration_notification_direct_n04 b WHERE b.registration_id=o.registration_id)) OR EXISTS(
 SELECT 1 FROM registration_notification_outbox n JOIN registration_email_receipts e ON e.job_id=n.job_id
 WHERE n.registration_seq=o.registration_seq AND n.notification_type=CASE o.notification_type WHEN 'N02' THEN 'N01' ELSE 'N03' END
 AND unixepoch(e.sent_at)+CASE o.notification_type WHEN 'N02' THEN 3600 ELSE 60 END<=unixepoch()))
 ORDER BY CASE o.notification_type WHEN 'N01' THEN 0 WHEN 'N03' THEN 1 WHEN 'N04' THEN 2 ELSE 3 END,o.due_at,o.job_id LIMIT 10`).all();
 for(const {job_id:id} of candidates.results){
  const row=await load(db,id);
  if(row?.state!=='draft_ready'||eligibility(row)!=='ready'||!/^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(row.email??''))continue;
  if(row.notification_type==='N01'&&Boolean(row.proof_id)!==(row.reason==='proof-received'))continue;
  const claim=await db.prepare(`INSERT OR IGNORE INTO registration_auto_send_jobs(job_id,state)
  SELECT ?, 'attempting' WHERE NOT EXISTS(SELECT 1 FROM registration_auto_send_jobs WHERE unixepoch(attempted_at)>unixepoch()-60)
  AND NOT EXISTS(SELECT 1 FROM registration_email_receipts WHERE job_id=?) RETURNING job_id`).bind(id,id).first();
  if(!claim)return;
  const cap=Number(env.NOTIFICATION_DAILY_LIMIT);
  const reserved=await db.prepare(`INSERT INTO registration_auto_send_budget(utc_day,reserved) VALUES(date('now'),1)
   ON CONFLICT(utc_day) DO UPDATE SET reserved=reserved+1 WHERE reserved<?`).bind(cap).run();
  if(!changed(reserved)){await db.prepare("DELETE FROM registration_auto_send_jobs WHERE job_id=? AND state='attempting'").bind(id).run();return;}
  const fresh=await load(db,id);
  if(fresh?.state!=='draft_ready'||fresh.draft_id!==row.draft_id||eligibility(fresh)!=='ready'||relevant.some(k=>fresh[k]!==row[k])){
    await db.prepare("UPDATE registration_auto_send_jobs SET state='review',reason='changed-before-send' WHERE job_id=?").bind(id).run();return;
  }
  const attachments=row.notification_type==='N04'?['Kartu-'+row.registration_id+'.png','Voucher-'+row.voucher_number+'.png']:[];
  try{
   const result=await env.LARK_DRAFTS.sendDraft({jobId:id,draftId:row.draft_id,to:row.email,subject:(row.full_name==='UJI INTERNAL PESERTA - JANGAN BAYAR'?'[UJI INTERNAL - JANGAN BAYAR] ':'')+autoSubjects[row.notification_type]+' — '+row.registration_id,type:row.notification_type,attachments});
   if(result?.state==='unavailable'){
    await db.prepare("DELETE FROM registration_auto_send_jobs WHERE job_id=? AND state='attempting'").bind(id).run();
    await db.prepare("UPDATE registration_auto_send_budget SET reserved=MAX(0,reserved-1) WHERE utc_day=date('now')").run();
   }else if(result?.state==='sent'&&typeof result.messageId==='string'&&result.messageId&&Number.isFinite(Date.parse(result.sentAt))){
    await db.prepare('INSERT OR IGNORE INTO registration_email_receipts(job_id,sent_at,provider_message_id) VALUES(?,?,?)').bind(id,result.sentAt,result.messageId).run();
    await db.prepare('INSERT OR IGNORE INTO registration_email_recipient_history(job_id,recipient) VALUES(?,?)').bind(id,row.email.toLowerCase()).run();
    const receipt=await db.prepare('SELECT provider_message_id FROM registration_email_receipts WHERE job_id=?').bind(id).first();
    if(!receipt)throw Error('receipt not persisted');
    await db.prepare("UPDATE registration_auto_send_jobs SET state='sent',reason=NULL WHERE job_id=?").bind(id).run();
   }else await db.prepare("UPDATE registration_auto_send_jobs SET state='review',reason=? WHERE job_id=?").bind(String(result?.reason??'send-unconfirmed').slice(0,80),id).run();
  }catch{await db.prepare("UPDATE registration_auto_send_jobs SET state='review',reason='send-unconfirmed' WHERE job_id=?").bind(id).run();}
  return;
 }
}

