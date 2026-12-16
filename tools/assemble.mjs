#!/usr/bin/env node
// Assembles the deployable site root from the lab pieces (_lab/hero, _lab/journey, _lab/sw*.js) into
//   /hero  /journey (frames, live3d)  /sw.js  /sw-register.js
// copying ONLY runtime files (no .br/.gz, no _live_src/_baseline/_shots/_perf, no plate webp sequences, no tools), then stamps one
// content version into journey/journey.json ("version", appended as ?v= to frame URLs) and sw.js (cache name).
// Safe to re-run after the lab changes:   node tools/assemble.mjs [--dry]      then   node tools/build-index.mjs
import { readdirSync, statSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LAB = join(ROOT, '_lab');
const DRY = process.argv.includes('--dry');
const plan = new Map();                                   // dst (relative to ROOT, posix) -> src (absolute)
const add = (src, dst) => plan.set(dst, src);
const walk = (dir, f = () => true) => { const out = []; if (!existsSync(dir)) return out; for (const n of readdirSync(dir)) { const p = join(dir, n), s = statSync(p); if (s.isDirectory()) out.push(...walk(p, f)); else if (f(p)) out.push(p); } return out; };
const rel = (p, base) => relative(base, p).split(sep).join('/');
const compressed = p => /\.(br|gz)$/.test(p);

// hero
for (const f of ['hero.css', 'hero.js', 'plate_16x9_1200.webp', 'plate_16x9_2400.webp', 'plate_9x16.webp', 'mask_16x9.webp', 'mask_9x16.webp', 'asim.webp', 'asim_hijab_mask.webp'])
  add(join(LAB, 'hero', f), 'hero/' + f);

// journey
const J = join(LAB, 'journey');
for (const f of ['gl.js', 'journey.js', 'journey.css', 'journey.json', 'butterflies.js', 'decoder.worker.js']) add(join(J, f), 'journey/' + f);
for (const p of walk(join(J, 'frames', '_butterflies'), p => !compressed(p))) add(p, 'journey/frames/_butterflies/' + rel(p, join(J, 'frames', '_butterflies')));
const realms = JSON.parse(readFileSync(join(J, 'journey.json'), 'utf8')).realms.map(r => r.id);
for (const id of realms) {
  const d = join(J, 'frames', id);
  for (const f of ['manifest.json', 'd.ivf', 'p.ivf']) if (existsSync(join(d, f))) add(join(d, f), `journey/frames/${id}/${f}`);
  for (const p of walk(join(d, 'fb'), p => !compressed(p))) add(p, `journey/frames/${id}/fb/` + rel(p, join(d, 'fb')));
  add(join(d, 'live_src', 'live.json'), `journey/frames/${id}/live_src/live.json`);          // camera + butterfly paths; the plate .webp sequences and wind/ are NOT loaded at runtime (live.json has no "files")
  const lj = JSON.parse(readFileSync(join(d, 'live_src', 'live.json'), 'utf8'));
  if (lj.files) for (const k of Object.values(lj.files)) for (const p of walk(join(d, 'live_src', k.dir), p => !compressed(p))) add(p, `journey/frames/${id}/live_src/${k.dir}` + rel(p, join(d, 'live_src', k.dir)));
}
// live3d (three.js world): code, vendor, tier, realm index and the built dist/<realm>; not the raw realms/ export, tools or shots
const L = join(J, 'live3d');
for (const f of ['live3d.js', 'post.js', 'shaders.js', 'tier.js', 'realms.json']) add(join(L, f), 'journey/live3d/' + f);
for (const p of walk(join(L, 'vendor'), p => !compressed(p))) add(p, 'journey/live3d/vendor/' + rel(p, join(L, 'vendor')));
for (const p of walk(join(L, 'dist'), p => !compressed(p))) add(p, 'journey/live3d/dist/' + rel(p, join(L, 'dist')));
// service worker (root scope)
add(join(LAB, 'sw.js'), 'sw.js'); add(join(LAB, 'sw-register.js'), 'sw-register.js');

// version: hash of every shipped heavy file name + size (frames, live3d dist, vendor, hero images)
const h = createHash('sha1'); let bytes = 0;
for (const [dst, src] of [...plan].sort()) { const sz = statSync(src).size; bytes += sz; if (/frames\/|live3d\/|hero\/.*\.webp/.test(dst)) h.update(dst + ':' + sz + ';'); }
const VERSION = h.digest('hex').slice(0, 8);

if (DRY) { console.log('files', plan.size, 'MB', (bytes / 1e6).toFixed(1), 'version', VERSION); process.exit(0); }

let copied = 0;
for (const [dst, src] of plan) {
  const out = join(ROOT, dst);
  if (/\.(json|js|css)$/.test(dst) && /^(journey\/journey\.json|sw\.js)$/.test(dst)) continue;   // stamped below
  if (existsSync(out) && statSync(out).size === statSync(src).size && statSync(out).mtimeMs >= statSync(src).mtimeMs) continue;
  mkdirSync(dirname(out), { recursive: true }); copyFileSync(src, out); copied++;
}
// stamped files
const jj = JSON.parse(readFileSync(join(J, 'journey.json'), 'utf8'));
jj.content = '../content/site-content.json'; jj.version = VERSION;
mkdirSync(join(ROOT, 'journey'), { recursive: true });
writeFileSync(join(ROOT, 'journey/journey.json'), JSON.stringify(jj, null, 2) + '\n');
writeFileSync(join(ROOT, 'sw.js'), readFileSync(join(LAB, 'sw.js'), 'utf8').replace(/const VERSION = '[^']*';/, `const VERSION = 'site-${VERSION}';`));
// prune: anything under /hero and /journey that is not in the plan (stale or excluded files)
let pruned = 0;
for (const top of ['hero', 'journey']) for (const p of walk(join(ROOT, top))) if (!plan.has(rel(p, ROOT))) { rmSync(p); pruned++; }
console.log(`assembled: ${plan.size} files, ${(bytes / 1e6).toFixed(1)} MB, copied ${copied}, pruned ${pruned}, version ${VERSION}`);
