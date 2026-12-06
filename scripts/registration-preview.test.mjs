import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.mjs';

const preview = 'https://feature-fespang-registration-foundatio-mbpro-event-org--website.franky-11a.workers.dev';
const production = 'https://mbpro-event.org';
const path = '/api/fespang/v1/registration-preview';
const token = 'XXXX.DUMMY.TOKEN.XXXX';

function post({ origin = preview, target = preview, body = { token, action: 'peserta' } } = {}) {
  return new Request(target + path + '/verify', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('the preview API stays closed on production and unrelated preview hosts', async () => {
  for (const host of [production, 'https://other.franky-11a.workers.dev']) {
    const env = { TURNSTILE_SITE_KEY: 'example', TURNSTILE_SECRET_KEY: 'example' };
    assert.equal((await worker.fetch(new Request(host + path + '/config'), env)).status, 404);
    assert.equal((await worker.fetch(post({ origin: host, target: host }), env)).status, 404);
  }
});

test('valid configuration returns only a public sitekey and never caches', async () => {
  const request = new Request(preview + path + '/config');
  const env = { TURNSTILE_SITE_KEY: 'public-key', TURNSTILE_SECRET_KEY: 'test-private-binding' };
  const response = await worker.fetch(request, env);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { sitekey: 'public-key' });
  assert.equal((await worker.fetch(request, { TURNSTILE_SITE_KEY: 'only-sitekey' })).status, 404);
});

test('invalid requests stop before calling Siteverify', async () => {
  const malformed = post({ body: '{' });
  const foreign = post({ origin: 'https://example.org' });
  const unsupported = post({ body: { token, action: 'other' } });
  const oversized = post({ body: { token: 'x'.repeat(4096), action: 'peserta' } });
  const missing = post({ body: { action: 'tenant' } });
  for (const [request, status] of [[malformed, 400], [foreign, 403], [unsupported, 400], [oversized, 400], [missing, 400]]) {
    assert.equal((await worker.fetch(request, {})).status, status);
  }
  const response = await worker.fetch(new Request(preview + path + '/verify'), {});
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'POST');
});

test('all three forms validate with Cloudflare before indicating success', async (t) => {
  const siteverify = t.mock.method(globalThis, 'fetch', async (request) => {
    assert.equal(request.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('Content-Type'), 'application/json');
    const payload = await request.json();
    assert.equal(payload.response, token);
    assert.ok(payload.secret);
    return Response.json({ success: true, hostname: 'example.com' });
  });
  for (const action of ['peserta', 'tenant', 'brief']) {
    const response = await worker.fetch(post({ body: { token, action } }), {});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { verified: true, stored: false });
  }
  assert.equal(siteverify.mock.callCount(), 3);
});

test('real credentials require both matching hostname and action', async (t) => {
  const env = { TURNSTILE_SITE_KEY: 'public-key', TURNSTILE_SECRET_KEY: 'test-private-binding' };
  let result = { success: true, hostname: 'example.org', action: 'peserta' };
  t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  assert.equal((await worker.fetch(post(), env)).status, 422);
  result = { success: true, hostname: new URL(preview).hostname, action: 'tenant' };
  assert.equal((await worker.fetch(post(), env)).status, 422);
  result.action = 'peserta';
  assert.equal((await worker.fetch(post(), env)).status, 200);
});

test('Cloudflare rejection and service errors fail closed', async (t) => {
  let result = Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
  t.mock.method(globalThis, 'fetch', async () => result);
  assert.equal((await worker.fetch(post(), {})).status, 422);
  result = new Response(null, { status: 503 });
  assert.equal((await worker.fetch(post(), {})).status, 503);
});
