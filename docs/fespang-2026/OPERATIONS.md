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

Set `GOOGLE_SHEETS_TARGETS` to a JSON array of objects with `spreadsheetId`, `sheet`, and optionally `kind` (`peserta` by default for existing configurations). Use a separate tab per lane, including when both are in the same spreadsheet. Restrict the spreadsheet to authorized staff before exporting contacts. Enable the Sheets API in the Google Cloud project. Authorize the organizer account that can edit the destination spreadsheet. Create a dedicated worksheet tab for this environment, with row 1 labeled `Nomor pendaftaran, Waktu, Nama, Email, WhatsApp, Status awal` for PESERTA. For TENNANT, add `Nama usaha, Kota/Kabupaten, Kategori produk, Deskripsi produk, Jumlah kru, Kebutuhan booth, Daya (watt)` in G1:M1. Leave row coordinates and the tab intact. Filter views or reports can use a separate tab.

Create an OAuth web client. For manual authorization with Google's OAuth 2.0 Playground, add `https://developers.google.com/oauthplayground` as an authorized redirect URI. In the Playground settings, use your own OAuth credentials. Request `https://www.googleapis.com/auth/spreadsheets` with offline access, sign in as the organizer, review consent, and exchange the code for a refresh token. Keep the client secret and refresh token out of chat and source control. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REFRESH_TOKEN` in the isolated Worker secrets before configuring live destinations. External OAuth consent in Testing mode can expire after seven days for these scopes, so confirm the consent configuration before relying on the integration. The Worker only sends registration snapshots with raw cell values. NIK, document, and health data stay out of Sheets. The Worker never reads any spreadsheet cells and edits in Sheets are not imported to D1. Each destination has a separate delivery record. Same-record retries update the same row. IDs from the other lane can leave gaps. Keep enough rows in each receiving tab for the largest registration sequence.

When the export is configured, new registration writes schedule delivery in the background. Set a random `REGISTRATION_EXPORT_KEY` of at least 32 characters to enable the authenticated `POST /api/fespang/v1/registrations/export` replay endpoint. Send the key as a Bearer credential. It retries up to 20 pending rows per destination per call and can backfill a newly configured destination. The key is separate from Google credentials and must remain server-side.

### Private Google Drive attachment copies

R2 remains the primary document store. The Worker can copy new registrations' PNG identity attachments to a restricted Drive folder. Configure the two child folder IDs in `GOOGLE_DRIVE_PESERTA_FOLDER_ID` and `GOOGLE_DRIVE_TENANT_FOLDER_ID`. Enable Drive API in the organizer's Google Cloud project. The Google OAuth client ID and client secret are shared with Sheets, but `GOOGLE_DRIVE_REFRESH_TOKEN` is a separate grant for Drive. Keep it in preview secrets and keep the Sheets refresh token intact. Prefer `drive.file` with Google Picker to authorize the destination folders. A bare folder ID does not grant the OAuth client access to an existing folder.

The uploader checks that the destination accepts new files and rejects folders with anyone or domain-wide permissions. The file name uses `NAMA_NIK_KTP.png`. It stays in R2 private object metadata and in the restricted Drive destination. The public registration response and spreadsheet exports do not contain the file name, NIK, or Drive link.

Apply `0002_registration_drive.sql` before deploying the Worker. Successful registration creates a delivery record for an eligible attachment. A background copy runs if Drive is configured. The Worker reserves and stores a Google-generated file ID before uploading, so retries reconcile a prior successful write without creating a duplicate. Retry pending documents with authenticated `POST /api/fespang/v1/registrations/export/drive` using the existing `REGISTRATION_EXPORT_KEY`. It processes at most 10 queued items. Older attachments without the required private metadata are not queued automatically.

#### Authorize the existing folders with Google Picker

Enable Google Picker API in project `fespang-2026-mbpro-event-org`. Create a browser API key restricted to Google Picker API and the website referrer `http://localhost:8788/*`. In OAuth Playground use the existing custom OAuth client. Request only `https://www.googleapis.com/auth/drive.file`, then exchange the code for a new access token and refresh token. Keep the existing Sheets refresh token.

Run `node scripts/drive-picker.mjs` and open `http://localhost:8788`. Enter the Picker API key and the short-lived Drive **access token** there. Select each actual private child folder, checking the returned label and ID. The page keeps inputs in browser memory and sends the access token only to Google Picker. Close the page and stop the script after selection. Store the separate Drive **refresh token** and the two verified folder IDs in the designated Cloudflare Preview. Do not use the access token as a Worker secret.
