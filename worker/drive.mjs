import { googleAccessToken } from './google-oauth.mjs';

const api = 'https://www.googleapis.com/drive/v3';
const folderMime = 'application/vnd.google-apps.folder';
const validId = /^[\w-]{10,200}$/;

export function attachmentFilename(name, nik) {
  if (!/^\d{16}$/.test(nik)) throw new Error('Invalid NIK');
  const safeName = name.normalize('NFKC').replace(/[^\p{L}\p{N} .-]+/gu, ' ')
    .trim().replace(/\s+/g, '_').slice(0, 90);
  if (!safeName) throw new Error('Missing registration name');
  return `${safeName}_${nik}_KTP.png`;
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
  const name = decodeURIComponent(file.customMetadata?.driveFilename ?? '');
  const validName = job.attachment_type === 'ktp'
    ? /^[\p{L}\p{N}_.-]+_\d{16}_KTP\.png$/u.test(name)
    : name === `${job.registration_id}_${job.attachment_type}.png`;
  if (!validName) {
    throw new Error('Missing document filename');
  }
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

export async function exportDocuments(env, registrationId = null) {
  const cutoff = documentCutoff(env);
  if (uploadWindowClosed(attachmentCutoff(cutoff, 'other'))) return { exported: 0, failed: 0 };
  const folders = driveFolders(env);
  if (!folders) return { exported: 0, failed: 0 };
  const db = env.REGISTRATION_DB;
  const { results: jobs } = await db.prepare(`
    SELECT e.registration_id, e.attachment_type, e.drive_file_id, e.folder_id, r.kind,
      COALESCE(e.object_key, r.document_key) AS document_key
    FROM registration_drive_exports e JOIN registrations r ON r.id = e.registration_id
    WHERE e.exported_at IS NULL AND e.deleted_at IS NULL AND (? IS NULL OR e.registration_id = ?)
      AND (? = 1 OR e.attachment_type != 'ktp') ORDER BY r.seq LIMIT 10
  `).bind(registrationId, registrationId, Number(!uploadWindowClosed(cutoff))).all();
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
      const file = await env.REGISTRATION_DOCUMENTS.get(job.document_key);
      if (!file) throw new Error('Source document unavailable');
      if (uploadWindowClosed(attachmentCutoff(cutoff, job.attachment_type))) continue;
      await createCopy(job, folderId, file, token);
      await db.prepare(`
        UPDATE registration_drive_exports SET exported_at = coalesce(exported_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        WHERE registration_id = ? AND attachment_type = ?
      `).bind(job.registration_id, job.attachment_type).run();
      exported++;
    } catch {
      failed++;
      console.warn('Registration document export pending retry');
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
