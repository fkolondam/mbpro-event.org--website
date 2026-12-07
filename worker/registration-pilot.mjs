import { googleAccessToken } from './google-oauth.mjs';
import { paymentStatusTokenHash } from './payments.mjs';
import { sheetTargets } from './sheets.mjs';

export async function pilotEnvironment(request, env) {
  const hash = await paymentStatusTokenHash(request.headers.get('X-Fespang-Pilot'));
  if (Date.now() > 1796614891802 || hash !== 'bf43ae68be09a0340af112738fdcb94186201a590a4d4812ecee1f327890ff26') return null;
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  const destination = kind => {
    const target = targets.find(item => item.kind === kind);
    return target && `${target.spreadsheetId}:${target.sheet}`;
  };
  return { ...env, REGISTRATION_BANK: 'BANK UJI', REGISTRATION_BANK_ACCOUNT: '9999999999',
    REGISTRATION_BANK_HOLDER: 'Simulasi FESPANG – jangan transfer',
    REGISTRATION_FEE_IDR: '1000', REGISTRATION_TENANT_FEE_IDR: '2000',
    REGISTRATION_NOTICE: 'Pengujian internal dengan data sintetis.', REGISTRATION_NOTICE_VERSION: 'pilot',
    REGISTRATION_PAYMENT_REVIEW_SHEET: destination('peserta'),
    REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET: destination('tenant') };
}


export async function seedPilotReviews(env) {
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  const { results: rows } = await env.REGISTRATION_DB.prepare(`
    SELECT r.id,r.kind,r.full_name,s.sheet_row,s.destination
    FROM registrations r JOIN registration_sheet_rows s ON s.registration_seq=r.seq
    JOIN registration_sheet_exports e ON e.registration_seq=r.seq AND e.destination=s.destination
    WHERE r.email='fespang-listener-test@example.invalid' AND r.full_name LIKE 'UJI LISTENER %'
    ORDER BY r.kind,s.sheet_row
  `).bind().all();
  if (rows.length !== 6 || rows.filter(row => row.kind === 'peserta').length !== 3) throw new Error('Test rows missing');
  const token = await googleAccessToken(env);
  const reports = [];
  for (const row of rows) {
    const target = targets.find(t => `${t.spreadsheetId}:${t.sheet}` === row.destination);
    const idColumn = row.kind === 'tenant' ? 'O' : 'I';
    const review = row.kind === 'tenant' ? ['P', 'Q'] : ['J', 'K'];
    const root = `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/`;
    const location = range => root + encodeURIComponent(`'${target.sheet}'!${range}`);
    const auth = { Authorization: `Bearer ${token}` };
    const current = await fetch(location(`${idColumn}${row.sheet_row}`), { headers: auth });
    if (!current.ok || (await current.json()).values?.[0]?.[0] !== row.id) throw new Error('Sheet row identity mismatch');
    const values = row.full_name.endsWith('03') ? ['Sudah Bayar','Disetujui'] :
      row.full_name.endsWith('02') ? ['Sudah Bayar','Belum Dicek'] : ['Belum Dicek','Belum Dicek'];
    const range = `${review[0]}${row.sheet_row}:${review[1]}${row.sheet_row}`;
    const saved = await fetch(location(range) + '?valueInputOption=RAW', {
      method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [values] }),
    });
    if (!saved.ok) throw new Error('Could not seed review decision');
    const verified = await fetch(location(range), { headers: auth });
    if (!verified.ok || JSON.stringify((await verified.json()).values?.[0]) !== JSON.stringify(values)) {
      throw new Error('Review cells did not match');
    }
    reports.push({ tab: target.sheet, row: row.sheet_row, id: row.id, finance: values[0], admin: values[1] });
  }
  return reports;
}
