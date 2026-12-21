const lanes = {tenant:{path:'/events/fespang-2026/registrasi/tenant/',cookie:'fespang_tenant_voucher',number:/^FSP-V-T-A[0-9]{4}$/,label:'Tenant'}};
const checkPath = '/api/fespang/v1/registrations/voucher/batch';
const source = 'voucher-valid-inactive';
const duration = 3 * 24 * 60 * 60;
const tokenFormat = /^FSP26-[AP]-[a-f0-9]{32}$/;
const encoder = new TextEncoder();

export function batchVoucherQR(code, origin = 'https://mbpro-event.org') {
  return tokenFormat.test(code) ? new URL(checkPath + '?code=' + code, origin).href : code;
}

export function voucherScanCode(value, origin) {
  if (typeof value !== 'string') return null;
  if (/^FSP26-[VAP]-[a-f0-9]{32}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const code = url.searchParams.get('code');
    if ((url.origin === origin || url.origin === 'https://mbpro-event.org') &&
        url.pathname === checkPath && tokenFormat.test(code)) return code;
  } catch {
    return null;
  }
  return null;
}

async function claimKey(value) {
  return crypto.subtle.importKey('raw', encoder.encode(value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const epoch = () => Math.floor(Date.now() / 1000);
const claimData = (origin, number, expires) => encoder.encode(`fespang-voucher-v1:${origin}:${number}:${expires}`);

async function verifyClaim(db, origin, kind, number, grant) {
  const parts = typeof grant === 'string' && /^(\d{10})\.([a-f0-9]{64})$/.exec(grant);
  if (!lanes[kind]?.number.test(number) || !parts) return null;
  const expires = Number(parts[1]);
  if (expires <= epoch() || expires > epoch() + duration) return null;
  const row = await db.prepare('SELECT claim_key, registration_id FROM tenant_batch_vouchers WHERE voucher_number=?')
    .bind(number).first();
  if (!row) return null;
  const signature = Uint8Array.from(parts[2].match(/../g), byte => Number.parseInt(byte, 16));
  const valid = await crypto.subtle.verify('HMAC', await claimKey(row.claim_key), signature, claimData(origin, number, expires));
  return valid ? { kind, number, expires, registrationId: row.registration_id } : null;
}

export async function readBatchVoucherCookie(request, db, kind) {
  const cookieName=lanes[kind]?.cookie;
  if(!cookieName)return undefined;
  const value = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='));
  if (!value) return undefined;
  const [number, grant] = value.slice(cookieName.length + 1).split(':');
  return verifyClaim(db, new URL(request.url).origin, kind, number, grant);
}

const noStore = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
};

function resultPage(message, href, status = 200, label='Tenant') {
  const link = href ? `<p>Silakan melakukan pendaftaran via link berikut.</p>
    <p><a href="${href.replaceAll('&','&amp;')}">Buka Registrasi ${label}</a></p><p>Link berlaku 3×24 jam.</p>` : '';
  return new Response(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Validasi Voucher FESPANG</title><style>body{max-width:38rem;margin:4rem auto;padding:0 1rem;background:#fff9eb;color:#103e2b;font:1rem/1.6 system-ui}a{color:inherit;font-weight:bold}</style><main><h1>Validasi Voucher FESPANG</h1><p>${message}</p>${link}</main></html>`,
    { status, headers: { ...noStore, 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function handleBatchVoucherPage(request, db, nowURL = new URL(request.url)) {
  const kind=Object.keys(lanes).find(k=>lanes[k].path===nowURL.pathname);
  if (nowURL.pathname === '/events/fespang-2026/registrasi/peserta/' && nowURL.searchParams.get('source') === source) return resultPage('Voucher prapetak tidak berlaku untuk pendaftaran peserta.', null, 409);
  if (kind && nowURL.searchParams.get('source') === source) {
    const lane=lanes[kind];
    const number = nowURL.searchParams.get('vnumber');
    const grant = nowURL.searchParams.get('grant');
    const claim = await verifyClaim(db, nowURL.origin, kind, number, grant);
    if (!claim || claim.registrationId) return resultPage('Tautan voucher kedaluwarsa, tidak valid, atau sudah digunakan.', null, 409);
    const secure = nowURL.protocol === 'https:' ? '; Secure' : '';
    return new Response(null, { status: 303, headers: {
      ...noStore, Location: lane.path,
      'Set-Cookie': `${lane.cookie}=${number}:${grant}; Path=/api/fespang/v1/registrations; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, claim.expires - epoch())}${secure}`,
    } });
  }
  if (nowURL.pathname !== checkPath) return null;
  const code = nowURL.searchParams.get('code');
  if (!tokenFormat.test(code)) return resultPage('Nomor voucher tidak valid.', null, 404);
  // Previously issued participant QR codes remain verifiable, but never offer a new claim.
  if (code.startsWith('FSP26-P-')) {
    const issued = await db.prepare("SELECT 1 AS valid FROM registration_cards c JOIN registration_payments p ON p.registration_id=c.registration_id AND p.status='paid' WHERE c.voucher_code=?").bind(code).first();
    return issued ? resultPage('Nomor voucher valid.') : resultPage('Nomor voucher tidak valid.', null, 404);
  }
  const row = await db.prepare(`
    SELECT 'tenant' AS kind,v.voucher_number, v.claim_key, v.registration_id,
      p.status AS payment_status, c.registration_id IS NOT NULL AS issued
    FROM tenant_batch_vouchers v
    LEFT JOIN registration_payments p USING (registration_id)
    LEFT JOIN registration_cards c USING (registration_id)
    WHERE v.qr_token=?
  `).bind(code).first();
  if (!row) return resultPage('Nomor voucher tidak valid.', null, 404);
  if (row.payment_status === 'paid' && row.issued) return resultPage('Nomor voucher valid.');
  const message = 'Nomor voucher valid, dengan status belum diaktifkan.';
  if (row.registration_id) return resultPage(message);
  const expires = epoch() + duration;
  const signature = await crypto.subtle.sign('HMAC', await claimKey(row.claim_key),
    claimData(nowURL.origin, row.voucher_number, expires));
  const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
  const lane=lanes[row.kind];
  const link = new URL(lane.path, nowURL.origin);
  link.search = new URLSearchParams({ source, vnumber: row.voucher_number, grant: `${expires}.${hex}` }).toString();
  return resultPage(message, link.pathname + link.search, 200, lane.label);
}


// Backward-compatible export for existing callers.
export const readTenantVoucherCookie=(request,db)=>readBatchVoucherCookie(request,db,'tenant');
