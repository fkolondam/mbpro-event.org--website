import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { renderRegistrationCard } from '../worker/registration-card-art.mjs';

const [output, origin] = process.argv.slice(2);
const publicFolder = new URL('../public/', import.meta.url);
const env = {
  ASSETS: { fetch: async request => new Response(await readFile(
    new URL('.' + new URL(request.url).pathname, publicFolder),
  )) },
};

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { voucher_number, qr_token } = JSON.parse(line);
  const tenant = /^FSP-V-T-A[0-9]{4}$/.test(voucher_number) && /^FSP26-A-[a-f0-9]{32}$/.test(qr_token);
  const peserta = /^FSP-V-P-A[0-9]{5}$/.test(voucher_number) && /^FSP26-P-[a-f0-9]{32}$/.test(qr_token);
  if (!tenant && !peserta) {
    throw new Error('Invalid voucher inventory row');
  }
  const png = await renderRegistrationCard(env, {
    kind: tenant?'tenant':'peserta', full_name: '', registration_id: '', voucher_number, voucher_code: qr_token,
  }, true, origin);
  await writeFile(resolve(output, voucher_number + '.png'), png, { flag: 'wx' });
}

