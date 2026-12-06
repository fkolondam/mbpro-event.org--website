# Participation and event operations — P0 implementation contract

## Current status

Production registration remains closed. The Worker serves a Turnstile simulation for participant registration, tenant registration and the MB Production demo brief on the designated branch preview and local development. The simulation validates the challenge through Cloudflare Siteverify and stores nothing. Accounts, registration persistence, auth sessions, email, database, QR issuance, payment, check-in and redemption remain pending. No real personal information or ticket is stored or rendered in this release. `registrationEnabled: false` in event.ts is a design/implementation gate, not an authorization mechanism. Never activate the forms until server-side functionality and acceptance pass. Do not implement fake localStorage accounts, random front-end ticket numbers, public service credentials or decorative QR placeholders as production functionality.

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
