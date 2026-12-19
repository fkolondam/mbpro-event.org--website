import { withSheetMutex } from './sheet-mutex.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';
import { driveFolders } from './drive.mjs';

async function googleRequest(url, token, method='GET') {
  return fetch(new Request(url, {method, headers:{Authorization:'Bearer '+token, ...(method==='POST'?{'Content-Type':'application/json'}:{})},
    ...(method==='POST'?{body:'{}'}:{}), redirect:'manual', signal:AbortSignal.timeout(12_000)}));
}

// Correct a mistakenly submitted unpaid participant only. Never invalidate
// issued credentials or alter tenant rows or previously allocated numbers.
export function deleteUnverifiedParticipant(env,payload){return withSheetMutex(env,()=>deleteUnverifiedParticipantUnlocked(env,payload),()=>{throw Error("Sheet maintenance in progress")});}
async function deleteUnverifiedParticipantUnlocked(env, payload) {
  const {registrationNumber:id, expectedName:name, confirmed} = payload ?? {};
  if (!/^FSP-P-\d{5}$/.test(id ?? '') || typeof name !== 'string' || confirmed !== true) return null;
  const db = env.REGISTRATION_DB;
  const row = await db.prepare(`
    SELECT r.seq,r.id,r.full_name,r.document_key,r.status,p.status AS payment_status
    FROM registrations r LEFT JOIN registration_payments p ON p.registration_id=r.id
    LEFT JOIN registration_cards c ON c.registration_id=r.id
    WHERE r.id=? AND r.kind='peserta' AND c.registration_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM participant_batch_vouchers v WHERE v.registration_id=r.id)
  `).bind(id).first();
  if (!row || row.full_name !== name || row.payment_status === 'paid' ||
      !['pending_review','cancelled'].includes(row.status)) return null;
  // Block review, session access and background exports before external cleanup.
  const marked = await db.prepare(`
    UPDATE registrations SET status='cancelled' WHERE id=? AND status IN ('pending_review','cancelled')
    AND NOT EXISTS(SELECT 1 FROM registration_payments p WHERE p.registration_id=? AND p.status='paid')
    AND NOT EXISTS(SELECT 1 FROM registration_cards c WHERE c.registration_id=?)
  `).bind(id,id,id).run();
  if ((marked.meta?.changes ?? marked.changes) !== 1) return null;
  const {results:sheetRows} = await db.prepare('SELECT destination,sheet_row FROM registration_sheet_rows WHERE registration_seq=?').bind(row.seq).all();
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  if (sheetRows.length) {
    const token = await googleAccessToken(env);
    for (const sheetRow of sheetRows) {
      const target = targets.find(t=>t.kind==='peserta' && t.spreadsheetId+':'+t.sheet===sheetRow.destination);
      if (!target) throw new Error('Correction sheet destination unavailable');
      const base = `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/`;
      const range = encodeURIComponent(`'${target.sheet}'!${sheetRow.sheet_row}:${sheetRow.sheet_row}`);
      const response = await googleRequest(base+range,token);
      if (!response.ok) throw new Error('Correction sheet read failed');
      const values = (await response.json()).values?.[0] ?? [];
      if (values[8] !== id && values.some(value=>value!=='' && value!=null)) throw new Error('Correction row identity mismatch');
      if (values[8] === id) {
        const cleared = await googleRequest(base+range+':clear',token,'POST');
        if (!cleared.ok) throw new Error('Correction sheet clear failed');
      }
    }
  }
  const {results:attachments} = await db.prepare('SELECT attachment_type,object_key,drive_file_id,folder_id FROM registration_drive_exports WHERE registration_id=?').bind(id).all();
  let driveToken;
  for (const attachment of attachments) {
    if (attachment.drive_file_id) {
      const folder = driveFolders(env)?.peserta;
      if (!folder || folder !== attachment.folder_id || !/^[\w-]{10,200}$/.test(attachment.drive_file_id)) throw new Error('Correction Drive identity mismatch');
      driveToken ??= await googleAccessToken({...env,GOOGLE_OAUTH_REFRESH_TOKEN:env.GOOGLE_DRIVE_REFRESH_TOKEN});
      const base = 'https://www.googleapis.com/drive/v3/files/'+attachment.drive_file_id;
      const response = await googleRequest(base+'?supportsAllDrives=true&fields=parents,appProperties',driveToken);
      if (response.status !== 404) {
        if (!response.ok) throw new Error('Correction Drive read failed');
        const file = await response.json();
        if (!file.parents?.includes(folder) || file.appProperties?.registrationId!==id ||
            (file.appProperties?.attachmentType??'ktp')!==attachment.attachment_type) throw new Error('Correction Drive identity mismatch');
        const deleted = await googleRequest(base+'?supportsAllDrives=true',driveToken,'DELETE');
        if (!deleted.ok && deleted.status!==404) throw new Error('Correction Drive delete failed');
      }
    }
    if (attachment.object_key) await env.REGISTRATION_DOCUMENTS.delete(attachment.object_key);
  }
  if (row.document_key) await env.REGISTRATION_DOCUMENTS.delete(row.document_key);
  const payment = await db.prepare('SELECT proof_key FROM registration_payments WHERE registration_id=?').bind(id).first();
  if (payment?.proof_key) await env.REGISTRATION_DOCUMENTS.delete(payment.proof_key);
  const number = Number(id.slice(-5));
  // The reservation is removed only if there are no other participant records
  // or reservations at the atomic commit. In particular, never renumber a live record.
  await db.batch([
    db.prepare('DELETE FROM registration_sheet_exports WHERE registration_seq=?').bind(row.seq),
    db.prepare('DELETE FROM registration_sheet_rows WHERE registration_seq=?').bind(row.seq),
    db.prepare('DELETE FROM registration_sessions WHERE registration_id=?').bind(id),
    db.prepare('DELETE FROM registration_drive_exports WHERE registration_id=?').bind(id),
    db.prepare('DELETE FROM registration_payments WHERE registration_id=?').bind(id),
    db.prepare("DELETE FROM registrations WHERE id=? AND kind='peserta' AND status='cancelled'").bind(id),
    db.prepare(`DELETE FROM registration_number_reservations WHERE kind='peserta' AND number=?
      AND NOT EXISTS(SELECT 1 FROM registrations WHERE kind='peserta')
      AND NOT EXISTS(SELECT 1 FROM registration_number_reservations WHERE kind='peserta' AND number<>?)`).bind(number,number),
  ]);
  const next = await db.prepare("SELECT COALESCE(MAX(number),0)+1 AS next_number FROM registration_number_reservations WHERE kind='peserta'").bind().first();
  return {deleted:id,sheetsCleared:sheetRows.length,documentsDeleted:attachments.length,nextParticipantNumber:next.next_number};
}

