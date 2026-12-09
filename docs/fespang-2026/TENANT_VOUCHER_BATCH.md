# Voucher Undian Tenant FESPANG 2026

Inventaris tetap berjumlah 9.999 voucher, dari `FSP-V-T-A0001` sampai
`FSP-V-T-A9999`. Nama pendaftar dan nomor pendaftaran pada versi cetak kosong.
Skrip menggunakan renderer, font, watermark, dan ukuran 960 × 540 yang sama
dengan voucher dari web. Setiap PNG berisi QR berbeda yang menuju halaman
validasi voucher.

## Status dan masa berlaku

1. Pindai QR dengan kamera. Jika voucher masih tersedia, halaman menampilkan
   status belum diaktifkan dan tautan ke Registrasi Tenant.
2. Tautan memakai `source=voucher-valid-inactive`, `vnumber`, dan grant
   yang ditandatangani server. Tautan berlaku 72 jam sejak diterbitkan.
   Saat tautan dibuka, server menaruh grant di cookie HttpOnly dan
   mengarahkan browser ke URL pendaftaran tanpa query. Cookie berakhir
   bersamaan dengan grant.
3. Pendaftaran tenant yang berhasil menyimpan nomor voucher secara atomik.
   Satu nomor hanya dapat dipakai oleh satu pendaftaran. Bila voucher sudah
   terpasang dan belum lunas, halaman cek tetap menunjukkan status belum aktif.
4. Setelah listener mengubah pembayaran menjadi `paid`, trigger menerbitkan
   kartu dan mengaktifkan voucher yang sama. Tampilan web dan lampiran email
   mengisi nama serta nomor pendaftaran tanpa mengganti nomor voucher.
   Pendaftar biasa tetap mendapat nomor standar saat pembayaran dikonfirmasi.

Nomor voucher cetak dapat terlihat publik. QR memuat token acak yang berbeda
untuk setiap nomor. Nomor voucher saja tidak dapat dipakai untuk klaim.
Jaga inventaris dan PNG sebelum dibagikan. Ekspor inventaris berisi token QR,
sehingga siapa pun yang memiliki file tersebut dapat membuat tautan klaim.

## Git Bash di laptop Windows

Siapkan Node sesuai `.node-version`, Python 3, dan akses Cloudflare ke D1
staging. Jalankan dari repo. Untuk Windows, ganti `python` dengan `py -3`
bila diperlukan.

```bash
git fetch origin feature/fespang-tenant-voucher-batch
git switch feature/fespang-tenant-voucher-batch
npm ci
npx --yes wrangler@4.171.0 login
```

Gunakan hostname preview yang tercantum pada PR. Buat contoh tiga PNG
sekaligus simpan JSON inventaris untuk menjalankan batch tanpa query ulang.

```bash
PREVIEW_ORIGIN="https://feature-fespang-tenant-voucher-batch-mbpro-event-org--website.franky-11a.workers.dev"
mkdir -p .voucher-private
python scripts/generate-tenant-vouchers.py \
  --database fespang-registration-staging \
  --origin "$PREVIEW_ORIGIN" \
  --save-inventory .voucher-private/staging-inventory.json \
  --output .voucher-private/contoh \
  --sample 3
```

Setelah contoh dicek, render semua nomor dengan inventaris yang sama.

```bash
python scripts/generate-tenant-vouchers.py \
  --inventory .voucher-private/staging-inventory.json \
  --origin "$PREVIEW_ORIGIN" \
  --output .voucher-private/staging-9999

find .voucher-private/staging-9999 -maxdepth 1 -name 'FSP-V-T-A*.png' | wc -l
```

Hasil hitung yang diharapkan `9999`. Nama file mengikuti nomor voucher.
Gunakan folder output kosong. Simpan JSON dan PNG di folder privat dan jangan
commit keduanya.

## Deploy produksi

Terapkan migrasi D1 `0011_tenant_batch_vouchers.sql` dan
`0012_issue_tenant_batch_vouchers.sql` sebelum men-deploy Worker dari branch
ini. Migrasi `0010_registration_cards.sql` harus sudah diterapkan. Migrasi
0011 dapat diulang tanpa mengganti token yang sudah tersimpan. Produksi dan
staging memiliki token berbeda. Untuk batch resmi, jalankan skrip dengan
inventaris produksi dan `--origin https://mbpro-event.org` setelah deploy
serta verifikasi resmi.
