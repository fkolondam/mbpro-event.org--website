import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { validatePreviewRegistration, saveRegistration } from '../worker/registrations.mjs';
import { sampleNames, sampleIdentity, sampleKtp } from '../worker/registration-fixture.mjs';
import { exportRegistrations, sheetRow, sheetTargets } from '../worker/sheets.mjs';

function fixture(kind = 'peserta', changes = {}) {
  return {
    kind, idempotencyKey: crypto.randomUUID(), nik: '0000000000123456', name: sampleNames[kind],
    ...sampleIdentity, document: sampleKtp, healthy: true, crewCount: 2, needs: ['electricity'], watts: 500,
    ...changes,
  };
}

function environment() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_registrations.sql', import.meta.url), 'utf8'));
  const files = new Map();
  return {
    sqlite, files,
    REGISTRATION_DB: { prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind(...args) {
        return {
          first: async () => statement.get(...args),
          run: async () => statement.run(...args),
          all: async () => ({ results: statement.all(...args) }),
        };
      } };
    } },
    REGISTRATION_DOCUMENTS: {
      put: async (key, bytes) => files.set(key, Buffer.from(bytes)),
      delete: async key => files.delete(key),
    },
  };
}

test('staging accepts synthetic documents and identities only, with lane-specific validation', () => {
  assert.ok(validatePreviewRegistration(fixture()));
  assert.equal(validatePreviewRegistration(fixture('peserta', { healthy: false })), null);
  assert.equal(validatePreviewRegistration(fixture('peserta', { nik: '3201011010100001' })), null);
  assert.equal(validatePreviewRegistration(fixture('peserta', { document: 'other-image' })), null);
  assert.equal(validatePreviewRegistration(fixture('tenant', { crewCount: 4 })), null);
  assert.equal(validatePreviewRegistration(fixture('tenant', { watts: 0 })), null);
  assert.ok(validatePreviewRegistration(fixture('tenant')));
});

test('database enforces one participant and one tenant per identity, including races and retries', async () => {
  const env = environment();
  const first = validatePreviewRegistration(fixture());
  const competing = validatePreviewRegistration(fixture());
  const results = await Promise.all([saveRegistration(env, first), saveRegistration(env, competing)]);
  assert.equal(results.filter(r => r.duplicate).length, 1);
  const winner = results[0].duplicate ? competing : first;
  const saved = results.find(r => !r.duplicate);
  assert.equal((await saveRegistration(env, winner)).registrationNumber, saved.registrationNumber);
  assert.deepEqual(saved.payment, { status: 'not_available', amountIdr: null });
  assert.equal((await saveRegistration(env, validatePreviewRegistration(fixture('tenant')))).status, 'pending_review');
  assert.equal((await saveRegistration(env, validatePreviewRegistration(fixture('tenant')))).duplicate, true);
  assert.equal(env.files.size, 2);
  const rows = env.sqlite.prepare('SELECT * FROM registrations ORDER BY seq').all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => !JSON.stringify(row).includes(first.nik) && row.nik_fingerprint.length === 64));
  const settings = env.sqlite.prepare('SELECT * FROM registration_settings').get();
  for (const column of ['participant_capacity', 'tenant_capacity', 'participant_fee_idr']) assert.equal(settings[column], null);
});

test('Sheets sends a one-way, idempotent snapshots to lane-specific destinations', async (t) => {
  const env = environment();
  const targets = [{ spreadsheetId: 'sheet_id_one', sheet: 'PESERTA' }, { spreadsheetId: 'sheet_id_one', sheet: 'TENNANT', kind: 'tenant' }];
  env.GOOGLE_SHEETS_TARGETS = JSON.stringify([...targets, targets[0]]);
  env.GOOGLE_SHEETS_CLIENT_EMAIL = 'service@example.invalid';
  const { privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'],
  );
  env.GOOGLE_SHEETS_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  assert.deepEqual(sheetTargets(env.GOOGLE_SHEETS_TARGETS), targets.map(target => ({ kind: 'peserta', ...target })));
  assert.throws(() => sheetTargets(JSON.stringify([targets[0], { ...targets[0], kind: 'tenant' }])));
  assert.throws(() => sheetTargets('[{"spreadsheetId":"https://example.org","sheet":"A"}]'));
  await saveRegistration(env, validatePreviewRegistration(fixture()));
  await saveRegistration(env, validatePreviewRegistration(fixture('tenant')));
  const writes = [];
  let rejectSecond = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'local-test' });
    writes.push({ url, options });
    return new Response(null, { status: rejectSecond && url.includes('TENNANT') ? 500 : 200 });
  });
  assert.deepEqual(await exportRegistrations(env), { exported: 1, failed: 1 });
  rejectSecond = false;
  assert.deepEqual(await exportRegistrations(env), { exported: 1, failed: 0 });
  assert.deepEqual(await exportRegistrations(env), { exported: 0, failed: 0 });
  assert.equal(writes.length, 3);
  assert.equal(writes[1].url, writes[2].url);
  assert.match(decodeURIComponent(writes[0].url), /!A2:F2\?valueInputOption=RAW$/);
  assert.match(decodeURIComponent(writes[2].url), /TENNANT.*!A3:M3/);
  const tenantRow = env.sqlite.prepare("SELECT * FROM registrations WHERE kind = 'tenant'").get();
  assert.deepEqual(JSON.parse(writes[2].options.body).values, [sheetRow(tenantRow)]);
  const row = env.sqlite.prepare("SELECT * FROM registrations WHERE kind = 'peserta'").get();
  assert.deepEqual(JSON.parse(writes[0].options.body).values, [sheetRow(row)]);
  assert.ok(writes.every(write => write.options.method === 'PUT' && !/fingerprint|ktp|nik|healthy/i.test(write.options.body)));
});
