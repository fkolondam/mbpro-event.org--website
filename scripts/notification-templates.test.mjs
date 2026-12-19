import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationTemplate, formatWib } from '../worker/notification-templates.mjs';
const row={full_name:'Peserta Uji FESPANG',registration_id:'FSP-P-UJI-00001',voucher_number:'FSP-V-UJI-00001',email:'test@example.com',transfer_json:JSON.stringify({amount:200000,bank:'BCA',account:'0000000000 (SIMULASI)',holder:'DATA UJI — JANGAN TRANSFER'}),amount_idr:200000,proof_submitted_at:'2026-12-19T01:15:00Z',paid_at:'2026-12-19T01:25:00Z'};
const resumeUrl='https://mbpro-event.org/api/fespang/v1/registrations/resume#UJI-NON-AKTIF';
const logo='https://mbpro-event.org/assets/fespang-2026/fespang-notification-logo.png';
for(const type of ['N01','N02','N03','N04'])test(type+' white template, signature and logo',()=>{
 const m=notificationTemplate(type,row,{resumeUrl});
 assert.match(m.html,/<h1 align="center"/);
 assert.match(m.html,/<table width="100%"/);
 assert.match(m.html,/<td width="36%" align="left"/);
 assert.match(m.html,/<td width="64%" align="left"/);
 assert.ok((m.html.match(/&nbsp;/g)||[]).length>=4);
 let depth=0;for(const x of m.html.matchAll(/<\/?table\b/g)){depth+=x[0]==='<table'?1:-1;assert.ok(depth>=0&&depth<=1);}assert.equal(depth,0);
 assert.ok(m.html.includes('FESTIVAL PANGAN INDONESIA 2026'));
 assert.doesNotMatch(m.html + m.text,/Festival Pangan Lokal Bogor/i);
 if (['N01','N03'].includes(type)) assert.ok(m.text.includes('Festival Pangan Indonesia 2026'));
 assert.ok(m.html.includes('background-color:#ffffff'));
 assert.ok(m.html.includes('PANITIA FESPANG 2026'));
 assert.ok(m.html.includes(logo));
 assert.ok(m.text.includes(row.registration_id));
 assert.ok(m.html.includes(row.registration_id));
 assert.equal(m.to,row.email);
 assert.equal(m.from.email,'info-fespang2026@mbpro-event.org');
 assert.match(m.from.name,/^\[NOTIFIKASI\] PANITIA FESTIVAL PANGAN 2026 \| /);
 assert.ok(!/<script|<style|display:flex|display:grid/i.test(m.html));
});
test('N01/N02 preserve recovery link and payment instructions',()=>{
 for(const type of ['N01','N02']) {const m=notificationTemplate(type,row,{resumeUrl});assert.ok(m.text.includes(resumeUrl));assert.ok(m.html.includes('href="'+resumeUrl+'"'));assert.ok(m.html.includes('Rp200.000'));assert.ok(m.html.includes('0000000000'));assert.ok(m.html.includes('Link bersifat pribadi'));}
 assert.ok(notificationTemplate('N02',row,{resumeUrl}).html.includes('tidak perlu melakukan pembayaran kembali'));
 assert.throws(()=>notificationTemplate('N01',row,{resumeUrl:'https://elsewhere.example/'}));
 assert.throws(()=>notificationTemplate('N01',{...row,transfer_json:JSON.stringify({simulation:true,amount:1,bank:'BCA',account:'0',holder:'test'})},{resumeUrl}));
});
test('N03 WIB and N04 existing voucher details',()=>{
 assert.equal(formatWib(row.paid_at),'19 Desember 2026, 08:25:00 WIB');const a=notificationTemplate('N03',row);
 assert.ok(a.html.includes('19 Desember 2026, 08:15:00 WIB'));assert.ok(a.html.includes('19 Desember 2026, 08:25:00 WIB'));
 const b=notificationTemplate('N04',row);assert.ok(b.html.includes('Kartu-'+row.registration_id+'.png'));assert.ok(b.html.includes('Voucher-'+row.voucher_number+'.png'));assert.throws(()=>notificationTemplate('N04',{...row,voucher_number:''}));
});
test('escape participant values and safe logo fallback',()=>{
 const m=notificationTemplate('N04',{...row,full_name:'<script>alert(1)</script>',voucher_number:'<img src=x onerror=x>'},{logoUrl:'https://outside.example/track.png'});
 assert.ok(!m.html.includes('<script>'));assert.ok(!m.html.includes('<img src=x'));assert.ok(m.html.includes('&lt;script&gt;'));assert.ok(m.html.includes(logo));assert.ok(!m.html.includes('outside.example'));
});

test('V4 regular text, medium headings and responsive center column',()=>{
 for(const type of ['N01','N02','N03','N04']){
  const {html}=notificationTemplate(type,row,{resumeUrl});
  assert.match(html,/font-family:Roboto,Inter,Arial,Helvetica,sans-serif/);
  assert.match(html,/font-size:15px;line-height:25px;font-weight:400/);
  assert.match(html,/max-width:620px;margin:0 auto;padding:24px 20px/);
  assert.match(html,/font-size:24px;line-height:32px;[^"]*font-weight:500/);
  assert.doesNotMatch(html,/<strong|font-weight:700/);
  assert.match(html,/table-layout:fixed/);
 }
});
