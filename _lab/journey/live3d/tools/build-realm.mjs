#!/usr/bin/env node
// Per-realm asset pipeline for the live world (reusable for every realm once its Godot export lands in realms/<id>/).
//   node _lab/journey/live3d/tools/build-realm.mjs lavender [more ids...]
// Reads   live3d/realms/<id>/            (the raw export: *.glb, *.bin, *.webp, manifest.json, route.json)
// Writes  live3d/dist/<id>/              content-hashed files + realm.json (the file map the loader reads) + .br/.gz siblings
//         live3d/realms.json             index of built realms (id -> realm.json, wire bytes), read by journey.js / the service worker
// What it does (all lossless to the eye on the high tier, measured in OPTIMIZE.md):
//   glb   drops TANGENT (unused by every shader), NORMAL -> int8 normalized (KHR_mesh_quantization), COLOR_0 -> uint8 normalized,
//         TEXCOORD_n -> uint16 normalized when inside [0,1], POSITION keeps float32 but with the 8 lowest mantissa bits zeroed
//         (error < 3e-5 relative = 3 mm at 100 m) so brotli squeezes it; no external encoder needed. (meshopt encoder is not on disk;
//         the decoder is, see vendor/ + OPTIMIZE.md for the follow-up.)
//   bin   float32 instance tables: same mantissa truncation (lav_near.bin is already int16/int8: copied)
//   webp  copied untouched for the high tier; half-size variants (ground_color, cube faces) for the low tier via ffmpeg
//   ground light range (5/88 % histogram) is precomputed so the page does not decode + scan the light map on the main thread
//   everything compressible also gets .br (q11) and .gz siblings; names carry an 8-hex content hash so they can be cached immutable.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { brotliCompressSync, gzipSync, constants as Z } from 'node:zlib';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIVE = join(HERE, '..');
const ids = process.argv.slice(2);
if (!ids.length) { console.error('usage: build-realm.mjs <realmId> [...]'); process.exit(1); }

// files the exporter writes that the live loader no longer reads: lavender is now procedural spike cards (live3d.js makeSpikeBush), the Godot near mesh is unused
const SKIP = new Set(['lav_near.bin']);
const hash8 = buf => createHash('sha1').update(buf).digest('hex').slice(0, 8);
const br = buf => brotliCompressSync(buf, { params: { [Z.BROTLI_PARAM_QUALITY]: 11, [Z.BROTLI_PARAM_LGWIN]: 24, [Z.BROTLI_PARAM_SIZE_HINT]: buf.length } });
const pad4 = n => (n + 3) & ~3;
const truncMantissa = (f32) => { const u = new Uint32Array(f32.buffer, f32.byteOffset, f32.length); for (let i = 0; i < u.length; i++) u[i] &= 0xFFFFFF00; return f32; };
const sizeOf = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }, nComp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

// ------------------------------------------------------------------ glb rewrite
function optimizeGlb(buf) {
  const jl = buf.readUInt32LE(12); const j = JSON.parse(buf.subarray(20, 20 + jl).toString('utf8'));
  const binStart = 20 + jl + 8; const bin = buf.subarray(binStart);
  const readAcc = (ai) => {                                          // -> Float32Array / Uint typed array of tightly-packed components
    const a = j.accessors[ai], bv = j.bufferViews[a.bufferView], n = nComp[a.type], cs = sizeOf[a.componentType];
    const stride = bv.byteStride || n * cs, off = (bv.byteOffset || 0) + (a.byteOffset || 0);
    const T = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
    const out = new T(a.count * n), dv = new DataView(bin.buffer, bin.byteOffset);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
    for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) out[i * n + c] = dv[get](off + i * stride + c * cs, true);
    return out;
  };
  const chunks = []; let total = 0;
  const push = (arr, target) => { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); const off = total; chunks.push(b); const p = pad4(b.length) - b.length; if (p) chunks.push(Buffer.alloc(p)); total += pad4(b.length); return { buffer: 0, byteOffset: off, byteLength: b.length, target }; };
  const newBV = [], newAcc = [];
  const addAcc = (arr, base, compType, normalized, target, extra = {}) => {
    const bv = push(arr, target); newBV.push(bv);
    const a = { bufferView: newBV.length - 1, byteOffset: 0, componentType: compType, count: base.count, type: base.type, ...extra };
    if (normalized) a.normalized = true; newAcc.push(a); return newAcc.length - 1;
  };
  let usedQuant = false, dropped = 0;
  for (const mesh of j.meshes) for (const p of mesh.primitives) {
    const attrs = {};
    for (const [name, ai] of Object.entries(p.attributes)) {
      const a = j.accessors[ai]; const data = readAcc(ai);
      if (name === 'TANGENT') { dropped += data.length * 4; continue; }
      if (name === 'POSITION') { attrs[name] = addAcc(truncMantissa(Float32Array.from(data)), a, 5126, false, 34962, { min: a.min, max: a.max }); }
      else if (name === 'NORMAL') {
        const q = new Int8Array(a.count * 4);                         // VEC3 int8 is padded to 4 bytes per vertex in the spec
        for (let i = 0; i < a.count; i++) { const x = data[i * 3], y = data[i * 3 + 1], z = data[i * 3 + 2]; q[i * 4] = Math.round(x * 127); q[i * 4 + 1] = Math.round(y * 127); q[i * 4 + 2] = Math.round(z * 127); }
        const bv = push(q, 34962); bv.byteStride = 4; newBV.push(bv);
        newAcc.push({ bufferView: newBV.length - 1, byteOffset: 0, componentType: 5120, normalized: true, count: a.count, type: 'VEC3' }); attrs[name] = newAcc.length - 1; usedQuant = true;
      } else if (name === 'COLOR_0') {
        const q = new Uint8Array(a.count * 4); for (let i = 0; i < q.length; i++) q[i] = Math.round(Math.min(1, Math.max(0, data[i])) * 255);
        attrs[name] = addAcc(q, a, 5121, true, 34962);
      } else if (/^TEXCOORD_/.test(name)) {
        let lo = Infinity, hi = -Infinity; for (const v of data) { if (v < lo) lo = v; if (v > hi) hi = v; }
        if (lo >= 0 && hi <= 1) { const q = new Uint16Array(data.length); for (let i = 0; i < q.length; i++) q[i] = Math.round(data[i] * 65535); attrs[name] = addAcc(q, a, 5123, true, 34962); }
        else attrs[name] = addAcc(truncMantissa(Float32Array.from(data)), a, 5126, false, 34962);
      } else attrs[name] = addAcc(Float32Array.from(data), a, 5126, false, 34962);
    }
    p.attributes = attrs;
    if (p.indices != null) { const a = j.accessors[p.indices]; const d = readAcc(p.indices); p.indices = addAcc(d, a, a.componentType, false, 34963); }
  }
  // anything else that referenced the old accessors (animations/skins) is not present in these exports
  if (j.animations || j.skins) throw new Error('glb has animations/skins: not handled by this tool');
  j.accessors = newAcc; j.bufferViews = newBV; j.buffers = [{ byteLength: total }];
  if (usedQuant) { j.extensionsUsed = [...new Set([...(j.extensionsUsed || []), 'KHR_mesh_quantization'])]; j.extensionsRequired = [...new Set([...(j.extensionsRequired || []), 'KHR_mesh_quantization'])]; }
  const json = Buffer.from(JSON.stringify(j), 'utf8'); const jp = Buffer.concat([json, Buffer.alloc(pad4(json.length) - json.length, 0x20)]);
  const binBuf = Buffer.concat(chunks);
  const head = Buffer.alloc(12); head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + jp.length + 8 + binBuf.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jp.length, 0); jh.write('JSON', 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(binBuf.length, 0); bh.write('BIN\0', 4);
  return { buf: Buffer.concat([head, jh, jp, bh, binBuf]), dropped };
}

// ------------------------------------------------------------------ helpers
const ffmpeg = (args, opts = {}) => spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 28, ...opts });
function lightRange(webpPath) {                                       // same maths as live3d.js _build() used to do on the main thread
  const r = ffmpeg(['-i', webpPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
  if (r.status !== 0) return null;
  const px = r.stdout, hist = new Uint32Array(256);
  for (let i = 0; i < px.length; i += 3 * 7) hist[px[i]]++;
  let tot = 0; for (const v of hist) tot += v; let acc = 0, lo = 0, hi = 255, gotLo = false;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (!gotLo && acc > tot * 0.05) { lo = i; gotLo = true; } if (acc > tot * 0.88) { hi = i; break; } }
  return [lo, hi];
}

// ------------------------------------------------------------------ build one realm
function build(id) {
  const src = join(LIVE, 'realms', id), dst = join(LIVE, 'dist', id);
  if (!existsSync(src)) throw new Error('no such realm: ' + src);
  rmSync(dst, { recursive: true, force: true }); mkdirSync(dst, { recursive: true });
  const files = {}, lo = {}, bytes = { raw: 0, wire: 0, rawSrc: 0 }, log = [];
  const emit = (logical, data, ext = extname(logical)) => {
    const name = `${basename(logical, extname(logical))}.${hash8(data)}${ext}`;
    writeFileSync(join(dst, name), data);
    let wire = data.length;
    if (['.glb', '.bin', '.json'].includes(ext) && data.length > 1024) { const b = br(data); writeFileSync(join(dst, name + '.br'), b); writeFileSync(join(dst, name + '.gz'), gzipSync(data, { level: 9 })); wire = Math.min(wire, b.length); }
    bytes.raw += data.length; bytes.wire += wire; return { name, wire };
  };
  for (const f of readdirSync(src).sort()) {
    if (/\.(br|gz)$/.test(f)) continue;                                  // precompressed siblings (tools/precompress.mjs) are not sources
    if (SKIP.has(f)) { console.log(`  ${f.padEnd(20)} skipped (not used by the live loader)`); continue; }
    const p = join(src, f), ext = extname(f).toLowerCase(), raw = readFileSync(p); bytes.rawSrc += raw.length;
    let out = raw, note = '';
    if (ext === '.glb') { const r = optimizeGlb(raw); out = r.buf; note = `dropped ${(r.dropped / 1e3).toFixed(0)} KB tangents`; }
    else if (ext === '.bin' && f !== 'lav_near.bin') { const copy = Buffer.from(raw); truncMantissa(new Float32Array(copy.buffer, copy.byteOffset, copy.length >> 2)); out = copy; note = 'float mantissa -8 bit'; }
    else if (ext === '.json') { out = Buffer.from(JSON.stringify(JSON.parse(raw.toString('utf8')))); note = 'minified'; }
    const e = emit(f, out);
    files[f] = e.name;
    log.push(`${f.padEnd(20)} ${(raw.length / 1e3).toFixed(0).padStart(7)} KB -> wire ${(e.wire / 1e3).toFixed(0).padStart(7)} KB  ${note}`);
  }
  // low-tier variants (half size)
  for (const f of readdirSync(src)) {
    if (!/^(ground_color|cube_\w+)\.webp$/.test(f)) continue;
    const tmp = join(dst, '_tmp.webp');
    const r = ffmpeg(['-i', join(src, f), '-vf', 'scale=iw/2:ih/2:flags=lanczos', '-c:v', 'libwebp', '-quality', '82', '-compression_level', '6', tmp]);
    if (r.status !== 0 || !existsSync(tmp)) continue;
    const data = readFileSync(tmp); rmSync(tmp);
    const e = emit(f.replace('.webp', '_lo.webp'), data); lo[f] = e.name;
    log.push(`${(f + ' (low)').padEnd(20)} -> ${(data.length / 1e3).toFixed(0).padStart(7)} KB`);
  }
  const lr = existsSync(join(src, 'ground_light.webp')) ? lightRange(join(src, 'ground_light.webp')) : null;
  const critical = ['manifest.json', 'route.json', 'static.glb', 'ground_color.webp', 'ground_light.webp', 'cube_px.webp', 'cube_nx.webp', 'cube_py.webp', 'cube_ny.webp', 'cube_pz.webp', 'cube_nz.webp'];
  const body = { id, files, lo, lightRange: lr, critical, bytes: { src: bytes.rawSrc, wireTotal: bytes.wire } };
  const realm = { id, version: hash8(Buffer.from(JSON.stringify(body))), ...body };          // version covers the whole manifest (files, low-tier map, light range)
  // The loader reads the manifest through a content-hashed name (realm.<version>.json, immutable) that realms.json (no-cache) points at, so a rebuild can never
  // pair an old cached manifest with new files. realm.json is kept as a plain, always-revalidated copy for older readers (hero preload).
  const rjson = JSON.stringify(realm); writeFileSync(join(dst, 'realm.json'), rjson); writeFileSync(join(dst, `realm.${realm.version}.json`), rjson);
  console.log(`\n== ${id}: ${(bytes.rawSrc / 1e6).toFixed(2)} MB source -> ${(bytes.wire / 1e6).toFixed(2)} MB on the wire (brotli), lightRange ${lr}`);
  for (const l of log) console.log('  ' + l);
  return realm;
}

let index = {};
try { index = JSON.parse(readFileSync(join(LIVE, 'realms.json'), 'utf8')); } catch {}
index.realms ||= {};
for (const id of ids) { const r = build(id); index.realms[id] = { realm: `dist/${id}/realm.${r.version}.json`, version: r.version, wireBytes: r.bytes.wireTotal, srcBytes: r.bytes.src }; }
writeFileSync(join(LIVE, 'realms.json'), JSON.stringify(index, null, 1));
