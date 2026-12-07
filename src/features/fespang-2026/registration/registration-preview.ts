import { electricityOptions } from '../../../../worker/registration-reference.mjs';
import { maxRegistrationFileBytes } from '../../../../worker/registration-limits.mjs';
import { sampleKtp } from '../../../../worker/registration-fixture.mjs';
import { loadTurnstile } from './turnstile-preview';

const currency = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });

function imageBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function initializeRegistrationPreview() {
  const root = document.querySelector<HTMLElement>('[data-registration-preview]');
  if (!root) return;
  const kind = root.dataset.registrationPreview!;
  const paymentStorageKey = `fespang-2026-payment-status:${kind}`;
  try {
    const config = await fetch('/api/fespang/v1/registration-preview/config');
    if (!config.ok) return;
    const { sitekey, registration, live, transfers, notice, noticeVersion } = await config.json();
    if (registration !== true) return;
    root.append(root.querySelector('template')!.content.cloneNode(true));
    root.hidden = false;
    const form = root.querySelector('form')!;
    const status = form.querySelector<HTMLElement>('[data-registration-status]')!;
    const challengeStatus = form.querySelector<HTMLElement>('[data-challenge-status]')!;
    const receipt = root.querySelector<HTMLElement>('[data-receipt]')!;
    const receiptStatus = receipt.querySelector<HTMLElement>('[data-receipt-status]')!;
    const proofInput = form.querySelector<HTMLInputElement>('input[name=paymentProof]');
    const statusToken = live && proofInput
      ? Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
      : '';
    if (live && proofInput) {
      const transfer = transfers[kind];
      let previous: string | null = null;
      try { previous = localStorage.getItem(paymentStorageKey); } catch { /* Storage can be disabled. */ }
      if (previous) {
        const saved = await fetch('/api/fespang/v1/registrations/payment-status', {
          headers: { Authorization: `Bearer ${previous}` },
        }).catch(() => null);
        if (saved?.ok) {
          const payment = await saved.json();
          receipt.querySelector('[data-number]')!.textContent = payment.registrationNumber;
          receiptStatus.textContent = payment.status === 'paid' ? 'Pembayaran terverifikasi (Paid).' : 'Menunggu verifikasi pembayaran.';
          receipt.querySelector<HTMLElement>('.registration-payment')?.setAttribute('hidden', '');
          form.hidden = true;
          receipt.hidden = false;
          return;
        }
      }
      form.querySelector<HTMLElement>('[data-transfer]')!.hidden = false;
      form.querySelector('[data-transfer-details]')!.textContent =
        `Transfer ${currency.format(transfer.amount)} ke ${transfer.bank} ${transfer.account} atas nama ${transfer.holder}.`;
      proofInput.required = true;
      const accountHolder = form.querySelector<HTMLElement>('[data-account-holder]');
      if (accountHolder) {
        accountHolder.hidden = false;
        accountHolder.querySelector('input')!.required = true;
      }
    }
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const documentInput = form.querySelector<HTMLInputElement>('input[name=document]')!;
    const nik = form.querySelector<HTMLInputElement>('input[name=nik]')!;
    const sample = Uint8Array.from(atob(sampleKtp), c => c.charCodeAt(0));
    if (!live) nik.value = '0000000000' + String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    let idempotencyKey = crypto.randomUUID();
    nik.addEventListener('change', () => { idempotencyKey = crypto.randomUUID(); });
    if (live) {
      root.querySelector('.preview-note')?.remove();
      root.parentElement?.querySelector('.status-notice')?.remove();
      form.querySelector('[data-fixture]')!.remove();
      form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[readonly]').forEach(field => {
        field.readOnly = false;
        field.value = '';
        field.required = true;
      });
      nik.pattern = '[1-9][0-9]{15}';
      documentInput.accept = 'image/jpeg,image/png';
      form.querySelector<HTMLElement>('[data-other-document]')!.hidden = false;
      form.querySelector<HTMLElement>('[data-upload-limit]')!.hidden = false;
      const noticeBlock = form.querySelector<HTMLElement>('[data-notice]')!;
      noticeBlock.hidden = false;
      noticeBlock.querySelector('p')!.textContent = notice;
      noticeBlock.querySelector('input')!.required = true;
    }
    form.querySelector('[data-fixture]')?.addEventListener('click', () => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([sample], 'ktp-contoh.png', { type: 'image/png' }));
      documentInput.files = transfer.files;
    });
    const powerLabel = form.querySelector<HTMLElement>('[data-power]');
    const power = powerLabel?.querySelector('input');
    const electricity = form.querySelector<HTMLInputElement>('input[value=electricity]');
    const electricitySelect = form.querySelector<HTMLSelectElement>('select[name=electricityNeed]');
    const categorySelect = form.querySelector<HTMLSelectElement>('select[name=categoryChoice]');
    if (live && electricitySelect && categorySelect) {
      form.querySelector('[data-preview-category]')?.remove();
      categorySelect.closest('label')!.hidden = false;
      categorySelect.required = true;
      electricity?.closest('label')?.remove();
      electricitySelect.closest('label')!.hidden = false;
      electricitySelect.addEventListener('change', () => {
        const option = electricityOptions.find(item => item.value === electricitySelect.value)!;
        powerLabel!.hidden = option.min === 0;
        power!.required = option.min > 0;
        power!.min = String(option.min);
        power!.max = String(option.max);
        if (option.min === 0) power!.value = '';
      });
    } else {
      electricity?.addEventListener('change', () => {
        powerLabel!.hidden = !electricity.checked;
        power!.required = electricity.checked;
      });
    }
    let token = '';
    let busy = false;
    let complete = false;
    form.addEventListener('submit', event => event.preventDefault());
    const turnstile = await loadTurnstile();
    const challenge = form.querySelector<HTMLElement>('[data-challenge]')!;
    const widget = turnstile.render(challenge, {
      sitekey, action: kind, size: challenge.clientWidth < 300 ? 'compact' : 'flexible',
      callback(value) {
        token = value;
        submit.disabled = busy || complete;
        if (!complete) challengeStatus.textContent = 'Verifikasi keamanan siap.';
      },
      'error-callback'() {
        token = '';
        submit.disabled = true;
        if (!complete) challengeStatus.textContent = 'Turnstile belum tersedia. Muat ulang halaman.';
      },
      'expired-callback'() {
        token = '';
        submit.disabled = true;
        if (!complete) challengeStatus.textContent = 'Verifikasi kedaluwarsa. Selesaikan verifikasi lagi.';
      },
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || complete || !token || !form.reportValidity()) return;
      busy = true;
      submit.disabled = true;
      status.textContent = 'Menyimpan pendaftaran…';
      let requestSent = false;
      try {
        const data = new FormData(form);
        const file = documentInput.files?.[0];
        if (live && (!file || !['image/jpeg', 'image/png'].includes(file.type) || file.size > maxRegistrationFileBytes)) {
          status.textContent = 'Unggah foto KTP dalam format JPG atau PNG, maksimal 1 MB.';
          documentInput.focus();
          return;
        }
        const bytes = !live && file?.size === sample.length ? new Uint8Array(await file.arrayBuffer()) : null;
        if (!live && (!bytes || !bytes.every((byte, index) => byte === sample[index]))) {
          status.textContent = 'Dokumen belum sesuai. Klik “Gunakan dokumen yang disediakan”, lalu kirim lagi.';
          documentInput.focus();
          return;
        }
        const proof = proofInput?.files?.[0];
        if (live && proofInput && (!proof || !['image/jpeg', 'image/png'].includes(proof.type) ||
            proof.size > maxRegistrationFileBytes)) {
          status.textContent = 'Unggah bukti pembayaran JPG atau PNG, maksimal 1 MB.';
          proofInput.focus();
          return;
        }
        const otherInput = form.querySelector<HTMLInputElement>('[name=otherDocument]');
        const other = otherInput?.files?.[0];
        if (live && other && (!['image/jpeg', 'image/png'].includes(other.type) || other.size > maxRegistrationFileBytes)) {
          status.textContent = 'Foto dokumen lain harus berupa JPG atau PNG, maksimal 1 MB.';
          otherInput!.focus();
          return;
        }
        let document = sampleKtp;
        if (live && file) {
          document = await imageBase64(file);
        }
        requestSent = true;
        const response = await fetch('/api/fespang/v1/registrations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind, token, idempotencyKey, nik: data.get('nik'), name: data.get('name'),
            email: data.get('email'), whatsapp: data.get('whatsapp'), document,
            ...(live && other ? { otherDocument: await imageBase64(other) } : {}),
            ...(proof ? { paymentProof: await imageBase64(proof), statusToken } : {}),
            ...(live ? { noticeVersion, privacy: data.has('privacy'), businessName: data.get('businessName'),
              bankAccountHolder: data.get('bankAccountHolder'), region: data.get('region'), productCategory: data.get('categoryChoice'), electricityNeed: data.get('electricityNeed'),
              productDescription: data.get('productDescription') } : {}),
            healthy: data.has('healthy'), needs: data.getAll('needs'), crewCount: Number(data.get('crewCount')),
            watts: Number(data.get('watts')),
          }),
        });
        const result = await response.json();
        if (response.ok && result.registrationNumber) {
          complete = true;
          status.textContent = statusToken
            ? `Pendaftaran tersimpan. Nomor ${result.registrationNumber}. Menunggu verifikasi pembayaran.`
            : `Pendaftaran tersimpan. Nomor ${result.registrationNumber}. Status menunggu peninjauan.`;
          if (statusToken) {
            try { localStorage.setItem(paymentStorageKey, statusToken); } catch { /* Receipt is still shown. */ }
            receiptStatus.textContent = 'Menunggu verifikasi pembayaran.';
            receipt.querySelector<HTMLElement>('.registration-payment')?.setAttribute('hidden', '');
          }
          receipt.querySelector('[data-number]')!.textContent = result.registrationNumber;
          const fee = receipt.querySelector('[data-fee]');
          if (fee) {
            const amount = result.payment?.amountIdr;
            fee.textContent = Number.isInteger(amount)
              ? new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(amount)
              : 'Biaya pendaftaran belum ditetapkan.';
          }
          receipt.hidden = false;
          receipt.focus();
          form.hidden = true;
          if (statusToken) return;
          try {
            const qr = await import('qrcode');
            await qr.toCanvas(receipt.querySelector('canvas'), result.registrationNumber, { width: 180 });
            receipt.querySelector<HTMLElement>('[data-ticket-preview]')!.hidden = false;
          } catch {
            // The registration number stays available if QR rendering fails.
          }
        } else {
          const errors: Record<string, string> = {
            'duplicate-registration': 'NIK ini sudah terdaftar pada jalur tersebut.',
            'invalid-registration-data': 'Data pendaftaran belum sesuai. Periksa seluruh isian dan foto KTP.',
            'invalid-payment-proof': 'Bukti pembayaran belum sesuai. Unggah gambar JPG atau PNG.',
            'registration-closed': 'Pendaftaran telah ditutup.',
            'invalid-preview-data': 'Data pratinjau belum sesuai. Gunakan data yang disediakan, lalu periksa kembali isian formulir.',
            'invalid-challenge': 'Verifikasi keamanan ditolak atau kedaluwarsa. Tunggu verifikasi siap, lalu kirim lagi.',
            'verification-unavailable': 'Layanan verifikasi sedang tidak tersedia. Coba lagi setelah verifikasi siap.',
            'storage-unavailable': 'Penyimpanan sedang tidak tersedia. Coba kirim ulang formulir ini setelah verifikasi siap.',
          };
          status.textContent = errors[result.error] ?? 'Pendaftaran belum tersimpan. Periksa data dan coba lagi.';
        }
      } catch {
        status.textContent = 'Layanan belum tersedia. Coba lagi.';
      } finally {
        busy = false;
        if (!complete && requestSent) {
          token = '';
          challengeStatus.textContent = 'Memuat ulang verifikasi keamanan…';
          turnstile.reset(widget);
        } else if (!complete) {
          submit.disabled = !token;
        }
      }
    });
  } catch {
    const status = root.querySelector('[data-challenge-status]');
    if (status) status.textContent = 'Verifikasi belum tersedia. Muat ulang halaman.';
  }
}
