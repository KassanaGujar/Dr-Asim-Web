#!/usr/bin/env node
// Placeholder live data until the Godot exports arrive.
// For every realm in journey.json writes frames/<realm>/live_src/:
//   live.json        camera path, light, theme, hero + guide butterfly tracks (see LIVE-CONTRACT.md)
//   aux/a0001.webp.. wind (R) / depth (G) / sky (B) plate, 800x450, derived from the placeholder
//                    plate frames with a colour heuristic (flowers sway, sky shimmers, ground is near)
// The player prefers these automatically; delete a realm's live_src/ to see the plain plate.
// The hero track is solved so it projects exactly onto the manifest's anchor/holdAnchor, which
// keeps the tear centred on where the placeholder plate's hero would be.
// Needs serve.mjs running (aux is computed in headless Chrome through a canvas). Node 22+.
//   node tools/fake-live.mjs [realm ...]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BASE = (process.env.BASE || 'http://localhost:5178') + '/_lab/journey/';
const PORT = 9335;
const BROWSER = process.env.BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const only = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(join(ROOT, 'journey.json'), 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const r4 = v => Math.round(v * 1e4) / 1e4;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

const THEMES = {
  lavender:   { motes: 'pollen',    mote_color: [1.0, 0.9, 0.62],  wind: 1.0, light: { color: [1.0, 0.95, 0.85], ambient: [0.30, 0.32, 0.4],  rim: [1.0, 0.85, 0.6] } },
  sunflower:  { motes: 'pollen',    mote_color: [1.0, 0.93, 0.6],  wind: 1.0, light: { color: [1.0, 0.96, 0.8],  ambient: [0.33, 0.33, 0.36], rim: [1.0, 0.9, 0.55] } },
  delphinium: { motes: 'fireflies', mote_color: [0.75, 1.0, 0.85], wind: 0.9, light: { color: [0.85, 0.9, 1.0],  ambient: [0.22, 0.26, 0.4],  rim: [0.7, 0.8, 1.0] } },
  sunset:     { motes: 'embers',    mote_color: [1.0, 0.7, 0.35],  wind: 0.8, light: { color: [1.0, 0.7, 0.45],  ambient: [0.35, 0.25, 0.25], rim: [1.0, 0.6, 0.3] } },
  holo:       { motes: 'holo',      mote_color: [1.0, 0.55, 0.95], wind: 0.5, light: { color: [0.7, 0.9, 1.0],   ambient: [0.2, 0.25, 0.4],   rim: [0.9, 0.5, 1.0] } },
  finale:     { motes: 'stars',     mote_color: [1.0, 0.95, 0.85], wind: 0.3, light: { color: [0.9, 0.95, 1.0],  ambient: [0.2, 0.22, 0.34],  rim: [1.0, 0.95, 0.85] } },
};

// quaternion helpers ([x,y,z,w])
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qaxis = (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)]; };
const qrot = (q, v) => {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};

function liveFor(id, idx, m, N, auxCount) {
  const th = THEMES[id] || THEMES.lavender;
  const FOV = 42, ASP = 16 / 9, tf = Math.tan(FOV * Math.PI / 360);
  const hs = m.holdStart ?? 0.85;
  const a0 = m.anchor || [0.5, 0.5], a1 = m.holdAnchor || a0;
  const cam = { fov_v: [], pos: [], quat: [], near: 0.05, far: 400 };
  const hero = { id: 'hero', species: 'amethyst', role: 'hero', scale: 1.0, pos: [], quat: [], state: [], fade: [] };
  const guide = { id: 'guide', species: 'sulphur', role: 'guide', scale: 0.9, pos: [], quat: [], state: [], fade: [] };
  for (let f = 0; f < N; f++) {
    const t = f / (N - 1);
    const prog = t < hs ? t : hs + (t - hs) * 0.22;                 // the walk slows into the hold
    const pos = [Math.sin(t * 2.2 + idx) * 0.35, 1.15 + 0.04 * Math.sin(t * 9 + idx), -14 * prog / (hs + 0.15 * 0.22)];
    const q = qmul(qaxis(0, 1, 0, 0.07 * Math.sin(t * 3 + idx)), qaxis(1, 0, 0, -0.045 + 0.01 * Math.sin(t * 6)));
    cam.fov_v.push(r4(FOV)); cam.pos.push(pos.map(r4)); cam.quat.push(q.map(r4));
    // hero: solved in camera space so it projects onto the plate's anchor, then wobbles a little
    const k = smooth(hs - 0.12, Math.min(1, hs + 0.05), t);
    const ax = lerp(a0[0], a1[0], k), ay = lerp(a0[1], a1[1], k);
    const dist = lerp(5.6, 3.1, smooth(0.0, 1.0, t));
    const cs = [(2 * ax - 1) * tf * ASP * dist, (1 - 2 * ay) * tf * dist, -dist];
    const wob = [0.05 * Math.sin(t * 40 + idx), 0.04 * Math.sin(t * 33), 0.0];
    const w = qrot(q, [cs[0] + wob[0], cs[1] + wob[1], cs[2] + wob[2]]);
    const hp = [pos[0] + w[0], pos[1] + w[1], pos[2] + w[2]];
    hero.pos.push(hp.map(r4));
    hero.quat.push(qmul(q, qaxis(0, 0, 1, 0.12 * Math.sin(t * 25))).map(r4));
    hero.state.push(t > 0.93 ? 2 : t > 0.8 ? 1 : 0);
    hero.fade.push(1);
    // guide: flies ahead on the left, leaves before the hold
    const gc = [cs[0] - 1.1 + 0.15 * Math.sin(t * 20), cs[1] + 0.5 + 0.1 * Math.sin(t * 17), cs[2] - 1.6];
    const gw = qrot(q, gc);
    guide.pos.push([pos[0] + gw[0], pos[1] + gw[1], pos[2] + gw[2]].map(r4));
    guide.quat.push(q.map(r4));
    guide.state.push(0);
    guide.fade.push(r4(1 - smooth(0.62, 0.86, t)));
  }
  const last = hero.pos[N - 1];
  return {
    placeholder: true, frames: N,
    camera: cam,
    light: { dir: [-0.4, -0.8, -0.45], color: th.light.color, ambient: th.light.ambient, rim: th.light.rim },
    theme: { motes: th.motes, mote_color: th.mote_color, wind: th.wind },
    butterflies: [hero, guide],
    hold: { start: hs, perch: last, perch_normal: [0, 1, 0] },
    files: { aux: { dir: 'aux/', prefix: 'a', digits: 4, ext: 'webp', count: auxCount, width: 800, height: 450 } },
  };
}

// Runs in the page: plate frame -> aux webp (base64), 200x113 heuristic upscaled to 800x450.
const AUX_PAGE = String(async function (urls) {
  const W = 200, H = 113, out = [];
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const small = new OffscreenCanvas(W, H), sctx = small.getContext('2d', { willReadFrequently: true });
  const aux = new OffscreenCanvas(W, H), actx = aux.getContext('2d');
  const big = new OffscreenCanvas(800, 450), bctx = big.getContext('2d');
  bctx.imageSmoothingQuality = 'high';
  for (const u of urls) {
    const bmp = await createImageBitmap(await (await fetch(u)).blob());
    sctx.drawImage(bmp, 0, 0, W, H);
    const src = sctx.getImageData(0, 0, W, H).data, dst = actx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4, r = src[o] / 255, g = src[o + 1] / 255, b = src[o + 2] / 255, yy = y / (H - 1);
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), lum = 0.3 * r + 0.59 * g + 0.11 * b, sat = mx > 0 ? (mx - mn) / mx : 0;
        const blueish = b >= r * 0.92 && b >= g * 0.9 ? 1 : 0.55;
        let sky = sm(0.5, 0.1, yy) * sm(0.32, 0.6, lum) * (1 - sm(0.4, 0.8, sat) * 0.7) * blueish;
        sky = Math.min(1, sky * 1.3);
        const flower = sm(0.22, 0.6, sat) * (1 - sky) * (0.45 + 0.55 * sm(1.0, 0.35, yy));
        const greenish = g > r * 1.02 && g > b * 1.02 ? 1 : 0;
        const leaf = greenish * sm(0.18, 0.5, sat) * 0.3 * (1 - sky);
        const wind = Math.min(1, Math.max(flower, leaf));
        const depth = sky > 0.5 ? 1 : Math.min(0.95, 0.12 + (1 - yy) * 0.95);
        dst.data[o] = wind * 255; dst.data[o + 1] = depth * 255; dst.data[o + 2] = sky * 255; dst.data[o + 3] = 255;
      }
    }
    actx.putImageData(dst, 0, 0);
    bctx.drawImage(aux, 0, 0, 800, 450);
    const blob = await big.convertToBlob({ type: 'image/webp', quality: 0.82 });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    out.push(btoa(s));
  }
  return out;
});

const profile = join(tmpdir(), 'journey-fakelive-' + process.pid);
const chrome = spawn(BROWSER, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
try {
  let target;
  for (let k = 0; k < 50 && !target; k++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {}
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: BASE + 'journey.json' });     // any same-origin document will do
  await sleep(500);
  cfg.realms.forEach(() => {});
  let idx = 0;
  for (const rc of cfg.realms) {
    const id = rc.id, i = idx++;
    if (only.length && !only.includes(id)) continue;
    const mp = join(ROOT, 'frames', id, 'manifest.json');
    if (!existsSync(mp)) { console.log('skip', id, '(no manifest)'); continue; }
    const m = JSON.parse(readFileSync(mp, 'utf8'));
    const fb = m.variants.find(v => !v.portrait).fallback;
    const urls = Array.from({ length: fb.count }, (_, k) => `${BASE}frames/${id}/${fb.dir}${fb.prefix}${String(k + 1).padStart(fb.digits, '0')}.${fb.ext}`);
    const r = await send('Runtime.evaluate', { expression: `(${AUX_PAGE})(${JSON.stringify(urls)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
    const dir = join(ROOT, 'frames', id, 'live_src');
    rmSync(join(dir, 'aux'), { recursive: true, force: true });
    mkdirSync(join(dir, 'aux'), { recursive: true });
    let bytes = 0;
    r.result.value.forEach((b64, k) => { const b = Buffer.from(b64, 'base64'); bytes += b.length; writeFileSync(join(dir, 'aux', `a${String(k + 1).padStart(4, '0')}.webp`), b); });
    writeFileSync(join(dir, 'live.json'), JSON.stringify(liveFor(id, i, m, m.frames, fb.count)));
    console.log(`${id}: live.json + ${fb.count} aux frames (${(bytes / 1e3).toFixed(0)} KB)`);
  }
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
