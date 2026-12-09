const topics = {
  N01: 'PENDAFTARAN BERHASIL',
  N02: 'PENGINGAT PEMBAYARAN',
  N03: 'VERIFIKASI PEMBAYARAN',
  N04: 'KARTU PENDAFTARAN & VOUCHER',
};
const subjects = {
  N01: 'Pendaftaran FESPANG 2026 berhasil',
  N02: 'Pengingat pembayaran pendaftaran FESPANG 2026',
  N03: 'Pembayaran Anda berhasil diverifikasi',
  N04: 'Kartu Pendaftaran dan Voucher Undian FESPANG 2026',
};
const formatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', day: '2-digit', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
export function formatWib(value) {
  if (!value) return 'Tidak tercatat';
  const raw = String(value);
  const date = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw);
  if (!Number.isFinite(date.getTime())) return 'Tidak tercatat';
  const p = Object.fromEntries(formatter.formatToParts(date).map(x => [x.type,x.value]));
  return p.day + ' ' + p.month + ' ' + p.year + ', ' + p.hour + ':' + p.minute + ':' + p.second + ' WIB';
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
export function notificationTemplate(type, row, { resumeUrl, logoUrl } = {}) {
  if (!topics[type]) throw new Error('Unsupported notification');
  const lines = ['Halo, ' + row.full_name + ',', ''];
  const number = 'Nomor pendaftaran: ' + row.registration_id;
  if (type === 'N01' || type === 'N02') {
    if (!resumeUrl || !/^https:\/\/mbpro-event\.org\/api\/fespang\/v1\/registrations\/resume#/.test(resumeUrl)) throw new Error('Missing safe recovery URL');
    const transfer = JSON.parse(row.transfer_json);
    if (transfer.simulation || !Number.isSafeInteger(transfer.amount) || transfer.amount <= 0 || !transfer.bank || !transfer.account || !transfer.holder) throw new Error('Invalid transfer snapshot');
    lines.push(type === 'N01' ? 'Pendaftaran Anda pada Festival Pangan Lokal Bogor 2026 telah berhasil tercatat.' : 'Pendaftaran Anda telah tercatat, namun hingga saat ini kami belum menerima bukti pembayaran.', '', number, 'Silakan melakukan pembayaran sesuai instruksi berikut:', 'Bank: ' + transfer.bank, 'Nomor rekening: ' + transfer.account, 'Atas nama: ' + transfer.holder, 'Nominal: Rp' + transfer.amount.toLocaleString('id-ID'), '');
    if (type === 'N02') lines.push('Apabila sudah melakukan pembayaran, Anda tidak perlu melakukan pembayaran kembali.', '');
    lines.push('Silakan unggah bukti transfer melalui halaman registrasi Anda, atau klik link berikut :', resumeUrl, '', 'Link bersifat pribadi. Mohon tidak membagikannya kepada orang lain.');
  } else if (type === 'N03') {
    lines.push('Pembayaran pendaftaran Festival Pangan Lokal Bogor 2026 Anda telah berhasil diverifikasi.', '', number, 'Status pembayaran: Lunas', 'Nominal pembayaran: Rp' + Number(row.amount_idr).toLocaleString('id-ID'), 'Waktu submit bukti transfer: ' + formatWib(row.proof_submitted_at), 'Waktu pembayaran diverifikasi: ' + formatWib(row.paid_at), '', 'Kartu pendaftaran dan voucher undian Anda akan dikirim melalui email berikutnya.');
  } else {
    if (!row.voucher_number) throw new Error('Missing voucher');
    lines.push('Kartu pendaftaran dan voucher undian FESPANG 2026 Anda telah tersedia.', '', number, 'Nomor voucher: ' + row.voucher_number, '', 'Kedua dokumen terlampir pada email ini dan dapat diunduh melalui halaman registrasi Anda.', 'Simpan kartu dan voucher untuk digunakan sesuai petunjuk panitia pada hari pelaksanaan kegiatan.');
  }
  lines.push('', 'Terima kasih,', 'PANITIA FESPANG 2026');
  const html = '<div style="font-family:Arial,sans-serif;color:#222;max-width:640px;margin:auto"><div style="background:#174934;color:#fff;padding:18px"><strong>FESPANG 2026</strong><br>Festival Pangan Lokal Bogor</div><div style="padding:18px">' + lines.map(line => line === resumeUrl && resumeUrl ? '<a style="overflow-wrap:anywhere" href="' + escapeHtml(line) + '">' + escapeHtml(line) + '</a>' : escapeHtml(line)).join('<br>') + (logoUrl && /^https:\/\/mbpro-event\.org\//.test(logoUrl) ? '<br><img alt="Logo FESPANG" width="110" src="' + escapeHtml(logoUrl) + '">' : '') + '</div></div>';
  return { from: { email:'info-fespang2026@mbpro-event.org', name:'[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | ' + topics[type] }, to: row.email, subject: subjects[type] + ' — ' + row.registration_id, text: lines.join('\n'), html };
}
