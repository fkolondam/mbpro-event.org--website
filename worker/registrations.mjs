import { sampleIdentity, sampleNames, sampleKtp, boothNeeds } from './registration-fixture.mjs';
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
  let canCopyDocument = false;
  if (!row) {
    const byId = await db.prepare('SELECT nik_fingerprint FROM registrations WHERE id = ?').bind(id).first();
    if (byId && byId.nik_fingerprint !== hash) return { duplicate: true };
    await env.REGISTRATION_DOCUMENTS.put(documentKey,
      Uint8Array.from(atob(sampleKtp), char => char.charCodeAt(0)),
      { httpMetadata: { contentType: 'image/png' },
        customMetadata: { driveFilename: encodeURIComponent(attachmentFilename(record.name, record.nik)) } });
    canCopyDocument = true;
    await db.prepare(`
      INSERT INTO registrations (event, kind, id, nik_fingerprint, full_name, email, whatsapp, payload_json, document_key, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review') ON CONFLICT DO NOTHING
    `).bind(event, record.kind, id, hash, record.name, record.email, record.whatsapp, payload, documentKey).run();
    row = await byIdentity();
    if (!row || !sameSubmission(row)) {
      if (!row || row.id !== id) {
        const owner = await db.prepare('SELECT id FROM registrations WHERE id = ?').bind(id).first();
        if (!owner) await env.REGISTRATION_DOCUMENTS.delete(documentKey);
      }
      return { duplicate: true };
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
  if (canCopyDocument && env.GOOGLE_DRIVE_REFRESH_TOKEN && ctx) {
    ctx.waitUntil(exportDocuments(env, id).catch(() => console.warn('Registration document export pending retry')));
  }
  if (env.GOOGLE_SHEETS_TARGETS && ctx) {
    ctx.waitUntil(exportRegistrations(env, id).catch(() => console.warn('Registration export pending retry')));
  }
  const settings = record.kind === 'peserta'
    ? await db.prepare('SELECT participant_fee_idr FROM registration_settings WHERE event = ?').bind(event).first()
    : null;
  const payment = record.kind === 'peserta'
    ? { status: 'not_available', amountIdr: settings?.participant_fee_idr ?? null }
    : null;
  return { registrationNumber: id, status: row.status, payment };
}
