import { registrationPath, saveRegistration, validatePreviewRegistration } from './registrations.mjs';
import { exportRegistrations } from './sheets.mjs';
import { exportDocuments } from './drive.mjs';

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
  if (hostname !== previewHost && !local) return null;
  const { TURNSTILE_SITE_KEY: sitekey, TURNSTILE_SECRET_KEY: secret } = env;
  if (sitekey || secret) return sitekey && secret ? { sitekey, secret, test: false } : null;
  return { sitekey: testSitekey, secret: testSecret, test: true };
}

async function readPayload(request) {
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
      if (size > 4096) {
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
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const registration = url.pathname === registrationPath;
    const driveExportRequest = url.pathname === driveExportPath;
    const exportRequest = url.pathname === exportPath || driveExportRequest;
    if (url.pathname !== configPath && url.pathname !== verifyPath && !registration && !exportRequest) {
      return env.ASSETS.fetch(request);
    }

    const keys = previewKeys(url.hostname, env);
    if (!keys) return json({ error: 'preview-unavailable' }, 404);
    const expectedMethod = url.pathname === configPath ? 'GET' : 'POST';
    if (request.method !== expectedMethod) {
      return json({ error: 'method-not-allowed' }, 405, { Allow: expectedMethod });
    }
    const hasStorage = Boolean(env.REGISTRATION_DB && env.REGISTRATION_DOCUMENTS);
    if (url.pathname === configPath) {
      return json({ sitekey: keys.sitekey, ...(hasStorage ? { registration: true } : {}) });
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
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'invalid-origin' }, 403);
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
      return json({ error: 'invalid-content-type' }, 415);
    }

    const payload = await readPayload(request);
    const token = payload?.token;
    const record = registration ? validatePreviewRegistration(payload) : null;
    if (registration && !record) return json({ error: 'invalid-preview-data' }, 400);
    const action = record?.kind ?? payload?.action;
    if (typeof token !== 'string' || !token.trim() || token.length > 2048 || !actions.has(action)) {
      return json({ error: 'invalid-request' }, 400);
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
      const result = await saveRegistration(env, record, ctx);
      return result.duplicate ? json({ error: 'duplicate-registration' }, 409) : json(result, 201);
    } catch {
      console.warn('Registration write failed');
      return json({ error: 'storage-unavailable' }, 503);
    }
  },
};
