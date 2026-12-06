import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { validatePreviewRegistration, saveRegistration } from '../worker/registrations.mjs';
import { sampleNames, sampleIdentity, sampleKtp } from '../worker/registration-fixture.mjs';
import { exportRegistrations, sheetRow, sheetTargets } from '../worker/sheets.mjs';
import { attachmentFilename, exportDocuments } from '../worker/drive.mjs';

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
  sqlite.exec(readFileSync(new URL('../migrations/0002_registration_drive.sql', import.meta.url), 'utf8'));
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
      put: async (key, bytes, options) => files.set(key, {
        customMetadata: options?.customMetadata,
        arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      }),
      head: async key => files.get(key),
      get: async key => files.get(key),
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
  env.GOOGLE_OAUTH_CLIENT_ID = 'local-client-id';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'local-client-secret';
  env.GOOGLE_OAUTH_REFRESH_TOKEN = 'local-refresh-token';
  assert.deepEqual(sheetTargets(env.GOOGLE_SHEETS_TARGETS), targets.map(target => ({ kind: 'peserta', ...target })));
  assert.throws(() => sheetTargets(JSON.stringify([targets[0], { ...targets[0], kind: 'tenant' }])));
  assert.throws(() => sheetTargets('[{"spreadsheetId":"https://example.org","sheet":"A"}]'));
  await saveRegistration(env, validatePreviewRegistration(fixture()));
  await saveRegistration(env, validatePreviewRegistration(fixture('tenant')));
  const writes = [];
  let rejectSecond = true;
  const requests = t.mock.method(globalThis, 'fetch', async request => {
    if (request.url === 'https://oauth2.googleapis.com/token') {
      assert.equal(request.method, 'POST');
      assert.deepEqual(Object.fromEntries(new URLSearchParams(await request.text())), {
        grant_type: 'refresh_token',
        client_id: env.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
        refresh_token: env.GOOGLE_OAUTH_REFRESH_TOKEN,
      });
      return Response.json({ access_token: 'local-test' });
    }
    assert.equal(request.headers.get('Authorization'), 'Bearer local-test');
    writes.push({ url: request.url, options: { method: request.method, body: await request.text() } });
    return new Response(null, { status: rejectSecond && request.url.includes('TENNANT') ? 500 : 200 });
  });
  const refreshToken = env.GOOGLE_OAUTH_REFRESH_TOKEN;
  delete env.GOOGLE_OAUTH_REFRESH_TOKEN;
  await assert.rejects(exportRegistrations(env), /Missing Google OAuth credentials/);
  assert.equal(requests.mock.callCount(), 0);
  env.GOOGLE_OAUTH_REFRESH_TOKEN = refreshToken;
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

test('Drive copies private attachments to the correct folders, and reconciles a lost upload response', async t => {
  const env = environment();
  env.GOOGLE_OAUTH_CLIENT_ID = 'client-id';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret';
  env.GOOGLE_DRIVE_REFRESH_TOKEN = 'drive-refresh';
  env.GOOGLE_DRIVE_PESERTA_FOLDER_ID = 'folder_peserta';
  env.GOOGLE_DRIVE_TENANT_FOLDER_ID = 'folder_tenant';
  const source = fixture();
  const participant = await saveRegistration(env, validatePreviewRegistration(source));
  const tenant = await saveRegistration(env, validatePreviewRegistration(fixture('tenant')));
  assert.equal(attachmentFilename(' A / B ', source.nik), `A_B_${source.nik}_KTP.png`);

  let nextId = 0;
  const uploads = new Map();
  let sharePublicly = true;
  t.mock.method(globalThis, 'fetch', async request => {
    const url = new URL(request.url);
    if (url.hostname === 'oauth2.googleapis.com') {
      assert.equal(new URLSearchParams(await request.text()).get('refresh_token'), 'drive-refresh');
      return Response.json({ access_token: 'test-drive-token' });
    }
    if (url.pathname.endsWith('/generateIds')) return Response.json({ ids: ['drive_file_' + (++nextId)] });
    if (url.pathname.endsWith('/permissions')) {
      return Response.json({ permissions: [{ type: sharePublicly ? 'anyone' : 'user' }] });
    }
    if (url.pathname.includes('/upload/')) {
      assert.equal(request.headers.get('Authorization'), 'Bearer test-drive-token');
      const metadata = JSON.parse((await request.text()).split('\r\n')[3]);
      if (uploads.has(metadata.id)) return new Response(null, { status: 409 });
      uploads.set(metadata.id, metadata);
      if (metadata.appProperties.registrationId === participant.registrationNumber) throw new Error('Response lost');
      return Response.json({ id: metadata.id });
    }
    const existing = uploads.get(url.pathname.split('/').at(-1));
    return Response.json(existing || { mimeType: 'application/vnd.google-apps.folder', capabilities: { canAddChildren: true } });
  });
  assert.deepEqual(await exportDocuments(env, tenant.registrationNumber), { exported: 0, failed: 1 });
  assert.equal(uploads.size, 0);
  sharePublicly = false;
  assert.deepEqual(await exportDocuments(env), { exported: 1, failed: 1 });
  assert.deepEqual(await exportDocuments(env), { exported: 1, failed: 0 });
  assert.equal(nextId, 2);
  assert.equal(uploads.size, 2);
  for (const value of uploads.values()) {
    const isParticipant = value.appProperties.registrationId === participant.registrationNumber;
    assert.deepEqual(value.parents, [isParticipant ? 'folder_peserta' : 'folder_tenant']);
    assert.match(value.name, /_0000000000123456_KTP\.png$/);
  }
  assert.deepEqual(await exportDocuments(env), { exported: 0, failed: 0 });
});
