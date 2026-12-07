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
  const availability = root.parentElement?.querySelector<HTMLElement>('[data-registration-availability]');
  const kind = root.dataset.registrationPreview!;
  const api = '/api/fespang/v1/registrations';
  try {
    const [config, saved] = await Promise.all([
      fetch('/api/fespang/v1/registration-preview/config'),
      fetch(`${api}/session?kind=${kind}`),
    ]);
    const { sitekey, registration, live, notice, noticeVersion, paymentSession } = config.ok ? await config.json() : {};
    if (!saved.ok && saved.status !== 404) throw new Error('Registration session unavailable');
    if (registration !== true && !saved.ok) {
      if (availability) availability.textContent = 'Formulir pendaftaran sedang tidak tersedia. Coba muat ulang halaman.';
      return;
    }
    root.append(root.querySelector('template')!.content.cloneNode(true));
    root.hidden = false;
    availability?.remove();
    const form = root.querySelector('form')!;
    const status = form.querySelector<HTMLElement>('[data-registration-status]')!;
    const challengeStatus = form.querySelector<HTMLElement>('[data-challenge-status]')!;
    const receipt = root.querySelector<HTMLElement>('[data-receipt]')!;
    const receiptStatus = receipt.querySelector<HTMLElement>('[data-receipt-status]')!;
    const paymentForm = receipt.querySelector<HTMLFormElement>('[data-payment-form]')!;
    const proofInput = paymentForm.querySelector<HTMLInputElement>('input[name=paymentProof]')!;
    const paymentPanel = receipt.querySelector<HTMLElement>('[data-payment-panel]')!;
    const paymentStatusPanel = receipt.querySelector<HTMLElement>('[data-payment-status-panel]')!;
    const paymentMessage = paymentForm.querySelector<HTMLElement>('[data-payment-message]')!;
    const proofSample = paymentForm.querySelector<HTMLButtonElement>('[data-payment-fixture]')!;
    const holder = paymentForm.querySelector<HTMLInputElement>('[name=bankAccountHolder]')!;
    const transferAccount = receipt.querySelector<HTMLElement>('[data-transfer-account]')!;
    const bankLogo = transferAccount.querySelector<HTMLImageElement>('[data-bank-logo]')!;
    const bankNumber = transferAccount.querySelector<HTMLElement>('[data-bank-number]')!;
    const copyStatus = transferAccount.querySelector<HTMLElement>('[data-copy-status]')!;
    bankLogo.addEventListener('error', () => { bankLogo.hidden = true; });
    transferAccount.querySelector('[data-copy-account]')!.addEventListener('click', async () => {
      const digits = bankNumber.textContent?.replace(/\D/g, '') ?? '';
      if (!digits) return;
      try {
        await navigator.clipboard.writeText(digits);
        copyStatus.textContent = 'Nomor rekening disalin.';
      } catch {
        copyStatus.textContent = 'Pilih nomor rekening untuk menyalinnya secara manual.';
      }
    });


    function showSession(session: {
      registrationNumber: string; name: string; email: string; whatsapp: string; businessName?: string;
      status: string; transfer?: { amount: number; bank: string; account: string; holder: string; simulation?: boolean };
    }) {
      form.hidden = true;
      receipt.hidden = false;
      receipt.querySelector('[data-number]')!.textContent = session.registrationNumber;
      for (const field of ['name', 'email', 'whatsapp'] as const) {
        receipt.querySelector(`[data-summary-${field}]`)!.textContent = session[field];
      }
      for (const selector of ['[data-summary-business-label]', '[data-summary-business]']) {
        receipt.querySelector<HTMLElement>(selector)!.hidden = !session.businessName;
      }
      receipt.querySelector('[data-summary-business]')!.textContent = session.businessName ?? '';
      receipt.querySelector<HTMLElement>('[data-registration-summary]')!.hidden = false;
      const awaiting = session.status === 'awaiting_payment';
      const paid = session.status === 'paid';
      receiptStatus.textContent = awaiting ? 'Pendaftaran tersimpan. Silakan lanjutkan pembayaran.' : '';
      paymentPanel.hidden = !awaiting || !session.transfer;
      paymentStatusPanel.hidden = awaiting;
      if (!awaiting) {
        receipt.querySelector('[data-payment-status-title]')!.textContent =
          paid ? 'Pembayaran terverifikasi' : 'Status pembayaran menunggu verifikasi';
        receipt.querySelector('[data-payment-status-message]')!.textContent =
          paid ? 'Pembayaran Anda sudah dikonfirmasi.' : 'Bukti pembayaran sudah diterima dan sedang menunggu pemeriksaan panitia.';
      }
      const transfer = session.transfer;
      transferAccount.hidden = !awaiting || !transfer || Boolean(transfer.simulation);
      copyStatus.textContent = '';
      if (awaiting && transfer) {
        if (!transfer.simulation) {
          const isBca = transfer.bank.toUpperCase() === 'BCA';
          transferAccount.querySelector('[data-bank-name]')!.textContent = transfer.bank;
          bankNumber.textContent = isBca
            ? transfer.account.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1.$2.$3')
            : transfer.account;
          transferAccount.querySelector('[data-bank-holder]')!.textContent = transfer.holder;
          bankLogo.hidden = !isBca;
          if (isBca && !bankLogo.hasAttribute('src')) bankLogo.src = bankLogo.dataset.src!;
        }
        receipt.querySelector('[data-transfer-details]')!.textContent = transfer.simulation
          ? 'Simulasi pembayaran. Gunakan file contoh tanpa melakukan transfer.'
          : `Transfer ${currency.format(transfer.amount)} ke rekening berikut.`;
        proofSample.hidden = !transfer.simulation;
        holder.readOnly = Boolean(transfer.simulation);
        if (transfer.simulation) holder.value = 'Rekening Uji FESPANG';
      }
    }

    proofSample.addEventListener('click', () => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(sampleKtp), c => c.charCodeAt(0))], 'bukti-contoh.png', { type: 'image/png' }));
      proofInput.files = transfer.files;
    });
    const paymentSubmit = paymentForm.querySelector<HTMLButtonElement>('button[type=submit]')!;
    paymentForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (paymentSubmit.disabled || !paymentForm.reportValidity()) return;
      const proof = proofInput.files?.[0];
      if (!proof || !['image/jpeg', 'image/png'].includes(proof.type) || proof.size > maxRegistrationFileBytes) {
        paymentMessage.textContent = 'Unggah bukti pembayaran JPG atau PNG, maksimal 1 MB.';
        return;
      }
      paymentSubmit.disabled = true;
      paymentMessage.textContent = 'Menyimpan bukti pembayaran…';
      try {
        const response = await fetch(`${api}/payment?kind=${kind}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bankAccountHolder: holder.value, paymentProof: await imageBase64(proof) }),
        });
        if (!response.ok) {
          paymentMessage.textContent = response.status === 400 ? 'Bukti pembayaran belum sesuai.'
            : 'Bukti pembayaran belum dapat dikirim. Muat ulang halaman atau coba kembali.';
          return;
        }
        showSession(await response.json());
        receipt.focus();
      } catch {
        paymentMessage.textContent = 'Layanan belum tersedia. Coba lagi.';
      } finally {
        paymentSubmit.disabled = false;
      }
    });
    if (saved.ok) {
      showSession(await saved.json());
      return;
    }
    const statusToken = paymentSession
      ? Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
      : '';
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const documentInput = form.querySelector<HTMLInputElement>('input[name=document]')!;
    const nik = form.querySelector<HTMLInputElement>('input[name=nik]')!;
    const sample = Uint8Array.from(atob(sampleKtp), c => c.charCodeAt(0));
    if (!live) nik.value = '0000000000' + String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    let idempotencyKey = crypto.randomUUID();
    nik.addEventListener('change', () => { idempotencyKey = crypto.randomUUID(); });
    if (live) {
      root.querySelector('.preview-note')?.remove();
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
    const categorySelect = form.querySelector<HTMLSelectElement>('select[name=categoryChoice]');
    if (live && categorySelect) {
      form.querySelector('[data-preview-category]')?.remove();
      categorySelect.closest('label')!.hidden = false;
      categorySelect.required = true;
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
            ...(statusToken ? { statusToken } : {}),
            ...(live ? { noticeVersion, privacy: data.has('privacy'), businessName: data.get('businessName'),
              region: data.get('region'), productCategory: data.get('categoryChoice'),
              productDescription: data.get('productDescription') } : {}),
            healthy: data.has('healthy'),
          }),
        });
        const result = await response.json();
        if (response.ok && result.registrationNumber) {
          complete = true;
          if (statusToken) {
            showSession(result);
            receipt.focus();
            return;
          }
          receipt.querySelector('[data-number]')!.textContent = result.registrationNumber;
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
    if (availability?.isConnected) availability.textContent = 'Formulir pendaftaran gagal dimuat. Coba muat ulang halaman.';
  }
}
