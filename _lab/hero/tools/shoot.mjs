#!/usr/bin/env node
// Headless Chrome screenshots of the hero (Node 22+ WebSocket, no deps). Needs serve.mjs running (port 5179).
//   node tools/shoot.mjs            -> _shots/*.png      (ONLY=regex to filter, STILL=1 for reduced motion)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '_shots');
const BASE = (process.env.BASE || 'http://localhost:5179') + '/_lab/hero/hero.html';
const PORT = 9344;
const BROWSER = process.env.BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const profile = join(tmpdir(), 'hero-shoot-' + process.pid);
const chrome = spawn(BROWSER, ['--headless=new', '--hide-scrollbars', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map(); const logs = [];
const send = (method, params = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { res, rej })); };
const ev = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
const shot = async name => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); const f = join(OUT, name + '.png'); const b = Buffer.from(data, 'base64'); writeFileSync(f, b); console.log(f); return b; };

try {
  let target;
  for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) logs.push(m.params.args.map(a => a.value || a.description).join(' ').slice(0, 400));
    else if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || '').slice(0, 300));
  });
  await send('Page.enable'); await send('Runtime.enable');
  const open = async (w, h, dpr, mobile, extra = '') => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile });
    await send('Page.navigate', { url: BASE + (extra ? '?' + extra : '') });
    for (let k = 0; k < 100; k++) { await sleep(150); if (await ev('!!window.__heroReady')) break; }
    await sleep(2200); // intro fade
  };
  const still = process.env.STILL ? 'still' : '';
  const run = async (tag, w, h, dpr, mobile) => {
    if (!only || only.test(tag + '_idle')) {
      await open(w, h, dpr, mobile, still);
      const a = await shot(`${tag}_idle_a`); await sleep(1000); const b = await shot(`${tag}_idle_b`);
      console.log('idle frames differ:', !a.equals(b), 'fps:', await ev('window.__fps'));
    }
    for (const p of [0.12, 0.28, 0.4, 0.55, 0.8]) {
      if (only && !only.test(`${tag}_p${p}`)) continue;
      await open(w, h, dpr, mobile, `p=${p}&t=14`);
      await sleep(300); await shot(`${tag}_p${p}`);
    }
  };
  await run('desk', 1440, 900, 1, false);
  await run('phone', 390, 844, 3, true);
  console.log('console issues:', logs.length ? logs : 'none');
} finally { try { ws?.close(); } catch {} chrome.kill(); await sleep(300); try { rmSync(profile, { recursive: true, force: true }); } catch {} }
