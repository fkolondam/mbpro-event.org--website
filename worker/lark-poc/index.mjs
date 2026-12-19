const ORIGIN = 'https://fespang-notification-lark.franky-11a.workers.dev';
const REDIRECT = ORIGIN + '/oauth/lark/callback';
const MAILBOX = 'info-fespang@mbpro-event.org';
const SCOPE = 'mail:user_mailbox.message:modify mail:user_mailbox:readonly offline_access';
const enc = new TextEncoder();
const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const response = (body,status=200,extra={}) => new Response(body,{status,headers:{...headers,'Content-Type':'text/plain; charset=utf-8',...extra}});
function url64(bytes){return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
const random = () => url64(crypto.getRandomValues(new Uint8Array(32)));
const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)));
async function same(a,b){const x=await hash(a),y=await hash(b);let d=0;for(let i=0;i<x.length;i++)d|=x[i]^y[i];return d===0;}
async function seal(keyText,value){const key=await crypto.subtle.importKey('raw',await hash(keyText),{name:'AES-GCM'},false,['encrypt']);const iv=crypto.getRandomValues(new Uint8Array(12));const data=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(value)));return JSON.stringify({iv:url64(iv),data:url64(data)});}
function un64(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0));}
async function unseal(keyText,value){const key=await crypto.subtle.importKey('raw',await hash(keyText),{name:'AES-GCM'},false,['decrypt']);const v=JSON.parse(value);return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(v.iv)},key,un64(v.data)));}
const configured=env=>Boolean(env.LARK_APP_ID && env.LARK_APP_SECRET && env.LARK_SETUP_KEY?.length>=32 && env.LARK_TOKEN_KEY?.length>=32 && env.LARK_SETUP_KEY!==env.LARK_TOKEN_KEY && env.LARK_POC_DB);
const cookie=(v,age)=>'__Host-lark_oauth='+v+'; Path=/; Max-Age='+age+'; Secure; HttpOnly; SameSite=Lax';
const findCookie=req=>(req.headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-lark_oauth='))?.slice(18)||'';
const go=(location,extra={})=>response('',303,{Location:location,...extra});
class OAuthError extends Error { constructor(stage,http=0,provider=0,host=''){super(stage);this.stage=stage;this.http=Number.isInteger(http)?http:0;this.provider=Number.isInteger(provider)?provider:0;this.host=/^[a-z0-9.-]+\.larksuite\.com$/.test(host)?host:'';} }
const oauthFail=(stage,http=0,provider=0,host='')=>go('/oauth/lark/error?'+new URLSearchParams({stage,http:String(http),provider:String(provider),...(host?{host}:{})}),{'Set-Cookie':cookie('',0)});
async function tokenRequest(env,code,verifier){
 let r;try{r=await fetch('https://open.larksuite.com/open-apis/authen/v2/oauth/token',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({grant_type:'authorization_code',client_id:env.LARK_APP_ID,client_secret:env.LARK_APP_SECRET,code,redirect_uri:REDIRECT,code_verifier:verifier}),redirect:'manual'});}catch(e){const msg=String(e?.message||'').toLowerCase();const reason=/timed? ?out|timeout/.test(msg)?'timeout':/dns|resolve/.test(msg)?'dns':/tls|certificate|ssl/.test(msg)?'tls':/redirect/.test(msg)?'redirect':/subrequest|limit|resources/.test(msg)?'limit':'network';throw new OAuthError('token-fetch-'+reason);}
 if(r.status>=300&&r.status<400){let host='unknown',name='';try{const target=new URL(r.headers.get('Location'),'https://open.larksuite.com');if(target.protocol==='https:'&&target.hostname.endsWith('.larksuite.com')){host='lark';name=target.hostname;}else host='other';}catch{}throw new OAuthError('token-redirect-'+host,r.status,0,name);}
 let result;try{result=await r.json();}catch{throw new OAuthError('token-response',r.status);}
 if(!r.ok||Number(result.code)!==0)throw new OAuthError('token-rejected',r.status,Number(result.code));
 if(!result.access_token||!result.refresh_token)throw new OAuthError('token-fields-missing',r.status);
 return result;
}
async function profile(t){let r;try{r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/profile',{headers:{Authorization:'Bearer '+t},redirect:'manual'});}catch(e){const msg=String(e?.message||'').toLowerCase();const reason=/timed? ?out|timeout/.test(msg)?'timeout':/dns|resolve/.test(msg)?'dns':/tls|certificate|ssl/.test(msg)?'tls':/redirect/.test(msg)?'redirect':/subrequest|limit|resources/.test(msg)?'limit':'network';throw new OAuthError('profile-fetch-'+reason);}
 if(r.status>=300&&r.status<400){let host='unknown',name='';try{const target=new URL(r.headers.get('Location'),'https://open.larksuite.com');if(target.protocol==='https:'&&target.hostname.endsWith('.larksuite.com')){host='lark';name=target.hostname;}else host='other';}catch{}throw new OAuthError('profile-redirect-'+host,r.status,0,name);}
 let j;try{j=await r.json();}catch{throw new OAuthError('profile-response',r.status);}
 if(!r.ok||Number(j.code)!==0)throw new OAuthError('profile-rejected',r.status,Number(j.code));
 if(typeof j.data?.primary_email_address!=='string')throw new OAuthError('profile-fields-missing',r.status);
 return j.data.primary_email_address.toLowerCase();}
async function verifyPending(env){
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens,expires_at FROM oauth_pending WHERE id=1 AND expires_at>?').bind(Date.now()).first();
 if(!row)throw new OAuthError('pending-expired');
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(t.expires_at<=Date.now()||!t.access_token||!t.refresh_token)throw new OAuthError('pending-expired');
 const actual=await profile(t.access_token);
 if(actual!==MAILBOX){
  await env.LARK_POC_DB.prepare('DELETE FROM oauth_pending WHERE id=1 AND sealed_tokens=?').bind(row.sealed_tokens).run();
  throw new OAuthError('mailbox-mismatch');
 }
 await env.LARK_POC_DB.batch([
  env.LARK_POC_DB.prepare('INSERT OR IGNORE INTO oauth_mailbox SELECT 1,?,sealed_tokens,? FROM oauth_pending WHERE id=1 AND sealed_tokens=? AND expires_at>?').bind(MAILBOX,Date.now(),row.sealed_tokens,Date.now()),
  env.LARK_POC_DB.prepare('DELETE FROM oauth_pending WHERE id=1 AND sealed_tokens=?').bind(row.sealed_tokens)
 ]);
 if(!await env.LARK_POC_DB.prepare('SELECT id FROM oauth_mailbox WHERE id=1').first())throw new OAuthError('token-persist');
 return go('/oauth/lark/complete',{'Set-Cookie':cookie('',0)});
}
export default{async fetch(req,env){
 const u=new URL(req.url);if(u.origin!==ORIGIN)return response('Not found',404);
 if(u.pathname==='/health'&&req.method==='GET')return response('FESPANG Lark POC: '+(configured(env)?'configured':'secrets pending')+'; no sending or registration bindings');
 if(!configured(env))return response('OAuth configuration pending',503);
 let stage='request';
 try{
  if(u.pathname==='/oauth/lark/start'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG Lark OAuth</title><h1>Otorisasi mailbox FESPANG</h1><p>Masukkan setup key yang Anda simpan sendiri. Tidak ada email yang akan dikirim.</p><form method="post" action="/oauth/lark/start"><label>Setup key <input type="password" name="key" required autocomplete="off"></label><button>Mulai otorisasi</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/oauth/lark/start'&&req.method==='POST'){
   if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden: invalid form origin or format. Open the authorization page directly.',403);
   const body=await req.text();if(body.length>1024||!await same(new URLSearchParams(body).get('key')||'',env.LARK_SETUP_KEY))return response('Forbidden: setup key not accepted. Reopen the form and verify the setup key.',403);
   if(await env.LARK_POC_DB.prepare('SELECT id FROM oauth_mailbox WHERE id=1').first())return response('Mailbox already authorized; contact operator for reset',409);
   stage='pending-retry';
   await env.LARK_POC_DB.prepare('DELETE FROM oauth_pending WHERE expires_at<=?').bind(Date.now()).run();
   if(await env.LARK_POC_DB.prepare('SELECT id FROM oauth_pending WHERE id=1').first())return await verifyPending(env);
   const state=random(), verifier=random(), now=Math.floor(Date.now()/1000);
   await env.LARK_POC_DB.prepare('DELETE FROM oauth_attempts WHERE expires_at<?').bind(now).run();
   await env.LARK_POC_DB.prepare('INSERT INTO oauth_attempts VALUES(?,?,?)').bind(url64(await hash(state)),await seal(env.LARK_TOKEN_KEY,verifier),now+600).run();
   const a=new URL('https://accounts.larksuite.com/open-apis/authen/v1/authorize');
   a.search=new URLSearchParams({client_id:env.LARK_APP_ID,redirect_uri:REDIRECT,response_type:'code',scope:SCOPE,state,code_challenge:url64(await hash(verifier)),code_challenge_method:'S256'});
   const href=a.toString().replace(/&/g,'&amp;').replace(/"/g,'&quot;');
   return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>Lanjutkan otorisasi Lark</title><h1>Setup key diterima</h1><p>Lanjutkan ke Lark untuk masuk sebagai akun Informasi FESPANG dan menyetujui akses. Tautan berlaku 10 menit.</p><p><a rel="noreferrer" href="'+href+'">Lanjutkan ke Lark</a></p></html>',200,{'Content-Type':'text/html; charset=utf-8','Set-Cookie':cookie(state,600)});
  }
  if(u.pathname==='/oauth/lark/callback'&&req.method==='GET'){
   stage='callback-state';
   const state=u.searchParams.get('state')||'',code=u.searchParams.get('code')||'';
   if(!/^[A-Za-z0-9_-]{43}$/.test(state)||!code||code.length>4096||!await same(state,findCookie(req)))return oauthFail('callback-state');
   stage='state-consume';
   const row=await env.LARK_POC_DB.prepare('DELETE FROM oauth_attempts WHERE state_hash=? AND expires_at>=? RETURNING sealed_verifier').bind(url64(await hash(state)),Math.floor(Date.now()/1000)).first();
   if(!row)return oauthFail('state-expired');
   stage='verifier-decrypt';
   const verifier=await unseal(env.LARK_TOKEN_KEY,row.sealed_verifier);
   stage='token-exchange';
   const t=await tokenRequest(env,code,verifier);
   const scope=new Set(String(t.scope||'').split(/\s+/));
   if(!scope.has('mail:user_mailbox.message:modify')||!scope.has('mail:user_mailbox:readonly')||scope.has('mail:user_mailbox.message:send'))return oauthFail('scope-mismatch');
   stage='pending-persist';
   const expiresAt=Date.now()+1000*Number(t.expires_in||0);
   if(!Number.isFinite(expiresAt)||expiresAt<=Date.now())return oauthFail('token-expiry-missing');
   const payload=JSON.stringify({access_token:t.access_token,refresh_token:t.refresh_token,expires_at:expiresAt,refresh_expires_at:Date.now()+1000*Number(t.refresh_token_expires_in||0),scope:t.scope});
   const sealed=await seal(env.LARK_TOKEN_KEY,payload);
   await env.LARK_POC_DB.prepare('INSERT OR IGNORE INTO oauth_pending VALUES(1,?,?,?)').bind(sealed,Math.min(expiresAt,Date.now()+30*60*1000),Date.now()).run();
   stage='mailbox-profile';
   return await verifyPending(env);
  }
  if(u.pathname==='/oauth/lark/error'&&req.method==='GET'){
   const stage=u.searchParams.get('stage')||'',http=u.searchParams.get('http')||'0',provider=u.searchParams.get('provider')||'0';
   if(!/^[a-z-]{1,32}$/.test(stage)||!/^\d{1,3}$/.test(http)||!/^\d{1,10}$/.test(provider))return response('Invalid diagnostic',400);
   const host=u.searchParams.get('host')||'';
   return response('OAuth belum tersimpan. Tahap: '+stage+'; HTTP: '+http+'; Lark code: '+provider+(/^[a-z0-9.-]+\.larksuite\.com$/.test(host)?'; Redirect host: '+host:'')+'. Buka halaman setup dan masukkan setup key; token sementara yang masih valid akan diverifikasi ulang tanpa login Lark. Jangan bagikan credential.',400);
  }
  if(u.pathname==='/oauth/lark/complete'&&req.method==='GET')return response((await env.LARK_POC_DB.prepare('SELECT id FROM oauth_mailbox WHERE id=1').first())?'Mailbox verified and encrypted OAuth credentials stored. No email sent.':'No authorization stored.');
  return response('Not found',404);
 }catch(e){if(u.pathname==='/oauth/lark/callback'||stage==='pending-retry')return e instanceof OAuthError?oauthFail(e.stage,e.http,e.provider,e.host):oauthFail(stage);return response('Operation failed safely; no credential details exposed. Restart authorization if necessary.',500,{'Set-Cookie':cookie('',0)});}
}};
