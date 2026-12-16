#!/usr/bin/env node
// Frame-time benchmark for the journey player. Drives the installed Chrome over the
// DevTools protocol (Node 22+ built-in WebSocket, no npm deps). Needs serve.mjs running.
//
// Scenarios (each from a fresh page load, after the page says it is ready):
//   idle   no scrolling for 4 s (wind + particles only)
//   slow   scroll top -> bottom at 2000 px/s
//   fast   scroll top -> bottom at 9000 px/s, then bottom -> top at 9000 px/s
//   jumps  timeline clicks 1 -> 6 -> 3 -> 5 -> 1
// Profiles: desk (1440x900, DPR 1, CPU throttled 4x; DESK_CPU=1 to disable) and phone (390x844, DPR 3, touch,
// CPU throttled 4x). Records rAF deltas + long-animation-frame entries in the page, and
// the player's own draw stats (misses = drawn frame was not the wanted one).
//
//   node tools/perf.mjs                 -> _perf/current.json
//   PAGE=_baseline/ OUT=baseline node tools/perf.mjs
//   HEADED=1 node tools/perf.mjs        (a visible window: real vsync + GPU)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUTDIR = join(HERE, '..', '_perf');
const BASE = (process.env.BASE || 'http://localhost:5178') + '/_lab/journey/' + (process.env.PAGE || '');
const NAME = process.env.OUT || 'current';
const PORT = 9334;
const BROWSER = process.env.BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const PROFILES = [
  { tag: 'desk', w: 1440, h: 900, dpr: 1, mobile: false, cpu: Number(process.env.DESK_CPU || 4) },
  { tag: 'phone', w: 390, h: 844, dpr: 3, mobile: true, cpu: 4 },
];
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Runs inside the page. Returns rAF deltas and LoAF durations for one scenario.
const PAGE_RUN = String(async function run(kind) {
  const deltas = [], loaf = [];
  let po;
  try { po = new PerformanceObserver(l => { for (const e of l.getEntries()) loaf.push(e.duration); }); po.observe({ type: 'long-animation-frame' }); } catch {}
  const s0 = window.__journeyStats ? { ...window.__journeyStats } : null;
  const maxY = document.documentElement.scrollHeight - innerHeight;
  let last = performance.now();
  let stop = false;
  (function rec(now) { deltas.push(now - last); last = now; if (!stop) requestAnimationFrame(rec); })(last);
  const scrollRun = (from, to, speed) => new Promise(res => {
    const t0 = performance.now();
    (function step(now) {
      const y = from + Math.sign(to - from) * (now - t0) / 1000 * speed;
      const done = (to - from) * (to - y) <= 0;
      scrollTo(0, done ? to : y);
      if (done) res(); else requestAnimationFrame(step);
    })(t0);
  });
  scrollTo(0, 0);
  await new Promise(r => setTimeout(r, 300));
  if (kind === 'idle') await new Promise(r => setTimeout(r, 4000));
  if (kind === 'slow') await scrollRun(0, maxY, 2000);
  if (kind === 'fast') { await scrollRun(0, maxY, 9000); await scrollRun(maxY, 0, 9000); }
  if (kind === 'jumps') {
    const btns = [...document.querySelectorAll('.station__btn')];
    for (const k of [5, 2, 4, 0]) { btns[k].click(); await new Promise(r => setTimeout(r, 2700)); }
  }
  await new Promise(r => setTimeout(r, 600));        // let smoothing settle
  stop = true;
  po && po.disconnect();
  const s1 = window.__journeyStats ? { ...window.__journeyStats } : null;
  const d = deltas.slice(2);
  const cpu = s1 ? [...s1.cpu.slice(0, Math.min(s1.cpuN, s1.cpu.length))].sort((a, b) => a - b) : [];
  const res = performance.getEntriesByType('resource');
  return { d, loaf, stats: s0 && s1 ? { draws: s1.frames - s0.frames, proxyDraws: s1.proxyDraws - s0.proxyDraws, nearDraws: s1.nearDraws - s0.nearDraws,
    gpuMB: s1.gpuMB, mode: s1.mode, bytes: s1.bytes, uploads: s1.uploads - s0.uploads, tears: s1.tears - s0.tears, gopMs: s1.gopMs,
    cpuP50: cpu.length ? cpu[cpu.length >> 1] : null, cpuP95: cpu.length ? cpu[Math.floor(cpu.length * 0.95)] : null,
    transferMB: res.reduce((a, e) => a + (e.encodedBodySize || 0), 0) / 1e6 } : null,
    jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null };
});

function summarize(r, frameMs) {
  const d = [...r.d].sort((a, b) => a - b);
  const q = p => d[Math.min(d.length - 1, Math.floor(p * d.length))];
  const dropped = r.d.reduce((a, x) => a + Math.max(0, Math.round(x / frameMs) - 1), 0);
  const gop = r.stats?.gopMs?.length ? [...r.stats.gopMs].sort((a, b) => a - b) : null;
  return {
    frames: r.d.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), max: +d[d.length - 1].toFixed(1),
    dropped, droppedPct: +(100 * dropped / (r.d.length + dropped)).toFixed(1),
    loafCount: r.loaf.length, loafMax: r.loaf.length ? +Math.max(...r.loaf).toFixed(0) : 0,
    draws: r.stats?.draws, proxyDraws: r.stats?.proxyDraws, nearDraws: r.stats?.nearDraws, uploads: r.stats?.uploads, tears: r.stats?.tears,
    cpuP50: r.stats?.cpuP50 != null ? +r.stats.cpuP50.toFixed(2) : null, cpuP95: r.stats?.cpuP95 != null ? +r.stats.cpuP95.toFixed(2) : null,
    gpuMB: r.stats?.gpuMB, transferMB: r.stats?.transferMB != null ? +r.stats.transferMB.toFixed(1) : null, jsHeapMB: r.jsHeapMB, mode: r.stats?.mode,
    gopP50: gop ? gop[Math.floor(gop.length / 2)] : null, gopMax: gop ? gop[gop.length - 1] : null,
  };
}

mkdirSync(OUTDIR, { recursive: true });
const profile = join(tmpdir(), 'journey-perf-' + process.pid);
const flags = ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
if (!process.env.HEADED) flags.unshift('--headless=new');
const chrome = spawn(BROWSER, [...flags, 'about:blank'], { stdio: 'ignore' });

let ws, seq = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression, awaitPromise = false) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
};

const results = { page: BASE, when: new Date().toISOString(), runs: {} };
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
  await send('Page.bringToFront');
  for (const P of PROFILES) {
    await send('Emulation.setDeviceMetricsOverride', { width: P.w, height: P.h, deviceScaleFactor: P.dpr, mobile: P.mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: P.mobile });
    for (const kind of ['idle', 'slow', 'fast', 'jumps']) {
      if (only && !only.test(`${P.tag}_${kind}`)) continue;
      await send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await send('Network.enable');
      await send('Network.setCacheDisabled', { cacheDisabled: false });
      const t0 = Date.now();
      await send('Page.navigate', { url: BASE });
      for (let k = 0; k < 200; k++) {
        await sleep(100);
        const ok = await evaluate(`document.readyState === 'complete' && !!window.__journeyReady && window.__journeyReady()`).catch(() => false);
        if (ok) break;
      }
      const loadMs = Date.now() - t0;
      await sleep(800);
      if (P.cpu > 1) await send('Emulation.setCPUThrottlingRate', { rate: P.cpu });
      const env = await evaluate(`(() => { const c = document.createElement('canvas').getContext('webgl2'); const e = c && c.getExtension('WEBGL_debug_renderer_info'); return { gl: e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : null, hz: null }; })()`);
      const raw = await evaluate(`(${PAGE_RUN})(${JSON.stringify(kind)})`, true);
      await send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const sum = summarize(raw, 1000 / 60);
      sum.readyMs = loadMs;
      results.gpu = env.gl;
      results.runs[`${P.tag}_${kind}`] = sum;
      console.log(`${P.tag}_${kind}`.padEnd(12), JSON.stringify(sum));
    }
  }
} finally {
  writeFileSync(join(OUTDIR, NAME + '.json'), JSON.stringify(results, null, 2));
  try { ws?.close(); } catch {}
  chrome.kill();
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
