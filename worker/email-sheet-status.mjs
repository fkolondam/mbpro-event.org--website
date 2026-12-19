import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';
const statusLabels=Array.from({length:5},(_,n)=>'Email terkirim '+n+'/4');
const invalidLabel='Email tidak diisi/tidak valid';
const oldInvalidLabels=['Tidak ada alamat','Format tidak valid'];
const validityLabels=['Belum diuji',invalidLabel,'Terkirim — penerimaan belum terkonfirmasi','Gagal terkirim (bounce)','Terverifikasi manual'];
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
 const status=find('Status Email'),validity=find('Validitas Email'),wa=header.findIndex(h=>['status wa','status whatsapp'].includes(norm(h)));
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
 const target={spreadsheetId:id,sheet:props.title};const grid=await rows(token,target);const header=grid[0]??[];
 for(const [label,list] of [['Status Email',statusLabels],['Validitas Email',validityLabels]]){
  let index=header.findIndex(h=>norm(h)===norm(label));
  if(index!==-1){
   // Only migrate the exact labels previously created by this integration.
   if(label==='Validitas Email'){
    const old=grid.map((row,i)=>i>0&&oldInvalidLabels.includes(row[index])?i:-1).filter(i=>i>=0);
    const present=grid.some((row,i)=>i>0&&row[index]===invalidLabel);
    const req=old.map((i,n)=>({updateCells:{start:{sheetId:props.sheetId,rowIndex:i,columnIndex:index},rows:[{values:[!present&&n===0?{userEnteredValue:{stringValue:invalidLabel}}:{}]}],fields:'userEnteredValue'}}));
    if(!present&&!old.length){
     const i=grid.findIndex((row,i)=>i>0&&!row[index]);
     if(i===-1)throw Error('No available validity reference cell');
     req.push({updateCells:{start:{sheetId:props.sheetId,rowIndex:i,columnIndex:index},rows:[{values:[{userEnteredValue:{stringValue:invalidLabel}}]}],fields:'userEnteredValue'}});
    }
    if(req.length)await api(token,id,':batchUpdate',{requests:req});
   }
   continue;
  }
  index=Math.max(header.length,...grid.map(r=>r.length));
  const req=[];if(index>=props.gridProperties.columnCount)req.push({appendDimension:{sheetId:props.sheetId,dimension:'COLUMNS',length:1+index-props.gridProperties.columnCount}});
  req.push({updateCells:{start:{sheetId:props.sheetId,rowIndex:0,columnIndex:index},rows:[label,...list].map(stringValue=>({values:[{userEnteredValue:{stringValue}}]})),fields:'userEnteredValue'}});
  await api(token,id,':batchUpdate',{requests:req});header[index]=label;
 }
}
// Status is counted only from positive Sent evidence, never draft existence.
// Preserve manual higher progress or manual validity/bounce decisions.
export function emailCells(row,currentStatus,currentValidity){
 const count=Math.min(4,Number(row.sent_count)||0);
 const valid=validEmail(row.email);
 const manual=valid?statusLabels.indexOf(currentStatus):0;
 const status=statusLabels[Math.max(count,manual,0)];
 const inferred=!valid?invalidLabel:Math.max(count,manual)>0?'Terkirim — penerimaan belum terkonfirmasi':'Belum diuji';
 const validity=!valid?invalidLabel:(!currentValidity||['Belum diuji',invalidLabel,...oldInvalidLabels].includes(currentValidity))?inferred:currentValidity;
 return {status,validity};
}
export async function syncEmailStatusSheets(env){
 const targets=sheetTargets(env.GOOGLE_SHEETS_TARGETS);if(!targets.length)return;
 const token=await googleAccessToken(env),db=env.REGISTRATION_DB;
 const metadata=new Map();
 for(const target of targets){
  if(!metadata.has(target.spreadsheetId)){
   const meta=await api(token,target.spreadsheetId,'?fields=sheets(properties(sheetId,title,gridProperties(columnCount,rowCount)))');
   const sheets=meta.sheets.map(s=>s.properties);metadata.set(target.spreadsheetId,sheets);
   const ref=sheets.find(s=>norm(s.title)==='referensi');if(ref)await reference(token,target.spreadsheetId,ref);
  }
  const props=metadata.get(target.spreadsheetId).find(s=>s.title===target.sheet);if(!props)continue;
  const {grid,p}=await layout(token,target,await rows(token,target),props);
  const destination=target.spreadsheetId+':'+target.sheet;

  const {results}=await db.prepare(`SELECT r.id,r.email,s.sheet_row,
   (SELECT COUNT(DISTINCT o.notification_type) FROM registration_notification_outbox o JOIN registration_email_receipts e ON e.job_id=o.job_id WHERE o.registration_seq=r.seq) sent_count
   FROM registrations r JOIN registration_sheet_rows s ON s.registration_seq=r.seq AND s.destination=?
   WHERE r.kind=? AND r.status NOT IN ('cancelled','rejected')`).bind(destination,target.kind).all();
  const changes=[];const idIndex=target.kind==='tenant'?11:8;
  for(const r of results){const current=grid[r.sheet_row-1]??[];if(current[idIndex]!==r.id)continue;
   const {status,validity}=emailCells(r,current[p.status],current[p.validity]);
   if(status!==current[p.status])changes.push({range:quote(target.sheet)+'!'+col(p.status)+r.sheet_row,values:[[status]]});
   if(validity!==current[p.validity])changes.push({range:quote(target.sheet)+'!'+col(p.validity)+r.sheet_row,values:[[validity]]});
  }
  if(changes.length)await api(token,target.spreadsheetId,'/values:batchUpdate',{valueInputOption:'RAW',data:changes});
  const verified=changes.length?await rows(token,target):grid;
  for(const r of results){
   if(validEmail(r.email))continue;
   const current=verified[r.sheet_row-1]??[];
   if(current[idIndex]!==r.id)throw Error('Invalid email row identity mismatch');
   const expected=emailCells(r,current[p.status],current[p.validity]);
   if(current[p.status]!==expected.status||current[p.validity]!==expected.validity)throw Error('Invalid email status not verified');
  }
  await db.prepare('INSERT INTO registration_sheet_notification_layout(destination,status_column,validity_column,waiver) VALUES(?,?,?,?) ON CONFLICT(destination) DO UPDATE SET status_column=excluded.status_column,validity_column=excluded.validity_column,waiver=excluded.waiver,updated_at=CURRENT_TIMESTAMP').bind(destination,col(p.status),col(p.validity),p.waiver??null).run();
 }
}
// Clear only the old payment cells and two review cells, after exact ID match.
// A new proof cannot be approved by a stale review while reset is pending.
export async function resetRejectedProofSheets(env){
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
