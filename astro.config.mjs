import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Static public site; transactional endpoints are a separate, gated workstream.
const privateRoutes = /\/events\/fespang-2026\/(registrasi|peserta|tenant\/dashboard|check-in|panitia)(\/|$)/;
export default defineConfig({
  site: process.env.SITE_URL || 'https://mbpro-event.org',
  output: 'static',
  trailingSlash: 'always',
  integrations: [sitemap({ filter: (page) => !privateRoutes.test(new URL(page).pathname) })],
});
