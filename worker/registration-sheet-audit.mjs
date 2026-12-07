import { googleAccessToken } from './google-oauth.mjs';
import { paymentStatusTokenHash } from './payments.mjs';
import { sheetRow, sheetTargets } from './sheets.mjs';

const expectedHeaders = {
  peserta: ['Timestamp','Waktu','Nama','Email','WhatsApp','Nama Rekening','Bukti Pembayaran','Status awal','Nomor pendaftaran',
    'Status Pembayaran','Verifikasi Admin','Foto KTP','Foto Dok lain'],
  tenant: ['Timestamp','Nama UMKM / Brand','Nama PIC','Nomor WhatsApp','Kota / Cabang','Kategori UMKM','Produk yang Dijual',
    'Nama Pemilik Rekening','Bukti Pembayaran','Status awal','Email','Jumlah kru','Kebutuhan booth','Daya (watt)',
    'Nomor Pendaftaran','Status Pembayaran','Verifikasi Admin','Foto KTP PIC','Foto Dok lain'],
};
const ids = ['FSP-P-FB845E0D674348A3896C5C1DA419E417','FSP-P-DE78745F394745C289FE4A07FC18C7B7',
  'FSP-T-2A0675156D504663A28C7A28188600B6','FSP-T-611ECD1D21B0434CB639D6F1C0172A50'];

export async function auditRegistrationSheets(request, env) {
  const response = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
  if (Date.now() > 1796609615408 || request.method !== 'GET' ||
      await paymentStatusTokenHash(request.headers.get('X-Fespang-Audit')) !== 'f0946c0faf5bab2135adece505237130d6bf5801edf49381da12b1230b33a221') {
    return response({ error: 'not-found' }, 404);
  }
  try {
    const { results: rows } = await env.REGISTRATION_DB.prepare(`
      SELECT r.*, p.status AS payment_status, 1 AS has_payment,
        MAX(CASE WHEN d.attachment_type='ktp' THEN d.drive_file_id END) AS ktp_file_id,
        MAX(CASE WHEN d.attachment_type='payment' THEN d.drive_file_id END) AS payment_file_id,
        MAX(CASE WHEN d.attachment_type='other' THEN d.drive_file_id END) AS other_file_id
      FROM registrations r JOIN registration_payments p ON p.registration_id=r.id
      JOIN registration_drive_exports d ON d.registration_id=r.id AND d.exported_at IS NOT NULL
      WHERE r.id IN (?, ?, ?, ?) GROUP BY r.id ORDER BY r.seq
    `).bind(...ids).all();
    if (rows.length !== 4) return response({ error: 'test-records-missing' }, 503);
    const token = await googleAccessToken(env);
    const targets = sheetTargets(env.GOOGLE_SHEETS_TARGETS);
    const reports = await Promise.all(Object.entries(expectedHeaders).map(async ([kind, headers]) => {
      const target = targets.find(item => item.kind === kind);
      const subset = rows.filter(row => row.kind === kind);
      const query = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE' });
      const end = kind === 'peserta' ? 'M' : 'S';
      for (const row of [1, ...subset.map(row => row.seq + 1)]) {
        query.append('ranges', `'${target.sheet}'!A${row}:${end}${row}`);
      }
      const result = await fetch(new Request(`https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values:batchGet?${query}`, {
        headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(10000),
      }));
      if (!result.ok) return { tab: target.sheet, error: result.status };
      const { valueRanges } = await result.json();
      const values = index => valueRanges[index]?.values?.[0] ?? [];
      const mismatches = (expected, actual, normalize) => expected.flatMap((value, index) =>
        normalize(value) === normalize(actual[index]) ? [] : [String.fromCharCode(65 + index)]);
      return {
        tab: target.sheet,
        headers: values(0),
        headerMismatches: mismatches(headers, values(0), value => String(value ?? '').trim().toLowerCase()),
        rows: subset.map((row, index) => {
          const expected = sheetRow(row);
          expected.splice(expected.length - 2, 0, ...(row.payment_status === 'paid' ? ['Sudah Bayar','Disetujui'] : ['', '']));
          return { row: row.seq + 1, checked: expected.length,
            mismatches: mismatches(expected, values(index + 1), value => value ?? '') };
        }),
      };
    }));
    return response(reports);
  } catch {
    return response({ error: 'audit-unavailable' }, 503);
  }
}
