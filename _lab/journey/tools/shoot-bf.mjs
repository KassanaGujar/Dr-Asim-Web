#!/usr/bin/env node
// Screenshots of butterflies-test.html (static, deterministic). Needs serve.mjs running.
//   node tools/shoot-bf.mjs        -> _shots/bf_*.png
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', process.env.OUTDIR || '_shots');
const BASE = (process.env.BASE || 'http://localhost:5178') + '/_lab/journey/butterflies-test.html';
const PORT = 9334;
const BROWSER = process.env.BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const profile = join(tmpdir(), 'bf-shoot-' + process.pid);
const chrome = spawn(BROWSER, ['--headless=new', '--hide-scrollbars', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
function send(method, params = {}) { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { res, rej })); }
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
// [name, mode, [t], extra query]
const SHOTS = [
  ['flight_a', 'flight', [6.0]], ['flight_b', 'flight', [6.05]], ['flight_c', 'flight', [9.0]],
  ['landed_a', 'landed', [4.0]], ['landed_b', 'landed', [6.3]], ['gallery', 'gallery', [3.0]], ['lav_60', 'lavender', [2.5]], ['lav_120', 'lavender', [5.0]],
  // close-ups (zoom = camera distance factor)
  ['close_flight_a', 'flight', [6.0], 'follow=0&zoom=.35'], ['close_flight_b', 'flight', [6.04], 'follow=0&zoom=.35'], ['close_flight_c', 'flight', [6.08], 'follow=0&zoom=.35'],
  ['close_azure', 'flight', [4.0], 'follow=2&zoom=.4'], ['close_gold', 'flight', [5.0], 'follow=1&zoom=.4'],
  ['close_landed_a', 'landed', [4.0], 'zoom=.55'], ['close_landed_b', 'landed', [6.3], 'zoom=.55'],
  ['close_gallery_amethyst', 'gallery', [3.0], 'zoom=.2&look=1.1,-.55,0'], ['close_gallery_azure', 'gallery', [3.0], 'zoom=.2&look=0,.55,0'],
  ['three_flight', 'flight', [6.0], 'three=1'],
  ['close_gallery_jade', 'gallery', [3.0], 'zoom=.2&look=-1.1,-.55,0'],
];
const ONLY = process.argv[2] ? new RegExp(process.argv[2]) : null;
try {
  let target;
  for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } });
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.method === 'Runtime.consoleAPICalled') console.log('console:', m.params.args.map(a => a.value ?? a.description).join(' ')); if (m.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(m.params.exceptionDetails).slice(0, 500)); });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let curMode = null;
  for (const [name, mode, ts, extra = ''] of SHOTS) {
    if (ONLY && !ONLY.test(name)) continue;
    const key = mode + '|' + extra;
    if (key !== curMode) {
      await send('Page.navigate', { url: `${BASE}?static=1&mode=${mode}&t=${ts[0]}${extra ? '&' + extra : ''}` });
      for (let k = 0; k < 60; k++) { await sleep(150); if (await ev('!!window.__bf')) break; }
      curMode = key;
    } else await ev(`__bf.stepTo(${ts[0]})`);
    for (let k = 0; k < 40; k++) { if ((await ev('LiveButterflies.stats.pending')) === 0) break; await sleep(150); }
    await ev(`__bf.stepTo(${ts[0]})`); await sleep(250);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(OUT, `bf_${name}.png`); writeFileSync(file, Buffer.from(data, 'base64')); console.log(file);
  }
  // perf: real-time loop numbers
  await send('Page.navigate', { url: `${BASE}?static=1&mode=flight&t=3` }); await sleep(1500);
  console.log('bench:', JSON.stringify(await ev('__bf.bench(240)')));
} finally { try { ws?.close(); } catch {} chrome.kill(); await sleep(300); try { rmSync(profile, { recursive: true, force: true }); } catch {} }
