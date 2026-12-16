// quick probe: node tools/probe.mjs "<js expression>" [seconds-before] [query]
import { spawn } from 'node:child_process';
import { join } from 'node:path'; import { tmpdir } from 'node:os';
const [expr, secs = '8', query = ''] = process.argv.slice(2);
const PORT = 9300 + Math.floor(Math.random() * 100);
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'pr-' + process.pid)}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let t; for (let k = 0; k < 50 && !t; k++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x => x.type === 'page'); } catch {} }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const pend = new Map(); const logs = [];
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || m.error); pend.delete(m.id); } else if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 300)); else if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || '').slice(0, 300)); else if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) logs.push('HTTP ' + m.params.response.status + ' ' + m.params.response.url); });
const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
await send('Runtime.enable'); await send('Network.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const W=window.Worker;window.__wlog=[];window.Worker=function(u,o){const w=new W(u,o);w.addEventListener('error',e=>__wlog.push('werr '+e.message+' '+e.filename+':'+e.lineno));w.addEventListener('message',e=>{const t=e.data&&e.data.type;__wlog.push('m:'+t+(e.data.message?' '+e.data.message:''))});const p=w.postMessage.bind(w);w.postMessage=(m,t)=>{__wlog.push('p:'+m.type+(m.items?'['+m.items.length+']':''));return p(m,t)};return w};})();`});
await send('Page.navigate', { url: `http://localhost:5190/${query}` });
await sleep(Number(secs) * 1000);
const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
console.log(JSON.stringify(r.result ? r.result.value : r, null, 1)); console.log(logs.slice(0, 30).join('\n'));
chrome.kill(); process.exit(0);
