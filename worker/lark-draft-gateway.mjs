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
