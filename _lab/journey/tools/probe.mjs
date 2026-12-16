// node tools/probe.mjs "<expr>" [urlsuffix]  : evaluates an expression in the journey page after load
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const PORT = 9335, sleep = ms => new Promise(r => setTimeout(r, ms));
const B = ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const prof = join(tmpdir(), 'probe-' + process.pid);
const ch = spawn(B, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pend = new Map();
const send = (m, p = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise(r => pend.set(id, r)); };
try {
  let t; for (let k = 0; k < 50 && !t; k++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x => x.type === 'page'); } catch {} }
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } if (m.method === 'Runtime.consoleAPICalled') console.log('console:', m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 300)); });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:5178/_lab/journey/' + (process.argv[3] || '') });
  await sleep(+(process.env.WAIT||9000));
  const r = await send('Runtime.evaluate', { expression: process.argv[2], returnByValue: true, awaitPromise: true });
  console.log(JSON.stringify(r.result?.value ?? r));
} finally { ws?.close(); ch.kill(); await sleep(300); try { rmSync(prof, { recursive: true, force: true }); } catch {} }
