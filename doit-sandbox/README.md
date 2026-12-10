# S02 — Doit certification (sandbox only)

Use existing feature branch preview Worker and REGISTRATION_DB staging binding. No new Worker or database. No registration status, card, voucher, email or spreadsheet writes. Do not merge before review.

## Provision
Verify preview hostname and staging D1 binding in Cloudflare. Apply migrations/0090_doit_certification_receipts.sql to staging only. Set DOIT_MODE=sandbox, DOIT_SANDBOX_HOST to actual branch hostname, DOIT_ENABLED=false until deployment and migration verified. Keep test key and signing secret in branch secrets. Enable only after checks, then set webhook URL to https://<actual-host>/api/fespang/v1/payments/doit/webhook.

## Run
Node >= project requirement. Set DOIT_MODE=sandbox and DOIT_API_KEY securely in your local shell environment.
- node scripts/doit-certification.mjs methods
- node scripts/doit-certification.mjs create FESPANG-SANDBOX-001
- If transfer is unavailable in sandbox, explicitly select qris for technical certification only: node scripts/doit-certification.mjs create FESPANG-SANDBOX-002 qris
- Simulate paid in Doit portal.
- node scripts/doit-certification.mjs expire FESPANG-SANDBOX-003 (or append qris); wait until provider sends expiration.
- Run portal webhook evaluation for invalid signature and duplicate event. Inspect receipts in staging certification table; record actual evidence for each gate.
- npm test; npm run build; npm run verify:dist.

Webhook accepts signed events only, persists receipt before 204, deduplicates by primary key and raw body hash, rejects conflicting bodies. No timestamp cutoff in certification so provider replay remains possible; no financial effect is attached. Future production processing needs explicit replay policy, amount/reference checks, transactional state transitions, and separate secret/binding. Existing webhook receipt is not proof of verified registration payment. Never use browser callback as payment authority.

## Status
Code and tests prepared; no real credentials, deployment, provider calls or portal certification confirmed yet. Review before merge. Reference: https://doit.id/docs/
