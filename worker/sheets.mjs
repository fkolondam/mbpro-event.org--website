import { googleAccessToken } from './google-oauth.mjs';

export function sheetTargets(value) {
  if (!value) return [];
  const targets = JSON.parse(value);
  if (!Array.isArray(targets) || targets.length > 10) throw new Error('Invalid Sheets destinations');
  const unique = new Map();
  for (const { spreadsheetId, sheet, kind = 'peserta' } of targets) {
    if (typeof spreadsheetId !== 'string' || !/^[\w-]{10,150}$/.test(spreadsheetId) ||
        typeof sheet !== 'string' || !/^[\w -]{1,70}$/.test(sheet) || !['peserta', 'tenant'].includes(kind)) {
      throw new Error('Invalid Sheets destination');
    }
    const destination = `${spreadsheetId}:${sheet}`;
    if (unique.has(destination) && unique.get(destination).kind !== kind) {
      throw new Error('A worksheet must receive a single registration lane');
    }
    unique.set(destination, { spreadsheetId, sheet, kind });
  }
  return [...unique.values()];
}

export function sheetRow(registration) {
  const values = [registration.id, registration.created_at, registration.full_name,
    registration.email, registration.whatsapp, registration.status];
  if (registration.kind === 'tenant') {
    const details = JSON.parse(registration.payload_json);
    values.push(details.businessName, details.region, details.productCategory, details.productDescription,
      details.crewCount, details.needs.join(', '), details.watts ?? '');
  }
  return values;
}

async function saveRow(target, registration, token) {
  // Reserve a dedicated tab per environment. Stable row addresses make retries idempotent.
  const row = registration.seq + 1;
  const endColumn = target.kind === 'tenant' ? 'M' : 'F';
  const range = encodeURIComponent(`'${target.sheet}'!A${row}:${endColumn}${row}`);
  const request = new Request(
    `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/${range}?valueInputOption=RAW`,
    {
      method: 'PUT',
      redirect: 'manual',
      signal: globalThis.AbortSignal?.timeout?.(10000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [sheetRow(registration)] }),
    },
  );
  if (!(await fetch(request)).ok) throw new Error('Sheets write failed');
}

export async function exportRegistrations(env, registrationId) {
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  if (!targets.length) return { exported: 0, failed: 0 };
  let token;
  let exported = 0;
  let failed = 0;
  for (const target of targets) {
    const destination = `${target.spreadsheetId}:${target.sheet}`;
    const { results } = await env.REGISTRATION_DB.prepare(`
      SELECT r.seq, r.id, r.created_at, r.full_name, r.email, r.whatsapp, r.status, r.kind, r.payload_json
      FROM registrations r LEFT JOIN registration_sheet_exports e
        ON r.seq = e.registration_seq AND e.destination = ?
      WHERE r.kind = ? AND e.registration_seq IS NULL AND (? IS NULL OR r.id = ?)
      ORDER BY r.seq LIMIT 20
    `).bind(destination, target.kind, registrationId ?? null, registrationId ?? null).all();
    if (!results.length) continue;
    token ??= await googleAccessToken(env);
    for (const registration of results) {
      try {
        await saveRow(target, registration, token);
        await env.REGISTRATION_DB.prepare(`
          INSERT OR IGNORE INTO registration_sheet_exports (registration_seq, destination) VALUES (?, ?)
        `).bind(registration.seq, destination).run();
        exported++;
      } catch {
        failed++;
        console.warn('Registration export failed for a configured destination');
        break;
      }
    }
  }
  return { exported, failed };
}
