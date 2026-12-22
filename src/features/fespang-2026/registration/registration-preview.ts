import { mountRegistrationCards, type IssuedCards } from './registration-cards';
import { sampleKtp } from '../../../../worker/registration-fixture.mjs';
import { validRegistrationEmail, validRegistrationWhatsApp } from '../../../../worker/registration-contact.mjs';
import { loadTurnstile } from './turnstile-preview';

const rupiah = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

function imageBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Resize before upload; remove only blank white margins, keeping a safety margin
// around all visible content. Large camera originals never reach the Worker raw.
async function compressRegistrationImage(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', {willReadFrequently:true})!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const {data} = context.getImageData(0, 0, canvas.width, canvas.height);
    let left = canvas.width, top = canvas.height, right = -1, bottom = -1;
    for (let y=0; y<canvas.height; y++) {
      for (let x=0; x<canvas.width; x++) {
        const offset = (y * canvas.width + x) * 4;
        if (data[offset] < 248 || data[offset+1] < 248 || data[offset+2] < 248) {
          left = Math.min(left,x); right = Math.max(right,x);
          top = Math.min(top,y); bottom = Math.max(bottom,y);
        }
      }
    }
    if (right < left || bottom < top) throw new Error('Empty document');
    left = Math.max(0,left-20); top = Math.max(0,top-20);
    right = Math.min(canvas.width-1,right+20); bottom = Math.min(canvas.height-1,bottom+20);
    const cropped = document.createElement('canvas');
    cropped.width = right-left+1; cropped.height = bottom-top+1;
    cropped.getContext('2d')!.drawImage(canvas,left,top,cropped.width,cropped.height,0,0,cropped.width,cropped.height);
    for (let attempt=0; attempt<10; attempt++) {
      const quality = Math.max(0.45,0.9-attempt*0.07);
      const blob = await new Promise<Blob | null>(resolve => cropped.toBlob(resolve,'image/jpeg',quality));
      if (blob && blob.size <= 480_000) return new File([blob], 'dokumen.jpg', {type:'image/jpeg'});
      if (attempt>=4) {
        const copy = document.createElement('canvas');
        copy.width = Math.max(1,Math.round(cropped.width*0.85));
        copy.height = Math.max(1,Math.round(cropped.height*0.85));
        copy.getContext('2d')!.drawImage(cropped,0,0,copy.width,copy.height);
        cropped.width=copy.width; cropped.height=copy.height;
        cropped.getContext('2d')!.drawImage(copy,0,0);
      }
    }
    throw new Error('Unable to compress document');
  } finally {
    bitmap.close();
  }
}

const fieldMessages: Record<string, string> = {
  name: 'Isi nama lengkap, maksimal 120 karakter.',
  nik: 'Masukkan 16 digit NIK. Digit pertama tidak boleh 0.',
  email: 'Masukkan alamat email lengkap, misalnya nama@contoh.com.',
  whatsapp: 'Masukkan nomor WhatsApp 8–16 digit, misalnya 081234567890 atau +6281234567890.',
  document: 'Unggah foto KTP JPG atau PNG yang bisa dibuka.',
  otherDocument: 'Unggah dokumen lain dalam format JPG atau PNG.',
  businessName: 'Isi nama UMKM atau brand, maksimal 120 karakter.',
  region: 'Isi kota atau cabang, maksimal 100 karakter.',
  categoryChoice: 'Pilih kategori UMKM.',
  productDescription: 'Isi produk yang dijual, maksimal 600 karakter.',
  healthy: 'Centang konfirmasi kondisi kesehatan.',
  privacy: 'Centang konfirmasi bahwa Anda telah membaca pemberitahuan privasi.',
};

async function isRegistrationImage(file: File | undefined) {
  if (!file || file.size < 32) return false;
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) ||
    (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255);
}

export async function initializeRegistrationPreview() {
  const root = document.querySelector<HTMLElement>('[data-registration-preview]');
  if (!root) return;
  const availability = root.parentElement?.querySelector<HTMLElement>('[data-registration-availability]');
  const kind = root.dataset.registrationPreview!;
  const api = '/api/fespang/v1/registrations';
  const additionalTenant = kind === 'tenant' && new URL(location.href).searchParams.get('tenda') === 'baru';
  try {
    const [config, saved] = await Promise.all([
      fetch('/api/fespang/v1/registration-preview/config'),
      additionalTenant ? Promise.resolve(new Response(null, { status: 404 })) : fetch(`${api}/session?kind=${kind}`),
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


    let watchTimer: ReturnType<typeof setTimeout> | undefined;
    let cardsMounted = false;
    const refreshPaymentStatus = () => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(async () => {
        try {
          const response = await fetch(`${api}/session?kind=${kind}`, { cache: 'no-store' });
          if (response.ok) {
            showSession(await response.json());
            return;
          }
          if (response.status === 404) return;
        } catch {
          // Keep polling when the connection is temporarily unavailable.
        }
        refreshPaymentStatus();
      }, 15_000);
    };

    function showSession(session: {
      registrationNumber: string; name: string; email: string; whatsapp: string; businessName?: string;
      status: string; cards?: IssuedCards; transfer?: { amount: number; bank: string; account: string; holder: string; simulation?: boolean };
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
      clearTimeout(watchTimer);
      if (session.status === 'pending_payment_verification') refreshPaymentStatus();
      if (paid && session.cards && !cardsMounted) {
        cardsMounted = true;
        mountRegistrationCards(paymentStatusPanel.querySelector<HTMLElement>('[data-registration-cards]')!, {
          registrationNumber: session.registrationNumber, cards: session.cards,
        });
      }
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
          : `Silakan lakukan transfer sebesar Rp${rupiah.format(transfer.amount)} ke rekening resmi berikut`;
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
      if (!proof || !['image/jpeg', 'image/png'].includes(proof.type)) {
        paymentMessage.textContent = 'Unggah bukti pembayaran JPG atau PNG.';
        return;
      }
      paymentSubmit.disabled = true;
      paymentMessage.textContent = 'Menyimpan bukti pembayaran…';
      try {
        const response = await fetch(`${api}/payment?kind=${kind}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bankAccountHolder: holder.value, paymentProof: await imageBase64(live ? await compressRegistrationImage(proof) : proof) }),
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
      nik.required = false;
      const emailField = form.querySelector<HTMLInputElement>('input[name=email]')!;
      emailField.required = false;
      for (const field of [nik,emailField]) {
        const note = document.createElement('small');
        note.textContent = 'Opsional';
        field.closest('label')?.append(note);
      }
      documentInput.required = false;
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
    if (live) {
      for (const [name, validate] of [['email', validRegistrationEmail], ['whatsapp', validRegistrationWhatsApp]] as const) {
        const field = form.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
        const validateContact = () => field.setCustomValidity(field.value && !validate(field.value) ? fieldMessages[name] : '');
        field.addEventListener('input', validateContact);
        field.addEventListener('change', validateContact);
      }
    }
    const categorySelect = form.querySelector<HTMLSelectElement>('select[name=categoryChoice]');
    if (live && categorySelect) {
      form.querySelector('[data-preview-category]')?.remove();
      categorySelect.closest('label')!.hidden = false;
      categorySelect.required = true;
    }
    const fieldErrors = new Map<string, { field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; hint: HTMLElement }>();
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input[name], select[name], textarea[name]')) {
      const label = field.closest('label, .option');
      if (!label || !Object.hasOwn(fieldMessages, field.name)) continue;
      const hint = document.createElement('small');
      hint.id = `registration-error-${kind}-${field.name}`;
      hint.className = 'registration-field-error';
      hint.hidden = true;
      if (label.classList.contains('option')) label.after(hint);
      else label.append(hint);
      const descriptions = [field.getAttribute('aria-describedby'), hint.id].filter(Boolean);
      field.setAttribute('aria-describedby', descriptions.join(' '));
      fieldErrors.set(field.name, { field, hint });
      const clear = () => {
        hint.hidden = true;
        field.removeAttribute('aria-invalid');
      };
      field.addEventListener('input', clear);
      field.addEventListener('change', clear);
      field.addEventListener('invalid', () => {
        showFieldError(field.name);
        status.textContent = 'Periksa kolom yang ditandai.';
      });
    }

    function showFieldError(name: string, message = fieldMessages[name]) {
      const item = fieldErrors.get(name);
      if (!item || !message) return;
      item.hint.textContent = message;
      item.hint.hidden = false;
      item.field.setAttribute('aria-invalid', 'true');
      return item.field;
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
      if (busy || complete || !form.reportValidity()) return;
      if (!token) { status.textContent = 'Tunggu verifikasi keamanan siap, lalu kirim lagi.'; return; }
      busy = true;
      submit.disabled = true;
      status.textContent = 'Menyimpan pendaftaran…';
      let resetChallenge = false;
      try {
        const data = new FormData(form);
        const file = documentInput.files?.[0];
        if (live && file && !await isRegistrationImage(file)) {
          status.textContent = 'Periksa foto KTP.';
          showFieldError('document')?.focus();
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
        if (live && other && !await isRegistrationImage(other)) {
          status.textContent = 'Periksa foto dokumen lain.';
          showFieldError('otherDocument')?.focus();
          return;
        }
        let document = live ? '' : sampleKtp;
        if (live && file) {
          document = await imageBase64(await compressRegistrationImage(file));
        }
        const otherDocument = live && other ? await imageBase64(await compressRegistrationImage(other)) : null;
        if (!token) {
          status.textContent = 'Verifikasi kedaluwarsa saat membaca lampiran. Tunggu verifikasi siap, lalu kirim lagi.';
          return;
        }
        resetChallenge = true;
        const response = await fetch('/api/fespang/v1/registrations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind, token, idempotencyKey, nik: data.get('nik'), name: data.get('name'),
            email: data.get('email'), whatsapp: data.get('whatsapp'), document,
            ...(otherDocument ? { otherDocument } : {}),
            ...(statusToken ? { statusToken } : {}),
            ...(additionalTenant ? { additionalTenant } : {}),
            ...(live ? { noticeVersion, privacy: data.has('privacy'), businessName: data.get('businessName'),
              region: data.get('region'), productCategory: data.get('categoryChoice'),
              productDescription: data.get('productDescription') } : {}),
            healthy: data.has('healthy'),
          }),
        });
        const result = await response.json();
        resetChallenge = result.challengeUsed !== false;
        if (response.ok && result.registrationNumber) {
          complete = true;
          if (statusToken) {
            if (additionalTenant) {
              const url = new URL(location.href);
              url.searchParams.delete('tenda');
              history.replaceState(history.state, '', url);
            }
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
            'voucher-claim-unavailable': 'Tautan voucher tidak berlaku atau voucher sudah dipakai. Pindai ulang voucher untuk melanjutkan.',
            'invalid-registration-data': 'Data pendaftaran belum sesuai. Periksa seluruh isian dan foto KTP.',
            'invalid-payment-proof': 'Bukti pembayaran belum sesuai. Unggah gambar JPG atau PNG.',
            'registration-closed': 'Pendaftaran telah ditutup.',
            'invalid-preview-data': 'Data pratinjau belum sesuai. Gunakan data yang disediakan, lalu periksa kembali isian formulir.',
            'invalid-challenge': 'Verifikasi keamanan ditolak atau kedaluwarsa. Tunggu verifikasi siap, lalu kirim lagi.',
            'verification-unavailable': 'Layanan verifikasi sedang tidak tersedia. Coba lagi setelah verifikasi siap.',
            'storage-unavailable': 'Penyimpanan sedang tidak tersedia. Coba kirim ulang formulir ini setelah verifikasi siap.',
          };
          status.textContent = errors[result.error] ?? 'Pendaftaran belum tersimpan. Periksa data dan coba lagi.';
          if (result.fields) {
            const invalid = [...fieldErrors.keys()].filter(name => Object.hasOwn(result.fields, name));
            for (const name of invalid) showFieldError(name);
            if (result.fields.notice || result.fields.form) {
              status.textContent = 'Pengaturan formulir berubah atau sesi tidak valid. Muat ulang halaman, lalu kirim lagi.';
            } else if (invalid.length) {
              status.textContent = 'Periksa kolom yang ditandai.';
            }
            if (invalid.length) fieldErrors.get(invalid[0])!.field.focus();
          }
        }
      } catch {
        status.textContent = 'Layanan belum tersedia. Coba lagi.';
      } finally {
        busy = false;
        if (!complete && resetChallenge) {
          token = '';
          submit.disabled = true;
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
