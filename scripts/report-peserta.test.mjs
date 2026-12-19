import test from 'node:test';
import assert from 'node:assert/strict';
import { amountFor, summarize, buildReportLayout, sheetReportFormulas, amountAudit } from '../worker/report-peserta.mjs';
function grid(kind,items){const t=kind==='tenant',[p,i,id,d,a]=t?[8,9,11,12,13]:[6,7,8,9,10],h=[];h[i]='Status Awal';h[id]='Nomor Pendaftaran';h[d]='Status Pembayaran';h[a]='Verifikasi Admin';return [h,...items.map(([reg,paid,proof])=>{const r=[];r[id]=reg;r[p]=proof?'link':'';r[i]=paid?'Terverifikasi':proof?'Dalam Verifikasi':'Menunggu pembayaran';r[d]=paid?'Sudah Bayar':'Belum dicek';r[a]=paid?'Disetujui':'Belum dicek';return r;})];}
test('historic quote/payment basis, simulation not used as a fee',()=>{assert.equal(amountFor({payment_amount:200000,quote_amount:100000},300000),200000);assert.equal(amountFor({quote_amount:123000},200000),123000);assert.equal(amountFor({quote_amount:100,simulation:true},200000),200000);assert.equal(amountFor({},0),null);});
for(const kind of ['tenant','peserta'])test(kind+' active payment categories reconcile and invalid contacts, duplicate IDs detected',()=>{
 const g=grid(kind,[['A',true,true],['B',false,true],['C',false,false],['D',false,false],['C',false,false],['orphan',false,false]]);
 const base={status:'pending_review',email:'x@example.com',whatsapp:'081234567890'};
 const r=[{...base,id:'A',sheet_row:2,payment_status:'paid',payment_amount:200000,has_proof:true,card:true,voucher:true,sent_stage:4,delivery_state:'delivered'},{...base,id:'B',sheet_row:3,payment_status:'pending_payment_verification',payment_amount:200000,has_proof:true,delivery_state:'bounce',sent_stage:1},{...base,id:'C',sheet_row:4,quote_amount:200000,email:'',whatsapp:''},{...base,id:'D',sheet_row:5,status:'cancelled',quote_amount:200000}];
 const m=summarize(r,g,200000,kind);assert.equal(m[17],4);assert.equal(m[18],3);assert.equal(m[19],1);assert.deepEqual([m[20],m[21],m[22]],[1,1,1]);assert.deepEqual([m[35],m[36],m[37],m[41]],[200000,200000,200000,200000]);assert.equal(m[26],1);assert.equal(m[27],1);assert.equal(m[28],1);assert.equal(m[29],0);assert.equal(m[51],1);assert.equal(m[62],1);assert.equal(m[58],1);assert.equal(m[57],1);assert.equal(m[71],1);assert.equal(m[70],0);
 const empty=summarize([],grid(kind,[]),200000,kind);assert.equal(empty[18],0);assert.equal(empty[35],0);assert.equal(empty[26],0);
});
test('all layout requests target only report, three charts and dynamic formulas, no merge collisions',()=>{
 const id=72360001,r=buildReportLayout(id);assert.equal(r[0].addSheet.properties.title,'REPORT PESERTA');assert.equal(r.filter(x=>x.addChart).length,3);const occupied=new Set();
 for(const x of r.filter(x=>x.mergeCells)){const a=x.mergeCells.range;assert.equal(a.sheetId,id);for(let row=a.startRowIndex;row<a.endRowIndex;row++)for(let c=a.startColumnIndex;c<a.endColumnIndex;c++){const k=row+':'+c;assert(!occupied.has(k),'merge overlap '+k);occupied.add(k);}}
 const formulas=r.flatMap(x=>x.updateCells?.rows?.flatMap(row=>row.values?.map(c=>c.userEnteredValue?.formulaValue).filter(Boolean))??[]);
 assert(formulas.includes('=J45'));assert(formulas.some(f=>f.includes('F35+F36*$J$43+F37*$J$44')));assert(formulas.includes('=SUM(F89,H89)'));assert.equal(r.filter(x=>x.setDataValidation).length,2);
});

test('live source formulas use exact status categories, dynamic headers, and no DB snapshot',()=>{
 const h=[];h[9]='Status Awal';h[11]='Nomor Pendaftaran';h[24]='Nominal Pendaftaran';h[21]='Status Email';h[22]='Validitas Email';const f=sheetReportFormulas({sheet:'TENNANT',kind:'tenant'},[h],200000,'H');
 assert.match(f[20],/TENNANT.*Terverifikasi/);assert.match(f[21],/Dalam Verifikasi/);assert.doesNotMatch(f[21],/Menunggu Pembayaran/);assert.match(f[22],/Menunggu Pembayaran/);assert.doesNotMatch(f[22],/Dalam Verifikasi/);assert.match(f[35],/Y2:Y/);assert.match(f[36],/200000/);assert.match(f[37],/200000/);assert.match(f[58],/Gagal terkirim/);assert.match(f[89],/A2:A/);assert.equal(f[17],undefined);assert.equal(f[29],undefined);assert.equal(f[66],undefined);
});

test('nominal audit detects mismatches without changing source figures',()=>{const grid=[['Nomor Pendaftaran','Nominal Pendaftaran'],['A',400000],['B',200000]];assert.deepEqual(amountAudit([{id:'A',sheet_row:2,payment_status:'paid',payment_amount:200000},{id:'B',sheet_row:3,payment_status:'paid',payment_amount:200000}],grid),[{id:'A',db:200000,sheet:400000}]);});
