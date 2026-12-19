import { withSheetMutex } from './sheet-mutex.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';
const statusLabels=Array.from({length:5},(_,n)=>'Email terkirim '+n+'/4');
const invalidLabel='Email tidak diisi/tidak valid';
const oldInvalidLabels=['Tidak ada alamat','Format tidak valid'];
const validityLabels=['Belum dikirim',invalidLabel,'Dalam proses pengiriman','Pengiriman berhasil','Gagal terkirim (bounce)','Pengiriman tertahan/gagal'];
const descriptions=['Alamat diisi dengan format dasar yang valid, belum dikirim.','Alamat kosong atau format salah.','Dikirim atau sedang dicoba kembali; penerimaan belum dikonfirmasi.','Lark mengonfirmasi delivery ke penerima, bukan folder Inbox atau dibaca.','Pengiriman mengalami penolakan final (bounce).','Tertahan atau gagal karena kebijakan atau kendala teknis.'];
const waHeaders=['status wa','status whatsapp','notifikasi ke pendaftar'];
const norm=x=>String(x??'').trim().toLowerCase().replace(/\s+/g,' ');
const col=i=>{let s='';for(let n=i+1;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
const quote=x=>"'"+x.replace(/'/g,"''")+"'";
const validEmail=x=>/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x??'');
async function api(token,id,path='',body,method=body?'POST':'GET'){
 const r=await fetch(new Request('https://sheets.googleapis.com/v4/spreadsheets/'+id+path,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(12000)}));
 if(!r.ok)throw Error('sheet status API failed: '+r.status);return r.json();
}
async function rows(token,target){return (await api(token,target.spreadsheetId,'/values/'+encodeURIComponent(quote(target.sheet))+'?valueRenderOption=FORMULA')).values??[];}
export function planEmailColumns(grid,kind){
 const header=grid[0]??[], fixed=kind==='tenant'?16:13;
 const idIndex=kind==='tenant'?11:8;
 if(norm(header[idIndex])!=='nomor pendaftaran')throw Error('sheet identity column changed');
 const find=label=>header.findIndex(h=>norm(h)===norm(label));
 const status=find('Status Email'),validity=find('Validitas Email'),wa=header.findIndex(h=>waHeaders.includes(norm(h)));
 if(status!==-1||validity!==-1){
  if(status<fixed||validity<fixed||validity!==status+1)throw Error('email columns partially configured or unsafe');
  return {status,validity,insert:false,existing:true,wa,waiver:wa===status-1?null:'existing columns retained'};
 }
 const width=Math.max(fixed,...grid.map(r=>r.length));
 // Only insert after WA when all existing fixed-index columns are to its left.
 if(wa>=fixed)return {status:wa+1,validity:wa+2,insert:wa+1<width,existing:false,wa,waiver:null};
 return {status:width,validity:width+1,insert:false,existing:false,wa,waiver:'Status WA missing or in fixed-index columns; appended safely'};
}
async function layout(token,target,grid,properties){
 let p=planEmailColumns(grid,target.kind);
 if(!p.existing){
  const requests=[];
  if(p.insert)requests.push({insertDimension:{range:{sheetId:properties.sheetId,dimension:'COLUMNS',startIndex:p.status,endIndex:p.validity+1},inheritFromBefore:true}});
  else if(p.validity>=properties.gridProperties.columnCount)requests.push({appendDimension:{sheetId:properties.sheetId,dimension:'COLUMNS',length:p.validity+1-properties.gridProperties.columnCount}});
  requests.push({updateCells:{start:{sheetId:properties.sheetId,rowIndex:0,columnIndex:p.status},rows:[{values:[{userEnteredValue:{stringValue:'Status Email'}},{userEnteredValue:{stringValue:'Validitas Email'}}]}],fields:'userEnteredValue'}});
  requests.push(...[statusLabels,validityLabels].map((labels,i)=>({setDataValidation:{range:{sheetId:properties.sheetId,startRowIndex:1,endRowIndex:properties.gridProperties.rowCount,startColumnIndex:p.status+i,endColumnIndex:p.status+i+1},rule:{condition:{type:'ONE_OF_LIST',values:labels.map(userEnteredValue=>({userEnteredValue}))},strict:true,showCustomUi:true}}})));
  await api(token,target.spreadsheetId,':batchUpdate',{requests});
  grid=await rows(token,target);p=planEmailColumns(grid,target.kind);
 }else{
  // Reconcile the existing validity dropdown without moving any columns.
  await api(token,target.spreadsheetId,':batchUpdate',{requests:[{setDataValidation:{range:{sheetId:properties.sheetId,startRowIndex:1,endRowIndex:properties.gridProperties.rowCount,startColumnIndex:p.validity,endColumnIndex:p.validity+1},rule:{condition:{type:'ONE_OF_LIST',values:validityLabels.map(userEnteredValue=>({userEnteredValue}))},strict:true,showCustomUi:true}}}]});
 }
 return {grid,p};
}
async function reference(token,id,props){
 const target={spreadsheetId:id,sheet:props.title};let grid=await rows(token,target),header=grid[0]??[];
 const status=header.findIndex(x=>norm(x)==='status email'),valid=header.findIndex(x=>norm(x)==='validitas email');
 if(status<0||valid!==status+1)throw Error('Reference email headers unavailable');
 if(norm(header[valid+1])!=='keterangan'){
  await api(token,id,':batchUpdate',{requests:[{insertDimension:{range:{sheetId:props.sheetId,dimension:'COLUMNS',startIndex:valid+1,endIndex:valid+2},inheritFromBefore:true}},{updateCells:{start:{sheetId:props.sheetId,rowIndex:0,columnIndex:valid+1},rows:[{values:[{userEnteredValue:{stringValue:'Keterangan'}}]}],fields:'userEnteredValue'}}]});
  grid=await rows(token,target);header=grid[0]??[];
 }
 // Only overwrite the three system-managed reference columns.
 const managedHeight=Math.max(7,...grid.map((r,i)=>i>0&&(r[status]||r[valid])?i+1:0));
 const values=Array.from({length:managedHeight},(_,i)=>i===0?['Status Email','Validitas Email','Keterangan']:[statusLabels[i-1]??'',validityLabels[i-1]??'',descriptions[i-1]??'']);
 await api(token,id,':batchUpdate',{requests:[{updateCells:{start:{sheetId:props.sheetId,rowIndex:0,columnIndex:status},rows:values.map(r=>({values:r.map(stringValue=>({userEnteredValue:{stringValue}}))})),fields:'userEnteredValue'}},{updateCells:{start:{sheetId:props.sheetId,rowIndex:0,columnIndex:status},rows:[{values:[{note:'Tahap notifikasi tertinggi yang telah dikirim: 0 belum dikirim, 1 N01, 2 N02, 3 N03, 4 N04. Bukan jumlah pesan.'}]}],fields:'note'}}]});
 const wa=header.findIndex(x=>norm(x)==='status notif wa');
 if(!(props.protectedRanges??[]).some(x=>x.description==='FESPANG managed email reference')){
  await api(token,id,':batchUpdate',{requests:[{addProtectedRange:{protectedRange:{range:{sheetId:props.sheetId,startColumnIndex:status,endColumnIndex:valid+2},description:'FESPANG managed email reference',warningOnly:false,editors:{users:[],domainUsersCanEdit:false}}}}]});
 }
 return {sheet:props.title,status,valid,wa};
}
export function whatsappLink(value){
 let n=String(value??'').replace(/[^0-9]/g,'');
 if(n.startsWith('0'))n='62'+n.slice(1);
 else if(n.startsWith('8'))n='62'+n;
 return /^62[1-9][0-9]{7,12}$/.test(n)?'https://wa.me/'+n:'';
}
async function ensureParticipantHelpers(token,target,grid,props,ref){
 if(target.kind!=='peserta')return grid;
 let header=grid[0]??[],p=planEmailColumns(grid,target.kind);
 const link=header.findIndex(x=>norm(x)==='whatsapp link'),wa=header.findIndex(x=>waHeaders.includes(norm(x)));
 if(link>=0||wa>=0){if(link<13||wa!==link+1||p.status!==wa+1)throw Error('Participant helper layout not safe');return grid;}
 if(!p.existing)throw Error('Participant email header missing');
 await api(token,target.spreadsheetId,':batchUpdate',{requests:[{insertDimension:{range:{sheetId:props.sheetId,dimension:'COLUMNS',startIndex:p.status,endIndex:p.status+2},inheritFromBefore:true}},{updateCells:{start:{sheetId:props.sheetId,rowIndex:0,columnIndex:p.status},rows:[{values:['WhatsApp Link','Notifikasi ke Pendaftar'].map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}}]});
 return rows(token,target);
}
async function configureManagedColumns(token,target,grid,p,props,ref){
 const requests=[];
 const protect=(index,label)=>{
  if(index<0)return;
  const description='FESPANG managed '+label;
  const existing=(props.protectedRanges??[]).find(x=>x.description===description);
  if(!existing)requests.push({addProtectedRange:{protectedRange:{range:{sheetId:props.sheetId,startColumnIndex:index,endColumnIndex:index+1},description,warningOnly:false,editors:{users:[],domainUsersCanEdit:false}}}});
 };
 const validate=(index,source,end)=>{if(index>=0&&source>=0&&ref)requests.push({setDataValidation:{range:{sheetId:props.sheetId,startRowIndex:1,startColumnIndex:index,endColumnIndex:index+1},rule:{condition:{type:'ONE_OF_RANGE',values:[{userEnteredValue:'='+quote(ref.sheet)+'!'+col(source)+'2:'+col(source)+(end??'')}]},strict:true,showCustomUi:true}}});};
 protect(p.status,'Status Email');protect(p.validity,'Validitas Email');
 const header=grid[0]??[];
 for(const label of ['Nomor Pendaftaran','WhatsApp Link','Rendered Kartu Pendaftaran','Rendered Voucher'])protect(header.findIndex(x=>norm(x)===norm(label)),label);
 validate(p.status,ref?.status,6);validate(p.validity,ref?.valid,7);
 if(target.kind==='peserta')validate(p.wa,ref?.wa);
 if(requests.length)await api(token,target.spreadsheetId,':batchUpdate',{requests});
}
export function emailCells(row){
 const stage=Math.min(4,Math.max(0,Number(row.sent_stage)||0));
 if(!validEmail(row.email))return {status:statusLabels[0],validity:invalidLabel};
 const validity={pending:validityLabels[2],delivered:validityLabels[3],bounce:validityLabels[4],failed:validityLabels[5]}[row.delivery_state]??(stage?validityLabels[2]:validityLabels[0]);
 return {status:statusLabels[stage],validity};
}
export function syncEmailStatusSheets(env) {return withSheetMutex(env,()=>syncEmailStatusSheetsUnlocked(env),undefined);}
async function syncEmailStatusSheetsUnlocked(env){
 const targets=sheetTargets(env.GOOGLE_SHEETS_TARGETS);if(!targets.length)return;
 const token=await googleAccessToken(env),db=env.REGISTRATION_DB;
 const metadata=new Map(),references=new Map();
 for(const target of targets){
  if(!metadata.has(target.spreadsheetId)){
   const meta=await api(token,target.spreadsheetId,'?fields=sheets(properties(sheetId,title,gridProperties(columnCount,rowCount)),protectedRanges(protectedRangeId,description,range,warningOnly))');
   const sheets=meta.sheets.map(s=>({...s.properties,protectedRanges:s.protectedRanges??[]}));metadata.set(target.spreadsheetId,sheets);
   const ref=sheets.find(s=>norm(s.title)==='referensi');if(ref)references.set(target.spreadsheetId,await reference(token,target.spreadsheetId,ref));
  }
  const props=metadata.get(target.spreadsheetId).find(s=>s.title===target.sheet);if(!props)continue;
  const ref=references.get(target.spreadsheetId);
  let initial=await rows(token,target);
  if(target.kind==='peserta')initial=await ensureParticipantHelpers(token,target,initial,props,ref);
  const {grid,p}=await layout(token,target,initial,props);
  await configureManagedColumns(token,target,grid,p,props,ref);
  const destination=target.spreadsheetId+':'+target.sheet;

  const {results}=await db.prepare(`SELECT r.id,r.email,r.whatsapp,s.sheet_row,
   (SELECT MAX(CAST(substr(o.notification_type,3) AS INTEGER)) FROM registration_notification_outbox o JOIN registration_email_receipts e ON e.job_id=o.job_id LEFT JOIN registration_email_recipient_history h ON h.job_id=o.job_id WHERE o.registration_seq=r.seq AND (h.recipient IS NULL OR lower(h.recipient)=lower(r.email))) sent_stage,
   (SELECT d.state FROM registration_email_delivery d JOIN registration_notification_outbox o ON o.job_id=d.job_id WHERE o.registration_seq=r.seq AND lower(d.recipient)=lower(r.email) ORDER BY CASE d.state WHEN 'bounce' THEN 0 WHEN 'failed' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END,d.checked_at DESC LIMIT 1) delivery_state
   FROM registrations r JOIN registration_sheet_rows s ON s.registration_seq=r.seq AND s.destination=?
   WHERE r.kind=? AND r.status NOT IN ('cancelled','rejected')`).bind(destination,target.kind).all();
  const changes=[];const linkIndex=grid[0].findIndex(x=>norm(x)==='whatsapp link');const idIndex=target.kind==='tenant'?11:8;
  for(const r of results){const current=grid[r.sheet_row-1]??[];if(current[idIndex]!==r.id)continue;
   const {status,validity}=emailCells(r);
   if(target.kind==='peserta'&&linkIndex>=0&&whatsappLink(r.whatsapp)!==(current[linkIndex]??''))changes.push({range:quote(target.sheet)+'!'+col(linkIndex)+r.sheet_row,values:[[whatsappLink(r.whatsapp)]]});
   if(status!==current[p.status])changes.push({range:quote(target.sheet)+'!'+col(p.status)+r.sheet_row,values:[[status]]});
   if(validity!==current[p.validity])changes.push({range:quote(target.sheet)+'!'+col(p.validity)+r.sheet_row,values:[[validity]]});
  }
  if(changes.length)await api(token,target.spreadsheetId,'/values:batchUpdate',{valueInputOption:'RAW',data:changes});
  const verified=changes.length?await rows(token,target):grid;
  for(const r of results){
   const current=verified[r.sheet_row-1]??[];
   if(current[idIndex]!==r.id){if(current[idIndex])throw Error('Email row identity mismatch');continue;}
   const expected=emailCells(r,current[p.status],current[p.validity]);
   if(current[p.status]!==expected.status||current[p.validity]!==expected.validity)throw Error('Email status not verified');
  }
  await db.prepare('INSERT INTO registration_sheet_notification_layout(destination,status_column,validity_column,waiver) VALUES(?,?,?,?) ON CONFLICT(destination) DO UPDATE SET status_column=excluded.status_column,validity_column=excluded.validity_column,waiver=excluded.waiver,updated_at=CURRENT_TIMESTAMP').bind(destination,col(p.status),col(p.validity),p.waiver??null).run();
 }
}
// Clear only the old payment cells and two review cells, after exact ID match.
// A new proof cannot be approved by a stale review while reset is pending.
export function resetRejectedProofSheets(env) {return withSheetMutex(env,()=>resetRejectedProofSheetsUnlocked(env),undefined);}
async function resetRejectedProofSheetsUnlocked(env){
 const db=env.REGISTRATION_DB,targets=sheetTargets(env.GOOGLE_SHEETS_TARGETS);if(!targets.length)return;
 const {results}=await db.prepare(`SELECT a.audit_id,a.registration_id,r.kind,s.destination,s.sheet_row,p.registration_id AS new_proof
 FROM registration_payment_proof_audit a JOIN registrations r ON r.id=a.registration_id
 JOIN registration_sheet_rows s ON s.registration_seq=r.seq
 LEFT JOIN registration_payments p ON p.registration_id=r.id WHERE a.sheet_reset_at IS NULL ORDER BY a.audit_id`).all();
 if(!results.length)return;const token=await googleAccessToken(env);
 for(const a of results){
  const target=targets.find(t=>t.spreadsheetId+':'+t.sheet===a.destination&&t.kind===a.kind);if(!target)continue;
  const grid=await rows(token,target),tenant=a.kind==='tenant',idIndex=tenant?11:8;if(grid[a.sheet_row-1]?.[idIndex]!==a.registration_id)continue;
  const data=[{range:quote(target.sheet)+'!'+(tenant?'M':'J')+a.sheet_row+':'+(tenant?'N':'K')+a.sheet_row,values:[['Belum dicek','Belum dicek']]}];
  const fresh=await db.prepare('SELECT registration_id FROM registration_payments WHERE registration_id=?').bind(a.registration_id).first();
  if(!fresh)data.push({range:quote(target.sheet)+'!'+(tenant?'H':'F')+a.sheet_row+':'+(tenant?'J':'H')+a.sheet_row,values:[['','','Menunggu pembayaran']]});
  await api(token,target.spreadsheetId,'/values:batchUpdate',{valueInputOption:'RAW',data});
  if(!fresh)await db.prepare('UPDATE registration_sheet_exports SET payment_exported=0 WHERE registration_seq=(SELECT seq FROM registrations WHERE id=?) AND destination=?').bind(a.registration_id,a.destination).run();
  await db.prepare('UPDATE registration_payment_proof_audit SET sheet_reset_at=CURRENT_TIMESTAMP WHERE audit_id=? AND sheet_reset_at IS NULL').bind(a.audit_id).run();
 }
}
