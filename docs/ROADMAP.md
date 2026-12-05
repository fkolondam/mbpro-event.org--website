# Delivery roadmap — gate-driven, not calendar-driven

No fixed waiting periods; agents can work in parallel once contracts are agreed. The event date is 20 December 2026, not a guaranteed delivery schedule.

| Gate | Scope | Acceptance / status |
|---|---|---|
| M0 | GitHub and source integration | ZIP supplied, route isolation, source tests pass; first real build and GitHub import pending |
| M1 | Public microsite visual acceptance | Replace temporary proposal crops, correct final assets, typography, desktop/tablet/mobile visual regression and keyboard QA |
| M2 | Editorial content acceptance | Organizer verifies facts, record language, source rights, schedule, terms and FAQ |
| M3 | Infrastructure | Cloudflare preview, domain/DNS, HTTPS, lockfile/CI, choose backend ADR and isolated environments |
| M4 | Registration and auth | Participant and tenant business rules, email, RBAC, schema migrations and E2E |
| M5 | Dashboard and tickets | Secure owner-scoped data, unique QR, printable tickets, tenant approval and booth workflows |
| M6 | Operations | Scanner, check-in, entitlement redemption, atomic duplicate prevention, audit and reporting |
| M7 | Event readiness | Real phone/printed QR, concurrency, load, backup/recovery, network rehearsal and staff roles |
| M8 | Enhancements / post-event | Subtle motion, extra editorial storytelling, official result update, archive and retention |

Parallel workstreams: WS01 Creative/Design, WS02 Content/Editorial, WS03 Astro Public Web, WS04 Registration/Ticketing, WS05 Operations, WS06 Infra/QA. Workstream owners submit focused PRs; supervisor checks CI and acceptance. M4–M7 are P0 before operational launch; do not make a pretty preview a substitute for working systems. Registration should not be delayed by optional cinematic enhancements once P0 gates are genuinely met.
