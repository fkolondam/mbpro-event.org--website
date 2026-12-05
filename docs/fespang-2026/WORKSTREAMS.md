# Execution plan — delivery gates, no calendar dependencies
WS01 Creative: approve photo replacements, SVG badges, composite narrative/benefit/journey/participation variants; compare against references.
WS02 Editorial: proposal pages 2–7 for pillars and actor roles; page 8 for order of activities; no fabricated schedule, target length or record outcome. Verify food history and venue.
WS03 Public: port static prototype to Astro, reusable semantic components, desktop/tablet/mobile, accessibility and visual QA.
WS04 Registration: managed email auth, participant/tenant applications, confirmation, tickets, PDF, secure QR tokens; no activation before business rules approved.
WS05 Operations: staff RBAC, tenant review, booth assignment, check-in and redemption separate; database constraints and atomic idempotent transactions; audit log and manual lookup.
WS06 Infra: PostgreSQL, email outbox/retry, HTTPS, backups, staging, load/concurrency tests and field rehearsal.
GitHub: separate repo, small PRs, review + green CI, no live data in fixtures. Start WS04/05 in parallel once shared domain contracts are agreed.
Open decisions: quotas, fees, eligibility, kit entitlements, competition and prize rules, official MURI requirements, tenant facilities, rundown, email domain, privacy/retention, offline procedure.
