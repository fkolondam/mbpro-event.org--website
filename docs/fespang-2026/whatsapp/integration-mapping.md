# FESPANG WhatsApp notification service — integration mapping (Phase 0)
Status: draft for owner approval, 2026-12-19 WIB. Based on WhatsApp Notification Service Technical Design v1.0 and read-only inspection of main. No production enablement or billing. Public repo: do not commit new phone number, credentials, test recipients, or participant data.

## Existing implementation vs proposed interface

| Concern | Evidence in main | Adapter / gap |
|---|---|---|
| Runtime | package.json, wrangler.jsonc, worker/index.mjs: Astro static assets plus Cloudflare Worker JS, D1, private R2, Cloudflare email, cron | Keep a logical module under worker/whatsapp; no new framework or separate DB service for MVP. |
| Owner | worker/registrations.mjs: registrations(event, kind, id, whatsapp, status); peserta and tenant | Scope each verified binding to event + registration ID + kind; initial participant scope proposed, tenant expansion only after decision. Never query all records by a phone. |
| Contact | worker/registration-contact.mjs strips separators and accepts optional plus, 8–16 digits; not strict E.164 | Add explicit domestic/country-aware canonicalization adapter for WA; refuse ambiguous/invalid numbers; no destructive rewrite. |
| Payment | worker/registration-sessions.mjs: no payment row => awaiting_payment; proof upload inserts registration_payments; worker/payments.mjs: pending_payment_verification -> paid only on matching Sheet registration ID, Sudah Bayar + Disetujui, not cancelled | Read authoritative D1 status; no new invoice gateway. No proven due_at or refund/chargeback contract; no invented deadlines or state transitions. PR #15 Doit sandbox is independent. |
| Artifacts | registration_cards joined to paid registration; worker/registration-card-delivery.mjs renders PNGs and archives QR; tenant_batch_vouchers supplies reserved-voucher mapping | Reuse issuer and authoritative voucher mapping without issuing, allocating, renumbering or activating voucher via bot. Review exact artifact lifecycle in migrations. |
| Access | worker/registration-sessions.mjs: hashed token in per-kind HttpOnly cookie, 30-day max age; index.mjs checks paid for card.png | Activation token minted from authenticated owner session, independent hash, 15 min TTL and matched registered number; never give cookie/session token/QR in WA. Existing recovery branch has different contract; do not silently broaden recovery access. Card/QR access via separately reviewed ownership-checked portal; preserve existing email-only QR policy if applicable. |
| Email | main card delivery uses Cloudflare email to two staff inboxes for forwarding; feature/fespang-notification-engine has recovery routes not present in current main | Existing email behavior remains intact. Do not assume N01–N04 direct recipient delivery is already merged. Confirm deployed revision and coordinate notification-engine work; reuse verified fallback with stable dedupe, not a second email sender. |
| Schedules | worker/index.mjs has cron lanes for Sheets/Drive/payment/card delivery; 5-min payment sync and card lane, 1-min rendered Drive export | WA inbox durable write + dispatch separate from critical registration cron. Evaluate Queue producer/consumer vs D1 durable outbox + scheduled drain; cron alone cannot meet 3s bot target. |
| Deployment | wrangler.jsonc production and preview D1/R2 distinct, Worker-first existing API routing | Add dedicated webhook route and Worker-first matcher; isolated preview, synthetic fixtures, no production secrets or sends, Cloudflare build/validation (no GitHub Actions). |

## Proposed implementation sequence (not enabled)
- S01 foundation: add default-off flags, additive D1 migration (namespaced WA inbox/sender metadata, unique external event IDs), bounded raw request body, verify GET and HMAC SHA-256 POST before parse, validate WABA/phone ID, batch ingest atomic/ACK only after persistence, mock provider, tests T01–T04. Receiver enable separate from outbound kill switch so outstanding status reconciliation survives suspension. No real sends.
- S02 pull: opt-in proof, one-time activation matched to registered phone, BSUID verified aliases, STOP, CSW timestamp monotonic, deterministic MENU/STATUS/BAYAR/BANTUAN plus scoped selection. Single consolidated reply, no sensitive output until binding and consent. Portal/artifact access only after ownership gate. Real Meta test number canary allowlist.
- S03 payment/artifact bridge: additive transaction-safe outbox or idempotent authoritative reconciliation after migration audit; recheck D1 paid/cancelled and ready state; no modification of reserved voucher flow. Keep existing email independent. Reminder email default; no WA push until approval.
- S04 dispatch/ledger: atomic D1 batch/conditional writes and reservation CAS; exact integer fixed-point IDR (1/10000 rupiah), per sender/calendar month across events, rate version + market, separate accepted/delivered accounting, UNKNOWN never blindly resent, no paid sends before cap/rate approval. Test D1 races against real preview runtime. 
- S05 ops and launch: secret isolation, webhook/subscription, verified account/display name/billing, current rate card, template classification, delivery callback, load/canary/reconciliation, rollback.

## Candidate paths (subject to full tree/migration audit)
- New worker/whatsapp/* modules and scripts/whatsapp-*.test.mjs.
- Additive migrations/NNNN_wa_*.sql, sequence chosen after checking other branches. No destructive schema changes.
- Minimal shared changes: worker/index.mjs route/scheduled or queue dispatch; wrangler.jsonc Worker-first path and isolated bindings; actual registration UI only in S02 after authorization review.
- Do not touch assets or voucher issuer, registration ID scheme, or payment approvals. No modifications to notification-engine or Doit branches.

## Defaults for approval
- Official Meta Cloud API direct, deterministic command routing, test sender first. New dedicated production number configured out of git.
- HYBRID_ECONOMY architecture, start on pull only for canary; WA_ENABLED=false, paid cap=0, utility push off, voucher content/links off pending policy and access review. Existing web and email unchanged. Rates and free quota in v1.0 are planning assumptions pending verified Meta pricing/account data.
- Scope participants first; tenant optional after owner decision. Multi-event scope structurally preserved.
- One contextual reply; no AI/marketing/OTP. Never let WA failure block registration, payment or existing artifact issuance.

## Open gates / remaining discovery
1. Confirm actual deployed Worker revision vs main and feature/fespang-notification-engine (recovery/N01–N04), coordinate shared files before code writes.
2. Full repository tree, migrations and tests not yet audited: connector read named files but local git clone unavailable due TLS certificate trust error. Audit triggers, artifact revocation, migration numbering and test harness before S01 schema/code. No tests executed in this read-only discovery.
3. Confirm owner preference participant vs tenant, max paid monthly/event cap, and event traffic. Until approved no paid messages; no reminder schedule change.
4. Confirm secure link policy: email-only QR guardrail vs proposed portal link after independent ownership proof, plus Meta policy review of voucher/undian. Default: no QR/voucher via WA.
5. Onboard Meta business portfolio/app/test sender, verify number can receive SMS/voice, check display name, WABA ID, phone resource ID, supported pinned Graph API version and actual billing rate card/timezone. No token/PIN/OTP in chat or git.
6. Cloudflare preview-only tests before merge: npm test, npm run build, npm run verify:dist; plus signed webhooks, replay, invalid signature, D1 failure and default outbound off. Production is gated separately.
