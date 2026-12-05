# Architecture decision record: single Astro application

## ADR-001 — one repository and one build

Accepted integration baseline: `fkolondam/mbpro-event.org--website`, one Astro root. The corporate site and event landing pages share routing, build, catalogue and domain, not necessarily CSS. This is deliberately not a nested npm project, iframe, full-page raster image, duplicate `src/pages` tree or separately deployed microsite. A dedicated static route `/events/fespang-2026/` replaces the generic slug rendering for this event only; `[slug].astro` filters it out. Markdown remains the catalogue and SEO source. `event.ts` mirrors date/venue for the dedicated event; source tests enforce alignment. The obsolete 2025 content entry is removed; its generic route is no longer generated.

## ADR-002 — visual isolation

Corporate BaseLayout loads the original corporate CSS. FestivalLayout loads the festival CSS only, separate metadata and serif font request. Static event components use meaningful HTML; repeatable content is in `content.ts` and routed through `asset()` and `url()` helpers. `design/fespang-2026/approved/` is the authoritative curated source library; `public/assets/fespang-2026/` contains selected web derivatives. SVG artwork for title and tagline is original extracted artwork; it can contain embedded raster. `WEB_ASSET_MANIFEST.csv` tracks byte hashes, source and review state. Update it when assets change. No artwork is re-generated at build time. The final flat preview is not proof of a deterministic layered poster.

## ADR-003 — static public site, transactional backend gated

The supplied project already uses static output. Preserve it for the integration milestone and use Cloudflare Pages for this static site. The registration and portal route shells do not collect data or simulate successful transactions. A full-stack Worker with static assets (Cloudflare's current recommendation for new full-stack apps), separate Worker API plus database, or managed server-side PostgreSQL API can be selected at the next P0 gate. Evaluate auth provider, email, transactional concurrency, observability, storage, and deployment before deciding. Do not mix Edge-specific runtime code into the public static build without an explicit ADR. A future same-origin `/api/fespang/v1/*` namespace should be reserved for application endpoints, not HTML pages. A Worker route can be configured for that namespace only if selected and approved; Cloudflare secrets and DB bindings remain environment-specific. No live binding is included.

## Route contract

| Route relative to `/events/fespang-2026/` | Purpose | Status |
|---|---|---|
| `/` | Immersive festival artwork, prizes, events, sponsors | Integrated public source |
| `tentang/`, `dodol-tenjo/`, `rekor-muri/` | Editorial discovery | Integrated public source |
| `rangkaian-acara/`, `partisipasi/`, `tenant/`, `hadiah/`, `faq/` | Public event information | Integrated public source |
| `registrasi/`, `registrasi/peserta/`, `registrasi/tenant/` | Registration selection and inactive form preview | No data / noindex |
| `check-in/` | Entry instructions, pending service | No data / noindex |
| `peserta/dashboard/`, `peserta/tiket/`, `peserta/voucher/` | Participant portal reserved paths | No data / noindex |
| `tenant/dashboard/` | Tenant portal reserved path | No data / noindex |
| `panitia/dashboard/`, `panitia/scanner/`, `panitia/redemption/` | Staff operations reserved paths | No data / noindex |

Noindex is not access control. Replace inactive shells with authenticated server-backed interfaces only when authorization is enforced on every API action. No sensitive data belongs in prerendered pages or `public/`.
