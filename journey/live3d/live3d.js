// Live three.js version of the lavender realm. Exposes window.LiveWorld (see bottom).
//   init(canvas) -> LiveWorld;  loadRealm(id) -> Promise;  setProgress(realmId, p);  camera / renderer / scene
// Data comes from Godot via export_web/export_realm.gd + bake_realm.gd (see realms/<id>/manifest.json).
import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/jsm/loaders/GLTFLoader.js';
import * as SH from './shaders.js';
import { Post } from './post.js';
import { probe as probeTier, SETTINGS as TIERS } from './tier.js';

const BASE = new URL('.', import.meta.url).href;
const Q = new URLSearchParams(location.search);

// ------------------------------------------------------------------ small helpers
// Network layer: every file is fetched once (memoised by URL) so prefetch(id) can warm a realm in the background at low
// priority and loadRealm(id) later just awaits the same promises. `downloaded` counts wire-level payload sizes as delivered.
let downloaded = 0;
const dlLog = [];
const net = new Map();
function fetchRaw(url, priority = 'auto') {
  let p = net.get(url);
  if (!p) { p = fetch(url, { priority }).then(r => { if (!r.ok) throw new Error(r.status + ' ' + url); return r.blob(); }).then(b => { downloaded += b.size; dlLog.push([url.split('/').pop(), b.size]); return b; }); net.set(url, p); p.catch(() => net.delete(url)); }
  return p;
}
const dropRaw = url => net.delete(url);
async function fetchBuf(url, pr) { const b = await fetchRaw(url, pr); return b.arrayBuffer(); }
async function fetchJson(url, pr) { return JSON.parse(await (await fetchRaw(url, pr)).text()); }
async function fetchBitmap(url, flipY = false, pr, resize) {
  const blob = await fetchRaw(url, pr);
  return createImageBitmap(blob, { imageOrientation: flipY ? 'flipY' : 'none', premultiplyAlpha: 'none', ...(resize || {}) });   // decoded off the main thread
}
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
const idle = (ms = 50) => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: ms }) : setTimeout(r, 0)));
function gltfParse(buf) { return new Promise((res, rej) => new GLTFLoader().parse(buf, '', res, rej)); }
function tex(img, { repeat = false, aniso = 8, mip = true } = {}) {
  const t = new THREE.Texture(img);
  t.generateMipmaps = mip; t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
  t.anisotropy = aniso;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; else t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.flipY = false; t.needsUpdate = true; return t;
}
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function proceduralLeafTexture(size = 256) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  g.fillStyle = '#1a1a1a'; g.fillRect(0, 0, size, size);
  let s = 1234567; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < 900; i++) {
    const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI, L = 7 + rnd() * 10, W = L * (0.35 + rnd() * 0.2), v = 90 + rnd() * 165 | 0;
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
      const px = x + ox, py = y + oy; if (px < -30 || py < -30 || px > size + 30 || py > size + 30) continue;
      g.save(); g.translate(px, py); g.rotate(a); g.fillStyle = `rgb(${v},${v},${v})`;
      g.beginPath(); g.ellipse(0, 0, L, W, 0, 0, Math.PI * 2); g.fill(); g.restore();
    }
  }
  return new THREE.CanvasTexture(c);
}
function proceduralNoiseTexture(size = 256) {
  const d = new Uint8Array(size * size * 4); let s = 987654321; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const grid = (n) => { const a = new Float32Array(n * n); for (let i = 0; i < a.length; i++) a[i] = rnd(); return a; };
  const g8 = grid(8), g16 = grid(16), g32 = grid(32), g64 = grid(64);
  const samp = (a, n, x, y) => { const fx = x * n, fy = y * n, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy; const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const A = a[(iy % n) * n + (ix % n)], B = a[(iy % n) * n + ((ix + 1) % n)], C = a[(((iy + 1) % n)) * n + (ix % n)], D = a[((iy + 1) % n) * n + ((ix + 1) % n)];
    return lerp(lerp(A, B, sx), lerp(C, D, sx), sy); };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, i = (y * size + x) * 4;
    const r = samp(g8, 8, u, v) * 0.5 + samp(g16, 16, u, v) * 0.3 + samp(g32, 32, u, v) * 0.2;
    const gg = samp(g32, 32, u, v) * 0.5 + samp(g64, 64, u, v) * 0.5;
    d[i] = r * 255; d[i + 1] = gg * 255; d[i + 2] = 128; d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t;
}

// ------------------------------------------------------------------ instance lists with CPU frustum + distance LOD
const _frustum = new THREE.Frustum(); const _pv = new THREE.Matrix4();
class Cull {
  constructor() { this.p = new Float32Array(24); this.cx = 0; this.cy = 0; this.cz = 0; }
  update(cam) {
    _pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); _frustum.setFromProjectionMatrix(_pv);
    for (let i = 0; i < 6; i++) { const pl = _frustum.planes[i]; this.p[i * 4] = pl.normal.x; this.p[i * 4 + 1] = pl.normal.y; this.p[i * 4 + 2] = pl.normal.z; this.p[i * 4 + 3] = pl.constant; }
    this.cx = cam.position.x; this.cy = cam.position.y; this.cz = cam.position.z;
  }
  vis(x, y, z, r) { const p = this.p; for (let i = 0; i < 24; i += 4) if (p[i] * x + p[i + 1] * y + p[i + 2] * z + p[i + 3] < -r) return false; return true; }
}

function instGeometry(src, layout) {
  const g = new THREE.InstancedBufferGeometry();
  g.index = src.index;
  for (const k of Object.keys(src.attributes)) g.setAttribute(k, src.attributes[k]);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  g.instanceCount = 0;
  const arr = new Float32Array(layout.cap * layout.stride);
  const ib = new THREE.InstancedInterleavedBuffer(arr, layout.stride, 1); ib.setUsage(THREE.DynamicDrawUsage);
  for (const [name, size, off] of layout.attrs) g.setAttribute(name, new THREE.InterleavedBufferAttribute(ib, size, off));
  return { g, arr, ib };
}

// rows: Float32Array(n*16)  [row0(4), row1(4), row2(4), custom(4)]
// bands: optional LOD cross-fade (dithered in the shader): stride 17 adds iF (1 = opaque, 0..1 near LOD fading out, -1..0 far LOD fading in)
class RowList {
  constructor(rows, lods, mat, { radius = 1.0, maxDist = 90, lodDist = [], pad = 0, fade = 0, mats = null } = {}) {
    this.rows = rows; this.n = rows.length / 16; this.radius = radius; this.maxD2 = maxDist * maxDist; this.lodD2 = lodDist.map(d => d * d);
    this.stride = fade ? 17 : 16; this.fade = fade;
    this.bandLo2 = lodDist.map(d => { const w = fade * d; return (d - w) * (d - w); }); this.bandHi2 = lodDist.map(d => { const w = fade * d; return (d + w) * (d + w); });
    this.bandW = lodDist.map(d => fade * d); this.bandD = lodDist;
    const attrs = [['iR0', 4, 0], ['iR1', 4, 4], ['iR2', 4, 8], ['iC', 4, 12]]; if (fade) attrs.push(['iF', 1, 16]);
    this.lods = lods.map((geo, li) => {
      const L = instGeometry(geo, { cap: this.n * (fade ? 1.5 : 1) | 0, stride: this.stride, attrs });
      const mesh = new THREE.Mesh(L.g, (mats && mats[li]) || mat); mesh.frustumCulled = false; return Object.assign(L, { mesh, count: 0 });
    });
    this.forceLod = null;
  }
  get meshes() { return this.lods.map(l => l.mesh); }
  _put(L, R, o, f) { const d = L.count * this.stride, A = L.arr; if (d + this.stride > A.length) return; for (let k = 0; k < 16; k++) A[d + k] = R[o + k]; if (this.fade) A[d + 16] = f; L.count++; }
  update(cull) {
    const R = this.rows, n = this.n, lods = this.lods, nl = lods.length, fade = this.fade, st = this.stride;
    for (const l of lods) l.count = 0;
    const cx = cull.cx, cy = cull.cy, cz = cull.cz, rad = this.radius;
    for (let i = 0; i < n; i++) {
      const o = i * 16, x = R[o + 3], y = R[o + 7], z = R[o + 11];
      const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz + (y - cy) * (y - cy);
      if (d2 > this.maxD2) continue;
      if (!cull.vis(x, y + 0.2, z, rad)) continue;
      let li = 0; while (li < nl - 1 && d2 > this.lodD2[li]) li++;
      if (fade) {
        // inside a boundary band the instance is drawn by both neighbouring LODs with complementary dither masks
        let done = false;
        for (let b = 0; b < nl - 1; b++) {
          if (d2 > this.bandLo2[b] && d2 < this.bandHi2[b]) {
            const t = (Math.sqrt(d2) - (this.bandD[b] - this.bandW[b])) / (2 * this.bandW[b]);       // 0 near edge .. 1 far edge
            this._put(lods[b], R, o, Math.max(1 - t, 0.001)); this._put(lods[b + 1], R, o, -Math.max(t, 0.001)); done = true; break;
          }
        }
        if (done) continue;
        this._put(lods[li], R, o, 1); continue;
      }
      const L = lods[li], d = L.count * 16, A = L.arr; for (let k = 0; k < 16; k++) A[d + k] = R[o + k]; L.count++;
    }
    for (const l of lods) { l.g.instanceCount = l.count; l.mesh.visible = l.count > 0; l.ib.clearUpdateRanges(); if (l.count) l.ib.addUpdateRange(0, l.count * st); l.ib.needsUpdate = true; }
  }
  stats(tris) { let t = 0; this.lods.forEach((l, i) => t += l.count * (tris[i] || 0)); return t; }
}

// grass: Float32Array(n*6) [x,y,z,yaw,sxz,sy]
class GrassList {
  constructor(src, lods, mat, { radius = 0.6, lodDist = [], maxDist = 24 } = {}) {
    this.src = src; this.n = src.length / 6; this.radius = radius; this.lodD2 = lodDist.map(d => d * d); this.maxD2 = maxDist * maxDist;
    this.lods = lods.map(geo => {
      const L = instGeometry(geo, { cap: this.n, stride: 6, attrs: [['iA', 4, 0], ['iB', 2, 4]] });
      const mesh = new THREE.Mesh(L.g, mat); mesh.frustumCulled = false; return Object.assign(L, { mesh, count: 0 });
    });
  }
  get meshes() { return this.lods.map(l => l.mesh); }
  update(cull) {
    const S = this.src, n = this.n, lods = this.lods, nl = lods.length;
    for (const l of lods) l.count = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 6, x = S[o], y = S[o + 1], z = S[o + 2];
      const dx = x - cull.cx, dz = z - cull.cz, d2 = dx * dx + dz * dz;
      if (d2 > this.maxD2 || !cull.vis(x, y + 0.1, z, this.radius)) continue;
      let li = 0; while (li < nl - 1 && d2 > this.lodD2[li]) li++;
      const L = lods[li], d = L.count * 6, A = L.arr; A[d] = S[o]; A[d + 1] = S[o + 1]; A[d + 2] = S[o + 2]; A[d + 3] = S[o + 3]; A[d + 4] = S[o + 4]; A[d + 5] = S[o + 5]; L.count++;
    }
    for (const l of lods) { l.g.instanceCount = l.count; l.mesh.visible = l.count > 0; l.ib.clearUpdateRanges(); if (l.count) l.ib.addUpdateRange(0, l.count * 6); l.ib.needsUpdate = true; }
  }
  stats(tris) { let t = 0; this.lods.forEach((l, i) => t += l.count * (tris[i] || 0)); return t; }
}

function rows12to16(a) { const n = a.length / 12, o = new Float32Array(n * 16); for (let i = 0; i < n; i++) o.set(a.subarray(i * 12, i * 12 + 12), i * 16); return o; }

function decodeNear(buf, m) {
  const n = m.n, b = m.offset; let o = b;
  const p16 = new Int16Array(buf.slice(o, o + n * 6)); o += n * 6;
  const n8 = new Int8Array(buf.slice(o, o + n * 4)); o += n * 4;
  const c8 = new Uint8Array(buf.slice(o, o + n * 4)); o += n * 4;
  const m8 = new Uint8Array(buf.slice(o, o + n * 4)); o += n * 4;
  const idx = new Uint16Array(buf.slice(o, o + m.ni * 2));
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 4), uv = new Float32Array(n * 2), uv1 = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) { pos[i * 3 + k] = p16[i * 3 + k] / 32767 * m.h[k] + m.c[k]; nor[i * 3 + k] = n8[i * 4 + k] / 127; }
    col[i * 4] = c8[i * 4] / 255; col[i * 4 + 1] = c8[i * 4 + 1] / 255; col[i * 4 + 2] = c8[i * 4 + 2] / 255; col[i * 4 + 3] = c8[i * 4 + 3] / 255;   // rgb, ao
    uv[i * 2] = m8[i * 4] / 255; uv[i * 2 + 1] = m8[i * 4 + 1] / 255;      // part, bend
    uv1[i * 2] = m8[i * 4 + 2] / 255; uv1[i * 2 + 1] = 0;                  // phase
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2)); g.setIndex(new THREE.BufferAttribute(idx, 1)); return g;
}

// far lavender LOD: a lumpy dome (~40 triangles), colours taken from the real bush mesh
function makeDome(refGeo) {
  const col = refGeo.getAttribute('color'), part = refGeo.getAttribute('uv');
  const fl = [0, 0, 0], fo = [0, 0, 0]; let nf = 0, no = 0;
  for (let i = 0; i < col.count; i++) { if (part.getX(i) > 0.75) { fl[0] += col.getX(i); fl[1] += col.getY(i); fl[2] += col.getZ(i); nf++; } else { fo[0] += col.getX(i); fo[1] += col.getY(i); fo[2] += col.getZ(i); no++; } }
  const fc = fl.map(v => v / Math.max(nf, 1)), lc = fo.map(v => v / Math.max(no, 1));
  const segs = 10, rings = 3, pos = [], nor = [], colr = [], uvs = [], uv1 = [], idx = [];
  const radius = 0.6, height = 0.62; let s = 77; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const push = (x, y, z, nx, ny, nz, c, ao, partv, bend) => { pos.push(x, y, z); const l = Math.hypot(nx, ny, nz); nor.push(nx / l, ny / l, nz / l); colr.push(c[0], c[1], c[2], ao); uvs.push(partv, bend); uv1.push(rnd(), 0); };
  for (let r = 0; r <= rings; r++) {
    const f = r / rings; const phi = f * 1.25; const rr = Math.sin(phi) * radius, yy = Math.cos(phi) * height;
    for (let k = 0; k < segs; k++) {
      const a = k / segs * Math.PI * 2, lump = 1 + (rnd() - 0.5) * 0.3;
      const x = Math.cos(a) * rr * lump, z = Math.sin(a) * rr * lump, y = Math.max(yy * lump, 0) + (r === 0 ? 0.04 : 0);
      const top = 1 - f;
      const c = top > 0.34 ? fc : lc;
      push(x, y, z, x * 0.9, 0.7 + top, z * 0.9, c, 0.45 + 0.55 * top, top > 0.34 ? 1.0 : 0.5, 0.25 + 0.5 * top);
    }
  }
  for (let r = 0; r < rings; r++) for (let k = 0; k < segs; k++) {
    const a = r * segs + k, b = r * segs + (k + 1) % segs, c = (r + 1) * segs + k, d = (r + 1) * segs + (k + 1) % segs;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 4)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); g.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
  g.setIndex(idx); return g;
}

// ------------------------------------------------------------------ procedural lavender LODs: spike cards
// A bush = thin stems (ribbons) + many small floret-spike cards (crossed quads, the floret whorls are drawn by SPIKE_FS) + silvery leaf blades.
// Mesh space matches the Godot bush (radius ~0.36, height ~0.58). attributes: aux = (part, wind weight, phase, tone), cuv = (u, v).
function makeSpikeBush(seed, o) {
  const HP = o.headPart || 1;
  let s = seed >>> 0; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const pos = [], nor = [], aux = [], cuv = [], idx = [];
  const V = (x, y, z, nx, ny, nz, part, bend, ph, tone, u, v) => { pos.push(x, y, z); const l = Math.hypot(nx, ny, nz) || 1; nor.push(nx / l, ny / l, nz / l); aux.push(part, bend, ph, tone); cuv.push(u, v); return pos.length / 3 - 1; };
  const domeN = (x, y, z, up = 0.55) => [x * 2.2, (y - 0.1) * 1.4 + up, z * 2.2];
  for (let i = 0; i < o.spikes; i++) {
    const rf = Math.sqrt((i + 0.5) / o.spikes), az = i * 2.399963 + (rnd() - 0.5) * 0.9, ca = Math.cos(az), sa = Math.sin(az);
    const r0 = 0.015 + 0.075 * rf * rnd() ** 0.5, th0 = 0.08 + rf * 0.62 + (rnd() - 0.5) * 0.28;
    const Ls = (o.stemLen[0] + rnd() * (o.stemLen[1] - o.stemLen[0])) * (1.0 - 0.18 * rf), Lh = o.headLen[0] + rnd() * (o.headLen[1] - o.headLen[0]);
    const ph = rnd(), tone = rnd(), wS = o.stemW * (0.8 + 0.5 * rnd());
    let x = ca * r0, y = 0.03, z = sa * r0;
    const sx = rnd() < 0.5 ? [-sa, 0, ca] : [ca, 0.6, sa];                     // ribbon orientation: tangential or radial
    const sl = Math.hypot(...sx); const sv = sx.map(c => c / sl);
    const segs = o.stemSegs; let dir = [0, 1, 0]; let prev = null;
    if (segs > 0) {
      for (let k = 0; k <= segs; k++) {
        const t = k / segs, th = th0 * (0.45 + 0.55 * t);
        if (k > 0) { const dl = Ls / segs; dir = [Math.sin(th) * ca, Math.cos(th), Math.sin(th) * sa]; x += dir[0] * dl; y += dir[1] * dl; z += dir[2] * dl; }
        else dir = [Math.sin(th) * ca, Math.cos(th), Math.sin(th) * sa];
        const n = domeN(x, y, z), w = wS * (1 - 0.35 * t);
        const a = V(x - sv[0] * w, y - sv[1] * w, z - sv[2] * w, n[0], n[1], n[2], 0, Math.pow(t, 1.3) * 0.9, ph, tone, 0, t);
        const b = V(x + sv[0] * w, y + sv[1] * w, z + sv[2] * w, n[0], n[1], n[2], 0, Math.pow(t, 1.3) * 0.9, ph, tone, 1, t);
        if (prev) idx.push(prev[0], prev[1], a, prev[1], b, a); prev = [a, b];
      }
    } else {                                                              // no stem ribbon: jump straight to the head
      const th = th0; dir = [Math.sin(th) * ca, Math.cos(th), Math.sin(th) * sa]; x += dir[0] * Ls; y += dir[1] * Ls; z += dir[2] * Ls;
    }
    // head: `cards` quads around the axis
    const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let e1 = [dir[1] * ref[2] - dir[2] * ref[1], dir[2] * ref[0] - dir[0] * ref[2], dir[0] * ref[1] - dir[1] * ref[0]]; const el = Math.hypot(...e1); e1 = e1.map(c => c / el);
    const e2 = [dir[1] * e1[2] - dir[2] * e1[1], dir[2] * e1[0] - dir[0] * e1[2], dir[0] * e1[1] - dir[1] * e1[0]];
    const rot = rnd() * 3.14159;
    for (let c = 0; c < o.cards; c++) {
      const a = rot + c * Math.PI / o.cards, cs = Math.cos(a), sn = Math.sin(a), side = [e1[0] * cs + e2[0] * sn, e1[1] * cs + e2[1] * sn, e1[2] * cs + e2[2] * sn];
      const hw = o.headW * (0.85 + 0.3 * rnd()) * 0.5;
      const tx = x + dir[0] * Lh, ty = y + dir[1] * Lh, tz = z + dir[2] * Lh;
      const n0 = domeN(x, y, z, 0.7), n1 = domeN(tx, ty, tz, 0.7);
      const a0 = V(x - side[0] * hw, y - side[1] * hw, z - side[2] * hw, n0[0], n0[1], n0[2], HP, 0.95, ph, tone, 0, 0);
      const a1 = V(x + side[0] * hw, y + side[1] * hw, z + side[2] * hw, n0[0], n0[1], n0[2], HP, 0.95, ph, tone, 1, 0);
      const b0 = V(tx - side[0] * hw, ty - side[1] * hw, tz - side[2] * hw, n1[0], n1[1], n1[2], HP, 1.0, ph, tone, 0, 1);
      const b1 = V(tx + side[0] * hw, ty + side[1] * hw, tz + side[2] * hw, n1[0], n1[1], n1[2], HP, 1.0, ph, tone, 1, 1);
      idx.push(a0, a1, b0, a1, b1, b0);
    }
  }
  // leaf blades (silvery tufts under the spikes)
  for (let i = 0; i < o.blades; i++) {
    const az = rnd() * 6.2832, ca = Math.cos(az), sa = Math.sin(az), r0 = 0.01 + rnd() * 0.1, th0 = 0.35 + rnd() * 0.85 * (o.spread || 1), L = o.bladeLen[0] + rnd() * (o.bladeLen[1] - o.bladeLen[0]);
    const ph = rnd(), tone = rnd(), w0 = o.bladeW * (0.7 + 0.6 * rnd()); let x = ca * r0, y = 0.02, z = sa * r0; const side = [-sa, 0, ca]; let prev = null;
    for (let k = 0; k <= o.bladeSegs; k++) {
      const t = k / o.bladeSegs; if (k > 0) { const th = th0 + t * 0.55, dl = L / o.bladeSegs; x += Math.sin(th) * ca * dl; y += Math.cos(th) * dl; z += Math.sin(th) * sa * dl; }
      const n = domeN(x, y, z, 0.9), w = w0 * (1 - t * 0.92), bnd = 0.25 + 0.5 * t;
      if (k === o.bladeSegs) { const c = V(x, y, z, n[0], n[1], n[2], 0.5, bnd, ph, tone, 0.5, t); idx.push(prev[0], prev[1], c); }
      else { const a = V(x - side[0] * w, y, z - side[2] * w, n[0], n[1], n[2], 0.5, bnd, ph, tone, 0, t), b = V(x + side[0] * w, y, z + side[2] * w, n[0], n[1], n[2], 0.5, bnd, ph, tone, 1, t); if (prev) idx.push(prev[0], prev[1], a, prev[1], b, a); prev = [a, b]; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aux', new THREE.Float32BufferAttribute(aux, 4)); g.setAttribute('cuv', new THREE.Float32BufferAttribute(cuv, 2));
  g.setIndex(new THREE.BufferAttribute(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1)); return g;
}
// far-field lavender: opaque lumpy dome (~60 tris), no cards: drawn beyond ~30 m by SPIKE_FAR_FS (no discard, no floret maths).  cuv = (azimuth, height 0..1)
function makeFarDome(seed) {
  let s = seed >>> 0; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const segs = 10, rings = 3, pos = [], nor = [], aux = [], cuv = [], idx = [], R = 0.4, H = 0.6;
  for (let r = 0; r <= rings; r++) {
    const f = r / rings, phi = f * 1.45, rr = Math.sin(phi) * R, yy = Math.cos(phi) * H;
    for (let k = 0; k < segs; k++) {
      const a = k / segs * Math.PI * 2, lump = 1 + (rnd() - 0.5) * 0.3, x = Math.cos(a) * rr * lump, z = Math.sin(a) * rr * lump, y = Math.max(yy * lump, 0) + 0.03, v = Math.min(y / 0.62, 1);
      pos.push(x, y, z); const nx = x * 0.9, ny = 0.7 + (1 - f), nz = z * 0.9, l = Math.hypot(nx, ny, nz); nor.push(nx / l, ny / l, nz / l);
      aux.push(v > 0.42 ? 1 : 0.5, 0.25 + 0.5 * v, rnd(), rnd()); cuv.push(k / segs, v);
    }
  }
  for (let r = 0; r < rings; r++) for (let k = 0; k < segs; k++) { const a = r * segs + k, b = r * segs + (k + 1) % segs, c = (r + 1) * segs + k, d = (r + 1) * segs + (k + 1) % segs; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aux', new THREE.Float32BufferAttribute(aux, 4)); g.setAttribute('cuv', new THREE.Float32BufferAttribute(cuv, 2)); g.setIndex(idx); return g;
}
// LOD specs (spike counts scale with the tier): near ~2.7k tris (0-5 m), mid ~0.9k (5-13 m), mid-far ~0.25k (13-32 m), far dome ~60 tris (32 m+)
function spikeLods(variant, scale) {
  const sc = (n) => Math.max(8, Math.round(n * scale));
  const base = { stemW: 0.0017, bladeLen: [0.13, 0.27], bladeW: 0.010 };
  return [
    makeSpikeBush(1000 + variant * 77, { ...base, spikes: sc(105), stemSegs: 4, cards: 3, stemLen: [0.32, 0.44], headLen: [0.12, 0.18], headW: 0.0135, blades: sc(170), bladeSegs: 2 }),
    makeSpikeBush(2000 + variant * 77, { ...base, spikes: sc(92), stemSegs: 2, cards: 2, stemLen: [0.32, 0.44], headLen: [0.12, 0.17], headW: 0.018, stemW: 0.0026, blades: sc(50), bladeSegs: 2, headPart: 0.92 }),
    makeSpikeBush(3000 + variant * 77, { ...base, spikes: sc(34), stemSegs: 0, cards: 2, stemLen: [0.34, 0.42], headLen: [0.14, 0.2], headW: 0.04, blades: sc(18), bladeSegs: 1, bladeW: 0.02, bladeLen: [0.12, 0.22], headPart: 0.86 }),
    makeFarDome(4000 + variant * 77),
  ];
}
// dark rounded green-grey bushes (lavender without flowers): fountain of silvery blades, 2 LODs
function shrubLods(scale) {
  const sc = (n) => Math.max(10, Math.round(n * scale));
  const o = { spikes: 0, stemSegs: 0, cards: 0, stemLen: [0.3, 0.4], headLen: [0.1, 0.1], headW: 0.01, stemW: 0.002 };
  return [
    makeSpikeBush(9100, { ...o, blades: sc(340), bladeSegs: 2, bladeLen: [0.16, 0.34], bladeW: 0.0165, spread: 0.6 }),
    makeSpikeBush(9200, { ...o, blades: sc(80), bladeSegs: 1, bladeLen: [0.16, 0.3], bladeW: 0.036, spread: 0.6 }),
  ];
}
// field variety, done at load from the exported bush positions (no extra bytes): low-frequency drifts of colour (deep violet <-> blue-violet, pink/magenta, white), per-bush size and height,
// small bare gaps and dark rounded shrubs. rows: Float32Array(n*16) [3x4 matrix rows, iC(x hue drift 0..1, y tone, z phase, w variety 0 violet 1 pink 2 white)]
const _h2 = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
const _vn = (x, y) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy); return lerp(lerp(_h2(ix, iy), _h2(ix + 1, iy), sx), lerp(_h2(ix, iy + 1), _h2(ix + 1, iy + 1), sx), sy); };
const _fbm = (x, y, sc, ox, oy) => { x = x * sc + ox; y = y * sc + oy; return _vn(x, y) * 0.62 + _vn(x * 2.13 + 7.1, y * 2.13 + 3.3) * 0.38; };
function varyField(rows, curve, seed) {
  const n = rows.length / 16, F = { hue: new Float32Array(n), pink: new Float32Array(n), white: new Float32Array(n), shrub: new Float32Array(n), gap: new Float32Array(n), size: new Float32Array(n), pd: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const x = rows[i * 16 + 3], z = rows[i * 16 + 11];
    F.hue[i] = _fbm(x, z, 0.13, 3 + seed, 0); F.pink[i] = _fbm(x, z, 0.21, 40 + seed, 9); F.white[i] = _fbm(x, z, 0.26, -17, 60 + seed); F.shrub[i] = _fbm(x, z, 0.3, 90, -20 + seed); F.gap[i] = _fbm(x, z, 0.38, 12 + seed, 77); F.size[i] = _fbm(x, z, 0.16, 55, 5 + seed);
    let m = 1e9; for (let k = 0; k < curve.length; k++) { const dx = curve[k][0] - x, dz = curve[k][1] - z, d = dx * dx + dz * dz; if (d < m) m = d; } F.pd[i] = Math.sqrt(m);
  }
  const top = (a, frac) => { const b = Float32Array.from(a).sort(); return b[Math.min(n - 1, Math.floor(n * (1 - frac)))]; };
  const tShrub = top(F.shrub, 0.07), tGap = top(F.gap, 0.075), tPink = top(F.pink, 0.11), tWhite = top(F.white, 0.06);
  const lav = [], shrub = [];
  for (let i = 0; i < n; i++) {
    const o = i * 16, r = rows.subarray(o, o + 16), hs = _h2(i * 1.37, seed + 4.1), h2 = _h2(i * 2.11 + 5, seed + 1.3);
    const wide = (0.8 + 0.5 * hs) * (0.85 + 0.45 * F.size[i]), tall = (0.78 + 0.55 * h2) * (0.8 + 0.6 * F.size[i]);
    const sxz = clamp(wide, 0.65, 1.5), sy = clamp(tall, 0.62, 1.55);
    const out = Float32Array.from(r);
    if (F.shrub[i] >= tShrub && F.pd[i] > 1.6) {                                   // dark rounded bush
      for (let rr = 0; rr < 3; rr++) { out[rr * 4] *= sxz * 1.15; out[rr * 4 + 1] *= sy * 0.95; out[rr * 4 + 2] *= sxz * 1.15; }
      shrub.push(...out); continue;
    }
    if (F.gap[i] >= tGap && F.pd[i] > 2.4) continue;                               // bare patch: shadow depth, soil shows
    for (let rr = 0; rr < 3; rr++) { out[rr * 4] *= sxz; out[rr * 4 + 1] *= sy; out[rr * 4 + 2] *= sxz; }
    const x = clamp((F.hue[i] - 0.3) / 0.4, 0, 1);
    out[12] = x; out[13] = (hs - 0.5) * 0.9 - (x - 0.5) * 0.7;
    out[15] = (F.pink[i] >= tPink && F.pd[i] > 1.2) ? 1 : (F.white[i] >= tWhite && F.pd[i] > 1.2) ? 2 : 0;
    lav.push(...out);
  }
  return { lav: Float32Array.from(lav), shrub: Float32Array.from(shrub) };
}

// ------------------------------------------------------------------ the world
class LiveWorldImpl {
  constructor() {
    this.realms = {}; this.current = null; this.progress = 0; this.target = 0; this.smooth = 6.0; this.time = 0; this.frozenTime = Q.has('t') ? parseFloat(Q.get('t')) : null;
    this.hooks = { beforeRender: [], afterScene: [] };
    this.stats = { calls: 0, triangles: 0, downloadBytes: 0, fps: 0, frameMs: 0, pixelRatio: 1 };
    this.cull = new Cull();
  }
  init(canvas) {
    this.canvas = canvas;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
    r.autoClear = false; r.info.autoReset = false; r.setClearColor(0x000000, 1);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.05, 900);
    this.post = new Post(r);
    const T = this.tier = TIERS[(this.tierInfo || (this.tierInfo = probeTier(Q))).name] || TIERS.mid;
    this.maxPR = Math.min(window.devicePixelRatio || 1, parseFloat(Q.get('prmax') || T.maxPR));
    this.pixelRatio = Q.has('pr') ? parseFloat(Q.get('pr')) : Math.min(this.maxPR, T.startPR);
    this.fixedPR = Q.has('pr'); this.ceilPR = this.maxPR; this.ceilUntil = 0; this._calm = 0; this._evalAt = 0; this._lastActive = performance.now(); this._skip = false;
    this.msaa = r.capabilities.isWebGL2 ? parseInt(Q.get('msaa') ?? T.msaa) : 0;
    this.post.levels = T.bloomLevels; this.post.dofMode = Q.has('dof') ? parseInt(Q.get('dof')) : (T.dof || 0); this.post.near = this.camera.near; this.post.far = this.camera.far;
    document.addEventListener('visibilitychange', () => { this._lastT = performance.now(); this._ft.length = 0; });
    this._resizeObs = () => this.resize();
    addEventListener('resize', this._resizeObs);
    this.resize();
    this._ft = []; this._lastT = performance.now(); this._lastCullPos = new THREE.Vector3(1e9, 0, 0); this._lastCullQ = new THREE.Quaternion();
    this._raf = (t) => this.frame(t); requestAnimationFrame(this._raf);
    return this;
  }
  resize() {
    const c = this.canvas, cw = c.clientWidth || innerWidth, ch = c.clientHeight || innerHeight;
    this.renderer.setPixelRatio(1);
    const w = Math.max(2, Math.floor(cw * this.pixelRatio)), h = Math.max(2, Math.floor(ch * this.pixelRatio));
    this.renderer.setSize(w, h, false);
    this.post.resize(w, h, this.msaa);
    this.camera.aspect = cw / ch; this.camera.updateProjectionMatrix();
    this.stats.pixelRatio = this.pixelRatio; this.w = w; this.h = h;
  }
  setProgress(realmId, p, immediate = false) {
    const t = clamp(p, 0, 1); if (Math.abs(t - this.target) > 1e-6) this._lastActive = performance.now(); this.target = t; if (immediate) this.progress = this.target;
  }
  onFrame(fn) { this.hooks.beforeRender.push(fn); }

  // Resolve a realm's file map: dist/<id>/realm.json (hashed + precompressed, built by tools/build-realm.mjs) or the raw export.
  async _plan(id, fresh = false) {
    this._plans ||= {};
    if (this._plans[id] && !fresh) return this._plans[id];
    return (this._plans[id] = (async () => {
      const lowTex = this.tier ? this.tier.texDiv > 1 : false;
      const mode = fresh ? 'reload' : 'no-cache';
      const getJson = async (url) => { const r = await fetch(url, { cache: mode }); if (!r.ok) throw new Error(r.status + ' ' + url); return r.json(); };
      try {
        const base = `${BASE}dist/${id}/`;
        // realms.json is always revalidated and names the current manifest by content hash (realm.<version>.json, immutable): a rebuild can never pair an old cached manifest with new files
        let rj = null;
        try { const idx = await getJson(BASE + 'realms.json'), e = idx.realms && idx.realms[id]; if (e && e.realm) rj = await getJson(BASE + e.realm); } catch {}
        if (!rj) rj = await getJson(base + 'realm.json');
        return { id, base, files: rj.files, lo: lowTex ? rj.lo : {}, lightRange: rj.lightRange, critical: new Set(rj.critical || []), built: true, version: rj.version };
      } catch { return { id, base: `${BASE}realms/${id}/`, files: null, lo: {}, lightRange: null, critical: new Set(), built: false }; }
    })());
  }
  _url(plan, logical) { const lo = plan.lo[logical]; return plan.base + (lo || (plan.files ? plan.files[logical] : logical) || logical); }
  // Warm a realm's files (low priority, no build): used for idle-time prefetch of the rest of the journey.
  async prefetch(id) {
    const plan = await this._plan(id);
    const names = (plan.files ? Object.keys(plan.files) : ['manifest.json', 'route.json', 'instances.bin', 'static.glb', 'plants.glb', 'ground_color.webp', 'ground_light.webp']).filter(n => n !== 'lav_near.bin');
    const crit = names.filter(n => plan.critical.has(n)), rest = names.filter(n => !plan.critical.has(n));
    for (const group of [crit, rest]) await Promise.all(group.map(n => fetchRaw(this._url(plan, n), 'low').catch(() => 0)));
    return id;
  }
  async loadRealm(id) {
    if (this.realms[id]) { this._activate(id); return this.realms[id]; }
    if (this._loading && this._loading[id]) return this._loading[id];
    (this._loading ||= {})[id] = this._loadRealm(id).catch(async (e) => {
      if (!/^404 /.test(String(e && e.message))) throw e;           // a file of the manifest we hold is gone: the realm was rebuilt underneath us; re-plan from a fresh realms.json once
      for (const k of [...net.keys()]) if (k.startsWith(BASE + 'dist/' + id + '/')) net.delete(k);
      await this._plan(id, true);
      return this._loadRealm(id);
    });
    return this._loading[id];
  }
  async _loadRealm(id) {
    downloaded = 0; dlLog.length = 0;
    const t0 = performance.now();
    const plan = await this._plan(id), U = n => this._url(plan, n);
        // kick everything off at once; the critical set is awaited first, the plants (instances / near lavender / plants.glb) second
    const manifestP = fetchJson(U('manifest.json'), 'high'), routeP = fetchJson(U('route.json'), 'high');
    const statP = fetchBuf(U('static.glb'), 'high').then(gltfParse);
    const gColorP = fetchBitmap(U('ground_color.webp'), false, 'high'), gLightP = fetchBitmap(U('ground_light.webp'), false, 'high');
    const faceNames = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
    const facesP = Promise.all(faceNames.map(f => fetchBitmap(U(`cube_${f}.webp`), true, 'high')));
    const instP = fetchBuf(U('instances.bin')), plantsP = fetchBuf(U('plants.glb')).then(gltfParse);   // lav_near.bin (real near mesh) is no longer used: lavender is procedural spike cards
    const manifest = await manifestP;
    const leafP = Promise.all((manifest.tree_species || []).map(s => fetchBitmap(U(s.tex), false)));
    const [route, statGltf, gColor, gLight, faces, leafBitmaps] = await Promise.all([routeP, statP, gColorP, gLightP, facesP, leafP]);
    const realm = this.realms[id] = { id, manifest, group: new THREE.Group(), lists: [], dynamic: [], plan, ready: false };
    const t1 = performance.now();
    this._build(realm, { route, stat: statGltf.scene, gColor, gLight, faces, faceNames, leafBitmaps });
    // plants: normally arrive within a moment of the terrain; on a slow link do not hold the first paint for them
    const full = Promise.all([instP, plantsP]).then(([inst, plants]) => { this._buildPlants(realm, { inst: new Float32Array(inst), plants: plants.scene }); realm.hasPlants = true; });
    realm.whenFull = full;
    await Promise.race([full, new Promise(r => setTimeout(r, parseFloat(Q.get('plantwait') || '500')))]);
    this.stats.downloadBytes = downloaded; realm.downloadLog = dlLog.slice(); realm.downloadBytes = downloaded;
    this.stats.buildMs = performance.now() - t1; this.stats.loadMs = performance.now() - t0;
    this._activate(id);
    await this._prepareGpu(realm);
    full.then(() => { this.stats.downloadBytes = downloaded; return this._prepareGpu(realm); }).catch(e => console.warn('plants failed', e));
    realm.ready = true;
    for (const f of [...plan.critical, ...Object.keys(plan.files || {})]) dropRaw(this._url(plan, f));
    return realm;
  }
  // shader compile (parallel, KHR_parallel_shader_compile) + one texture / buffer upload per frame, so the first scroll never stutters
  async _prepareGpu(realm) {
    const r = this.renderer; if (!r) return;
    // compile every program against the HDR target (the program key includes the output colour space, so compiling to the canvas would not count) with every mesh forced visible
    // (instance lists hide empty LODs; their programs would otherwise link on first use and stall a scroll frame for hundreds of ms)
    try {
      const hid = []; realm.group.traverse(o => { if (o.isMesh && !o.visible) { hid.push(o); o.visible = true; } });
      const rt = r.getRenderTarget(); r.setRenderTarget(this.post.sceneRT);
      await r.compileAsync(this.scene, this.camera);
      await this.post.compile();
      r.setRenderTarget(rt); hid.forEach(o => { o.visible = false; });
    } catch (e) { /* compile errors surface on first render */ }
    const texs = new Set(); realm.group.traverse(o => { const m = o.material; if (!m) return; const u = m.uniforms; if (u) for (const k in u) { const v = u[k].value; if (v && v.isTexture && !texs.has(v)) texs.add(v); } });
    for (const t of texs) { if (r.properties.has(t) && r.properties.get(t).__webglTexture) continue; r.initTexture(t); await nextFrame(); }
  }
  _activate(id) {
    if (this.current) this.scene.remove(this.current.group);
    this.current = this.realms[id]; this.scene.add(this.current.group);
    this.stats.downloadBytes = this.current.downloadBytes;
  }

  _build(realm, d) {
    const M = realm.manifest, G = realm.group;
    // ---- sun / fog / light uniforms from the Godot preset
    const sd = M.sun.dir; SH.S.uSunDir.value.set(sd[0], sd[1], sd[2]).normalize();                 // the moon
    if (M.night && M.night.fill_dir) { const fd = M.night.fill_dir; SH.S.uFillDir.value.set(fd[0], fd[1], fd[2]).normalize(); }
    // ---- baked light map -> normalisation range (precomputed by build-realm.mjs; falls back to scanning the bitmap)
    let lo = 0, hi = 255;
    if (realm.plan && realm.plan.lightRange) [lo, hi] = realm.plan.lightRange;
    else {
      const lc = document.createElement('canvas'); lc.width = d.gLight.width; lc.height = d.gLight.height; const lg = lc.getContext('2d', { willReadFrequently: true });
      lg.drawImage(d.gLight, 0, 0); const px = lg.getImageData(0, 0, lc.width, lc.height).data; const hist = new Uint32Array(256);
      for (let i = 0; i < px.length; i += 4 * 7) hist[px[i]]++;
      let tot = 0; for (const v of hist) tot += v; let acc = 0, gotLo = false;
      for (let i = 0; i < 256; i++) { acc += hist[i]; if (!gotLo && acc > tot * 0.05) { lo = i; gotLo = true; } if (acc > tot * 0.88) { hi = i; break; } }
    }
    SH.S.uLightRange.value.set((lo + 0.2 * (hi - lo)) / 255, (lo + 0.8 * (hi - lo)) / 255);
    realm.lightRange = [lo, hi];
    SH.S.tLight.value = tex(d.gLight, { mip: true, aniso: 1 });
    const gr = M.ground_rect; SH.S.uGround.value.set(gr.x0, 1 / gr.w, gr.z0, 1 / gr.d);
    const tGround = tex(d.gColor, { aniso: 8 });
    // stone path mask painted from the route curve (R8-like canvas, ground UV space) for the moonlit sheen
    const tPath = (() => {
      const cw = 256, ch = Math.round(256 * gr.d / gr.w), c = document.createElement('canvas'); c.width = cw; c.height = ch; const g = c.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, cw, ch);
      const cv = M.route_curve.map(p => [p[0], p[1]]); const a0 = cv[0], a1 = cv[1], b0 = cv[cv.length - 2], b1 = cv[cv.length - 1];
      const ext = (p, q, L) => { const dx = p[0] - q[0], dz = p[1] - q[1], l = Math.hypot(dx, dz) || 1; return [p[0] + dx / l * L, p[1] + dz / l * L]; };
      cv.unshift(ext(a0, a1, 60)); cv.push(ext(b1, b0, 60));
      const X = x => (x - gr.x0) / gr.w * cw, Y = z => (gr.z0 - z) / gr.d * ch;
      g.filter = 'blur(1.4px)'; g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.lineCap = 'round'; g.lineWidth = Math.max(2, (M.path_half_width || 1.1) * 2 * 0.92 * cw / gr.w);
      g.beginPath(); cv.forEach((p, i) => i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1]))); g.stroke();
      return tex(c, { mip: false, aniso: 1 });
    })();
    const tDetail = proceduralNoiseTexture(256), tLeafH = proceduralLeafTexture(256); tLeafH.wrapS = tLeafH.wrapT = THREE.RepeatWrapping; tLeafH.anisotropy = 4; tLeafH.generateMipmaps = true; tLeafH.minFilter = THREE.LinearMipmapLinearFilter;

    // ---- sky: six panes rebuilding the cube faces exactly as Godot's camera saw them
    const R = 380; const sky = new THREE.Group(); sky.renderOrder = -100;
    const fwdUp = { px: [[1, 0, 0], [0, 1, 0]], nx: [[-1, 0, 0], [0, 1, 0]], py: [[0, 1, 0], [0, 0, 1]], ny: [[0, -1, 0], [0, 0, -1]], pz: [[0, 0, 1], [0, 1, 0]], nz: [[0, 0, -1], [0, 1, 0]] };
    d.faceNames.forEach((fn, i) => {
      const [f, u] = fwdUp[fn].map(a => new THREE.Vector3(...a)); const right = new THREE.Vector3().crossVectors(f, u);
      const m = new THREE.Matrix4().makeBasis(right, u, f.clone().negate()); m.setPosition(f.clone().multiplyScalar(R));
      const g = new THREE.PlaneGeometry(2 * R * 1.002, 2 * R * 1.002); g.applyMatrix4(m);
      const t = tex(d.faces[i], { mip: false }); t.minFilter = THREE.LinearFilter;
      const mat = SH.material(SH.SKY_VS, SH.SKY_FS, { tSky: { value: t }, uSkyGain: { value: parseFloat(Q.get('skyg') || '1.0') } }, { depthTest: false, depthWrite: false, side: THREE.FrontSide });
      const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; mesh.renderOrder = -100; sky.add(mesh);
    });
    G.add(sky); realm.sky = sky;

    // ---- static meshes from static.glb
    const get = (root, name) => { let o = null; root.traverse(n => { if (n.name === name && n.geometry) o = n; }); return o; };
    const stat = d.stat; stat.updateMatrixWorld(true);
    const bake = (mesh) => { const g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld); return g; };
    const terrainG = bake(get(stat, 'terrain'));
    const ground = new THREE.Mesh(terrainG, SH.material(SH.GROUND_VS, SH.GROUND_FS, { tGround: { value: tGround }, tDetail: { value: tDetail }, tPath: { value: tPath }, uGroundGain: { value: parseFloat(Q.get('gg') || '1.12') }, uGroundTint: { value: new THREE.Vector3(1.14, 1.0, 0.92) } }, { side: THREE.FrontSide }));
    ground.frustumCulled = false; G.add(ground); realm.ground = ground;
    realm.uniformsGround = ground.material.uniforms;
    const propMat = (trans = 0.2, mul = 1.0) => SH.material(SH.propVS(false), SH.PROP_FS, { uPropTrans: { value: trans }, uAlbedoMul: { value: mul } });
    for (const [name, mat] of [['hedges', SH.material(SH.HEDGE_VS, SH.HEDGE_FS, { tLeaf: { value: tLeafH } })], ['props', propMat(0.1)], ['tree_trunks', propMat(0.05)]]) {
      const m = get(stat, name); if (!m) { console.warn('missing static mesh', name); continue; }
      const mesh = new THREE.Mesh(bake(m), mat); mesh.frustumCulled = false; mesh.name = name; G.add(mesh);
    }
    (M.tree_species || []).forEach((sp, i) => {
      const m = get(stat, 'tree_leaves_' + i); if (!m) return;
      const t = tex(d.leafBitmaps[i], { aniso: 4 });
      const mat = SH.material(SH.LEAF_VS, SH.LEAF_FS, {
        tLeaf: { value: t }, uColA: { value: new THREE.Vector3(...sp.color_a.map(c => Math.pow(c, 2.2))) }, uColB: { value: new THREE.Vector3(...sp.color_b.map(c => Math.pow(c, 2.2))) },
        uUnder: { value: new THREE.Vector3(...sp.underside.map(c => Math.pow(c, 2.2))) }, uBack: { value: new THREE.Vector3(...sp.backlight.map(c => Math.pow(c, 2.2))) }, uLeafGrade: { value: new THREE.Vector3(0.95, 1.25, 1.2).multiplyScalar(parseFloat(Q.get('leafg') || '1') * (i === 2 ? 0.3 : 1)) } });   // painted-backdrop grade: darker, greener; the pale species 2 (cypress) darkest
      const mesh = new THREE.Mesh(bake(m), mat); mesh.frustumCulled = false; mesh.name = 'tree_leaves_' + i; G.add(mesh);
    });

    // ---- light motes: one instanced draw, 8 nearest feed the uniform array
    const N = parseInt(Q.get('motes') || this.tier.motes); const quad = new THREE.BufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    const mg = new THREE.InstancedBufferGeometry(); mg.setAttribute('position', quad.getAttribute('position')); mg.instanceCount = N; mg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    const mAttr = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4); mAttr.setUsage(THREE.DynamicDrawUsage); mg.setAttribute('iP', mAttr);
    const moteMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: SH.MOTE_VS, fragmentShader: SH.MOTE_FS, uniforms: { uTime: SH.S.uTime, uCamPos: SH.S.uCamPos, uMoteColor: SH.S.uMoteColor },
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, side: THREE.DoubleSide });
    const motes = new THREE.Mesh(mg, moteMat); motes.frustumCulled = false; motes.renderOrder = 20; G.add(motes);
    let s = 424242; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    realm.motes = { N, attr: mAttr, base: Array.from({ length: N }, () => ({ x: rnd() * 60, z: rnd() * 80, y: rnd() < 0.65 ? 0.25 + rnd() * 1.4 : 1.2 + rnd() * 4.5, ph: rnd(), vx: (rnd() - 0.3) * 0.08, vz: (rnd() - 0.5) * 0.08, vy: 0.01 + rnd() * 0.03 })) };

    // firefly light accumulation: 80x80 R8 grid over 40 m, rebuilt every frame from the motes (warm pools on path / soil / flowers, no real lights)
    { const FN = 80, data = new Uint8Array(FN * FN), t = new THREE.DataTexture(data, FN, FN, THREE.RedFormat, THREE.UnsignedByteType); t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.generateMipmaps = false; t.needsUpdate = true;
      const kern = new Float32Array(81); for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) kern[(j + 4) * 9 + i + 4] = Math.exp(-(i * i + j * j) / (2 * 1.7 * 1.7));
      realm.fire = { N: FN, data, tex: t, acc: new Float32Array(FN * FN), kern }; SH.S.tFire.value = t; }

    // ---- god rays: large additive cards along the sun direction
    const rayPos = [], rayUv = [], raySeed = [], rayIdx = []; const sdv = SH.S.uSunDir.value.clone(); const up = new THREE.Vector3(0, 1, 0);
    const h0 = new THREE.Vector3().crossVectors(sdv, up).normalize(); const curve = M.route_curve; let rs = 91; const rr = () => (rs = (rs * 1664525 + 1013904223) >>> 0) / 4294967296;
    const NR = parseInt(Q.get('rays') || this.tier.rays);
    for (let k = 0; k < NR; k++) {
      const c = curve[Math.floor((k + 0.5) / NR * (curve.length - 1))] || [0, 0]; const lat = (rr() < 0.5 ? -1 : 1) * (2 + rr() * 11);
      const center = new THREE.Vector3(c[0] + lat, 1.2 + rr() * 5, c[1] - 3 + rr() * 6);
      const ang = rr() * Math.PI; const w = new THREE.Vector3().copy(h0).applyAxisAngle(sdv, ang);
      const W = 3.5 + rr() * 5, L = 36 + rr() * 22; const a = center.clone().addScaledVector(sdv, -L * 0.45);
      const b = center.clone().addScaledVector(sdv, L * 0.55); const i0 = rayPos.length / 3;
      for (const [p, v] of [[a, 0], [b, 1]]) for (const sgn of [-1, 1]) { const q = p.clone().addScaledVector(w, sgn * W * 0.5); rayPos.push(q.x, q.y, q.z); rayUv.push(sgn < 0 ? 0 : 1, v); raySeed.push(rr()); }
      rayIdx.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(rayPos, 3)); rg.setAttribute('uv', new THREE.Float32BufferAttribute(rayUv, 2)); rg.setAttribute('aSeed', new THREE.Float32BufferAttribute(raySeed, 1)); rg.setIndex(rayIdx);
    const rayMat = SH.material(SH.RAY_VS, SH.RAY_FS, { uRayGain: { value: parseFloat(Q.get('raygain') || '0.05') } }, { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    const rays = new THREE.Mesh(rg, rayMat); rays.frustumCulled = false; rays.renderOrder = 15; G.add(rays); realm.rays = rays;

    // ---- blob shadows (multiply): API hook for anything that should touch the ground (butterfly, bench)
    const blobG = new THREE.InstancedBufferGeometry(); const bq = new THREE.PlaneGeometry(2, 2); bq.rotateX(-Math.PI / 2);
    blobG.index = bq.index; blobG.setAttribute('position', bq.getAttribute('position')); blobG.setAttribute('uv', bq.getAttribute('uv'));
    const bAttr = new THREE.InstancedBufferAttribute(new Float32Array(32 * 4), 4); bAttr.setUsage(THREE.DynamicDrawUsage); blobG.setAttribute('iB', bAttr); blobG.instanceCount = 0; blobG.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    const blobMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: SH.BLOB_VS, fragmentShader: SH.BLOB_FS, transparent: true, depthWrite: false, blending: THREE.MultiplyBlending, premultipliedAlpha: true, side: THREE.DoubleSide });
    const blobs = new THREE.Mesh(blobG, blobMat); blobs.frustumCulled = false; blobs.renderOrder = 5; G.add(blobs); realm.blobs = { attr: bAttr, geo: blobG, list: [] };

    // ---- camera route
    const T = d.route; realm.route = { steps: T.steps, pos: new Float32Array(T.pos.flat()), quat: new Float32Array(T.quat.flat()), fov: Float32Array.from(T.fov) };
    realm.params = { fogDensity: 0.0135 };
    this._triBreakdown = null;
  }

  _buildPlants(realm, d) {
    const M = realm.manifest, G = realm.group, T = this.tier || TIERS.mid;
    const get = (root, name) => { let o = null; root.traverse(n => { if (n.name === name && n.geometry) o = n; }); return o; };
    // ---- instanced species from plants.glb
    const pl = d.plants; pl.updateMatrixWorld(true);
    const geoOf = (name) => { const m = get(pl, name); if (!m) throw new Error('plants.glb missing ' + name); return m.geometry; };
    const tbl = (key, stride) => { const t = M.instances[key]; return d.inst.subarray(t.offset, t.offset + t.count * t.stride); };
    // lavender: 3 procedural spike-card bushes x 3 LODs (near ~2.7k tris, mid ~0.9k, far ~0.15k), dithered cross-fade, hero clumps folded into the same lists
    const lavMat = SH.material(SH.SPIKE_VS, SH.SPIKE_FS, SH.LAV_UNI());
    const farMat = SH.material(SH.SPIKE_VS, SH.SPIKE_FAR_FS, SH.LAV_UNI());                      // cheap far-field path (no discard / floret maths)
    realm.lavMat = lavMat;
    const heroT = M.instances.lav_hero, curve = M.route_curve || [];
    const sc = T.lodScale, far = Q.has('far') ? parseFloat(Q.get('far')) : T.lavFar;
    const lodDist = [parseFloat(Q.get('lod0') || '5') * sc, parseFloat(Q.get('lod1') || '13') * sc, parseFloat(Q.get('lod2') || '32') * sc];
    const shrubRows = [];
    for (let v = 0; v < 3; v++) {
      const lods = spikeLods(v, T.spikeScale || 1); let rows = tbl('lav_v' + v);
      if (!Q.has('novary')) { const vf = varyField(rows, curve, v * 13); rows = vf.lav; shrubRows.push(vf.shrub); }
      if (heroT) { const all = d.inst.subarray(heroT.offset, heroT.offset + heroT.count * 16), pick = []; heroT.variants.forEach((vv, i) => { if (vv === v) pick.push(...all.subarray(i * 16, i * 16 + 16)); }); for (let q = 12; q < pick.length; q += 16) pick[q] = 0.8 + 0.1 * Math.sin(q); if (pick.length) { const m = new Float32Array(rows.length + pick.length); m.set(rows); m.set(pick, rows.length); rows = m; } }
      const list = new RowList(rows, lods, lavMat, { radius: 1.05, maxDist: far, lodDist, fade: 0.12, mats: [lavMat, lavMat, lavMat, farMat] });
      realm.lists.push(list); list.tris = lods.map(g => g.index.count / 3); list.meshes.forEach(m => G.add(m));
    }
    {   // dark rounded green-grey bushes, all three variants merged into one list
      let tot = 0; shrubRows.forEach(a => tot += a.length); const all = new Float32Array(tot); let o = 0; shrubRows.forEach(a => { all.set(a, o); o += a.length; });
      if (all.length) {
        const U = SH.LAV_UNI(); const lin = (r, g, b) => new THREE.Vector3(Math.pow(r, 2.2), Math.pow(g, 2.2), Math.pow(b, 2.2)); U.uBladeA = { value: lin(0.15, 0.20, 0.19) }; U.uBladeB = { value: lin(0.33, 0.43, 0.41) }; U.uLavGain = { value: new THREE.Vector4(1, 1.35, 0.3, 0) };
        const shMat = SH.material(SH.SPIKE_VS, SH.SPIKE_FS, U), lods = shrubLods(T.spikeScale || 1);
        const list = new RowList(all, lods, shMat, { radius: 0.9, maxDist: far, lodDist: [14 * sc], fade: 0.12 });
        list.tris = lods.map(g => g.index.count / 3); realm.lists.push(list); list.meshes.forEach(m => G.add(m));
      }
    }
    // grass tiles / tufts
    const grassMat = SH.material(SH.GRASS_VS, SH.GRASS_FS, { uFlipV: { value: 0 }, uGrassH: { value: 1.3 } });
    const tiles = new GrassList(tbl('grass_tile'), [geoOf('grass_t138'), geoOf('grass_t12')], grassMat, { radius: 0.5, lodDist: [parseFloat(Q.get('glod') || '4.5') * T.lodScale], maxDist: parseFloat(Q.get('gfar') || T.grassFar) });
    tiles.tris = [138, 12]; realm.lists.push(tiles); tiles.meshes.forEach(m => G.add(m));
    const tufts = new GrassList(tbl('grass_tuft'), [geoOf('grass_t24'), geoOf('grass_t6')], grassMat, { radius: 0.6, lodDist: [9 * T.lodScale], maxDist: T.tuftFar });
    tufts.tris = [24, 6]; realm.lists.push(tufts); tufts.meshes.forEach(m => G.add(m));
    // stone edging (4 variants) and poppies
    const edgeMat = SH.material(SH.propVS(true), SH.PROP_FS, { uPropTrans: { value: 0 }, uAlbedoMul: { value: 1 } });
    for (let v = 0; v < (M.edge_variants || 0); v++) { const l = new RowList(rows12to16(tbl('edge_' + v)), [geoOf('edge_' + v)], edgeMat, { radius: 0.5, maxDist: 45 }); l.tris = [216]; realm.lists.push(l); l.meshes.forEach(m => G.add(m)); }
    const popMat = SH.material(SH.propVS(true), SH.PROP_FS, { uPropTrans: { value: 0.8 }, uAlbedoMul: { value: 1.4 } });
    for (let v = 0; v < 2; v++) { if (!M.instances['poppy_' + v]) continue; const l = new RowList(rows12to16(tbl('poppy_' + v)), [geoOf('poppy_' + v)], popMat, { radius: 0.5, maxDist: 55 }); l.tris = [v ? 143 : 107]; realm.lists.push(l); l.meshes.forEach(m => G.add(m)); }

    this._culled = false;
  }

  // camera pose along the exported Godot route
  samplePose(realm, p) {
    const R = realm.route, f = clamp(p, 0, 1) * (R.steps - 1), i = Math.min(Math.floor(f), R.steps - 2), t = f - i;
    const a = i * 3, b = (i + 1) * 3, qa = i * 4, qb = (i + 1) * 4;
    this.camera.position.set(lerp(R.pos[a], R.pos[b], t), lerp(R.pos[a + 1], R.pos[b + 1], t), lerp(R.pos[a + 2], R.pos[b + 2], t));
    _qa.set(R.quat[qa], R.quat[qa + 1], R.quat[qa + 2], R.quat[qa + 3]); _qb.set(R.quat[qb], R.quat[qb + 1], R.quat[qb + 2], R.quat[qb + 3]);
    this.camera.quaternion.slerpQuaternions(_qa, _qb, t);
    const fov = lerp(R.fov[i], R.fov[i + 1], t);
    if (Math.abs(this.camera.fov - fov) > 1e-3) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    this.camera.updateMatrixWorld(true);
  }

  addBlobShadow(x, y, z, r) { const b = this.current && this.current.blobs; if (!b) return null; b.list.push([x, y, z, r]); this._syncBlobs(); return b.list.length - 1; }
  _syncBlobs() { const b = this.current.blobs; b.attr.array.fill(0); b.list.forEach((v, i) => b.attr.array.set(v, i * 4)); b.geo.instanceCount = b.list.length; b.attr.needsUpdate = true; }

  // depth of field: focus on the hero perch for the p>0.85 hold (soft background like the Godot render), a faint far-field softening before that
  _updateDof(realm) {
    const P = this.post.params, p = this.progress, hp = realm.manifest.hero_perch;
    const hold = clamp((p - 0.72) / 0.18, 0, 1), k = hold * hold * (3 - 2 * hold); this._hold = k;
    // the macro hold keeps colour: less haze, less bloom veil, richer grade (the Godot hold frame is clear air with saturated flowers)
    const U = this._fogBase || (this._fogBase = { fog: SH.S.uFog.value.x, mist: SH.S.uMist.value.x, bloom: P.bloom, thr: P.threshold, sat: P.sat, con: P.contrast, st: P.shadowTint.clone() });
    SH.S.uFog.value.x = U.fog * (1 - 0.62 * k); SH.S.uMist.value.x = U.mist * (1 - 0.75 * k);
    P.bloomHold = k; P.bloom = lerp(U.bloom, U.bloom * 0.5, k); P.threshold = lerp(U.thr, U.thr + 0.35, k); P.sat = lerp(U.sat, U.sat + 0.2, k); P.contrast = lerp(U.con, U.con + 0.1, k);
    P.shadowTint.set(lerp(U.st.x, 0.9, k), lerp(U.st.y, 0.9, k), lerp(U.st.z, 1.05, k));
    if (!this.post.dofMode) { P.dofAmt = 0; return; }
    const dPerch = hp ? Math.hypot(this.camera.position.x - hp[0], this.camera.position.y - hp[1], this.camera.position.z - hp[2]) : 1.5;
    const fPerch = clamp(dPerch, 0.45, 4);
    const kk = clamp((p - 0.88) / 0.12, 0, 1); P.dofFocus = fPerch; P.dofL = Q.has('dofL') ? parseFloat(Q.get('dofL')) : lerp(6.0, 4.2, kk * kk * (3 - 2 * kk));
    P.dofMaxR = parseFloat(Q.get('dofr') || '0.016');
    P.dofNear = k * parseFloat(Q.get('dofnear') || '0.12'); P.dofFar = parseFloat(Q.get('doffar') || '1.0'); P.dofAmt = Q.has('dofamt') ? parseFloat(Q.get('dofamt')) : (k > 0.01 ? 1 : 0);   // pass is skipped entirely before the hold
  }

  _updateMotes(realm, time) {
    const m = realm.motes, cam = this.camera, fwd = _v1.set(0, 0, -1).applyQuaternion(cam.quaternion); fwd.y = 0; fwd.normalize();
    const cx = cam.position.x + fwd.x * 22, cz = cam.position.z + fwd.z * 22, Bx = 26, Bz = 64, arr = m.attr.array;
    const nd = _nd, ni = _ni; nd.fill(1e9); let nn = 0; // 8 nearest in front of the camera (insertion into fixed arrays)
    for (let i = 0; i < m.N; i++) {
      const b = m.base[i];
      let rx = b.x + b.vx * time - cx, rz = b.z + b.vz * time - cz;
      rx = ((rx % Bx) + Bx * 1.5) % Bx - Bx * 0.5; rz = ((rz % Bz) + Bz * 1.5) % Bz - Bz * 0.5;
      const y = b.y + ((b.vy * time) % 3.0) * 0 + Math.sin(time * 0.4 + b.ph * 30) * 0.25 + (((b.vy * time) % 2.5));
      arr[i * 4] = cx + rx; arr[i * 4 + 1] = 0.2 + ((y - 0.2) % 5.2 + 5.2) % 5.2; arr[i * 4 + 2] = cz + rz; arr[i * 4 + 3] = b.ph;
      const dx = arr[i * 4] - cam.position.x, dy = arr[i * 4 + 1] - cam.position.y, dz = arr[i * 4 + 2] - cam.position.z; const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < 36 && d2 < nd[7] && (dx * fwd.x + dz * fwd.z) > -0.5) {
        let k = 7; while (k > 0 && nd[k - 1] > d2) { nd[k] = nd[k - 1]; ni[k] = ni[k - 1]; k--; } nd[k] = d2; ni[k] = i; nn++;
      }
    }
    for (let k = 0; k < 8; k++) { const u = SH.S.uMotes.value[k]; if (nd[k] < 1e8) { const i = ni[k]; const tw = 0.6 + 0.4 * Math.sin(time * 2.0 + m.base[i].ph * 40); u.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], tw * 0.9); } else u.set(0, -50, 0, 0); }
    m.attr.needsUpdate = true;
    const F = realm.fire;
    if (F) {   // firefly light grid (40 m, 0.5 m texels) ahead of the camera
      const N = F.N, acc = F.acc, kern = F.kern, SZ = 40, tx = SZ / N, gx0 = Math.round((cam.position.x + fwd.x * 12 - SZ / 2) / tx) * tx, gz0 = Math.round((cam.position.z + fwd.z * 12 - SZ / 2) / tx) * tx;
      acc.fill(0);
      for (let i = 0; i < m.N; i++) {
        const y = arr[i * 4 + 1]; if (y > 3.4) continue;
        const ix = Math.floor((arr[i * 4] - gx0) / tx), iz = Math.floor((arr[i * 4 + 2] - gz0) / tx); if (ix < 4 || iz < 4 || ix >= N - 4 || iz >= N - 4) continue;
        const h = y / 1.3, a = (0.62 + 0.38 * Math.sin(time * 1.7 + m.base[i].ph * 40)) / (1 + h * h);
        for (let j = 0; j < 9; j++) { const row = (iz + j - 4) * N + ix - 4, kr = j * 9; for (let k = 0; k < 9; k++) acc[row + k] += kern[kr + k] * a; }
      }
      const dt8 = F.data; for (let i = 0; i < dt8.length; i++) { const v = acc[i] * 120; dt8[i] = v > 255 ? 255 : v; }
      F.tex.needsUpdate = true; SH.S.uFireGrid.value.set(gx0, gz0, 1 / SZ, 3.0);
    }
  }

  frame(tNow) {
    requestAnimationFrame(this._raf);
    const realm = this.current; if (!realm) return;
    // nothing is scrolling: after a tier-dependent grace period render every other frame (wind and motes are slow, ~half the GPU/battery)
    if (this.progress !== this.target) this._lastActive = tNow;
    if (tNow - this._lastActive > this.tier.idleCapAfter * 1000 && !Q.has('noidlecap')) { this._ft.length = 0; this._skip = !this._skip; if (this._skip) return; }
    const dt = Math.min(0.1, (tNow - this._lastT) / 1000); this._lastT = tNow;
    const real = tNow / 1000; this.time = this.frozenTime !== null ? this.frozenTime : real;
    // adaptive resolution: drop fast (one bad window), climb slowly (3 calm windows), and remember a failed level for 25 s
    if (dt > 0) { this._ft.push(dt * 1000); if (this._ft.length > 45) this._ft.shift(); }
    if (this._ft.length >= 30 && !this.fixedPR && tNow - this._evalAt > 700) {
      this._evalAt = tNow; const f = _sortBuf; f.length = this._ft.length; for (let i = 0; i < f.length; i++) f[i] = this._ft[i]; f.sort(_num);
      const med = f[f.length >> 1], p90 = f[Math.floor(f.length * 0.9)];
      this.stats.frameMs = med; this.stats.fps = 1000 / med;
      const T = this.tier; let pr = this.pixelRatio;
      if (p90 > 20 && pr > T.minPR) { this.ceilPR = Math.max(T.minPR, pr - 0.05); this.ceilUntil = tNow + 25000; pr = Math.max(T.minPR, pr - (p90 > 33 ? 0.2 : 0.1)); this._calm = 0; }
      else if (p90 < 1.3 * Math.max(7, this._minDt || 7) && pr < Math.min(this.maxPR, tNow < this.ceilUntil ? this.ceilPR : this.maxPR)) { if (++this._calm >= 3) { pr = Math.min(this.maxPR, tNow < this.ceilUntil ? this.ceilPR : this.maxPR, pr + 0.05); this._calm = 0; } }
      else this._calm = 0;
      if (Math.abs(pr - this.pixelRatio) > 1e-3) { this.pixelRatio = pr; this.resize(); this._ft.length = 0; }
    }
    if (dt > 0.002) this._minDt = this._minDt ? Math.min(this._minDt * 1.002, dt * 1000) : dt * 1000;   // display refresh interval estimate (drifts up slowly)
    // scroll smoothing
    this.progress += (this.target - this.progress) * (1 - Math.exp(-dt * this.smooth));
    if (Math.abs(this.target - this.progress) < 1e-5) this.progress = this.target;
    this.samplePose(realm, this.progress);
    if (Q.has('cam')) { const c = Q.get('cam').split(',').map(Number); this.camera.position.set(c[0], c[1], c[2]); this.camera.lookAt(c[3], c[4], c[5]); if (c[6]) { this.camera.fov = c[6]; this.camera.updateProjectionMatrix(); } this.camera.updateMatrixWorld(true); }
    SH.S.uTime.value = this.time; SH.S.uCamPos.value.copy(this.camera.position);
    for (const fn of this.hooks.beforeRender) fn(dt, this.camera, this);
    // culling only when the camera moved
    const moved = this._lastCullPos.distanceToSquared(this.camera.position) > 0.0004 || Math.abs(this._lastCullQ.dot(this.camera.quaternion)) < 0.999999;
    if (moved || !this._culled) { this.cull.update(this.camera); for (const l of realm.lists) l.update(this.cull); this._lastCullPos.copy(this.camera.position); this._lastCullQ.copy(this.camera.quaternion); this._culled = true; }
    this._updateMotes(realm, this.time);
    // sun glare on screen
    const sv = _v2.copy(SH.S.uSunDir.value).multiplyScalar(500).add(this.camera.position).project(this.camera);
    const sunInFront = _v3.copy(SH.S.uSunDir.value).dot(_v1.set(0, 0, -1).applyQuaternion(this.camera.quaternion)) > 0;
    this.post.params.sunGlare = sunInFront ? 0.10 : 0; this.post.matComp.uniforms.uSunScreen.value.set(sv.x * 0.5 + 0.5, sv.y * 0.5 + 0.5);
    this._updateDof(realm);
    { const h = SH.S.uHero.value, c = this.camera.position, hp = realm.manifest.hero_perch, hk = clamp((this.progress - 0.7) / 0.2, 0, 1), ks = hk * hk * (3 - 2 * hk), P = this.post.params;
      // macro hold: warm key = the butterfly's perch (lights the flowers around it); a trace of camera-side fill keeps the foreground from going cold
      if (hp) h.set(hp[0] + (c.x - hp[0]) * 0.12, hp[1] + 0.22, hp[2] + (c.z - hp[2]) * 0.12, ks * parseFloat(Q.get('hero') || '2.4')); else h.set(c.x, c.y + 0.55, c.z, ks * 4);
      if (hp) { const sp = _v2.set(hp[0], hp[1] + 0.05, hp[2]).project(this.camera), front = _v3.set(hp[0] - c.x, hp[1] - c.y, hp[2] - c.z).applyQuaternion(_qa.copy(this.camera.quaternion).invert()).z < 0; P.heroGlow = front ? ks * parseFloat(Q.get('hglow') || '0.9') : 0; this.post.matComp.uniforms.uHeroScreen.value.set(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5, clamp(0.07 / Math.max(Math.hypot(hp[0] - c.x, hp[1] - c.y, hp[2] - c.z), 0.3), 0.02, 0.15)); } }
    // draw
    const r = this.renderer; r.info.reset();
    r.setRenderTarget(this.post.sceneRT); r.clear(true, true, true);
    r.render(this.scene, this.camera);
    this.stats.calls = r.info.render.calls; this.stats.triangles = r.info.render.triangles;
    for (const fn of this.hooks.afterScene) fn(r, this.camera, this);
    this.post.render(this.time, true);
    this.frames = (this.frames || 0) + 1;
    if (this.frames === 2) window.__liveReady = true;
  }

  triangleBreakdown() {
    const realm = this.current, out = { lavender: 0, grass: 0, props: 0, static: 0 };
    realm.lists.forEach((l) => { const t = l.stats(l.tris); if (l.lods[0].mesh.material === realm.lavMat) out.lavender += t; else if (l instanceof GrassList) out.grass += t; else out.props += t; });
    realm.group.traverse(o => { if (o.isMesh && !o.geometry.isInstancedBufferGeometry && o.visible && o.geometry.index && o.parent === realm.group && o.renderOrder === 0) out.static += o.geometry.index.count / 3; });
    return out;
  }
}
const _sortBuf = [], _num = (a, b) => a - b;
const _nd = new Float32Array(8), _ni = new Int32Array(8);
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

const impl = new LiveWorldImpl();
window.LiveWorld = {
  init: (canvas) => { impl.init(canvas); return window.LiveWorld; },
  loadRealm: (id) => impl.loadRealm(id),
  prefetch: (id) => impl.prefetch(id),                     // fetch a realm's files at low priority (no build): idle-time preload
  probe: () => (impl.tierInfo || (impl.tierInfo = probeTier(Q))),   // { name: high|mid|low|none, ms, gpu, ... } before init()
  get tier() { return impl.tier; },
  setProgress: (realmId, p, immediate) => impl.setProgress(realmId, p, immediate),
  get camera() { return impl.camera; }, get renderer() { return impl.renderer; }, get scene() { return impl.scene; },
  get stats() { return impl.stats; }, get progress() { return impl.progress; }, get impl() { return impl; },
  addBlobShadow: (x, y, z, r) => impl.addBlobShadow(x, y, z, r),
  hooks: impl.hooks,        // beforeRender(dt, camera, world) / afterScene(renderer, camera, world): butterflies.js plugs in here
};
export default window.LiveWorld;
