import { googleAccessToken } from './google-oauth.mjs';
import { paymentStatusTokenHash, syncPaymentDecisions } from './payments.mjs';
import { sheetTargets } from './sheets.mjs';

export async function pilotEnvironment(request, env) {
  const hash = await paymentStatusTokenHash(request.headers.get('X-Fespang-Pilot'));
  if (Date.now() > 1796611851367 || hash !== 'ae9b783cdc94ce0730c7958e24002231328f77c3121f89b357f1c3d344c82400') return null;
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

export async function clearPreviousPilotData(env, scope) {
  const db = env.REGISTRATION_DB;
  const cutoffSeq = 19;
  const token = await googleAccessToken(scope === 'drive'
    ? { ...env, GOOGLE_OAUTH_REFRESH_TOKEN: env.GOOGLE_DRIVE_REFRESH_TOKEN } : env);
  const fetchGoogle = async (url, opts = {}) => fetch(new Request(url, {
    redirect: 'manual', signal: AbortSignal.timeout(10000), ...opts,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  }));
  if (scope === 'drive') {
    const { results } = await db.prepare(`
      SELECT d.registration_id,d.attachment_type,d.drive_file_id,d.folder_id
      FROM registration_drive_exports d JOIN registrations r ON r.id=d.registration_id
      WHERE r.seq<=? AND r.email LIKE '%@example.invalid' AND d.deleted_at IS NULL LIMIT 8
    `).bind(cutoffSeq).all();
    let trashed = 0;
    let absent = 0;
    for (const job of results) {
      if (job.drive_file_id) {
        const url = `https://www.googleapis.com/drive/v3/files/${job.drive_file_id}?supportsAllDrives=true&fields=id,trashed,parents,appProperties`;
        const current = await fetchGoogle(url);
        if (current.status === 404) absent++;
        else {
          if (!current.ok) throw new Error('Unable to inspect Drive fixture');
          const file = await current.json();
          if (!file.trashed) {
            if (!file.parents?.includes(job.folder_id) || file.appProperties?.registrationId !== job.registration_id) {
              throw new Error('Drive fixture identity mismatch');
            }
            const change = await fetchGoogle(url, { method: 'PATCH', body: JSON.stringify({ trashed: true }) });
            if (!change.ok || !(await change.json()).trashed) throw new Error('Drive fixture not trashed');
            trashed++;
          } else absent++;
        }
      } else absent++;
      await db.prepare(`
        UPDATE registration_drive_exports SET deleted_at=CURRENT_TIMESTAMP
        WHERE registration_id=? AND attachment_type=?
      `).bind(job.registration_id, job.attachment_type).run();
    }
    return { scanned: results.length, trashed, absent };
  }
  if (scope !== 'sheets') throw new Error('Unknown reset scope');
  const stats = [];
  for (const target of sheetTargets(env.GOOGLE_SHEETS_TARGETS)) {
    const { results } = await db.prepare(`
      SELECT seq,id FROM registrations WHERE seq<=? AND kind=? AND email LIKE '%@example.invalid'
    `).bind(cutoffSeq, target.kind).all();
    const end = target.kind === 'tenant' ? 'S' : 'M';
    const idIndex = target.kind === 'tenant' ? 14 : 8;
    const range = `'${target.sheet}'!A2:${end}${cutoffSeq + 1}`;
    const root = `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values`;
    const scanned = await fetchGoogle(`${root}/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`);
    if (!scanned.ok) throw new Error('Unable to inspect sheet fixtures');
    const { values = [] } = await scanned.json();
    const matched = results.filter(row => {
      const valuesAtRow = values[row.seq - 1];
      return valuesAtRow?.[idIndex] === row.id || valuesAtRow?.[0] === row.id;
    });
    if (matched.length) {
      const cleared = await fetchGoogle(`${root}:batchClear`, { method: 'POST', body: JSON.stringify({
        ranges: matched.map(row => `'${target.sheet}'!A${row.seq + 1}:${end}${row.seq + 1}`),
      }) });
      if (!cleared.ok) throw new Error('Unable to clear sheet fixtures');
      const checked = await fetchGoogle(`${root}/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`);
      if (!checked.ok) throw new Error('Unable to verify cleared fixtures');
      const after = (await checked.json()).values ?? [];
      if (matched.some(row => after[row.seq - 1]?.some(value => value !== ''))) throw new Error('Old row still contains data');
    }
    for (const row of results) await db.prepare(
      'INSERT OR IGNORE INTO registration_sheet_exports (registration_seq, destination) VALUES (?, ?)',
    ).bind(row.seq, `${target.spreadsheetId}:${target.sheet}`).run();
    stats.push({ sheet: target.sheet, cleared: matched.map(row => row.seq + 1) });
  }
  return stats;
}
