import { attachmentFilename, exportDocuments } from './drive.mjs';
import { decodePaymentProof, normalizePaymentProof, paymentStatusTokenHash, transferDetails } from './payments.mjs';
import { exportRegistrations } from './sheets.mjs';
import { sampleKtp } from './registration-fixture.mjs';

const maxAge = 30 * 24 * 60 * 60;

export function sessionCookie(kind, token, secure = true) {
  return `fespang_${kind}=${token}; Path=/api/fespang/v1/registrations; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function registrationTransfer(env, kind, preview) {
  return preview
    ? { amount: 0, bank: '', account: '', holder: '', simulation: true }
    : transferDetails(env, kind);
}

export async function createRegistrationSession(env, id, kind, token, preview) {
  const hash = await paymentStatusTokenHash(token);
  const transfer = registrationTransfer(env, kind, preview);
  if (!hash || !transfer) return false;
  await env.REGISTRATION_DB.prepare(`
    INSERT OR IGNORE INTO registration_sessions (registration_id,token_hash,transfer_json,expires_at)
    VALUES (?, ?, ?, ?)
  `).bind(id, hash, JSON.stringify(transfer), Math.floor(Date.now() / 1000) + maxAge).run();
  const row = await env.REGISTRATION_DB.prepare('SELECT token_hash,expires_at FROM registration_sessions WHERE registration_id=?')
    .bind(id).first();
  return row?.token_hash === hash && row.expires_at > Math.floor(Date.now() / 1000);
}

export async function findRegistrationSession(env, request, kind) {
  if (kind !== 'peserta' && kind !== 'tenant') return null;
  const token = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`fespang_${kind}=`))?.split('=')[1];
  const hash = await paymentStatusTokenHash(token);
  if (!hash) return null;
  return env.REGISTRATION_DB.prepare(`
    SELECT r.id,r.kind,r.full_name,r.created_at,r.email,r.whatsapp,r.payload_json,s.transfer_json,s.token_hash,p.status AS payment_status,c.event_date,c.card_code,c.voucher_code,COALESCE(v.voucher_number,c.voucher_number) AS voucher_number
      FROM registration_sessions s JOIN registrations r ON r.id=s.registration_id
      LEFT JOIN registration_payments p ON p.registration_id=r.id
      LEFT JOIN registration_cards c ON c.registration_id=r.id
      LEFT JOIN tenant_batch_vouchers v ON v.registration_id=r.id
      WHERE s.token_hash=? AND s.expires_at>? AND r.kind=? AND r.status <> 'cancelled'
  `).bind(hash, Math.floor(Date.now() / 1000), kind).first();
}

export function publicRegistrationSession(row) {
  const transfer = JSON.parse(row.transfer_json);
  return { registrationNumber: row.id, name: row.full_name, email: row.email, whatsapp: row.whatsapp,
    businessName: JSON.parse(row.payload_json).businessName,
    status: row.payment_status ?? 'awaiting_payment',
    ...(row.payment_status ? {} : { transfer }),
    ...(row.payment_status === 'paid' && row.card_code && row.voucher_code ? {
      cards: {
        category: row.kind,
        registrationCode: row.card_code,
        voucherCode: row.voucher_code,
        voucherNumber: row.voucher_number,
      },
    } : {}) };
}

export async function saveSessionProof(env, row, payload, ctx) {
  if (row.payment_status) return publicRegistrationSession(row);
  const transfer = JSON.parse(row.transfer_json);
  const holder = typeof payload?.bankAccountHolder === 'string' ? payload.bankAccountHolder.trim() : '';
  if (!holder || holder.length > 120 || /[\x00-\x1f\x7f]/.test(holder)) return null;
  if (transfer.simulation && (payload.paymentProof !== sampleKtp || holder !== 'Rekening Uji FESPANG')) return null;
  const bytes = decodePaymentProof(payload.paymentProof);
  if (!bytes) return null;
  let proof;
  try {
    proof = transfer.simulation ? bytes : await normalizePaymentProof(env.REGISTRATION_IMAGES, bytes);
  } catch {
    return null;
  }
  const key = `fespang-2026/payment/${row.id}-${crypto.randomUUID()}.png`;
  await env.REGISTRATION_DOCUMENTS.put(key, proof, {
    httpMetadata: { contentType: 'image/png' },
    customMetadata: { driveFilename: attachmentFilename(row.id, row.full_name, 'payment') },
  });
  // The trigger queues Drive in the same D1 transaction that accepts the proof.
  const result = await env.REGISTRATION_DB.prepare(`
    INSERT OR IGNORE INTO registration_payments (registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder)
    VALUES (?, ?, ?, ?, ?)
  `).bind(row.id, transfer.simulation ? 1 : transfer.amount, key, row.token_hash, holder).run();
  if ((result.meta?.changes ?? result.changes) === 0) await env.REGISTRATION_DOCUMENTS.delete(key);
  const saved = await env.REGISTRATION_DB.prepare(`
    SELECT p.status,c.card_code,c.voucher_code,COALESCE(v.voucher_number,c.voucher_number) AS voucher_number FROM registration_payments p
    LEFT JOIN registration_cards c USING (registration_id)
    LEFT JOIN tenant_batch_vouchers v ON v.registration_id=p.registration_id WHERE p.registration_id=?
  `).bind(row.id).first();
  if (!saved) throw new Error('Payment proof was not saved');
  ctx?.waitUntil((async () => {
    if (env.GOOGLE_DRIVE_REFRESH_TOKEN) await exportDocuments(env, row.id);
    if (env.GOOGLE_SHEETS_TARGETS) await exportRegistrations(env, row.id);
  })().catch(() => console.warn('Payment proof export pending retry')));
  return publicRegistrationSession({ ...row, payment_status: saved.status, card_code: saved.card_code, voucher_code: saved.voucher_code, voucher_number: saved.voucher_number });
}
