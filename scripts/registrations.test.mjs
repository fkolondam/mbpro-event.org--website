import test from 'node:test';
import worker from '../worker/index.mjs';
import { batchVoucherQR } from '../worker/tenant-batch-vouchers.mjs';
import { syncPaymentDecisions } from '../worker/payments.mjs';
import { maxRegistrationFileBytes } from '../worker/registration-limits.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { validateLiveRegistration, validatePreviewRegistration, saveRegistration } from '../worker/registrations.mjs';
import { sampleNames, sampleIdentity, sampleKtp } from '../worker/registration-fixture.mjs';
import { exportRegistrations, sheetRow, sheetTargets } from '../worker/sheets.mjs';
import { attachmentFilename, exportDocuments, purgeExpiredDocuments } from '../worker/drive.mjs';

function fixture(kind = 'peserta', changes = {}) {
  return {
    kind, idempotencyKey: crypto.randomUUID(), nik: '0000000000123456', name: sampleNames[kind],
    ...sampleIdentity, document: sampleKtp, healthy: true,
    ...changes,
  };
}

function environment() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_registrations.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0002_registration_drive.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0003_document_retention.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0004_registration_payments.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0005_drive_attachments.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0006_sheet_rows.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0007_registration_sessions.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0008_registration_numbers.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0010_registration_cards.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0011_tenant_batch_vouchers.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0012_issue_tenant_batch_vouchers.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0013_rendered_card_exports.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0014_event_date_preserve_issued_cards.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0015_registration_notifications.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0016_registration_recovery_sessions.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0017_reissue_event_date.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0018_payment_proof_audit_email_status.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0019_paid_proof_replacement.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0020_automatic_email_dispatch.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0021_notification_delivery_sheet_integrity.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0022_participant_batch_vouchers.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0023_isolate_tenant_batch_vouchers.sql', import.meta.url), 'utf8'));
  const files = new Map();
  return {
    sqlite, files,
    REGISTRATION_DB: { prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { first: async () => statement.get(), run: async () => statement.run(), all: async () => ({results:statement.all()}), bind(...args) {
        return {
          first: async () => statement.get(...args),
          run: async () => statement.run(...args.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value)),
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
  assert.ok(validatePreviewRegistration(fixture('tenant')));
});

test('number reservations are atomic, independent by lane, and survive failed writes', async () => {
  const env = environment();
  const put = env.REGISTRATION_DOCUMENTS.put;
  env.REGISTRATION_DOCUMENTS.put = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(saveRegistration(env, validatePreviewRegistration(fixture())), /storage unavailable/);
  env.REGISTRATION_DOCUMENTS.put = put;
  const results = await Promise.all([
    saveRegistration(env, validatePreviewRegistration(fixture('peserta', { nik: '0000000000123457' }))),
    saveRegistration(env, validatePreviewRegistration(fixture('peserta', { nik: '0000000000123458' }))),
    saveRegistration(env, validatePreviewRegistration(fixture('tenant'))),
  ]);
  assert.deepEqual(results.map(result => result.registrationNumber).sort(), [
    'FSP-P-00002', 'FSP-P-00003', 'FSP-T-00001',
  ]);
});

test('participants enforce unique identity while tenants allow separate submissions and safe retries', async () => {
  const env = environment();
  const first = validatePreviewRegistration(fixture());
  const competing = validatePreviewRegistration(fixture());
  const results = await Promise.all([saveRegistration(env, first), saveRegistration(env, competing)]);
  assert.equal(results.filter(r => r.duplicate).length, 1);
  const winner = results[0].duplicate ? competing : first;
  const saved = results.find(r => !r.duplicate);
  assert.equal((await saveRegistration(env, winner)).registrationNumber, saved.registrationNumber);
  assert.deepEqual(saved.payment, { status: 'not_available', amountIdr: null });
  const tenant = validatePreviewRegistration(fixture('tenant'));
  const anotherTenant = validatePreviewRegistration(fixture('tenant'));
  const [firstTenant, secondTenant, retryTenant] = await Promise.all([
    saveRegistration(env, tenant), saveRegistration(env, anotherTenant), saveRegistration(env, tenant),
  ]);
  assert.equal(firstTenant.status, 'pending_review');
  assert.equal(secondTenant.status, 'pending_review');
  assert.notEqual(firstTenant.registrationNumber, secondTenant.registrationNumber);
  assert.equal(retryTenant.registrationNumber, firstTenant.registrationNumber);
  assert.equal(env.files.size, 3);
  const rows = env.sqlite.prepare('SELECT * FROM registrations ORDER BY seq').all();
  assert.equal(rows.length, 3);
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
    if (request.method === 'GET') {
      const values = request.url.includes('PESERTA') ? [] : [[...Array(11).fill(''), 'Nomor Pendaftaran'], ['Catatan yang sudah ada'], [], ['Baris lama']];
      return Response.json({ values });
    }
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
  assert.match(decodeURIComponent(writes[0].url), /!A2:K2\?valueInputOption=RAW$/);
  assert.match(decodeURIComponent(writes[2].url), /TENNANT.*!A5:N5/);
  const tenantRow = env.sqlite.prepare("SELECT * FROM registrations WHERE kind = 'tenant'").get();
  assert.deepEqual(JSON.parse(writes[2].options.body).values, [[sheetRow(tenantRow)[0], 'Dapur Rasa Bogor',
    tenantRow.full_name, tenantRow.whatsapp, 'Kabupaten Bogor', 'Pangan olahan', 'Olahan pangan lokal khas Bogor.',
    '', '', 'Menunggu Pembayaran', tenantRow.email, tenantRow.id, 'Belum dicek', 'Belum dicek']]);
  const row = env.sqlite.prepare("SELECT * FROM registrations WHERE kind = 'peserta'").get();
  assert.deepEqual(JSON.parse(writes[0].options.body).values, [[...sheetRow(row).slice(0, -2), 'Belum dicek', 'Belum dicek']]);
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
  assert.equal(attachmentFilename(participant.registrationNumber, ' A / B ', 'ktp'), `${participant.registrationNumber}__A_B__01-KTP.png`);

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
    assert.equal(value.name, attachmentFilename(value.appProperties.registrationId, isParticipant ? 'Nara Pratama' : 'Ardi Santosa', 'ktp'));
  }
  assert.deepEqual(await exportDocuments(env), { exported: 0, failed: 0 });
});

test('a supplied identity image is never stored when watermarking fails', async () => {
  const env = environment();
  const record = {
    ...validatePreviewRegistration(fixture('tenant')),
    documentBytes: Uint8Array.from(atob(sampleKtp), c => c.charCodeAt(0)),
  };
  env.REGISTRATION_IMAGES = { info: async () => { throw new Error('Images unavailable'); } };

  await assert.rejects(saveRegistration(env, record), /Images unavailable/);
  assert.equal(env.files.size, 0);
  assert.equal(env.sqlite.prepare('SELECT count(*) AS total FROM registrations').get().total, 0);
});

test('KTP retention blocks later exports and retries a failed Drive deletion', async (t) => {
  const env = environment();
  const first = await saveRegistration(env, validatePreviewRegistration(fixture()));
  const second = await saveRegistration(env, validatePreviewRegistration(fixture('tenant')));
  const cutoff = Date.now() - 10_000;
  env.REGISTRATION_KTP_DELETE_AT = new Date(cutoff).toISOString();
  env.GOOGLE_OAUTH_CLIENT_ID = 'client';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'secret';
  env.GOOGLE_DRIVE_REFRESH_TOKEN = 'refresh';
  env.sqlite.prepare('UPDATE registration_drive_exports SET drive_file_id = ?, folder_id = ? WHERE registration_id = ?')
    .run('synthetic_drive_file', 'synthetic_folder', first.registrationNumber);

  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async request => {
    if (request.url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'test' });
    if (request.url.includes('/files/synthetic_folder?')) {
      return Response.json({ mimeType: 'application/vnd.google-apps.folder', trashed: false });
    }
    assert.equal(request.method, 'DELETE');
    assert.match(request.url, /\/files\/synthetic_drive_file\?/);
    return new Response(null, { status: ++attempts === 1 ? 503 : 204 });
  });

  assert.deepEqual(await purgeExpiredDocuments(env, cutoff - 1), { deleted: 0, failed: 0 });
  assert.equal(env.files.size, 2);
  assert.deepEqual(await exportDocuments(env), { exported: 0, failed: 0 });
  assert.deepEqual(await purgeExpiredDocuments(env, cutoff), { deleted: 1, failed: 1 });
  assert.equal(env.files.size, 0);
  const status = id => env.sqlite.prepare('SELECT deleted_at FROM registration_drive_exports WHERE registration_id = ?').get(id).deleted_at;
  assert.equal(status(first.registrationNumber), null);
  assert.ok(status(second.registrationNumber));
  assert.deepEqual(await purgeExpiredDocuments(env, cutoff + 60_000), { deleted: 1, failed: 0 });
  assert.ok(status(first.registrationNumber));
  assert.deepEqual(await purgeExpiredDocuments(env, cutoff + 120_000), { deleted: 0, failed: 0 });
  assert.equal(attempts, 2);
});

test('live registration requires the current privacy notice and accepts real tenant form fields', () => {
  const payload = fixture('tenant', {
    nik: '3201011010100001', privacy: true, noticeVersion: 'v1',
    businessName: 'Usaha pengujian', bankAccountHolder: 'Nama Pengujian', region: 'Bogor', productCategory: 'Makanan',
    productDescription: 'Contoh olahan', email: 'test@example.invalid',
  });
  const result = validateLiveRegistration(payload, 'v1');
  assert.ok(result.documentBytes instanceof Uint8Array);
  assert.equal(validateLiveRegistration({ ...payload, whatsapp: '+62 (812) 3456-7890' }, 'v1').whatsapp, '+6281234567890');
  const errors = {};
  assert.equal(validateLiveRegistration({ ...payload, whatsapp: '0812x', email: 'wrong', privacy: false }, 'v1', errors), null);
  assert.deepEqual(errors, { privacy: 'required', email: 'invalid', whatsapp: 'invalid' });
  assert.ok(validateLiveRegistration({ ...payload, productDescription: 'Dodol\nKeripik' }, 'v1'));
  const invalidImage = {};
  assert.equal(validateLiveRegistration({ ...payload, document: Buffer.alloc(64).toString('base64') }, 'v1', invalidImage), null);
  assert.deepEqual(invalidImage, { document: 'invalid' });
  assert.equal(result.details.businessName, 'Usaha pengujian');
  assert.equal(result.details.noticeVersion, 'v1');
  assert.equal(validateLiveRegistration(payload, 'v2'), null);
  assert.equal(validateLiveRegistration({ ...payload, privacy: false }, 'v1'), null);
  assert.deepEqual(validateLiveRegistration({ ...payload, crewCount: 4, needs: ['electricity'], watts: 499 }, 'v1').details, result.details);
  assert.equal(validateLiveRegistration({ ...payload, productCategory: 'Di luar referensi' }, 'v1'), null);
});

test('live upload accepts exactly 1 MiB and rejects the next byte', () => {
  const payload = fixture('peserta', {
    nik: '3201011010100001', privacy: true, noticeVersion: 'v1', bankAccountHolder: 'Nama Pengujian',
  });
  const document = size => {
    const bytes = Buffer.alloc(size);
    Buffer.from(sampleKtp, 'base64').copy(bytes);
    return bytes.toString('base64');
  };
  assert.equal(validateLiveRegistration({ ...payload, document: document(maxRegistrationFileBytes) }, 'v1')
    ?.documentBytes.length, maxRegistrationFileBytes);
  assert.equal(validateLiveRegistration({ ...payload, document: document(maxRegistrationFileBytes + 1) }, 'v1'), null);
});

test('payment review sync requires a matching registration, finance confirmation and admin approval', async t => {
  const env = environment();
  const { registrationNumber } = await saveRegistration(env, validatePreviewRegistration(fixture()));
  env.GOOGLE_SHEETS_TARGETS = JSON.stringify([{ spreadsheetId: 'payments_sheet', sheet: 'PESERTA' }]);
  env.REGISTRATION_PAYMENT_REVIEW_SHEET = 'payments_sheet:PESERTA';
  env.GOOGLE_OAUTH_CLIENT_ID = 'test-client';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-secret';
  env.GOOGLE_OAUTH_REFRESH_TOKEN = 'test-refresh';
  env.sqlite.prepare("INSERT INTO registration_payments (registration_id, amount_idr, proof_key, status_token_hash) VALUES (?, 50000, 'proof', 'hash')").run(registrationNumber);
  env.sqlite.prepare("INSERT INTO registration_sheet_exports (registration_seq, destination, payment_exported) VALUES (1, 'payments_sheet:PESERTA', 1)").run();
  let indicatedId = 'wrong-registration';
  let admin = 'Disetujui';
  const mock = t.mock.method(globalThis, 'fetch', async request => {
    if (request.url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'test' });
    assert.deepEqual(new URL(request.url).searchParams.getAll('ranges'), ["'PESERTA'!I2", "'PESERTA'!J2:K2"]);
    return Response.json({ valueRanges: [{ values: [[indicatedId]] }, { values: [['Sudah Bayar', admin]] }] });
  });
  assert.deepEqual(await syncPaymentDecisions(env), { paid: 0 });
  indicatedId = registrationNumber;
  admin = 'Belum Dicek';
  assert.deepEqual(await syncPaymentDecisions(env), { paid: 0 });
  admin = 'Disetujui';
  assert.deepEqual(await syncPaymentDecisions(env), { paid: 1 });
  assert.deepEqual(await syncPaymentDecisions(env), { paid: 0 });
  assert.equal(mock.mock.callCount(), 6);
});

test('Sheets waits for all uploaded attachments and writes Drive links and review defaults in their respective columns', async t => {
  const env = environment();
  const { registrationNumber } = await saveRegistration(env, validatePreviewRegistration(fixture()));
  env.GOOGLE_SHEETS_TARGETS = JSON.stringify([{ spreadsheetId: 'payments_sheet', sheet: 'PESERTA' }]);
  env.GOOGLE_OAUTH_CLIENT_ID = 'test-client';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-secret';
  env.GOOGLE_OAUTH_REFRESH_TOKEN = 'test-refresh';
  env.sqlite.prepare("INSERT INTO registration_payments (registration_id, amount_idr, proof_key, status_token_hash) VALUES (?, 50000, 'proof', 'hash')").run(registrationNumber);
  env.sqlite.prepare("UPDATE registration_drive_exports SET drive_file_id = 'ktp_file_id', exported_at = 'done' WHERE registration_id = ?").run(registrationNumber);
  const insert = env.sqlite.prepare('INSERT INTO registration_drive_exports (registration_id, attachment_type, object_key, drive_file_id, exported_at) VALUES (?, ?, ?, ?, ?)');
  insert.run(registrationNumber, 'payment', 'proof', 'payment_file_id', 'done');
  insert.run(registrationNumber, 'other', 'other', 'other_file_id', null);
  const writes = [];
  t.mock.method(globalThis, 'fetch', async request => {
    if (request.url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'test' });
    if (request.method === 'GET') return Response.json({ values: [[...Array(13).fill(''), 'PIC Internal']] });
    writes.push([decodeURIComponent(request.url), (await request.json()).values[0]]);
    return new Response(null, { status: 200 });
  });
  assert.deepEqual(await exportRegistrations(env), { exported: 0, failed: 0 });
  assert.deepEqual(writes, []);
  env.sqlite.prepare("UPDATE registration_drive_exports SET exported_at = 'done' WHERE attachment_type = 'other'").run();
  assert.deepEqual(await exportRegistrations(env), { exported: 1, failed: 0 });
  assert.match(writes[0][0], /!O1:O1/);
  assert.deepEqual(writes[0][1], ['Nominal Pendaftaran']);
  assert.match(writes[1][0], /!A2:K2/);
  assert.deepEqual(writes[1][1].slice(9), ['Belum dicek', 'Belum dicek']);
  assert.equal(writes[1][1][6], 'https://drive.google.com/file/d/payment_file_id/view');
  assert.match(writes[2][0], /!L2:M2/);
  assert.deepEqual(writes[2][1], ['https://drive.google.com/file/d/ktp_file_id/view', 'https://drive.google.com/file/d/other_file_id/view']);
  assert.match(writes[3][0], /!O2:O2/);
  assert.deepEqual(writes[3][1], [50000]);
});

test('payment proof is unavailable from the website even with an Access header', async () => {
  const request = new Request('https://mbpro-event.org/api/fespang/v1/registrations/payment-proof/FSP-P-00001', {
    headers: { 'Cf-Access-Jwt-Assertion': 'synthetic' },
  });
  assert.equal((await worker.fetch(request, {})).status, 404);
});

test('four live-mode synthetic registrations reach the expected payment states with Drive and Sheets links', async t => {
  const env = Object.assign(environment(), {
    REGISTRATION_LIVE: 'true', TURNSTILE_SITE_KEY: '0x-test-key', TURNSTILE_SECRET_KEY: '0x-test-secret',
    REGISTRATION_NIK_KEY: 'local-test-registration-key-long-enough',
    REGISTRATION_BANK: 'BCA', REGISTRATION_BANK_ACCOUNT: '9999999999', REGISTRATION_BANK_HOLDER: 'Perusahaan Uji',
    REGISTRATION_FEE_IDR: '1000', REGISTRATION_TENANT_FEE_IDR: '2000',
    REGISTRATION_NOTICE: 'Pemberitahuan sintetis', REGISTRATION_NOTICE_VERSION: 'test-v1',
    REGISTRATION_KTP_DELETE_AT: new Date(Date.now() + 86_400_000).toISOString(),
    GOOGLE_OAUTH_CLIENT_ID: 'test-client', GOOGLE_OAUTH_CLIENT_SECRET: 'test-secret',
    GOOGLE_OAUTH_REFRESH_TOKEN: 'sheets-refresh', GOOGLE_DRIVE_REFRESH_TOKEN: 'drive-refresh',
    GOOGLE_DRIVE_PESERTA_FOLDER_ID: 'folder_peserta', GOOGLE_DRIVE_TENANT_FOLDER_ID: 'folder_tenant',
    GOOGLE_SHEETS_TARGETS: JSON.stringify([
      { spreadsheetId: 'integration_test', sheet: 'PESERTA' },
      { spreadsheetId: 'integration_test', sheet: 'TENNANT', kind: 'tenant' },
    ]),
    REGISTRATION_PAYMENT_REVIEW_SHEET: 'integration_test:PESERTA',
    REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET: 'integration_test:TENNANT',
    ASSETS: { fetch: async request => {
      const path = new URL(request.url).pathname;
      const cardAsset = ['/assets/fespang-2026/DejaVuSans.ttf', '/assets/fespang-2026/registration-card-watermark.png'].includes(path);
      return new Response(cardAsset
        ? readFileSync(new URL('../public' + path, import.meta.url))
        : Buffer.from(sampleKtp, 'base64'));
    } },
  });
  const mail = [];
  env.REGISTRATION_SEND_CARD_EMAILS = 'true';
  env.REGISTRATION_CARD_STAFF_RECIPIENTS = ' Staff-One@example.invalid, staff-two@example.invalid ';
  env.REGISTRATION_CARD_MAIL = { async send(message) {
    mail.push(message);
    return { messageId: `fixture-${mail.length}` };
  } };
  let watermarks = 0;
  let challengeChecks = 0;
  const image = {
    transform() { return image; },
    draw() { watermarks++; return image; },
    async output() {
      return { response: () => new Response(Buffer.from(sampleKtp, 'base64'), { headers: { 'Content-Type': 'image/png' } }) };
    },
  };
  env.REGISTRATION_IMAGES = { info: async () => ({ width: 1, height: 1 }), input: () => image };
  let nextFile = 0;
  const drive = new Map();
  const cells = new Map();
  t.mock.method(globalThis, 'fetch', async request => {
    const url = new URL(request.url);
    if (url.hostname === 'challenges.cloudflare.com') {
      challengeChecks++;
      const { response } = await request.json();
      return Response.json({ success: true, hostname: 'mbpro-event.org', action: response });
    }
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'local-token' });
    if (url.pathname === '/drive/v3/files/generateIds') {
      return Response.json({ ids: [`synthetic_file_${++nextFile}`] });
    }
    if (url.pathname.startsWith('/drive/v3/files/folder_')) {
      if (url.pathname.endsWith('/permissions')) return Response.json({ permissions: [{ type: 'user' }] });
      return Response.json({ mimeType: 'application/vnd.google-apps.folder', capabilities: { canAddChildren: true } });
    }
    if (url.pathname === '/upload/drive/v3/files') {
      const metadata = JSON.parse((await request.text()).split('\r\n\r\n')[1].split('\r\n')[0]);
      assert.ok(!drive.has(metadata.id));
      drive.set(metadata.id, metadata);
      return new Response(null, { status: 200 });
    }
    assert.equal(url.hostname, 'sheets.googleapis.com');
    if (request.method === 'PUT') {
      const range = decodeURIComponent(url.pathname.split('/values/')[1]);
      const [, sheet, first, row] = range.match(/^'([^']+)'!([A-Z])(\d+):/);
      const { values } = await request.json();
      for (const [index, value] of values[0].entries()) {
        cells.set(`'${sheet}'!${String.fromCharCode(first.charCodeAt(0) + index)}${row}`, value);
      }
      return new Response(null, { status: 200 });
    }
    if (url.pathname.includes('/values/')) {
      const [, sheet] = decodeURIComponent(url.pathname).match(/'([^']+)'/);
      const values = Array.from({ length: 6 }, (_, index) => {
        const row = Array.from({ length: 19 }, (_, column) =>
          cells.get(`'${sheet}'!${String.fromCharCode(65 + column)}${index + 1}`) ?? '');
        while (row.at(-1) === '') row.pop();
        return row;
      });
      if (sheet === 'TENNANT') values[0][11] = 'Nomor Pendaftaran';
      return Response.json({ values });
    }
    return Response.json({ valueRanges: url.searchParams.getAll('ranges').map(range => ({
      values: [range.split(':').map((part, index) => cells.get(index ? range.split('!')[0] + '!' + part : part))],
    })) });
  });

  const submitted = [];
  const path = 'https://mbpro-event.org/api/fespang/v1/registrations';
  const inventory = env.sqlite.prepare('SELECT count(*) AS n, count(DISTINCT qr_token) AS codes FROM tenant_batch_vouchers').get();
  assert.deepEqual({ ...inventory }, { n: 9999, codes: 9999 });
  const batch = env.sqlite.prepare('SELECT voucher_number,qr_token FROM tenant_batch_vouchers WHERE voucher_number=?')
    .get('FSP-V-T-A0001');
  const scanURL = batchVoucherQR(batch.qr_token);
  const scan = await worker.fetch(new Request(scanURL), env);
  assert.equal(scan.status, 200);
  const inactive = await scan.text();
  assert.match(inactive, /Nomor voucher valid, dengan status belum diaktifkan/);
  const grantURL = new URL(inactive.match(/href="([^"]+)"/)[1].replaceAll('&amp;', '&'), path);
  assert.equal(grantURL.searchParams.get('vnumber'), batch.voucher_number);
  const tampered = new URL(grantURL);
  tampered.searchParams.set('vnumber', 'FSP-V-T-A0002');
  assert.equal((await worker.fetch(new Request(tampered), env)).status, 409);
  const expired = new URL(grantURL);
  expired.searchParams.set('grant', '1000000000.' + grantURL.searchParams.get('grant').split('.')[1]);
  assert.equal((await worker.fetch(new Request(expired), env)).status, 409);
  const linked = await worker.fetch(new Request(grantURL), env);
  assert.equal(linked.status, 303);
  assert.equal(linked.headers.get('Location'), '/events/fespang-2026/registrasi/tenant/');
  assert.match(linked.headers.get('Set-Cookie'), /HttpOnly; SameSite=Lax; Max-Age=(259200|259199); Secure/);
  const claimCookie = linked.headers.get('Set-Cookie').split(';')[0];
  assert.equal(env.sqlite.prepare('SELECT count(*) n FROM participant_batch_vouchers').get().n,0);
  env.sqlite.exec("INSERT INTO participant_batch_vouchers(voucher_number) VALUES('FSP-V-P-A00001')");
  const participantBatch=env.sqlite.prepare('SELECT voucher_number,qr_token FROM participant_batch_vouchers').get();
  const participantScan=batchVoucherQR(participantBatch.qr_token);
  assert.equal((await worker.fetch(new Request(participantScan),env)).status,404);
  const pCookie='fespang_participant_voucher=FSP-V-P-A00001:invalid';
  const disabled=validatePreviewRegistration(fixture('peserta'));
  disabled.details.batchVoucherNumber=participantBatch.voucher_number;
  assert.deepEqual(await saveRegistration(env,disabled,null,{kind:'peserta',number:participantBatch.voucher_number,expires:Math.floor(Date.now()/1000)+100}),{voucherUnavailable:true});

  for (const [index, kind] of ['peserta', 'peserta', 'tenant', 'tenant'].entries()) {
    const statusToken = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const payload = fixture(kind, {
      nik: `990000000000000${index === 3 ? 2 : index}`, token: kind, noticeVersion: 'test-v1', privacy: true, statusToken,
      ...(index === 3 ? { additionalTenant: true } : {}),
      otherDocument: sampleKtp,
      businessName: 'UMKM Uji', region: 'Bogor', productCategory: 'Makanan',
      productDescription: 'Produk uji',
    });
    const tasks = [];
    if (index === 0) {
      const invalid = await worker.fetch(new Request(path, {
        method: 'POST', headers: { Origin: 'https://mbpro-event.org', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, whatsapp: 'invalid' }),
      }), env);
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), {
        error: 'invalid-registration-data', fields: { whatsapp: 'invalid' }, challengeUsed: false,
      });
      assert.equal(watermarks, 0);
      assert.equal(challengeChecks, 0);
      const missingContacts = await worker.fetch(new Request(path, {
        method: 'POST', headers: { Origin: 'https://mbpro-event.org', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, email: '', whatsapp: '' }),
      }), env);
      assert.equal(missingContacts.status, 400);
      assert.deepEqual((await missingContacts.json()).fields, { whatsapp: 'invalid' });
      assert.equal(challengeChecks, 0);
    }
    const request = (data, cookie) => new Request(path, {
      method: 'POST', headers: { Origin: 'https://mbpro-event.org', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(data),
    });
    const batchClaim = index === 2;
    const participantWithoutClaim=index===0;
    const activeTenantCookie = index === 3 ? submitted[2].cookie + '; ' + claimCookie : undefined;
    const cookies = batchClaim ? claimCookie : participantWithoutClaim ? pCookie : activeTenantCookie;
    const response = await worker.fetch(request(payload, cookies), env,
      { waitUntil: task => tasks.push(task) });
    assert.equal(response.status, 201);
    const receipt = await response.json();
    if (index === 3) {
      const firstTenant = await worker.fetch(new Request(`${path}/session?kind=tenant`, {
        headers: { Cookie: submitted[2].cookie },
      }), env);
      assert.notEqual(receipt.registrationNumber, (await firstTenant.json()).registrationNumber);
    }
    if(participantWithoutClaim){
      assert.equal(env.sqlite.prepare('SELECT registration_id FROM participant_batch_vouchers').get().registration_id,null);
      assert.equal(receipt.cards,undefined);
    }
    if (batchClaim) {
      const attached = env.sqlite.prepare('SELECT registration_id FROM tenant_batch_vouchers WHERE voucher_number=?')
        .get(batch.voucher_number);
      assert.equal(attached.registration_id, receipt.registrationNumber);
      assert.equal(receipt.cards, undefined);
      const beforePaid = await (await worker.fetch(new Request(scanURL), env)).text();
      assert.match(beforePaid, /status belum diaktifkan/);
      assert.doesNotMatch(beforePaid, /Buka Registrasi Tenant/);
      assert.equal((await worker.fetch(new Request(grantURL), env)).status, 409);
      const competing = validatePreviewRegistration(fixture('tenant'));
      competing.details.batchVoucherNumber = batch.voucher_number;
      const retry = await saveRegistration(env, competing, null, {
        number: batch.voucher_number, expires: Math.floor(Date.now() / 1000) + 100,
      });
      assert.deepEqual(retry, { voucherUnavailable: true });
      assert.equal(env.sqlite.prepare('SELECT count(*) AS n FROM registrations').get().n, 3);
      assert.equal(env.sqlite.prepare('SELECT count(*) AS n FROM tenant_batch_vouchers WHERE registration_id IS NOT NULL').get().n, 1);
    }
    assert.equal(receipt.status, 'awaiting_payment');
    assert.equal(receipt.transfer.account, '9999999999');
    assert.match(response.headers.get('Set-Cookie'), /HttpOnly; SameSite=Lax;.*Secure/);
    const cookie = response.headers.get('Set-Cookie').split(';')[0];
    await Promise.all(tasks);
    const open = () => worker.fetch(new Request(`${path}/session?kind=${kind}`, { headers: { Cookie: cookie } }), env);
    assert.equal((await (await open()).json()).status, 'awaiting_payment');
    assert.equal((await worker.fetch(new Request(`${path}/session?kind=${kind}`), env)).status, 404);
    const sheet = kind === 'peserta' ? 'PESERTA' : 'TENNANT';
    const row = index % 2 + 2;
    const slot = column => `'${sheet}'!${column}${row}`;
    const [statusColumn, paymentColumn, adminColumn] = kind === 'peserta' ? ['H', 'J', 'K'] : ['J', 'M', 'N'];
    const feeColumn = kind === 'peserta' ? 'N' : 'Q';
    assert.equal(cells.get(`'${sheet}'!${feeColumn}1`), 'Nominal Pendaftaran');
    assert.equal(cells.get(slot(feeColumn)), receipt.transfer.amount);
    assert.equal(cells.get(slot(statusColumn)), 'Menunggu Pembayaran');
    assert.equal(cells.get(slot(paymentColumn)), 'Belum dicek');
    assert.equal(cells.get(slot(adminColumn)), 'Belum dicek');
    if (index % 2 === 0) cells.set(slot(adminColumn), 'Disetujui');
    const proofTasks = [];
    const upload = () => worker.fetch(new Request(`${path}/payment?kind=${kind}`, {
      method: 'POST', headers: { Cookie: cookie, Origin: 'https://mbpro-event.org', 'Content-Type': 'application/json' },
      body: JSON.stringify({ bankAccountHolder: 'Nama Uji', paymentProof: sampleKtp }),
    }), env, { waitUntil: task => proofTasks.push(task) });
    const feeKey = kind === 'peserta' ? 'REGISTRATION_FEE_IDR' : 'REGISTRATION_TENANT_FEE_IDR';
    const configuredFee = env[feeKey];
    env[feeKey] = '9000';
    const payments = await Promise.all([upload(), upload()]);
    env[feeKey] = configuredFee;
    for (const payment of payments) {
      assert.equal(payment.status, 200);
      assert.equal((await payment.json()).status, 'pending_payment_verification');
    }
    await Promise.all(proofTasks);
    const reopened = await (await open()).json();
    assert.equal(reopened.status, 'pending_payment_verification');
    assert.equal(reopened.cards, undefined);
    assert.equal(reopened.transfer, undefined);
    assert.equal((await upload()).status, 200);
    assert.equal(cells.get(slot(feeColumn)), receipt.transfer.amount);
    assert.equal(env.sqlite.prepare('SELECT amount_idr FROM registration_payments WHERE registration_id=?')
      .get(receipt.registrationNumber).amount_idr, receipt.transfer.amount);
    assert.equal(cells.get(slot(statusColumn)), 'Dalam Verifikasi');
    assert.equal(cells.get(slot(paymentColumn)), 'Belum dicek');
    assert.equal(cells.get(slot(adminColumn)), index % 2 === 0 ? 'Disetujui' : 'Belum dicek');
    assert.equal(cells.get(slot(kind === 'peserta' ? 'I' : 'L')), receipt.registrationNumber);
    for (const [column, type] of kind === 'peserta' ? [['G', 'payment'], ['L', 'ktp'], ['M', 'other']]
      : [['I', 'payment'], ['O', 'ktp'], ['P', 'other']]) {
      const link = cells.get(slot(column));
      const fileId = link?.match(/\/d\/([^/]+)\/view$/)?.[1];
      assert.equal(drive.get(fileId)?.appProperties.attachmentType, type);
      assert.equal(drive.get(fileId)?.parents[0], `folder_${kind}`);
    }
    const paid = index % 2 === 0;
    if (paid) {
      cells.set(slot(kind === 'peserta' ? 'J' : 'M'), 'Sudah Bayar');
      cells.set(slot(kind === 'peserta' ? 'K' : 'N'), 'Disetujui');
    }
    submitted.push({ kind, cookie, batchClaim, expected: paid ? 'paid' : 'pending_payment_verification' });
  }

  await worker.scheduled({cron:'*/5 * * * *'}, env);
  await worker.scheduled({cron:'1-59/5 * * * *'}, env);
  for (let i=0;i<2;i++) await worker.scheduled({cron:'2-59/5 * * * *'}, env);
  for (const record of submitted) {
    const response = await worker.fetch(new Request(`${path}/session?kind=${record.kind}`, {
      headers: { Cookie: record.cookie },
    }), env);
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.status, record.expected);
    if (record.expected === 'paid') {
      assert.match(session.cards.registrationCode, /^FSP26-C-[a-f0-9]{32}$/);
      if (record.batchClaim) {
        assert.equal(session.cards.voucherCode, batch.qr_token);
        assert.equal(session.cards.voucherNumber, batch.voucher_number);
        const active = await (await worker.fetch(new Request(scanURL), env)).text();
        assert.match(active, /Nomor voucher valid\.<\/p>/);
        assert.doesNotMatch(active, /belum diaktifkan/);
        assert.doesNotMatch(active, /FSP-T-[0-9]/);
      } else {
        assert.match(session.cards.voucherCode, /^FSP26-V-[a-f0-9]{32}$/);
      }
      assert.equal(session.cards.category, record.kind);
      assert.match(session.cards.voucherNumber, /^FSP-V-/);
    } else {
      assert.equal(session.cards, undefined);
    }
  }
  const issued = env.sqlite.prepare('SELECT * FROM registration_cards ORDER BY registration_id').all();
  assert.equal(issued.length, 2);
  assert.equal(mail.length, 2);
  assert.ok(mail.some(message => message.attachments.some(file => file.filename === 'Voucher-FSP-V-T-A0001.png')));
  assert.ok(mail.some(message => message.attachments.some(file => file.filename === 'Voucher-FSP-V-P-00001.png')));
  for (const message of mail) {
    const registration = env.sqlite.prepare('SELECT email FROM registrations WHERE id=?')
      .get(message.subject.match(/\(([^)]+)\)$/)[1]);
    assert.deepEqual(message.to, ['staff-one@example.invalid', 'staff-two@example.invalid']);
    assert.ok(!message.to.includes(registration.email));
    assert.ok(message.text.split('\n').includes(`Email ditujukan ke pendaftar : ${registration.email}`));
    assert.equal(message.from.email, 'info-fespang2026@mbpro-event.org');
    assert.equal(message.attachments.length, 2);
    for (const attachment of message.attachments) {
      assert.deepEqual([...new Uint8Array(attachment.content, 0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      const png = new DataView(attachment.content);
      assert.equal(png.getUint32(16), 960);
      assert.equal(png.getUint32(20), 540);
    }
  }
  assert.ok(issued.every(row => row.card_qr_png?.length && row.voucher_qr_png?.length && row.mail_message_id));
  await worker.scheduled({cron:'*/5 * * * *'}, env);
  await worker.scheduled({cron:'* * * * *'}, env);
  assert.equal(drive.size, 13);
  for (let i=0;i<3;i++) await worker.scheduled({cron:'* * * * *'}, env);
  await worker.scheduled({cron:'1-59/5 * * * *'}, env);
  await worker.scheduled({cron:'2-59/5 * * * *'}, env);
  assert.deepEqual(env.sqlite.prepare('SELECT * FROM registration_cards ORDER BY registration_id').all(), issued);
  assert.equal(mail.length, 2);
  assert.equal(drive.size, 16);
  for (const [sheet, cardColumn, voucherColumn] of [['PESERTA', 'O', 'P'], ['TENNANT', 'R', 'S']]) {
    assert.equal(cells.get(`'${sheet}'!${cardColumn}1`), 'Rendered Kartu Pendaftaran');
    assert.equal(cells.get(`'${sheet}'!${voucherColumn}1`), 'Rendered Voucher');
    for (const [column, type] of [[cardColumn, 'card'], [voucherColumn, 'voucher']]) {
      const link = cells.get(`'${sheet}'!${column}2`);
      const fileId = link?.match(/\/d\/([^/]+)\/view$/)?.[1];
      assert.equal(drive.get(fileId)?.appProperties.attachmentType, type);
      assert.equal(drive.get(fileId)?.appProperties.registrationId, cells.get(`'${sheet}'!${sheet === 'PESERTA' ? 'I' : 'L'}2`));
      assert.equal(cells.get(`'${sheet}'!${column}3`), undefined);
    }
  }
  await worker.scheduled({cron:'* * * * *'}, env);
  await worker.scheduled({cron:'1-59/5 * * * *'}, env);
  assert.equal(drive.size, 16);
  assert.equal(mail.length, 2);
  assert.equal(watermarks, 4);
});

test('both sheet time columns use the same WIB date, including midnight rollover', () => {
  const registration = {
    kind: 'peserta', created_at: '2026-12-07T17:00:08.363Z', payload_json: '{}',
  };
  assert.deepEqual(sheetRow(registration).slice(0, 2), ['2026-12-08T00:00:08.363+07:00', '00:00:08']);
  assert.equal(sheetRow({ ...registration, kind: 'tenant', payload_json: '{"needs":[]}' })[0],
    '2026-12-08T00:00:08.363+07:00');
});

test('a preview registration without payment exports its KTP link after Drive is ready', async t => {
  const env = environment();
  const { registrationNumber } = await saveRegistration(env, validatePreviewRegistration(fixture()));
  env.GOOGLE_SHEETS_TARGETS = JSON.stringify([{ spreadsheetId: 'preview_sheet', sheet: 'PESERTA' }]);
  env.GOOGLE_OAUTH_CLIENT_ID = 'test-client';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-secret';
  env.GOOGLE_OAUTH_REFRESH_TOKEN = 'test-refresh';
  env.GOOGLE_DRIVE_REFRESH_TOKEN = 'test-drive-refresh';
  const writes = [];
  t.mock.method(globalThis, 'fetch', async request => {
    if (request.url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'test' });
    if (request.method === 'GET') return Response.json({ values: [] });
    writes.push([decodeURIComponent(request.url), (await request.json()).values[0]]);
    return new Response(null, { status: 200 });
  });
  assert.deepEqual(await exportRegistrations(env), { exported: 0, failed: 0 });
  env.sqlite.prepare("UPDATE registration_drive_exports SET drive_file_id = 'ktp_file_id', exported_at = 'done' WHERE registration_id = ?").run(registrationNumber);
  assert.deepEqual(await exportRegistrations(env), { exported: 1, failed: 0 });
  assert.deepEqual(writes[0][1].slice(9), ['Belum dicek', 'Belum dicek']);
  assert.equal(writes[0][1][6], '');
  assert.match(writes[1][0], /!L2:M2/);
  assert.deepEqual(writes[1][1], ['https://drive.google.com/file/d/ktp_file_id/view', '']);
});

test('manual import is separately authenticated, idempotent, and shares normal registration numbering', async t => {
  const env = Object.assign(environment(), {
    REGISTRATION_LIVE: 'true', TURNSTILE_SITE_KEY: '0x-test-site', TURNSTILE_SECRET_KEY: '0x-test-secret',
    REGISTRATION_BANK: 'BCA', REGISTRATION_BANK_ACCOUNT: '9999999999', REGISTRATION_BANK_HOLDER: 'Perusahaan Uji',
    REGISTRATION_FEE_IDR: '1000', REGISTRATION_TENANT_FEE_IDR: '200000',
    REGISTRATION_PAYMENT_REVIEW_SHEET: 'manual_test_sheet:PESERTA', REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET: 'manual_test_sheet:TENNANT',
    REGISTRATION_NOTICE: 'Pemberitahuan sintetis', REGISTRATION_NOTICE_VERSION: 'test-v1',
    REGISTRATION_KTP_DELETE_AT: new Date(Date.now() + 86_400_000).toISOString(),
    REGISTRATION_NIK_KEY: 'test-private-fingerprint-key-long-enough',
    GOOGLE_DRIVE_REFRESH_TOKEN: 'test-drive-refresh', GOOGLE_DRIVE_PESERTA_FOLDER_ID: 'folder_peserta', GOOGLE_DRIVE_TENANT_FOLDER_ID: 'folder_tenant',
    REGISTRATION_MANUAL_IMPORT_KEY: 'test-manual-import-key-longer-than-32-characters',
    GOOGLE_OAUTH_CLIENT_ID: 'test-client', GOOGLE_OAUTH_CLIENT_SECRET: 'test-secret',
    GOOGLE_OAUTH_REFRESH_TOKEN: 'test-refresh',
    GOOGLE_SHEETS_TARGETS: JSON.stringify([{ spreadsheetId: 'manual_test_sheet', sheet: 'TENNANT', kind: 'tenant' }]),
  });
  const image = { transform() { return image; }, async output() {
    return { response: () => new Response(Buffer.from(sampleKtp, 'base64'), { headers: { 'Content-Type': 'image/png' } }) };
  } };
  env.REGISTRATION_IMAGES = { info: async () => ({ width: 1, height: 1 }), input: () => image };
  const existing = await saveRegistration(env, validatePreviewRegistration(fixture('tenant', { nik: '0000000000123457' })));
  env.sqlite.prepare("INSERT INTO registration_payments (registration_id, amount_idr, proof_key, status_token_hash) VALUES (?, 200000, 'old-proof', 'old-hash')").run(existing.registrationNumber);
  env.sqlite.prepare("UPDATE registration_payments SET status='paid' WHERE registration_id=?").run(existing.registrationNumber);
  env.sqlite.prepare("UPDATE registration_cards SET event_date='2026-12-20',mail_message_id='old-mail' WHERE registration_id=?").run(existing.registrationNumber);
  const previousCard = env.sqlite.prepare('SELECT * FROM registration_cards WHERE registration_id=?').get(existing.registrationNumber);
  const previousRegistration = env.sqlite.prepare('SELECT * FROM registrations WHERE id=?').get(existing.registrationNumber);
  const payload = { kind:'tenant', idempotencyKey:crypto.randomUUID(), name:'Manual Uji', nik:'3201011010100001',
    businessName:'Usaha Uji', amountIdr:200000, approved:true, paymentProof:sampleKtp, transferAt:'2026-01-01T00:00:00Z' };
  const send = (data, key) => worker.fetch(new Request('https://mbpro-event.org/api/fespang/v1/registrations/manual-import', {
    method:'POST', headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + key }, body:JSON.stringify(data),
  }), env);
  assert.equal((await send(payload,'wrong')).status,403);
  assert.equal((await send({...payload,approved:false},env.REGISTRATION_MANUAL_IMPORT_KEY)).status,400);
  const first = await send(payload,env.REGISTRATION_MANUAL_IMPORT_KEY);
  assert.equal(first.status,201);
  const imported = await first.json();
  assert.equal(imported.registrationNumber,'FSP-T-00002');
  assert.equal(imported.status,'paid');
  assert.deepEqual(await (await send(payload,env.REGISTRATION_MANUAL_IMPORT_KEY)).json(),imported);
  assert.equal((await send({...payload,idempotencyKey:crypto.randomUUID()},env.REGISTRATION_MANUAL_IMPORT_KEY)).status,409);
  assert.equal((await send({...payload, nik:'', idempotencyKey:crypto.randomUUID()},env.REGISTRATION_MANUAL_IMPORT_KEY)).status,409);
  const next = await saveRegistration(env,validatePreviewRegistration(fixture('tenant',{ nik:'0000000000123458' })));
  assert.equal(next.registrationNumber,'FSP-T-00003');
  const row = env.sqlite.prepare('SELECT * FROM registrations WHERE id=?').get(imported.registrationNumber);
  assert.equal(row.email,'');
  assert.equal(row.whatsapp,'');
  assert.equal(env.files.has(row.document_key),false);
  const attachments = env.sqlite.prepare('SELECT * FROM registration_drive_exports WHERE registration_id=?').all(row.id);
  assert.equal(attachments.length,1);
  assert.equal(attachments[0].attachment_type,'payment');
  const card = env.sqlite.prepare('SELECT * FROM registration_cards WHERE registration_id=?').get(row.id);
  assert.equal(card.event_date,'2026-12-27');
  assert.equal(card.voucher_number,'FSP-V-T-00002');
  assert.deepEqual(env.sqlite.prepare('SELECT * FROM registration_cards WHERE registration_id=?').get(existing.registrationNumber),previousCard);
  assert.deepEqual(env.sqlite.prepare('SELECT * FROM registrations WHERE id=?').get(existing.registrationNumber),previousRegistration);

  env.sqlite.prepare("UPDATE registration_drive_exports SET drive_file_id='manual_proof_id',exported_at='done' WHERE registration_id=?").run(row.id);
  const writes = [];
  t.mock.method(globalThis,'fetch',async request => {
    if (request.url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({access_token:'test'});
    if (request.method === 'GET') {
      const header = Array(17).fill('');
      header[11]='Nomor Pendaftaran'; header[16]='Nominal Pendaftaran';
      return Response.json({values:[header]});
    }
    writes.push({url:decodeURIComponent(request.url),values:(await request.json()).values[0]});
    return new Response(null,{status:200});
  });
  assert.deepEqual(await exportRegistrations(env,row.id),{exported:1,failed:0});
  const base = writes.find(write=>write.url.includes("'TENNANT'!A2:N2"));
  assert.equal(base.values[12],'Sudah Bayar');
  assert.equal(base.values[13],'Disetujui');
  assert.equal(base.values[8],'https://drive.google.com/file/d/manual_proof_id/view');
});

test('live registration without optional identity fields keeps distinct requests and does not fabricate files', async () => {
  const env = environment();
  const initial = fixture('peserta', {nik:'',email:'',document:'',privacy:true,noticeVersion:'v1'});
  const first = validateLiveRegistration(initial,'v1');
  assert.ok(first);
  assert.equal(first.documentBytes,null);
  assert.equal(first.nik,'');
  assert.equal(first.email,'');
  assert.equal(validateLiveRegistration({...initial,whatsapp:''},'v1'),null);
  assert.equal(validateLiveRegistration({...initial,nik:'123'},'v1'),null);
  const registered = await saveRegistration(env,first);
  assert.equal(registered.registrationNumber,'FSP-P-00001');
  assert.equal((await saveRegistration(env,first)).registrationNumber,registered.registrationNumber);
  assert.equal((await saveRegistration(env,validateLiveRegistration({...initial,idempotencyKey:crypto.randomUUID()},'v1'))).registrationNumber,'FSP-P-00002');
  assert.equal(env.files.size,0);
  assert.equal(env.sqlite.prepare('SELECT count(*) AS n FROM registration_drive_exports').get().n,0);
  assert.equal(env.sqlite.prepare('SELECT count(*) AS n FROM registrations').get().n,2);
});

test('participant correction clears only its own sheet and document records and restarts the empty participant lane', async t => {
  const env = environment();
  const {deleteUnverifiedParticipant} = await import('../worker/registration-correction.mjs');
  env.REGISTRATION_DB.batch = async statements => {
    env.sqlite.exec('BEGIN');
    try {
      const results=[];
      for (const statement of statements) results.push(await statement.run());
      env.sqlite.exec('COMMIT');
      return results;
    } catch(error) { env.sqlite.exec('ROLLBACK'); throw error; }
  };
  Object.assign(env, {
    GOOGLE_OAUTH_CLIENT_ID:'test-client', GOOGLE_OAUTH_CLIENT_SECRET:'test-secret',
    GOOGLE_OAUTH_REFRESH_TOKEN:'test-refresh', GOOGLE_DRIVE_REFRESH_TOKEN:'drive-refresh',
    GOOGLE_DRIVE_PESERTA_FOLDER_ID:'folder_peserta', GOOGLE_DRIVE_TENANT_FOLDER_ID:'folder_tenant',
    GOOGLE_SHEETS_TARGETS:JSON.stringify([{spreadsheetId:'test_sheet_id',sheet:'PESERTA'}]),
  });
  const participant=await saveRegistration(env,validatePreviewRegistration(fixture()));
  const tenant=await saveRegistration(env,validatePreviewRegistration(fixture('tenant')));
  const row=env.sqlite.prepare('SELECT seq,full_name,document_key FROM registrations WHERE id=?').get(participant.registrationNumber);
  env.sqlite.prepare("INSERT INTO registration_sheet_rows(destination,registration_seq,sheet_row) VALUES ('test_sheet_id:PESERTA',?,2)").run(row.seq);
  env.sqlite.prepare("INSERT INTO registration_sheet_exports(destination,registration_seq,payment_exported) VALUES ('test_sheet_id:PESERTA',?,1)").run(row.seq);
  env.sqlite.prepare("UPDATE registration_drive_exports SET drive_file_id='test_ktp_file',folder_id='folder_peserta',exported_at='done' WHERE registration_id=?").run(participant.registrationNumber);
  const calls=[];
  t.mock.method(globalThis,'fetch',async request=>{
    const url=new URL(request.url);
    if(url.hostname==='oauth2.googleapis.com') return Response.json({access_token:'test'});
    calls.push([request.method,decodeURIComponent(url.pathname)]);
    if(url.hostname==='sheets.googleapis.com' && request.method==='GET') {
      const values=Array(9).fill('');values[8]=participant.registrationNumber;return Response.json({values:[values]});
    }
    if(url.hostname==='www.googleapis.com' && request.method==='GET') return Response.json({parents:['folder_peserta'],appProperties:{registrationId:participant.registrationNumber,attachmentType:'ktp'}});
    return new Response(null,{status:200});
  });
  assert.equal(await deleteUnverifiedParticipant(env,{registrationNumber:participant.registrationNumber,expectedName:'wrong',confirmed:true}),null);
  assert.equal(await deleteUnverifiedParticipant(env,{registrationNumber:tenant.registrationNumber,expectedName:sampleNames.tenant,confirmed:true}),null);
  const result=await deleteUnverifiedParticipant(env,{registrationNumber:participant.registrationNumber,expectedName:row.full_name,confirmed:true});
  assert.equal(result.nextParticipantNumber,1);
  assert.ok(calls.some(([method,path])=>method==='POST'&&path.includes("'PESERTA'!2:2:clear")));
  assert.ok(calls.some(([method,path])=>method==='DELETE'&&path.endsWith('/test_ktp_file')));
  assert.equal(env.files.has(row.document_key),false);
  assert.equal(env.sqlite.prepare('SELECT count(*) AS n FROM registrations WHERE kind=?').get('tenant').n,1);
  assert.equal((await saveRegistration(env,validatePreviewRegistration(fixture()))).registrationNumber,'FSP-P-00001');
});


