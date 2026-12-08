export interface IssuedCards {
  category: 'peserta' | 'tenant';
  registrationCode: string;
  voucherCode: string;
  voucherNumber: string;
}

interface CardSession {
  registrationNumber: string;
  cards: IssuedCards;
}

export function mountRegistrationCards(root: HTMLElement, { registrationNumber, cards }: CardSession) {
  const stage = root.querySelector<HTMLElement>('[data-card-stage]')!;
  const error = root.querySelector<HTMLElement>('[data-card-message]')!;
  const canvas = root.querySelector('canvas')!;
  const download = root.querySelector<HTMLButtonElement>('[data-download-card]')!;
  const share = root.querySelector<HTMLButtonElement>('[data-share-card]')!;
  const controls = [...root.querySelectorAll<HTMLButtonElement>('[data-card-view]')];
  let selected = 'registration';
  let renderId = 0;

  async function draw(view: string) {
    const current = ++renderId;
    selected = view;
    for (const button of controls) button.setAttribute('aria-pressed', String(button.dataset.cardView === view));
    download.disabled = true;
    share.disabled = true;
    error.textContent = '';
    try {
      const voucher = view === 'voucher';
      const heading = voucher ? 'Voucher Undian' : 'Kartu Pendaftaran';
      const category = cards.category === 'tenant' ? 'Tenant UMKM' : 'Peserta Festival';
      const query = new URLSearchParams({ kind: cards.category, view });
      const response = await fetch('/api/fespang/v1/registrations/card.png?' + query);
      if (!response.ok) throw new Error('Card unavailable');
      const png = await createImageBitmap(await response.blob());
      try {
        if (current !== renderId) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        ctx.drawImage(png, 0, 0);
      } finally { png.close(); }
      canvas.setAttribute('aria-label', `${heading}, ${category}, ${registrationNumber}${voucher ? ', ' + cards.voucherNumber : ''}`);
      stage.hidden = false;
      download.disabled = false;
      share.disabled = false;
    } catch {
      if (current === renderId) error.textContent = 'Kartu gagal dimuat. Pilih kembali kartu atau voucher.';
    }
  }

  const save = (blob: Blob, filename: string) => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const exportPng = (sharing: boolean) => {
    const filename = selected === 'voucher' ? `${cards.voucherNumber}.png` : `${registrationNumber}.png`;
    canvas.toBlob(async blob => {
      if (!blob) { error.textContent = 'File PNG gagal dibuat.'; return; }
      const file = new File([blob], filename, { type: 'image/png' });
      const data = { files: [file] };
      try {
        if (sharing && navigator.canShare?.(data)) await navigator.share(data);
        else save(blob, filename);
      } catch (failure) {
        if (!(failure instanceof DOMException && failure.name === 'AbortError')) {
          error.textContent = 'Tidak bisa membagikan file. Gunakan tombol Unduh PNG.';
        }
      }
    }, 'image/png');
  };
  for (const button of controls) button.addEventListener('click', () => { void draw(button.dataset.cardView!); });
  download.addEventListener('click', () => exportPng(false));
  share.addEventListener('click', () => exportPng(true));
  root.hidden = false;
  void draw(selected);
}
