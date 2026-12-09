import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const root = process.cwd();
const read = p => fs.readFileSync(p,'utf8');
const exists = p => fs.existsSync(p);
function walk(dir) { return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]); }
const src = walk('src').filter(p=>/\.(astro|ts|css|md)$/.test(p));
const feature = 'src/features/fespang-2026';
const pageRoot = 'src/pages/events/fespang-2026';
const assets = 'public/assets/fespang-2026';
const config = read(`${feature}/event.ts`);
const pageFiles = walk(pageRoot).filter(p=>p.endsWith('index.astro'));
const pageRoutes = new Set(pageFiles.map(p=>'/'+path.relative('src/pages',path.dirname(p)).split(path.sep).join('/')+'/'));
const text = src.map(p=>read(p)).join('\n');

test('required routes and corporate routes exist',()=>{
 for (const slug of ['', 'tentang','dodol-tenjo','rekor-muri','rangkaian-acara','partisipasi','tenant','hadiah','faq','registrasi','registrasi/peserta','registrasi/tenant','check-in','peserta/dashboard','peserta/tiket','peserta/voucher','tenant/dashboard','panitia/dashboard','panitia/scanner','panitia/redemption']) {
  assert.ok(exists(path.join(pageRoot,slug,'index.astro')),slug);
 }
 for(const p of ['src/pages/index.astro','src/pages/events/index.astro','src/pages/events/[slug].astro','src/pages/404.astro','src/content/events/fespang-2026.md']) assert.ok(exists(p),p);
});
test('generic route excludes custom event; dates and venue match',()=>{
 assert.match(read('src/pages/events/[slug].astro'),/event\.id !== 'fespang-2026'/);
 const md=read('src/content/events/fespang-2026.md');
 const date=config.match(/date: '([^']+)'/)[1];const venue=config.match(/venue: '([^']+)'/)[1];
 assert.ok(md.includes(`startDate: ${date}`));assert.ok(md.includes(`venue: ${venue}`));
 assert.doesNotMatch(md,/50\.000|2,5 kilometer|roti unyil terpanjang/i);
 assert.match(config,/registrationEnabled: false/);
});
test('relative imports resolve; local Markdown images resolve',()=>{
 for (const file of src) {
  const s=read(file);
  for(const m of s.matchAll(/(?:from\s+|import\s+)["'](\.[^"']+)["']/g)) {
   const resolved=path.resolve(path.dirname(file),m[1]);
   assert.ok([resolved,resolved+'.ts',resolved+'.js',resolved+'.astro',path.join(resolved,'index.ts')].some(exists),`${file}: ${m[1]}`);
  }
  if(file.endsWith('.md')) for(const m of s.matchAll(/(?:cover:|brandLogo:|\]\()\s*(\.\.?\/[^\s)]+)/g)) assert.ok(exists(path.resolve(path.dirname(file),m[1])),`${file}: ${m[1]}`);
 }
});
test('festival asset references and data-driven assets exist',()=>{
 const fsources=walk(feature).concat(pageFiles).map(read).join('\n');
 for(const m of fsources.matchAll(/(?:asset\(\s*['"]([^'"\n]+)['"]\s*\)|\/assets\/fespang-2026\/([a-zA-Z0-9_.-]+\.(?:webp|svg|png|ics))|(?:image|icon|photo|file):\s*['"]([^'"\n]+\.(?:svg|webp|png))['"])/g)) {
  const name=m[1]||m[2]||m[3];assert.ok(exists(path.join(assets,name)),name);
 }
 for(let i=1;i<=8;i++)assert.ok(exists(path.join(assets,`ref-journey-${i}.webp`)));
 for (const f of ['01_judul_dodol_tenjo_terpanjang.svg','02_festival_pangan_2026.svg','08_tagline_pangan_lokal_kebanggaan_bersama.svg']) assert.ok(exists(path.join(assets,f)));
 assert.ok(exists('public/assets/mb-production-logo.png'));
});
test('festival route targets exist; isolated layout',()=>{
 const ftext=walk(feature).concat(pageFiles).map(read).join('\n');
 for(const m of ftext.matchAll(/url\(\s*['"]([^'"]+)['"]\s*\)/g)) {
  // CSS url is not the route helper.
  if(m[1].startsWith('/')||m[1].includes('.'))continue;
  assert.ok(pageRoutes.has(`/events/fespang-2026/${m[1]}/`),m[1]);
 }
 assert.doesNotMatch(read(`${feature}/FestivalLayout.astro`),/global\.css|BaseLayout/);
 assert.doesNotMatch(read('src/layouts/BaseLayout.astro'),/festival\.css/);
});
test('inactive portal routes fail closed and are noindex',()=>{
 const privateFiles=pageFiles.filter(p=>/\/(registrasi|peserta|panitia|check-in|tenant\/dashboard)\//.test(p.split(path.sep).join('/')));
 assert.equal(privateFiles.length,11);
 for(const p of privateFiles){assert.match(read(p),/privatePage/,p);if (!p.includes("/check-in/")) assert.doesNotMatch(read(p),/<form\b|<script\b|type="submit"/,p);}
 assert.match(read(`${feature}/components/Subpage.astro`),/noindex, nofollow/);
 assert.match(read('astro.config.mjs'),/privateRoutes/);
});
test('web manifest matches bytes and includes every runtime asset',()=>{
 const lines=read('docs/fespang-2026/WEB_ASSET_MANIFEST.csv').trim().split(/\r?\n/).slice(1);
 const listed=new Set();
 for(const l of lines){const [url,hash]=l.split(',');const file='public'+url; assert.ok(exists(file),file);assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash,file);listed.add(path.basename(file));}
 for(const file of fs.readdirSync(assets))assert.ok(listed.has(file),file);
});
test('approved assets outside deployed directory; correct labels',()=>{
 assert.ok(exists('design/fespang-2026/approved/ASSET_MANIFEST.csv'));
 assert.ok(!exists('public/design'));
 const content=read(`${feature}/content.ts`);assert.match(content,/Motor Yamaha Fino/);assert.match(content,/Sepeda Matik/);assert.doesNotMatch(content,/Venala|Mastik/);
});


test('catalogue imports its styles and supports a single event without legacy routes',()=>{
 const page=read('src/pages/events/index.astro');
 assert.match(page,/import ['"]\.\.\/\.\.\/styles\/events\.css['"]/);
 assert.match(page,/event-grid-single/);assert.match(page,/events\.length > 1/);
 assert.match(read('src/styles/events.css'),/\.events-page \.event-grid-single/);
 assert.ok(!exists('src/content/events/fespang-bogor-2025.md'));
 assert.ok(!exists('src/assets/events/fespang-2025-finale.jpg'));
 assert.doesNotMatch(text,/\/events\/fespang-bogor-2025/);
});


test('alpha3 feedback composition retains semantic journey and dedicated dodol illustration',()=>{
 for(const name of ['Participation']) assert.doesNotMatch(read(`${feature}/components/${name}.astro`),/ref-(?:journey|dodol|gow|umkm)/);
 assert.match(read(`${feature}/components/EventJourney.astro`),/<ol class="journey-trail">/);
 assert.match(read(`${feature}/components/DodolFeature.astro`),/feature-r08-dodol-alun-alun\.webp/);
 const footer=read(`${feature}/components/FestivalFooter.astro`);assert.match(footer,/40_logo_mp_kucing_oranye[\s\S]*Presented by[\s\S]*39_logo_mb_production[\s\S]*Collaboration with/);
});


test('refinement 08 uses thirteen independent reconstruction candidates',()=>{
 const card=read(`${feature}/components/JourneyCard.astro`);
 assert.doesNotMatch(card,/ref-journey-/);
 for(let i=1;i<=8;i++){const name=`journey-r08-${String(i).padStart(2,'0')}-alun-alun.webp`;assert.ok(card.includes(name));assert.ok(exists(path.join(assets,name)));}
 assert.match(read(`${feature}/components/EventJourney.astro`),/bukan dokumentasi acara/);
 const editorial=read(`${feature}/content.ts`);
 for(const n of ['pelestarian','pemberdayaan','perempuan','kebanggaan']){const f='editorial-r08-'+n+(n==='pelestarian' ? '' : '-alun-alun')+'.webp';assert.ok(editorial.includes(f));assert.ok(exists(path.join(assets,f)));}
 assert.ok(exists(path.join(assets,'feature-r08-dodol-alun-alun.webp')));
});
test('refinement 09 preserves official labels and composes the prize gallery and participation',()=>{
 const prize=read(`${feature}/components/PrizeAndProgram.astro`);
 assert.match(prize,/class="panel prize-stage"/);
 assert.match(prize,/prizes.map/);
 const participation=read(`${feature}/components/Participation.astro`);
 assert.match(participation,/participation-r09e-peserta-alun-alun\.webp/);
 assert.match(participation,/participation-r09e-tenant-alun-alun\.webp/);
 assert.match(participation,/bukan dokumentasi/);
 const footer=read(`${feature}/components/FestivalFooter.astro`);
 assert.match(footer,/stadium-scene/);
 assert.match(footer,/alun-alun-kab-bogor-footer\.svg/);
 assert.match(footer,/081111151984/);
 assert.match(footer,/href="tel:\+6281111151984"/);
});

test('refinement 09E uses five dedicated artwork assets and preserves footer correction',()=>{
 const css=read(`${feature}/festival.css`);
 assert.match(css,/R09D correction/);
 for(const n of ['prize-r09e-stage.webp','prize-r09e-umroh.webp','ornament-r09e-ribbon.webp','participation-r09e-peserta.webp','participation-r09e-tenant.webp'])assert.ok(exists(path.join(assets,n)),n);
 assert.match(css,/prize-r09e-stage\.webp/);assert.match(css,/prize-r09e-umroh\.webp/);
 assert.match(read(`${pageRoot}/index.astro`),/ornament-r09e-ribbon\.webp/);
});
test('refinement 09F uses the original brush, one ribbon and the shared Dodol photo treatment', () => {
 const css = read(`${feature}/festival.css`);
 assert.match(css, /07_ornamen_kuas_merah\.svg/);
 assert.doesNotMatch(css, /url\(['"]?\.\/tagline-leaves\.svg/);
 const home = read(`${pageRoot}/index.astro`);
 assert.equal([...home.matchAll(/ornament-r09e-ribbon\.webp/g)].length, 1);
 for (const file of [`${feature}/components/DodolFeature.astro`, `${pageRoot}/dodol-tenjo/index.astro`]) {
  assert.match(read(file), /class="feature-photo dodol-feature-photo"/);
  assert.match(read(file), /feature-r08-dodol-alun-alun\.webp/);
 }
});

test('FESPANG skips navigation and loads registration forms at runtime', () => {
 const home = read(`${pageRoot}/index.astro`);
 const subpage = read(`${feature}/components/Subpage.astro`);
 assert.match(home, /<HeroArtwork \/>[\s\S]*id="main-content" tabindex="-1"/);
 assert.match(subpage, /<\/header>[\s\S]*id="main-content" tabindex="-1"/);
 for (const kind of ['peserta', 'tenant']) {
  const registration = read(`${pageRoot}/registrasi/${kind}/index.astro`);
  assert.match(registration, /data-registration-availability/);
  assert.doesNotMatch(registration, /Registrasi belum dibuka/);
  assert.doesNotMatch(registration, /<(?:form|input|textarea|select)\b/);
 }
 assert.match(read(`${pageRoot}/hadiah/index.astro`), /showProgram=\{false\}/);
});

test('R11 reserves hero artwork space and defers below-fold editorial photos', () => {
 const hero = read(`${feature}/components/HeroArtwork.astro`);
 assert.match(hero, /alt="Dodol Tenjo Terpanjang" width="401" height="161" fetchpriority="high"/);
 assert.match(read(`${feature}/components/NarrativeCard.astro`), /class="chapter-photo" src=\{asset\(photo\)\} alt="" loading="lazy"/);
});
