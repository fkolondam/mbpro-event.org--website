import test from 'node:test';
import assert from 'node:assert/strict';
import { rowMigrationState } from '../worker/sheet-maintenance.mjs';
import { deliveryStatus,parseDsn } from '../worker/lark-delivery.mjs';
import { planEmailColumns,whatsappLink } from '../worker/email-sheet-status.mjs';
test('row 35 only removed if wholly empty and all IDs are verified; detects already shifted grid',()=>{
 const header=Array(12).fill('');header[11]='Nomor Pendaftaran';
 const grid=[header,...Array.from({length:37},()=>[])];
 const mapping=[{sheet_row:34,id:'33'},{sheet_row:36,id:'34'},{sheet_row:37,id:'35'},{sheet_row:38,id:'36'}];
 for(const m of mapping)grid[m.sheet_row-1][11]=m.id;
 assert.equal(rowMigrationState(grid,mapping),'before');
 grid[34][2]='formula';assert.equal(rowMigrationState(grid,mapping),'mismatch');grid[34]=[];
 grid.splice(34,1);assert.equal(rowMigrationState(grid,mapping),'after');
 grid[34][11]='wrong';assert.equal(rowMigrationState(grid,mapping),'mismatch');
});
test('participant WA layout retains fixed columns; normalize Indonesian number',()=>{
 const h=Array(13).fill('x');h[8]='Nomor Pendaftaran';h.push('WhatsApp Link','Notifikasi ke Pendaftar','Status Email','Validitas Email');
 assert.equal(planEmailColumns([h],'peserta').wa,14);
 assert.equal(whatsappLink('0812-3456-7890'),'https://wa.me/6281234567890');
 assert.equal(whatsappLink('invalid'),'');
});
test('delivery states only match exact recipient; unrelated DSN cannot mark bounce',()=>{
 assert.equal(deliveryStatus({recipients:[{mail_address:'a@example.com',status:4}]},'a@example.com'),'delivered');
 assert.equal(deliveryStatus({recipients:[{mail_address:'b@example.com',status:3}]},'a@example.com'),null);
 const raw='Content-Type: multipart/report; report-type=delivery-status\r\n\r\nContent-Type: message/delivery-status\r\n\r\nOriginal-Message-ID: <original@example.com>\r\n\r\nFinal-Recipient: rfc822; a@example.com\r\nAction: failed\r\nStatus: 5.1.1\r\n';
 const expected=[{jobId:'a',to:'a@example.com',smtpId:'original@example.com'},{jobId:'b',to:'another@example.com',smtpId:'original@example.com'}];
 assert.deepEqual(parseDsn(raw,expected),[{jobId:'a',to:'a@example.com',state:'bounce',source:'dsn',reason:'5.1.1'}]);
 assert.equal(parseDsn(raw.replace('original@example.com','other@example.com'),expected).length,0);
});
