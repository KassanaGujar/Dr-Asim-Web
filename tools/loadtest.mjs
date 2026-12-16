#!/usr/bin/env node
// Entry-preloader test: cold (+ optional warm) load in headless Chrome, with network throttling. Needs: node tools/serve.mjs
//   node tools/loadtest.mjs [desk|phone] ; env: NET=10m|4m  WARM=1  SW=1 (service worker on localhost)  Q=extra query  TAG=name  STOP=entered|full
// Reports: time to Enter button, to 100%, to entered; requests per URL (duplicate network downloads); screenshots at 0%, ~50%, 100%.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const kind = process.argv[2] || 'desk';
const SIZE = kind === 'phone' ? { w: 390, h: 844, dpr: 2, mobile: true } : { w: 1440, h: 900, dpr: 1, mobile: false };
const NET = { '10m': { latency: 40, down: 10e6 / 8 }, '4m': { latency: 150, down: 4e6 / 8 } }[process.env.NET || ''];
const q = [process.env.SW ? 'sw=1' : '', process.env.Q || ''].filter(Boolean).join('&');
const URL0 = `http://localhost:${process.env.PORT || 5190}/${q ? '?' + q : ''}`;
const OUT = process.env.OUT || 'C:/dev/dr-asim-web/_shots'; mkdirSync(OUT, { recursive: true });
const TAG = process.env.TAG || `${kind}_${process.env.NET || 'none'}`;
const PORT = 9500 + Math.floor(Math.random() * 400);
const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(BROWSER, ['--headless=new', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'lt-' + process.pid)}`, '--no-first-run', '--hide-scrollbars'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
let reqs, errors, bad;
const reset = () => { reqs = new Map(); errors = []; bad = []; }; reset();
const shot = async n => { const r = await send('Page.captureScreenshot', { format: 'png' }); const f = join(OUT, `loader_${TAG}_${n}.png`); writeFileSync(f, Buffer.from(r.data, 'base64')); return f; };
async function visit(label) {
  reset();
  const t0 = Date.now(), R = { label }, shots = {};
  await send('Page.navigate', { url: URL0 });
  const st = () => ev(`(() => { const p = window.__preload; return p ? { pct: p.pct, real: +p.real.toFixed(3), can: p.canEnter, ent: p.entered, how: p.how, live: p.live, tier: p.tier, t: p.t, late: p.jobs.filter(j=>j.td).sort((a,b)=>b.td-a.td).slice(0,4).map(j=>j.rel+' '+Math.round(j.td)+(j.hit?' hit':'')), failed: p.failed.length, bytes: p.totalBytes, vid: p.useVideo } : null })()`).catch(() => null);
  let last, seen = new Set();
  for (let k = 0; k < (Number(process.env.MAXS || 600) * 10); k++) {
    if (process.env.DEBUG && k % 50 === 0) console.error(Math.round((Date.now() - t0) / 1000) + "s", JSON.stringify(last && { pct: last.pct, real: last.real, can: last.can, bytes: last.bytes, failed: last.failed, live: last.live }));
    last = await st();
    if (last) {
      if (!seen.has('0') && last.pct <= 3 && !last.can) { seen.add('0'); shots.p0 = await shot('0pct'); }
      if (!seen.has('can') && last.can) { seen.add('can'); await sleep(700); shots.can = await shot(`enter_${(await st()).pct}pct`); }
      if (!seen.has('50') && last.pct >= 50 && !last.ent) { seen.add('50'); shots.p50 = await shot('50pct'); }
      if (!seen.has('100') && last.pct >= 100 && !last.ent) { seen.add('100'); shots.p100 = await shot('100pct'); }
      if (last.ent) break;
    }
    await sleep(last && last.pct > 3 ? 100 : 40);
  }
  R.final = last; R.wallSeconds = +((Date.now() - t0) / 1000).toFixed(1);
  R.msTo = { enterBtn: Math.round(last.t.enterBtn), full: Math.round(last.t.full), entered: Math.round(last.t.entered) };
  await sleep(1500);
  R.focus = await ev(`document.activeElement && (document.activeElement.id || document.activeElement.tagName)`);
  const byUrl = {};
  for (const [, r] of reqs) { const o = byUrl[r.url] ||= { net: 0, cache: 0, bytes: 0, st: [] }; r.fromCache ? o.cache++ : o.net++; o.bytes = Math.max(o.bytes, r.enc || 0); o.st.push(r.status); }
  R.requests = Object.keys(byUrl).length;
  R.netMB = +[...reqs.values()].reduce((s, r) => s + (r.enc || 0), 0) / 1e6;
  R.netMB = +R.netMB.toFixed(2);
  R.dupDownloads = Object.entries(byUrl).filter(([, o]) => o.net > 1 && o.st.filter(s => s === 200).length > 1).map(([u, o]) => `${u.replace(/^.*localhost:\d+/, '')} x${o.net} ${o.st}`);
  R.revalidations304 = Object.entries(byUrl).filter(([, o]) => o.net > 1 && o.st.includes(304)).length;
  R.bad = bad; R.errors = errors; R.shots = shots;
  return R;
}
try {
  let target; for (let k = 0; k < 50 && !target; k++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    const P = m.params;
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (P.exceptionDetails.exception?.description || P.exceptionDetails.text).slice(0, 200));
    else if (m.method === 'Runtime.consoleAPICalled' && P.type === 'error') errors.push('console.error: ' + P.args.map(a => a.value ?? a.description).join(' ').slice(0, 200));
    else if (m.method === 'Network.requestWillBeSent') reqs.set(P.requestId, { url: P.request.url, status: 0 });
    else if (m.method === 'Network.responseReceived') { const r = reqs.get(P.requestId); if (r) { r.status = P.response.status; r.fromCache = !!(P.response.fromDiskCache || P.response.fromPrefetchCache || P.response.fromServiceWorker); } if (P.response.status >= 400) bad.push(`${P.response.status} ${P.response.url}`); }
    else if (m.method === 'Network.loadingFailed' && !P.canceled) bad.push(`FAILED ${reqs.get(P.requestId)?.url} ${P.errorText}`);
    else if (m.method === 'Network.loadingFinished') { const r = reqs.get(P.requestId); if (r) r.enc = P.encodedDataLength; }
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: SIZE.w, height: SIZE.h, deviceScaleFactor: SIZE.dpr, mobile: SIZE.mobile });
  if (SIZE.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  if (NET) await send('Network.emulateNetworkConditions', { offline: false, latency: NET.latency, downloadThroughput: NET.down, uploadThroughput: NET.down });
  await send('Network.setCacheDisabled', { cacheDisabled: false });
  const out = [await visit('cold')];
  if (process.env.WARM) { await sleep(1500); out.push(await visit('warm')); }
  console.log(JSON.stringify(out, null, 1));
} catch (e) { console.log('FAIL', e.stack || e); }
finally { try { ws && ws.close(); } catch {} chrome.kill(); setTimeout(() => process.exit(0), 300); }
