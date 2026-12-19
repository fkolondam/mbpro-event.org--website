import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceHasFinalStatus,planFinalStatus } from '../worker/final-sheet-status.mjs';
test('reference expects exact approved label in G',()=>{
 assert.equal(referenceHasFinalStatus([['','','','','','','Catatan status akhir'],['','','','','','','Terverifikasi']]),true);
 assert.equal(referenceHasFinalStatus([['','','','','','','Catatan status akhir'],['','','','','','','Pembayaran terverifikasi']]),false);
 assert.equal(referenceHasFinalStatus([['','','','','','','Catatan status akhir'],['','','','','','Terverifikasi','Sudah Bayar dan Disetujui']]),true);
 assert.equal(referenceHasFinalStatus([['','','','','','','Catatan status akhir'],['','','','','','',' Terverifikasi ']]),true);
 assert.equal(referenceHasFinalStatus([['','','','','','','Catatan status akhir'],['','','','','','','Terverifikasi = Finance: Sudah Bayar + Admin: Disetujui.']]),true);
 assert.equal(referenceHasFinalStatus([['','','','','','','Catatan status akhir'],['','','','','','','Terverifikasi = Finance: Belum Bayar + Admin: Disetujui.']]),false);
});
for(const kind of ['tenant','peserta'])test(kind+' only approved, paid, mapped, proof present, nonheld rows change',()=>{
 const t=kind==='tenant', [proof,initial,id,d,a]=t?[8,9,11,12,13]:[6,7,8,9,10];
 const h=Array(15).fill('');h[initial]='Status Awal';h[id]='Nomor Pendaftaran';h[d]='Status Pembayaran';h[a]='Verifikasi Admin';
 const mk=(name,status='Pembayaran menunggu verifikasi',decision='Sudah Bayar',admin='Disetujui')=>{const row=[];row[id]=name;row[proof]='link';row[initial]=status;row[d]=decision;row[a]=admin;return row;};
 const grid=[h,mk('A'),mk('B'),mk('C'),mk('D','Terverifikasi'),mk('E','=formula'),mk('F','Menunggu pembayaran','Belum dicek','Belum dicek')];
 const mapping=['A','B','C','D','E','F'].map((id,i)=>({id,sheet_row:i+2,payment_status:i===1?'pending_payment_verification':'paid',has_proof:true,held:i===2}));
 const p=planFinalStatus(grid,mapping,kind);
 assert.deepEqual(p.changes,[{id:'A',row:2,column:t?'J':'H'}]);
 assert.equal(p.issues.length,4);
 grid[1][initial]='Terverifikasi';assert.deepEqual(planFinalStatus(grid,mapping,kind).changes,[]);
 grid[2][id]='A';assert.deepEqual(planFinalStatus(grid,mapping,kind).changes,[]);
});
