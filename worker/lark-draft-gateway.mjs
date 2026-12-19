import { makeNotificationMime } from './lark-draft-mime.mjs';

// RPC-only adapter. The public HTTP handler must never route to this function.
// The verified mailbox authorizer must reject scopes that include sending mail.
export async function createLarkDraft(env,request,authorize,fetcher=fetch){
  if(env.LARK_DRAFT_GATEWAY_ENABLED!=='true')throw Error('draft-gateway-disabled');
  const raw=makeNotificationMime(request);
  const {jobId}=request;
  const db=env.LARK_POC_DB;
  const previous=await db.prepare('SELECT state,draft_id FROM registration_lark_draft_jobs WHERE job_id=?').bind(jobId).first();
  if(previous){
    if(previous.state==='draft_ready'&&previous.draft_id)return {draftId:previous.draft_id};
    throw Error('draft-requires-review');
  }
  const {t}=await authorize(env);
  const claim=await db.prepare("INSERT OR IGNORE INTO registration_lark_draft_jobs(job_id,state) VALUES(?,'attempting') RETURNING job_id").bind(jobId).first();
  if(!claim)throw Error('draft-requires-review');
  let draftId;
  try{
    const r=await fetcher('https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts',{method:'POST',headers:{Authorization:'Bearer '+t.access_token,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({raw}),redirect:'manual'});
    const j=await r.json();
    if(!r.ok||j?.code!==0||typeof j?.data?.draft?.id!=='string'||!j.data.draft.id||j.data.draft.id.length>256)throw Error('draft-not-acknowledged');
    draftId=j.data.draft.id;
    const result=await db.prepare("UPDATE registration_lark_draft_jobs SET state='draft_ready',draft_id=? WHERE job_id=? AND state='attempting'").bind(draftId,jobId).run();
    if((result.meta?.changes??result.changes)!==1)throw Error('draft-acknowledgment-not-stored');
  }catch{
    await db.prepare("UPDATE registration_lark_draft_jobs SET state='review' WHERE job_id=? AND state='attempting'").bind(jobId).run();
    throw Error('draft-requires-review');
  }
  return {draftId};
}

// Correct only a known, unsent draft in the dedicated mailbox. A missing draft
// is not evidence of sending, and is never replaced by a second draft blindly.
export async function replaceLarkDraft(env,request,authorize,fetcher=fetch){
 if(env.LARK_DRAFT_GATEWAY_ENABLED!=='true'||request?.type!=='N01')throw Error('invalid-replacement');
 const {jobId,draftId}=request,raw=makeNotificationMime(request);
 const row=await env.LARK_POC_DB.prepare('SELECT state,draft_id FROM registration_lark_draft_jobs WHERE job_id=?').bind(jobId).first();
 if(row?.state!=='draft_ready'||row.draft_id!==draftId)throw Error('draft-requires-review');
 const {t}=await authorize(env);
 const url='https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(draftId);
 const headers={Authorization:'Bearer '+t.access_token,'Content-Type':'application/json; charset=utf-8'};
 const before=await fetcher(url+'?format=metadata',{headers,redirect:'manual'});const b=await before.json();
 if(!before.ok||b?.code!==0||b?.data?.draft?.id!==draftId)throw Error('draft-not-confirmed-unsent');
 const response=await fetcher(url,{method:'PUT',headers,body:JSON.stringify({raw}),redirect:'manual'});
 const j=await response.json();if(!response.ok||j?.code!==0)throw Error('replacement-needs-review');
 const after=await fetcher(url,{headers});const confirmed=await after.json();if(!after.ok||confirmed?.code!==0||confirmed?.data?.draft?.id!==draftId)throw Error('replacement-needs-review');
 return {draftId};
}

export function matchSent(messages,expected){
 const result=[];
 for(const m of messages){
  if(m.message_state!==2||!m.message_id||!m.internal_date||!Array.isArray(m.to)||m.to.length!==1)continue;
  const to=m.to[0]?.mail_address?.toLowerCase(),time=Number(m.internal_date);
  if(!Number.isFinite(time)||time<=0)continue;
  for(const e of expected){
   if(to!==e.to.toLowerCase()||time<Date.parse(e.after))continue;
   const smtp=String(m.smtp_message_id??'').replace(/^<|>$/g,'');
   if(smtp==='fespang-'+e.jobId+'@mbpro-event.org'||(m.subject===e.subject&&e.allowSubjectMatch===true)){
    result.push({jobId:e.jobId,sentAt:new Date(time).toISOString(),messageId:m.message_id});break;
   }
  }
 }
 return result;
}
export async function readLarkSent(env,expected,authorize,fetcher=fetch){
 if(!Array.isArray(expected)||expected.length>100||expected.some(e=>! /^[a-f0-9]{32}$/.test(e.jobId)||typeof e.to!=='string'||typeof e.subject!=='string'))throw Error('invalid-read-request');
 const {t}=await authorize(env);const scopes=new Set(String(t.scope).split(/\s+/));
 if(!scopes.has('mail:user_mailbox.message.address:read')||!scopes.has('mail:user_mailbox.message.subject:read'))return {available:false,reason:'metadata-scopes-required',matches:[]};
 const base='https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/messages';
 const headers={Authorization:'Bearer '+t.access_token,'Content-Type':'application/json; charset=utf-8'};
 let token;const matches=[];
 for(let page=0;page<5;page++){
  const q=new URLSearchParams({folder_id:'SENT',page_size:'20'});if(token)q.set('page_token',token);
  const l=await fetcher(base+'?'+q,{headers,redirect:'manual'});const j=await l.json();if(!l.ok||j.code!==0||!Array.isArray(j.data?.items))throw Error('sent-list-unavailable');
  if(j.data.items.length){
   const d=await fetcher(base+'/batch_get',{method:'POST',headers,body:JSON.stringify({format:'metadata',message_ids:j.data.items}),redirect:'manual'});const x=await d.json();if(!d.ok||x.code!==0||!Array.isArray(x.data?.messages))throw Error('sent-metadata-unavailable');
   matches.push(...matchSent(x.data.messages,expected));
  }
  if(!j.data.has_more||!j.data.page_token)break;token=j.data.page_token;
 }
 return {available:true,matches};
}

// Sending is RPC-only, separately enabled, and limited to a verified draft
// already created by this gateway. Never retry an ambiguous provider POST.
const sendScope='mail:user_mailbox.message:send';
export function sendScopes(t){
 const s=new Set(String(t?.scope??'').split(/\s+/));
 return [sendScope,'mail:user_mailbox.message.address:read','mail:user_mailbox.message.subject:read','mail:user_mailbox.message.body:read'].every(x=>s.has(x));
}
export async function sendLarkDraft(env,job,authorize,fetcher=fetch){
 if(env.LARK_AUTO_SEND_ENABLED!=='true')return {state:'unavailable',reason:'send-disabled'};
 const {jobId,draftId,to,subject,type,attachments=[]}=job??{};
 if(!/^[a-f0-9]{32}$/.test(jobId??'')||typeof draftId!=='string'||!draftId||draftId.length>256||
   !/^N0[1-4]$/.test(type??'')||typeof to!=='string'||! /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(to)||typeof subject!=='string'||
   !Array.isArray(attachments)||attachments.length!==(type==='N04'?2:0))throw Error('invalid-send-job');
 const db=env.LARK_POC_DB;
 const existing=await db.prepare('SELECT state,draft_id,message_id,sent_at FROM registration_lark_send_jobs WHERE job_id=?').bind(jobId).first();
 if(existing){if(existing.draft_id!==draftId)throw Error('send identity mismatch');
  return existing.state==='sent'?{state:'sent',messageId:existing.message_id,sentAt:existing.sent_at}:{state:'review',reason:'prior-send-attempt'};
 }
 const known=await db.prepare('SELECT state,draft_id FROM registration_lark_draft_jobs WHERE job_id=?').bind(jobId).first();
 if(known?.state!=='draft_ready'||known.draft_id!==draftId)return {state:'review',reason:'unknown-draft'};
 let t;try{({t}=await authorize(env));}catch{return {state:'unavailable',reason:'authorization-unavailable'};}
 if(!sendScopes(t))return {state:'unavailable',reason:'send-scopes-required'};
 const base='https://open.larksuite.com/open-apis/mail/v1/user_mailboxes/me/drafts/'+encodeURIComponent(draftId);
 const headers={Authorization:'Bearer '+t.access_token,'Content-Type':'application/json; charset=utf-8'};
 let j;
 try{const r=await fetcher(base+'?format=full',{headers,redirect:'manual'});j=await r.json();
 if(!r.ok||j.code!==0)return {state:'review',reason:'draft-not-confirmed'};
 }catch{return {state:'unavailable',reason:'draft-read-unavailable'};}
 const d=j.data?.draft,m=d?.message;
 const files=Array.isArray(m?.attachments)?m.attachments.filter(x=>!x.is_inline):[];
 if(d?.id!==draftId||m?.subject!==subject||!Array.isArray(m?.to)||m.to.length!==1||
    m.to[0]?.mail_address?.toLowerCase()!==to.toLowerCase()||m.cc?.length||m.bcc?.length||
    files.length!==attachments.length||!attachments.every(name=>files.some(x=>x.filename===name)))return {state:'review',reason:'draft-content-mismatch'};
 const claim=await db.prepare("INSERT OR IGNORE INTO registration_lark_send_jobs(job_id,draft_id,state) VALUES(?,?,'attempting') RETURNING job_id").bind(jobId,draftId).first();
 if(!claim)return {state:'review',reason:'concurrent-send-attempt'};
 try{
  const response=await fetcher(base+'/send',{method:'POST',headers,body:'{}',redirect:'manual'});
  const result=await response.json(),data=result.data;
  if(!response.ok||result.code!==0||data?.automation_send_disable_reason||data?.automation_send_disable_reference||
    typeof data?.message_id!=='string'||!data.message_id||data.message_id.length>256)throw Error('send-not-confirmed');
  const sentAt=new Date().toISOString();
  const saved=await db.prepare("UPDATE registration_lark_send_jobs SET state='sent',message_id=?,sent_at=? WHERE job_id=? AND state='attempting'").bind(data.message_id,sentAt,jobId).run();
  if((saved.meta?.changes??saved.changes)!==1)throw Error('send-ack-not-stored');
  return {state:'sent',messageId:data.message_id,sentAt};
 }catch{
  await db.prepare("UPDATE registration_lark_send_jobs SET state='review' WHERE job_id=? AND state='attempting'").bind(jobId).run();
  return {state:'review',reason:'send-unconfirmed'};
 }
}
