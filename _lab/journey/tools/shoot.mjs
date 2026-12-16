#!/usr/bin/env node
// Screenshots of the journey at fixed scroll states. Drives the installed Chrome/Edge
// over the DevTools protocol with Node's built-in WebSocket (Node 22+, no npm deps).
// Needs serve.mjs running.
//   node tools/shoot.mjs                      -> _shots/{desk,phone}_*.png
//   REDUCE=1 node tools/shoot.mjs tear        (prefers-reduced-motion)
//   IDLE=1 node tools/shoot.mjs desk_01       (also: two shots 1 s apart, % of pixels that changed)
//   EXTRA="&debug" BASE=http://localhost:5178 node tools/shoot.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '_shots');
const BASE = (process.env.BASE || 'http://localhost:5178') + '/_lab/journey/';
const PORT = 9333;
const BROWSER = process.env.BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

const STATES = [
  ['01_home_walk', 'lavender:0.3'],
  ['02_home_hold', 'lavender:0.97'],
  ['03_tear_a', 'sunflower:t0.25'],
  ['03_tear_mid', 'sunflower:t0.5'],
  ['03_tear_c', 'sunflower:t0.75'],
  ['04_teaching_hold', 'sunflower:0.97'],
  ['05_research_walk', 'delphinium:0.5'],
  ['05_research_hold', 'delphinium:0.97'],
  ['06_work_hold', 'sunset:0.97'],
  ['07_tear_holo', 'holo:t0.45'],
  ['09_awards_hold', 'holo:0.97'],
  ['10_finale_hold', 'finale:0.97'],
];
const SIZES = [['desk', 1440, 900, 1, false], ['phone', 390, 844, 3, true]];
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;

const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const profile = join(tmpdir(), 'journey-shoot-' + process.pid);
const chrome = spawn(BROWSER, ['--headless=new', '--hide-scrollbars', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });

let ws, seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}

function decodePng(buf) {
  let o = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; }
    else if (type === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, bpp, data: out };
}
function diffPng(a, b) {
  const A = decodePng(a), B = decodePng(b);
  let n = 0, sum = 0; const total = A.w * A.h;
  for (let i = 0; i < total; i++) {
    const d = Math.abs(A.data[i * A.bpp] - B.data[i * B.bpp]) + Math.abs(A.data[i * A.bpp + 1] - B.data[i * B.bpp + 1]) + Math.abs(A.data[i * A.bpp + 2] - B.data[i * B.bpp + 2]);
    if (d > 6) n++;
    sum += d / 3;
  }
  return { changedPct: +(100 * n / total).toFixed(2), meanAbs: +(sum / total).toFixed(3) };
}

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
  await send('Page.enable');
  await send('Runtime.enable');
  if (process.env.REDUCE) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  for (const [tag, w, h, dpr, mobile] of SIZES) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    for (const [name, at] of STATES) {
      if (only && !only.test(`${tag}_${name}`)) continue;
      const idle = /idle/.test(process.argv[2] || '');
      await send('Page.navigate', { url: `${BASE}?at=${encodeURIComponent(at)}${process.env.EXTRA || ''}` });
      // wait for fonts and for the current realm's frames to decode
      for (let k = 0; k < 60; k++) {
        await sleep(150);
        const { result } = await send('Runtime.evaluate', { expression:
          `document.readyState === 'complete' && document.fonts.status === 'loaded' && !!window.__journeyReady && window.__journeyReady()`, returnByValue: true });
        if (result.value) break;
      }
      await sleep(400);
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      if (process.env.IDLE) {            // two shots 1 s apart without scrolling: do they differ?
        await sleep(1000);
        const b2 = (await send('Page.captureScreenshot', { format: 'png' })).data;
        console.log(`idle ${tag}_${name}`, JSON.stringify(diffPng(Buffer.from(data, 'base64'), Buffer.from(b2, 'base64'))));
      }
      const file = join(OUT, `${tag}_${name}${process.env.REDUCE ? '_reduced' : ''}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(file);
    }
  }
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
