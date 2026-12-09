import { paymentStatusTokenHash } from './payments.mjs';
import { sessionCookie } from './registration-sessions.mjs';

const base = '/events/fespang-2026/registrasi/';
const endpoint = '/api/fespang/v1/registrations/resume';
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};
function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
}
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
function reply(data,status=200,extra={}) {
  return Response.json(data,{status,headers:{...headers,...extra}});
}
export async function recoveryEndpoint(request,env) {
  const url = new URL(request.url);
  if (url.hostname !== 'mbpro-event.org' || env.REGISTRATION_RECOVERY_ENABLED !== 'true') return reply({error:'not-found'},404);
  if (request.method === 'GET') {
    const nonce = randomToken();
    const page = `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Akses registrasi FESPANG</title><h1>Lanjutkan registrasi FESPANG</h1><p id="status">Klik tombol untuk membuka kembali registrasi Anda.</p><button id="resume" type="button">Lanjutkan registrasi</button><script nonce="${nonce}">
const token=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
const button=document.getElementById('resume'),status=document.getElementById('status');
if(!/^[a-f0-9]{64}$/.test(token)){button.disabled=true;status.textContent='Link tidak valid. Hubungi panitia FESPANG.';}
button.addEventListener('click',async()=>{button.disabled=true;try{const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token}),credentials:'same-origin'});const data=await r.json();if(!r.ok||!['/events/fespang-2026/registrasi/','/events/fespang-2026/registrasi/tenant/'].includes(data.redirect))throw Error();location.replace(data.redirect);}catch{status.textContent='Link tidak dapat digunakan. Hubungi panitia FESPANG.';button.disabled=false;}});
</script></html>`;
    return new Response(page,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
  }
  if(request.method!=='POST'||request.headers.get('Origin')!==url.origin||request.headers.get('Content-Type')?.split(';')[0]!=='application/json')return reply({error:'not-authorized'},403);
  // Strictly bounded input; do not log token or request body.
  const reader=request.body?.getReader();
  if(!reader)return reply({error:'invalid-link'},400);
  let bytes=0, chunks=[];
  try { while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>256){await reader.cancel();return reply({error:'invalid-link'},400);}chunks.push(value);} } finally {reader.releaseLock();}
  let token;
  try{token=JSON.parse(await new Blob(chunks).text()).token;}catch{return reply({error:'invalid-link'},400);}
  const hash=await paymentStatusTokenHash(token);
  if(!hash)return reply({error:'invalid-link'},400);
  const now=Math.floor(Date.now()/1000);
  const db=env.REGISTRATION_DB;
  const row=await db.prepare(`
    SELECT r.id,r.seq,r.kind,t.expires_at FROM registration_recovery_tokens t
    JOIN registrations r ON r.id=t.registration_id AND r.seq=t.registration_seq
    JOIN registration_sessions s ON s.registration_id=r.id
    WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>?
    AND r.status NOT IN ('rejected','cancelled')
  `).bind(hash,now).first();
  if(!row)return reply({error:'invalid-link'},404);
  const session=randomToken(), sessionHash=await paymentStatusTokenHash(session);
  // Insert independent session; database trigger atomically enforces the cap.
  const result=await db.prepare(`
    INSERT INTO registration_recovery_sessions
      (token_hash,registration_id,registration_seq,recovery_token_hash,created_at,expires_at)
    SELECT ?,r.id,r.seq,t.token_hash,?,MIN(t.expires_at,?)
    FROM registration_recovery_tokens t JOIN registrations r
      ON r.id=t.registration_id AND r.seq=t.registration_seq
    JOIN registration_sessions s ON s.registration_id=r.id
    WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>?
      AND r.id=? AND r.seq=? AND r.status NOT IN ('rejected','cancelled')
  `).bind(sessionHash,now,now+30*86400,hash,now,row.id,row.seq).run();
  if((result.meta?.changes??result.changes)!==1)return reply({error:'invalid-link'},404);
  return reply({redirect:base+(row.kind==='tenant'?'tenant/':'')},200,{'Set-Cookie':sessionCookie(row.kind,session,true,Math.min(row.expires_at-now,30*86400))});
}
