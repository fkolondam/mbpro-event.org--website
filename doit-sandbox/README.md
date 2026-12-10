# S02 — Doit certification (sandbox only)

Separate Worker entry: doit-sandbox/index.mjs. Never use the registration production or staging database for certification. No registration status, card, voucher, email or spreadsheet writes. Do not merge or deploy to production before review.

## Provision
Create a dedicated D1 database named fespang-doit-certification, apply schema.sql to it, and deploy a separate Worker named fespang-doit-certification using the entry above. Create a separate Wrangler config (do not overwrite the project config): main points to index.mjs, compatibility_date 2026-12-01, workers_dev true, D1 binding DOIT_SANDBOX_DB points to the newly created database. Set DOIT_MODE=sandbox, DOIT_SANDBOX_HOST to the actual deployed hostname, DOIT_ENABLED=true. Set DOIT_API_KEY (pb_test_...) and DOIT_WEBHOOK_SECRET through Worker secrets. Never use live keys or paste secrets into git/chat. Set webhook URL in Doit Developer to https://<actual-host>/api/fespang/v1/payments/doit/webhook.

## Run
Node >= project requirement. Set DOIT_MODE=sandbox and DOIT_API_KEY securely in your local shell environment.
- node scripts/doit-certification.mjs methods
- node scripts/doit-certification.mjs create FESPANG-SANDBOX-001
- If transfer is unavailable in sandbox, explicitly select qris for technical certification only: node scripts/doit-certification.mjs create FESPANG-SANDBOX-002 qris
- Simulate paid in Doit portal.
- node scripts/doit-certification.mjs expire FESPANG-SANDBOX-003 (or append qris); wait until provider sends expiration.
- Run portal webhook evaluation for invalid signature and duplicate event. Inspect receipts in dedicated D1; record actual evidence for each gate.
- npm test; npm run build; npm run verify:dist.

Webhook accepts signed events only, persists receipt before 204, deduplicates by primary key and raw body hash, rejects conflicting bodies. No timestamp cutoff in certification so provider replay remains possible; no financial effect is attached. Future production processing needs explicit replay policy, amount/reference checks, transactional state transitions, and separate secret/binding. Existing webhook receipt is not proof of verified registration payment. Never use browser callback as payment authority.

## Status
Code and tests prepared; no real credentials, deployment, provider calls or portal certification confirmed yet. Review before merge. Reference: https://doit.id/docs/
