const base='https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/messages';
const valid=x=>typeof x==='string'&&/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x);
const normalize=x=>String(x??'').trim().toLowerCase().replace(/^<|>$/g,'');
const states={0:'pending',1:'pending',2:'pending',3:'bounce',4:'delivered',5:'pending',6:'failed'};
export function deliveryStatus(data,to){
 const hits=[];
 const visit=x=>{
  if(!x||typeof x!=='object')return;
  if(Array.isArray(x)){x.forEach(visit);return;}
  const addr=x.mail_address??x.recipient_address??x.recipient_email??x.email??x.address??x.recipient?.mail_address??x.recipient?.email??x.recipient;
  if(valid(addr)&&normalize(addr)===normalize(to)&&Object.hasOwn(states,x.status))hits.push(states[x.status]);
  Object.values(x).forEach(visit);
 };
 visit(data);
 return hits.length&&hits.every(x=>x===hits[0])?hits[0]:null;
}
// DSNs must have both original SMTP identity and exact failed recipient.
// Never infer a bounce from a subject line alone.
export function parseDsn(raw,expected){
 if(typeof raw!=='string'||raw.length>1_000_000||!/^Content-Type:\s*multipart\/report\b[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*/im.test(raw)||!/message\/delivery-status/i.test(raw))return [];
 const ids=[...raw.matchAll(/^(?:Original-Message-ID|Message-ID):\s*<?([^<>\r\n]+)>?/gim)].map(m=>normalize(m[1]));
 const blocks=raw.split(/\r?\n\r?\n/);
 const matches=[];
 for(const b of blocks){
  const addr=b.match(/^Final-Recipient:\s*[^;]+;\s*([^\r\n]+)/im)?.[1];
  const action=b.match(/^Action:\s*(failed|delayed)\s*$/im)?.[1]?.toLowerCase();
  const status=b.match(/^Status:\s*([245]\.\d+\.\d+)\s*$/im)?.[1];
  if(!valid(addr)||!action||!status)continue;
  for(const e of expected)if(normalize(addr)===normalize(e.to)&&ids.includes(normalize(e.smtpId))){
   matches.push({jobId:e.jobId,to:e.to,state:action==='failed'?(status.startsWith('5.1.')?'bounce':'failed'):'pending',source:'dsn',reason:status});
  }
 }
 return matches;
}
function rawText(m){
 const x=m?.raw??m?.raw_message;
 if(typeof x!=='string')return '';
 if(x.includes('\n'))return x;
 try{return new TextDecoder().decode(Uint8Array.from(atob(x.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)));}catch{return '';}
}
export async function readLarkDelivery(env,expected,authorize,fetcher=fetch){
 if(!Array.isArray(expected)||expected.length>20||expected.some(e=>! /^[a-f0-9]{32}$/.test(e.jobId)||!valid(e.to)||typeof e.messageId!=='string'||!e.messageId||e.messageId.length>256))throw Error('invalid delivery query');
 const {t}=await authorize(env),headers={Authorization:'Bearer '+t.access_token,'Content-Type':'application/json'};
 const json=async(url,body)=>{let r=await fetcher(url,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(12000)});const j=await r.json();if(!r.ok||j.code!==0)throw Error('delivery API unavailable');return j.data;};
 const out=[],verified=[];
 const meta=await json(base+'/batch_get',{format:'metadata',message_ids:expected.map(e=>e.messageId)});
 for(const e of expected){
  const m=meta?.messages?.find(m=>m.message_id===e.messageId);
  if(!m||!Array.isArray(m.to)||m.to.length!==1||normalize(m.to[0]?.mail_address)!==normalize(e.to))continue;
  verified.push({...e,smtpId:m.smtp_message_id||'fespang-'+e.jobId+'@mbpro-event.org'});
  try{
   const result=await json(base+'/'+encodeURIComponent(e.messageId)+'/send_status');
   const state=deliveryStatus(result,e.to);
   if(state)out.push({jobId:e.jobId,to:e.to,state,source:'lark-status'});
  }catch{/* No unverified success or failure. */}
 }
 // Scan recent inbox pages for standard delivery reports; ambiguous messages
 // deliberately remain pending instead of applying a bounce to the wrong person.
 let cursor;
 for(let page=0;page<5&&verified.length;page++){
  try{
   const q=new URLSearchParams({folder_id:'INBOX',page_size:'20'});if(cursor)q.set('page_token',cursor);
   const list=await json(base+'?'+q);
   if(list?.items?.length){
    const inbox=await json(base+'/batch_get',{format:'metadata',message_ids:list.items});
    for(const m of inbox?.messages??[]){
     const sender=normalize(m.from?.mail_address??m.sender?.mail_address);
     if(!/^(mailer-daemon|postmaster)@/.test(sender)||!m.message_id)continue;
     try{
      const d=await json(base+'/'+encodeURIComponent(m.message_id)+'?format=raw');
      const raw=rawText(d?.message??d);
      out.push(...parseDsn(raw,verified));
     }catch{/* Keep reading other reports. */}
    }
   }
   if(!list?.has_more||!list.page_token)break;cursor=list.page_token;
  }catch{break;}
 }
 return {verified:verified.map(({jobId,to})=>({jobId,to})),results:out};
}
