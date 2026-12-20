import { withSheetMutex } from './sheet-mutex.mjs';
import { googleAccessToken } from './google-oauth.mjs';

const amountHeader = 'Nominal Pendaftaran';
function registrationAmountColumn(header, rows, kind) {
  const existing = header.findIndex(label => String(label).trim().toLowerCase() === amountHeader.toLowerCase());
  const index = existing >= 0 ? existing : rows.reduce(
    (width, row) => Math.max(width, row.length), Math.max(header.length, kind === 'tenant' ? 16 : 13),
  );
  let column = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    column = String.fromCharCode(65 + (number - 1) % 26) + column;
  }
  return { index, column };
}

export function sheetTargets(value) {
  if (!value) return [];
  const targets = JSON.parse(value);
  if (!Array.isArray(targets) || targets.length > 10) throw new Error('Invalid Sheets destinations');
  const unique = new Map();
  for (const { spreadsheetId, sheet, kind = 'peserta' } of targets) {
    if (typeof spreadsheetId !== 'string' || !/^[\w-]{10,150}$/.test(spreadsheetId) ||
        typeof sheet !== 'string' || !/^[\w -]{1,70}$/.test(sheet) || !['peserta', 'tenant'].includes(kind)) {
      throw new Error('Invalid Sheets destination');
    }
    const destination = `${spreadsheetId}:${sheet}`;
    if (unique.has(destination) && unique.get(destination).kind !== kind) {
      throw new Error('A worksheet must receive a single registration lane');
    }
    unique.set(destination, { spreadsheetId, sheet, kind });
  }
  return [...unique.values()];
}

export function sheetRow(registration) {
  const wib = new Date(new Date(registration.created_at).getTime() + 7 * 3_600_000).toISOString();
  const timestamp = wib.replace('Z', '+07:00');
  const time = wib.slice(11, 19);
  const driveLink = id => id ? `https://drive.google.com/file/d/${id}/view` : '';
  const proof = driveLink(registration.payment_file_id);
  const photos = [driveLink(registration.ktp_file_id), driveLink(registration.other_file_id)];
  const details = JSON.parse(registration.payload_json);
  const initialStatus = details.manualImport && registration.payment_status === 'paid' ? 'Terverifikasi'
    : registration.has_payment ? 'Dalam Verifikasi' : 'Menunggu Pembayaran';
  const account = registration.bank_account_holder ?? details.bankAccountHolder ?? '';
  if (registration.kind === 'tenant') {
    return [timestamp, details.businessName, registration.full_name, registration.whatsapp,
      details.region, details.productCategory, details.productDescription, account,
      proof, initialStatus, registration.email, registration.id, ...photos];
  }
  return [timestamp, time, registration.full_name, registration.email,
    registration.whatsapp, account, proof, initialStatus, registration.id, ...photos];
}

async function readRows(target, token) {
  const tenant = target.kind === 'tenant';
  const range = encodeURIComponent(`'${target.sheet}'`);
  const response = await fetch(new Request(
    `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/${range}?valueRenderOption=FORMULA`,
    { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(10000) },
  ));
  if (!response.ok) throw new Error('Unable to read occupied sheet rows');
  const rows = (await response.json()).values ?? [];
  if (tenant && String(rows[0]?.[11] ?? '').trim().toLowerCase() !== 'nomor pendaftaran') {
    throw new Error('TENNANT requires Nomor Pendaftaran in column L');
  }
  const [header = [], ...records] = rows;
  return { header, records };
}

async function reserveRow(db, destination, registration, target, rows) {
  const idIndex = target.kind === 'tenant' ? 11 : 8;
  const findReservation = () => db.prepare(`
    SELECT sheet_row FROM registration_sheet_rows WHERE destination = ? AND registration_seq = ?
  `).bind(destination, registration.seq).first();
  const existingIndex = rows.findIndex(row => row[idIndex] === registration.id);
  let candidate = existingIndex === -1 ? Math.max(2, rows.reduce((last, row, i) => row?.some(value => value !== "" && value != null) ? i + 3 : last, 2)) : existingIndex + 2;
  for (let attempt = 0; attempt < 30; attempt++) {
    const reservation = await findReservation();
    if (reservation) {
      const values = rows[reservation.sheet_row - 2] ?? [];
      if (values[idIndex] !== registration.id && values.some(value => value !== '' && value != null)) {
        throw new Error('Reserved sheet row is occupied by other data');
      }
      return reservation.sheet_row;
    }

    const { results } = await db.prepare('SELECT sheet_row FROM registration_sheet_rows WHERE destination = ?')
      .bind(destination).all();
    const reserved = new Set(results.map(row => row.sheet_row));
    if (existingIndex >= 0 && reserved.has(candidate)) throw new Error('Existing sheet record conflicts with reservation');
    if (existingIndex === -1) {
      candidate = Math.max(candidate, 2, ...Array.from(reserved, value => value + 1));
      while (reserved.has(candidate) || rows[candidate - 2]?.some(value => value !== '' && value != null)) candidate++;
    }

    const saved = await db.prepare(`
      INSERT OR IGNORE INTO registration_sheet_rows (destination, registration_seq, sheet_row) VALUES (?, ?, ?)
    `).bind(destination, registration.seq, candidate).run();
    if ((saved.meta?.changes ?? saved.changes) === 1) return candidate;
  }
  throw new Error('Unable to reserve a sheet row');
}

async function writeCells(target, token, row, first, last, cells) {
  const range = encodeURIComponent(`'${target.sheet}'!${first}${row}:${last}${row}`);
  const response = await fetch(new Request(
    `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values/${range}?valueInputOption=RAW`,
    {
      method: 'PUT',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [cells] }),
    },
  ));
  if (!response.ok) {
    console.warn('Sheets write failed', response.status);
    throw new Error('Sheets write failed');
  }
}

async function saveRow(target, registration, token, row, currentCells, amountColumn) {
  const tenant = target.kind === 'tenant';
  const columns = tenant ? ['A', 'N', 'O', 'P'] : ['A', 'K', 'L', 'M'];
  const values = sheetRow(registration);
  const reviewIndex=tenant?12:9;
  if(registration.payment_status==='paid' && currentCells[reviewIndex]==='Sudah Bayar' && currentCells[reviewIndex+1]==='Disetujui') values[tenant?9:7]='Terverifikasi';
  const write = (first, last, cells) => writeCells(target, token, row, first, last, cells);
  if (registration.already_written) {
    await write(tenant ? 'H' : 'F', tenant ? 'J' : 'H', values.slice(tenant ? 7 : 5, tenant ? 10 : 8));
  } else {
    const firstReviewColumn = tenant ? 12 : 9;
    // Sheets skips null cells, preserving any existing review or formula.
    const defaults = [firstReviewColumn, firstReviewColumn + 1].map(index =>
      currentCells[index] == null || currentCells[index] === ''
        ? (JSON.parse(registration.payload_json).manualImport && registration.payment_status === 'paid'
          ? (index === firstReviewColumn ? 'Sudah Bayar' : 'Disetujui') : 'Belum dicek') : null);
    await write(columns[0], columns[1], [...values.slice(0, -2), ...defaults]);
    if (registration.has_payment || registration.ktp_file_id || registration.other_file_id) {
      await write(columns[2], columns[3], values.slice(-2));
    }
  }
  if (amountColumn) await write(amountColumn, amountColumn, [registration.amount_idr]);
}

export function exportRegistrations(env, registrationId, reconcile = true) {
  return withSheetMutex(env,()=>exportRegistrationsUnlocked(env,registrationId,reconcile),{exported:0,failed:0});
}
async function exportRegistrationsUnlocked(env, registrationId, reconcile = true) {
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  if (!targets.length) return { exported: 0, failed: 0 };
  let token;
  let exported = 0;
  let failed = 0;
  const recalculate = new Set();
  for (const target of targets) {
    const destination = `${target.spreadsheetId}:${target.sheet}`;
    const { results } = await env.REGISTRATION_DB.prepare(`
      SELECT r.seq, r.id, r.created_at, r.full_name, r.email, r.whatsapp, r.status, r.kind, r.payload_json, p.registration_id IS NOT NULL AS has_payment,
        ss.registration_id IS NOT NULL AS has_session,p.bank_account_holder,p.status AS payment_status,
        CASE WHEN json_extract(ss.transfer_json, '$.simulation') IS NOT 1
          THEN COALESCE(json_extract(ss.transfer_json, '$.amount'), p.amount_idr)
        END AS amount_idr,
        ktp.drive_file_id AS ktp_file_id, proof.drive_file_id AS payment_file_id, other.drive_file_id AS other_file_id
      FROM registrations r LEFT JOIN registration_payments p ON p.registration_id = r.id
      LEFT JOIN registration_sessions ss ON ss.registration_id = r.id
      LEFT JOIN registration_drive_exports ktp ON ktp.registration_id = r.id AND ktp.attachment_type = 'ktp'
        AND ktp.exported_at IS NOT NULL AND ktp.deleted_at IS NULL
      LEFT JOIN registration_drive_exports proof ON proof.registration_id = r.id AND proof.attachment_type = 'payment'
        AND proof.exported_at IS NOT NULL AND proof.deleted_at IS NULL
      LEFT JOIN registration_drive_exports other ON other.registration_id = r.id AND other.attachment_type = 'other'
        AND other.exported_at IS NOT NULL AND other.deleted_at IS NULL
      LEFT JOIN registration_sheet_exports e
        ON r.seq = e.registration_seq AND e.destination = ?
      WHERE r.kind = ? AND r.status <> 'cancelled'
        AND (json_extract(r.payload_json, '$.sessionOwnerHash') IS NULL OR ss.registration_id IS NOT NULL)
        AND (COALESCE(json_extract(r.payload_json, '$.manualImport'), 0) = 0 OR p.status = 'paid')
        AND (e.registration_seq IS NULL OR (p.registration_id IS NOT NULL AND e.payment_exported = 0)) AND (? IS NULL OR r.id = ?)
        AND (p.registration_id IS NOT NULL OR ? = 0 OR ktp.drive_file_id IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM registration_drive_exports pending_ktp
          WHERE pending_ktp.registration_id = r.id AND pending_ktp.attachment_type = 'ktp'
            AND pending_ktp.deleted_at IS NULL
        ))
        AND (p.registration_id IS NULL OR (
          (ktp.drive_file_id IS NOT NULL OR ((json_extract(r.payload_json, '$.manualImport') = 1 OR json_extract(r.payload_json, '$.optionalIdentityDocuments') = 1) AND NOT EXISTS (
            SELECT 1 FROM registration_drive_exports pending_ktp WHERE pending_ktp.registration_id=r.id
              AND pending_ktp.attachment_type='ktp' AND pending_ktp.deleted_at IS NULL
          ))) AND proof.drive_file_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM registration_drive_exports pending
            WHERE pending.registration_id = r.id AND pending.attachment_type = 'other'
              AND pending.exported_at IS NULL
          )
        ))
      ORDER BY r.seq LIMIT 20
    `).bind(destination, target.kind, registrationId ?? null, registrationId ?? null,
      Number(Boolean(env.GOOGLE_DRIVE_REFRESH_TOKEN))).all();
    if (!results.length) continue;
    token ??= await googleAccessToken(env);
    let sheet;
    for (const registration of results) {
      try {
        sheet ??= await readRows(target, token);
        const rows = sheet.records;
        let amountColumn;
        if (Number.isSafeInteger(registration.amount_idr) && registration.amount_idr > 0) {
          const { index, column } = registrationAmountColumn(sheet.header, rows, target.kind);
          if (!sheet.header[index]) {
            await writeCells(target, token, 1, column, column, [amountHeader]);
            sheet.header[index] = amountHeader;
          }
          amountColumn = column;
        }
        const row = await reserveRow(env.REGISTRATION_DB, destination, registration, target, rows);
        const lease = Date.now() + 60_000;
        const db = env.REGISTRATION_DB;
        const claim = await db.prepare(`
          UPDATE registration_sheet_rows SET export_lease_until = ?
          WHERE destination = ? AND registration_seq = ? AND export_lease_until < ?
        `).bind(lease, destination, registration.seq, Date.now()).run();
        if ((claim.meta?.changes ?? claim.changes) !== 1) continue;
        try {
          const latest = await db.prepare(`
            SELECT payment_exported FROM registration_sheet_exports WHERE registration_seq = ? AND destination = ?
          `).bind(registration.seq, destination).first();
          if (latest && (!registration.has_payment || latest.payment_exported)) continue;
          await saveRow(target, { ...registration, already_written: Boolean(latest) }, token, row, rows[row - 2] ?? [], amountColumn);
          const idIndex = target.kind === 'tenant' ? 11 : 8;
          rows[row - 2] ??= [];
          rows[row - 2][idIndex] = registration.id;
          await db.prepare(`
            INSERT INTO registration_sheet_exports (registration_seq, destination, payment_exported) VALUES (?, ?, ?)
            ON CONFLICT(registration_seq,destination) DO UPDATE SET payment_exported = MAX(payment_exported,excluded.payment_exported)
          `).bind(registration.seq, destination, registration.has_payment).run();
          exported++;
        } finally {
          await db.prepare(`
            UPDATE registration_sheet_rows SET export_lease_until = 0
            WHERE destination = ? AND registration_seq = ? AND export_lease_until = ?
          `).bind(destination, registration.seq, lease).run();
        }
        if (reconcile && registration.has_session && !registration.has_payment) recalculate.add(registration.id);
      } catch {
        failed++;
        console.warn('Registration export failed for a configured destination');
        break;
      }
    }
  }
  for (const id of recalculate) {
    const pending = await exportRegistrationsUnlocked(env, id, false);
    exported += pending.exported;
    failed += pending.failed;
  }
  return { exported, failed };
}

// A separate export pass updates completed rows without rewriting review cells.
export function exportRenderedCardLinks(env) { return withSheetMutex(env,()=>exportRenderedCardLinksUnlocked(env)); }
async function exportRenderedCardLinksUnlocked(env) {
  const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
  if (!targets.length) return;
  const token = await googleAccessToken(env);
  const db = env.REGISTRATION_DB;
  for (const target of targets) {
    const destination = `${target.spreadsheetId}:${target.sheet}`;
    const { header, records } = await readRows(target, token);
    await normalizeInitialStatusCells(db, destination, target, token, header, records);
    const columnName = index => {
      let column = '';
      for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
        column = String.fromCharCode(65 + (number - 1) % 26) + column;
      }
      return column;
    };
    // Reserve the fee header first so documents always follow the existing data.
    for (const label of [amountHeader, 'Rendered Kartu Pendaftaran', 'Rendered Voucher']) {
      if (header.some(value => String(value).trim().toLowerCase() === label.toLowerCase())) continue;
      const index = records.reduce((width, row) => Math.max(width, row.length), Math.max(header.length, target.kind === 'tenant' ? 16 : 13));
      const column = columnName(index);
      await writeCells(target, token, 1, column, column, [label]);
      header[index] = label;
    }
    const columns = ['Rendered Kartu Pendaftaran', 'Rendered Voucher'].map(label =>
      columnName(header.findIndex(value => String(value).trim().toLowerCase() === label.toLowerCase())));
    const { results } = await db.prepare(`
      SELECT r.id, r.seq, s.sheet_row, card.drive_file_id AS card_id, voucher.drive_file_id AS voucher_id
      FROM registrations r
      JOIN registration_payments p ON p.registration_id=r.id AND p.status='paid'
      JOIN registration_sheet_exports e ON e.registration_seq=r.seq AND e.destination=? AND e.cards_exported=0
      JOIN registration_sheet_rows s ON s.registration_seq=r.seq AND s.destination=e.destination
      JOIN registration_drive_exports card ON card.registration_id=r.id AND card.attachment_type='card'
        AND card.exported_at IS NOT NULL AND card.deleted_at IS NULL
      JOIN registration_drive_exports voucher ON voucher.registration_id=r.id AND voucher.attachment_type='voucher'
        AND voucher.exported_at IS NOT NULL AND voucher.deleted_at IS NULL
      WHERE r.kind=? ORDER BY r.seq LIMIT 20
    `).bind(destination, target.kind).all();
    const idIndex = target.kind === 'tenant' ? 11 : 8;
    for (const record of results) {
      if (records[record.sheet_row - 2]?.[idIndex] !== record.id) {
        console.warn('Card export row identity mismatch');
        continue;
      }
      for (const [index, fileId] of [record.card_id, record.voucher_id].entries()) {
        await writeCells(target, token, record.sheet_row, columns[index], columns[index],
          [`https://drive.google.com/file/d/${fileId}/view`]);
      }
      await db.prepare('UPDATE registration_sheet_exports SET cards_exported=1 WHERE registration_seq=? AND destination=?')
        .bind(record.seq, destination).run();
    }
  }
}


const legacyInitialStatuses = new Map([["Menunggu pembayaran","Menunggu Pembayaran"],["Pembayaran menunggu verifikasi","Dalam Verifikasi"],["Pembayaran terverifikasi","Terverifikasi"]]);

async function normalizeInitialStatusCells(db, destination, target, token, header, records) {
  const tenant = target.kind === 'tenant';
  const index = tenant ? 9 : 7;
  const idIndex = tenant ? 11 : 8;
  if (String(header[index] ?? '').trim().toLowerCase() !== 'status awal' ||
      String(header[idIndex] ?? '').trim().toLowerCase() !== 'nomor pendaftaran') return;
  if (!records.some(row => legacyInitialStatuses.has(row[index]))) return;
  const { results } = await db.prepare(`
    SELECT r.id, s.sheet_row FROM registration_sheet_rows s
    JOIN registrations r ON r.seq=s.registration_seq
    WHERE s.destination=? AND r.kind=? AND r.status<>'cancelled'
    ORDER BY s.sheet_row
  `).bind(destination, target.kind).all();
  const column = tenant ? 'J' : 'H';
  const data = [];
  for (const { id, sheet_row: row } of results) {
    const cells = records[row-2];
    if (cells?.[idIndex] !== id) continue;
    const value = legacyInitialStatuses.get(cells[index]);
    if (value) data.push({ range: `'${target.sheet}'!${column}${row}`, values: [[value]] });
    if (data.length === 100) break;
  }
  if (!data.length) return;
  const response = await fetch(new Request(
    `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values:batchUpdate`,
    { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'RAW', data }) },
  ));
  if (!response.ok) console.warn('Initial status normalization pending retry', response.status);
}
