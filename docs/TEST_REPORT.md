# Integration test report — alpha.1

## Executed

- Source archive extracted; Sprint01 and approved asset library used as input.
- GitHub repository metadata retrieved via connector: private, read/write/triage/maintain/admin flags true, default branch main; branches endpoint returned `[]`. No remote writes.
- `npm test` (Node 22.16.0, npm 10.9.2): 8 tests passed, 0 failed. Tests cover route existence, exclusion of FESPANG from generic static paths, corrected date and venue, relative imports and content image paths, runtime asset references, route targets and stylesheet isolation, inactive portal restrictions and source asset manifest hashes.
- `node --check astro.config.mjs`: passed syntax check.
- `npm install --fetch-retries=0 --fetch-timeout=5000 --ignore-scripts`: failed (`EAI_AGAIN` DNS lookup for registry.npmjs.org/@astrojs%2fsitemap). Original dependency pins and Node requirement retained; no lockfile generated.

## Not executed / not accepted

- Astro compile/build and generated HTML verification; `npm run build` requires successful dependency installation. Source tests do not prove compilation, rendering, or asset fidelity.
- Real browser visual QA, accessibility audit, responsive layout check and performance tests. Google Fonts network availability not verified. Temporary proposal photo crops require further review.
- GitHub Actions CI, Cloudflare preview/deployment and domain/DNS/HTTPS. No Cloudflare access used.
- Authenticated registration/QR/dashboard/redemption, database concurrency, event-day operations: not implemented.

## Reproduce locally

Use Node matching `.node-version` and `package.json`. From repo root run `npm install`, `npm run validate`, `npm run preview`. Commit genuine lockfile after successful installation. If inherited package versions cannot resolve, verify actual supported versions and update dependencies in a focused infrastructure PR; do not bypass engine constraints blindly. Check both the existing corporate routes and `/events/fespang-2026/`, all public subpages, disabled portal states and 404. Review at 320/375/430/768/1024/1440 viewport widths. For every visual change capture screenshots and compare with `design/fespang-2026/recreated-poster.png`; review source crops and artwork readability. Enable production services only after separate backend acceptance.

## Alpha.2 catalogue correction
- Import event CSS, remove obsolete 2025 content and cover, and use a responsive single-event composition.
- Source package checks: 9 passed. Remote CI and browser review required before production acceptance.
