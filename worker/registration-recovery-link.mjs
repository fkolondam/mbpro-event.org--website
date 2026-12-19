const endpoint = '/api/fespang/v1/registrations/resume';
function randomToken(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');}
// Same SHA-256 token representation as the registration payment session.
async function paymentStatusTokenHash(token){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');}
export async function issueRecoveryLink(env, row) {
  const expiry = Date.parse(env.REGISTRATION_RECOVERY_EXPIRES_AT ?? '');
  if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new Error('Recovery expiry unavailable');
  const token = randomToken();
  const hash = await paymentStatusTokenHash(token);
  const inserted = await env.REGISTRATION_DB.prepare(`
    INSERT INTO registration_recovery_tokens(token_hash,registration_id,registration_seq,expires_at)
    SELECT ?,id,seq,? FROM registrations WHERE id=? AND seq=? AND status NOT IN ('rejected','cancelled')
  `).bind(hash, Math.floor(expiry/1000),row.registration_id,row.registration_seq).run();
  if ((inserted.meta?.changes ?? inserted.changes) !== 1) throw new Error('Recovery registration unavailable');
  return 'https://mbpro-event.org' + endpoint + '#' + token;
}
