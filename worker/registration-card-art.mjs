import { batchVoucherQR } from './tenant-batch-vouchers.mjs';
import { Resvg } from '@cf-wasm/resvg';
import QRCode from 'qrcode/lib/browser.js';

const fontPath = '/assets/fespang-2026/DejaVuSans.ttf';
const watermarkPath = '/assets/fespang-2026/registration-card-watermark.png';
const wib = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta',
});
let font;
let watermark;

function xml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]);
}

function qrPath(code) {
  const matrix = QRCode.create(code, { errorCorrectionLevel: 'M' }).modules;
  const path = [];
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (matrix.get(row, col)) path.push(`M${col + 4} ${row + 4}h1v1h-1z`);
    }
  }
  return { path: path.join(''), size: matrix.size + 8 };
}

export async function renderRegistrationCard(env, record, voucher = false, qrOrigin = undefined) {
  font ??= env.ASSETS.fetch(new Request('https://mbpro-event.org' + fontPath))
    .then(response => {
      if (!response.ok) throw new Error('Card font unavailable');
      return response.arrayBuffer();
    }).catch(error => { font = undefined; throw error; });
  watermark ??= env.ASSETS.fetch(new Request('https://mbpro-event.org' + watermarkPath))
    .then(async response => {
      if (!response.ok) throw new Error('Card watermark unavailable');
      const bytes = new Uint8Array(await response.arrayBuffer());
      return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
    }).catch(error => { watermark = undefined; throw error; });
  const [fontBytes, watermarkBase64] = await Promise.all([font, watermark]);
  const qr = qrPath(voucher ? batchVoucherQR(record.voucher_code, qrOrigin) : record.card_code);
  const category = record.kind === 'tenant' ? 'Tenant UMKM' : 'Peserta Festival';
  const eventDateLabel = record.event_date === '2026-12-20' ? '20 Desember 2026' : '27 Desember 2026';
  const color = voucher ? '#762923' : '#103e2b';
  const lines = [
    ['NAMA PENDAFTAR', record.full_name],
    ['NOMOR PENDAFTARAN', record.registration_id],
    [voucher ? 'NOMOR VOUCHER' : 'WAKTU PENDAFTARAN', voucher ? record.voucher_number : wib.format(new Date(record.created_at)) + ' WIB'],
  ];
  const fields = lines.map(([label, value], i) => {
    const y = 260 + i * 70;
    const size = Math.min(24, Math.floor(800 / Math.max(1, [...String(value)].length)));
    return `<text x="66" y="${y}" fill="#f2d289" font-size="14">${label}</text>
      <text x="66" y="${y + 27}" font-size="${size}">${xml(value)}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <rect width="960" height="540" fill="${color}"/>
    <path d="M0 420 Q230 560 535 490 T960 395 V540 H0Z" fill="#090d09" opacity=".22"/>
    <defs>
      <pattern id="watermark" width="210" height="90" patternUnits="userSpaceOnUse" patternTransform="rotate(-27)">
        <image x="20" y="19" width="170" height="52" href="data:image/png;base64,${watermarkBase64}"/>
      </pattern>
    </defs>
    <rect width="960" height="540" fill="url(#watermark)" opacity=".27"/>
    <rect x="21" y="21" width="918" height="498" rx="20" fill="none" stroke="#e0bd66" stroke-width="2"/>
    <g font-family="DejaVu Sans" fill="#fff9eb">
      <text x="66" y="90" fill="#f2d289" font-size="24">FESPANG 2026</text>
      <text x="64" y="152" font-size="49">${voucher ? 'Voucher Undian' : 'Kartu Pendaftaran'}</text>
      <text x="66" y="196" font-size="22">${category}</text>
      <path d="M66 216H535" stroke="#e0bd66" opacity=".65"/>
      ${fields}
      <text x="66" y="484" fill="#f2d289" font-size="18">${eventDateLabel} · Alun-alun Kab. Bogor</text>
      <rect x="580" y="101" width="300" height="324" rx="15" fill="#fff"/>
      <svg x="593" y="116" width="274" height="274" viewBox="0 0 ${qr.size} ${qr.size}" shape-rendering="crispEdges"><path d="${qr.path}" fill="#111"/></svg>
      <text x="730" y="406" text-anchor="middle" font-size="16" fill="#17362a">${voucher ? 'Validasi di web FESPANG' : 'Tunjukkan kepada panitia'}</text>
    </g>
  </svg>`;
  const renderer = new Resvg(svg, { font: {
    fontBuffers: [new Uint8Array(fontBytes)], defaultFontFamily: 'DejaVu Sans',
  } });
  const rendered = renderer.render();
  try { return Uint8Array.from(rendered.asPng()); }
  finally { rendered.free(); renderer.free(); }
}
