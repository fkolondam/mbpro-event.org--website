import { saveRegistration } from './registrations.mjs';
import { normalizeRegistrationWhatsApp, validRegistrationEmail, validRegistrationWhatsApp } from './registration-contact.mjs';
import { decodePaymentProof, normalizePaymentProof } from './payments.mjs';
import { isRegistrationImageBytes } from './ktp-watermark.mjs';
import { attachmentFilename, exportDocuments } from './drive.mjs';
import { exportRegistrations, exportRenderedCardLinks } from './sheets.mjs';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const text = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value)
  ? value.trim() : null;
async function sha256(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// This entry point is called only by the separately authenticated import endpoint.
export async function importManualRegistration(env, payload, ctx) {
  if (!payload || !['peserta', 'tenant'].includes(payload.kind) || !uuid.test(payload.idempotencyKey ?? '') ||
      payload.approved !== true || !Number.isSafeInteger(payload.amountIdr) || payload.amountIdr <= 0 ||
      !env.REGISTRATION_NIK_KEY) return null;
  const name = text(payload.name, 120);
  const nik = text(payload.nik ?? '', 16);
  const email = text(payload.email ?? '', 254);
  const whatsapp = normalizeRegistrationWhatsApp(payload.whatsapp ?? '');
  const holder = text(payload.bankAccountHolder ?? '', 120);
  if (!name || nik === null || (nik && !/^[1-9]\d{15}$/.test(nik)) || email === null ||
      (email && !validRegistrationEmail(email)) || (payload.whatsapp && !validRegistrationWhatsApp(whatsapp)) || holder === null) return null;
  const paidAt = Date.parse(payload.transferAt);
  if (!Number.isFinite(paidAt) || paidAt > Date.now()) return null;
  const proof = decodePaymentProof(payload.paymentProof);
  const documentBytes = payload.document ? decodePaymentProof(payload.document) : null;
  const otherBytes = payload.otherDocument ? decodePaymentProof(payload.otherDocument) : null;
  if (!proof || (payload.document && !isRegistrationImageBytes(documentBytes)) ||
      (payload.otherDocument && !isRegistrationImageBytes(otherBytes))) return null;
  const details = {};
  if (payload.kind === 'tenant') {
    for (const [field, limit] of Object.entries({ businessName: 120, region: 100, productCategory: 100, productDescription: 600 })) {
      const value = text(payload[field] ?? '', limit);
      if (value === null) return null;
      details[field] = value;
    }
  }
  let proofPng;
  try {
    proofPng = await normalizePaymentProof(env.REGISTRATION_IMAGES, proof);
  } catch {
    return null;
  }
  const transferAt = new Date(paidAt).toISOString();
  details.manualImport = true;
  details.manualProofHash = await sha256(proof);
  const previous = await env.REGISTRATION_DB.prepare(
    "SELECT id FROM registrations WHERE json_extract(payload_json, '$.manualProofHash')=? AND json_extract(payload_json, '$.manualImportKey')<>?"
  ).bind(details.manualProofHash, payload.idempotencyKey).first();
  if (previous) return { duplicate: true };
  details.manualImportKey = payload.idempotencyKey;
  details.manualImportHash = await sha256(JSON.stringify({
    name, nik, email, whatsapp, holder, amountIdr: payload.amountIdr, transferAt,
    proof: details.manualProofHash, document: documentBytes && await sha256(documentBytes),
    other: otherBytes && await sha256(otherBytes),
  }));
  // Missing NIK remains missing. An import-specific pseudonymous identity prevents
  // unrelated incomplete records from being mistaken for the same person.
  const record = { kind: payload.kind, idempotencyKey: payload.idempotencyKey,
    nik: nik || 'manual:' + payload.idempotencyKey, name, email, whatsapp,
    details, documentBytes, otherBytes, manualImport: true };
  const result = await saveRegistration(env, record);
  if (!result.registrationNumber) return result;
  const id = result.registrationNumber;
  const db = env.REGISTRATION_DB;
  const proofKey = `fespang-2026/payment/${id}-manual-${payload.idempotencyKey}.png`;
  const existing = await db.prepare('SELECT proof_key,amount_idr,status FROM registration_payments WHERE registration_id=?').bind(id).first();
  if (existing && (existing.proof_key !== proofKey || existing.amount_idr !== payload.amountIdr)) return { duplicate: true };
  if (!existing) {
    await env.REGISTRATION_DOCUMENTS.put(proofKey, proofPng, {
      httpMetadata: { contentType: 'image/png' },
      customMetadata: { driveFilename: attachmentFilename(id, name, 'payment') },
    });
    // The existing payment trigger queues Drive export. A blank sender name is
    // intentionally represented by an empty string, not a fabricated identity.
    await db.prepare(`
      INSERT OR IGNORE INTO registration_payments
        (registration_id,amount_idr,proof_key,status_token_hash,bank_account_holder)
      VALUES (?,?,?,?,?)
    `).bind(id, payload.amountIdr, proofKey, await sha256(crypto.randomUUID()), holder).run();
  }
  const payment = await db.prepare('SELECT proof_key,amount_idr,status FROM registration_payments WHERE registration_id=?').bind(id).first();
  if (payment?.proof_key !== proofKey || payment.amount_idr !== payload.amountIdr) return { duplicate: true };
  // The same paid transition as the listener issues the standard card and voucher.
  await db.prepare(`
    UPDATE registration_payments SET status='paid',paid_at=CURRENT_TIMESTAMP
    WHERE registration_id=? AND status='pending_payment_verification'
  `).bind(id).run();
  ctx?.waitUntil((async () => {
    if (env.GOOGLE_DRIVE_REFRESH_TOKEN) await exportDocuments(env, id);
    if (env.GOOGLE_SHEETS_TARGETS) {
      await exportRegistrations(env, id);
      await exportRenderedCardLinks(env);
    }
  })().catch(() => console.warn('Manual registration export pending retry')));
  return { registrationNumber: id, status: 'paid' };
}
