// Temporary, backend-only acceptance harness. No public endpoint. Only a single
// explicitly provisioned internal synthetic record can be created/modified.
import { saveRegistration } from './registrations.mjs';
import { createRegistrationSession, saveSessionProof, findRegistrationSession } from './registration-sessions.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets, exportRegistrations } from './sheets.mjs';
import { driveFolders, exportDocuments } from './drive.mjs';
import { withSheetMutex } from './sheet-mutex.mjs';
const marker='UJI INTERNAL PESERTA - JANGAN BAYAR';
const table='participant_live_acceptance';
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
async function request(url, token, method='GET', body){
 const res=await fetch(new Request(url,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(15000)}));
 if(res.status===404)return null;
 if(!res.ok)throw Error('External API '+res.status);
 return res.status===204?{}:res.json();
}
export async function runParticipantLiveAcceptance(env){
 if(env.REGISTRATION_LIVE!=='true')return;
 const db=env.REGISTRATION_DB;
 if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(table).first())return;
 const job=await db.prepare("SELECT * FROM participant_live_acceptance WHERE phase IN ('create','created','proof_uploaded','approved','inspected','cancelled','proof','approve','inspect','cancel','cleanup') AND lease_until<unixepoch() AND not_before<=unixepoch() LIMIT 1").first();
 if(!job||!/^([a-f0-9]{8}-){1}[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(job.id)||!/^[-a-z0-9.]+@mbpro-event\.org$/i.test(job.email))return;
 if(!await db.prepare("UPDATE participant_live_acceptance SET lease_until=unixepoch()+120 WHERE id=? AND phase=? AND lease_until<unixepoch() RETURNING id").bind(job.id,job.phase).first())return;
 const update=(phase,detail,audit=null)=>db.prepare("UPDATE participant_live_acceptance SET phase=?,detail=?,audit_json=COALESCE(?,audit_json),lease_until=0,not_before=unixepoch()+CASE WHEN ?='cancelled' THEN 180 ELSE 0 END WHERE id=?").bind(phase,detail,audit&&JSON.stringify(audit),phase,job.id).run();
 const read=async()=>db.prepare("SELECT * FROM registrations WHERE id=? AND kind='peserta' AND full_name=? AND email=? AND json_extract(payload_json,'$.liveAcceptance')=?").bind(job.registration_id,marker,job.email,job.id).first();
 const target=sheetTargets(env.GOOGLE_SHEETS_TARGETS).find(t=>t.kind==='peserta' && t.spreadsheetId+':'+t.sheet===env.REGISTRATION_PAYMENT_REVIEW_SHEET);
 const dest=target&&target.spreadsheetId+':'+target.sheet;
 const token=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(job.id+':live-acceptance:'+env.REGISTRATION_NIK_KEY))));
 try{
  if(!target||!env.REGISTRATION_NIK_KEY)throw Error('Acceptance bindings unavailable');
  if(job.phase==='create'){
   const result=await saveRegistration(env,{kind:'peserta',idempotencyKey:job.id,nik:'',name:marker,email:job.email,whatsapp:'',details:{liveAcceptance:job.id,healthy:true,optionalIdentityDocuments:true,noticeVersion:env.REGISTRATION_NOTICE_VERSION},documentBytes:bytes(job.fixture),liveRegistration:true});
   if(!result.registrationNumber)throw Error('Acceptance registration failed');
   await db.prepare("UPDATE participant_live_acceptance SET registration_id=? WHERE id=?").bind(result.registrationNumber,job.id).run();
   if(!await createRegistrationSession(env,result.registrationNumber,'peserta',token,false))throw Error('Acceptance session failed');
   await exportDocuments(env,result.registrationNumber);await exportRegistrations(env,result.registrationNumber);
   return await update('created','Synthetic registration created');
  }
  const row=await read();if(!row)throw Error('Synthetic registration identity mismatch');
  const id=row.id;
  const payment=()=>db.prepare('SELECT * FROM registration_payments WHERE registration_id=?').bind(id).first();
  const receipts=async()=> (await db.prepare("SELECT o.notification_type,o.state,e.sent_at,d.state AS delivery FROM registration_notification_outbox o LEFT JOIN registration_email_receipts e ON e.job_id=o.job_id LEFT JOIN registration_email_delivery d ON d.job_id=e.job_id WHERE o.registration_id=? ORDER BY o.notification_type").bind(id).all()).results;
  const mapping=()=>db.prepare("SELECT sheet_row FROM registration_sheet_rows WHERE registration_seq=? AND destination=?").bind(row.seq,dest).first();
  const sheetRead=async(n,t)=>{const base='https://sheets.googleapis.com/v4/spreadsheets/'+target.spreadsheetId+'/values/';const range=encodeURIComponent("'"+target.sheet+"'!A"+n+":T"+n);return {base,range,values:(await request(base+range,t))?.values?.[0]??[]};};
  const identity=v=>v[8]===id&&v[2]===marker&&v[3]===job.email;
  // Keep the production N02 one-hour timer intact. If a real provider bounce
  // occurs or the overall test expires, retire the fixture without proceeding.
  if(!['cancel','cancelled','cleanup','inspected'].includes(job.phase)){
   const rs=await receipts();
   if(rs.some(x=>x.delivery==='bounce'||x.delivery==='failed')||Date.now()/1000>job.expires_at){
    return await update('cancel','Acceptance stopped: bounce, failure or timeout',{id,failedPhase:job.phase,receipts:rs});
   }
  }
  if(job.phase==='created'){
   if(!(await receipts()).some(x=>x.notification_type==='N02'&&x.sent_at))return await update('created','Waiting for automatic N01/N02 (normal one-hour timer)');
   return await update('proof','Both N01 and N02 accepted by sender');
  }
  if(job.phase==='proof'){
   if(!(await receipts()).some(x=>x.notification_type==='N02'&&x.sent_at))throw Error('N02 receipt required');
   const session=await findRegistrationSession(env,new Request('https://mbpro-event.org/',{headers:{Cookie:'fespang_peserta='+token}}),'peserta');
   if(!session||session.id!==id)throw Error('Session mismatch');
   const result=await saveSessionProof(env,session,{bankAccountHolder:'UJI INTERNAL - BUKAN TRANSFER',paymentProof:job.fixture});
   if(result?.status!=='pending_payment_verification')throw Error('Test proof failed');
   await exportDocuments(env,id);await exportRegistrations(env,id);
   return await update('proof_uploaded','Synthetic proof uploaded');
  }
  if(job.phase==='proof_uploaded'||job.phase==='approve'){
   if((await payment())?.status!=='pending_payment_verification')throw Error('Pending proof required');
   const m=await mapping();if(!m)throw Error('Sheet mapping missing');
   return await withSheetMutex(env,async()=>{
    const t=await googleAccessToken(env),s=await sheetRead(m.sheet_row,t);
    if(!identity(s.values)||!s.values[6])throw Error('Sheet ID/name/email/proof mismatch');
    const range=encodeURIComponent("'"+target.sheet+"'!J"+m.sheet_row+":K"+m.sheet_row);
    await request(s.base+range+'?valueInputOption=RAW',t,'PUT',{values:[['Sudah Bayar','Disetujui']]});
    const after=await sheetRead(m.sheet_row,t);
    if(!identity(after.values)||after.values[9]!=='Sudah Bayar'||after.values[10]!=='Disetujui')throw Error('Sheet approval not confirmed');
    return await update('approved','Synthetic Sheet review written; awaiting normal listener');
   },()=>{throw Error('Sheet lock busy')});
  }
  if(job.phase==='approved'||job.phase==='inspect'){
   const rs=await receipts(),p=await payment(),m=await mapping();
   const c=await db.prepare("SELECT event_date,card_code IS NOT NULL AS card,voucher_code IS NOT NULL AS voucher,length(card_qr_png) AS card_qr_bytes,length(voucher_qr_png) AS voucher_qr_bytes FROM registration_cards WHERE registration_id=?").bind(id).first();
   const files=(await db.prepare("SELECT attachment_type,drive_file_id IS NOT NULL AS exported,exported_at FROM registration_drive_exports WHERE registration_id=? ORDER BY attachment_type").bind(id).all()).results;
   if(p?.status!=='paid'||!c||rs.filter(x=>x.sent_at).length!==4||!m||files.filter(f=>f.exported&&f.exported_at).length<4)throw Error('Waiting for all normal production outputs');
   return await withSheetMutex(env,async()=>{
    const s=await sheetRead(m.sheet_row,await googleAccessToken(env));
    if(!identity(s.values)||s.values[7]!=='Terverifikasi'||s.values[9]!=='Sudah Bayar'||s.values[10]!=='Disetujui'||!s.values[14]||!s.values[15]||s.values[18]!=='Email terkirim 4/4')throw Error('Waiting for final spreadsheet cells');
    return await update('inspected','All four sends, payment, rendered Drive links and Sheet verified',{id,row:m.sheet_row,receipts:rs,card:c,files,sheet:{status:s.values[7],payment:s.values[9],admin:s.values[10],email:s.values[18],validity:s.values[19],card:!!s.values[14],voucher:!!s.values[15]}});
   },()=>{throw Error('Sheet lock busy')});
  }
  if(job.phase==='inspected'||job.phase==='cancel'){
   // Stop new background work; leave enough time for in-flight calls to drain.
   await db.batch([db.prepare("UPDATE registrations SET status='cancelled' WHERE id=? AND seq=?").bind(id,row.seq),db.prepare("UPDATE registration_payments SET status='pending_payment_verification' WHERE registration_id=?").bind(id)]);
   return await update('cancelled','Synthetic record retired; wait 2 minutes before cleanup');
  }
  if(job.phase==='cancelled'||job.phase==='cleanup'){
   if(row.status!=='cancelled'||(await payment())?.status==='paid')throw Error('Retire synthetic record first');
   return await withSheetMutex(env,async()=>{
    const m=await mapping();if(m){
     const t=await googleAccessToken(env),s=await sheetRead(m.sheet_row,t);
     if(s.values.some(x=>x!==''&&x!=null)){
      if(!identity(s.values))throw Error('Cleanup Sheet row identity mismatch');
      await request(s.base+s.range+':clear',t,'POST',{});
      if((await sheetRead(m.sheet_row,t)).values.some(x=>x!==''&&x!=null))throw Error('Cleanup Sheet not cleared');
     }
    }
    const attachments=(await db.prepare('SELECT * FROM registration_drive_exports WHERE registration_id=?').bind(id).all()).results;
    const dt=await googleAccessToken({...env,GOOGLE_OAUTH_REFRESH_TOKEN:env.GOOGLE_DRIVE_REFRESH_TOKEN});
    for(const f of attachments){
     if(f.drive_file_id){
      const folder=driveFolders(env)?.peserta;
      if(f.folder_id!==folder||!/^[-\w]{10,200}$/.test(f.drive_file_id))throw Error('Cleanup Drive destination mismatch');
      const u='https://www.googleapis.com/drive/v3/files/'+f.drive_file_id+'?supportsAllDrives=true';
      const file=await request(u+'&fields=parents,appProperties,trashed',dt);
      if(file&&!file.trashed){
       if(!file.parents?.includes(folder)||file.appProperties?.registrationId!==id||(file.appProperties?.attachmentType??'ktp')!==f.attachment_type)throw Error('Cleanup Drive file mismatch');
       await request(u,dt,'PATCH',{trashed:true});
      }
     }
     if(f.object_key)await env.REGISTRATION_DOCUMENTS.delete(f.object_key);
    }
    await env.REGISTRATION_DOCUMENTS.delete(row.document_key);
    const p=await payment();if(p?.proof_key)await env.REGISTRATION_DOCUMENTS.delete(p.proof_key);
    const number=Number(id.slice(-5));
    if(!/^FSP-P-\d{5}$/.test(id))throw Error('Cleanup number format mismatch');
    const ops=[
     db.prepare('DELETE FROM registration_sheet_exports WHERE registration_seq=?').bind(row.seq),
     db.prepare('DELETE FROM registration_sheet_rows WHERE registration_seq=?').bind(row.seq),
     db.prepare('DELETE FROM registration_sessions WHERE registration_id=?').bind(id),
     db.prepare('DELETE FROM registration_drive_exports WHERE registration_id=?').bind(id),
     db.prepare('DELETE FROM registration_cards WHERE registration_id=?').bind(id),
     db.prepare('DELETE FROM registration_payments WHERE registration_id=?').bind(id),
     db.prepare("DELETE FROM registrations WHERE id=? AND seq=? AND status='cancelled'").bind(id,row.seq),
     db.prepare("DELETE FROM registration_number_reservations WHERE kind='peserta' AND number=? AND request_key=? AND NOT EXISTS(SELECT 1 FROM registration_number_reservations WHERE kind='peserta' AND number>?)").bind(number,job.id,number),
     db.prepare("UPDATE participant_live_acceptance SET phase='cleaned',detail='Synthetic Sheet, Drive, R2 and DB cleared',lease_until=0,fixture='' WHERE id=?").bind(job.id)
    ];
    await db.batch(ops);
   },()=>{throw Error('Sheet lock busy')});
  }
 }catch(e){await db.prepare("UPDATE participant_live_acceptance SET detail=?,lease_until=0 WHERE id=?").bind(String(e.message).slice(0,180),job.id).run();}
}
