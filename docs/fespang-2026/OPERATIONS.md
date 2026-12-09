# Participation and event operations — P0 implementation contract

## Current status

Production registration remains closed. The Worker serves a Turnstile simulation for participant registration, tenant registration and the MB Production demo brief on the designated branch preview and local development. The participant and tenant previews validate tokens through Cloudflare Siteverify and persist synthetic test records to isolated D1 and R2 resources. The corporate brief simulation validates the challenge without storing a record. Accounts, verified contact sessions, real registration, email, QR issuance, payment, check-in and redemption remain pending. No real personal information or ticket is stored or rendered in this release. `registrationEnabled: false` in event.ts is a design/implementation gate, not an authorization mechanism. Never activate the forms until server-side functionality and acceptance pass. Do not implement fake localStorage accounts, random front-end ticket numbers, public service credentials or decorative QR placeholders as production functionality.

## Turnstile preview

Use the stable branch preview URL for `feature/fespang-registration-foundation` or run the built site with Wrangler locally. The forms use Cloudflare's official test credentials in the simulation. Test credentials do not demonstrate a real anti-bot challenge. To test real challenge enforcement on preview, bind `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` as a pair, and authorize the stable preview hostname on that widget. Only the site key reaches the browser. The Worker checks both the hostname and the form action with real credentials. The production host and other preview hosts cannot access these simulation endpoints.

After organizer sign-off, design and implement the registration data model and verified-email flow in an isolated environment. Use the same Siteverify contract with real credentials, hostname and action validation before accepting a production submission. Apply it to each new public form, including verification requests. Production registration also needs capacity enforcement, privacy notice, retention settings and the acceptance tests below.

## Pending organizer decisions

- Participant categories, eligibility, cost, quota, consent and required minimal fields.
- Tenant categories, booth capacity, prices, review/approval process and crew limits.
- Activity enrollment, meal contest rules, doorprize and Umroh eligibility/terms.
- Kit and goody bag entitlement types, quantities, stock, redemption conditions and override rules.
- Record category, target length, verification status, confirmed program times.
- Email sender/domain, identity provider, venue connectivity, staff roles, data retention and privacy notice.

## Proposed domain and state transitions

`events`, `users`, `registrations`, `participants`, `tenants`, `tenant_members`, `booths`, `activities`, `activity_registrations`, `tickets`, `check_ins`, `entitlement_types`, `entitlements`, `redemptions`, `email_deliveries`, `staff_roles`, `announcements`, `audit_logs`.

Participant registration: draft -> submitted -> email_verified -> confirmed / rejected / cancelled. Tenant registration additionally supports under_review -> changes_requested -> approved / rejected. Entitlements are issued by a server only when approved and according to a versioned rule. Staff can record check-in and redemption only on authorized, valid tickets. Attendance does not imply redemption. Check-in is unique per event/registration; redemption is bounded by issued quantity and must be transactional. Revoke/reissue invalidates old QR token and creates audit event. States and transitions require organizer sign-off before schema migration.

## Planned endpoints (contract, not active routes)

All API mutations are same-origin, server-validated, rate limited, authenticated where appropriate, and return no-store. Use `/api/fespang/v1/` as the proposed namespace.

| Action | Authorization | Method |
|---|---|---|
| Create registration | Public, abuse protection and verified email flow | POST registrations |
| Begin/complete verification | Email token, expiry, replay protection | POST auth/request, auth/verify |
| Read personal dashboard/tickets | Authenticated owner scoped to event | GET me, me/tickets |
| Review tenant | Tenant coordinator, server authorization | POST tenants/{id}/decision |
| Assign booth / issue crew passes | Authorized staff | POST tenants/{id}/booth, passes |
| Validate QR | Check-in or redemption staff | POST tickets/validate |
| Confirm check-in | Check-in staff, atomic unique insert | POST check-ins |
| Confirm redemption | Redemption staff, atomic entitlement decrement | POST redemptions |
| Revoke / reissue ticket | Supervisor, audited | POST tickets/{id}/reissue |
| Reports | Staff role, scoped export | GET reports |

Use a cryptographically random opaque token (>=128 bits), store a hash, do not put PII or sequential public ID in QR. Tickets can be saved as PNG/PDF and printed once production QR library and test cases are in place. Keep quiet zone/contrast and do not stylize the QR modules. Never log raw tokens, secrets or sensitive PII. Email links expire; token use is single-use; session cookies secure, HttpOnly, same-site, CSRF protection where required. Do not use QR as sole authorization to redeem; authorized staff session plus event-scoped eligibility checks. Ticket validation alone must not mutate stock or attendance.

Database constraints and transaction isolation must protect against two staff members scanning the same ticket concurrently. Idempotency keys, unique constraints, server-side entitlement limits and audit records are required. Email retry/outbox must not duplicate registrations. Scope RBAC by event; staff roles: administrator, registration officer, tenant coordinator, check-in officer, redemption officer, supervisor. Apply least privilege. Private files need signed access, restricted uploads, retention and deletion policy. No shared admin credentials.

## Acceptance tests before activation

- Registration submission retries and capacity boundaries; email verification expiry and replay; ownership isolation; tenant review and role boundaries.
- QR generation, print and screen scan on actual phones; expired/revoked token refusal; same ticket scanned twice or concurrently records one attendance.
- Entitlement redemption atomic concurrency with audit; repeated or excessive claims rejected; failure recovery and supervisor override audited.
- Production/preview isolation, secret handling, backup and restore, email delivery, privacy and data retention, staff training and venue network testing.
- Offline strategy: no unrestricted offline redemption across multiple devices. Prefer online checks, controlled manual fallback and auditable reconciliation when connectivity fails.

These are design/acceptance requirements; no production readiness is implied. Select backend architecture in an ADR, implement test-first migrations, then enable routes under review. Keep public Astro art unchanged while integrating services.

## Registration storage preview

The participant and tenant forms use Worker endpoints, isolated Cloudflare D1 and a private R2 bucket. Only synthetic identities and the generated sample image are accepted on this branch preview and on localhost. The production host has no registration write route or storage bindings. To run locally, build Astro, apply migration `0001_registrations.sql` with Wrangler's `--local` and `--env registration-local` options, then run `wrangler dev --env registration-local`. Use `.dev.vars.registration-local` or an ignored `.env.registration-local` for local credentials.

D1 is authoritative. The event and registration lane scope a unique HMAC fingerprint of the NIK. The preview fallback key is for synthetic data only. Production needs a stable secret and a separate database and R2 binding. Database defaults leave capacities and the participant fee unset. The submit flow persists a pending-review record and a private document, returns a registration number, and shows it as a QR reference. The participant receipt shows the configured fee or an unset fee. It does not confirm a payment or issue an admission ticket. Email verification, staff review, real-document acceptance rules, payment, and QR check-in need separate activation and testing. Each registration lane records the WhatsApp number for follow-up by its organizer team. There is no WhatsApp OTP requirement.

### Google Sheets recipient setup

Set `GOOGLE_SHEETS_TARGETS` to a JSON array of objects with `spreadsheetId`, `sheet`, and optionally `kind` (`peserta` by default for existing configurations). Use a separate tab per lane, including when both are in the same spreadsheet. Restrict the spreadsheet to authorized staff before exporting contacts. Enable the Sheets API in the Google Cloud project. Authorize the organizer account that can edit the destination spreadsheet. Use the column order documented in Manual transfer and payment review. Leave row coordinates and tab names intact. Filter views or reports can use a separate tab.

Create an OAuth web client. For manual authorization with Google's OAuth 2.0 Playground, add `https://developers.google.com/oauthplayground` as an authorized redirect URI. In the Playground settings, use your own OAuth credentials. Request `https://www.googleapis.com/auth/spreadsheets` with offline access, sign in as the organizer, review consent, and exchange the code for a refresh token. Keep the client secret and refresh token out of chat and source control. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REFRESH_TOKEN` in the isolated Worker secrets before configuring live destinations. External OAuth consent in Testing mode can expire after seven days for these scopes, so confirm the consent configuration before relying on the integration. The Worker only sends registration snapshots with raw cell values. NIK, document, and health data stay out of Sheets. Payment review is the only spreadsheet data the Worker reads back into D1. Each destination has a separate delivery record. Same-record retries update the same row. IDs from the other lane can leave gaps. Keep enough rows in each receiving tab for the largest registration sequence.

When the export is configured, new registration writes schedule delivery in the background. Set a random `REGISTRATION_EXPORT_KEY` of at least 32 characters to enable the authenticated `POST /api/fespang/v1/registrations/export` replay endpoint. Send the key as a Bearer credential. It retries up to 20 pending rows per destination per call and can backfill a newly configured destination. The key is separate from Google credentials and must remain server-side.

### Private Google Drive attachment copies

R2 remains the primary document store. The Worker can copy new registrations' PNG identity attachments to a restricted Drive folder. Configure the two child folder IDs in `GOOGLE_DRIVE_PESERTA_FOLDER_ID` and `GOOGLE_DRIVE_TENANT_FOLDER_ID`. Enable Drive API in the organizer's Google Cloud project. The Google OAuth client ID and client secret are shared with Sheets, but `GOOGLE_DRIVE_REFRESH_TOKEN` is a separate grant for Drive. Keep it in preview secrets and keep the Sheets refresh token intact. Prefer `drive.file` with Google Picker to authorize the destination folders. A bare folder ID does not grant the OAuth client access to an existing folder.

The uploader checks that the destination accepts new files and rejects folders with anyone or domain-wide permissions. All attachment names use `REGISTRATION_ID__NAME__DOCUMENT_TYPE.png`, with `01-KTP`, `02-BUKTI-PEMBAYARAN` and `03-DOK-LAIN` as suffixes. The ID groups files by registration and the name is searchable. NIK is excluded from the file name. It stays in R2 private object metadata and in the restricted Drive destination. Public registration responses do not contain file names, NIK, or Drive links. The restricted staff spreadsheet contains Drive links to uploaded attachments. Those links do not change file sharing.

Apply `0002_registration_drive.sql` before deploying the Worker. Successful registration creates a delivery record for an eligible attachment. A background copy runs if Drive is configured. The Worker reserves and stores a Google-generated file ID before uploading, so retries reconcile a prior successful write without creating a duplicate. Retry pending documents with authenticated `POST /api/fespang/v1/registrations/export/drive` using the existing `REGISTRATION_EXPORT_KEY`. It processes at most 10 queued items. Older attachments without the required private metadata are not queued automatically.

#### Authorize the existing folders with Google Picker

Enable Google Picker API in project `fespang-2026-mbpro-event-org`. Create a browser API key restricted to Google Picker API and the website referrer `http://localhost:8788/*`. In OAuth Playground use the existing custom OAuth client. Request only `https://www.googleapis.com/auth/drive.file`, then exchange the code for a new access token and refresh token. Keep the existing Sheets refresh token.

Run `node scripts/drive-picker.mjs` and open `http://localhost:8788`. Enter the Picker API key and the short-lived Drive **access token** there. Select each actual private child folder, checking the returned label and ID. The page keeps inputs in browser memory and sends the access token only to Google Picker. Close the page and stop the script after selection. Store the separate Drive **refresh token** and the two verified folder IDs in the designated Cloudflare Preview. Do not use the access token as a Worker secret.

### Production KTP handling

Use the server-side Images binding `REGISTRATION_IMAGES` for real JPEG and PNG identity attachments. The Worker uses a repeated diagonal “Untuk registrasi kegiatan Fespang 2026” overlay and creates a PNG before saving the document. The production validator must pass document bytes to `saveRegistration`. Only the resulting PNG can be written to private R2 and delivered by the Drive exporter. Reject a production submission if processing fails. Keep the original upload in request memory and exclude it from logs, Sheets and D1. Preserve the supplied sample image for the synthetic preview.

Retain the KTP images through H+7 in Asia/Jakarta and remove them from both private R2 and Drive by the end of that day. For the event on 20 December 2026, the end-of-day cutoff is 28 December 2026 at 00:00 WIB (27 December at 17:00 UTC). Apply migration `0003_document_retention.sql` and configure `REGISTRATION_KTP_DELETE_AT=2026-12-27T17:00:00.000Z` in production only. Configure a Worker Cron Trigger to run the scheduled handler at the cutoff and recheck for incomplete deletions afterwards. The Worker stops accepting registration uploads and starting new Drive uploads two minutes before the cutoff to allow in-flight transfers to finish. The scheduled job deletes R2 objects and their tracked Drive copies in batches, retries incomplete deletions, and records completion separately from registration status. Verify the actual production credentials can delete a synthetic Drive file before opening registrations. Check separately for any manually downloaded or copied KTP images that the Worker cannot track.

#### Draf pemberitahuan privasi registrasi FESPANG 2026

PT Metro Berlian Production menggunakan data yang Anda kirim untuk memproses pendaftaran FESPANG 2026, memeriksa identitas, menghubungi Anda mengenai pendaftaran, serta mengelola pembayaran dan penyerahan kit bagi peserta yang memenuhi ketentuan acara.

Formulir meminta nama, NIK, foto KTP, email, dan nomor WhatsApp. Formulir peserta juga meminta pernyataan kesehatan. Formulir tenant meminta informasi usaha, jumlah kru, dan kebutuhan booth. Jika pembayaran diperlukan, panitia memproses informasi dan bukti pembayaran yang Anda kirim untuk mencocokkannya dengan pendaftaran. Unggah lampiran JPG atau PNG dengan ukuran maksimal 1 MB per file.

Foto KTP diberi watermark “Untuk registrasi kegiatan Fespang 2026”. Salinannya disimpan di server dengan akses terbatas kepada petugas panitia yang berwenang. Foto KTP disimpan sampai akhir hari ketujuh setelah acara. Data pendaftaran selain foto KTP disimpan sampai 30 hari setelah acara.

Untuk meminta akses, koreksi, atau penghapusan data pribadi, hubungi panitia di 081111151984 (Oktav). Panitia dapat meminta informasi yang diperlukan untuk memverifikasi bahwa permintaan berasal dari pemilik data.

#### Keputusan sebelum menerbitkan pemberitahuan

Gunakan 30 hari setelah acara sebagai titik awal rancangan retensi data selain foto KTP. Tetapkan dasar pemrosesan bersama penanggung jawab data panitia, termasuk untuk foto KTP dan pernyataan kesehatan, sebelum naskah publik dipasang. Unggah bukti bayar adalah langkah operasional pembayaran. Mulai proses redeem hanya bila status pembayaran telah dikonfirmasi melalui sumber pembayaran yang dapat diverifikasi. Panitia mencocokkan bukti dengan mutasi rekening sebelum menulis Paid. Pemeriksaan hak redeem dan notifikasi email masih perlu diimplementasikan. Tentukan penghapusan data 30 hari untuk setiap penyimpanan yang menerima data tersebut.

The live form is restricted to `mbpro-event.org` and enabled only with `REGISTRATION_LIVE=true` once the required production bindings, OAuth secrets, Turnstile keys, KTP cutoff and the approved privacy notice are present. Set `REGISTRATION_NOTICE` to the approved plain text and `REGISTRATION_NOTICE_VERSION` to its version. The form records acknowledgement and the version with the registration. If the organizer chooses consent as the legal basis, use explicit consent language and obtain that consent in the form before enabling live registration. Test the real Turnstile and watermark path with synthetic data. The live H+7 deletion rehearsal is tracked as deferred.


### Manual transfer and payment review

Both lanes save registration first and return awaiting payment. A lane-specific HttpOnly session cookie resumes the registration in the same browser for up to 30 days. The separate payment form accepts JPEG or PNG proof, maximum 1 MB. After proof is stored, the form is replaced by payment status. Set `REGISTRATION_BANK`, `REGISTRATION_BANK_ACCOUNT`, `REGISTRATION_BANK_HOLDER`, `REGISTRATION_FEE_IDR` (participant) and `REGISTRATION_TENANT_FEE_IDR` (tenant). The sample BCA number `0101010101` is blocked on the public form. Use the verified company number before launch.

Use these recipient headers before deploying. Column A is the D1 submission timestamp, exported as ISO 8601 text with the WIB offset (+07:00). Edits in the spreadsheet cannot change it in D1.

- PESERTA A:I · Timestamp, Waktu (WIB), Nama, Email, WhatsApp, Nama Rekening, Bukti Pembayaran, Status awal, Nomor pendaftaran. Staff review uses J (Status Pembayaran) and K (Verifikasi Admin). Use L (Foto KTP) and M (Foto Dok lain).
- TENNANT A:L · Timestamp, Nama UMKM / Brand, Nama PIC, Nomor WhatsApp, Kota / Cabang, Kategori UMKM, Produk yang Dijual, Nama Pemilik Rekening, Bukti Pembayaran, Status awal, Email, Nomor Pendaftaran. Staff review uses M (Status Pembayaran) and N (Verifikasi Admin). Use O (Foto KTP PIC) and P (Foto Dok lain). Delete the three obsolete columns L–N from the old layout together so the existing data shifts into these positions.

Apply `0004_registration_payments.sql` `0005_drive_attachments.sql` `0006_sheet_rows.sql` and `0007_registration_sessions.sql` on production and staging before deployment. Each uploaded file gets its own retryable Drive job. Other documents are optional; each attachment is limited to 1 MB. The Worker writes confirmed private Drive links for KTP, payment proof and other documents. KTP cleanup remains H+7. Tracked payment proof and other document cleanup is H+30. The Worker writes the private proof link and registration number, leaving the review column to staff. Protect all other columns and restrict review-column edits to authorized reviewers. Configure `REGISTRATION_PAYMENT_REVIEW_SHEET` and `REGISTRATION_TENANT_PAYMENT_REVIEW_SHEET` as `spreadsheetId:worksheetName`. Review proof using the private Google Drive links in the spreadsheet. Share the Drive folders with authorized reviewers only. Finance checks the transfer and sets `Sudah Bayar`. Admin sets `Disetujui` after reviewing the registration. The server requires both values before promoting the payment to its final status. The Worker reads decisions every five minutes, matches the registration number and updates D1 once. Participants and tenants can reopen their registration page in the same browser to see the current status. Cross-device access is pending. See Cards and lottery vouchers for email activation.

The organizer-provided REFERENSI capture defines Kategori UMKM and Kebutuhan Listrik for the public tenant form. Kota / Cabang remains free text. Status Pembayaran, Verifikasi Admin and PIC Internal are staff fields.

The export appends a numeric Nominal Pendaftaran (IDR) column after the existing columns in each tab, normally PESERTA N and TENNANT Q. It uses the amount stored with the registration session, before proof is uploaded. Existing review columns keep their positions. A legacy record without a saved amount leaves the cell empty.

New exports reserve the first empty row in each destination independently. Allocated rows are reused for retries, and payment review follows that allocation. Previously exported records retain their original row reference. Keep managed tabs in place; use filter views rather than moving rows.

On preview, the browser workflow uses only synthetic identity documents and the supplied synthetic payment proof. Real payment instructions appear only for live registrations. The Sheets row is first exported as awaiting payment, then updated with the proof link after Drive confirms upload.


### Cards and lottery vouchers

Apply `0010_registration_cards.sql` to the target D1 before deploying the Worker. The migration backfills the standard card and voucher for registrations already marked paid. Each subsequent paid transition issues one pair in the same SQLite transaction. The session endpoint only exposes credentials for an authenticated, paid registration. The paid receipt and email attachments use the same full PNG renderer. Both PNGs feature a repeating diagonal FESPANG logo watermark. Registration cards include the registrant name, number, and WIB registration time.

Scheduled processing archives both QR images in D1. Email delivery requires `REGISTRATION_SEND_CARD_EMAILS=true`, the `REGISTRATION_CARD_MAIL` binding, and `REGISTRATION_CARD_STAFF_RECIPIENTS` set as a Worker secret containing two distinct, comma-separated addresses verified in Cloudflare. The sender is `info-fespang2026@mbpro-event.org`. The two staff inboxes receive the same notification and both PNGs. The line “Email ditujukan ke pendaftar” shows the address from that registration. Staff forward the message and both attachments to that address manually. The BCA bonus requires a separate staff decision column, which is not part of the current sheet layout.

The voucher QR contains a random opaque token. The staff page at `/events/fespang-2026/check-in/` checks the token against paid registrations. Configure a random `REGISTRATION_VOUCHER_STAFF_KEY` of at least 32 characters as a Worker secret before using the staff page. The page verifies validity and does not redeem or consume a voucher.
