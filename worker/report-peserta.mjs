import { withSheetMutex } from './sheet-mutex.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';
export const TITLE='REPORT PESERTA';
const quote=s=>"'"+s.replace(/'/g,"''")+"'";
const norm=s=>String(s??'').trim().toLowerCase();
const active=r=>!['rejected','cancelled'].includes(r.status);
const emailOK=s=>/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s??'');
const waOK=s=>{let n=String(s??'').replace(/[^0-9]/g,'');if(n.startsWith('0'))n='62'+n.slice(1);else if(n.startsWith('8'))n='62'+n;return /^62[1-9][0-9]{7,12}$/.test(n);};
const positive=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
export function amountFor(r,fee){
 return positive(r.payment_amount)??(!r.simulation?positive(r.quote_amount):null)??positive(fee);
}
export function summarize(rows,grid,fee,kind){
 const ix=kind==='tenant'?[8,9,11,12,13]:[6,7,8,9,10];
 const [proof,initial,id,decision,admin]=ix;
 const h=grid[0]??[];
 if(norm(h[id])!=='nomor pendaftaran'||!['status awal','catatan status awal'].includes(norm(h[initial]))||norm(h[decision])!=='status pembayaran'||norm(h[admin])!=='verifikasi admin')throw Error('Unexpected review headers '+kind);
 const m=Object.fromEntries([17,18,19,20,21,22,24,25,26,27,28,29,30,31,32,35,36,37,40,41,42,48,51,52,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,70,71].map(i=>[i,0]));
 const byId=new Map(); const known=new Set(rows.map(r=>r.id)); 
 grid.slice(1).forEach((r,i)=>{if(!r[id])return;const arr=byId.get(r[id])??[];arr.push(i+2);byId.set(r[id],arr);m[24]++;if(!known.has(r[id]))m[27]++;});
 for(const a of byId.values())if(a.length>1)m[28]+=a.length-1;
 for(const r of rows){
  m[17]++;const paid=r.payment_status==='paid',pending=r.payment_status==='pending_payment_verification';
  const amount=amountFor(r,fee);
  if(!active(r)){m[19]++;if(paid){m[32]++;m[42]+=positive(r.payment_amount)??0;}else if(amount!==null)m[41]+=amount;continue;}
  m[18]++;const cells=grid[r.sheet_row-1]??[];
  const matched=cells[id]===r.id&&byId.get(r.id)?.length===1;
  if(matched)m[25]++;else m[26]++;
  const hasProof=Boolean(r.has_proof),approved=cells[decision]==='Sudah Bayar'&&cells[admin]==='Disetujui';
  if(matched&&(paid!==approved||(!paid&&pending!==pendingStatus.some(x=>norm(x)===norm(cells[initial])))||((cells[initial]==='Terverifikasi')!== (paid&&approved&&hasProof&&!!cells[proof]&&!r.held))||hasProof!==!!cells[proof]))m[29]++;
  if(paid){m[20]++;m[35]+=positive(r.payment_amount)??0;if(!r.card||!r.voucher)m[30]++;}
  else if(pending){m[21]++;m[36]+=amount??0;}else{m[22]++;m[37]+=amount??0;}
  if((paid||pending)&&!hasProof)m[31]++;
  if(amount===null || (paid&&positive(r.payment_amount)===null))m[40]++;
  if(!positive(r.payment_amount)&&(r.simulation||!positive(r.quote_amount))&&amount!==null)m[48]++;
  const e=emailOK(r.email),w=waOK(r.whatsapp),stage=Number(r.sent_stage)||0;
  if(!e)m[51]++;else if(stage===0)m[52]++;
  if(e&&stage>=1&&stage<=4)m[53+stage]++;
  if(e&&r.delivery_state==='bounce')m[58]++;
  if(e&&r.delivery_state==='failed')m[59]++;
  if(e&&r.delivery_state==='delivered')m[60]++;
  if(e&&r.delivery_state==='pending')m[61]++;
  if(!w)m[62]++;
  if(hasProof)m[63]++;
  if(r.card)m[64]++;
  if(r.voucher)m[65]++;
  if(r.audit)m[66]++;
  if(r.ktp_exported)m[67]++;
  if(r.card_exported&&r.voucher_exported)m[68]++;
  if(paid&&stage<4)m[70]++;
  if(!paid&&!e&&!w)m[71]++;
 }
 return m;
}
const rowspec={
17:['Total pendaftaran DB','Audit DB, termasuk nonaktif'],18:['Pendaftaran aktif','Sheet; tidak termasuk dibatalkan/ditolak'],19:['Dibatalkan / ditolak','Di luar proyeksi aktif'],20:['Pembayaran terverifikasi','Status awal: Terverifikasi'],21:['Menunggu verifikasi','Status awal: Dalam Verifikasi'],22:['Menunggu pembayaran','Status awal: Menunggu Pembayaran'],23:['Tingkat konversi pembayaran','Lunas ÷ pendaftaran aktif'],
24:['Baris Sheet ber-ID','Termasuk duplikat'],25:['Baris aktif cocok dengan DB','ID dan pointer cocok unik'],26:['Baris aktif tidak cocok','ID hilang / pointer berbeda'],27:['Baris Sheet tanpa ID DB','Perlu pemeriksaan'],28:['Duplikat ID tambahan','Di luar kemunculan pertama'],29:['Relasi status/bukti tidak cocok','Hanya ID cocok'],30:['Lunas tanpa kartu / voucher','Perlu pemeriksaan'],31:['Pembayaran tanpa bukti aktif','DB paid / pending'],32:['Lunas tetapi nonaktif','Perlu pemeriksaan'],
35:['Pembayaran terverifikasi (aktif)','Nominal Pendaftaran di Sheet'],36:['Menunggu verifikasi','Bukti belum dikonfirmasi'],37:['Menunggu pembayaran','Belum ada pembayaran'],38:['Potensi maksimum diketahui','Jika semua pendaftar aktif bayar'],39:['Potensi pembayaran belum terealisasi','Menunggu verifikasi + menunggu pembayaran'],40:['Nominal tidak diketahui (#)','Nominal lunas kosong / tarif tidak tersedia'],41:['Potensi nonaktif belum lunas','Pelengkap DB; di luar potensi aktif'],42:['Pembayaran nonaktif','Pelengkap DB; terpisah dari aktif'],43:['Peluang bayar: bukti pending','Asumsi yang dapat diubah'],44:['Peluang bayar: belum bayar','Asumsi yang dapat diubah'],45:['Proyeksi pendapatan aktif','Lunas + peluang tertimbang'],46:['Potensi tidak terealisasi','Maksimum dikurangi proyeksi'],47:['Porsi potensi belum terverifikasi','Belum terverifikasi ÷ maksimum'],48:['Nominal estimasi tarif saat ini (#)','Nominal Sheet kosong; estimasi'],
51:['Email kosong / format salah','Bukan validasi mailbox'],52:['Email layak, belum dikirim','Format dasar valid'],54:['Email tahap N01','Tahap terakhir tercatat'],55:['Email tahap N02','Tahap terakhir tercatat'],56:['Email tahap N03','Tahap terakhir tercatat'],57:['Email tahap N04','Tahap terakhir tercatat'],58:['Email bounce','Status delivery terburuk aktif'],59:['Email tertahan / gagal','Status delivery terburuk aktif'],60:['Email delivery berhasil','Bukan konfirmasi inbox'],61:['Email penerimaan belum pasti','Provider pending'],62:['WhatsApp kosong / format salah','Format dasar Indonesia'],63:['Bukti pembayaran aktif','Keberadaan, bukan keaslian'],64:['Kartu tersedia di Sheet','Link kartu tercatat'],65:['Voucher tersedia di Sheet','Link voucher tercatat'],66:['Pernah ada bukti ditolak','Riwayat audit DB; bisa sudah diperbaiki'],67:['KTP tercatat di Sheet','Link KTP tercatat'],68:['Kartu dan voucher di Sheet','Kedua link tercatat'],69:['Status aktif tidak dikenal','Perlu cek Status Awal'],70:['Lunas, N04 belum tercatat','Prioritas notifikasi'],71:['Belum lunas, tanpa kontak layak','Pelengkap DB: email dan WA tidak layak']
};
const calculated=new Set([23,38,39,43,44,45,46,47]);
const currency=new Set([35,36,37,38,39,41,42,45,46]);
const rate=new Set([23,43,44,47]);
const formulas=(r,c)=>({23:`=IFERROR(${c}20/${c}18,"n.a.")`,38:`=SUM(${c}35:${c}37)`,39:`=SUM(${c}36:${c}37)`,45:`=IF(OR($J$43="",$J$44="",$J$43<0,$J$43>1,$J$44<0,$J$44>1,${c}40>0,${c}69>0),"n.a.",${c}35+${c}36*$J$43+${c}37*$J$44)`,46:`=IF(${c}45="n.a.","n.a.",${c}38-${c}45)`,47:`=IFERROR(${c}39/${c}38,"n.a.")`})[r];
const color=h=>({red:parseInt(h.slice(0,2),16)/255,green:parseInt(h.slice(2,4),16)/255,blue:parseInt(h.slice(4,6),16)/255});
const palette={ink:color('193A2C'),muted:color('49645A'),dark:color('175641'),green:color('E7F4EA'),cream:color('FFF1D6'),blue:color('E5EEF4'),rust:color('FBE6E0'),gray:color('F4F7F5'),white:color('FFFFFF'),line:color('DCE6DF'),input:color('FFF1C4'),inputText:color('204B93')};
const range=(id,r1,r2,c1,c2)=>({sheetId:id,startRowIndex:r1-1,endRowIndex:r2,startColumnIndex:c1-1,endColumnIndex:c2});
const value=v=>typeof v==='number'?{numberValue:v}:typeof v==='string'&&v.startsWith('=')?{formulaValue:v}:{stringValue:String(v??'')};
const cell=(id,r,c,v)=>({updateCells:{start:{sheetId:id,rowIndex:r-1,columnIndex:c-1},rows:[{values:[{userEnteredValue:value(v)}]}],fields:'userEnteredValue'}});
const merge=(id,r1,r2,c1,c2)=>({mergeCells:{range:range(id,r1,r2,c1,c2),mergeType:'MERGE_ALL'}});
const format=(id,r1,r2,c1,c2,f)=>({repeatCell:{range:range(id,r1,r2,c1,c2),cell:{userEnteredFormat:f},fields:'userEnteredFormat('+Object.keys(f).join(',')+')'}});
const px=(id,dim,start,end,pixelSize)=>({updateDimensionProperties:{range:{sheetId:id,dimension:dim,startIndex:start-1,endIndex:end},properties:{pixelSize},fields:'pixelSize'}});
const font=(color=palette.ink,bold=false,fontSize=10)=>({fontFamily:'Roboto',foregroundColor:color,bold,fontSize});
const num={type:'NUMBER',pattern:'#,##0'};
const rp={type:'CURRENCY',pattern:'"Rp" #,##0;("Rp" #,##0);"-"'};
const pct={type:'PERCENT',pattern:'0.0%'};
const span=(id,start,end,col)=>({sourceRange:{sources:[range(id,start,end,col,col)]}});
function chart(id,title,type,start,end,label,series,row,col,w,h,axisTitle){
 return {addChart:{chart:{spec:{title,titleTextFormat:{fontFamily:'Roboto',fontSize:12,bold:true,foregroundColor:palette.ink},backgroundColor:palette.white,basicChart:{chartType:type,legendPosition:series.length>1?'BOTTOM_LEGEND':'NO_LEGEND',axis:[{position:'BOTTOM_AXIS'},{position:'LEFT_AXIS',title:axisTitle,viewWindowOptions:{viewWindowMode:'EXPLICIT',viewWindowMin:0}}],domains:[{domain:span(id,start,end,label)}],series:series.map((s,i)=>({series:span(id,start,end,s),targetAxis:'LEFT_AXIS',color:i===0?palette.dark:color('D19B39')})),headerCount:series.length>1?1:0}},position:{overlayPosition:{anchorCell:{sheetId:id,rowIndex:row-1,columnIndex:col-1},widthPixels:w,heightPixels:h}}}}};
}
function cardRequests(id,existing){
 const q=[];
 if(existing)q.push({unmergeCells:{range:range(id,13,13,2,13)}});
 const cards=[[5,2,'▦ Pendaftaran aktif','=J18',num,palette.blue],[5,5,'✓ Pembayaran terverifikasi','=J20',num,palette.green],[5,8,'↗ Konversi pembayaran','=J23',pct,palette.green],[5,11,'Rp Pembayaran terverifikasi','=J35',rp,palette.green],[9,2,'Rp Potensi maksimum diketahui','=J38',rp,palette.blue],[9,5,'◷ Menunggu verifikasi','=J36',rp,palette.cream],[9,8,'◷ Menunggu pembayaran','=J37',rp,palette.cream],[9,11,'Rp Potensi belum terealisasi','=J39',rp,palette.rust],[12,2,'↗ Proyeksi pendapatan','=J45',rp,palette.green],[12,5,'! Potensi tidak terealisasi','=J46',rp,palette.rust],[12,8,'◷ Pendaftar menunggu verifikasi','=J21',num,palette.cream],[12,11,'◷ Pendaftar menunggu pembayaran','=J22',num,palette.cream]];
 for(const [r,c,l,v,n,bg] of cards){if(!existing||r===12)q.push(merge(id,r,r,c,c+2),merge(id,r+1,r+2,c,c+2));q.push(cell(id,r,c,l),cell(id,r+1,c,v),format(id,r,r+2,c,c+2,{backgroundColor:bg,textFormat:font(),horizontalAlignment:'CENTER',verticalAlignment:'MIDDLE',wrapStrategy:'WRAP',borders:{left:{style:'SOLID',color:palette.white},right:{style:'SOLID',color:palette.white}}}),format(id,r,r,c,c+2,{textFormat:font(palette.muted,true,10)}),format(id,r+1,r+2,c,c+2,{textFormat:font(palette.ink,true,18),numberFormat:n}),px(id,'ROWS',r,r,31));}
 if(existing)for(const [c,end] of [[2,5],[6,7],[8,9],[10,11],[12,13]])q.push(merge(id,69,69,c,end));
 q.push(merge(id,72,72,2,13),cell(id,72,2,'Proyeksi adalah skenario. Nominal kosong yang belum dibayar memakai tarif saat ini; data DB hanya untuk audit/pelengkap.'),format(id,72,72,2,13,{textFormat:{...font(palette.muted),italic:true},wrapStrategy:'WRAP'}),px(id,'ROWS',72,72,30));
 if(existing)q.push(format(id,69,69,2,13,{backgroundColor:palette.gray,textFormat:font(),wrapStrategy:'WRAP'}),px(id,'ROWS',69,69,31),{addConditionalFormatRule:{index:0,rule:{ranges:[range(id,69,69,10,10)],booleanRule:{condition:{type:'NUMBER_GREATER',values:[{userEnteredValue:'0'}]},format:{backgroundColor:palette.rust,textFormat:{foregroundColor:color('9A3026'),bold:true}}}}}});
 return q;
}
export function amountAudit(rows,grid){
 const header=grid[0]??[],id=header.findIndex(x=>norm(x)==='nomor pendaftaran'),amount=header.findIndex(x=>norm(x)==='nominal pendaftaran');
 const mismatches=[];
 for(const r of rows){if(!active(r)||r.payment_status!=='paid'||grid[r.sheet_row-1]?.[id]!==r.id)continue;
  const expected=positive(r.payment_amount),actual=positive(grid[r.sheet_row-1]?.[amount]);
  if(expected!==actual)mismatches.push({id:r.id,db:expected,sheet:actual});
 }
 return mismatches;
}
function financialAuditLayout(id){
 const q=[merge(id,8,8,2,13),format(id,8,8,2,13,{backgroundColor:palette.cream,textFormat:font(palette.ink,true),wrapStrategy:'WRAP'}),px(id,'ROWS',8,8,30),merge(id,120,120,2,13),cell(id,120,2,'06  Audit nominal Sheet–DB'),format(id,120,120,2,13,{backgroundColor:palette.dark,textFormat:font(palette.white,true,11)}),px(id,'ROWS',120,120,29)];
 for(let r=121;r<=125;r++){for(const [c,end] of [[2,5],[6,7],[8,9],[10,11],[12,13]])q.push(merge(id,r,r,c,end));q.push(format(id,r,r,2,13,{backgroundColor:r%2===0?palette.gray:palette.white,textFormat:font(),wrapStrategy:'WRAP'}),px(id,'ROWS',r,r,31));if(r>121)q.push(format(id,r,r,6,11,{horizontalAlignment:'RIGHT',numberFormat:r===125?num:rp}));}
 for(const [c,t] of [[2,'Metrik audit'],[6,'PESERTA'],[8,'TENANT'],[10,'GABUNGAN'],[12,'Keterangan']])q.push(cell(id,121,c,t),format(id,121,121,c,c==2?5:c+1,{textFormat:font(palette.ink,true),horizontalAlignment:'CENTER'}));
 for(const [r,l,n] of [[122,'Pembayaran terverifikasi DB','Nilai payment_amount DB'],[123,'Nominal pendaftaran terverifikasi Sheet','Nilai nominal dari sheet'],[124,'Selisih nominal Sheet – DB','Bukan koreksi otomatis'],[125,'Record lunas berbeda nominal','ID sama; perlu rekonsiliasi']])q.push(cell(id,r,2,l),cell(id,r,12,n));
 q.push({addConditionalFormatRule:{index:0,rule:{ranges:[range(id,124,124,10,10)],booleanRule:{condition:{type:'CUSTOM_FORMULA',values:[{userEnteredValue:'=ABS(J124)>0'}]},format:{backgroundColor:palette.rust,textFormat:{foregroundColor:color('9A3026'),bold:true}}}}}},{addConditionalFormatRule:{index:0,rule:{ranges:[range(id,125,125,10,10)],booleanRule:{condition:{type:'NUMBER_GREATER',values:[{userEnteredValue:'0'}]},format:{backgroundColor:palette.rust,textFormat:{foregroundColor:color('9A3026'),bold:true}}}}}});
 return q;
}
export function buildReportLayout(id){
 const q=[{addSheet:{properties:{sheetId:id,title:TITLE,gridProperties:{rowCount:140,columnCount:13,hideGridlines:true},tabColorStyle:{rgbColor:palette.dark}}}},
  px(id,'COLUMNS',1,1,22),px(id,'COLUMNS',2,13,92),px(id,'ROWS',5,120,23),
  format(id,2,120,2,13,{backgroundColor:palette.white,textFormat:font(),verticalAlignment:'MIDDLE'}),
  merge(id,2,2,2,13),cell(id,2,2,'FESPANG 2026 | Dashboard registrasi'),format(id,2,2,2,13,{textFormat:font(palette.dark,true,14),borders:{bottom:{style:'SOLID',color:palette.line}}}),px(id,'ROWS',2,2,33),
  merge(id,3,3,2,5),cell(id,3,2,TITLE),merge(id,3,3,6,13),format(id,3,3,2,13,{textFormat:font(palette.muted,false,10)}),px(id,'ROWS',3,3,25)];
 q.push(...cardRequests(id,false),...financialAuditLayout(id));
 const section=(r,label)=>{q.push(merge(id,r,r,2,13),cell(id,r,2,label),format(id,r,r,2,13,{backgroundColor:palette.dark,textFormat:font(palette.white,true,11)}),px(id,'ROWS',r,r,29));};
 const header=r=>{for(const [c,end,t] of [[2,5,'Metrik'],[6,7,'PESERTA'],[8,9,'TENANT'],[10,11,'GABUNGAN'],[12,13,'Keterangan']])q.push(merge(id,r,r,c,end),cell(id,r,c,t));q.push(format(id,r,r,2,13,{backgroundColor:palette.gray,textFormat:font(palette.ink,true),horizontalAlignment:'CENTER'}));};
 section(15,'01  Status global dan integritas Sheet–DB');header(16);
 section(33,'02  Pembayaran dan proyeksi pendapatan (IDR)');header(34);
 section(49,'03  Validitas kontak, dokumen dan tindak lanjut');header(50);
 for(const [k,[label,note]] of Object.entries(rowspec)){const r=+k;for(const [c,end] of [[2,5],[6,7],[8,9],[10,11],[12,13]])q.push(merge(id,r,r,c,end));q.push(cell(id,r,2,label),cell(id,r,12,note),format(id,r,r,2,13,{backgroundColor:r%2===0?palette.gray:palette.white}),format(id,r,r,6,11,{horizontalAlignment:'RIGHT',numberFormat:currency.has(r)?rp:rate.has(r)?pct:num}),format(id,r,r,12,13,{textFormat:font(palette.muted),wrapStrategy:'WRAP'}),px(id,'ROWS',r,r,31));
  if(r===43||r===44){q.push(cell(id,r,10,r===43?0.8:0.3),format(id,r,r,10,11,{backgroundColor:palette.input,textFormat:font(palette.inputText,true),numberFormat:pct}),{setDataValidation:{range:range(id,r,r,10,10),rule:{condition:{type:'NUMBER_BETWEEN',values:[{userEnteredValue:'0'},{userEnteredValue:'1'}]},strict:true,showCustomUi:true,inputMessage:'Masukkan peluang 0%–100%'}}});}
  else for(const [c,a] of [[6,'F'],[8,'H'],[10,'J']]){const f=calculated.has(r)?formulas(r,a):a==='J'?`=SUM(F${r},H${r})`:null;if(f)q.push(cell(id,r,c,f));}
  if([18,20,23,35,38,39,45,46,70,71].includes(r))q.push(format(id,r,r,2,13,{textFormat:font(palette.ink,true)}));
 }
 for(const r of [26,27,28,29,30,31,32,40,51,58,59,62,69,70,71])q.push({addConditionalFormatRule:{index:0,rule:{ranges:[range(id,r,r,10,10)],booleanRule:{condition:{type:'NUMBER_GREATER',values:[{userEnteredValue:'0'}]},format:{backgroundColor:palette.rust,textFormat:{foregroundColor:color('9A3026'),bold:true}}}}}});
 section(73,'04  Grafik pembayaran');
 q.push(chart(id,'Status pembayaran aktif (pendaftar)','COLUMN',20,22,2,[10],74,2,550,260,'Pendaftar'),chart(id,'Komposisi nominal pendaftaran aktif (Rp)','COLUMN',35,37,2,[10],74,8,550,260,'IDR'));
 section(87,'05  Perkembangan registrasi 14 hari terakhir (WIB)');
 for(const [c,end,t] of [[2,5,'Tanggal'],[6,7,'PESERTA'],[8,9,'TENANT'],[10,11,'GABUNGAN'],[12,13,'Keterangan']])q.push(merge(id,88,88,c,end),cell(id,88,c,t));q.push(format(id,88,88,2,13,{backgroundColor:palette.gray,textFormat:font(palette.ink,true),horizontalAlignment:'CENTER'}));
 for(let r=89;r<=102;r++){for(const [c,end] of [[2,5],[6,7],[8,9],[10,11],[12,13]])q.push(merge(id,r,r,c,end));q.push(cell(id,r,10,`=SUM(F${r},H${r})`),format(id,r,r,2,13,{backgroundColor:r%2===0?palette.gray:palette.white}),format(id,r,r,6,11,{numberFormat:num,horizontalAlignment:'RIGHT'}));}
 q.push(chart(id,'Pendaftaran harian, termasuk dibatalkan / ditolak','LINE',88,102,2,[6,8],104,2,1100,300,'Pendaftar'));
 return q;
}
async function api(token,id,path='',body,method=body?'POST':'GET'){
 const res=await fetch(new Request('https://sheets.googleapis.com/v4/spreadsheets/'+id+path,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(25000)}));
 if(!res.ok){const v=await res.json().catch(()=>({}));throw Error('Dashboard Sheets API '+res.status+' '+String(v.error?.message??'').slice(0,200));}return res.json();
}
const col=i=>{let s='';for(let n=i+1;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
async function loadGrid(token,t){
 const v=await api(token,t.spreadsheetId,'/values/'+encodeURIComponent(quote(t.sheet))+'?valueRenderOption=UNFORMATTED_VALUE');
 return v.values??[];
}
const paidStatus=['Terverifikasi'],pendingStatus=['Dalam Verifikasi','Menunggu Verifikasi','Pembayaran menunggu verifikasi','Menunggu verifikasi pembayaran'],unpaidStatus=['Menunggu Pembayaran'],inactiveStatus=['Dibatalkan','Ditolak','Batal','Cancelled','Rejected'];
export function sheetReportFormulas(t,grid,fee,c){
 const h=grid[0]??[], tenant=t.kind==='tenant';
 const find=(...labels)=>h.findIndex(x=>labels.some(l=>norm(x)===norm(l)));
 const rg=i=>i<0?null:quote(t.sheet)+'!'+col(i)+'2:'+col(i);
 const id=rg(find('Nomor Pendaftaran')),status=rg(find('Status Awal','Catatan Status Awal')),amount=rg(find('Nominal Pendaftaran')),proof=rg(tenant?8:6),email=rg(tenant?10:3),wa=rg(tenant?3:4),stage=rg(find('Status Email')),valid=rg(find('Validitas Email')),card=rg(find('Rendered Kartu Pendaftaran')),voucher=rg(find('Rendered Voucher')),ktp=rg(tenant?14:11),date=rg(0);
 if(!id||!status)throw Error('Missing primary report headers '+t.kind);
 const q=x=>'"'+String(x).replace(/"/g,'""')+'"';
 const count=(...pairs)=>'COUNTIFS('+[id,q('<>'),...pairs.flat()].join(',')+')';
 const counts=(statuses,...pairs)=>statuses.map(x=>count([status,q(x)],...pairs)).join('+');
 const activePairs=inactiveStatus.map(x=>[status,q('<>'+x)]);
 const ac=(...pairs)=>count(...activePairs,...pairs);
 const countStatus=(statuses)=>counts(statuses);
 const present=(r)=>r?ac([r,q('<>')]):'0';
 const statusPresent=(statuses,r)=>r?counts(statuses,[r,q('<>')]):'0';
 const missingAmount=(statuses)=>amount?'('+counts(statuses)+')-('+counts(statuses,[amount,q('>0')])+')':counts(statuses);
 const sumStatus=statuses=>amount?statuses.map(x=>'SUMIFS('+[amount,id,q('<>'),status,q(x),amount,q('>0')].join(',')+')').join('+'):'0';
 // Missing historical amounts use current tariff only for unpaid/pending estimates, not verified receipts.
 const f=positive(fee)??0;
 const estimated=statuses=>'('+sumStatus(statuses)+')+('+missingAmount(statuses)+')*'+f;
 const stateCount=label=>valid?ac([valid,q(label)]):'0';
 const stageCount=n=>stage?ac([stage,q('Email terkirim '+n+'/4')]):'0';
 // Use SUMPRODUCT for scalar regex counts; each source column is the same extent.
 const regexCount=(r,pattern,extra=[])=>'SUMPRODUCT(N('+id+'<>""),'+activePairs.map(([a,b])=>'N('+a+'<>'+q(b.slice(3,-1))+')').join(',')+',N(REGEXMATCH(TO_TEXT('+r+'),'+q(pattern)+'))'+(extra.length?','+extra.join(','):'')+')';
 const ePattern='^[^ @<>]+@[^ @<>]+[.][^ @<>]+$', wPattern='^([+]?62|0|8)[0-9 .()-]{7,16}$';
 // Sheets stores phone sometimes as numeric, hence TO_TEXT. Allow country/leading-0 variants.
 const validEmails=regexCount(email,ePattern),validWA=regexCount(wa,wPattern);
 const out={18:`${c}24-${c}19`,19:countStatus(inactiveStatus),20:countStatus(paidStatus),21:countStatus(pendingStatus),22:countStatus(unpaidStatus),24:count(),30:`${c}20-`+(card&&voucher?counts(paidStatus,[card,q('<>')],[voucher,q('<>')]):'0'),31:`${c}20+${c}21-(${statusPresent([...paidStatus,...pendingStatus],proof)})`,35:sumStatus(paidStatus),36:estimated(pendingStatus),37:estimated(unpaidStatus),40:`(${missingAmount(paidStatus)})`+(f?'':`+(${missingAmount([...pendingStatus,...unpaidStatus])})`),41:estimated(inactiveStatus),42:'0',48:f?missingAmount([...pendingStatus,...unpaidStatus]):'0',51:`${c}18-(${validEmails})`,52:stateCount('Belum dikirim'),54:stageCount(1),55:stageCount(2),56:stageCount(3),57:stageCount(4),58:stateCount('Gagal terkirim (bounce)'),59:stateCount('Pengiriman tertahan/gagal'),60:stateCount('Pengiriman berhasil'),61:stateCount('Dalam proses pengiriman'),62:`${c}18-(${validWA})`,63:present(proof),64:present(card),65:present(voucher),67:present(ktp),68:card&&voucher?ac([card,q('<>')],[voucher,q('<>')]):'0',69:`${c}18-SUM(${c}20:${c}22)`,70:`${c}20-`+(stage?counts(paidStatus,[stage,q('Email terkirim 4/4')]):'0')};
 // Report only one status per row; unrecognized labels remain visible as a separate warning.
 delete out[41]; delete out[42]; // paid but inactive is DB-only historical complement
 const fmt=Object.fromEntries(Object.entries(out).map(([r,v])=>[r,'='+v]));
 for(let r=89;r<=102;r++)fmt[r]='=COUNTIFS('+id+',"<>",'+date+',TEXT($B'+r+',"yyyy-mm-dd")&"*")+COUNTIFS('+id+',"<>",'+date+',">="&$B'+r+','+date+',"<"&($B'+r+'+1))';
 return fmt;
}
async function getRows(db,destination,kind){
 return (await db.prepare(`SELECT r.id,r.kind,r.status,r.email,r.whatsapp,date(r.created_at,'+7 hours') day, s.sheet_row,
 p.status payment_status,p.amount_idr payment_amount,p.proof_key IS NOT NULL has_proof,json_extract(rs.transfer_json,'$.amount') quote_amount,json_extract(rs.transfer_json,'$.simulation') simulation,
 c.card_code IS NOT NULL card,c.voucher_code IS NOT NULL voucher,
 EXISTS(SELECT 1 FROM registration_payment_proof_audit a WHERE a.registration_id=r.id) audit,
 EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=r.id) OR EXISTS(SELECT 1 FROM registration_payment_proof_audit a WHERE a.registration_id=r.id AND a.sheet_reset_at IS NULL) held,
 EXISTS(SELECT 1 FROM registration_drive_exports d WHERE d.registration_id=r.id AND d.attachment_type='ktp' AND d.drive_file_id IS NOT NULL AND d.deleted_at IS NULL) ktp_exported,
 EXISTS(SELECT 1 FROM registration_drive_exports d WHERE d.registration_id=r.id AND d.attachment_type='card' AND d.drive_file_id IS NOT NULL AND d.deleted_at IS NULL) card_exported,
 EXISTS(SELECT 1 FROM registration_drive_exports d WHERE d.registration_id=r.id AND d.attachment_type='voucher' AND d.drive_file_id IS NOT NULL AND d.deleted_at IS NULL) voucher_exported,
 (SELECT MAX(CAST(substr(o.notification_type,3) AS INTEGER)) FROM registration_notification_outbox o JOIN registration_email_receipts e ON e.job_id=o.job_id LEFT JOIN registration_email_recipient_history h ON h.job_id=o.job_id WHERE o.registration_seq=r.seq AND (h.recipient IS NULL OR lower(h.recipient)=lower(r.email))) sent_stage,
 (SELECT d.state FROM registration_email_delivery d JOIN registration_notification_outbox o ON o.job_id=d.job_id WHERE o.registration_seq=r.seq AND lower(d.recipient)=lower(r.email) ORDER BY CASE d.state WHEN 'bounce' THEN 0 WHEN 'failed' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END,d.checked_at DESC LIMIT 1) delivery_state
 FROM registrations r LEFT JOIN registration_sheet_rows s ON s.registration_seq=r.seq AND s.destination=? LEFT JOIN registration_payments p ON p.registration_id=r.id LEFT JOIN registration_sessions rs ON rs.registration_id=r.id LEFT JOIN registration_cards c ON c.registration_id=r.id WHERE r.kind=? ORDER BY r.seq`).bind(destination,kind).all()).results;
}
async function record(db,v){await db.prepare("INSERT INTO registration_sheet_maintenance(name,state,snapshot_json) VALUES('report-peserta-v1','complete',?) ON CONFLICT(name) DO UPDATE SET snapshot_json=excluded.snapshot_json,updated_at=CURRENT_TIMESTAMP").bind(JSON.stringify(v)).run();}
export function syncReportPeserta(env){
 return withSheetMutex(env,async()=>{
  if(env.REGISTRATION_LIVE!=='true')return;
  const db=env.REGISTRATION_DB;
  try{
   const targets=sheetTargets(env.GOOGLE_SHEETS_TARGETS).filter(t=>t.spreadsheetId+':'+t.sheet===(t.kind==='tenant'?env.REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET:env.REGISTRATION_PAYMENT_REVIEW_SHEET));
   if(targets.length!==2||new Set(targets.map(t=>t.kind)).size!==2||new Set(targets.map(t=>t.spreadsheetId)).size!==1)throw Error('Report requires both review tabs in one spreadsheet');
   const id=targets[0].spreadsheetId,token=await googleAccessToken(env),lanes={};
   for(const t of targets){const data=await getRows(db,t.spreadsheetId+':'+t.sheet,t.kind);const grid=await loadGrid(token,t);const fee=t.kind==='tenant'?env.REGISTRATION_TENANT_FEE_IDR:env.REGISTRATION_FEE_IDR;lanes[t.kind]={data,grid,fee,t,m:summarize(data,grid,fee,t.kind)};}
   const metadata=await api(token,id,'?fields=sheets(properties(sheetId,title,gridProperties),charts(chartId))');
   let sheet=metadata.sheets.find(s=>s.properties.title===TITLE),sid=sheet?.properties.sheetId;
   if(!sheet){sid=72360001;while(metadata.sheets.some(s=>s.properties.sheetId===sid))sid++;await api(token,id,':batchUpdate',{requests:buildReportLayout(sid)});}
   else{const v=await api(token,id,'/values/'+encodeURIComponent(quote(TITLE)+'!B2:B12'));if(v.values?.[0]?.[0]!=='FESPANG 2026 | Dashboard registrasi'||v.values?.[1]?.[0]!==TITLE)throw Error('Existing report tab is not backend-owned');if(v.values?.[10]?.[0]!=='↗ Proyeksi pendapatan')await api(token,id,':batchUpdate',{requests:cardRequests(sid,true)});const av=await api(token,id,'/values/'+encodeURIComponent(quote(TITLE)+'!B120'));if(av.values?.[0]?.[0]!=='06  Audit nominal Sheet–DB')await api(token,id,':batchUpdate',{requests:financialAuditLayout(sid)});}
   const now=new Date(),wib=new Date(now.getTime()+7*3600000).toISOString(),stamp=wib.slice(0,10)+' '+wib.slice(11,19)+' WIB';
   const requests=[cell(sid,8,2,'=IF(OR(J124<>0,J125>0,J26+J27+J28+J29+J69>0),"⚠ Audit Sheet–DB: selisih nominal Rp "&TEXT(J124,"#,##0")&" / "&J125&" record berbeda nominal. Lihat bagian audit.","✓ Audit Sheet–DB: tidak ada selisih yang terdeteksi.")'),cell(sid,3,6,'Data live: Sheet | Audit DB: '+stamp),cell(sid,86,2,'Tarif estimasi (IDR): Peserta '+(positive(lanes.peserta.fee)??'n.a.')+' / Tenant '+(positive(lanes.tenant.fee)??'n.a.'))];
   for(const [r,[label,note]] of Object.entries(rowspec)){requests.push(cell(sid,+r,2,label),cell(sid,+r,12,note));}
   for(const [kind,c,i] of [['peserta','F',6],['tenant','H',8]]){
    const lane=lanes[kind],f=sheetReportFormulas(lane.t,lane.grid,lane.fee,c);lane.amountMismatches=amountAudit(lane.data,lane.grid);requests.push(cell(sid,122,i,lane.m[35]),cell(sid,123,i,'='+c+'35'),cell(sid,124,i,'='+c+'123-'+c+'122'),cell(sid,125,i,lane.amountMismatches.length));
    for(const r of Object.keys(rowspec).map(Number)){if(calculated.has(r)){if(r!==43&&r!==44)requests.push(cell(sid,r,i,formulas(r,c)));continue;}requests.push(cell(sid,r,i,f[r]??lane.m[r]??0));}
    for(let r=89;r<=102;r++)requests.push(cell(sid,r,i,f[r]));
   }
   for(let r=89;r<=102;r++){requests.push(cell(sid,r,2,'=TODAY()-'+(102-r)),format(sid,r,r,2,5,{numberFormat:{type:'DATE',pattern:'yyyy-mm-dd'}}));}
   for(const r of Object.keys(rowspec).map(Number)){if(r===43||r===44)continue;requests.push(cell(sid,r,10,calculated.has(r)?formulas(r,'J'):`=SUM(F${r},H${r})`));}
   for(const r of [122,123,124,125])requests.push(cell(sid,r,10,`=SUM(F${r},H${r})`));
   await api(token,id,':batchUpdate',{requests});
   const ranges=['J18','J20','J21','J22','J35','J36','J37','J38','J39','J40','J45','J46','J43','J44','J26','J27','J28','J29','J51','J58','J70','J69','F20','H20','H21','H22','H35','H36','H37','B13','F89','H102','J122','J123','J124','J125'];
   const query=new URLSearchParams({valueRenderOption:'UNFORMATTED_VALUE'});ranges.forEach(a=>query.append('ranges',quote(TITLE)+'!'+a));
   const read=await api(token,id,'/values:batchGet?'+query);
   const vals=Object.fromEntries(ranges.map((a,i)=>[a,read.valueRanges?.[i]?.values?.[0]?.[0]??null]));
   const formulaQ=new URLSearchParams({valueRenderOption:'FORMULA'});for(const a of ['F20','H20','H21','H22','H35','H36','H37','H51','H58','H102'])formulaQ.append('ranges',quote(TITLE)+'!'+a);
   const source=await api(token,id,'/values:batchGet?'+formulaQ);const sourceFormulas=source.valueRanges?.map(v=>v.values?.[0]?.[0])??[];
   const verified=sourceFormulas.length===10&&sourceFormulas.every(x=>typeof x==='string'&&x.startsWith('=')&&x.includes('!'))&&ranges.filter(a=>!['B13','J45','J46'].includes(a)).every(a=>typeof vals[a]==='number')&&vals.J38===vals.J35+vals.J36+vals.J37&&vals.J39===vals.J36+vals.J37&&vals.J18===vals.J20+vals.J21+vals.J22+vals.J69&&vals.J124===vals.J35-vals.J122&&vals.J125===lanes.peserta.amountMismatches.length+lanes.tenant.amountMismatches.length;
   const p=vals.J43,u=vals.J44,validInputs=typeof p==='number'&&p>=0&&p<=1&&typeof u==='number'&&u>=0&&u<=1;
   const expected=validInputs&&!vals.J40&&!vals.J69?vals.J35+vals.J36*p+vals.J37*u:'n.a.';
   const forecastVerified=typeof expected==='number'?Math.abs(vals.J45-expected)<0.01&&Math.abs(vals.J46-(vals.J38-expected))<0.01:vals.J45==='n.a.'&&vals.J46==='n.a.';
   const meta=await api(token,id,'?fields=sheets(properties(sheetId,title,gridProperties),charts(chartId))');const charts=meta.sheets.find(s=>s.properties.sheetId===sid)?.charts?.length??0;
   await record(db,{version:3,sheetId:sid,spreadsheetId:id,time:stamp,verified:verified&&forecastVerified&&charts===3,charts,metrics:vals,sourceFormulas,amountMismatches:{peserta:lanes.peserta.amountMismatches,tenant:lanes.tenant.amountMismatches},lanes:{peserta:lanes.peserta.m,tenant:lanes.tenant.m}});
  }catch(e){await record(db,{version:3,verified:false,error:String(e).slice(0,250)});throw e;}
 },undefined);
}
