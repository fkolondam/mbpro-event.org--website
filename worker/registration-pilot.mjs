import { googleAccessToken } from './google-oauth.mjs';
import { paymentStatusTokenHash, syncPaymentDecisions } from './payments.mjs';
import { sheetTargets } from './sheets.mjs';

export async function pilotEnvironment(request, env) {
  const hash = await paymentStatusTokenHash(request.headers.get('X-Fespang-Pilot'));
  if (hash !== '3169d2084a69f4bbdf1fd28f52f50fe8bcd70acdb98c59232b09d51c8051fca4') return null;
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

export async function approvePilotPayments(env, ids) {
  if (!Array.isArray(ids) || ids.length !== 2 ||
      ids.some(id => typeof id !== 'string' || !/^FSP-[PT]-[A-F0-9]{32}$/.test(id)) ||
      ids[0].slice(0, 6) === ids[1].slice(0, 6)) throw new Error('Expected one synthetic registration per lane');
  const token = await googleAccessToken(env);
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  for (const id of ids) {
    const row = await env.REGISTRATION_DB.prepare(`
      SELECT r.seq, r.kind FROM registrations r JOIN registration_payments p ON p.registration_id = r.id
      WHERE r.id = ? AND r.email = 'fespang-pilot@example.invalid' AND r.full_name LIKE 'UJI E2E %'
    `).bind(id).first();
    if (!row) throw new Error('Synthetic test row missing');
    const target = targets.find(item => item.kind === row.kind);
    const location = row.kind === 'tenant' ? ['P', 'Q'] : ['J', 'K'];
    const range = encodeURIComponent(`'${target.sheet}'!${location[0]}${row.seq + 1}:${location[1]}${row.seq + 1}`);
    const response = await fetch(new Request(
      `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/${range}?valueInputOption=RAW`, {
        method: 'PUT', redirect: 'manual', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [['Sudah Bayar', 'Disetujui']] }),
      }));
    if (!response.ok) throw new Error('Could not write synthetic review decision');
  }
  return syncPaymentDecisions(env);
}
