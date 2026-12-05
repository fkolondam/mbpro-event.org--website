import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root='dist';
const exists=p=>fs.existsSync(p);
const read=p=>fs.readFileSync(p,'utf8');
function walk(d){return fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);}
assert.ok(exists(root),'Run npm run build first.');
const main=['index.html','events/index.html','404.html','robots.txt','sitemap-index.xml'];
for(const f of main)assert.ok(exists(path.join(root,f)),`Missing ${f}`);
for(const src of walk('src/pages/events/fespang-2026').filter(f=>f.endsWith('index.astro'))){
 const rel=path.relative('src/pages',src).replace(/\.astro$/,'.html');const file=path.join(root,rel);
 assert.ok(exists(file),`Missing ${file}`);
 const html=read(file);
 assert.ok(html.includes('mbpro-event.org') || process.env.SITE_URL,`Canonical missing: ${file}`);
 if(/\/(registrasi|peserta|panitia|check-in|tenant\/dashboard)\//.test(src.split(path.sep).join('/')))assert.match(html,/noindex, nofollow/);
 for(const m of html.matchAll(/(?:src|href)="(\/assets\/fespang-2026\/[^"?#]+)"/g))assert.ok(exists(path.join(root,m[1].slice(1))),m[1]);
}
const hero=read(path.join(root,'events/fespang-2026/index.html'));
assert.match(hero,/Dodol Tenjo Terpanjang/);assert.match(hero,/20 Desember 2026/);assert.match(hero,/Motor Yamaha Fino/);assert.match(hero,/Sepeda Matik/);assert.doesNotMatch(hero,/Roti unyil terpanjang/i);
assert.ok(!exists(path.join(root,'design')),'Private design source must not be deployed');
console.log('Built route and asset smoke checks passed.');

assert.ok(!exists(path.join(root,'events/fespang-bogor-2025')),'Obsolete event must not be built');
const catalogue=read(path.join(root,'events/index.html'));
assert.match(catalogue,/href="\/events\/fespang-2026\/"/);
assert.doesNotMatch(catalogue,/fespang-bogor-2025/i);
for(const f of walk(root).filter(f=>/sitemap.*\.xml$/.test(f)))assert.doesNotMatch(read(f),/fespang-bogor-2025/);
