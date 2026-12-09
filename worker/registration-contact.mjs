export function normalizeRegistrationWhatsApp(value) {
  return typeof value === 'string' ? value.replace(/[\s().-]/g, '') : '';
}

export function validRegistrationWhatsApp(value) {
  return /^\+?\d{8,16}$/.test(normalizeRegistrationWhatsApp(value));
}

export function validRegistrationEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  return email.length <= 254 && /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/.test(email);
}
