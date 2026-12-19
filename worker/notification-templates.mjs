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
const bodyStyle = 'margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.65;color:#252b28;';
const para = value => '<p style="' + bodyStyle + '">' + escapeHtml(value) + '</p>';
const sectionTitle = value => '<h2 style="margin:24px 0 10px;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.4;font-weight:700;color:#174934">' + escapeHtml(value) + '</h2>';
function infoTable(rows) {
  return '<table width="100%" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;table-layout:fixed;border-top:1px solid #d7ded9">' +
    rows.map(([label,value,emphasis]) => '<tr><th scope="row" width="42%" align="left" valign="top" style="padding:12px 12px 12px 0;border-bottom:1px solid #e1e6e2;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#535d57;font-weight:400;text-align:left;vertical-align:top;word-wrap:break-word">' + escapeHtml(label) + '</th><td align="left" valign="top" style="padding:12px 0;border-bottom:1px solid #e1e6e2;font-family:Arial,Helvetica,sans-serif;font-size:' + (emphasis ? '19' : '15') + 'px;line-height:1.5;color:' + (emphasis ? '#174934' : '#252b28') + ';font-weight:' + (emphasis ? '700' : '600') + ';vertical-align:top;word-wrap:break-word;overflow-wrap:anywhere">' + escapeHtml(value) + '</td></tr>').join('') + '</table>';
}
function renderHtml(type,row,{resumeUrl,logoUrl,transfer}) {
  const number = row.registration_id;
  const amount = value => 'Rp' + Number(value).toLocaleString('id-ID');
  let content = para('Halo, ' + row.full_name + ',');
  if (type === 'N01' || type === 'N02') {
    content += para(type === 'N01' ? 'Pendaftaran Anda pada Festival Pangan Lokal Bogor 2026 telah berhasil tercatat.' : 'Pendaftaran Anda telah tercatat, namun hingga saat ini kami belum menerima bukti pembayaran.');
    content += infoTable([['Nomor pendaftaran',number,true],['Status','Bukti pembayaran belum diterima']]);
    content += sectionTitle('Instruksi pembayaran') + para('Silakan melakukan pembayaran sesuai instruksi berikut:') +
      infoTable([['Bank',transfer.bank],['Nomor rekening',transfer.account],['Atas nama',transfer.holder],['Nominal',amount(transfer.amount),true]]);
    if (type === 'N02') content += '<div style="margin:16px 0 0;padding:0 0 0 12px;border-left:3px solid #174934">' + para('Apabila sudah melakukan pembayaran, Anda tidak perlu melakukan pembayaran kembali.') + '</div>';
    content += sectionTitle('Unggah bukti transfer') +
      para('Silakan unggah bukti transfer melalui halaman registrasi Anda, atau klik link berikut :') +
      '<table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 12px"><tr><td style="border:1px solid #174934;border-radius:4px;padding:12px 18px"><a href="' + escapeHtml(resumeUrl) + '" style="display:inline-block;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;line-height:1.4;color:#174934;text-decoration:underline">Buka halaman registrasi</a></td></tr></table>' +
      '<p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#535d57;word-break:break-all;overflow-wrap:anywhere"><a style="color:#174934;text-decoration:underline" href="' + escapeHtml(resumeUrl) + '">' + escapeHtml(resumeUrl) + '</a></p>' +
      '<p style="margin:0;font-size:12px;line-height:1.6;color:#535d57">Link bersifat pribadi. Mohon tidak membagikannya kepada orang lain.</p>';
  } else if (type === 'N03') {
    content += para('Pembayaran pendaftaran Festival Pangan Lokal Bogor 2026 Anda telah berhasil diverifikasi.') +
      infoTable([['Nomor pendaftaran',number,true],['Status pembayaran','Lunas',true],['Nominal pembayaran',amount(row.amount_idr),true]]) +
      sectionTitle('Rincian verifikasi') +
      infoTable([['Waktu submit bukti transfer',formatWib(row.proof_submitted_at)],['Waktu pembayaran diverifikasi',formatWib(row.paid_at)]]) +
      '<div style="margin:22px 0 0">' + para('Kartu pendaftaran dan voucher undian Anda akan dikirim melalui email berikutnya.') + '</div>';
  } else {
    content += para('Kartu pendaftaran dan voucher undian FESPANG 2026 Anda telah tersedia.') +
      infoTable([['Nomor pendaftaran',number,true],['Nomor voucher',row.voucher_number,true]]) +
      sectionTitle('Dokumen terlampir') +
      infoTable([['Kartu pendaftaran','Kartu-' + number + '.png'],['Voucher undian','Voucher-' + row.voucher_number + '.png']]) +
      '<div style="margin:22px 0 0">' + para('Kedua dokumen terlampir pada email ini dan dapat diunduh melalui halaman registrasi Anda.') +
      para('Simpan kartu dan voucher untuk digunakan sesuai petunjuk panitia pada hari pelaksanaan kegiatan.') + '</div>';
  }
  return '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background-color:#ffffff;color:#252b28;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.65">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;background-color:#ffffff"><tr><td align="center" style="padding:24px 16px">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;margin:0 auto;text-align:left"><tr><td style="border-bottom:2px solid #174934;padding:0 0 18px">' +
    '<p style="margin:0 0 8px;font-size:12px;line-height:1.5;letter-spacing:.6px;color:#535d57;font-weight:700">FESTIVAL PANGAN LOKAL BOGOR 2026</p>' +
    '<h1 style="margin:0;font-size:27px;line-height:1.2;color:#174934;font-family:Arial,Helvetica,sans-serif;font-weight:700">' + escapeHtml(titles[type]) + '</h1>' +
    '</td></tr><tr><td style="padding:24px 0 22px">' + content + '</td></tr>' +
    '<tr><td style="padding:20px 0 0;border-top:1px solid #d7ded9"><p style="margin:0 0 4px;font-size:14px;color:#535d57">Terima kasih,</p>' +
    '<p style="margin:0 0 10px;font-size:15px;font-weight:700;color:#252b28">PANITIA FESPANG 2026</p>' +
    '<img src="' + escapeHtml(logoSource(logoUrl)) + '" width="168" height="51" alt="Logo FESPANG 2026" style="display:block;width:168px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none">' +
    '</td></tr></table></td></tr></table></body></html>';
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
  const html = renderHtml(type,row,{resumeUrl,logoUrl,transfer});
  return { from: { email:'info-fespang2026@mbpro-event.org', name:'[NOTIFIKASI] PANITIA FESTIVAL PANGAN 2026 | ' + topics[type] }, to: row.email, subject: subjects[type] + ' — ' + row.registration_id, text: lines.join('\n'), html };
}
