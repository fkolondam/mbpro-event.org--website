# Multi-agent development contract

Repository: `fkolondam/mbpro-event.org--website`. One Astro root. Production branch `main`; use feature branches in the same repo. Avoid touching unrelated files. No direct production merge after initial bootstrap; merge only after CI green and supervisor review. One focused PR per feature, coordinate overlapping files with lead.

Read README, docs/ARCHITECTURE.md, docs/ROADMAP.md, docs/TEST_REPORT.md, docs/fespang-2026/VISUAL_CONTRACT.md, CONTENT_SOURCES.md and OPERATIONS.md before taking work. Do not substitute a new generic template, framework or art style. User approved continuous poster-first visual composition (no excess whitespace or block layouts in artistic areas), native heritage typography, original title and tagline art, modular assets, reusable composites and responsive art direction. Transactions may be functional/minimally decorated.

## Ownership / write boundaries

- Creative: `design/fespang-2026/`, `public/assets/fespang-2026/`, design guides and asset manifest. Keep approved originals immutable; new candidates use separate names and review status. No opaque replacement of brand marks.
- Content: `src/features/fespang-2026/content.ts`, `event.ts`, editorial page content and `src/content/events/fespang-2026.md`; coordinate shared data. Never invent verified record/target or operational rules.
- Public frontend: FestivalLayout, festival.css, public Astro components/routes only. Keep MB Production BaseLayout and corporate CSS isolated. Do not change the 2025 archive without separate authorization.
- Registration/ticketing: portal route shells and future backend interfaces; authentication, email and ownership contracts first.
- Operations: staff route shells, future scan/entitlement services, DB constraints and audit evidence; coordinate with registration on ticket/domain contracts.
- Infrastructure/QA: package versions, CI, deployment docs, test scripts, environment config and approved migrations; never commit production secrets, tokens, real participant data or deploy without gate.

Before PR: run `npm test`, `npm run build`, `npm run verify:dist`; capture desktop and mobile screenshots for visual changes. Report unavailable tests and blockers; never mark unexecuted tests passed. Check new routes and assets, update manifest hashes and docs. Keep registration disabled until secure backend gates pass. CI currently bootstraps `npm install` only until a genuine lockfile is committed, then uses `npm ci`.

Handoff: share branch/commit SHA, changed scope, test evidence, blockers, open decisions and next atomic slice. Lead integrates only reviewed, non-conflicting branches.
