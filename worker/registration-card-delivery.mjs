import { activationCutoff } from './notification-engine.mjs';
import { batchVoucherQR } from './tenant-batch-vouchers.mjs';
import { renderRegistrationCard } from './registration-card-art.mjs';
import QRCode from 'qrcode/lib/browser.js';
import { encode } from 'fast-png';

function qrPng(code) {
  const modules = QRCode.create(code, { errorCorrectionLevel: 'M' }).modules;
  const scale = 6;
  const margin = 4;
  const size = (modules.size + margin * 2) * scale;
  const data = new Uint8Array(size * size).fill(255);
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (!modules.get(row, col)) continue;
      for (let y = 0; y < scale; y++) {
        const start = ((row + margin) * scale + y) * size + (col + margin) * scale;
        data.fill(0, start, start + scale);
      }
    }
  }
  return encode({ width: size, height: size, channels: 1, depth: 8, data });
}

export async function archiveAndSendRegistrationCards(env) {
  const db = env.REGISTRATION_DB;
  const recipients = [...new Set((env.REGISTRATION_CARD_STAFF_RECIPIENTS ?? '')
    .split(',').map(email => email.trim().toLowerCase()).filter(Boolean))];
  const canSend = env.REGISTRATION_SEND_CARD_EMAILS === 'true'
    && Boolean(env.REGISTRATION_CARD_MAIL) && recipients.length === 2;
  const cutoff = env.NOTIFICATION_MODE === 'lark-draft' && activationCutoff(env)!==null ? (env.NOTIFICATION_BACKFILL==='all'?0:activationCutoff(env)) : null;
  const { results } = await db.prepare(`
    SELECT c.registration_id,c.event_date,c.card_code,c.voucher_code,COALESCE(CASE WHEN c.voucher_code GLOB 'FSP26-A-*' THEN (SELECT voucher_number FROM tenant_batch_vouchers WHERE registration_id=c.registration_id) WHEN c.voucher_code GLOB 'FSP26-P-*' THEN (SELECT voucher_number FROM participant_batch_vouchers WHERE registration_id=c.registration_id) END,c.voucher_number) AS voucher_number,
           c.card_qr_png,c.voucher_qr_png,c.mail_message_id,r.email,r.kind,r.full_name,r.created_at
    FROM registration_cards c JOIN registrations r ON r.id=c.registration_id
    JOIN registration_payments p ON p.registration_id=c.registration_id AND p.status='paid'
 
    WHERE c.card_qr_png IS NULL OR c.voucher_qr_png IS NULL
      OR (? = 1 AND c.mail_message_id IS NULL AND c.mail_claim_until <= ? AND (? IS NULL OR unixepoch(r.created_at) < ?))
    ORDER BY c.issued_at,c.registration_id LIMIT 1
  `).bind(Number(canSend), Date.now(), cutoff, cutoff).all();

  for (const job of results) {
    try {
      const card = job.card_qr_png ? Uint8Array.from(job.card_qr_png) : qrPng(job.card_code);
      const voucher = job.voucher_qr_png ? Uint8Array.from(job.voucher_qr_png) : qrPng(batchVoucherQR(job.voucher_code));
      if (!job.card_qr_png || !job.voucher_qr_png) {
        await db.prepare('UPDATE registration_cards SET card_qr_png=?,voucher_qr_png=? WHERE registration_id=?')
          .bind(card.buffer, voucher.buffer, job.registration_id).run();
      }
      if (!canSend || job.mail_message_id || (cutoff!==null && Date.parse(job.created_at)/1000>=cutoff)) continue;
      const now = Date.now();
      const lease = now + 10 * 60_000;
      const claim = await db.prepare(`
        UPDATE registration_cards SET mail_claim_until=?
        WHERE registration_id=? AND mail_message_id IS NULL AND mail_claim_until <= ?
      `).bind(lease, job.registration_id, now).run();
      if ((claim.meta?.changes ?? claim.changes) !== 1) continue;
      const cardAttachment = await renderRegistrationCard(env, job);
      const voucherAttachment = await renderRegistrationCard(env, job, true);
      const { messageId } = await env.REGISTRATION_CARD_MAIL.send({
        from: { email: 'info-fespang2026@mbpro-event.org', name: 'Informasi Festival Pangan 2026' },
        to: recipients,
        subject: `Pembayaran terverifikasi — Kartu dan voucher FESPANG 2026 (${job.registration_id})`,
        text: [
          'Pembayaran pendaftaran FESPANG 2026 Anda telah terverifikasi.',
          `Email ditujukan ke pendaftar : ${job.email}`,
          `Nomor pendaftaran: ${job.registration_id}`,
          `Nomor voucher undian: ${job.voucher_number}`,
          'Petugas: teruskan email ini beserta kedua lampiran ke alamat pendaftar yang tercantum di atas.',
        ].join('\n'),
        attachments: [
          { filename: `Kartu-${job.registration_id}.png`, content: cardAttachment.buffer, type: 'image/png', disposition: 'attachment' },
          { filename: `Voucher-${job.voucher_number}.png`, content: voucherAttachment.buffer, type: 'image/png', disposition: 'attachment' },
        ],
      });
      if (!messageId) throw new Error('Card email not acknowledged');
      await db.prepare('UPDATE registration_cards SET mail_message_id=? WHERE registration_id=? AND mail_claim_until=?')
        .bind(messageId, job.registration_id, lease).run();
    } catch {
      console.warn('Registration card archive or email pending retry');
    }
  }
}

