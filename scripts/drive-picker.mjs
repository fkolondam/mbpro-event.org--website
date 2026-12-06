import { createServer } from 'node:http';

const port = 8788;
const origin = `http://localhost:${port}`;
const page = `<!doctype html>
<html lang="id">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pilih folder lampiran FESPANG</title>
<style>
  body { font: 1rem/1.5 system-ui; margin: 2rem auto; padding: 0 1rem; max-width: 40rem; }
  label { display: grid; gap: .25rem; margin-block: .8rem; }
  input, button { font: inherit; padding: .55rem; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #f4f6f5; padding: .75rem; }
</style>
<main>
  <h1>Pilih folder lampiran FESPANG</h1>
  <p>Gunakan API key Picker dan access token dengan scope <code>drive.file</code> dari project FESPANG.</p>
  <label>API key Google Picker<input id="api-key" type="password" autocomplete="off"></label>
  <label>Access token Drive<input id="access-token" type="password" autocomplete="off"></label>
  <button data-kind="peserta" disabled>Pilih folder PESERTA</button>
  <button data-kind="tenant" disabled>Pilih folder TENNANT</button>
  <p id="status" role="status">Memuat Google Picker…</p>
  <pre id="result" aria-live="polite"></pre>
</main>
<script>
  const status = document.getElementById('status');
  const buttons = document.querySelectorAll('button[data-kind]');
  const folders = {};
  const labels = { peserta: 'PESERTA', tenant: 'TENNANT' };
  function pickerReady() {
    gapi.load('picker', {
      callback() {
        buttons.forEach(button => { button.disabled = false; });
        status.textContent = 'Pilih kedua folder tujuan.';
      },
      onerror() { status.textContent = 'Google Picker gagal dimuat. Muat ulang halaman.'; }
    });
  }
  function selectFolder(kind) {
    const key = document.getElementById('api-key').value.trim();
    const token = document.getElementById('access-token').value.trim();
    if (!key || !token) {
      status.textContent = 'Isi API key dan access token.';
      return;
    }
    const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMimeTypes('application/vnd.google-apps.folder');
    new google.picker.PickerBuilder()
      .addView(view)
      .setDeveloperKey(key)
      .setOAuthToken(token)
      .setAppId('417904767986')
      .setOrigin(location.origin)
      .setCallback(data => {
        if (data.action === google.picker.Action.CANCEL) {
          status.textContent = 'Pemilihan folder dibatalkan.';
          return;
        }
        if (data.action !== google.picker.Action.PICKED) return;
        const folder = data.docs?.[0];
        if (folder?.name?.trim().toUpperCase() !== labels[kind] || !folder.id) {
          status.textContent = 'Pilih folder bernama ' + labels[kind] + '.';
          return;
        }
        const other = kind === 'peserta' ? 'tenant' : 'peserta';
        if (folders[other]?.id === folder.id) {
          status.textContent = 'Gunakan dua folder berbeda.';
          return;
        }
        folders[kind] = { name: folder.name, id: folder.id };
        document.getElementById('result').textContent = Object.entries(folders)
          .map(([lane, entry]) => labels[lane] + ': ' + entry.id).join('\\n');
        status.textContent = Object.keys(folders).length === 2
          ? 'Kedua folder sudah dipilih. Simpan ID folder untuk konfigurasi preview.'
          : 'Folder ' + labels[kind] + ' dipilih. Lanjutkan ke folder lainnya.';
      })
      .build()
      .setVisible(true);
  }
  buttons.forEach(button => button.addEventListener('click', () => selectFolder(button.dataset.kind)));
</script>
<script async defer src="https://apis.google.com/js/api.js" onload="pickerReady()"
  onerror="document.getElementById('status').textContent='Gagal memuat Google Picker.'"></script>
</html>`;

createServer((request, response) => {
  // Never accept credentials over HTTP. Inputs are held in the browser only.
  if (request.method !== 'GET' || request.url !== '/' ||
      ![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
  }).end(page);
}).listen(port, '127.0.0.1', () => console.log(`Buka ${origin}`));
