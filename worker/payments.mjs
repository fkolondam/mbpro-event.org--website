import { withSheetMutex } from './sheet-mutex.mjs';
import { boundRegistrationPng } from './ktp-watermark.mjs';
import { googleAccessToken } from './google-oauth.mjs';
import { sheetTargets } from './sheets.mjs';
import { maxEncodedRegistrationFile, maxRegistrationFileBytes } from './registration-limits.mjs';

export function transferDetails(env, kind = 'peserta') {
  const { REGISTRATION_BANK: bank, REGISTRATION_BANK_ACCOUNT: account, REGISTRATION_BANK_HOLDER: holder } = env;
  const amount = Number(kind === 'tenant' ? env.REGISTRATION_TENANT_FEE_IDR : env.REGISTRATION_FEE_IDR);
  if (!bank || account === '0101010101' || !/^\d{5,24}$/.test(account ?? '') || (bank.toUpperCase() === 'BCA' && account.length !== 10) || !holder || !Number.isSafeInteger(amount) || amount <= 0) return null;
  return { bank, account, holder, amount };
}

export function decodePaymentProof(value) {
  if (typeof value !== 'string' || value.length > maxEncodedRegistrationFile) return null;
  try {
    const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
    return bytes.length >= 32 && bytes.length <= maxRegistrationFileBytes ? bytes : null;
  } catch {
    return null;
  }
}

export async function normalizePaymentProof(images, bytes) {
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!png && !jpeg) throw new Error('Invalid payment image');
  const blob = new Blob([bytes]);
  const info = await images.info(blob.stream());
  if (!Number.isInteger(info.width) || !Number.isInteger(info.height) || info.width < 1 || info.height < 1 ||
      info.width * info.height > 20_000_000) throw new Error('Invalid payment image');
  const response = (await images.input(blob.stream()).transform({ width: 1600, height: 1600, fit: 'scale-down' })
    .output({ format: 'image/png', anim: false })).response();
  if (!response.ok || response.headers.get('Content-Type') !== 'image/png') throw new Error('Invalid payment image');
  return (await boundRegistrationPng(images, await response.arrayBuffer())).buffer;
}

export function syncPaymentDecisions(env) {return withSheetMutex(env,()=>syncPaymentDecisionsUnlocked(env),{paid:0});}
async function syncPaymentDecisionsUnlocked(env) {
  const participant = await syncPaymentLane(env, 'peserta', env.REGISTRATION_PAYMENT_REVIEW_SHEET, 'I', 'J', 'K');
  const tenant = await syncPaymentLane(env, 'tenant', env.REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET, 'L', 'M', 'N');
  return { paid: participant.paid + tenant.paid };
}

async function syncPaymentLane(env, kind, reviewSheet, idColumn, decisionColumn, adminColumn) {
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  const target = targets.find(item => item.kind === kind &&
    `${item.spreadsheetId}:${item.sheet}` === reviewSheet);
  if (!target) return { paid: 0 };

  const destination = `${target.spreadsheetId}:${target.sheet}`;
  const db = env.REGISTRATION_DB;
  const { results: jobs } = await db.prepare(`
    SELECT COALESCE(s.sheet_row, r.seq + 1) AS sheet_row, p.registration_id FROM registration_payments p
    JOIN registrations r ON r.id = p.registration_id
    JOIN registration_sheet_exports e ON e.registration_seq = r.seq AND e.destination = ? AND e.payment_exported = 1
    LEFT JOIN registration_sheet_rows s ON s.registration_seq = r.seq AND s.destination = e.destination
    WHERE p.status = 'pending_payment_verification' AND r.kind = ? AND r.status <> 'cancelled'
      AND NOT EXISTS(SELECT 1 FROM registration_payment_proof_audit a WHERE a.registration_id=r.id AND a.sheet_reset_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM registration_payment_notification_hold h WHERE h.registration_id=r.id)
    ORDER BY p.last_checked_at, r.seq LIMIT 50
  `).bind(destination, kind).all();
  if (!jobs.length) return { paid: 0 };

  const token = await googleAccessToken(env);
  const query = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE' });
  for (const job of jobs) {
    query.append('ranges', `'${target.sheet}'!${idColumn}${job.sheet_row}`);
    query.append('ranges', `'${target.sheet}'!${decisionColumn}${job.sheet_row}:${adminColumn}${job.sheet_row}`);
  }
  const response = await fetch(new Request(
    `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values:batchGet?${query}`,
    { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(10_000) },
  ));
  if (!response.ok) throw new Error('Payment review sync failed');
  const { valueRanges } = await response.json();
  if (!Array.isArray(valueRanges) || valueRanges.length !== jobs.length * 2) {
    throw new Error('Payment review response mismatch');
  }
  let paid = 0;
  for (const [index, job] of jobs.entries()) {
    const sheetId = valueRanges[index * 2]?.values?.[0]?.[0];
    const [decision, admin] = valueRanges[index * 2 + 1]?.values?.[0] ?? [];
    if (sheetId === job.registration_id && decision === 'Sudah Bayar' && admin === 'Disetujui') {
      const updated = await db.prepare(`
        UPDATE registration_payments SET status = 'paid', paid_at = CURRENT_TIMESTAMP
        WHERE registration_id = ? AND status = 'pending_payment_verification'
          AND EXISTS (SELECT 1 FROM registrations r WHERE r.id=registration_payments.registration_id AND r.status <> 'cancelled')
          AND NOT EXISTS(SELECT 1 FROM registration_payment_proof_audit a WHERE a.registration_id=registration_payments.registration_id AND a.sheet_reset_at IS NULL)
      `).bind(job.registration_id).run();
      paid += updated.meta?.changes ?? updated.changes ?? 0;
    } else {
      await db.prepare('UPDATE registration_payments SET last_checked_at = CURRENT_TIMESTAMP WHERE registration_id = ?')
        .bind(job.registration_id).run();
    }
  }
  return { paid };
}

export async function paymentStatusTokenHash(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

