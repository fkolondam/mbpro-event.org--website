import { WorkerEntrypoint } from 'cloudflare:workers';
import { createLarkDraft, replaceLarkDraft, readLarkSent, sendLarkDraft, sendScopes } from '../lark-draft-gateway.mjs';
import { templatePreview } from './template-preview.mjs';
import { notificationTemplate } from '../notification-templates.mjs';
const ORIGIN = 'https://fespang-notification-lark.franky-11a.workers.dev';
const REDIRECT = ORIGIN + '/oauth/lark/callback';
const MAILBOX = 'info-fespang@mbpro-event.org';
const SCOPE = 'mail:user_mailbox.message.address:read mail:user_mailbox.message.subject:read mail:user_mailbox.message:modify mail:user_mailbox:readonly mail:user_mailbox.message:readonly mail:user_mailbox.message.body:read mail:user_mailbox.message:send offline_access';
const requiredScopes=SCOPE.split(' ').filter(s=>!['offline_access','mail:user_mailbox.message.address:read','mail:user_mailbox.message.subject:read','mail:user_mailbox.message:send'].includes(s));
const scopeOk=t=>{const scope=new Set(String(t.scope||'').split(/\s+/));return requiredScopes.every(s=>scope.has(s));};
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
 if(!scopeOk(t)){await env.LARK_POC_DB.prepare('DELETE FROM oauth_pending WHERE id=1 AND sealed_tokens=?').bind(row.sealed_tokens).run();throw new OAuthError('scope-mismatch');}
 const actual=await profile(t.access_token);
 if(actual!==MAILBOX){
  await env.LARK_POC_DB.prepare('DELETE FROM oauth_pending WHERE id=1 AND sealed_tokens=?').bind(row.sealed_tokens).run();
  throw new OAuthError('mailbox-mismatch');
 }
 await env.LARK_POC_DB.batch([
  env.LARK_POC_DB.prepare('INSERT INTO oauth_mailbox SELECT 1,?,sealed_tokens,? FROM oauth_pending WHERE id=1 AND sealed_tokens=? AND expires_at>? ON CONFLICT(id) DO UPDATE SET mailbox=excluded.mailbox,sealed_tokens=excluded.sealed_tokens,updated_at=excluded.updated_at').bind(MAILBOX,Date.now(),row.sealed_tokens,Date.now()),
  env.LARK_POC_DB.prepare('DELETE FROM oauth_pending WHERE id=1 AND sealed_tokens=?').bind(row.sealed_tokens)
 ]);
 if(!await env.LARK_POC_DB.prepare('SELECT id FROM oauth_mailbox WHERE id=1 AND sealed_tokens=?').bind(row.sealed_tokens).first())throw new OAuthError('token-persist');
 return go('/oauth/lark/complete',{'Set-Cookie':cookie('',0)});
}
const POC_PNGS = {"Kartu-FSP-UJI-POC.png":"iVBORw0KGgoAAAANSUhEUgAAAUAAAAB4CAIAAAAMrLyJAAAOTElEQVR4nO3de1xUZf4H8O/MMIiAdzTXBROJRBO5hIiolfeMNJlcTVGSlJYSGDXUoXBDzRt5l5T15y3Mu4aZqBQaKggCC3n5ufwoCEGMDAElFZkZ5vfHqePZmcNhNmaJZ/28/xrO85znOc+jn9ecGfF7ZN9WXyMAYJP8j74AAPj9EGAAhiHAAAxDgAEYhgADMAwBBmAYAgzAMKvGGt4YPbklrwMAJBz4+pDocbwDAzCs0XdgTmO5B4CWIX0vjHdgAIYhwAAMQ4ABGIYAAzAMAQZgGAIMwDAEGIBhCDAAwxBgAIYhwAAMQ4ABGIYAAzAMAQZgmGUCHOA7hXtxu6JydmBkVWU1ESUfSRk9YGL1nRquaayXSh2sUc/QhKrUl3OuXUjNVAdr1MGaEf0ncC/OpWTw4wjHNP3RqEl4xLQJ4L9YE/+d8N9S/6h+6Xtx82Pf7ezQiYgufpOtmjEh61zuONUoIrJSKjcmriKi4sKSjxas2flF/LBRg4kowHcKd5yI4hZvsuD1APzXs+Qt9LrYT8YFjuzn4UZEdXWPHj6oe3XSmMy0bKNuzq5PV/50x4LzAjyxLBbgo3uOW7exDpg0lvsxJz1v0LDnnZwdK8p/0mp1wp65GflefgMsNS/Ak8wyt9A6rfbYvuSeLk78kYwzWd8VFKelZFTerrqcc9XH30un1aqDNXqdvrT45u4TWywyL8ATzjLvwHK5POHw+roHdccPnCKiBn1DWUn5jqTNWw+ujV45LzMth377DBy/7+OpoZNOJ6WKjyOTNegbiEiv1ysU8iabIqcvssj1AzDKQgFWKOzsbTUr5iZu3X+jqOxq/nUXN2euyd3nuZyMPGFnH3/Pf14pFB3Hzd0192I+EeWk57m5P9tk072a2tsVlbdKf+S+NgN40ljyW+iu3R3eWThraVScl6+79yAP7qCNTZtOnTveKCrjuzk5OxYVljQ0GORymdEIkTFhaxZv3rvtMBFFLYtosilsQUjMnGUkk83RzLbgQgBYIWvs+cBcLTxUpQT4Y0knEb+JBcAwBBiAYQgwAMMQYACGIcAADEOAARiGAAMwDAEGYBgCDMAwBBiAYQgwAMMQYACGIcAADEOAARiGAAMwDAEGYBgCDMAwBBiAYQgwAMMQYACGIcAADEOAARiGAAMwDAEGYBgCDMAwyzxaZayXin9e0ZARfpNnTjQ9Uni9aNva3TqdTqFQLFoxt1t3B66PTCbT6fThmlA3d1ciSj6SsmHp1kPf7O7UpSMRjfFU9fPos+HTldxQAb5TkrMPEtGXh04nH0lRKBT27e2jloR37e7AX8zJo1+fSvr6wf2HYVFvDRzidb/2/oro9Xer73Xo1P79lfPs2tmZ9mloMMSv3FZw9TsrK4Vm5bweTt2lVyq85lOfpybt/dJKqdRptaoZE16eOJKIThxO+WL/SVu7tm1tbeYvCe8muDzTfeAXJbrYC6mZRxK/IKKredfdvfsRkSpo/ArNWuH2/snxKdM+cYs3ccOazti8P21oRSwTYO7Jg9JHVn+wYdXWD7t2dzj/VcbWuB0frlvE9ykuLFn9wca/H15PRBe/yVbNmJB1LnecahQRKa2Ver3+2+yrnr7u/FC5F/MvpGbG7/vYyspq3/YjcTEbP96+jGuqqbqbcuzMxsTVN0vKYyI+SkxO2PP3Qx4+/SfPnHhwV9LebYfffm+maZ/jB0/a2rXdcmDNhdTMrXE7lm3+oMmVctc8Wz0j+ehX63avsG9n90vtfU3Ykq5PdTEYDGeSz8Xv+7iNjfWl87mrotev27VcYh/4JtHFDhs1eNiowUQU4DuF39K4xZuMtle0T5MzAuta7ha65s7d+notEfmPGBQY9KqwqfezvX68WUFEdXWPHj6oe3XSmMy0bL41JDxo1+a9wv4Hd37+VsR0KysrIpo4NcDapg335FEiuldTGxj0qlwu6/Ynh3s1tUSUdS5nxCsvENHIV17IPJcj2if1y7RxqtFE5PfiwH6ebuYsh7vm/TuOvrPgLft2dkRk384uLCpk3/8cObjz89B5wW1srIlo0As+PZy663SPH3EusQ+ii20+6RmBaZZ8OqG00HnBEUEL/V70GT1+uNegAcKmvKzLz7j1JqKc9LxBw553cnasKP9Jq9UplVZE5O3n8ekn+/MvXeHP+uH7Upc+vbjXtnZtl8fH8EP17O3Ys7cjEaWlZPgP9yWi6js13MNHO3ftXH2nRrRPWUl5xtlLGWez2rW3D48ONWc53DWXFpe59u3NH3y2n8uNolKSyVz7uvAHo5b+y2MWJfZBdLHNJz0jMM0yAdZptepgDfc6akm4k7Oj8Mjb82c+5+n2cuCoISP90lOz4lduGzbKf2b4tF/7GMiune3CjyKJKONM1ncFxWkpGZW3qy7nXPXx9+JGCIkI2rnpM/4vn16n514c2n0s42xWVWXNnpMJwuu5VfrjgR1H+Q+TooR9dFpd9x5dNyauOv9VRlzMJv6Od8fGPVf+8b+Tgl/jblAfr/S3aw6ftkA4psFA9NuDyBtjug9GHYwWK8p0e5szI7CrhT4D11TdvXnjVn+vvuNUowa/NDBkwpyZ4dOM+jToG8pKynckbSainPS8zLQcPsCevu5yhTwv6zL3o2OvHkX/V+Lm7jp55sRXXh+tGjZDOPXDB3Wx81cvWq7u2LkDEXXq0rGqstqhW+eqn6u4L8ZE+wwdOZiIho4cvDb2E36oWep/Gdl0XU+79Cy8XtTfqy/343fXv3d+pmf9I+33BcV9B/QhIoPBsCp6ffSq+RL7YDSF0WLN3PDGmDMjsKuFPgPLZLLYeatuV1QS0b2a2qd6dDXtczX/uoubM/fa3ee5nIw8YWtIRNCu+F8/HI6f/PLOzZ9xHyyT9p6Qyx+vwmAwrNSsmxISyOWHiPxeHHj25HkiOnPyvN8LPqJ9vP08LudeI6LLuddc+jibv643Zr2esGbX/dr7RPRL7f2Etbunzp702rSA7Rv2aOu1RHT25Hnuhfn7YLTYZjJzRmDUf+ozsPAe7znPvm/PfzNqacSH6pVtbKzlcvmi5XNNT8k4k+U9yIN7bWPTplPnjjeKyvhWD5/+SqWSC8Po8cNvFJW99Vq4Q7cuo8cPV1gp+G6nk85kp+fdrbl3/OCptrZtVyV8OOOvk1dErz//9UXun5FE+4REBMXFbPp0y36FQhG1JNz8ZQ4c4vVzReXcN99XWit1Wq1q+nhvPw8iKi8pD31d3bFzh05dOs5d/A7fv0On9k3ug9FiRZlub2M9zZwRGCX7tvqaaIP0c8EBoGVIJxG/iQXAMAQYgGEIMADDEGAAhiHAAAxDgAEYhgADMAwBBmAYAgzAMAQYgGEIMADDEGAAhiHAAAxDgAEYhgADMMwCAb6QmqkO1qiDNSP6T+BenEvJCPCdwrWO9VKpgzVz34wOn7bgdFIqf1bykZTRAyZyVeaIiO9/u6JydmBkVWW18HT1DM3swMiL32Q/PhKsUQdrDu0+JuwTqlJfzrkmHE2oyRmFZ5mOEBezsaHBYHRQ2M1o/DGeqrlvRpv2/PLQ6bDJ8+ZMjVr019ifKyr/3dOF22K0q3wfiaVJ7NUYT1XsvMdlepYvXDPGU0XQulmgIkdjhYt/neC36k11D+vef3eZTVubl14eSib1nzn1j+qXvhc3P/Zdro6k8PSigh/ef3ep/3BfifpbxYUlHy1Ys/OLeNHrNHNGUdp6rZXSSi6XSfRpZkVrc043XbLRrgqJLk1ir5TWyrIfbjboG+QKucFgKC+tUForJdYLrUHL3ULbtLUJiwo5suc4NVL/mYjWxX4yLnBkPw+RGou9+/QSls4R5ez6dOVPd0SbfseMQvmXrnj5SpWJbGZFazNPNyXcVSPSSxPdK9d+zxRcKySi7wuK+cK90Jq16Gfg3n16ld+4RSb1n7nWo3uOW7exDpg0VvTc/EtXwqPflh4/NyPfy088Zr9jRqHs9Dzfod4SHUTH5+pj5V+6wnczrWgtV8jNP10Uv6tCTS5NdK98h3pnp+dx1zNQcr3QSrRcYXci0usarJRWJFb/WafVHtuX3NPFyegUrnqbtl5XcK3Qe5CH/3Bf05LI3BG9Tl9afHP3iS2iU5s/o6gH9x9wD1VqTDMrWpt5uih+V3kSS5PeK58hXkn7TsycMy0v68prUwMkJoVWokUDXHC1sPezvUTrP8vl8oTD6/8WueL4gVMT3hj3+PoEn9kipi8iyRrU+3ccPZ2UOi30L0bzmjmjXCbjPgHq9XqF4vG9SUlR6dMuPYUDRk5ftOmz1dLjc03mVLQ2/3SJXRUeaWwzm9yr9h3ayWVyrgatnb2txKTQSrTcLXTtvV8S1uyaOut10frPcoXCzt5Ws2Ju4tb9wmqyvPYd2/+58YcGcnz8Pf95pdD0uJkzurm75l7MJ6Kc9Dz+2X9ElJmW4//SQOGA92pqb1dU3ir9kft+qJkVrc0/3RS/q8KDTW6mxF75Dnt++/rE5/09G5sRWpX/+Dswd8/GPY9zWugkT1/3Lau3N1b/uWt3h3cWzloaFZdwcB33FSh3OvcX/b0l4SRZEtnJ2bGosKShwaDTasODFnIH3b366vV6c2aMjAlbs3jz3m2HiShq2eMHGt38odzJ2VG4qLAFITFzlpFMNkczm5pd0dr80yV21XTnhUszbeX3yui434sDt29IbOybfGhtUBe6aZlp2YNf8v2jrwKeUKgL3VxIL7RaCDAAwxBgAIYhwAAMQ4ABGIYAAzAMAQZgGAIMwDAEGIBhCDAAwxBgAIYhwAAMQ4ABGIYAAzAMAQZgGAIMwDAEGIBhCDAAwxBgAIY1UdSOq8cDAK0T3oEBGNZoVUoAaP3wDgzAMAQYgGEIMADDEGAAhiHAAAxDgAEYhgADMOz/AWaW5ldjniqhAAAAAElFTkSuQmCC","Voucher-FSP-UJI-POC.png":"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"};
const POC_RECIPIENT='frankiezz1988@gmail.com';
function makeDraft(job,recipient=POC_RECIPIENT){
 if(/^approved-v4-n0[1-4]$/.test(job)){if(recipient!==APPROVED_RECIPIENT)throw Error('recipient mismatch');return makeApprovedDraft(job.slice(-3).toUpperCase());}
 if(job==='alternate-n01')return makePostDkimDraft('N01',recipient,true);
 if(job==='alternate-n04')return makePostDkimDraft('N04',recipient,true);
 if(job==='post-dkim-n01')return makePostDkimDraft('N01');
 if(job==='post-dkim-n04')return makePostDkimDraft('N04');
 if(job==='native-v3'||job==='sender-test-v1')return makeNativeDraft(job==='sender-test-v1');
 const attachments=job==='png';
 const boundary='lark-'+Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>b.toString(16).padStart(2,'0')).join('');
 const topic=attachments?'KARTU DAN VOUCHER':'UJI NOTIFIKASI';
 const lines=['From: "[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | '+topic+'" <'+MAILBOX+'>','To: <'+POC_RECIPIENT+'>','Subject: [POC - JANGAN DIKIRIM] '+(attachments?'Dua attachment PNG':'Uji draft notifikasi'),'Date: '+new Date().toUTCString(),'MIME-Version: 1.0','Message-ID: <fespang-poc-'+job+'@mbpro-event.org>'];
 const body='Uji teknis FESPANG 2026. Data sintetis, bukan pendaftaran asli. Jangan kirim draft ini.\n\nPANITIA FESPANG 2026';
 const b64body=body;
 if(!attachments)lines.push('Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 7bit','',b64body);
 else{
  lines.push('Content-Type: multipart/mixed; boundary='+boundary,'','--'+boundary,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 7bit','',b64body);
  for(const [name,b64] of Object.entries(POC_PNGS))lines.push('--'+boundary,'Content-Type: image/png; name="'+name+'"','Content-Disposition: attachment; filename="'+name+'"','Content-Transfer-Encoding: base64','',b64.match(/.{1,76}/g).join('\n'),'');
  lines.push('--'+boundary+'--');
 }
 // Lark's EML builder requires LF line endings, rather than CRLF.
 const raw=url64(enc.encode(lines.join('\n')+'\n'));
 return raw.padEnd(Math.ceil(raw.length/4)*4,'=');
}
async function repairPocDraft(env,t,job){
 const existing=await env.LARK_POC_DB.prepare("SELECT draft_id FROM poc_draft_jobs WHERE job=? AND state='draft_ready' AND draft_id IS NOT NULL").bind(job).first();
 if(!existing)return;
 const attempt=await env.LARK_POC_DB.prepare('INSERT OR IGNORE INTO poc_draft_repairs2 VALUES(?,?,NULL,NULL,NULL,NULL,NULL,?) RETURNING job').bind(job,'attempting',Date.now()).first();
 if(!attempt)return;
 let state='review',http=0,provider=0,recipientOk=null,attachmentCount=null,expected=null;
 try{
  const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(existing.draft_id),{method:'PUT',headers:{Authorization:'Bearer '+t.access_token,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({raw:makeDraft(job)}),redirect:'manual'});
  http=r.status;let j;try{j=await r.json();}catch{}
  if(Number.isInteger(j?.code))provider=j.code;
  if(r.ok&&j?.code===0&&j?.data?.draft?.id===existing.draft_id){
   const message=j.data.draft.message;
   if(Array.isArray(message?.to))recipientOk=Number(message.to.length===1&&message.to[0]?.mail_address?.toLowerCase()===POC_RECIPIENT);
   if(Array.isArray(message?.attachments)){
    const names=message.attachments.filter(x=>!x.is_inline).map(x=>x.filename);
    attachmentCount=names.length;expected=Number(job==='png'?names.length===2&&Object.keys(POC_PNGS).every(n=>names.includes(n)):names.length===0);
   }
   state='updated';
  }else if(http>=400&&http<500&&j?.code)state='rejected';
 }catch{}
 await env.LARK_POC_DB.prepare('UPDATE poc_draft_repairs2 SET state=?,http=?,provider_code=?,recipient_ok=?,attachment_count=?,expected_attachments=?,updated_at=? WHERE job=?').bind(state,http,provider,recipientOk,attachmentCount,expected,Date.now(),job).run();
}
async function repairPoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!t.access_token||t.expires_at<=Date.now()+60000)return response('Access token expired or near expiry',409);
 const scope=new Set(String(t.scope||'').split(/\s+/));
 if(!scope.has('mail:user_mailbox.message:modify')||scope.has('mail:user_mailbox.message:send'))return response('Unexpected scope',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_draft_repair2_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('POC repair authorization expired or already used',403);
 if(await profile(t.access_token)!==MAILBOX)return response('Mailbox mismatch',403);
 await repairPocDraft(env,t,'png');
 const rows=await env.LARK_POC_DB.prepare('SELECT job,state,http,provider_code,recipient_ok,attachment_count,expected_attachments FROM poc_draft_repairs2 ORDER BY job').all();
 return response(JSON.stringify(rows.results));
}
async function createPocDraft(env,t,job,recipient=POC_RECIPIENT){
 const inserted=await env.LARK_POC_DB.prepare('INSERT OR IGNORE INTO poc_draft_jobs VALUES(?,?,NULL,NULL,NULL,?) RETURNING job').bind(job,'attempting',Date.now()).first();
 if(!inserted)return;
 let state='review',draftId=null,http=0,provider=0;
 try{
  const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts',{method:'POST',headers:{Authorization:'Bearer '+t.access_token,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({raw:makeDraft(job,recipient)}),redirect:'manual'});
  http=r.status;
  let j;try{j=await r.json();}catch{}
  if(Number.isInteger(j?.code))provider=j.code;
  if(r.ok&&j?.code===0&&typeof j?.data?.draft?.id==='string'&&j.data.draft.id.length<=256){state='draft_ready';draftId=j.data.draft.id;}
  else if(http>=400&&http<500&&j?.code)state='rejected';
 }catch{}
 await env.LARK_POC_DB.prepare('UPDATE poc_draft_jobs SET state=?,draft_id=?,http=?,provider_code=?,updated_at=? WHERE job=?').bind(state,draftId,http,provider,Date.now(),job).run();
}
async function runDraftPoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!t.access_token||t.expires_at<=Date.now()+60000)return response('Access token expired or near expiry',409);
 const scope=new Set(String(t.scope||'').split(/\s+/));
 if(!scope.has('mail:user_mailbox.message:modify')||scope.has('mail:user_mailbox.message:send'))return response('Unexpected scope',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_draft_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('POC authorization expired or already used',403);
 if(await profile(t.access_token)!==MAILBOX)return response('Mailbox mismatch',403);
 await createPocDraft(env,t,'plain');
 await createPocDraft(env,t,'png');
 const rows=await env.LARK_POC_DB.prepare('SELECT job,state,http,provider_code FROM poc_draft_jobs ORDER BY job').all();
 return response(JSON.stringify(rows.results));
}
async function inspectPoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_draft_inspect_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('Inspection authorization expired or already used',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!t.access_token||t.expires_at<=Date.now()+60000)return response('Access token expired or near expiry',409);
 const scope=new Set(String(t.scope||'').split(/\s+/));
 if(scope.has('mail:user_mailbox.message:send'))return response('Unexpected scope',403);
 const out={read_scope:scope.has('mail:user_mailbox.message:readonly'),body_scope:scope.has('mail:user_mailbox.message.body:read'),drafts:[]};
 for(const job of ['native-v3']){
  const old=await env.LARK_POC_DB.prepare("SELECT draft_id FROM poc_draft_jobs WHERE job=? AND state='draft_ready'").bind(job).first();
  if(!old?.draft_id)continue;
  const entry={job,http:0,provider_code:0};
  try{
    const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=full',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});
    entry.http=r.status;const j=await r.json();entry.provider_code=Number(j.code)||0;
    if(r.ok&&j.code===0){const m=j.data?.draft?.message;entry.draft_match=j.data?.draft?.id===old.draft_id;entry.recipient=Array.isArray(m?.to)?(m.to.some(a=>a.mail_address?.toLowerCase()===POC_RECIPIENT)?'test-gmail':m.to.some(a=>a.mail_address?.toLowerCase()===MAILBOX)?'self':'other'):'not-returned';entry.attachments=Array.isArray(m?.attachments)?m.attachments.filter(a=>!a.is_inline).length:null;entry.attachment_fields=Array.isArray(m?.attachments)?m.attachments.map(a=>Object.keys(a).sort()):[];const n=m?.head_from?.name;entry.full_from_name=n==='[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | KARTU DAN VOUCHER'?'expected':n==='Informasi FESPANG'?'mailbox-default':typeof n==='string'?(n?'other':'empty'):'not-returned';}
  }catch{}
  try{
   const rr=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=raw',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});
   const jj=await rr.json();entry.raw_http=rr.status;entry.raw_code=Number(jj.code)||0;
   if(rr.ok&&jj.code===0){const d=jj.data?.draft||{};const m=d.message||{};entry.raw_fields={data:Object.keys(jj.data||{}),draft:Object.keys(d),message:Object.keys(m)};const raw=[m.raw,d.raw,jj.data?.raw,m.raw_message,d.raw_message].find(x=>typeof x==='string'&&x.length>0);if(raw){entry.raw_length=raw.length;const start=raw.slice(0,Math.min(65536,raw.length));const bytes=un64(start);const sample=new TextDecoder().decode(bytes);const top=sample.split(/\r?\n\r?\n/,1)[0].replace(/\r?\n[ \t]+/g,' ');const from=top.match(/^From:\s*(.+)$/im)?.[1]||'';entry.raw_from_name=from.includes('[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | KARTU DAN VOUCHER')?'expected':from.includes('Informasi FESPANG')?'mailbox-default':from?'other':'not-returned';entry.raw_from_address_ok=from.includes(MAILBOX);entry.mime={crlf:sample.includes('\r\n'),headers:[],types:[],dispositions:[],encodings:[]};for(const line of sample.split(/\r?\n/)){const match=line.match(/^([A-Za-z][A-Za-z0-9-]{0,80}):\s*(.*)$/);if(!match)continue;const k=match[1].toLowerCase(),v=match[2];if(!entry.mime.headers.includes(k))entry.mime.headers.push(k);if(k==='content-type')entry.mime.types.push(v.split(';')[0].trim());if(k==='content-disposition')entry.mime.dispositions.push(v.split(';')[0].trim());if(k==='content-transfer-encoding')entry.mime.encodings.push(v.trim());if(entry.mime.headers.length>80)break;}}}
  }catch{entry.raw_unavailable=true;}
  out.drafts.push(entry);
 }
 return response(JSON.stringify(out));
}
function makeNativeDraft(sendTest=false){
 const id=Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
 const mixed='fespang-mixed-'+id,alt='fespang-alt-'+id;
 const body=sendTest?'Uji pengiriman internal FESPANG 2026. Data dan dua PNG sintetis, bukan kartu atau voucher pendaftaran asli. Email ini hanya untuk memeriksa nama pengirim serta lampiran di inbox Gmail.':'Uji teknis FESPANG 2026 - format MIME native. Data sintetis, bukan pendaftaran asli. Jangan kirim draft ini.';
 const lines=['From: "[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | KARTU DAN VOUCHER" <'+MAILBOX+'>','To: '+POC_RECIPIENT,'Subject: '+(sendTest?'[UJI KIRIM INTERNAL FESPANG] Verifikasi nama pengirim dan dua PNG':'[POC V3 - JANGAN DIKIRIM] Uji dua PNG native'),'Date: '+new Date().toUTCString(),'Message-ID: <fespang-poc-native-'+id+'@mbpro-event.org>','MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="'+mixed+'"','','--'+mixed,'Content-Type: multipart/alternative; boundary="'+alt+'"','','--'+alt,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 7bit','',body,'','PANITIA FESPANG 2026','','--'+alt,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: quoted-printable','','<html><body><p>'+body+'</p><p><b>PANITIA FESPANG 2026</b></p></body></html>','','--'+alt+'--'];
 for(const [name,b64] of Object.entries(POC_PNGS))lines.push('--'+mixed,'Content-Type: application/octet-stream; name="'+name+'"','Content-Disposition: attachment; filename="'+name+'"','Content-Transfer-Encoding: base64','',b64.match(/.{1,76}/g).join('\r\n'),'');
 lines.push('--'+mixed+'--','');
 const raw=url64(enc.encode(lines.join('\r\n')));
 return raw.padEnd(Math.ceil(raw.length/4)*4,'=');
}
async function nativePoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_native_test_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('Test authorization expired or already used',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!scopeOk(t)||t.expires_at<=Date.now()+60000)return response('Authorization invalid or near expiry',409);
 if(await profile(t.access_token)!==MAILBOX)return response('Mailbox mismatch',403);
 await createPocDraft(env,t,'native-v3');
 const old=await env.LARK_POC_DB.prepare('SELECT state,http,provider_code,draft_id FROM poc_draft_jobs WHERE job=?').bind('native-v3').first();
 const result={state:old?.state,http:old?.http,provider_code:old?.provider_code};
 if(old?.state==='draft_ready'&&old.draft_id){
  try{
   const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=full',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});const j=await r.json();result.read_http=r.status;result.read_code=Number(j.code)||0;
   if(r.ok&&j.code===0){const m=j.data?.draft?.message;result.recipient_ok=Array.isArray(m?.to)&&m.to.length===1&&m.to[0].mail_address?.toLowerCase()===POC_RECIPIENT;const a=Array.isArray(m?.attachments)?m.attachments.filter(x=>!x.is_inline):[];result.attachment_count=a.length;result.expected_attachments=a.length===2&&Object.keys(POC_PNGS).every(n=>a.some(x=>x.filename===n));}
  }catch{result.read_failed=true;}
 }
 return response(JSON.stringify(result));
}
async function senderTestPoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_sender_test_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('Test authorization expired or already used',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!scopeOk(t)||t.expires_at<=Date.now()+60000)return response('Authorization invalid or near expiry',409);
 if(await profile(t.access_token)!==MAILBOX)return response('Mailbox mismatch',403);
 await createPocDraft(env,t,'sender-test-v1');
 const old=await env.LARK_POC_DB.prepare('SELECT state,http,provider_code,draft_id FROM poc_draft_jobs WHERE job=?').bind('sender-test-v1').first();
 const result={state:old?.state,http:old?.http,provider_code:old?.provider_code};
 if(old?.state==='draft_ready'&&old.draft_id){
  try{
   const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=full',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});const j=await r.json();result.read_http=r.status;result.read_code=Number(j.code)||0;
   if(r.ok&&j.code===0){const m=j.data?.draft?.message;result.sender_name_ok=m?.head_from?.name==='[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | KARTU DAN VOUCHER';result.recipient_ok=Array.isArray(m?.to)&&m.to.length===1&&m.to[0].mail_address?.toLowerCase()===POC_RECIPIENT;const a=Array.isArray(m?.attachments)?m.attachments.filter(x=>!x.is_inline):[];result.attachment_count=a.length;result.expected_attachments=a.length===2&&Object.keys(POC_PNGS).every(n=>a.some(x=>x.filename===n));}
  }catch{result.read_failed=true;}
 }
 return response(JSON.stringify(result));
}
const POST_DKIM_FIXTURES={"N01":{"subject":"[UJI INTERNAL PASCA-DKIM] Pendaftaran FESPANG 2026 berhasil — FSP-P-UJI-00001","text":"UJI INTERNAL - Data sintetis. Bukan pendaftaran asli. Jangan transfer dana atau menggunakan dokumen/link ini.\n\nHalo, PESERTA UJI FESPANG,\n\nPendaftaran Anda pada Festival Pangan Indonesia 2026 telah berhasil tercatat.\n\nNomor pendaftaran: FSP-P-UJI-00001\nSilakan melakukan pembayaran sesuai instruksi berikut:\nBank: BCA (SIMULASI)\nNomor rekening: 0000000000 (TIDAK BERLAKU)\nAtas nama: DATA UJI - JANGAN TRANSFER\nNominal: Rp200.000\n\nSilakan unggah bukti transfer melalui halaman registrasi Anda, atau klik link berikut :\nhttps://mbpro-event.org/api/fespang/v1/registrations/resume#UJI-NON-AKTIF\n\nLink bersifat pribadi. Mohon tidak membagikannya kepada orang lain.\n\nTerima kasih,\nPANITIA FESPANG 2026","html":"<p><strong>UJI INTERNAL - Data sintetis. Bukan pendaftaran asli. Jangan transfer dana atau menggunakan dokumen/link ini.</strong></p><div style=\"font-family:Arial,sans-serif;color:#222;max-width:640px;margin:auto\"><div style=\"background:#174934;color:#fff;padding:18px\"><strong>FESPANG 2026</strong><br>Festival Pangan Indonesia</div><div style=\"padding:18px\">Halo, PESERTA UJI FESPANG,<br><br>Pendaftaran Anda pada Festival Pangan Indonesia 2026 telah berhasil tercatat.<br><br>Nomor pendaftaran: FSP-P-UJI-00001<br>Silakan melakukan pembayaran sesuai instruksi berikut:<br>Bank: BCA (SIMULASI)<br>Nomor rekening: 0000000000 (TIDAK BERLAKU)<br>Atas nama: DATA UJI - JANGAN TRANSFER<br>Nominal: Rp200.000<br><br>Silakan unggah bukti transfer melalui halaman registrasi Anda, atau klik link berikut :<br><a style=\"overflow-wrap:anywhere\" href=\"https://mbpro-event.org/api/fespang/v1/registrations/resume#UJI-NON-AKTIF\">https://mbpro-event.org/api/fespang/v1/registrations/resume#UJI-NON-AKTIF</a><br><br>Link bersifat pribadi. Mohon tidak membagikannya kepada orang lain.<br><br>Terima kasih,<br>PANITIA FESPANG 2026</div></div>"},"N04":{"subject":"[UJI INTERNAL PASCA-DKIM] Kartu Pendaftaran dan Voucher Undian FESPANG 2026 — FSP-P-UJI-00001","text":"UJI INTERNAL - Data sintetis. Bukan pendaftaran asli. Jangan transfer dana atau menggunakan dokumen/link ini.\n\nHalo, PESERTA UJI FESPANG,\n\nKartu pendaftaran dan voucher undian FESPANG 2026 Anda telah tersedia.\n\nNomor pendaftaran: FSP-P-UJI-00001\nNomor voucher: FSP-V-UJI-00001\n\nKedua dokumen terlampir pada email ini dan dapat diunduh melalui halaman registrasi Anda.\nSimpan kartu dan voucher untuk digunakan sesuai petunjuk panitia pada hari pelaksanaan kegiatan.\n\nTerima kasih,\nPANITIA FESPANG 2026","html":"<p><strong>UJI INTERNAL - Data sintetis. Bukan pendaftaran asli. Jangan transfer dana atau menggunakan dokumen/link ini.</strong></p><div style=\"font-family:Arial,sans-serif;color:#222;max-width:640px;margin:auto\"><div style=\"background:#174934;color:#fff;padding:18px\"><strong>FESPANG 2026</strong><br>Festival Pangan Indonesia</div><div style=\"padding:18px\">Halo, PESERTA UJI FESPANG,<br><br>Kartu pendaftaran dan voucher undian FESPANG 2026 Anda telah tersedia.<br><br>Nomor pendaftaran: FSP-P-UJI-00001<br>Nomor voucher: FSP-V-UJI-00001<br><br>Kedua dokumen terlampir pada email ini dan dapat diunduh melalui halaman registrasi Anda.<br>Simpan kartu dan voucher untuk digunakan sesuai petunjuk panitia pada hari pelaksanaan kegiatan.<br><br>Terima kasih,<br>PANITIA FESPANG 2026</div></div>"}};
function makePostDkimDraft(type,recipient=POC_RECIPIENT,alternate=false){
 const data=POST_DKIM_FIXTURES[type];if(!data)throw new Error('invalid fixture');
 const id=Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
 const mixed='fespang-mixed-'+id,alt='fespang-alt-'+id;
 const b64=s=>btoa(String.fromCharCode(...enc.encode(s)));
 const fold=s=>s.match(/.{1,76}/g).join('\r\n');
 const lines=['From: "'+(alternate?'Informasi FESPANG':'[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026')+'" <'+MAILBOX+'>','To: '+recipient,'Subject: =?UTF-8?B?'+b64(alternate?data.subject.replace('[UJI INTERNAL PASCA-DKIM]','[UJI INTERNAL ALAMAT ALTERNATIF]'):data.subject)+'?=','Date: '+new Date().toUTCString(),'Message-ID: <fespang-post-dkim-'+id+'@mbpro-event.org>','MIME-Version: 1.0'];
 if(type==='N04')lines.push('Content-Type: multipart/mixed; boundary="'+mixed+'"','','--'+mixed);
 lines.push('Content-Type: multipart/alternative; boundary="'+alt+'"','','--'+alt,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(b64(data.text)),'','--'+alt,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(b64(data.html)),'','--'+alt+'--');
 if(type==='N04'){for(const [name,b64png] of Object.entries(POC_PNGS))lines.push('--'+mixed,'Content-Type: application/octet-stream; name="'+name+'"','Content-Disposition: attachment; filename="'+name+'"','Content-Transfer-Encoding: base64','',fold(b64png),'');lines.push('--'+mixed+'--');}
 const raw=url64(enc.encode(lines.join('\r\n')+'\r\n'));return raw.padEnd(Math.ceil(raw.length/4)*4,'=');
}
async function postDkimPoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_post_dkim_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('Test authorization expired or already used',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!scopeOk(t)||t.expires_at<=Date.now()+60000)return response('Authorization invalid or near expiry',409);
 if(await profile(t.access_token)!==MAILBOX)return response('Mailbox mismatch',403);
 const results=[];
 for(const job of ['post-dkim-n01','post-dkim-n04']){
  await createPocDraft(env,t,job);
  const old=await env.LARK_POC_DB.prepare('SELECT state,http,provider_code,draft_id FROM poc_draft_jobs WHERE job=?').bind(job).first();
  const result={job,state:old?.state,http:old?.http,provider_code:old?.provider_code};
  if(old?.state==='draft_ready'&&old.draft_id){try{
   const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=full',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});const j=await r.json();result.read_http=r.status;result.read_code=Number(j.code)||0;
   if(r.ok&&j.code===0){const m=j.data?.draft?.message;result.sender_name_ok=m?.head_from?.name==='[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026';result.recipient_ok=Array.isArray(m?.to)&&m.to.length===1&&m.to[0].mail_address?.toLowerCase()===POC_RECIPIENT;const a=Array.isArray(m?.attachments)?m.attachments.filter(x=>!x.is_inline):[];result.attachment_count=a.length;result.expected_attachments=job==='post-dkim-n04'?a.length===2&&Object.keys(POC_PNGS).every(n=>a.some(x=>x.filename===n)):a.length===0;}
  }catch{result.read_failed=true;}}
  results.push(result);
 }
 return response(JSON.stringify(results));
}
async function alternatePoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_alternate_test_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING recipient').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('Test authorization expired or already used',403);
 const recipient=String(claim.recipient||'').toLowerCase();if(!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(recipient))return response('Invalid authorized recipient',403);
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();
 if(!row)return response('Mailbox not verified',409);
 const t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!scopeOk(t)||t.expires_at<=Date.now()+60000)return response('Authorization invalid or near expiry',409);
 if(await profile(t.access_token)!==MAILBOX)return response('Mailbox mismatch',403);
 const results=[];
 for(const job of ['alternate-n01','alternate-n04']){
  await createPocDraft(env,t,job,recipient);
  const old=await env.LARK_POC_DB.prepare('SELECT state,http,provider_code,draft_id FROM poc_draft_jobs WHERE job=?').bind(job).first();
  const result={job,state:old?.state,http:old?.http,provider_code:old?.provider_code};
  if(old?.state==='draft_ready'&&old.draft_id){try{
   const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=full',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});const j=await r.json();result.read_http=r.status;result.read_code=Number(j.code)||0;
   if(r.ok&&j.code===0){const m=j.data?.draft?.message;result.sender_name_ok=m?.head_from?.name==='Informasi FESPANG';result.recipient_ok=Array.isArray(m?.to)&&m.to.length===1&&m.to[0].mail_address?.toLowerCase()===recipient;const a=Array.isArray(m?.attachments)?m.attachments.filter(x=>!x.is_inline):[];result.attachment_count=a.length;result.expected_attachments=job==='alternate-n04'?a.length===2&&Object.keys(POC_PNGS).every(n=>a.some(x=>x.filename===n)):a.length===0;}
  }catch{result.read_failed=true;}}
  results.push(result);
 }
 return response(JSON.stringify(results));
}

const APPROVED_RECIPIENT='franky@kolondam.dev';
const APPROVED_TYPES=['N01','N02','N03','N04'];
const APPROVED_LOGO=ORIGIN+'/poc/fespang-notification-logo.png';
const APPROVED_PROD_LOGO='https://mbpro-event.org/assets/fespang-2026/fespang-notification-logo.png';
function approvedLogoBytes(){const data=templatePreview().match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)?.[1];if(!data)throw Error('logo absent');return Uint8Array.from(atob(data),c=>c.charCodeAt(0));}
function makeApprovedDraft(type){
 const row={full_name:'Peserta Uji FESPANG',registration_id:'FSP-P-UJI-00001',voucher_number:'FSP-V-UJI-00001',email:APPROVED_RECIPIENT,transfer_json:JSON.stringify({amount:200000,bank:'BCA',account:'0000000000 (SIMULASI)',holder:'DATA UJI — JANGAN TRANSFER'}),amount_idr:200000,proof_submitted_at:'2026-12-19T01:15:00Z',paid_at:'2026-12-19T01:25:00Z'};
 const m=notificationTemplate(type,row,{resumeUrl:'https://mbpro-event.org/api/fespang/v1/registrations/resume#UJI-NON-AKTIF'});
 const id=Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
 const mixed='fespang-final-mixed-'+id,alt='fespang-final-alt-'+id;
 const b64=s=>btoa(String.fromCharCode(...enc.encode(s)));
 const fold=s=>s.match(/.{1,76}/g).join('\r\n');
 const subject='[UJI REFINED V4 '+type+'] '+m.subject;
 const names=['Kartu-'+row.registration_id+'.png','Voucher-'+row.voucher_number+'.png'];
 const body=m.html.replace(APPROVED_PROD_LOGO,APPROVED_LOGO);
 if(body===m.html)throw Error('logo URL missing');
 const lines=['From: "Informasi FESPANG" <'+MAILBOX+'>','To: '+APPROVED_RECIPIENT,'Subject: =?UTF-8?B?'+b64(subject)+'?=','Date: '+new Date().toUTCString(),'Message-ID: <fespang-approved-'+id+'@mbpro-event.org>','MIME-Version: 1.0'];
 if(type==='N04')lines.push('Content-Type: multipart/mixed; boundary="'+mixed+'"','','--'+mixed);
 lines.push('Content-Type: multipart/alternative; boundary="'+alt+'"','','--'+alt,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(b64('UJI INTERNAL — DATA SINTETIS, JANGAN TRANSFER.\n\n'+m.text)),'','--'+alt,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(b64(body)),'','--'+alt+'--');
 if(type==='N04'){Object.values(POC_PNGS).forEach((png,i)=>lines.push('--'+mixed,'Content-Type: application/octet-stream; name="'+names[i]+'"','Content-Disposition: attachment; filename="'+names[i]+'"','Content-Transfer-Encoding: base64','',fold(png),''));lines.push('--'+mixed+'--');}
 const raw=url64(enc.encode(lines.join('\r\n')+'\r\n'));return raw.padEnd(Math.ceil(raw.length/4)*4,'=');
}
async function approvedAccess(env){
 const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();if(!row)throw new OAuthError('mailbox-not-verified');
 let t=JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens));
 if(!scopeOk(t))throw new OAuthError('scope-mismatch');
 let refreshed=false;
 if(t.expires_at<=Date.now()+60000){
  if(!t.refresh_token||t.refresh_expires_at<=Date.now())throw new OAuthError('refresh-expired');
  let r;try{r=await fetch('https://open.larksuite.com/open-apis/authen/v2/oauth/token',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({grant_type:'refresh_token',client_id:env.LARK_APP_ID,client_secret:env.LARK_APP_SECRET,refresh_token:t.refresh_token}),redirect:'manual'});}catch{throw new OAuthError('refresh-fetch');}
  let j;try{j=await r.json();}catch{throw new OAuthError('refresh-response',r.status);}
  if(!r.ok||Number(j.code)!==0)throw new OAuthError('refresh-rejected',r.status,Number(j.code)||0);
  if(!j.access_token||!j.refresh_token||Number(j.expires_in)<=60||Number(j.refresh_token_expires_in)<=60||!scopeOk(j))throw new OAuthError('refresh-invalid',r.status);
  t={access_token:j.access_token,refresh_token:j.refresh_token,expires_at:Date.now()+1000*Number(j.expires_in),refresh_expires_at:Date.now()+1000*Number(j.refresh_token_expires_in),scope:j.scope};
  const sealed=await seal(env.LARK_TOKEN_KEY,JSON.stringify(t));
  const saved=await env.LARK_POC_DB.prepare('UPDATE oauth_mailbox SET sealed_tokens=?,updated_at=? WHERE id=1 AND mailbox=? AND sealed_tokens=? RETURNING id').bind(sealed,Date.now(),MAILBOX,row.sealed_tokens).first();
  if(!saved)throw new OAuthError('refresh-conflict');refreshed=true;
 }
 if(await profile(t.access_token)!==MAILBOX)throw new OAuthError('mailbox-mismatch');
 return {t,refreshed};
}
async function approvedPoc(req,env){
 if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden',403);
 const body=await req.text();if(body.length>512)return response('Forbidden',403);
 const nonce=new URLSearchParams(body).get('nonce')||'';
 if(!/^[0-9a-f]{64}$/.test(nonce))return response('Forbidden',403);
 const claim=await env.LARK_POC_DB.prepare('UPDATE poc_approved_refined_v4_run SET claimed_at=? WHERE id=1 AND nonce_hash=? AND expires_at>? AND claimed_at IS NULL RETURNING id').bind(Date.now(),url64(await hash(nonce)),Date.now()).first();
 if(!claim)return response('Test authorization expired or already used',403);
 let auth;try{auth=await approvedAccess(env);}catch(e){return response(JSON.stringify({stage:e instanceof OAuthError?e.stage:'authorization',http:e.http||0,provider:e.provider||0,created:0}),409);}
 const {t,refreshed}=auth,results=[];
 for(const type of APPROVED_TYPES){
  const job='approved-v4-'+type.toLowerCase();
  await createPocDraft(env,t,job,APPROVED_RECIPIENT);
  const old=await env.LARK_POC_DB.prepare('SELECT state,http,provider_code,draft_id FROM poc_draft_jobs WHERE job=?').bind(job).first();
  const result={type,state:old?.state,http:old?.http,provider_code:old?.provider_code};
  if(old?.state==='draft_ready'&&old.draft_id){try{
   const r=await fetch('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(old.draft_id)+'?format=full',{headers:{Authorization:'Bearer '+t.access_token},redirect:'manual'});const j=await r.json();result.read_http=r.status;result.read_code=Number(j.code)||0;
   if(r.ok&&Number(j.code)===0){const m=j.data?.draft?.message;result.recipient_ok=Array.isArray(m?.to)&&m.to.length===1&&m.to[0].mail_address?.toLowerCase()===APPROVED_RECIPIENT;const a=Array.isArray(m?.attachments)?m.attachments.filter(x=>!x.is_inline):[];result.attachment_count=a.length;result.expected_attachments=type==='N04'?a.length===2&&['Kartu-FSP-P-UJI-00001.png','Voucher-FSP-V-UJI-00001.png'].every(n=>a.some(x=>x.filename===n)):a.length===0;result.subject_ok=String(m?.subject||'').includes('[UJI REFINED V4 '+type+']');}
  }catch{result.read_failed=true;}}
  results.push(result);
 }
 return response(JSON.stringify({refreshed,results,email_sent:false}));
}

export default{async fetch(req,env){
 const u=new URL(req.url);if(u.origin!==ORIGIN)return response('Not found',404);
 if(u.pathname==='/poc/template-preview'&&req.method==='GET')return new Response(templatePreview(),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'}});
 if(u.pathname==='/poc/fespang-notification-logo.png'&&req.method==='GET')return new Response(approvedLogoBytes(),{headers:{'Content-Type':'image/png','Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'}});
 if(u.pathname==='/health'&&req.method==='GET')return response('FESPANG Lark notification service: '+(configured(env)?'configured':'secrets pending')+'; sending restricted to authenticated internal RPC');
 if(!configured(env))return response('OAuth configuration pending',503);
 let stage='request';
 try{
  if(u.pathname==='/poc/refined-v4'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>Refined V4 FESPANG draft test</title><h1>Uji empat draft Refined V4 FESPANG</h1><p>Empat draft sintetis N01–N04 untuk franky@kolondam.dev. Tidak mengirim email otomatis.</p><form method="post" action="/poc/refined-v4"><label>Kode uji sekali pakai <input name="nonce" type="password" autocomplete="off" required></label><button>Buat empat draft V4</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/refined-v4'&&req.method==='POST')return await approvedPoc(req,env);
  if(u.pathname==='/poc/sender-test'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG sender test</title><h1>Manual-send test draft</h1><p>Creates exactly one dedicated synthetic draft for Gmail; never sends automatically.</p><form method="post" action="/poc/sender-test"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Create sender test draft</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/sender-test'&&req.method==='POST')return await senderTestPoc(req,env);
  if(u.pathname==='/poc/post-dkim'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG post-DKIM validation drafts</title><h1>Post-DKIM synthetic drafts</h1><p>Creates two fixed synthetic drafts only, for manual staff review and sending.</p><form method="post" action="/poc/post-dkim"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Create N01 and N04 drafts</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/post-dkim'&&req.method==='POST')return await postDkimPoc(req,env);
  if(u.pathname==='/poc/alternate'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG alternate recipient</title><h1>Alternate-recipient draft test</h1><p>Creates two synthetic drafts for the authorized test recipient. Never sends.</p><form method="post" action="/poc/alternate"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Create N01 and N04 drafts</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/alternate'&&req.method==='POST')return await alternatePoc(req,env);
  if(u.pathname==='/poc/native'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG native draft POC</title><h1>Native MIME draft test</h1><p>Creates one fixed synthetic draft for the test recipient; preserves existing drafts and never sends.</p><form method="post" action="/poc/native"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Create native test draft</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/native'&&req.method==='POST')return await nativePoc(req,env);
  if(u.pathname==='/poc/inspect'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG POC inspection</title><h1>Inspect synthetic drafts</h1><p>Read-only check of two existing synthetic drafts. No changes or sending.</p><form method="post" action="/poc/inspect"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Inspect synthetic drafts</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/inspect'&&req.method==='POST')return await inspectPoc(req,env);
  if(u.pathname==='/poc/repair'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG synthetic draft repair</title><h1>POC repair existing drafts</h1><p>Updates only the existing synthetic PNG draft; never sends.</p><form method="post" action="/poc/repair"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Repair synthetic PNG draft</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/repair'&&req.method==='POST')return await repairPoc(req,env);
  if(u.pathname==='/poc/drafts'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG synthetic drafts</title><h1>POC draft only</h1><p>Creates two fixed synthetic drafts in the verified FESPANG mailbox; never sends.</p><form method="post" action="/poc/drafts"><label>One-time test code <input name="nonce" type="password" autocomplete="off" required></label><button>Prepare synthetic drafts</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/poc/drafts'&&req.method==='POST')return await runDraftPoc(req,env);
  if(u.pathname==='/oauth/lark/start'&&req.method==='GET')return response('<!doctype html><html lang="id"><meta charset="utf-8"><title>FESPANG Lark OAuth</title><h1>Otorisasi mailbox FESPANG</h1><p>Masukkan setup key yang Anda simpan sendiri. Tidak ada email yang akan dikirim.</p><form method="post" action="/oauth/lark/start"><label>Setup key <input type="password" name="key" required autocomplete="off"></label><button>Mulai otorisasi</button></form></html>',200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin'});
  if(u.pathname==='/oauth/lark/start'&&req.method==='POST'){
   if(req.headers.get('Origin')!==ORIGIN||!req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))return response('Forbidden: invalid form origin or format. Open the authorization page directly.',403);
   const body=await req.text();if(body.length>1024||!await same(new URLSearchParams(body).get('key')||'',env.LARK_SETUP_KEY))return response('Forbidden: setup key not accepted. Reopen the form and verify the setup key.',403);
   // Reauthorization preserves the previous credential until new scopes and mailbox identity are verified.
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
   if(!scopeOk(t))return oauthFail('scope-mismatch');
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
  if(u.pathname==='/oauth/lark/complete'&&req.method==='GET'){const row=await env.LARK_POC_DB.prepare('SELECT sealed_tokens FROM oauth_mailbox WHERE id=1 AND mailbox=?').bind(MAILBOX).first();const ok=row&&scopeOk(JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens)));return response(ok?'Mailbox verified. OAuth credentials stored securely. '+(sendScopes(JSON.parse(await unseal(env.LARK_TOKEN_KEY,row.sealed_tokens)))?'Automatic send permission granted.':'Automatic send permission not granted.')+' No email sent.':'New OAuth authorization not yet stored.',ok?200:409);}
  return response('Not found',404);
 }catch(e){if(u.pathname==='/oauth/lark/callback'||stage==='pending-retry')return e instanceof OAuthError?oauthFail(e.stage,e.http,e.provider,e.host):oauthFail(stage);return response('Operation failed safely; no credential details exposed. Restart authorization if necessary.',500,{'Set-Cookie':cookie('',0)});}
}};


export class FespangDraftService extends WorkerEntrypoint {
 async createDraft(job) { return createLarkDraft(this.env,job,approvedAccess); }
 async replaceDraft(job) { return replaceLarkDraft(this.env,job,approvedAccess); }
 async readSent(jobs) { return readLarkSent(this.env,jobs,approvedAccess); }
 async sendCapability(){try{const {t}=await approvedAccess(this.env);return {available:sendScopes(t),enabled:this.env.LARK_AUTO_SEND_ENABLED==='true'};}catch{return {available:false,enabled:false};}}
 async sendDraft(job) { return sendLarkDraft(this.env,job,approvedAccess); }
}
