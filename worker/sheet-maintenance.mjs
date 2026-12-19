import { sheetTargets } from './sheets.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { withSheetMutex } from './sheet-mutex.mjs';
const job='tenant-empty-row-35-v1', gap=35;
const blank=row=>!(row??[]).some(v=>v!==''&&v!=null);
export function rowMigrationState(grid, mapping) {
 if(String(grid[0]?.[11]).trim().toLowerCase()!=='nomor pendaftaran'||mapping.some(m=>m.sheet_row===gap)||!mapping.some(m=>m.sheet_row>gap))return 'mismatch';
 const matches=(shift)=>mapping.every(m=>grid[m.sheet_row-1-(shift&&m.sheet_row>gap?1:0)]?.[11]===m.id)
   &&grid.slice(1).every((r,i)=>!r[11]||mapping.some(m=>m.id===r[11]&&m.sheet_row-(shift&&m.sheet_row>gap?1:0)===i+2));
 if(blank(grid[gap-1])&&matches(false))return 'before';
 if(matches(true))return 'after';
 return 'mismatch';
}
async function api(token,target,path,body){
 const r=await fetch(new Request('https://sheets.googleapis.com/v4/spreadsheets/'+target.spreadsheetId+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(15000)}));
 if(!r.ok)throw Error('Sheets maintenance API '+r.status);return r.json();
}
export async function runSheetMaintenance(env) {
 const db=env.REGISTRATION_DB;
 const pending=await db.prepare('SELECT * FROM registration_sheet_maintenance WHERE name=? AND state IN (\'requested\',\'deleting\')').bind(job).first();
 if(!pending)return;
 return withSheetMutex(env,async()=>{
  const entry=await db.prepare('SELECT * FROM registration_sheet_maintenance WHERE name=?').bind(job).first();
  if(!['requested','deleting'].includes(entry?.state))return;
  // Never mutate staging or infer another destination.
  const targets=sheetTargets(env.GOOGLE_SHEETS_TARGETS).filter(t=>t.kind==='tenant'&&t.spreadsheetId+':'+t.sheet===env.REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET);
  if(env.REGISTRATION_LIVE!=='true'||targets.length!==1)throw Error('maintenance target unavailable');
  const target=targets[0],destination=target.spreadsheetId+':'+target.sheet;
  const {results:map}=await db.prepare('SELECT s.registration_seq,s.sheet_row,r.id,s.export_lease_until FROM registration_sheet_rows s JOIN registrations r ON r.seq=s.registration_seq WHERE destination=? ORDER BY sheet_row').bind(destination).all();
  if(map.some(m=>m.export_lease_until>Date.now()))return;
  const token=await googleAccessToken(env);
  const read=async()=>(await api(token,target,'/values/'+encodeURIComponent("'"+target.sheet+"'")+'?valueRenderOption=FORMULA')).values??[];
  const block=async(reason)=>db.prepare("UPDATE registration_sheet_maintenance SET state='blocked',reason=?,updated_at=CURRENT_TIMESTAMP WHERE name=?").bind(reason,job).run();
  const identity=map.map(({registration_seq,sheet_row,id})=>({registration_seq,sheet_row,id}));
  let grid=await read(),state=rowMigrationState(grid,identity);
  if(entry.state==='requested'){
   if(state!=='before')return block('initial mapping or empty row not verified');
   await db.prepare("UPDATE registration_sheet_maintenance SET state='deleting',snapshot_json=?,updated_at=CURRENT_TIMESTAMP WHERE name=? AND state='requested'").bind(JSON.stringify({destination,mapping:identity}),job).run();
  }else{
   const prior=JSON.parse(entry.snapshot_json??'null');
   if(prior?.destination!==destination||JSON.stringify(prior.mapping)!==JSON.stringify(identity))return block('mapping changed after snapshot');
  }
  if(state==='before'){
   const meta=await api(token,target,'?fields=sheets(properties(sheetId,title))');
   const sheetId=meta.sheets.find(s=>s.properties.title===target.sheet)?.properties.sheetId;
   if(!Number.isInteger(sheetId))return block('sheet identity not verified');
   // Re-read immediately before the external deletion.
   if(rowMigrationState(await read(),identity)!=='before')return block('sheet changed before delete');
   await api(token,target,':batchUpdate',{requests:[{deleteDimension:{range:{sheetId,dimension:'ROWS',startIndex:gap-1,endIndex:gap}}}]});
   grid=await read();state=rowMigrationState(grid,identity);
  }
  if(state!=='after')return block('post-delete sheet mapping not verified');
  const updates=identity.filter(m=>m.sheet_row>gap).map(m=>db.prepare('UPDATE registration_sheet_rows SET sheet_row=? WHERE destination=? AND registration_seq=? AND sheet_row=?').bind(m.sheet_row-1,destination,m.registration_seq,m.sheet_row));
  // In ascending order each new row is free; D1 batch is atomic.
  await db.batch([...updates,db.prepare("UPDATE registration_sheet_maintenance SET state='complete',reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE name=? AND state='deleting'").bind(job)]);
 },undefined,true);
}
