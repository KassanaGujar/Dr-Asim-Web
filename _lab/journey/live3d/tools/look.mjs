#!/usr/bin/env node
// Colour-match + side-by-side tool: live shots vs Godot reference frames.
//   node tools/look.mjs <tag> [p ...]     (default p = 0.15 0.5 0.9 1.0)  reads _shots/<tag>_pX.XXX.png, writes _shots/<tag>_sheet_pX.XXX.png (live left, Godot right) + prints region stats
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url)), SHOTS = join(HERE, '..', '_shots');
const GARDEN = 'C:/dev/dr-asim-garden/_shots/night/lavender/', FR = 'C:/dev/dr-asim-web/_lab/journey/frames/lavender/live_src/';
const tag = process.argv[2] || 'live'; const ps = process.argv.slice(3).length ? process.argv.slice(3) : ['0.15', '0.5', '0.9', '1.0'];
const W = 1280, H = 720;
const REF = { '0.15': GARDEN + 'still_0.150.png', '0.5': GARDEN + 'still_0.500.png', '0.9': FR + '0108.webp', '1.0': GARDEN + 'still_1.000.png' };
// regions (x0,y0,x1,y1 in 0..1) chosen to contain the same content in both renders
const REG = {
  '0.15': { sky: [0.52, 0.02, 0.72, 0.2], field: [0.02, 0.5, 0.3, 0.62], path: [0.46, 0.8, 0.7, 0.96], trees: [0.0, 0.08, 0.3, 0.36] },
  '0.5':  { sky: [0.52, 0.03, 0.64, 0.2], field: [0.05, 0.46, 0.25, 0.6], path: [0.46, 0.76, 0.66, 0.95], trees: [0.0, 0.1, 0.25, 0.34] },
  '0.9':  { field: [0.5, 0.08, 0.95, 0.3], path: [0.05, 0.55, 0.45, 0.9], flowers: [0.6, 0.65, 1.0, 1.0] },
  '1.0':  { field: [0.0, 0.0, 1.0, 0.22], path: [0.0, 0.45, 0.3, 1.0], flowers: [0.72, 0.55, 1.0, 1.0] },
};
function raw(file) { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', `scale=${W}:${H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28, encoding: 'buffer' }); return r.stdout; }
function stats(buf, [x0, y0, x1, y1]) {
  const L = [], sum = [0, 0, 0]; let n = 0, sat = 0;
  for (let y = Math.floor(y0 * H); y < Math.floor(y1 * H); y++) for (let x = Math.floor(x0 * W); x < Math.floor(x1 * W); x++) {
    const i = (y * W + x) * 3, r = buf[i], g = buf[i + 1], b = buf[i + 2]; sum[0] += r; sum[1] += g; sum[2] += b; n++;
    L.push(0.2126 * r + 0.7152 * g + 0.0722 * b); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); sat += mx ? (mx - mn) / mx : 0;
  }
  L.sort((a, b) => a - b); const q = f => L[Math.floor(f * (L.length - 1))];
  return { rgb: sum.map(v => v / n), p10: q(0.1), p50: q(0.5), p90: q(0.9), sat: sat / n };
}
const f1 = v => v.toFixed(0).padStart(3), f2 = v => v.toFixed(2);
let tot = 0, cnt = 0;
for (const p of ps) {
  const pf = (+p).toFixed(3), live = join(SHOTS, `${tag}_p${pf}.png`); if (!existsSync(live)) { console.log('missing', live); continue; }
  const a = raw(live), b = raw(REF[p]);
  console.log(`p=${p}   region      live rgb [p10 p50 p90 sat]            godot rgb [p10 p50 p90 sat]      dRGB  dLuma50`);
  for (const [name, r] of Object.entries(REG[p])) {
    const A = stats(a, r), B = stats(b, r); const d = Math.hypot(...A.rgb.map((v, i) => v - B.rgb[i])); tot += d; cnt++;
    console.log(`  ${name.padEnd(8)} ${A.rgb.map(f1).join(',')} [${f1(A.p10)} ${f1(A.p50)} ${f1(A.p90)} ${f2(A.sat)}]   ${B.rgb.map(f1).join(',')} [${f1(B.p10)} ${f1(B.p50)} ${f1(B.p90)} ${f2(B.sat)}]   ${d.toFixed(1).padStart(5)}  ${(A.p50 - B.p50).toFixed(0).padStart(4)}`);
  }
  const out = join(SHOTS, `${tag.startsWith('look') ? '' : 'look_'}${tag}_sheet_p${pf}.png`);
  spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', live, '-i', REF[p], '-filter_complex', `[0:v]scale=960:540[a];[1:v]scale=960:540[b];[a][b]hstack`, out]);
}
console.log('mean region RGB distance', (tot / Math.max(cnt, 1)).toFixed(1));
