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

const defaultLogoUrl = 'https://mbpro-event.org/assets/fespang-2026/fespang-notification-logo.png';
const titles = { N01:'Pendaftaran berhasil', N02:'Pengingat pembayaran', N03:'Pembayaran terverifikasi', N04:'Kartu pendaftaran dan voucher undian' };
function logoSource(value) {
  try { const url = new URL(value || defaultLogoUrl); if (url.origin === 'https://mbpro-event.org' && !url.username && !url.password) return url.href; } catch {}
  return defaultLogoUrl;
}
// Email-client resilient: one column, no layout tables or inherited center alignment.
const bodyStyle = 'margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;color:#252b28;text-align:left;';
const para = value => '<p align="left" style="' + bodyStyle + '">' + escapeHtml(value) + '</p>';
const sectionTitle = value => '<h2 align="left" style="margin:22px 0 10px;font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:1.4;font-weight:700;color:#174934;text-align:left">' + escapeHtml(value) + '</h2>';
function infoRows(rows) {
  return rows.map(([label,value,emphasis]) => '<p align="left" style="margin:0 0 12px;font-family:Arial,Helvetica,sans-serif;line-height:1.45;text-align:left;word-wrap:break-word;overflow-wrap:anywhere">' +
    '<span style="font-size:13px;color:#535d57;font-weight:400">' + escapeHtml(label) + '</span><br>' +
    '<strong style="font-family:Arial,Helvetica,sans-serif;font-size:' + (emphasis ? '18' : '16') + 'px;color:' + (emphasis ? '#174934' : '#252b28') + ';font-weight:700;word-wrap:break-word;overflow-wrap:anywhere">' + escapeHtml(value) + '</strong></p>').join('');
}
function renderHtml(type,row,{resumeUrl,logoUrl,transfer}) {
  const number = row.registration_id;
  const amount = value => 'Rp' + Number(value).toLocaleString('id-ID');
  let content = para('Halo, ' + row.full_name + ',');
  if (type === 'N01' || type === 'N02') {
    content += para(type === 'N01' ? 'Pendaftaran Anda pada Festival Pangan Indonesia 2026 telah berhasil tercatat.' : 'Pendaftaran Anda telah tercatat, namun hingga saat ini kami belum menerima bukti pembayaran.');
    content += infoRows([['Nomor pendaftaran',number,true],['Status','Bukti pembayaran belum diterima']]);
    content += sectionTitle('Instruksi pembayaran') + para('Silakan melakukan pembayaran sesuai instruksi berikut:') +
      infoRows([['Bank',transfer.bank],['Nomor rekening',transfer.account],['Atas nama',transfer.holder],['Nominal',amount(transfer.amount),true]]);
    if (type === 'N02') content += para('Apabila sudah melakukan pembayaran, Anda tidak perlu melakukan pembayaran kembali.');
    content += sectionTitle('Unggah bukti transfer') +
      para('Silakan unggah bukti transfer melalui halaman registrasi Anda, atau klik link berikut :') +
      '<p align="left" style="margin:12px 0 16px;text-align:left;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6"><a href="' + escapeHtml(resumeUrl) + '" style="color:#174934;font-weight:700;text-decoration:underline">Buka halaman registrasi</a></p>' +
      '<p align="left" style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#535d57;text-align:left">Link bersifat pribadi. Mohon tidak membagikannya kepada orang lain.</p>';
  } else if (type === 'N03') {
    content += para('Pembayaran pendaftaran Festival Pangan Indonesia 2026 Anda telah berhasil diverifikasi.') +
      infoRows([['Nomor pendaftaran',number,true],['Status pembayaran','Lunas',true],['Nominal pembayaran',amount(row.amount_idr),true]]) +
      sectionTitle('Rincian verifikasi') +
      infoRows([['Waktu submit bukti transfer',formatWib(row.proof_submitted_at)],['Waktu pembayaran diverifikasi',formatWib(row.paid_at)]]) +
      para('Kartu pendaftaran dan voucher undian Anda akan dikirim melalui email berikutnya.');
  } else {
    content += para('Kartu pendaftaran dan voucher undian FESPANG 2026 Anda telah tersedia.') +
      infoRows([['Nomor pendaftaran',number,true],['Nomor voucher',row.voucher_number,true]]) +
      sectionTitle('Dokumen terlampir') +
      infoRows([['Kartu pendaftaran','Kartu-' + number + '.png'],['Voucher undian','Voucher-' + row.voucher_number + '.png']]) +
      para('Kedua dokumen terlampir pada email ini dan dapat diunduh melalui halaman registrasi Anda.') +
      para('Simpan kartu dan voucher untuk digunakan sesuai petunjuk panitia pada hari pelaksanaan kegiatan.');
  }
  return '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background-color:#ffffff;color:#252b28;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;text-align:left">' +
    '<div align="left" style="max-width:560px;padding:16px;text-align:left;background-color:#ffffff">' +
    '<p align="left" style="margin:0 0 6px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#535d57;font-weight:700;text-align:left">FESTIVAL PANGAN INDONESIA 2026</p>' +
    '<h1 align="left" style="margin:0 0 20px;font-size:23px;line-height:1.3;color:#174934;font-family:Arial,Helvetica,sans-serif;font-weight:700;text-align:left">' + escapeHtml(titles[type]) + '</h1>' +
    content +
    '<p align="left" style="margin:24px 0 10px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#535d57;text-align:left">Terima kasih,<br><strong style="font-size:15px;color:#252b28">PANITIA FESPANG 2026</strong></p>' +
    '<p align="left" style="margin:0;text-align:left"><img src="' + escapeHtml(logoSource(logoUrl)) + '" width="150" height="46" alt="Logo FESPANG 2026" style="width:150px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none"></p>' +
    '</div></body></html>';
}
export function notificationTemplate(type, row, { resumeUrl, logoUrl } = {}) {
  if (!topics[type]) throw new Error('Unsupported notification');
  const lines = ['Halo, ' + row.full_name + ',', ''];
  const number = 'Nomor pendaftaran: ' + row.registration_id;
  let transfer;
  if (type === 'N01' || type === 'N02') {
    if (!resumeUrl || !/^https:\/\/mbpro-event\.org\/api\/fespang\/v1\/registrations\/resume#/.test(resumeUrl)) throw new Error('Missing safe recovery URL');
    transfer = JSON.parse(row.transfer_json);
    if (transfer.simulation || !Number.isSafeInteger(transfer.amount) || transfer.amount <= 0 || !transfer.bank || !transfer.account || !transfer.holder) throw new Error('Invalid transfer snapshot');
    lines.push(type === 'N01' ? 'Pendaftaran Anda pada Festival Pangan Indonesia 2026 telah berhasil tercatat.' : 'Pendaftaran Anda telah tercatat, namun hingga saat ini kami belum menerima bukti pembayaran.', '', number, 'Silakan melakukan pembayaran sesuai instruksi berikut:', 'Bank: ' + transfer.bank, 'Nomor rekening: ' + transfer.account, 'Atas nama: ' + transfer.holder, 'Nominal: Rp' + transfer.amount.toLocaleString('id-ID'), '');
    if (type === 'N02') lines.push('Apabila sudah melakukan pembayaran, Anda tidak perlu melakukan pembayaran kembali.', '');
    lines.push('Silakan unggah bukti transfer melalui halaman registrasi Anda, atau klik link berikut :', resumeUrl, '', 'Link bersifat pribadi. Mohon tidak membagikannya kepada orang lain.');
  } else if (type === 'N03') {
    lines.push('Pembayaran pendaftaran Festival Pangan Indonesia 2026 Anda telah berhasil diverifikasi.', '', number, 'Status pembayaran: Lunas', 'Nominal pembayaran: Rp' + Number(row.amount_idr).toLocaleString('id-ID'), 'Waktu submit bukti transfer: ' + formatWib(row.proof_submitted_at), 'Waktu pembayaran diverifikasi: ' + formatWib(row.paid_at), '', 'Kartu pendaftaran dan voucher undian Anda akan dikirim melalui email berikutnya.');
  } else {
    if (!row.voucher_number) throw new Error('Missing voucher');
    lines.push('Kartu pendaftaran dan voucher undian FESPANG 2026 Anda telah tersedia.', '', number, 'Nomor voucher: ' + row.voucher_number, '', 'Kedua dokumen terlampir pada email ini dan dapat diunduh melalui halaman registrasi Anda.', 'Simpan kartu dan voucher untuk digunakan sesuai petunjuk panitia pada hari pelaksanaan kegiatan.');
  }
  lines.push('', 'Terima kasih,', 'PANITIA FESPANG 2026');
  const html = renderHtml(type,row,{resumeUrl,logoUrl,transfer});
  return { from: { email:'info-fespang2026@mbpro-event.org', name:'[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | ' + topics[type] }, to: row.email, subject: subjects[type] + ' — ' + row.registration_id, text: lines.join('\n'), html };
}
