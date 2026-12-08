import { maxRegistrationFileBytes } from './registration-limits.mjs';
const overlayPath = '/assets/fespang-2026/ktp-watermark.png';
const png = [137, 80, 78, 71, 13, 10, 26, 10];
const maxImagePixels = 20_000_000;

export function isRegistrationImageBytes(bytes) {
  return bytes instanceof Uint8Array &&
    (png.every((byte, index) => bytes[index] === byte) ||
      (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255));
}

export async function watermarkIdentityDocument(env, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > maxRegistrationFileBytes) {
    throw new Error('Invalid identity document size');
  }
  if (!isRegistrationImageBytes(bytes)) throw new Error('Identity document must be PNG or JPEG');

  const image = new Blob([bytes]);
  const info = await env.REGISTRATION_IMAGES.info(image.stream());
  if (!Number.isInteger(info.width) || !Number.isInteger(info.height) ||
      info.width < 1 || info.height < 1 || info.width * info.height > maxImagePixels) {
    throw new Error('Invalid identity document dimensions');
  }
  const overlay = await env.ASSETS.fetch(new Request('https://mbpro-event.org' + overlayPath));
  if (!overlay.ok || !overlay.body) throw new Error('Identity document watermark unavailable');

  const output = await env.REGISTRATION_IMAGES.input(image.stream())
    .transform({ width: 1600, height: 1600, fit: 'scale-down' })
    .draw(env.REGISTRATION_IMAGES.input(overlay.body).transform({ width: Math.min(info.width, 1600) }),
      { repeat: true })
    .output({ format: 'image/png', anim: false, metadata: 'none' });
  const response = output.response();
  if (!response.ok || response.headers.get('Content-Type') !== 'image/png') {
    throw new Error('Identity document watermark failed');
  }
  const result = new Uint8Array(await response.arrayBuffer());
  if (!png.every((byte, index) => result[index] === byte)) {
    throw new Error('Invalid watermarked identity document');
  }
  return result;
}
