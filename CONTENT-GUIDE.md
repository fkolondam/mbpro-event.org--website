# Event Markdown guide

Create one file per event under `src/content/events/`. The filename becomes its URL slug:

`src/content/events/nama-event.md` -> `/events/nama-event/`

Required fields are validated by `src/content.config.ts`. Start from the FESPANG example so the card and page have all metadata and image fields.

## Fields to update

- `title`, `summary`, `description`: visible text
- `seoTitle`, `seoDescription`: search/social snippets
- `status`: `ongoing` or `finished`
- `highlighted`: `true` for the featured card
- `category`, `startDate`, `venue`, `city`: catalog and event details
- `cover`, `coverAlt`, `brandLogo`: images and accessible descriptions
- `metrics`: short impact figures shown on the microsite
- `focusTitle`, `focusValue`, `focusUnit`, `focusDescription`: the event's central highlight
- `structuredData`: `Article` by default; use `Event` only when all event facts are confirmed

Write the longer event story below the frontmatter in Markdown. Commit and push to the connected production branch to publish the update.

## Dedicated event exception: FESPANG 2026
The Markdown entry is the catalog/SEO source. The custom route lives at `src/pages/events/fespang-2026/index.astro` and is excluded from `[slug].astro` static paths. Update content and components in `src/features/fespang-2026/`. Keep event.ts and Markdown metadata in sync; source tests enforce date and venue consistency. The superseded 2025 plan is removed; do not reintroduce it as an archive.
