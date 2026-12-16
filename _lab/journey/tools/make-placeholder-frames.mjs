#!/usr/bin/env node
// Placeholder frame generator for the journey player.
//
// Builds a camera-move sequence per realm from existing Godot stills in
// C:\dev\dr-asim-garden\_shots (crossfades + a continuous push-in, so every pixel moves
// like a real walk and compression numbers are honest), then encodes what the player
// ships. Real renders replace the master PNGs; see encode() for the exact settings.
//
// Per realm, in frames/<realm>/:
//   d.ivf          desktop  VP9 1600x900 (default), GOP 12, all frames
//   p.ivf          phone    VP9 720x1280 portrait, GOP 12, all frames
//   fb/d, fb/p     WebP fallback (every 4th frame) for browsers without WebCodecs VP9
//   manifest.json
//
// Needs Node 18+ and ffmpeg (libvpx-vp9, libwebp) on PATH, or FFMPEG=<path>. No npm deps.
//   node tools/make-placeholder-frames.mjs                (all realms)
//   node tools/make-placeholder-frames.mjs lavender holo   (only some)
//   ENCODE_ONLY=1 ...   re-encode from cached masters (MASTERS dir) with new settings
//   env: FRAMES=121 DW=1280 DH=720 PW=720 PH=1280 CRF_D=36 CRF_P=38 GOP=12 BASELINE=1

import { execFileSync, execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, cpus } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');                       // _lab/journey
const SHOTS = process.env.SHOTS || 'C:/dev/dr-asim-garden/_shots';
const FFMPEG = process.env.FFMPEG || findFfmpeg();
const N = Number(process.env.FRAMES || 121);          // frames per realm (0..120)
const W = 1600, H = 900;                              // master size
const HOLD = 0.85;                                     // last 15% = "wings open" hold
const WALKZ = 0.18;                                    // push-in over the walk
const ENV = (k, d) => (process.env[k] != null ? Number(process.env[k]) : d);
const DW = ENV('DW', 1600), DH = ENV('DH', 900), PW = ENV('PW', 720), PH = ENV('PH', 1280);
const CRF_D = ENV('CRF_D', 36), CRF_P = ENV('CRF_P', 35), GOP = ENV('GOP', 12), FB_STEP = 4;
const MASTERS = process.env.MASTERS || join(tmpdir(), 'journey-masters');
const TMP = join(tmpdir(), 'journey-placeholder-' + process.pid);
const JOBS = Math.max(2, Math.min(8, cpus().length - 2));

function findFfmpeg() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch {}
  const base = join(process.env.LOCALAPPDATA || '', 'Microsoft/WinGet/Packages');
  if (existsSync(base)) {
    for (const d of readdirSync(base).filter(n => /ffmpeg/i.test(n))) {
      const inner = join(base, d);
      for (const v of readdirSync(inner)) {
        const exe = join(inner, v, 'bin', 'ffmpeg.exe');
        if (existsSync(exe)) return exe;
      }
    }
  }
  console.error('ffmpeg not found. Install it or set FFMPEG=<path>.');
  process.exit(1);
}

const s = (dir, names) => names.map(n => `${dir}/still_${n}.png`);
const seven = ['0.000', '0.143', '0.286', '0.429', '0.571', '0.714', '0.857'];

// Sun glow drawn with geq (only used by the sunset placeholder). cx, cy in px.
const sunGeq = (cx, cy, k) => {
  const d = `hypot(X-${cx}\\,Y-${cy})`;
  const core = `exp(-pow(${d}/95\\,2))`;
  const halo = `exp(-${d}/300)`;
  const ch = (m, h) => `${m}*min(1\\,${k}*(1.4*${core}+${h}*${halo}))`;
  return `geq=r='${ch(255, 0.55)}':g='${ch(205, 0.45)}':b='${ch(120, 0.25)}'`;
};

// Per-realm sources and colour treatment. `grade(i, n)` returns a filtergraph
// fragment from [in] to [out]; `sun` realms get a second lavfi input [sun].
const REALMS = {
  lavender: {
    keys: s('butterflies/r2_lavender', ['0.000', '0.143', '0.286', '0.429', '0.571', '0.714', '0.860', '1.000']),
    grade: () => '[in]null[out]',
    hold: { anchor: [0.67, 0.58], zoom: 0.04 },
  },
  sunflower: {
    keys: [...s('butterflies/r2_sunflower', ['0.000', '0.143', '0.286', '0.429', '0.571', '0.714', '0.860']),
           ...s('world/r3_sunflower_end', ['0.900', '1.000'])],
    grade: () => '[in]null[out]',
    hold: { anchor: [0.68, 0.5], zoom: 0.04 },
  },
  delphinium: { // lavender world pushed to delphinium blue, brighter "noon"
    keys: [...s('world/r2_lavender', seven), 'lead/r2_lavender/still_1.000.png'],
    grade: () => '[in]hue=h=-42:s=1.15,eq=brightness=0.04:contrast=1.06[out]',
    hold: { anchor: [0.67, 0.53], zoom: 0.04 },
  },
  sunset: { // golden road + drawn sun that grows; the hold pushes into the sun
    keys: [...s('track/approach', ['0.740', '0.780', '0.820', '0.860', '0.900', '0.940']), 'env/final_golden_sun.png'],
    sun: [800, 330],
    grade: (i, n) => `[in]format=gbrp,colorchannelmixer=rr=1.12:gg=0.84:bb=0.6,eq=gamma=0.96,format=gbrp[base];` +
      `[sun]format=gbrp,${sunGeq(800, 330, (0.45 + 0.75 * i / (n - 1)).toFixed(3))},format=gbrp[glow];` +
      `[base][glow]blend=all_mode=screen[out]`,
    hold: { anchor: [0.5, 0.367], zoom: 1.6 },
  },
  holo: { // edge-detected garden as a gold/blue wireframe on black
    keys: [...s('world/r2_sunflower', seven), 'world/r3_sunflower_end/still_1.000.png'],
    grade: () => `[in]gblur=sigma=1.4,format=gray,edgedetect=low=0.1:high=0.3,dilation,dilation,format=rgb24,` +
      `colorchannelmixer=rr=1:rg=0:rb=0:gr=0.72:gg=0:gb=0:br=0.2:bg=0:bb=0,format=gbrp,split=3[e1][e2][e3];` +
      `[e2]gblur=sigma=5,format=gbrp[gg];[e3]gblur=sigma=40,format=rgb24,colorchannelmixer=rr=0.05:rg=0:rb=0:gr=0.35:gg=0:gb=0:br=1.4:bg=0:bb=0,format=gbrp[haze];` +
      `[e1][gg]blend=all_mode=screen,format=gbrp[gl];[gl][haze]blend=all_mode=addition[out]`,
    hold: { anchor: [0.66, 0.5], zoom: 0.05 },
  },
  finale: { // realm not decided yet: cool, quiet dusk version of the track
    keys: s('world/track', [...seven, '1.000']),
    grade: () => '[in]hue=s=0.45,eq=brightness=0.0:gamma=1.05,colorchannelmixer=rr=0.9:bb=1.08[out]',
    hold: { anchor: [0.5, 0.45], zoom: 0.05 },
  },
};

function ff(args) {
  execFileSync(FFMPEG, ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
}

function prepKeys(id, cfg) {
  const out = [];
  cfg.keys.forEach((rel, i) => {
    const src = join(SHOTS, rel);
    if (!existsSync(src)) throw new Error(`missing still: ${src}`);
    const dst = join(TMP, `${id}_${i}.png`);
    const inputs = ['-i', src];
    let graph = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}[in];` + cfg.grade(i, cfg.keys.length);
    if (cfg.sun) { inputs.push('-f', 'lavfi', '-i', `color=black:s=${W}x${H}`); graph = graph.replace('[sun]', '[1:v]'); }
    ff([...inputs, '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', dst]);
    out.push(dst);
  });
  return out;
}


function ffAsync(args) {
  return new Promise((res, rej) => execFile(FFMPEG, ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 24 },
    (err, _o, stderr) => (err ? rej(new Error(stderr || err.message)) : res())));
}

async function pool(tasks, n = JOBS) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < tasks.length) await tasks[i++](); }));
}

// crop rect for a zoom of `z` centred (as far as possible) on [cx, cy] (0..1)
function zoomCrop(z, cx, cy) {
  const cw = Math.round(W / z / 2) * 2, chh = Math.round(H / z / 2) * 2;
  const x = Math.max(0, Math.min(W - cw, Math.round(cx * W - cw / 2)));
  const y = Math.max(0, Math.min(H - chh, Math.round(cy * H - chh / 2)));
  return `crop=${cw}:${chh}:${x}:${y},scale=${W}:${H}:flags=bicubic`;
}

const smoothstep = h => h * h * (3 - 2 * h);
// camera for frame t: zoom and look-at point (0..1 of the master)
function camera(cfg, t) {
  if (t <= HOLD) {
    const w = t / HOLD;
    return { z: 1 + WALKZ * w, cx: 0.5 + 0.025 * Math.sin(w * Math.PI * 3), cy: 0.5 };
  }
  const e = smoothstep((t - HOLD) / (1 - HOLD));
  const end = 0.5 + 0.025 * Math.sin(Math.PI * 3);
  return { z: (1 + WALKZ) * (1 + cfg.hold.zoom * e), cx: end + (cfg.hold.anchor[0] - end) * e, cy: 0.5 + (cfg.hold.anchor[1] - 0.5) * e };
}

// Where the hero sits in the *final* frame, after the walk zoom (player anchor).
function holdAnchorOut(cfg) {
  const c = camera(cfg, 1), [ax, ay] = cfg.hold.anchor;
  const cw = 1 / c.z, x0 = Math.max(0, Math.min(1 - cw, c.cx - cw / 2)), y0 = Math.max(0, Math.min(1 - cw, c.cy - cw / 2));
  return [+((ax - x0) / cw).toFixed(3), +((ay - y0) / cw).toFixed(3)];
}

async function buildMasters(id) {
  const cfg = REALMS[id];
  const dir = join(MASTERS, id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const keys = prepKeys(id, cfg);
  const K = keys.length;
  const tasks = [];
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const cam = camera(cfg, t);
    const out = join(dir, `m${String(i + 1).padStart(4, '0')}.png`);
    let args;
    if (t <= HOLD) {
      const u = (t / HOLD) * (K - 1);
      const a = Math.min(K - 2, Math.floor(u));
      const f = u - a;
      args = ['-i', keys[a], '-i', keys[a + 1], '-filter_complex',
        `[0:v]format=gbrp[a];[1:v]format=gbrp[b];[a][b]blend=all_mode=normal:all_opacity=${(1 - f).toFixed(4)},${zoomCrop(cam.z, cam.cx, cam.cy)},format=rgb24[o]`];
    } else {
      args = ['-i', keys[K - 1], '-filter_complex', `[0:v]${zoomCrop(cam.z, cam.cx, cam.cy)},format=rgb24[o]`];
    }
    tasks.push(() => ffAsync([...args, '-map', '[o]', '-frames:v', '1', '-compression_level', '1', out]));
  }
  await pool(tasks);
}

// Portrait crop of the 16:9 master, following the look-at point (x only).
function portraitCropExpr(cfg) {
  const cw = Math.round(H * PW / PH / 2) * 2;   // 506 for 720x1280
  const end = 0.5 + 0.025 * Math.sin(Math.PI * 3);
  const nh = Math.round(HOLD * (N - 1));
  const hx = holdAnchorOut(cfg)[0];
  const x = `(if(lt(n\\,${nh})\\,0.5\\,${end}+(${hx}-${end})*min(1\\,(n-${nh})/${N - 1 - nh})))*${W}-${cw / 2}`;
  return `crop=${cw}:${H}:'max(0\\,min(${W - cw}\\,${x}))':0,scale=${PW}:${PH}:flags=lanczos`;
}

const vp9 = crf => ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', String(crf), '-g', String(GOP), '-keyint_min', String(GOP),
  '-row-mt', '1', '-tile-columns', '1', '-deadline', 'good', '-cpu-used', '1', '-pix_fmt', 'yuv420p', '-f', 'ivf'];

async function encode(id) {
  const cfg = REALMS[id];
  const src = join(MASTERS, id, 'm%04d.png');
  const dir = join(ROOT, 'frames', id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'fb', 'd'), { recursive: true });
  mkdirSync(join(dir, 'fb', 'p'), { recursive: true });
  const inp = ['-framerate', '30', '-i', src];
  const sel = `select='not(mod(n\\,${FB_STEP}))'`;
  const pcrop = portraitCropExpr(cfg);
  await Promise.all([
    ffAsync([...inp, '-vf', `scale=${DW}:${DH}:flags=lanczos`, ...vp9(CRF_D), join(dir, 'd.ivf')]),
    ffAsync([...inp, '-vf', pcrop, ...vp9(CRF_P), join(dir, 'p.ivf')]),
    ffAsync([...inp, '-vf', `${sel},scale=${DW}:${DH}:flags=lanczos`, '-fps_mode', 'passthrough', '-c:v', 'libwebp', '-quality', '68', join(dir, 'fb', 'd', 'f%04d.webp')]),
    ffAsync([...inp, '-vf', `${sel},${pcrop}`, '-fps_mode', 'passthrough', '-c:v', 'libwebp', '-quality', '68', join(dir, 'fb', 'p', 'f%04d.webp')]),
  ]);
  if (process.env.BASELINE) { // old player format: every frame as a 1600x900 WebP
    const bdir = join(ROOT, '_baseline', 'frames', id);
    rmSync(bdir, { recursive: true, force: true }); mkdirSync(bdir, { recursive: true });
    await ffAsync([...inp, '-c:v', 'libwebp', '-quality', '74', join(bdir, 'f%04d.webp')]);
    writeFileSync(join(bdir, 'manifest.json'), JSON.stringify({ realm: id, frames: N, prefix: 'f', digits: 4, ext: 'webp', width: W, height: H,
      variants: [{ dir: '', width: W, height: H }], anchor: [0.5, 0.5], holdAnchor: holdAnchorOut(cfg), holdStart: HOLD, placeholder: true }, null, 2));
  }
  const size = f => statSync(join(dir, f)).size;
  const dirSize = d => readdirSync(join(dir, d)).reduce((a, f) => a + statSync(join(dir, d, f)).size, 0);
  const fbCount = readdirSync(join(dir, 'fb', 'd')).length;
  const ha = holdAnchorOut(cfg);
  const manifest = {
    realm: id,
    frames: N,
    holdStart: HOLD,
    // Where the camera looks during the walk and where the hero sits at the end of
    // the hold, as 0..1 of the frame. Cover-fit cropping keeps this point in view.
    anchor: [0.5, 0.5],
    holdAnchor: ha,
    variants: [
      { id: 'd', width: DW, height: DH,
        video: { file: 'd.ivf', codec: 'vp09.00.31.08', gop: GOP, bytes: size('d.ivf') },
        fallback: { dir: 'fb/d/', step: FB_STEP, count: fbCount, prefix: 'f', digits: 4, ext: 'webp', bytes: dirSize('fb/d') } },
      { id: 'p', width: PW, height: PH, portrait: true,
        // the portrait crop is centred on the hero, so its anchors are the centre
        anchor: [0.5, 0.5], holdAnchor: [0.5, ha[1]],
        video: { file: 'p.ivf', codec: 'vp09.00.31.08', gop: GOP, bytes: size('p.ivf') },
        fallback: { dir: 'fb/p/', step: FB_STEP, count: fbCount, prefix: 'f', digits: 4, ext: 'webp', bytes: dirSize('fb/p') } },
    ],
    placeholder: true,
    source: 'tools/make-placeholder-frames.mjs from ' + SHOTS,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const kb = b => (b / 1024).toFixed(0) + ' KB';
  console.log(`${id}: ${N} frames  d.ivf ${kb(size('d.ivf'))}  p.ivf ${kb(size('p.ivf'))}  fb/d ${kb(dirSize('fb/d'))}  fb/p ${kb(dirSize('fb/p'))}`);
}

mkdirSync(TMP, { recursive: true });
try {
  const want = process.argv.slice(2);
  for (const id of (want.length ? want : Object.keys(REALMS))) {
    if (!REALMS[id]) { console.error('unknown realm ' + id); continue; }
    if (!process.env.ENCODE_ONLY || !existsSync(join(MASTERS, id, 'm0001.png'))) await buildMasters(id);
    await encode(id);
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
