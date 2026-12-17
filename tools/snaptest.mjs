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
// events are scheduled on a clock and not acknowledged one by one (a real trackpad does not wait for a busy page)
const wheelStream = async (ms, mk, step = 16) => { const n = Math.round(ms / step), ps = []; for (let k = 0; k < n; k++) setTimeout(() => ps.push(send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: SIZE.w / 2, y: SIZE.h / 2, deltaX: 0, deltaY: mk(k, n) }).catch(() => {})), k * step); await sleep(ms + 100); await Promise.all(ps); };
const touch = async (type, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: SIZE.w / 2, y }] });
const drag = async (dy, ms, holdMs) => { const y0 = SIZE.h * 0.7, n = Math.max(1, Math.round(ms / 16)); await touch('touchStart', y0); for (let k = 1; k <= n; k++) { await touch('touchMove', y0 - dy * k / n); await sleep(16); } await sleep(holdMs); await touch('touchEnd'); };
const fling = async () => { const y0 = SIZE.h * 0.8; await touch('touchStart', y0); for (let k = 1; k <= 14; k++) { await touch('touchMove', y0 - k * 40); await sleep(14); } await touch('touchEnd'); };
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
  await ev(`window.__ft = []; window.__ys = []; (function r(t) { __ft.push(t); __ys.push([t, scrollY]); requestAnimationFrame(r); })(performance.now())`);
  const info = await ev(`(() => { const A = __journeyAPI; return { vh: innerHeight, holds: A.realms().map((_, i) => A.holdDoc(i)), end: A.loopDoc() }; })()`);
  const Z = info.vh * 0.45, H = info.holds, STOPS = [0, ...H, info.end];
  const goto = async y => { await ev(`scrollTo(0, ${y})`); await sleep(1500); };
  const Y = () => ev('scrollY');
  const wait = async (ms = 1400) => { await sleep(ms); for (let k = 0; k < 100 && await ev('__journeyAPI.moving()'); k++) await sleep(100); };
  const frameStats = async mark => ev(`(() => { const a = __ft.slice(${mark}), d = []; for (let i = 1; i < a.length; i++) d.push(a[i] - a[i - 1]); d.sort((x, y) => x - y); const q = p => +d[Math.min(d.length - 1, Math.floor(p * d.length))].toFixed(1); return { n: d.length, p50: q(.5), p95: q(.95), p99: q(.99), max: +d[d.length - 1].toFixed(1) }; })()`);
  const rec = (name, ok, detail) => R.steps.push({ name, ok, ...detail });
  R.zonePx = Math.round(Z); R.holds = H.map(Math.round);
  // (a) steady stream: passes at least 2 stops, position only increases, speed dips near stops but never reaches zero (deltaY 16-20: stops are 3400+ px apart)
  await goto(0);
  { const m = await ev('__ys.length'); await wheelStream(6000, k => (kind === 'phone' ? 30 : 16) + (k % 5)); await wait(300);
    const ys = await ev(`__ys.slice(${m})`);
    let mono = true; for (let i = 1; i < ys.length; i++) if (ys[i][1] < ys[i - 1][1] - 0.01) mono = false;
    const win = []; for (let i = 0, j = 0; i < ys.length; i++) { while (ys[i][0] - ys[j][0] > 150) j++; if (i - j > 2 && ys[i][0] - ys[0][0] < 6200) win.push({ y: ys[i][1], v: (ys[i][1] - ys[j][1]) / ((ys[i][0] - ys[j][0]) / 1000) }); }
    const dist = y => Math.min(...STOPS.map(s => Math.abs(s - y)));
    const near = win.filter(w => w.y > 5 && dist(w.y) < Z * 0.2).map(w => w.v), far = win.filter(w => dist(w.y) > Z * 1.3 && w.y > 50).map(w => w.v);
    const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] || 0;
    const crossed = STOPS.filter(s => ys[0][1] <= s + Z * 0.2 && ys[ys.length - 1][1] > s + Z * 0.2).length;
    const minNear = near.length ? Math.min(...near) : null;
    rec('(a) slow steady stream passes stops smoothly', crossed >= 2 && mono && minNear > 2 && minNear < 0.7 * med(far), { stopsPassed: crossed, monotonic: mono, speedNearStopPxS: minNear && Math.round(minNear), speedCruisePxS: Math.round(med(far)), endY: Math.round(ys[ys.length - 1][1]) });
  }
  // (b) a small scroll away from a stop, then idle: springs back to the exact stop
  await goto(H[0]); await wheelStream(160, () => 12); const yb = await Y(); await wait(1600); const yb2 = await Y();
  rec('(b) 120 px of wheel off a stop springs back', yb - H[0] > 15 && Math.abs(yb2 - H[0]) < 1.5, { movedPx: Math.round(yb - H[0]), after: Math.round(yb2 - H[0]) });
  // (c) past the zone edge, then idle: stays where it was left
  await goto(H[0]); await wheelStream(900, () => 30); await sleep(1500); const yc = await Y(); await sleep(1200); const yc2 = await Y();
  rec('(c) scroll past the zone edge stays put', yc - H[0] > Z && Math.abs(yc2 - yc) < 1.5, { beyondStopPx: Math.round(yc - H[0]), zonePx: R.zonePx, drift: +(yc2 - yc).toFixed(1) });
  // (d) touch: a drag released partway springs back, a strong fling carries past
  await goto(H[0]); await drag(100, 400, 250); const yd0 = await Y(); await wait(1800); const yd = await Y();
  rec('(d1) touch drag released partway springs back', yd0 - H[0] > 15 && Math.abs(yd - H[0]) < 1.5, { draggedPx: Math.round(yd0 - H[0]), after: Math.round(yd - H[0]) });
  await goto(H[0]); await fling(); await wait(2500); const yf = await Y();
  rec('(d2) strong fling carries past the stop', yf - H[0] > Z, { pastStopPx: Math.round(yf - H[0]) });
  // (e) PageDown glides to the next stop, PageUp back
  await goto(H[1]); await key('PageDown', 34); await wait(2000); const ye = await Y(); await key('PageUp', 33); await wait(2000); const ye2 = await Y();
  rec('(e) PageDown / PageUp reach the next / previous stop', Math.abs(ye - H[2]) < 3 && Math.abs(ye2 - H[1]) < 3, { downOff: Math.round(ye - H[2]), upOff: Math.round(ye2 - H[1]) });
  // (g) frame times during a fast free scroll
  await goto(H[1] + Z * 2); { const m = await ev('__ft.length'); await wheelStream(2500, () => 60); await wait(600); const fs = await frameStats(m); rec('(g) fast free scroll frame times', fs.p95 < 50, { frames: fs, travelled: Math.round(await Y() - H[1] - Z * 2) }); }
  // (f) wheel inside the open sheet scrolls the sheet, not the journey
  await goto(H[0]); await ev(`document.querySelectorAll('.panel')[0].querySelector('.panel__more, .btn:not(.btn--solid)').click()`); await sleep(700);
  { const y0 = await Y(); await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: SIZE.w / 2, y: SIZE.h / 2, deltaX: 0, deltaY: 400 }); await sleep(900);
    const sc = await ev(`document.querySelector('.sheet__body').scrollTop`); rec('(f) wheel in the sheet scrolls the sheet', sc > 0 && (await Y()) === y0, { sheetScrollTop: sc }); }
  await ev(`document.querySelector('#sheet').close()`);
  R.errors = errors; R.bad = bad;
  R.allOk = R.steps.every(s => s.ok) && !errors.length && !bad.length;
  console.log(JSON.stringify(R, null, 1));
} catch (e) { console.log('FAIL', e.stack || e, JSON.stringify({ errors, bad })); }
finally { try { ws && ws.close(); } catch {} chrome.kill(); setTimeout(() => process.exit(0), 300); }
