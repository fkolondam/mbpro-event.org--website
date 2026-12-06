import { sampleKtp } from '../../../../worker/registration-fixture.mjs';
import { loadTurnstile } from './turnstile-preview';

export async function initializeRegistrationPreview() {
  const root = document.querySelector<HTMLElement>('[data-registration-preview]');
  if (!root) return;
  const kind = root.dataset.registrationPreview!;
  try {
    const config = await fetch('/api/fespang/v1/registration-preview/config');
    if (!config.ok) return;
    const { sitekey, registration } = await config.json();
    if (registration !== true) return;
    root.append(root.querySelector('template')!.content.cloneNode(true));
    root.hidden = false;
    const form = root.querySelector('form')!;
    const status = form.querySelector<HTMLElement>('[data-registration-status]')!;
    const challengeStatus = form.querySelector<HTMLElement>('[data-challenge-status]')!;
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const documentInput = form.querySelector<HTMLInputElement>('input[name=document]')!;
    const nik = form.querySelector<HTMLInputElement>('input[name=nik]')!;
    const sample = Uint8Array.from(atob(sampleKtp), c => c.charCodeAt(0));
    nik.value = '0000000000' + String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    let idempotencyKey = crypto.randomUUID();
    nik.addEventListener('change', () => { idempotencyKey = crypto.randomUUID(); });
    form.querySelector('[data-fixture]')!.addEventListener('click', () => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([sample], 'ktp-contoh.png', { type: 'image/png' }));
      documentInput.files = transfer.files;
    });
    const powerLabel = form.querySelector<HTMLElement>('[data-power]');
    const power = powerLabel?.querySelector('input');
    const electricity = form.querySelector<HTMLInputElement>('input[value=electricity]');
    electricity?.addEventListener('change', () => {
      powerLabel!.hidden = !electricity.checked;
      power!.required = electricity.checked;
    });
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
        const bytes = file?.size === sample.length ? new Uint8Array(await file.arrayBuffer()) : null;
        if (!bytes || !bytes.every((byte, index) => byte === sample[index])) {
          status.textContent = 'Dokumen belum sesuai. Klik “Gunakan dokumen yang disediakan”, lalu kirim lagi.';
          documentInput.focus();
          return;
        }
        requestSent = true;
        const response = await fetch('/api/fespang/v1/registrations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind, token, idempotencyKey, nik: data.get('nik'), name: data.get('name'),
            email: data.get('email'), whatsapp: data.get('whatsapp'), document: sampleKtp,
            healthy: data.has('healthy'), needs: data.getAll('needs'), crewCount: Number(data.get('crewCount')),
            watts: Number(data.get('watts')),
          }),
        });
        const result = await response.json();
        if (response.ok && result.registrationNumber) {
          complete = true;
          status.textContent = `Pendaftaran tersimpan. Nomor ${result.registrationNumber}. Status menunggu peninjauan.`;
          const receipt = root.querySelector<HTMLElement>('[data-receipt]')!;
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
          try {
            const qr = await import('qrcode');
            await qr.toCanvas(receipt.querySelector('canvas'), result.registrationNumber, { width: 180 });
            receipt.querySelector<HTMLElement>('[data-ticket-preview]')!.hidden = false;
          } catch {
            // The registration number stays available if QR rendering fails.
          }
        } else {
          const errors: Record<string, string> = {
            'duplicate-registration': 'NIK ini sudah terdaftar pada jalur tersebut. Gunakan NIK pratinjau lain atau muat ulang formulir.',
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
