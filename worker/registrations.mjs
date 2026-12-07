import { electricityOptions, tenantCategories } from './registration-reference.mjs';
import { decodePaymentProof, normalizePaymentProof, paymentStatusTokenHash, transferDetails } from './payments.mjs';
import { maxEncodedRegistrationFile, maxRegistrationFileBytes } from './registration-limits.mjs';
import { sampleIdentity, sampleNames, sampleKtp, boothNeeds } from './registration-fixture.mjs';
import { watermarkIdentityDocument } from './ktp-watermark.mjs';
import { exportRegistrations } from './sheets.mjs';
import { attachmentFilename, exportDocuments } from './drive.mjs';

export const registrationPath = '/api/fespang/v1/registrations';
const event = 'fespang-2026';
const allowedNeeds = new Set(boothNeeds.map(([name]) => name));

export function validatePreviewRegistration(payload) {
  if (!payload || !Object.hasOwn(sampleNames, payload.kind)) return null;
  const { kind, idempotencyKey, nik, name, email, whatsapp, document, healthy, needs, crewCount, watts } = payload;
  if (typeof nik !== 'string' || !/^0{10}\d{6}$/.test(nik) ||
      typeof idempotencyKey !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(idempotencyKey) ||
      name !== sampleNames[kind] || email !== sampleIdentity.email || whatsapp !== sampleIdentity.whatsapp ||
      document !== sampleKtp) return null;
  let details;
  if (kind === 'peserta') {
    if (healthy !== true) return null;
    details = { healthy: true };
  } else {
    if (!Number.isInteger(crewCount) || crewCount < 0 || crewCount > 3 ||
        !Array.isArray(needs) || needs.length > allowedNeeds.size ||
        needs.some(need => !allowedNeeds.has(need))) return null;
    if (needs.includes('electricity') && (!Number.isInteger(watts) || watts < 1 || watts > 100000)) return null;
    details = {
      businessName: 'Dapur Rasa Bogor', region: 'Kabupaten Bogor', productCategory: 'Pangan olahan',
      productDescription: 'Olahan pangan lokal khas Bogor.', crewCount, needs: [...new Set(needs)],
      ...(needs.includes('electricity') ? { watts } : {}),
    };
  }
  return { kind, idempotencyKey, nik, name, email, whatsapp, details };
}

export function validateLiveRegistration(payload, noticeVersion) {
  if (!payload || !noticeVersion || payload.noticeVersion !== noticeVersion || payload.privacy !== true ||
      !Object.hasOwn(sampleNames, payload.kind)) return null;
  const { kind, idempotencyKey, nik, name, email, whatsapp, document, healthy, needs, crewCount, watts } = payload;
  const validText = (value, limit) => typeof value === 'string' && value.trim().length > 0 &&
    value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
  if (typeof nik !== 'string' || !/^[1-9]\d{15}$/.test(nik) ||
      typeof idempotencyKey !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(idempotencyKey) ||
      !validText(name, 120) || !validText(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof whatsapp !== 'string' || !/^\+?\d{8,16}$/.test(whatsapp) ||
      typeof document !== 'string' || document.length > maxEncodedRegistrationFile) return null;
  let documentBytes;
  try {
    documentBytes = Uint8Array.from(atob(document), char => char.charCodeAt(0));
  } catch {
    return null;
  }
  if (documentBytes.length < 32 || documentBytes.length > maxRegistrationFileBytes) return null;

  const { bankAccountHolder } = payload;
  if (!validText(bankAccountHolder, 120)) return null;
  const details = { noticeVersion, bankAccountHolder: bankAccountHolder.trim() };
  if (kind === 'peserta') {
    if (healthy !== true) return null;
    details.healthy = true;
  } else {
    const { businessName, region, productCategory, productDescription } = payload;
    const electricity = electricityOptions.find(option => option.value === payload.electricityNeed);
    if (!validText(businessName, 120) || !validText(region, 100) || !tenantCategories.includes(productCategory) ||
        !validText(productDescription, 600) || !electricity || !Number.isInteger(crewCount) || crewCount < 0 || crewCount > 3 ||
        !Array.isArray(needs) || needs.length > allowedNeeds.size || needs.some(need => !allowedNeeds.has(need))) return null;
    const booth = [...new Set(needs.filter(need => need !== 'electricity'))];
    if (electricity.min > 0) {
      if (!Number.isInteger(watts) || watts < electricity.min || watts > electricity.max) return null;
      booth.unshift('electricity');
    }
    Object.assign(details, { businessName, region, productCategory, productDescription, crewCount, needs: booth,
      electricityNeed: electricity.value, ...(electricity.min > 0 ? { watts } : {}) });
  }
  const otherBytes = payload.otherDocument ? decodePaymentProof(payload.otherDocument) : null;
  if (payload.otherDocument && !otherBytes) return null;
  return { kind, idempotencyKey, nik, name: name.trim(), email, whatsapp, details, documentBytes, otherBytes,
    paymentBytes: decodePaymentProof(payload.paymentProof), statusToken: payload.statusToken };
}

async function fingerprint(nik, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${event}:${nik}`));
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function saveRegistration(env, record, ctx) {
  const id = `FSP-${record.kind === 'peserta' ? 'P' : 'T'}-${record.idempotencyKey.replaceAll('-', '').toUpperCase()}`;
  // This built-in key is used solely with strictly synthetic preview identifiers.
  const hash = await fingerprint(record.nik, env.REGISTRATION_NIK_KEY ?? 'fespang-preview-only-synthetic-nik');
  const documentKey = `${event}/${record.kind}/${id}-${hash}.png`;
  const payload = JSON.stringify(record.details);
  const db = env.REGISTRATION_DB;
  const byIdentity = () => db.prepare(`
    SELECT id, status, payload_json, document_key FROM registrations WHERE event = ? AND kind = ? AND nik_fingerprint = ?
  `).bind(event, record.kind, hash).first();
  const sameSubmission = row => row.id === id && row.payload_json === payload;
  let row = await byIdentity();
  if (row && !sameSubmission(row)) return { duplicate: true };
  const transfer = record.documentBytes ? transferDetails(env, record.kind) : null;
  const statusHash = transfer && await paymentStatusTokenHash(record.statusToken);
  const proofKey = `${event}/payment/${id}-${hash}.png`;
  const otherKey = `${event}/other/${id}-${hash}.png`;
  let canCopyDocument = false;
  if (!row) {
    const byId = await db.prepare('SELECT nik_fingerprint FROM registrations WHERE id = ?').bind(id).first();
    if (byId && byId.nik_fingerprint !== hash) return { duplicate: true };
    const document = record.documentBytes
      ? await watermarkIdentityDocument(env, record.documentBytes)
      : Uint8Array.from(atob(sampleKtp), char => char.charCodeAt(0));
    if (record.documentBytes && (!transfer || !record.paymentBytes || !statusHash)) {
      throw new Error('Payment proof is required');
    }
    const proof = transfer ? await normalizePaymentProof(env.REGISTRATION_IMAGES, record.paymentBytes) : null;
    const other = record.otherBytes ? await normalizePaymentProof(env.REGISTRATION_IMAGES, record.otherBytes) : null;
    const files = [[proofKey, proof, 'payment'], [otherKey, other, 'other']];
    for (const [key, bytes, type] of files) {
      if (bytes) await env.REGISTRATION_DOCUMENTS.put(key, bytes, {
        httpMetadata: { contentType: 'image/png' },
        customMetadata: { driveFilename: attachmentFilename(id, record.name, type) },
      });
    }
    await env.REGISTRATION_DOCUMENTS.put(documentKey, document,
      { httpMetadata: { contentType: 'image/png' },
        customMetadata: { driveFilename: attachmentFilename(id, record.name, 'ktp') } });
    canCopyDocument = true;
    await db.prepare(`
      INSERT INTO registrations (event, kind, id, nik_fingerprint, full_name, email, whatsapp, payload_json, document_key, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review') ON CONFLICT DO NOTHING
    `).bind(event, record.kind, id, hash, record.name, record.email, record.whatsapp, payload, documentKey).run();
    row = await byIdentity();
    if (!row || !sameSubmission(row)) {
      if (!row || row.id !== id) {
        const owner = await db.prepare('SELECT id FROM registrations WHERE id = ?').bind(id).first();
        if (!owner) {
          await env.REGISTRATION_DOCUMENTS.delete(documentKey);
          for (const [key, bytes] of files) if (bytes) await env.REGISTRATION_DOCUMENTS.delete(key);
        }
      }
      return { duplicate: true };
    }
  }
  if (transfer) {
    await db.prepare(`
      INSERT OR IGNORE INTO registration_payments (registration_id, amount_idr, proof_key, status_token_hash) VALUES (?, ?, ?, ?)
    `).bind(id, transfer.amount, proofKey, statusHash).run();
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
  if (transfer) {
    for (const [key, type] of [[otherKey, 'other'], [proofKey, 'payment']]) {
      if (type === 'payment' || await env.REGISTRATION_DOCUMENTS.head(key)) {
        await db.prepare('INSERT OR IGNORE INTO registration_drive_exports (registration_id, attachment_type, object_key) VALUES (?, ?, ?)')
          .bind(id, type, key).run();
      }
    }
  }
  if (ctx) {
    ctx.waitUntil((async () => {
      if (canCopyDocument && env.GOOGLE_DRIVE_REFRESH_TOKEN) await exportDocuments(env, id);
      if (env.GOOGLE_SHEETS_TARGETS) await exportRegistrations(env, id);
    })().catch(() => console.warn('Registration export pending retry')));
  }
  const settings = record.kind === 'peserta'
    ? await db.prepare('SELECT participant_fee_idr FROM registration_settings WHERE event = ?').bind(event).first()
    : null;
  if (transfer) {
    const payment = await db.prepare('SELECT status, amount_idr FROM registration_payments WHERE registration_id = ?')
      .bind(id).first();
    return { registrationNumber: id, status: payment.status,
      payment: { status: payment.status, amountIdr: payment.amount_idr } };
  }
  const payment = record.kind === 'peserta'
    ? { status: 'not_available', amountIdr: settings?.participant_fee_idr ?? null }
    : null;
  return { registrationNumber: id, status: row.status, payment };
}
