#!/usr/bin/env node
// Main-thread + frame-time probe for the live realm on the real GPU (headless Chrome, vsync/frame-limit off).
//   node live3d/tools/perf-live.mjs [query]      e.g.  "tier=high"  (default)    -> p50/p95/p99 of frame() CPU ms and of rAF delta while p sweeps 0 -> 1
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const Q = process.argv[2] || 'tier=high';
const PORT = 9700 + Math.floor(Math.random() * 200), W = +(process.env.W || 1440), H = +(process.env.H || 900);
const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const profile = join(tmpdir(), 'live3d-perf-' + process.pid);
const chrome = spawn(BROWSER, ['--headless=new', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--disable-frame-rate-limit', '--disable-gpu-vsync', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
const send = (method, params = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { res, rej })); };
const ev = async (expression, awaitPromise = false) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
try {
  let target; for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://localhost:5178/_lab/journey/live3d/${process.env.DIR ? process.env.DIR + '/' : ''}live3d.html?hud=0&noidlecap=1&${Q}` });
  for (let k = 0; k < 200; k++) { await sleep(250); if (await ev('window.__liveReady === true').catch(() => false)) break; }
  await sleep(1500);
  const res = await ev(`(async () => {
    const W = window.LiveWorld, I = W.impl, cpu = [], dt = [], calls = [], tris = []; const orig = I.frame;
    const gl = I.renderer.getContext(), gpu = [], prog = [], pc = [], tq = gl.getExtension('EXT_disjoint_timer_query_webgl2'), qs = [], syncPx = !/nosync/.test(location.search), px = new Uint8Array(4); I.frame = function (t) { const q = tq ? gl.createQuery() : null; if (q) gl.beginQuery(tq.TIME_ELAPSED_EXT, q); const t0 = performance.now(); orig.call(this, t); const t1 = performance.now(); if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); qs.push([q, gpu.length]); } cpu.push(t1 - t0); gpu.push(0); if (syncPx) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); prog.push(this.progress); pc.push(this.renderer.info.programs.length); for (let k = 0; k < qs.length; k++) { const [qq, i] = qs[k]; if (gl.getQueryParameter(qq, gl.QUERY_RESULT_AVAILABLE)) { gpu[i] = gl.getQueryParameter(qq, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(qq); qs.splice(k--, 1); } } calls.push(this.stats.calls); tris.push(this.stats.triangles); };
    const part = {}; const wrap = (obj, name, label) => { const f = obj[name]; obj[name] = function (...a) { const t0 = performance.now(); const r = f.apply(this, a); const d = performance.now() - t0; const e = part[label] ||= { max: 0, n: 0, sum: 0 }; e.n++; e.sum += d; if (d > e.max) e.max = d; return r; }; };
    wrap(I.renderer, 'render', 'scene+post render'); wrap(I.post, 'render', 'post'); wrap(I.cull, 'update', 'cull.update'); wrap(I, '_updateMotes', 'motes'); I.current.lists.forEach((l, i) => wrap(l, 'update', 'list' + (i < 3 ? i : '+')));
    let last = performance.now(); const T0 = last; const dur = 9000; I.fixedPR = true;
    for (let pass = 0; pass < (+new URLSearchParams(location.search).get('passes') || 1); pass++) { cpu.length = dt.length = gpu.length = prog.length = pc.length = calls.length = tris.length = 0; W.setProgress('lavender', 0, true); await new Promise(r => setTimeout(r, 400)); const T1 = performance.now(); last = T1; await new Promise(res => { (function s(now) { dt.push(now - last); last = now; const p = Math.min(1, (now - T1) / dur); W.setProgress('lavender', p, false); if (now - T1 < dur + 600) requestAnimationFrame(s); else res(); })(last); }); if (pass < (+new URLSearchParams(location.search).get('passes') || 1) - 1) console.log('pass', pass, 'max cpu', Math.max(...cpu)); }
    I.frame = orig;
    const q = (a, f) => { const b = a.slice(2).sort((x, y) => x - y); return +b[Math.floor(f * (b.length - 1))].toFixed(2); };
    const byP = []; for (let b = 0; b < 10; b++) { const idx = prog.map((p, i) => i).filter(i => prog[i] >= b / 10 && prog[i] < (b + 1) / 10 + (b === 9 ? 1 : 0)); const g = idx.map(i => gpu[i] || 0).sort((x, y) => x - y); if (g.length) byP.push((b / 10).toFixed(1) + ':' + g[g.length >> 1].toFixed(1) + '/' + g[Math.floor(g.length * .95)].toFixed(1)); }
    const slow = []; for (let i = 0; i < cpu.length; i++) if (cpu[i] > 10 || gpu[i] > 12) slow.push('P' + pc[i] + ' ' + i + '@' + (prog[i] || 0).toFixed(2) + ':' + cpu[i].toFixed(0) + 'c+' + (gpu[i] || 0).toFixed(0) + 'g'); 
    return { part: Object.fromEntries(Object.entries(part).map(([k, v]) => [k, 'max ' + v.max.toFixed(1) + ' avg ' + (v.sum / v.n).toFixed(2)])), slow: slow.slice(0, 12).join(' '), gpuMs_p50_p95_by_p: byP.join(' '), n: cpu.length, cpu: [q(cpu, .5), q(cpu, .95), q(cpu, .99), q(cpu, 1)], gpu: (() => { const gg = Array.from(gpu, v => v || 0); return [q(gg, .5), q(gg, .95), q(gg, .99), q(gg, 1)]; })(), gpuClean: (() => { const gg = Array.from(gpu, v => v || 0), c = gg.filter(v => v < 40); return { dropped: gg.length - c.length, p50_p95_p99: [q(c, .5), q(c, .95), q(c, .99)] }; })(), raf: [q(dt, .5), q(dt, .95), q(dt, .99), q(dt, 1)], callsMax: Math.max(...calls), trisMax: Math.max(...tris), pr: I.pixelRatio, tier: I.tier.name };
  })()`, true);
  console.log(Q, JSON.stringify(res));
} finally { try { ws?.close(); } catch {} chrome.kill(); await sleep(300); }
