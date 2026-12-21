import { renderRegistrationCard } from './registration-card-art.mjs';
import { googleAccessToken } from './google-oauth.mjs';

const api = 'https://www.googleapis.com/drive/v3';
const folderMime = 'application/vnd.google-apps.folder';
const validId = /^[\w-]{10,200}$/;

const attachmentLabels = { ktp: '01-KTP', payment: '02-BUKTI-PEMBAYARAN', other: '03-DOK-LAIN', card: '04-KARTU-PENDAFTARAN', voucher: '05-VOUCHER' };

export function attachmentFilename(id, name, type) {
  if (!/^FSP-[PT]-(?:\d{5}|[A-F0-9]{32})$/.test(id) || !Object.hasOwn(attachmentLabels, type)) {
    throw new Error('Invalid attachment identity');
  }
  const safeName = name.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '').slice(0, 64) || 'Pendaftar';
  return `${id}__${safeName}__${attachmentLabels[type]}.png`;
}

export function driveFolders(env) {
  const peserta = env.GOOGLE_DRIVE_PESERTA_FOLDER_ID;
  const tenant = env.GOOGLE_DRIVE_TENANT_FOLDER_ID;
  if (!peserta && !tenant) return null;
  if (!validId.test(peserta ?? '') || !validId.test(tenant ?? '') || peserta === tenant) {
    throw new Error('Two distinct Drive folders are required');
  }
  return { peserta, tenant };
}

async function request(url, token, options = {}) {
  return fetch(new Request(url, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
    redirect: 'manual',
    signal: globalThis.AbortSignal?.timeout?.(12000),
  }));
}

async function readJson(url, token) {
  const response = await request(url, token);
  if (!response.ok) throw new Error('Drive request failed');
  return response.json();
}

async function verifyFolder(folderId, token) {
  const folder = await readJson(`${api}/files/${folderId}?supportsAllDrives=true&fields=mimeType,trashed,capabilities(canAddChildren)`, token);
  if (folder.mimeType !== folderMime || folder.trashed || !folder.capabilities?.canAddChildren) {
    throw new Error('Drive destination cannot receive documents');
  }
  let pageToken;
  do {
    const query = new URLSearchParams({ supportsAllDrives: 'true', fields: 'nextPageToken,permissions(type,deleted)' });
    if (pageToken) query.set('pageToken', pageToken);
    const page = await readJson(`${api}/files/${folderId}/permissions?${query}`, token);
    if (!Array.isArray(page.permissions) ||
        page.permissions.some(p => !p.deleted && ['anyone', 'domain'].includes(p.type))) {
      throw new Error('Drive destination must be restricted to named users or groups');
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
}

async function createCopy(job, folderId, file, token) {
  const name = attachmentFilename(job.registration_id, job.full_name, job.attachment_type);
  const boundary = `fespang_${crypto.randomUUID()}`;
  const metadata = { id: job.drive_file_id, name, parents: [folderId], mimeType: 'image/png',
    appProperties: { registrationId: job.registration_id, attachmentType: job.attachment_type } };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: image/png\r\n\r\n`, await file.arrayBuffer(),
    `\r\n--${boundary}--\r\n`,
  ]);
  const response = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true', token, {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  if (response.ok) return;
  if (response.status !== 409) throw new Error('Drive upload failed');
  const existing = await readJson(
    `${api}/files/${job.drive_file_id}?supportsAllDrives=true&fields=parents,appProperties,trashed`, token);
  if (existing.trashed || !existing.parents?.includes(folderId) ||
      existing.appProperties?.registrationId !== job.registration_id ||
      (existing.appProperties?.attachmentType ?? 'ktp') !== job.attachment_type) {
    throw new Error('Drive file identity mismatch');
  }
  // The existing file has been identity-checked. Replace only its rendered PNG
  // bytes after a date reissue, retaining the Drive ID and spreadsheet links.
  if (job.date_reissue && ['card','voucher'].includes(job.attachment_type)) {
    const patch = await request(`https://www.googleapis.com/upload/drive/v3/files/${job.drive_file_id}?uploadType=media&supportsAllDrives=true`, token, {
      method: 'PATCH', headers: { 'Content-Type': 'image/png' }, body: file,
    });
    if (!patch.ok) throw new Error('Drive upload failed');
  }
}

export function documentCutoff(env) {
  const value = env.REGISTRATION_KTP_DELETE_AT;
  if (value === undefined) return null;
  const cutoff = Date.parse(value);
  if (!Number.isFinite(cutoff) || new Date(cutoff).toISOString() !== value) {
    throw new Error('Invalid KTP retention cutoff');
  }
  return cutoff;
}

function uploadWindowClosed(cutoff) {
  // Leave time for an in-flight Google upload to finish before scheduled deletion.
  return cutoff !== null && Date.now() >= cutoff - 120_000;
}

function attachmentCutoff(cutoff, type) {
  return cutoff === null || type === 'ktp' ? cutoff : cutoff + 23 * 86_400_000;
}

export async function exportDocuments(env, registrationId = null, renderedOnly = false) {
  const cutoff = documentCutoff(env);
  if (uploadWindowClosed(attachmentCutoff(cutoff, 'other'))) return { exported: 0, failed: 0 };
  const folders = driveFolders(env);
  if (!folders) return { exported: 0, failed: 0 };
  const db = env.REGISTRATION_DB;
  // Queue issued documents, including cards issued before this feature was deployed.
  if (!renderedOnly && registrationId === null) await db.prepare(`
    INSERT OR IGNORE INTO registration_drive_exports (registration_id, attachment_type, object_key)
    SELECT c.registration_id, types.type, 'fespang-2026/rendered/' || c.registration_id || '/' || types.type || '.png'
    FROM registration_cards c
    JOIN registration_payments p ON p.registration_id = c.registration_id AND p.status = 'paid'
    CROSS JOIN (SELECT 'card' AS type UNION ALL SELECT 'voucher') types
    WHERE (? IS NULL OR c.registration_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM registration_drive_exports e
        WHERE e.registration_id=c.registration_id AND e.attachment_type=types.type
      )
  `).bind(registrationId, registrationId).run();
  const { results: jobs } = await db.prepare(`
    SELECT e.registration_id, e.attachment_type, e.drive_file_id, e.folder_id, r.kind, r.full_name,
      COALESCE(e.object_key, r.document_key) AS document_key,
      EXISTS(SELECT 1 FROM registration_date_reissues d WHERE d.registration_id=e.registration_id) AS date_reissue
    FROM registration_drive_exports e JOIN registrations r ON r.id = e.registration_id
    WHERE e.exported_at IS NULL AND e.deleted_at IS NULL AND r.status <> 'cancelled' AND (? IS NULL OR e.registration_id = ?)
      AND (? = 1 OR e.attachment_type != 'ktp')
      AND (e.attachment_type IN ('card', 'voucher')) = ?
      ORDER BY r.seq,e.attachment_type LIMIT ?
  `).bind(registrationId, registrationId, Number(!uploadWindowClosed(cutoff)), Number(renderedOnly), renderedOnly ? 1 : 10).all();
  if (!jobs.length) return { exported: 0, failed: 0 };
  const token = await googleAccessToken({ ...env, GOOGLE_OAUTH_REFRESH_TOKEN: env.GOOGLE_DRIVE_REFRESH_TOKEN });
  let exported = 0;
  let failed = 0;
  const checked = new Set();
  for (const job of jobs) {
    try {
      const folderId = folders[job.kind];
      if (!checked.has(folderId)) {
        await verifyFolder(folderId, token);
        checked.add(folderId);
      }
      if (!job.drive_file_id) {
        const ids = await readJson(`${api}/files/generateIds?count=1&space=drive`, token);
        const fileId = ids.ids?.[0];
        if (typeof fileId !== 'string' || !validId.test(fileId)) throw new Error('Drive file ID unavailable');
        await db.prepare(`
          UPDATE registration_drive_exports SET drive_file_id = ?, folder_id = ?
          WHERE registration_id = ? AND attachment_type = ? AND drive_file_id IS NULL
        `).bind(fileId, folderId, job.registration_id, job.attachment_type).run();
        Object.assign(job, await db.prepare(`
          SELECT drive_file_id, folder_id FROM registration_drive_exports WHERE registration_id = ? AND attachment_type = ?
        `).bind(job.registration_id, job.attachment_type).first());
      }
      if (job.folder_id !== folderId) throw new Error('Drive destination changed after upload was reserved');
      let file;
      if (['card', 'voucher'].includes(job.attachment_type)) {
        const record = await db.prepare(`
          SELECT c.registration_id,c.event_date,c.card_code,c.voucher_code,
            COALESCE(CASE WHEN c.voucher_code GLOB 'FSP26-A-*' THEN (SELECT voucher_number FROM tenant_batch_vouchers WHERE registration_id=c.registration_id) WHEN c.voucher_code GLOB 'FSP26-P-*' THEN (SELECT voucher_number FROM participant_batch_vouchers WHERE registration_id=c.registration_id) END,c.voucher_number) AS voucher_number,
            r.full_name,r.kind,r.created_at
          FROM registration_cards c JOIN registrations r ON r.id=c.registration_id
          JOIN registration_payments p ON p.registration_id=c.registration_id AND p.status='paid'
 
          WHERE c.registration_id=?
        `).bind(job.registration_id).first();
        if (!record) continue;
        const png = await renderRegistrationCard(env, record, job.attachment_type === 'voucher');
        file = new Blob([png], { type: 'image/png' });
      } else {
        file = await env.REGISTRATION_DOCUMENTS.get(job.document_key);
      }
      if (!file) throw new Error('Source document unavailable');
      if (uploadWindowClosed(attachmentCutoff(cutoff, job.attachment_type))) continue;
      await createCopy(job, folderId, file, token);
      await db.prepare(`
        UPDATE registration_drive_exports SET exported_at = coalesce(exported_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        WHERE registration_id = ? AND attachment_type = ?
      `).bind(job.registration_id, job.attachment_type).run();
      exported++;
    } catch (error) {
      failed++;
      const reason = ['Drive destination must be restricted to named users or groups', 'Drive destination cannot receive documents', 'Drive request failed', 'Drive upload failed', 'Source document unavailable', 'Drive file ID unavailable', 'Drive destination changed after upload was reserved'].includes(error.message) ? error.message : 'other';
      console.warn('Registration document export pending retry', job.attachment_type, reason);
    }
  }
  return { exported, failed };
}

export async function purgeExpiredDocuments(env, now = Date.now()) {
  const cutoff = documentCutoff(env);
  if (cutoff === null || now < cutoff) return { deleted: 0, failed: 0 };

  const db = env.REGISTRATION_DB;
  const { results: jobs } = await db.prepare(`
    SELECT e.registration_id, e.attachment_type, e.drive_file_id, e.folder_id,
      COALESCE(e.object_key, r.document_key) AS document_key
    FROM registration_drive_exports e JOIN registrations r ON r.id = e.registration_id
    WHERE r.event = 'fespang-2026' AND e.deleted_at IS NULL AND (e.attachment_type = 'ktp' OR ? = 1)
    ORDER BY e.cleanup_attempted_at, r.seq LIMIT 10
  `).bind(Number(now >= attachmentCutoff(cutoff, 'other'))).all();
  let deleted = 0;
  let failed = 0;
  let token;
  const checked = new Set();
  for (const job of jobs) {
    const attemptedAt = new Date(now).toISOString();
    await db.prepare(`
      UPDATE registration_drive_exports SET cleanup_attempted_at = ? WHERE registration_id = ? AND attachment_type = ? AND deleted_at IS NULL
    `).bind(attemptedAt, job.registration_id, job.attachment_type).run();
    try {
      await env.REGISTRATION_DOCUMENTS.delete(job.document_key);
      if (job.drive_file_id) {
        if (!validId.test(job.drive_file_id) || !validId.test(job.folder_id ?? '')) {
          throw new Error('Invalid Drive deletion target');
        }
        token ??= await googleAccessToken({ ...env, GOOGLE_OAUTH_REFRESH_TOKEN: env.GOOGLE_DRIVE_REFRESH_TOKEN });
        if (!checked.has(job.folder_id)) {
          const folder = await readJson(`${api}/files/${job.folder_id}?supportsAllDrives=true&fields=mimeType,trashed`, token);
          if (folder.trashed || folder.mimeType !== folderMime) throw new Error('Drive folder unavailable during deletion');
          checked.add(job.folder_id);
        }
        const response = await request(`${api}/files/${job.drive_file_id}?supportsAllDrives=true`, token, { method: 'DELETE' });
        // Also reconciles a client timeout after Google completed deletion.
        if (!response.ok && response.status !== 404) throw new Error('Drive deletion failed');
      }
      await db.prepare(`
        UPDATE registration_drive_exports SET deleted_at = ? WHERE registration_id = ? AND attachment_type = ? AND deleted_at IS NULL
      `).bind(attemptedAt, job.registration_id, job.attachment_type).run();
      deleted++;
    } catch {
      failed++;
      console.warn('KTP cleanup pending retry');
    }
  }
  return { deleted, failed };
}


export async function purgeRejectedProofs(env, now=Date.now()) {
  const cutoff=documentCutoff(env);
  if(cutoff===null||now<attachmentCutoff(cutoff,'payment'))return;
  const db=env.REGISTRATION_DB;
  const {results}=await db.prepare('SELECT * FROM registration_payment_proof_audit WHERE deleted_at IS NULL ORDER BY audit_id LIMIT 10').all();
  let token;
  for(const a of results){
    try {
      if(a.drive_file_id){
        if(!validId.test(a.drive_file_id)||!validId.test(a.folder_id??''))throw Error('invalid archive identity');
        token??=await googleAccessToken({...env,GOOGLE_OAUTH_REFRESH_TOKEN:env.GOOGLE_DRIVE_REFRESH_TOKEN});
        const url=api+'/files/'+a.drive_file_id+'?supportsAllDrives=true';
        const metadata=await request(url+'&fields=parents,appProperties',token);
        if(metadata.status!==404){
          if(!metadata.ok)throw Error('archive metadata unavailable');
          const m=await metadata.json();
          if(!m.parents?.includes(a.folder_id)||m.appProperties?.registrationId!==a.registration_id||m.appProperties?.attachmentType!=='payment')throw Error('archive identity mismatch');
          const deleted=await request(url,token,{method:'DELETE'});
          if(!deleted.ok&&deleted.status!==404)throw Error('archive cleanup pending');
        }
      }
      await env.REGISTRATION_DOCUMENTS.delete(a.proof_key);
      await db.prepare('UPDATE registration_payment_proof_audit SET deleted_at=? WHERE audit_id=?').bind(new Date(now).toISOString(),a.audit_id).run();
    }catch{console.warn('Rejected proof retention cleanup pending');}
  }
}

