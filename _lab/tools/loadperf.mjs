#!/usr/bin/env node
// Load + frame-time benchmark for hero / journey / live3d. Drives installed Chrome over CDP (Node 22+ WebSocket, no deps).
// Needs the servers running: hero/serve.mjs (5179) and journey/serve.mjs (5178).
//
//   node _lab/tools/loadperf.mjs <page> <kind> [net] [cpu] [out]
//     page : hero | journey | plates | live3d      (journey = default path, plates = ?plates, live3d = live3d.html)
//     kind : load   cold load; time to first paint, time to ready, time to fully preloaded, bytes (wire + decoded)
//            warm   cold load, then reload in the same profile (HTTP cache + service worker); same metrics
//            frames idle 4 s + slow scroll; rAF p50/p95/p99 with vsync + frame-rate limit OFF (so deltas are real frame cost)
//     net  : none | 10m (10 Mbps, 40 ms) | 4m (4 Mbps, 150 ms)          default none
//     cpu  : 1 | 4                                                      default 1
//     out  : results JSON name in _lab/_perf_opt/ (appended/merged)    default 'run'
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const [page = 'hero', kind = 'load', net = 'none', cpuArg = '1', out = 'run'] = process.argv.slice(2);
const CPU = Number(cpuArg);
const HERE = dirname(fileURLToPath(import.meta.url));
const OUTDIR = join(HERE, '..', '_perf_opt');
const SWQ = process.env.SW ? '?sw=1' : '';
const PAGES = {
  hero: { url: 'http://localhost:' + (process.env.HERO_PORT || 5179) + '/_lab/hero/hero.html' + SWQ, w: 1440, h: 900, scroll: 'hero' },
  journey: { url: 'http://localhost:' + (process.env.JOURNEY_PORT || 5178) + '/_lab/journey/' + SWQ, w: 1440, h: 900, scroll: 'doc' },
  live: { url: 'http://localhost:' + (process.env.JOURNEY_PORT || 5178) + '/_lab/journey/?live' + (SWQ ? '&sw=1' : ''), w: 1440, h: 900, scroll: 'doc' },
  plates: { url: 'http://localhost:' + (process.env.JOURNEY_PORT || 5178) + '/_lab/journey/?plates' + (SWQ ? '&sw=1' : ''), w: 1440, h: 900, scroll: 'doc' },
  live3d: { url: 'http://localhost:' + (process.env.JOURNEY_PORT || 5178) + '/_lab/journey/live3d/live3d.html' + (SWQ || (process.env.XQ ? '?' : '')) + (process.env.XQ || ''), w: 1440, h: 900, scroll: 'doc' },
};
const NETS = { none: null, '10m': { latency: 40, down: 10e6 / 8 }, '4m': { latency: 150, down: 4e6 / 8 } };
const P = PAGES[page];
const PORT = 9400 + Math.floor(Math.random() * 400);
const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MAXWAIT = Number(process.env.MAXWAIT || 420) * 1000;

// injected before any page script: timestamps for the readiness flags
const INJECT = `(() => {
  const T = window.__T = {};
  const chk = () => {
    const now = performance.now();
    try { if (!T.ready && (window.__heroReady || window.__liveReady || (window.__journeyReady && window.__journeyReady()))) T.ready = now; } catch {}
    try { if (!T.preloaded && (window.__preloaded || (window.__journeyStats && window.__journeyStats.loadedAll))) T.preloaded = now; } catch {}
  };
  setInterval(chk, 20);
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) { if (e.name === 'first-contentful-paint') T.fcp = e.startTime; if (e.name === 'first-paint') T.fp = e.startTime; } }).observe({ type: 'paint', buffered: true }); } catch {}
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) T.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
})();`;

const PAGE_FRAMES = String(async function run(scrollMode) {
  const deltas = []; let last = performance.now(), stop = false;
  (function rec(now) { deltas.push(now - last); last = now; if (!stop) requestAnimationFrame(rec); })(last);
  const maxY = scrollMode === 'hero' ? innerHeight * 1.2 : document.documentElement.scrollHeight - innerHeight;
  const seg = async (fn, ms) => { const a = deltas.length; await fn(); return deltas.slice(a + 2); };
  const idle = await seg(() => new Promise(r => setTimeout(r, 4000)), 4000);
  const scroll = await seg(() => new Promise(res => { const t0 = performance.now(); const sp = scrollMode === 'hero' ? 900 : 2000;
    (function s(now) { const y = (now - t0) / 1000 * sp; if (y >= maxY) { scrollTo(0, maxY); res(); } else { scrollTo(0, y); requestAnimationFrame(s); } })(t0); }), 0);
  stop = true;
  return { idle, scroll };
});

const sum = d => {
  if (!d.length) return null; const s = [...d].sort((a, b) => a - b); const q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: d.length, p50: +q(.5).toFixed(2), p95: +q(.95).toFixed(2), p99: +q(.99).toFixed(2), max: +s[s.length - 1].toFixed(1), fps50: +(1000 / q(.5)).toFixed(0) };
};

mkdirSync(OUTDIR, { recursive: true });
const profile = join(tmpdir(), 'loadperf-' + process.pid);
const flags = ['--headless=new', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--autoplay-policy=no-user-gesture-required'];
if (kind === 'frames') flags.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
const chrome = spawn(BROWSER, [...flags, 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression, awaitPromise = false) => { const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };

const net1 = { reqs: new Map(), wire: 0, decoded: 0, n: 0, failed: 0, fromCache: 0, byType: {} };
function resetNet() { Object.assign(net1, { reqs: new Map(), wire: 0, decoded: 0, n: 0, failed: 0, fromCache: 0, byType: {} }); }

async function loadOnce(label) {
  resetNet();
  const t0 = Date.now();
  await send('Page.navigate', { url: P.url });
  let T = {};
  for (let k = 0; k < MAXWAIT / 100; k++) {
    await sleep(100);
    T = (await evaluate('window.__T ? JSON.stringify(window.__T) : "{}"').then(JSON.parse).catch(() => ({})));
    if (!T.ready) continue;
    const needPre = await evaluate('!!(window.__preloadExpected || window.__journeyStats)').catch(() => false);
    if (T.preloaded || !needPre) break;
  }
  await sleep(800);
  T = await evaluate('JSON.stringify(window.__T||{})').then(JSON.parse);
  const mb = x => +(x / 1e6).toFixed(2);
  const r = { fcpMs: T.fcp && Math.round(T.fcp), lcpMs: T.lcp && Math.round(T.lcp), readyMs: T.ready && Math.round(T.ready), preloadedMs: T.preloaded ? Math.round(T.preloaded) : null,
    wireMB: mb(net1.wire), decodedMB: mb(net1.decoded), requests: net1.n, failed: net1.failed, fromCache: net1.fromCache, byType: Object.fromEntries(Object.entries(net1.byType).map(([k, v]) => [k, mb(v)])) };
  console.log(label, JSON.stringify(r));
  return r;
}

const result = {};
try {
  let target;
  for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Network.requestWillBeSent') net1.reqs.set(m.params.requestId, m.params.request.url);
    else if (m.method === 'Network.dataReceived') { net1.decoded += m.params.dataLength; }
    else if (m.method === 'Network.loadingFinished') { net1.wire += m.params.encodedDataLength; net1.n++; const u = net1.reqs.get(m.params.requestId) || ''; const e = (u.split('?')[0].match(/\.(\w+)$/) || [0, 'html'])[1]; net1.byType[e] = (net1.byType[e] || 0) + m.params.encodedDataLength; }
    else if (m.method === 'Network.loadingFailed') net1.failed++;
    else if (m.method === 'Network.requestServedFromCache') net1.fromCache++;
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
  await send('Emulation.setDeviceMetricsOverride', { width: P.w, height: P.h, deviceScaleFactor: 1, mobile: false });
  const N = NETS[net];
  if (N) await send('Network.emulateNetworkConditions', { offline: false, latency: N.latency, downloadThroughput: N.down, uploadThroughput: N.down });
  if (CPU > 1) await send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await send('Network.clearBrowserCache').catch(() => {});
  const env = { page, kind, net, cpu: CPU };
  if (kind === 'load' || kind === 'warm') {
    result.cold = await loadOnce('cold');
    if (kind === 'warm') { await sleep(1500); result.warm = await loadOnce('warm'); }
  } else if (kind === 'frames') {
    if (N) { await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); }
    await send('Page.navigate', { url: P.url });
    for (let k = 0; k < 600; k++) { await sleep(100); const t = await evaluate('JSON.stringify(window.__T||{})').then(JSON.parse).catch(() => ({})); if (t.ready) break; }
    await sleep(2500);
    const raw = await evaluate(`(${PAGE_FRAMES})(${JSON.stringify(P.scroll)})`, true);
    result.idle = sum(raw.idle); result.scroll = sum(raw.scroll);
    result.gl = await evaluate(`(() => { const c = document.createElement('canvas').getContext('webgl2'); const e = c && c.getExtension('WEBGL_debug_renderer_info'); return e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : null; })()`);
    result.stats = await evaluate(`window.LiveWorld ? JSON.stringify({ pr: LiveWorld.stats.pixelRatio, calls: LiveWorld.stats.calls, tris: LiveWorld.stats.triangles, tier: LiveWorld.impl.tier && LiveWorld.impl.tier.name }) : null`).catch(() => null);
    console.log('idle', JSON.stringify(result.idle)); console.log('scroll', JSON.stringify(result.scroll));
  }
  const file = join(OUTDIR, out + '.json');
  let all = {}; try { all = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  all[`${page}|${kind}|${net}|cpu${CPU}`] = { when: new Date().toISOString(), ...env, ...result };
  writeFileSync(file, JSON.stringify(all, null, 2));
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
