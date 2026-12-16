// Device tiering for the live world: a quick, cheap GPU benchmark plus static hints -> 'high' | 'mid' | 'low' | 'none'.
//   probe(opts)  -> { name, score, ms, gpu, why }   ('none' = do not run the live world, fall back to plates / a static frame)
//   SETTINGS[name]  the knobs the renderer reads (pixel ratio cap, MSAA, instance density, LOD distances, bloom depth, texture size)
// ?tier=high|mid|low|none forces a tier (testing). The probe is ~10-25 ms on a dGPU and well under 150 ms on an iGPU; it
// draws a few 256x256 passes of an ALU-heavy fragment shader into a throw-away context and times a synchronous readback.

export const SETTINGS = {
  // high: the reference look (what the art direction was made on)
  high: { name: 'high', maxPR: 1.5, startPR: 1.25, minPR: 0.6, msaa: 4, motes: 560, rays: 14, lavFar: 80, lodScale: 1, grassFar: 22, tuftFar: 28, bloomLevels: 5, texDiv: 1, idleCapAfter: 60, fpsCap: 0, dof: 2, spikeScale: 1 },
  // mid: iGPU / laptop on battery. Same look, cheaper: lower resolution ceiling, 2x MSAA, fewer far instances
  mid:  { name: 'mid',  maxPR: 1.25, startPR: 1.0,  minPR: 0.55, msaa: 2, motes: 340, rays: 9,  lavFar: 58, lodScale: 0.8, grassFar: 16, tuftFar: 20, bloomLevels: 4, texDiv: 1, idleCapAfter: 12, fpsCap: 0, dof: 1, spikeScale: 0.7 },
  // dof: 0 off / 1 half taps / 2 full (depth-of-field pass for the p>0.85 hold); spikeScale: lavender spike-card density
  // low: weak GPU / small device: no MSAA, short draw distance, half-size textures, 30 fps when nothing moves
  low:  { name: 'low',  maxPR: 1.0, startPR: 0.8,  minPR: 0.5,  msaa: 0, motes: 160, rays: 4,  lavFar: 38, lodScale: 0.6, grassFar: 11, tuftFar: 14, bloomLevels: 3, texDiv: 2, idleCapAfter: 4,  fpsCap: 0, dof: 0, spikeScale: 0.5 },
};

const BENCH_FS = `#version 300 es
precision highp float; out vec4 o; uniform float k;
void main(){ vec2 p = gl_FragCoord.xy / 256.0; float a = 0.0;
  for (int i = 0; i < 96; i++) { p = vec2(sin(p.y * 3.1 + k) + cos(p.x * 2.7), cos(p.x * 3.3 - k) + sin(p.y * 2.3)); a += dot(p, p); }
  o = vec4(fract(a), 0.0, 0.0, 1.0); }`;
const BENCH_VS = `#version 300 es
in vec2 q; void main(){ gl_Position = vec4(q, 0.0, 1.0); }`;

function benchMs() {
  const c = new OffscreenCanvas(256, 256);
  const gl = c.getContext('webgl2', { antialias: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false });
  if (!gl) return { ms: Infinity, gpu: null, software: true };
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, BENCH_VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, BENCH_FS)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return { ms: Infinity, gpu };
  gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const q = gl.getAttribLocation(pr, 'q'); gl.enableVertexAttribArray(q); gl.vertexAttribPointer(q, 2, gl.FLOAT, false, 0, 0);
  const k = gl.getUniformLocation(pr, 'k'), px = new Uint8Array(4), runs = [];
  for (let r = 0; r < 4; r++) {
    const t0 = performance.now();
    for (let i = 0; i < 6; i++) { gl.uniform1f(k, i * 0.37 + r); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);          // synchronous: waits for the GPU
    runs.push(performance.now() - t0);
    if (performance.now() - t0 > 250) break;                             // clearly a very weak device: stop early
  }
  runs.shift();                                                          // first run includes shader compile / driver warm-up
  runs.sort((a, b2) => a - b2);
  const ext = gl.getExtension('WEBGL_lose_context'); ext && ext.loseContext();
  return { ms: runs[0] ?? Infinity, gpu, software: /swiftshader|llvmpipe|software|basic render/i.test(gpu || '') };
}

export function probe(Q = new URLSearchParams(location.search)) {
  const forced = Q.get('tier');
  const nav = navigator;
  const mem = nav.deviceMemory || 8, cores = nav.hardwareConcurrency || 4;
  const saveData = !!(nav.connection && nav.connection.saveData);
  const coarse = matchMedia('(pointer: coarse)').matches, small = Math.min(innerWidth, innerHeight) < 700;
  let b = { ms: NaN, gpu: '', software: false };
  try { b = benchMs(); } catch (e) { b = { ms: Infinity, gpu: '', software: false }; }
  const out = { score: b.ms, ms: b.ms, gpu: b.gpu, mem, cores, why: [] };
  if (forced && (SETTINGS[forced] || forced === 'none')) { out.name = forced; out.why.push('forced'); return out; }
  // thresholds calibrated so that a GTX 1660 Ti measures ~1 ms, a typical Intel UHD / Iris iGPU 6-20 ms, entry phones 25+ ms
  let name = b.ms < 5 ? 'high' : b.ms < 22 ? 'mid' : b.ms < 90 ? 'low' : 'none';
  if (b.software) { name = 'none'; out.why.push('software renderer'); }
  const cap = (n, why) => { const o = ['high', 'mid', 'low', 'none']; if (o.indexOf(n) > o.indexOf(name)) { name = n; out.why.push(why); } };
  if (mem <= 2) cap('none', 'deviceMemory<=2'); else if (mem < 4) cap('low', 'deviceMemory<4');
  if (cores <= 2) cap('low', 'cores<=2'); else if (cores <= 4) cap('mid', 'cores<=4');
  if (saveData) cap('low', 'saveData');
  if (coarse && small) cap('low', 'small touch device');
  if (/intel|mali|adreno|powervr|videocore|microsoft basic/i.test(b.gpu || '') && name === 'high') cap('mid', 'integrated GPU');
  out.name = name;
  return out;
}
