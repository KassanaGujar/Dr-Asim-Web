#!/usr/bin/env node
// Writes <file>.br (brotli q11) and <file>.gz (gzip -9) next to every compressible file under the given dirs.
// Skips live_src/, node_modules/, _shots/, _perf*, files that do not shrink by >5%, and files < 1 KB.
//   node _lab/tools/precompress.mjs _lab/hero _lab/journey            (default: both)
// Vercel serves brotli for static files on its own; this is what serve-lib.mjs uses locally and what a
// self-hosted deploy (nginx brotli_static / gzip_static) would pick up.
import { readdirSync, statSync, readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync, constants as Z } from 'node:zlib';
import { COMPRESSIBLE } from './serve-lib.mjs';

const LAB = join(dirname(fileURLToPath(import.meta.url)), '..');
const dirs = process.argv.slice(2).length ? process.argv.slice(2) : [join(LAB, 'hero'), join(LAB, 'journey')];
const SKIP = /(^|[\\/])(_?live_src|node_modules|_shots|_perf|_perf_opt|_baseline|src|tools|_opt_src)([\\/]|$)/;
let nIn = 0, nBr = 0, tot = 0, totBr = 0;
function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (SKIP.test(p.slice(LAB.length))) continue;
    const st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    if (/\.(br|gz)$/.test(n) || !COMPRESSIBLE.has(extname(n).toLowerCase()) || st.size < 1024) continue;
    const raw = readFileSync(p);
    const br = brotliCompressSync(raw, { params: { [Z.BROTLI_PARAM_QUALITY]: 11, [Z.BROTLI_PARAM_LGWIN]: 24, [Z.BROTLI_PARAM_SIZE_HINT]: raw.length } });
    const gz = gzipSync(raw, { level: 9 });
    nIn++; tot += raw.length;
    if (br.length > raw.length * 0.95) { for (const e of ['.br', '.gz']) if (existsSync(p + e)) unlinkSync(p + e); continue; }
    writeFileSync(p + '.br', br); writeFileSync(p + '.gz', gz); nBr++; totBr += br.length;
    console.log(`${p.slice(LAB.length + 1).padEnd(70)} ${(raw.length / 1e3).toFixed(0).padStart(7)} KB -> br ${(br.length / 1e3).toFixed(0).padStart(6)} KB  gz ${(gz.length / 1e3).toFixed(0).padStart(6)} KB`);
  }
}
for (const d of dirs) walk(d);
console.log(`\n${nBr}/${nIn} files compressed: ${(tot / 1e6).toFixed(2)} MB -> ${(totBr / 1e6).toFixed(2)} MB brotli`);
