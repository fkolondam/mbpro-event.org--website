import { withSheetMutex } from './sheet-mutex.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';

const label='Terverifikasi';
const norm=x=>String(x??'').trim().toLowerCase();
const quote=x=>"'"+x.replace(/'/g,"''")+"'";
export function referenceHasFinalStatus(grid){
 return grid.slice(1).some(r=>norm(r[6])===norm(label)|| (norm(grid[0]?.[6])==='catatan status akhir' && /^terverifikasi\s*=\s*finance:\s*sudah bayar\s*\+\s*admin:\s*disetujui\.?$/i.test(String(r[6]??'').trim())) || (norm(grid[0]?.[6])==='catatan status akhir' && norm(r[5])===norm(label) && String(r[6]??'').trim().length>0));
}
export function planFinalStatus(grid,mapping,kind){
 const tenant=kind==='tenant', [proof,initial,id,decision,admin]=tenant?[8,9,11,12,13]:[6,7,8,9,10];
 const h=grid[0]??[];
 if(!['status awal','catatan status awal'].includes(norm(h[initial]))||norm(h[id])!=='nomor pendaftaran'||norm(h[decision])!=='status pembayaran'||norm(h[admin])!=='verifikasi admin')throw Error('Unexpected payment status headers');
 const seen=new Set(),changes=[],rows=[],issues=[];
 const duplicates=new Set();
 for(const row of grid.slice(1)){if(row[id]){if(seen.has(row[id]))duplicates.add(row[id]);seen.add(row[id]);}}
 const known=new Set(mapping.map(r=>r.id));
 for(const r of mapping){
  const cells=grid[r.sheet_row-1]??[];
  if(cells[id]!==r.id||duplicates.has(r.id)){issues.push({id:r.id,issue:'row identity mismatch or duplicate'});continue;}
  const approved=cells[decision]==='Sudah Bayar'&&cells[admin]==='Disetujui';
  const paid=r.payment_status==='paid';
  const hasProof=Boolean(cells[proof])&&Boolean(r.has_proof);
  const eligible=approved&&paid&&hasProof&&!r.held;
  const initialValue=String(cells[initial]??'');
  rows.push({id:r.id,row:r.sheet_row,initial:initialValue,decision:String(cells[decision]??''),admin:String(cells[admin]??''),paid,proof:hasProof,card:Boolean(r.card),voucher:Boolean(r.voucher),eligible});
  if(approved&&!eligible)issues.push({id:r.id,issue:'approval without verified DB payment or proof'});
  if(paid&&!approved)issues.push({id:r.id,issue:'paid DB without both sheet approvals'});
  if(!eligible&&initialValue===label)issues.push({id:r.id,issue:'final status without matching approvals'});
  if(eligible&&initialValue!==label){
   if(initialValue.startsWith('=')){issues.push({id:r.id,issue:'status formula preserved'});continue;}
   changes.push({id:r.id,row:r.sheet_row,column:tenant?'J':'H'});
  }
 }
 for(const v of seen)if(!known.has(v))issues.push({id:v,issue:'sheet ID not in active DB mapping'});
 return {rows,changes,issues};
}
async function api(token,target,path,body){
 const res=await fetch(new Request('https://sheets.googleapis.com/v4/spreadsheets/'+target.spreadsheetId+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(15000)}));
 if(!res.ok)throw Error('Final sheet status API '+res.status);return res.json();
}
async function read(token,target,sheet=target.sheet,render='FORMULA'){
 return (await api(token,target,'/values/'+encodeURIComponent(quote(sheet))+'?valueRenderOption='+render)).values??[];
}
async function record(db,name,snapshot,once=false){
 // Completed maintenance records are audit snapshots only, never acquire the row-migration gate.
 const sql=once?"INSERT OR IGNORE INTO registration_sheet_maintenance(name,state,snapshot_json) VALUES(?,'complete',?)":"INSERT INTO registration_sheet_maintenance(name,state,snapshot_json) VALUES(?,'complete',?) ON CONFLICT(name) DO UPDATE SET snapshot_json=excluded.snapshot_json,updated_at=CURRENT_TIMESTAMP";
 await db.prepare(sql).bind(name,JSON.stringify(snapshot)).run();
}
export function syncFinalSheetStatus(env){
 return withSheetMutex(env,async()=>{
  if(env.REGISTRATION_LIVE!=='true')return;
  const db=env.REGISTRATION_DB,token=await googleAccessToken(env);
  for(const target of sheetTargets(env.GOOGLE_SHEETS_TARGETS)){
   const destination=target.spreadsheetId+':'+target.sheet;
   if(destination!==(target.kind==='tenant'?env.REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET:env.REGISTRATION_PAYMENT_REVIEW_SHEET))continue;
   const key='verified-status-v1-'+target.kind;
   const ref=await read(token,target,'REFERENSI','UNFORMATTED_VALUE');
   if(!referenceHasFinalStatus(ref)){await record(db,key,{error:'REFERENSI G missing Terverifikasi label',referenceFG:ref.slice(0,25).map(r=>[5,6].map(i=>String(r[i]??'').slice(0,150)))});continue;}
   const {results:mapping}=await db.prepare(`SELECT r.id,s.sheet_row,p.status payment_status,p.proof_key IS NOT NULL has_proof,c.card_code IS NOT NULL card,c.voucher_code IS NOT NULL voucher,
     EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=r.id) OR EXISTS(SELECT 1 FROM registration_payment_proof_audit a WHERE a.registration_id=r.id AND a.sheet_reset_at IS NULL) held
     FROM registrations r JOIN registration_sheet_rows s ON s.registration_seq=r.seq AND s.destination=?
     LEFT JOIN registration_payments p ON p.registration_id=r.id LEFT JOIN registration_cards c ON c.registration_id=r.id
     WHERE r.kind=? AND r.status NOT IN ('cancelled','rejected') ORDER BY s.sheet_row`).bind(destination,target.kind).all();
   let before;
   const initialGrid=await read(token,target);
   try{before=planFinalStatus(initialGrid,mapping,target.kind);}catch(e){await record(db,key,{error:String(e),headers:initialGrid[0]?.slice(0,16)});continue;}
   // The audit snapshot captures only operational status/IDs, never names, addresses, URLs or OAuth.
   await record(db,key+'-before',{reference:'REFERENSI!G',...before},true);
   if(before.changes.length){
    const fresh=planFinalStatus(await read(token,target),mapping,target.kind);
    if(JSON.stringify(fresh.changes)!==JSON.stringify(before.changes)){await record(db,key,{error:'Sheet changed before write; retry next cycle'});continue;}
    await api(token,target,'/values:batchUpdate',{valueInputOption:'RAW',data:fresh.changes.map(c=>({range:quote(target.sheet)+'!'+c.column+c.row,values:[[label]]}))});
   }
   const after=planFinalStatus(await read(token,target),mapping,target.kind);
   const verified=before.changes.every(c=>after.rows.some(r=>r.id===c.id&&r.row===c.row&&r.eligible&&r.initial===label));
   await record(db,key,{reference:'REFERENSI!G',updated:before.changes.length,verified,rows:after.rows,issues:after.issues,pending:after.changes.length});
   if(!verified)throw Error('Final status not verified');
  }
 },undefined);
}
