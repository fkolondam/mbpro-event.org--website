interface Turnstile {
  render(element: HTMLElement, options: {
    sitekey: string;
    action: string;
    size: 'flexible' | 'compact';
    callback: (token: string) => void;
    'expired-callback': () => void;
    'error-callback': () => void;
  }): string;
  reset(id: string): void;
}
declare global {
  interface Window { turnstile?: Turnstile; }
}

const endpoint = '/api/fespang/v1/registration-preview';

export async function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return window.turnstile;
  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.async = true;
  await new Promise<void>((resolve, reject) => {
    script.onload = () => resolve();
    script.onerror = reject;
    document.head.append(script);
  });
  if (!window.turnstile) throw new Error('Turnstile unavailable');
  return window.turnstile;
}

export async function initializeTurnstilePreviews() {
  const containers = document.querySelectorAll<HTMLElement>('[data-turnstile-preview]');
  if (!containers.length) return;

  let sitekey: string;
  try {
    const response = await fetch(`${endpoint}/config`);
    if (!response.ok) return;
    ({ sitekey } = await response.json());
  } catch {
    return;
  }

  let client: Promise<Turnstile> | undefined;
  for (const container of containers) {
    const template = container.querySelector('template');
    if (!template) continue;
    container.append(template.content.cloneNode(true));
    const form = container.querySelector('form')!;
    const button = form.querySelector('button')!;
    const status = form.querySelector<HTMLElement>('[data-turnstile-status]')!;
    const widget = form.querySelector<HTMLElement>('[data-turnstile-widget]')!;
    const action = container.dataset.turnstilePreview!;
    let token = '';
    let submitInProgress = false;
    form.addEventListener('submit', (event) => event.preventDefault());

    try {
      const turnstile = await (client ??= loadTurnstile());
      const clear = (message: string) => {
        token = '';
        button.disabled = true;
        if (!submitInProgress) status.textContent = message;
      };
      const id = turnstile.render(widget, {
        sitekey,
        action,
        size: 'flexible',
        callback(value) {
          token = value;
          button.disabled = submitInProgress;
          if (!submitInProgress) status.textContent = 'Verifikasi siap diuji.';
        },
        'expired-callback': () => clear('Verifikasi kedaluwarsa. Selesaikan verifikasi lagi.'),
        'error-callback': () => clear('Verifikasi belum tersedia. Muat ulang halaman untuk mencoba lagi.'),
      });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!token || submitInProgress) return;
        submitInProgress = true;
        button.disabled = true;
        let message = 'Verifikasi belum berhasil. Silakan coba lagi.';
        try {
          const response = await fetch(`${endpoint}/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, action }),
          });
          const result = await response.json();
          if (response.ok && result.verified === true && result.stored === false) {
            status.textContent = 'Verifikasi berhasil. Tidak ada data yang disimpan.';
            return;
          }
        } catch {
          message = 'Layanan verifikasi belum tersedia. Silakan coba lagi.';
        }
        token = '';
        turnstile.reset(id);
        submitInProgress = false;
        status.textContent = message;
      });
    } catch {
      status.textContent = 'Verifikasi belum tersedia. Muat ulang halaman untuk mencoba lagi.';
    }
  }
}
