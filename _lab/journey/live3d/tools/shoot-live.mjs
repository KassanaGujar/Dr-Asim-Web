#!/usr/bin/env node
// Headless-Chrome screenshots of the live three.js lavender realm (software GL: fps is meaningless here).
//   node live3d/tools/shoot-live.mjs 0 0.5 0.9            -> live3d/_shots/live_p0.000.png ...
//   Env: W=1280 H=720 EXTRA="&prmax=1" BASE=http://localhost:5178 TAG=name
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '_shots');
const BASE = (process.env.BASE || 'http://localhost:5178') + '/_lab/journey/live3d/live3d.html';
const PORT = +(process.env.PORT || 9344);
const W = +(process.env.W || 1280), H = +(process.env.H || 720);
const TAG = process.env.TAG || 'live';
const BROWSER = process.env.BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const ps = process.argv.slice(2).length ? process.argv.slice(2) : ['0', '0.5', '0.9'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const profile = join(tmpdir(), 'live3d-shoot-' + process.pid);
const chrome = spawn(BROWSER, ['--headless=new', '--hide-scrollbars', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
const send = (method, params = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { res, rej })); };
try {
  let target;
  for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) console.log('[console.' + m.params.type + ']', m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 400));
    else if (m.method === 'Runtime.exceptionThrown') console.log('[exception]', (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 600));
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  for (const p of ps) {
    await send('Page.navigate', { url: `${BASE}?p=${p}&pr=1&hud=0&t=${process.env.T || 8}${process.env.EXTRA || ''}` });
    let ok = false;
    for (let k = 0; k < 240 && !ok; k++) { await sleep(250); try { ok = (await send('Runtime.evaluate', { expression: 'window.__liveReady === true', returnByValue: true })).result.value; } catch {} }
    await sleep(1500);
    const info = (await send('Runtime.evaluate', { expression: `(() => { const w = window.LiveWorld; if(!w) return null; const s = w.stats; const i = w.impl; return JSON.stringify({calls:s.calls, tris:s.triangles, dl:s.downloadBytes, bd: i.triangleBreakdown(), log: i.current.downloadLog}); })()`, returnByValue: true })).result.value;
    console.log('p=' + p, ok ? 'ready' : 'NOT READY', info);
    if (process.env.EVAL) { const r = await send('Runtime.evaluate', { expression: process.env.EVAL, returnByValue: true, awaitPromise: true }); console.log('EVAL', JSON.stringify(r.result.value ?? r.exceptionDetails?.exception?.description)); }
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(OUT, `${TAG}_p${(+p).toFixed(3)}.png`); writeFileSync(file, Buffer.from(data, 'base64')); console.log(file);
  }
} finally { try { ws?.close(); } catch {} chrome.kill(); await sleep(300); try { rmSync(profile, { recursive: true, force: true }); } catch {} }
