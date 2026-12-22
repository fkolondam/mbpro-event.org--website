import { runParticipantLiveAcceptance } from './participant-live-acceptance.mjs';
import { syncReportPeserta } from './report-peserta.mjs';
import { syncFinalSheetStatus } from './final-sheet-status.mjs';
import { runSheetMaintenance } from './sheet-maintenance.mjs';
import { monitorEmailDelivery } from './email-delivery-monitor.mjs';
import { reconcileEmailSent } from './email-sent-reconciliation.mjs';
import { resetRejectedProofSheets, syncEmailStatusSheets } from './email-sheet-status.mjs';
import { runNotificationDrafts, runAutomaticEmailSend } from './notification-engine.mjs';
import { recoveryEndpoint } from './registration-recovery.mjs';
import { deleteUnverifiedParticipant } from './registration-correction.mjs';
import { applyPaidProofReplacements } from './paid-proof-replacement.mjs';
import { importManualRegistration } from './manual-registration.mjs';
import { batchVoucherQR, handleBatchVoucherPage, readBatchVoucherCookie, voucherScanCode } from './tenant-batch-vouchers.mjs';
import { renderRegistrationCard } from './registration-card-art.mjs';
import { archiveAndSendRegistrationCards } from './registration-card-delivery.mjs';
import { createRegistrationSession, findRegistrationSession, publicRegistrationSession, saveSessionProof, sessionCookie } from './registration-sessions.mjs';
import { paymentStatusTokenHash, syncPaymentDecisions, transferDetails } from './payments.mjs';
import { maxEncodedRegistrationFile } from './registration-limits.mjs';
import { registrationPath, saveRegistration, validateLiveRegistration, validatePreviewRegistration } from './registrations.mjs';
import { exportRegistrations, exportRenderedCardLinks } from './sheets.mjs';
import { documentCutoff, exportDocuments, purgeExpiredDocuments, purgeRejectedProofs } from './drive.mjs';

const previewHost = 'feature-fespang-registration-foundatio-mbpro-event-org--website.franky-11a.workers.dev';
const configPath = '/api/fespang/v1/registration-preview/config';
const verifyPath = '/api/fespang/v1/registration-preview/verify';
const actions = new Set(['peserta', 'tenant', 'brief']);
const exportPath = registrationPath + '/export';
const driveExportPath = registrationPath + '/export/drive';
const testSitekey = '1x00000000000000000000AA';
const testSecret = '1x0000000000000000000000000000000AA';

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...headers },
  });
}

function previewKeys(hostname, env) {
  const local = hostname === 'localhost' || hostname === '127.0.0.1';
  const voucherPreviewHost = 'feature-fespang-tenant-voucher-batch-mbpro-event-org--website.franky-11a.workers.dev';
  const participantPreviewHost = 'feature-fespang-peserta-vouchers-mbpro-event-org--website.franky-11a.workers.dev';
  if (hostname !== previewHost && hostname !== voucherPreviewHost && hostname !== participantPreviewHost && !local) return null;
  const { TURNSTILE_SITE_KEY: sitekey, TURNSTILE_SECRET_KEY: secret } = env;
  if (sitekey || secret) return sitekey && secret ? { sitekey, secret, test: false } : null;
  return { sitekey: testSitekey, secret: testSecret, test: true };
}

function liveKeys(hostname, env) {
  if (hostname !== 'mbpro-event.org' || env.REGISTRATION_LIVE !== 'true') return null;
  const { TURNSTILE_SITE_KEY: sitekey, TURNSTILE_SECRET_KEY: secret } = env;
  if (!sitekey?.startsWith('0x') || !secret?.startsWith('0x') ||
      !env.REGISTRATION_IMAGES || !env.REGISTRATION_NIK_KEY || env.REGISTRATION_NIK_KEY.length < 32 ||
      !transferDetails(env) || !transferDetails(env, 'tenant') ||
      !env.REGISTRATION_PAYMENT_REVIEW_SHEET || !env.REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET ||
      !env.REGISTRATION_NOTICE || !env.REGISTRATION_NOTICE_VERSION ||
      !env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET || !env.GOOGLE_OAUTH_REFRESH_TOKEN ||
      !env.GOOGLE_DRIVE_REFRESH_TOKEN || !env.GOOGLE_DRIVE_PESERTA_FOLDER_ID ||
      !env.GOOGLE_DRIVE_TENANT_FOLDER_ID || !env.GOOGLE_SHEETS_TARGETS || documentCutoff(env) === null) return null;
  return { sitekey, secret };
}

async function readPayload(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let value = '';
  try {
    while (true) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      value += decoder.decode(chunk, { stream: true });
    }
    return JSON.parse(value + decoder.decode());
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export default {
  async scheduled(controller, env) {
    const live = env.REGISTRATION_PAYMENT_REVIEW_SHEET && env.REGISTRATION_LIVE === 'true';
    if (controller.cron === '* * * * *') {
      if (live) await runParticipantLiveAcceptance(env).catch(() => console.warn('Participant acceptance pending'));
      if(live) await applyPaidProofReplacements(env).catch(() => console.warn('Proof replacement pending retry'));
      if (live) await exportDocuments(env, null, true).catch(() => console.warn('Rendered Drive export pending retry'));
      if (live) await runNotificationDrafts(env,renderRegistrationCard).catch(() => console.warn('Notification draft cycle pending review'));
      if(live) await runAutomaticEmailSend(env).catch(() => console.warn('Automatic email cycle pending review'));
      return;
    }
    if (controller.cron === '1-59/5 * * * *') {
      if (live) {
        await runSheetMaintenance(env).catch(() => console.warn('Sheet maintenance pending reconciliation'));
        await resetRejectedProofSheets(env).catch(() => console.warn('Rejected proof sheet reset pending'));
        await exportRegistrations(env).catch(() => console.warn('Registration export pending retry'));
        await syncPaymentDecisions(env).catch(() => console.warn('Payment review sync pending retry'));
        await syncFinalSheetStatus(env).catch(() => console.warn('Final payment sheet status pending retry'));
        await exportRenderedCardLinks(env).catch(() => console.warn('Rendered card links export pending retry'));
        await reconcileEmailSent(env).catch(() => console.warn('Sent email reconciliation pending'));
        await monitorEmailDelivery(env).catch(() => console.warn('Delivery status reconciliation pending'));
        await syncEmailStatusSheets(env).catch(() => console.warn('Email status sheet sync pending'));
        await syncReportPeserta(env).catch(() => console.warn('Registration report sync pending'));
      }
      return;
    }
    if (controller.cron === '2-59/5 * * * *') {
      if (live) await archiveAndSendRegistrationCards(env).catch(() => console.warn('Registration card delivery pending retry'));
      return;
    }
    if (live) await exportDocuments(env).catch(() => console.warn('Drive attachment export pending retry'));
    const result = await purgeExpiredDocuments(env);
    if(live)await purgeRejectedProofs(env).catch(() => console.warn("Rejected proof cleanup pending"));
    if (result.failed) console.warn('KTP retention cleanup has pending items');
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === registrationPath + '/resume') {
      try { return await recoveryEndpoint(request,env); } catch { return json({error:'recovery-unavailable'},503); }
    }
    if (request.method === 'GET' && env.REGISTRATION_DB &&
        (url.hostname === 'mbpro-event.org' || previewKeys(url.hostname, env))) {
      const voucherPage = await handleBatchVoucherPage(request, env.REGISTRATION_DB, url);
      if (voucherPage) return voucherPage;
    }
    if (url.pathname === registrationPath + '/card.png') {
      if (request.method !== 'GET' || !env.REGISTRATION_DB ||
          (url.hostname !== 'mbpro-event.org' && !previewKeys(url.hostname, env))) return json({ error: 'not-found' }, 404);
      const row = await findRegistrationSession(env, request, url.searchParams.get('kind'));
      if (row?.recovery_session || row?.payment_status !== 'paid' || !row.card_code || !row.voucher_code) return json({ error: 'not-found' }, 404);
      const voucher = url.searchParams.get('view') === 'voucher';
      const png = await renderRegistrationCard(env, { ...row, registration_id: row.id }, voucher, url.origin);
      return new Response(png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' } });
    }
    if (url.pathname === registrationPath + '/voucher/verify') {
      const key = env.REGISTRATION_VOUCHER_STAFF_KEY;
      if (request.method !== 'POST' || !env.REGISTRATION_DB || !key || key.length < 32 ||
          (url.hostname !== 'mbpro-event.org' && !previewKeys(url.hostname, env))) return json({ error: 'not-found' }, 404);
      if (request.headers.get('Origin') !== url.origin || request.headers.get('Authorization') !== 'Bearer ' + key) {
        return json({ error: 'not-authorized' }, 403);
      }
      const payload = await readPayload(request, 256);
      const voucherCode = voucherScanCode(payload?.code, url.origin);
      if (!voucherCode) return json({ valid: false });
      const row = await env.REGISTRATION_DB.prepare(`
        SELECT COALESCE(CASE WHEN c.voucher_code GLOB 'FSP26-A-*' THEN (SELECT voucher_number FROM tenant_batch_vouchers WHERE registration_id=c.registration_id) WHEN c.voucher_code GLOB 'FSP26-P-*' THEN (SELECT voucher_number FROM participant_batch_vouchers WHERE registration_id=c.registration_id) END,c.voucher_number) AS voucher_number,c.registration_id,r.kind
        FROM registration_cards c JOIN registrations r ON r.id=c.registration_id
        JOIN registration_payments p ON p.registration_id=c.registration_id AND p.status='paid'
 
        WHERE c.voucher_code=?
      `).bind(voucherCode).first();
      if (row) return json({ valid: true, ...row });
      if (/^FSP26-A-/.test(voucherCode)) {
        const reserved = await env.REGISTRATION_DB.prepare('SELECT voucher_number FROM tenant_batch_vouchers WHERE qr_token=?')
          .bind(voucherCode).first();
        if (reserved) return json({
          valid: true, active: false, ...reserved, validationURL: batchVoucherQR(voucherCode, url.origin),
        });
      }
      return json({ valid: false });
    }
    if (url.pathname === registrationPath + '/session' || url.pathname === registrationPath + '/payment') {
      const canAccess = url.hostname === 'mbpro-event.org' || previewKeys(url.hostname, env);
      if (!canAccess || !env.REGISTRATION_DB) return json({ error: 'not-found' }, 404);
      const paymentUpload = url.pathname.endsWith('/payment');
      if (request.method !== (paymentUpload ? 'POST' : 'GET')) return json({ error: 'method-not-allowed' }, 405);
      if (paymentUpload && (request.headers.get('Origin') !== url.origin ||
          request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')) {
        return json({ error: 'invalid-origin' }, 403);
      }
      try {
        const row = await findRegistrationSession(env, request, url.searchParams.get('kind'));
        if (!row) return json({ error: 'session-not-found' }, 404);
        if (!paymentUpload) return json(publicRegistrationSession(row));
        const cutoff = documentCutoff(env);
        if (cutoff !== null && Date.now() >= cutoff - 120_000) return json({ error: 'registration-closed' }, 409);
        const payload = await readPayload(request, maxEncodedRegistrationFile + 8192);
        const saved = await saveSessionProof(env, row, payload, ctx);
        return saved ? json(saved) : json({ error: 'invalid-payment-proof' }, 400);
      } catch {
        return json({ error: 'storage-unavailable' }, 503);
      }
    }
    if (url.pathname === registrationPath + '/payment-status') {
      if (url.hostname !== 'mbpro-event.org' || request.method !== 'GET' || !env.REGISTRATION_DB) {
        return json({ error: 'not-found' }, 404);
      }
      const hash = await paymentStatusTokenHash(request.headers.get('Authorization')?.replace(/^Bearer /, ''));
      if (!hash) return json({ error: 'not-found' }, 404);
      const payment = await env.REGISTRATION_DB.prepare('SELECT registration_id, status FROM registration_payments WHERE status_token_hash = ?')
        .bind(hash).first();
      return payment ? json({ registrationNumber: payment.registration_id, status: payment.status })
        : json({ error: 'not-found' }, 404);
    }
    if (url.pathname.startsWith(registrationPath + '/payment-proof/')) {
      return json({ error: 'not-found' }, 404);
    }
    if (url.pathname === registrationPath + '/correct-participant') {
      const key = env.REGISTRATION_MANUAL_IMPORT_KEY;
      if (request.method !== 'POST' || url.hostname !== 'mbpro-event.org' || !env.REGISTRATION_DB || !env.REGISTRATION_DOCUMENTS ||
          !key || key.length < 32 || request.headers.get('Authorization') !== 'Bearer ' + key) return json({error:'not-authorized'},403);
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return json({error:'invalid-content-type'},415);
      try {
        const result = await deleteUnverifiedParticipant(env, await readPayload(request, 4096));
        return result ? json(result) : json({error:'correction-not-eligible'},409);
      } catch (error) {
        console.warn('Participant correction pending retry', error.message);
        return json({error:'correction-pending-retry'},503);
      }
    }
    if (url.pathname === registrationPath + '/manual-import') {
      const key = env.REGISTRATION_MANUAL_IMPORT_KEY;
      if (request.method !== 'POST' || !env.REGISTRATION_DB || !env.REGISTRATION_DOCUMENTS ||
          (!liveKeys(url.hostname, env) && !previewKeys(url.hostname, env)) ||
          !key || key.length < 32 || request.headers.get('Authorization') !== 'Bearer ' + key) {
        return json({ error: 'not-authorized' }, 403);
      }
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
        return json({ error: 'invalid-content-type' }, 415);
      }
      const cutoff = documentCutoff(env);
      if (cutoff !== null && Date.now() >= cutoff - 120_000) return json({ error: 'registration-closed' }, 409);
      try {
        const result = await importManualRegistration(env, await readPayload(request, 3 * maxEncodedRegistrationFile + 8192), ctx);
        if (!result) return json({ error: 'invalid-manual-registration' }, 400);
        if (!result.registrationNumber) return json({ error: 'duplicate-or-number-unavailable' }, 409);
        return json(result, 201);
      } catch {
        console.warn('Manual registration import pending retry');
        return json({ error: 'storage-unavailable' }, 503);
      }
    }
    const registration = url.pathname === registrationPath;
    const driveExportRequest = url.pathname === driveExportPath;
    const exportRequest = url.pathname === exportPath || driveExportRequest;
    if (url.pathname !== configPath && url.pathname !== verifyPath && !registration && !exportRequest) {
      return env.ASSETS.fetch(request);
    }

    const live = liveKeys(url.hostname, env);
    const keys = live ?? previewKeys(url.hostname, env);
    if (live && url.pathname === verifyPath) return json({ error: 'preview-unavailable' }, 404);
    if (!keys) return json({ error: 'preview-unavailable' }, 404);
    const expectedMethod = url.pathname === configPath ? 'GET' : 'POST';
    if (request.method !== expectedMethod) {
      return json({ error: 'method-not-allowed' }, 405, { Allow: expectedMethod });
    }
    const hasStorage = Boolean(env.REGISTRATION_DB && env.REGISTRATION_DOCUMENTS);
    if (url.pathname === configPath) {
      const open = hasStorage && (!live || Date.now() < documentCutoff(env) - 120_000);
      return json({ sitekey: keys.sitekey, ...(open ? { registration: true, paymentSession: true } : {}),
        ...(live && open ? { live: true, transfers: { peserta: transferDetails(env), tenant: transferDetails(env, 'tenant') }, notice: env.REGISTRATION_NOTICE, noticeVersion: env.REGISTRATION_NOTICE_VERSION } : {}) });
    }
    if ((registration || exportRequest) && !hasStorage) return json({ error: 'storage-unavailable' }, 503);
    if (exportRequest) {
      const secret = env.REGISTRATION_EXPORT_KEY;
      if (!secret || secret.length < 32 || request.headers.get('Authorization') !== `Bearer ${secret}`) {
        return json({ error: 'forbidden' }, 403);
      }
      try {
        const result = driveExportRequest ? await exportDocuments(env) : await exportRegistrations(env);
        return json(result, result.failed ? 503 : 200);
      } catch {
        return json({ error: 'export-unavailable' }, 503);
      }
    }
    if (registration) {
      const cutoff = documentCutoff(env);
      if (cutoff !== null && Date.now() >= cutoff - 120_000) {
        return json({ error: 'registration-closed' }, 409);
      }
    }
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'invalid-origin' }, 403);
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
      return json({ error: 'invalid-content-type' }, 415);
    }

    const payload = await readPayload(request, live ? 2 * maxEncodedRegistrationFile + 8192 : 4096);
    const token = payload?.token;
    const fields = {};
    const record = live
      ? validateLiveRegistration(payload, env.REGISTRATION_NOTICE_VERSION, fields)
      : registration ? validatePreviewRegistration(payload) : null;
    if (registration && !record) {
      return json({
        error: live ? 'invalid-registration-data' : 'invalid-preview-data',
        ...(live ? { fields } : {}),
        challengeUsed: false,
      }, 400);
    }
    const sessionToken = record ? payload.statusToken : null;
    if ((live && record || sessionToken != null) && !/^[a-f0-9]{64}$/.test(sessionToken ?? '')) {
      return json({ error: 'invalid-session-token', challengeUsed: false }, 400);
    }
    const action = record?.kind ?? payload?.action;
    if (typeof token !== 'string' || !token.trim() || token.length > 2048 || !actions.has(action)) {
      return json({ error: 'invalid-request', challengeUsed: false }, 400);
    }

    try {
      const verification = new Request('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: keys.secret, response: token }),
        signal: globalThis.AbortSignal?.timeout?.(7000),
        redirect: 'manual',
      });
      const response = await fetch(verification);
      if (!response.ok) {
        console.warn('Turnstile Siteverify HTTP status:', response.status);
        return json({ error: 'verification-unavailable' }, 503);
      }
      const result = await response.json();
      // Cloudflare's official test credentials return a fixed hostname and omit action.
      if (result.success !== true ||
          (!keys.test && (result.hostname !== url.hostname || result.action !== action))) {
        return json({ error: 'invalid-challenge' }, 422);
      }
      if (!registration) return json({ verified: true, stored: false });
    } catch (error) {
      const failure = error instanceof Error ? error.name : 'UnknownError';
      console.warn('Turnstile Siteverify request failed:', failure);
      return json({ error: 'verification-unavailable' }, 503);
    }
    try {
      const existing = sessionToken && await findRegistrationSession(env, request, record.kind);
      const additionalTenant = record.kind === 'tenant' && payload.additionalTenant === true;
      const ownerHash = sessionToken ? await paymentStatusTokenHash(sessionToken) : null;
      if (existing && (!additionalTenant || existing.token_hash === ownerHash)) {
        return json(publicRegistrationSession(existing), 200);
      }
      if (ownerHash) record.details.sessionOwnerHash = ownerHash;
      const voucherClaim = sessionToken && record.kind==='tenant' && !additionalTenant
        ? await readBatchVoucherCookie(request, env.REGISTRATION_DB, record.kind) : undefined;
      if (voucherClaim === null) return json({ error: 'voucher-claim-unavailable' }, 409);
      if (voucherClaim) record.details.batchVoucherNumber = voucherClaim.number;
      const result = await saveRegistration(env, record, sessionToken ? null : ctx, voucherClaim);
      if (result.voucherUnavailable) return json({ error: 'voucher-claim-unavailable' }, 409);
      if (result.numbersExhausted) return json({ error: 'registration-numbers-exhausted' }, 503);
      if (result.duplicate) return json({ error: 'duplicate-registration' }, 409);
      if (!sessionToken) return json(result, 201);
      if (!await createRegistrationSession(env, result.registrationNumber, record.kind, sessionToken, !live)) {
        return json({ error: 'duplicate-registration' }, 409);
      }
      const cookie = sessionCookie(record.kind, sessionToken, url.protocol === 'https:');
      const session = await findRegistrationSession(env, new Request(url, {
        headers: { Cookie: cookie.split(';')[0] },
      }), record.kind);
      ctx?.waitUntil((async () => {
        if (env.GOOGLE_DRIVE_REFRESH_TOKEN) await exportDocuments(env, result.registrationNumber);
        if (env.GOOGLE_SHEETS_TARGETS) await exportRegistrations(env, result.registrationNumber);
      })().catch(() => console.warn('Registration export pending retry')));
      return json(publicRegistrationSession(session), 201, { 'Set-Cookie': cookie });
    } catch {
      console.warn('Registration write failed');
      return json({ error: 'storage-unavailable' }, 503);
    }
  },
};


