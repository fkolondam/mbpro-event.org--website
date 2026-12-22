import { normalizeRegistrationWhatsApp, validRegistrationEmail, validRegistrationWhatsApp } from './registration-contact.mjs';
import { tenantCategories } from './registration-reference.mjs';
import { decodePaymentProof, normalizePaymentProof } from './payments.mjs';
import { maxEncodedRegistrationFile } from './registration-limits.mjs';
import { sampleIdentity, sampleNames, sampleKtp } from './registration-fixture.mjs';
import { isRegistrationImageBytes, watermarkIdentityDocument } from './ktp-watermark.mjs';
import { exportRegistrations } from './sheets.mjs';
import { attachmentFilename, exportDocuments } from './drive.mjs';

export const registrationPath = '/api/fespang/v1/registrations';
const event = 'fespang-2026';
export function validatePreviewRegistration(payload) {
  if (!payload || !Object.hasOwn(sampleNames, payload.kind)) return null;
  const { kind, idempotencyKey, nik, name, email, whatsapp, document, healthy } = payload;
  if (typeof nik !== 'string' || !/^0{10}\d{6}$/.test(nik) ||
      typeof idempotencyKey !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(idempotencyKey) ||
      name !== sampleNames[kind] || email !== sampleIdentity.email || whatsapp !== sampleIdentity.whatsapp ||
      document !== sampleKtp) return null;
  let details;
  if (kind === 'peserta') {
    if (healthy !== true) return null;
    details = { healthy: true };
  } else {
    details = {
      businessName: 'Dapur Rasa Bogor', region: 'Kabupaten Bogor', productCategory: 'Pangan olahan',
      productDescription: 'Olahan pangan lokal khas Bogor.',
    };
  }
  return { kind, idempotencyKey, nik, name, email, whatsapp, details };
}

export function validateLiveRegistration(payload, noticeVersion, errors = {}) {
  if (!payload || !Object.hasOwn(sampleNames, payload.kind)) return null;
  if (!noticeVersion || payload.noticeVersion !== noticeVersion) errors.notice = 'notice-outdated';
  if (payload.privacy !== true) errors.privacy = 'required';
  const { kind, idempotencyKey, nik, name, document, healthy } = payload;
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  const whatsapp = normalizeRegistrationWhatsApp(payload.whatsapp);
  const validText = (value, limit) => typeof value === 'string' && value.trim().length > 0 &&
    value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
  if (nik != null && nik !== '' && (typeof nik !== 'string' || !/^[1-9]\d{15}$/.test(nik))) errors.nik = 'invalid';
  if (!validText(name, 120)) errors.name = 'invalid';
  if (email && !validRegistrationEmail(email)) errors.email = 'invalid';
  if (!validRegistrationWhatsApp(whatsapp)) errors.whatsapp = 'invalid';
  if (typeof idempotencyKey !== 'string' ||
      !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(idempotencyKey)) {
    errors.form = 'invalid-session';
  }
  const documentBytes = typeof document === 'string' && document.length <= maxEncodedRegistrationFile
    ? decodePaymentProof(document) : null;
  if (document && !isRegistrationImageBytes(documentBytes)) errors.document = 'invalid';
  const details = { noticeVersion, optionalIdentityDocuments: true };
  if (kind === 'peserta') {
    if (healthy !== true) errors.healthy = 'required';
    details.healthy = true;
  } else {
    const { businessName, region, productCategory, productDescription } = payload;
    if (!validText(businessName, 120)) errors.businessName = 'invalid';
    if (!validText(region, 100)) errors.region = 'invalid';
    if (!tenantCategories.includes(productCategory)) errors.categoryChoice = 'invalid';
    if (!validText(typeof productDescription === 'string' ? productDescription.replace(/\r?\n/g, ' ') : productDescription, 600) || productDescription.length > 600) errors.productDescription = 'invalid';
    Object.assign(details, { businessName, region, productCategory, productDescription });
  }
  const otherBytes = payload.otherDocument ? decodePaymentProof(payload.otherDocument) : null;
  if (payload.otherDocument && !isRegistrationImageBytes(otherBytes)) errors.otherDocument = 'invalid';
  if (Object.keys(errors).length) return null;
  return { kind, idempotencyKey, nik: nik || '', name: name.trim(), email, whatsapp, details, documentBytes, otherBytes, liveRegistration: true };
}

async function fingerprint(nik, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${event}:${nik}`));
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function saveRegistration(env, record, ctx, voucherClaim) {
  const batchNumber=record.details.batchVoucherNumber;
  const validNumber=/^FSP-V-T-A[0-9]{4}$/;
  if((batchNumber||voucherClaim) && (record.kind!=='tenant' || !voucherClaim || batchNumber!==voucherClaim.number || !validNumber.test(batchNumber) || (voucherClaim.kind && voucherClaim.kind!==record.kind)))return {voucherUnavailable:true};
  const legacyId = `FSP-${record.kind === 'peserta' ? 'P' : 'T'}-${record.idempotencyKey.replaceAll('-', '').toUpperCase()}`;
  // This built-in key is used solely with strictly synthetic preview identifiers.
  const secret = env.REGISTRATION_NIK_KEY ?? 'fespang-preview-only-synthetic-nik';
  let hash = await fingerprint(record.nik || 'no-nik:' + record.idempotencyKey, secret);
  const payload = JSON.stringify(record.details);
  const db = env.REGISTRATION_DB;
  if (record.kind === 'tenant' && record.nik) {
    // Preserve retries of submissions reserved before tenant identity became per application.
    const legacy = await db.prepare(`
      SELECT 1 FROM registration_number_reservations
      WHERE request_key = ? AND kind = 'tenant' AND nik_fingerprint = ?
      UNION ALL
      SELECT 1 FROM registrations WHERE id = ? AND event = ? AND kind = 'tenant' AND nik_fingerprint = ?
      LIMIT 1
    `).bind(record.idempotencyKey, hash, legacyId, event, hash).first();
    if (!legacy) hash = await fingerprint(`tenant:${record.idempotencyKey}:${record.nik}`, secret);
  }
  const byIdentity = () => db.prepare(`
    SELECT id, status, payload_json, document_key FROM registrations WHERE event = ? AND kind = ? AND nik_fingerprint = ?
  `).bind(event, record.kind, hash).first();
  let row = await byIdentity();
  let id = legacyId;
  if (row?.id !== legacyId) {
    if (!row) {
      // This statement reserves and commits a number before any document writes.
      // Reservations remain in D1 even if the registration fails later.
      await db.prepare(`
        INSERT INTO registration_number_reservations (kind, number, request_key, nik_fingerprint)
        SELECT ?, candidate, ?, ?
        FROM (SELECT COALESCE(MAX(number), 0) + 1 AS candidate
              FROM registration_number_reservations WHERE kind = ?)
        WHERE candidate <= 99999
        ON CONFLICT(request_key) DO NOTHING
      `).bind(record.kind, record.idempotencyKey, hash, record.kind).run();
    }
    const reserved = await db.prepare(`
      SELECT kind, number, nik_fingerprint FROM registration_number_reservations WHERE request_key = ?
    `).bind(record.idempotencyKey).first();
    if (!reserved) return row ? { duplicate: true } : { numbersExhausted: true };
    if (reserved.kind !== record.kind || reserved.nik_fingerprint !== hash) return { duplicate: true };
    id = `FSP-${record.kind === 'peserta' ? 'P' : 'T'}-${String(reserved.number).padStart(5, '0')}`;
  }
  const sameSubmission = row => row.id === id && row.payload_json === payload;
  if (row && !sameSubmission(row)) return { duplicate: true };
  const documentKey = `${event}/${record.kind}/${id}-${hash}.png`;
  const otherKey = `${event}/other/${id}-${hash}.png`;
  let canCopyDocument = false;
  if (!row) {
    const document = record.documentBytes
      ? await watermarkIdentityDocument(env, record.documentBytes)
      : (record.manualImport || record.liveRegistration) ? null : Uint8Array.from(atob(sampleKtp), char => char.charCodeAt(0));
    const other = record.otherBytes ? await normalizePaymentProof(env.REGISTRATION_IMAGES, record.otherBytes) : null;
    if (other) await env.REGISTRATION_DOCUMENTS.put(otherKey, other, {
      httpMetadata: { contentType: 'image/png' },
      customMetadata: { driveFilename: attachmentFilename(id, record.name, 'other') },
    });
    if (document) {
      await env.REGISTRATION_DOCUMENTS.put(documentKey, document,
        { httpMetadata: { contentType: 'image/png' },
          customMetadata: { driveFilename: attachmentFilename(id, record.name, 'ktp') } });
      canCopyDocument = true;
    }
    await db.prepare(`
      INSERT INTO registrations (event, kind, id, nik_fingerprint, full_name, email, whatsapp, payload_json, document_key, status)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review'
      WHERE ? IS NULL OR (? > unixepoch() AND EXISTS (
        SELECT 1 FROM tenant_batch_vouchers WHERE voucher_number = ? AND ?='tenant' AND registration_id IS NULL
      ))
      ON CONFLICT DO NOTHING
    `).bind(event, record.kind, id, hash, record.name, record.email, record.whatsapp, payload, documentKey, voucherClaim?.number ?? null,
        voucherClaim?.expires ?? null, voucherClaim?.number ?? null, record.kind).run();
    row = await byIdentity();
    if (!row || !sameSubmission(row)) {
      if (!row || row.id !== id) {
        const owner = await db.prepare('SELECT id FROM registrations WHERE id = ?').bind(id).first();
        if (!owner) {
          await env.REGISTRATION_DOCUMENTS.delete(documentKey);
          if (other) await env.REGISTRATION_DOCUMENTS.delete(otherKey);
        }
      }
      return voucherClaim && !row ? { voucherUnavailable: true } : { duplicate: true };
    }
  }
  if (!canCopyDocument) {
    const document = await env.REGISTRATION_DOCUMENTS.head(row.document_key);
    canCopyDocument = Boolean(document?.customMetadata?.driveFilename);
  }
  if (canCopyDocument) {
    await db.prepare(`
      INSERT OR IGNORE INTO registration_drive_exports (registration_id) VALUES (?)
    `).bind(id).run();
  }
  if ((record.otherBytes || record.manualImport || record.liveRegistration) && await env.REGISTRATION_DOCUMENTS.head(otherKey)) {
    await db.prepare("INSERT OR IGNORE INTO registration_drive_exports (registration_id, attachment_type, object_key) VALUES (?, 'other', ?)")
      .bind(id, otherKey).run();
  }
  if (ctx) {
    ctx.waitUntil((async () => {
      if ((canCopyDocument || record.otherBytes) && env.GOOGLE_DRIVE_REFRESH_TOKEN) await exportDocuments(env, id);
      if (env.GOOGLE_SHEETS_TARGETS) await exportRegistrations(env, id);
    })().catch(() => console.warn('Registration export pending retry')));
  }
  const settings = record.kind === 'peserta'
    ? await db.prepare('SELECT participant_fee_idr FROM registration_settings WHERE event = ?').bind(event).first()
    : null;
  const payment = record.kind === 'peserta'
    ? { status: 'not_available', amountIdr: settings?.participant_fee_idr ?? null }
    : null;
  return { registrationNumber: id, status: row.status, payment };
}

