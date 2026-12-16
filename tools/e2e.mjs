#!/usr/bin/env node
// End-to-end walk of the built site in headless Chrome (CDP over Node's WebSocket, no deps). Needs: node tools/serve.mjs
//   node tools/e2e.mjs desk|phone [query] ; env: NET=10m|4m  MODE=perf (only load metrics)  OUT=_shots
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [kind = 'desk', query = ''] = process.argv.slice(2);
const SIZE = kind === 'phone' ? { w: 390, h: 844, dpr: 2, mobile: true } : { w: 1440, h: 900, dpr: 1, mobile: false };
const URL0 = `http://localhost:${process.env.PORT || 5190}/${query ? (query.startsWith('?') ? query : '?' + query) : ''}`;
const OUT = process.env.OUT || 'C:/dev/dr-asim-web/_shots'; mkdirSync(OUT, { recursive: true });
const PORT = 9500 + Math.floor(Math.random() * 400);
const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const REDUCE = !!process.env.REDUCE, NET = { '10m': { latency: 40, down: 10e6 / 8 }, '4m': { latency: 150, down: 4e6 / 8 } }[process.env.NET || ''];
const flags = ['--headless=new', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'e2e-' + process.pid)}`, '--no-first-run', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'];
const chrome = spawn(BROWSER, [...flags, 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, aw = false) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: aw, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
const errors = [], bad = [], reqs = new Map(); let wire = 0, nreq = 0;
const R = { kind };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); const f = join(OUT, `${kind}_${name}.png`); writeFileSync(f, Buffer.from(r.data, 'base64')); return f; };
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
    else if (m.method === 'Network.loadingFinished') { wire += P.encodedDataLength; nreq++; }
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: SIZE.w, height: SIZE.h, deviceScaleFactor: SIZE.dpr, mobile: SIZE.mobile });
  if (SIZE.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  if (REDUCE) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  if (NET) await send('Network.emulateNetworkConditions', { offline: false, latency: NET.latency, downloadThroughput: NET.down, uploadThroughput: NET.down });
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const T = window.__T = {}; setInterval(() => { const n = performance.now(); if (!T.hero && window.__heroReady) T.hero = n; if (!T.pre && window.__preloaded) T.pre = n; }, 25); new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') T.fcp = e.startTime; }).observe({ type: 'paint', buffered: true }); })();` });
  const t0 = Date.now();
  await send('Page.navigate', { url: URL0 });
  const mode = async () => { for (let k = 0; k < 100; k++) { const m = await ev(`document.documentElement.className`).catch(() => ''); if (m) return m; await sleep(100); } };
  R.mode = await mode();
  if (R.mode.includes('static')) {
    await sleep(2500);
    R.staticText = await ev(`document.querySelector('#static').innerText.length`);
    R.sections = await ev(`[...document.querySelectorAll('.st')].map(s => s.getAttribute('aria-label') + ':' + s.querySelector('.doc').innerText.length)`);
    R.imgsOk = await ev(`Promise.all([...document.querySelectorAll('#static img')].map(i => i.complete || new Promise(r => { i.onload = i.onerror = r; i.loading = 'eager'; }))).then(() => [...document.querySelectorAll('#static img')].every(i => i.naturalWidth > 0))`, true);
    await shot('static_top');
    await ev(`document.querySelector('#st-teaching').scrollIntoView()`); await sleep(1200); await shot('static_teaching');
    await ev(`document.querySelector('#st-leadership').scrollIntoView()`); await sleep(1200); await shot('static_leadership');
  } else {
    for (let k = 0; k < 600 && !(await ev('!!window.__heroReady')); k++) await sleep(100);
    // the entry preloader: wait for the Enter button (real readiness), press it, then walk the site
    if (await ev('!!window.__preload')) { for (let k = 0; k < 2400 && !(await ev('__preload.canEnter')); k++) await sleep(100); await shot('pre_enter'); R.enterBtnMs = await ev('Math.round(__preload.t.enterBtn)'); await ev("document.getElementById('pre-enter').click()"); for (let k = 0; k < 100 && !(await ev('__preload.entered')); k++) await sleep(100); await sleep(1200); }
    R.heroReadyMs = await ev('Math.round(__T.hero||0)'); R.fcpMs = await ev('Math.round(__T.fcp||0)');
    await sleep(500); await shot('00_hero');
    if (process.env.MODE === 'perf') {
      for (let k = 0; k < 4000 && !(await ev('!!window.__preloaded')); k++) await sleep(250);
      R.preloadedMs = await ev('Math.round(__T.pre||0)'); R.wireMB = +(wire / 1e6).toFixed(1); R.requests = nreq; R.bad = bad;
    } else {
      const scrollP = async y => { await ev(`scrollTo(0, ${y})`); };
      const vh = SIZE.h;
      await scrollP(vh * 0.5); await sleep(900); await shot('01_hero_half');
      await scrollP(vh * 0.8); await sleep(900); await shot('02_hero_punch');
      for (let k = 0; k < 300 && !(await ev('!!window.__journeyAPI')); k++) await sleep(100);
      const names = await ev('__journeyAPI.realms()'); R.live = await ev('__journeyAPI.live()');
      R.stations = [];
      for (let i = 0; i < names.length; i++) {
        const y = await ev(`__journeyAPI.holdDoc(${i})`);
        await scrollP(y - vh * 0.5); await sleep(700); await scrollP(y);
        // wait for the scene to be ready (plates stream in), up to 90 s
        await sleep(1200); for (let k = 0; k < 240; k++) { if (await ev("document.querySelector('#wait').hidden && __journeyReady()")) break; await sleep(250); }
        await sleep(2200);
        const info = await ev(`(() => { const p = document.querySelectorAll('.panel')[${i}]; return { op: +p.style.opacity, h: p.querySelector('h2').innerText, body: p.querySelector('.panel__body').innerText.length, links: [...p.querySelectorAll('a')].map(a => a.getAttribute('href')), backend: __journeyAPI.backend(), box: JSON.stringify(p.getBoundingClientRect()) } })()`);
        info.id = names[i]; info.shot = await shot(`${String(i + 3).padStart(2, '0')}_${names[i]}`); R.stations.push(info);
      }
      // read more
      await ev(`document.querySelectorAll('.panel')[1].querySelector('.panel__more, .btn:not(.btn--solid)').click()`); await sleep(700);
      R.sheet = await ev(`({ open: document.querySelector('#sheet').open, len: document.querySelector('.sheet__body').innerText.length })`); await shot('09_sheet');
      await ev(`document.querySelector('#sheet').close()`);
      // loop
      const loopY = await ev('__journeyAPI.loopDoc()'), maxY = await ev('__journeyAPI.totalDoc()');
      await scrollP(loopY + (maxY - loopY) * 0.55); await sleep(1500); await shot('10_loop_mid');
      await scrollP(maxY); await sleep(1500); await shot('11_loop_end');
      R.atEnd = await ev('scrollY'); R.maxY = maxY;
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY: 120 }); await sleep(1500);
      R.afterWrapY = await ev('scrollY'); await shot('12_after_wrap');
      R.heroCanvasVisible = await ev(`getComputedStyle(document.querySelector('#hero-canvas')).display`);
      await scrollP(vh * 0.8); await sleep(1500); R.secondPass = await ev('__journeyAPI.backend()');
      R.bad = bad;
    }
  }
  R.errors = errors; R.badRequests = bad; R.seconds = Math.round((Date.now() - t0) / 1000);
  console.log(JSON.stringify(R, null, 1));
} catch (e) { console.log('E2E FAIL', e.stack || e, JSON.stringify({ errors, bad })); }
finally { try { ws && ws.close(); } catch {} chrome.kill(); setTimeout(() => process.exit(0), 300); }
