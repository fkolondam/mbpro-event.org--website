# GitHub → Cloudflare deployment

## Baseline: Cloudflare Pages (static Astro)

The original uploaded project documents Pages; this package retains static output, so no new runtime adapter is required for the public release. Cloudflare's current docs recommend Workers for new full-stack apps; keep that choice open for the participation platform. Do not deploy an untested build or assume the selected Node/dependency versions resolve.

1. Extract and install as in README; run `npm run validate`. Commit the genuine npm lockfile. Review `git status` before first push. Initial import to `main` is appropriate only while remote has no commits. Thereafter review PRs and CI. Preview pages must not accept participant data.
2. In Cloudflare dashboard → Workers & Pages, create a Pages project using Git integration / Import an existing Git repository. Authorize only the target private repo `fkolondam/mbpro-event.org--website`. Do not use Direct Upload if you want Git-based Pages deployment later.
3. Configure root directory blank or `/`, production branch `main`, framework preset Astro (static), build command `npm run build`, output `dist`. If a preset suggests another output directory, use `dist` because `astro.config.mjs` explicitly uses static output. Set `SITE_URL=https://mbpro-event.org`. Honor `.node-version` or set `NODE_VERSION` in the build environment after verifying the version. Set separate preview variables as needed, but do not use production secrets in previews.
4. Wait for actual successful build and review generated preview URL. Test corporate homepage, events catalogue, absence of obsolete 2025 route, FESPANG landing and public subpages. Confirm `/events/fespang-2026` and its canonical `/events/fespang-2026/` resolve without redirect loops. Verify 404, robots and sitemap, images and CSS, mobile widths, and keyboard navigation.
5. Under the Pages project's Custom domains, add `mbpro-event.org`. Ensure the apex domain is correctly configured in the Cloudflare account; review existing DNS/mail records and conflicts before any change. Follow the dashboard's actual DNS instructions; do not guess an assigned pages.dev host. Verify HTTPS and redirects. Optional `www` alias/redirect requires owner approval; no change to MX/TXT records is required by this source package.
6. Deploy after visual and functional gate; production branch remains `main`. Do not turn on data collection until the backend and event-day acceptance pass.

## Settings summary

| Field | Value |
|---|---|
| Git repo | `fkolondam/mbpro-event.org--website` |
| Build | `npm run build` |
| Build output | `dist` |
| Root | repository root |
| Env | `SITE_URL=https://mbpro-event.org` |
| Production branch | `main` |

## Rollback

Record deployment URL, commit SHA, build log, and artifact hash for each production release. If the new deployment breaks public routes, use Cloudflare's previous successful deployment rollback or revert the offending Git commit and redeploy through CI. Never force-push `main` to fix a deployment. Database migration and data rollback are independent future procedures; do not restore an old DB without event operations approval. Preserve registration/ticket/redemption evidence once those systems exist.

## Official references

- https://developers.cloudflare.com/pages/configuration/build-configuration/
- https://developers.cloudflare.com/pages/get-started/git-integration/
- https://developers.cloudflare.com/pages/framework-guides/deploy-an-astro-site/
- https://developers.cloudflare.com/workers/framework-guides/web-apps/astro/
- https://developers.cloudflare.com/pages/functions/

No Cloudflare account, DNS zone or deployment was accessed while packaging this release.
