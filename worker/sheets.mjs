const encoder = new TextEncoder();
const sheetsScope = 'https://www.googleapis.com/auth/spreadsheets';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';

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

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function googleToken(env) {
  const { GOOGLE_SHEETS_CLIENT_EMAIL: email, GOOGLE_SHEETS_PRIVATE_KEY: pem } = env;
  if (!email || !pem) throw new Error('Missing Sheets credentials');
  const encoded = pem.replaceAll('\\n', '\n').replace(/-----[^-]+-----|\s/g, '');
  const key = await crypto.subtle.importKey(
    'pkcs8', Uint8Array.from(atob(encoded), char => char.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: email, scope: sheetsScope, aud: tokenEndpoint, iat: now, exp: now + 300 };
  const unsigned = [JSON.stringify({ alg: 'RS256', typ: 'JWT' }), JSON.stringify(claims)]
    .map(part => base64url(encoder.encode(part))).join('.');
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned));
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${base64url(new Uint8Array(signature))}`,
    }),
  });
  if (!response.ok) throw new Error('Google token exchange failed');
  const { access_token: token } = await response.json();
  if (typeof token !== 'string' || !token) throw new Error('Google returned no token');
  return token;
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
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/${range}?valueInputOption=RAW`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [sheetRow(registration)] }),
    },
  );
  if (!response.ok) throw new Error('Sheets write failed');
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
    token ??= await googleToken(env);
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
