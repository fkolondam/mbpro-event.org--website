import { withSheetMutex } from './sheet-mutex.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';
import { driveFolders, exportDocuments } from './drive.mjs';

const drive='https://www.googleapis.com/drive/v3/files/';
const validId=/^[\w-]{10,200}$/;
const link=id=>'https://drive.google.com/file/d/'+id+'/view';
const req=(url,token,method='GET',body)=>fetch(new Request(url,{method,redirect:'manual',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}));
export function applyPaidProofReplacements(env) {return withSheetMutex(env,()=>applyPaidProofReplacementsUnlocked(env),undefined);}
async function applyPaidProofReplacementsUnlocked(env){
 const db=env.REGISTRATION_DB;
 const {results}=await db.prepare(`SELECT q.*,r.kind,r.seq FROM registration_paid_proof_replacements q JOIN registrations r ON r.id=q.registration_id WHERE q.completed_at IS NULL ORDER BY q.id LIMIT 2`).all();
 for(const q of results){
  try{
   const payment=await db.prepare('SELECT status,proof_key FROM registration_payments WHERE registration_id=?').bind(q.registration_id).first();
   if(payment?.status!=='paid'||payment.proof_key!==q.new_key)throw Error('payment changed');
   const folder=driveFolders(env)?.[q.kind];
   if(!folder||q.old_folder_id!==folder||!validId.test(q.old_drive_id))throw Error('old folder identity mismatch');
   await exportDocuments(env,q.registration_id);
   const fresh=await db.prepare("SELECT drive_file_id,folder_id,exported_at,object_key FROM registration_drive_exports WHERE registration_id=? AND attachment_type='payment'").bind(q.registration_id).first();
   if(!fresh?.exported_at||fresh.object_key!==q.new_key||fresh.folder_id!==folder||!validId.test(fresh.drive_file_id)||fresh.drive_file_id===q.old_drive_id)continue;
   const token=await googleAccessToken({...env,GOOGLE_OAUTH_REFRESH_TOKEN:env.GOOGLE_DRIVE_REFRESH_TOKEN});
   const meta=await req(drive+fresh.drive_file_id+'?supportsAllDrives=true&fields=parents,appProperties',token);
   if(!meta.ok)throw Error('new drive metadata unavailable');
   const m=await meta.json();
   if(!m.parents?.includes(folder)||m.appProperties?.registrationId!==q.registration_id||m.appProperties?.attachmentType!=='payment')throw Error('new drive identity mismatch');
   const targets=sheetTargets(env.GOOGLE_SHEETS_TARGETS);
   const {results:rows}=await db.prepare('SELECT destination,sheet_row FROM registration_sheet_rows WHERE registration_seq=?').bind(q.seq).all();
   if(!rows.length)throw Error('no mapped sheet');
   const sheetToken=await googleAccessToken(env);
   for(const row of rows){
    const target=targets.find(t=>t.spreadsheetId+':'+t.sheet===row.destination&&t.kind===q.kind);
    if(!target)throw Error('sheet destination mismatch');
    const base='https://sheets.googleapis.com/v4/spreadsheets/'+target.spreadsheetId+'/values/';
    const range=c=>base+encodeURIComponent("'"+target.sheet+"'!"+c);
    const tenant=q.kind==='tenant',proofCol=tenant?'I':'G',idCol=tenant?'L':'I';
    const check=await req(range(proofCol+row.sheet_row+':'+idCol+row.sheet_row),sheetToken);
    if(!check.ok)throw Error('sheet read failed');
    const current=(await check.json()).values?.[0]??[];
    if(current[tenant?3:2]!==q.registration_id)throw Error('sheet registration mismatch');
    const previous=String(current[0]??'');
    if(previous!==link(fresh.drive_file_id)){
      if(previous!==link(q.old_drive_id))throw Error('unexpected proof link');
      const w=await req(range(proofCol+row.sheet_row)+'?valueInputOption=RAW',sheetToken,'PUT',{values:[[link(fresh.drive_file_id)]]});
      if(!w.ok)throw Error('sheet write failed');
    }
    const confirm=await req(range(proofCol+row.sheet_row+':'+idCol+row.sheet_row),sheetToken);
    const values=confirm.ok?(await confirm.json()).values?.[0]:null;
    if(values?.[0]!==link(fresh.drive_file_id)||values?.[tenant?3:2]!==q.registration_id)throw Error('sheet update not confirmed');
   }
   await db.prepare('UPDATE registration_paid_proof_replacements SET sheet_updated_at=COALESCE(sheet_updated_at,CURRENT_TIMESTAMP) WHERE id=?').bind(q.id).run();
   const old=await req(drive+q.old_drive_id+'?supportsAllDrives=true&fields=parents,appProperties',token);
   if(old.status!==404){
    if(!old.ok)throw Error('old drive metadata unavailable');
    const m=await old.json();
    if(!m.parents?.includes(folder)||m.appProperties?.registrationId!==q.registration_id||m.appProperties?.attachmentType!=='payment')throw Error('old drive identity mismatch');
    const deleted=await req(drive+q.old_drive_id+'?supportsAllDrives=true',token,'DELETE');
    if(!deleted.ok&&deleted.status!==404)throw Error('old drive deletion failed');
   }
   const gone=await req(drive+q.old_drive_id+'?supportsAllDrives=true&fields=id',token);
   if(gone.status!==404)throw Error('old drive deletion not confirmed');
   await env.REGISTRATION_DOCUMENTS.delete(q.old_key);
   if(await env.REGISTRATION_DOCUMENTS.head(q.old_key))throw Error('old object remains');
   await db.prepare('UPDATE registration_paid_proof_replacements SET completed_at=CURRENT_TIMESTAMP WHERE id=?').bind(q.id).run();
  }catch{console.warn('Confirmed payment proof replacement pending retry');}
 }
}
