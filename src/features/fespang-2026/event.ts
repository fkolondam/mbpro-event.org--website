export const festival = {
  path: '/events/fespang-2026/',
  assets: '/assets/fespang-2026/',
  title: 'FESPANG 2026 — Dodol Tenjo Terpanjang',
  dateLabel: 'Minggu, 20 Desember 2026',
  date: '2026-12-20',
  timeZone: 'Asia/Jakarta',
  venue: 'Alun-alun Kab. Bogor',
  city: 'Kabupaten Bogor',
  registrationEnabled: false,
  recordStatus: 'Upaya pencatatan rekor; menunggu verifikasi resmi',
} as const;
export const url = (slug = '') => festival.path + (slug ? slug.replace(/^\/+|\/+$/g, '') + '/' : '');
export const asset = (file: string) => festival.assets + file;
export const navigation = [
  { label: 'Beranda', href: url() },
  { label: 'Tentang', href: url('tentang') },
  { label: 'Dodol Tenjo', href: url('dodol-tenjo') },
  { label: 'Acara', href: url('rangkaian-acara') },
  { label: 'Partisipasi', href: url('partisipasi') },
  { label: 'Info Registrasi', href: url('registrasi') },
];
