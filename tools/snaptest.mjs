#!/usr/bin/env node
// Station-snapping test: wheel burst, touch fling, PageDown, dot click, long burst; each must move exactly one stop; frame times during moves.
//   node tools/snaptest.mjs desk|phone   (needs node tools/serve.mjs)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const kind = process.argv[2] || 'desk';
const SIZE = kind === 'phone' ? { w: 390, h: 844, dpr: 2, mobile: true } : { w: 1440, h: 900, dpr: 1, mobile: false };
const URL0 = `http://localhost:${process.env.PORT || 5190}/${process.env.Q ? '?' + process.env.Q : ''}`;
const PORT = 9500 + Math.floor(Math.random() * 400);
const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(BROWSER, ['--headless=new', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'st-' + process.pid)}`, '--no-first-run', '--hide-scrollbars'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map(); const errors = [], bad = [], reqs = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (e, aw = false) => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: aw, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
const R = { kind, steps: [] };
// events are scheduled on a clock and not acknowledged one by one (a real trackpad does not wait for a busy page)
const wheelBurst = async (dir, ms, step = 16, dy = 9) => { const n = Math.round(ms / step), ps = []; for (let k = 0; k < n; k++) { const mag = dy * (1 - k / n * 0.7); setTimeout(() => ps.push(send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: SIZE.w / 2, y: SIZE.h / 2, deltaX: 0, deltaY: dir * mag }).catch(() => {})), k * step); } await sleep(ms + 100); await Promise.all(ps); };
const fling = async dir => { const x = SIZE.w / 2, y0 = SIZE.h * (dir > 0 ? 0.8 : 0.2); await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] }); for (let k = 1; k <= 14; k++) { await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - dir * k * 40 }] }); await sleep(14); } await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); };
const key = async (k, code) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code }); };
const stopIdx = () => ev(`(() => { const A = __journeyAPI, S = [0, ...A.realms().map((_, i) => A.holdDoc(i)), A.loopDoc()]; const y = scrollY; let b = 0; S.forEach((s, i) => { if (Math.abs(s - y) < Math.abs(S[b] - y)) b = i; }); return { idx: b, off: Math.round(y - S[b]), y: Math.round(y) }; })()`);
try {
  let target; for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    const P = m.params;
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (P.exceptionDetails.exception?.description || P.exceptionDetails.text).slice(0, 200));
    else if (m.method === 'Runtime.consoleAPICalled' && P.type === 'error') errors.push('console.error: ' + P.args.map(a => a.value ?? a.description).join(' ').slice(0, 200));
    else if (m.method === 'Network.requestWillBeSent') reqs.set(P.requestId, P.request.url);
    else if (m.method === 'Network.responseReceived' && P.response.status >= 400) bad.push(`${P.response.status} ${P.response.url}`);
    else if (m.method === 'Network.loadingFailed' && !P.canceled) bad.push(`FAILED ${reqs.get(P.requestId)} ${P.errorText}`);
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: SIZE.w, height: SIZE.h, deviceScaleFactor: SIZE.dpr, mobile: SIZE.mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: URL0 });
  for (let k = 0; k < 1200 && !(await ev('!!(window.__preload && __preload.canEnter)').catch(() => false)); k++) await sleep(100);
  await ev(`document.getElementById('pre-enter').click()`); await sleep(1500);
  for (let k = 0; k < 300 && !(await ev('!!window.__journeyAPI').catch(() => false)); k++) await sleep(100);
  await ev(`window.__ft = []; (function r(t) { __ft.push(t); requestAnimationFrame(r); })(performance.now())`);
  R.start = await stopIdx();
  const frameStats = async mark => ev(`(() => { const a = __ft.slice(${mark}), d = []; for (let i = 1; i < a.length; i++) d.push(a[i] - a[i - 1]); d.sort((x, y) => x - y); const q = p => +d[Math.min(d.length - 1, Math.floor(p * d.length))].toFixed(1); return { n: d.length, p50: q(.5), p95: q(.95), p99: q(.99), max: +d[d.length - 1].toFixed(1) }; })()`);
  const step = async (name, act, expect) => {
    const before = await stopIdx(), mark = await ev('__ft.length'); const t0 = Date.now();
    await act(); await sleep(800); for (let k = 0; k < 300 && await ev('__journeyAPI.moving()'); k++) await sleep(100); await sleep(700);
    const after = await stopIdx(), fs = await frameStats(mark);
    const ok = after.idx === expect(before.idx) && Math.abs(after.off) < 6;
    R.steps.push({ name, from: before.idx, to: after.idx, expectedTo: expect(before.idx), offPx: after.off, ok, frames: fs });
    return after;
  };
  const next = i => i + 1, prev = i => i - 1;
  if (kind === 'desk') await step('wheel burst 1 s (trackpad style)', () => wheelBurst(1, 1000), next);
  await step('touch fling', () => fling(1), next);
  await step('PageDown', () => key('PageDown', 34), next);
  await step('long wheel burst 3 s (inertia must not skip)', () => wheelBurst(1, 3000, 16, 14), next);
  await step('PageUp', () => key('PageUp', 33), prev);
  await step('touch fling back', () => fling(-1), prev);
  await step('tiny nudge (under threshold)', () => wheelBurst(1, 48, 16, 5), i => i);
  const dot = await step('dot click (station 5)', () => ev(`document.querySelectorAll('#stations button')[4].click()`), () => 5);
  await step('Space', () => key(' ', 32), next);
  R.hash = await ev('location.hash');
  // sheet: wheel inside the open sheet must scroll it, not move a station
  await ev(`document.querySelectorAll('.panel')[${Math.max(0, (await stopIdx()).idx - 1)}].querySelector('.panel__more, .btn:not(.btn--solid)').click()`); await sleep(600);
  const s0 = await stopIdx(); await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: SIZE.w / 2, y: SIZE.h / 2, deltaX: 0, deltaY: 400 }); await sleep(900);
  R.sheet = { scrolled: await ev(`document.querySelector('.sheet__body').scrollTop`), stationMoved: (await stopIdx()).y !== s0.y };
  await ev(`document.querySelector('#sheet').close()`);
  R.errors = errors; R.bad = bad;
  R.allOk = R.steps.every(s => s.ok) && !errors.length && !bad.length && R.sheet.scrolled > 0 && !R.sheet.stationMoved;
  console.log(JSON.stringify(R, null, 1));
} catch (e) { console.log('FAIL', e.stack || e, JSON.stringify({ errors, bad })); }
finally { try { ws && ws.close(); } catch {} chrome.kill(); setTimeout(() => process.exit(0), 300); }
