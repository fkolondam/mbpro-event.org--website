const encoder = new TextEncoder();
export async function verifyDoitSignature(raw, header, secret) {
  if (typeof secret !== 'string' || !secret || typeof header !== 'string') return false;
  const parts = header.split(',').map(part => part.trim());
  const timestamps = parts.filter(part => part.startsWith('t='));
  const signatures = parts.filter(part => part.startsWith('v1='));
  if (timestamps.length !== 1 || signatures.length !== 1) return false;
  const t = timestamps[0].slice(2), hex = signatures[0].slice(3);
  if (!/^\d{1,16}$/.test(t) || !/^[a-f0-9]{64}$/i.test(hex)) return false;
  const prefix = encoder.encode(t + '.');
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix); message.set(raw, prefix.length);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, Uint8Array.from(hex.match(/../g), h => parseInt(h, 16)), message);
}
async function readBounded(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const parts = []; let size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) { await reader.cancel(); return null; }
      parts.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    return bytes;
  } finally { reader.releaseLock(); }
}
const reply = (status) => new Response(null, {status, headers: {'Cache-Control':'no-store'}});
export async function handleDoitWebhook(request, env) {
  // Only the explicitly configured Doit branch preview may accept certification events.
  if (env.REGISTRATION_LIVE === 'true' || !/^feature-fespang-doit-payment-verificat[a-z-]*-mbpro-event-org--website\.franky-11a\.workers\.dev$/.test(new URL(request.url).hostname) || env.DOIT_MODE !== 'sandbox' || env.DOIT_ENABLED !== 'true' || !env.REGISTRATION_DB || !env.DOIT_WEBHOOK_SECRET ||
      !/^pb_test_\S+$/.test(env.DOIT_API_KEY ?? '') || new URL(request.url).hostname !== env.DOIT_SANDBOX_HOST) return reply(404);
  if (request.method !== 'POST') return reply(405);
  try {
    const raw = await readBounded(request);
    if (!raw) return reply(413);
    if (!await verifyDoitSignature(raw, request.headers.get('PayBridge-Signature'), env.DOIT_WEBHOOK_SECRET)) return reply(401);
    let event;
    try { event = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(raw)); } catch { return reply(400); }
    if (!event || typeof event.id !== 'string' || !event.id || event.id.length > 200 || typeof event.type !== 'string' || !event.type || event.type.length > 100) return reply(400);
    const data = event.data;
    // Store only identifiers/status; no customer details or raw payload.
    const field = (v) => typeof v === 'string' && v.length <= 200 ? v : null;
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)), b => b.toString(16).padStart(2,'0')).join('');
    await env.REGISTRATION_DB.prepare(`INSERT INTO doit_webhook_receipts
      (event_id,event_type,payment_id,reference,payment_status,body_hash)
      VALUES (?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING`)
      .bind(event.id,event.type,field(data?.id),field(data?.reference),field(data?.status),digest).run();
    const saved = await env.REGISTRATION_DB.prepare('SELECT body_hash FROM doit_webhook_receipts WHERE event_id=?').bind(event.id).first();
    // Conflicting payload under a reused ID must not be silently accepted.
    return reply(saved?.body_hash === digest ? 204 : 409);
  } catch { return reply(503); }
}
