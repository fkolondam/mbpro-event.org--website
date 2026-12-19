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
