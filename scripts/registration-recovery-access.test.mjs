import test from 'node:test';
import assert from 'node:assert/strict';
import { findRegistrationSession, publicRegistrationSession } from '../worker/registration-sessions.mjs';

const token = 'a'.repeat(64);
const row = {
  id:'FSP-P-00001',kind:'peserta',full_name:'Test Participant',email:'test@example.invalid',
  whatsapp:'0800000000',payload_json:'{}',transfer_json:'{"amount":10000}',
  card_code:'FSP26-C-'+'b'.repeat(32),voucher_code:'FSP26-V-'+'c'.repeat(32),
  voucher_number:'FSP-V-P-00001',payment_status:'paid',
};
test('paid original and recovery sessions expose identical existing QR codes',()=>{
  const original=publicRegistrationSession({...row,recovery_session:0});
  const recovery=publicRegistrationSession({...row,recovery_session:1});
  assert.deepEqual(recovery.cards,original.cards);
  assert.equal(recovery.cards.registrationCode,row.card_code);
  assert.equal(recovery.cards.voucherCode,row.voucher_code);
});
test('unpaid or incomplete documents never expose QR codes',()=>{
  for(const payment_status of [null,'pending_payment_verification']){
    assert.equal(publicRegistrationSession({...row,payment_status,recovery_session:1}).cards,undefined);
  }
  assert.equal(publicRegistrationSession({...row,voucher_code:null,recovery_session:1}).cards,undefined);
});
test('recovery lookup is read-only and requires matching token, registration identity and expiry',async()=>{
  const statements=[];
  const db={prepare(sql){statements.push(sql);return {bind(...args){return {async first(){
    assert.equal(args[2],'peserta');
    return sql.includes('FROM registration_recovery_sessions rs')?{...row,recovery_session:1}:null;
  }}}}}};
  const request=new Request('https://mbpro-event.org/api/fespang/v1/registrations/session?kind=peserta',{headers:{Cookie:'fespang_peserta='+token}});
  const result=await findRegistrationSession({REGISTRATION_DB:db,REGISTRATION_RECOVERY_ENABLED:'true'},request,'peserta');
  assert.equal(result.card_code,row.card_code);
  assert.equal(statements.length,2);
  assert.match(statements[1],/LEFT JOIN registration_cards c ON c.registration_id=r.id/);
  assert.match(statements[1],/r.seq=rs.registration_seq/);
  assert.match(statements[1],/t.revoked_at IS NULL AND t.expires_at>\?/);
  assert.match(statements[1],/rs.expires_at>\?/);
  assert.ok(statements.every(sql=>/^\s*SELECT\b/i.test(sql)));
});
test('disabled recovery does not consult recovery tables',async()=>{
  let reads=0;
  const db={prepare(){reads++;return {bind(){return {async first(){return null;}};}};}};
  const request=new Request('https://mbpro-event.org/api/fespang/v1/registrations/session',{headers:{Cookie:'fespang_peserta='+token}});
  assert.equal(await findRegistrationSession({REGISTRATION_DB:db},request,'peserta'),null);
  assert.equal(reads,1);
});
