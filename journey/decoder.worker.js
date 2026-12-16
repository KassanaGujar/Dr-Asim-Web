/* Decoder worker for the live journey compositor.
   Holds the compressed bytes of every frame sequence and turns requested entries into
   ImageBitmaps (optionally resized to a proxy size), transferred to the main thread.

   Sequences are keyed "<realm>:<channel>" (channel p = plate, a = aux):
     kind 'vp9'  : one IVF file (VP9); an entry is decoded from the keyframe that starts its GOP,
                   every wanted entry inside that GOP comes out of the same pass.
     kind 'webp' : separate still files, delivered one by one as 'blob' messages.
   Two queues: `urgent` (what the playhead needs now, replaced on every 'want') and `bg`
   (coarse-to-fine proxy preload, appended). Urgent is always served first. */
'use strict';

const seqs = new Map();
let urgent = [], bg = [];
let busy = false;
const current = new Set();
let decoder = null, decoderSig = '', collect = null;

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'ivf') {
    const buf = new Uint8Array(m.buffer);
    const frames = parseIvf(buf);
    const keys = [];
    frames.forEach((f, i) => { if (f.key) keys.push(i); });
    seqs.set(`${m.r}:${m.ch}`, { kind: 'vp9', buf, frames, keys, codec: m.codec, width: m.width, height: m.height });
    self.postMessage({ type: 'parsed', r: m.r, ch: m.ch, count: frames.length });
    if (!busy) run();
  } else if (m.type === 'blob') {
    const k = `${m.r}:${m.ch}`;
    let S = seqs.get(k);
    if (!S) { S = { kind: 'webp', blobs: [] }; seqs.set(k, S); }
    S.blobs[m.i] = new Blob([m.buffer], { type: m.mime || 'image/webp' });
  } else if (m.type === 'want') { urgent = m.items; if (!busy) run(); }
  else if (m.type === 'bgset') { bg = m.items; if (!busy) run(); }
  else if (m.type === 'reset') { seqs.clear(); urgent = []; bg = []; }
};

// IVF: 32-byte file header, then per frame a 12-byte header (size u32, pts u64) + data.
function parseIvf(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const hdr = dv.getUint16(6, true);
  const out = [];
  let o = hdr;
  while (o + 12 <= buf.length) {
    const len = dv.getUint32(o, true);
    const off = o + 12;
    out.push({ off, len, key: isVp9Key(buf[off]) });
    o = off + len;
  }
  return out;
}

// VP9 uncompressed header, profile 0-2: frame_marker(2) profile(2) show_existing(1) frame_type(1)
function isVp9Key(b) {
  if ((b >> 6) !== 2) return false;
  const profile = ((b >> 5) & 1) | (((b >> 4) & 1) << 1);
  const sh = profile === 3 ? 1 : 0;
  const showExisting = (b >> (3 - sh)) & 1;
  const frameType = (b >> (2 - sh)) & 1;
  return !showExisting && frameType === 0;
}

const lastKey = (S, i) => { let k = 0; for (const x of S.keys) { if (x <= i) k = x; else break; } return k; };
const nextKey = (S, i) => { for (const x of S.keys) if (x > i) return x; return S.frames.length; };
const resizeOpts = it => (it.w ? { resizeWidth: it.w, resizeHeight: it.h, resizeQuality: 'medium' } : undefined);

async function run() {
  busy = true;
  try {
    for (;;) {
      const first = urgent.shift() || bg.shift();
      if (!first) break;
      const S = seqs.get(`${first.r}:${first.ch}`);
      if (!S) continue;
      const id = `${first.r}:${first.ch}:${first.i}:${first.w}`;
      if (current.has(id)) continue;
      if (S.kind === 'webp') { await decodeBlob(S, first); continue; }
      const key = lastKey(S, first.i), end = nextKey(S, first.i);
      const same = q => q.r === first.r && q.ch === first.ch && q.i >= key && q.i < end;
      const items = [first, ...urgent.filter(same), ...bg.filter(same)];
      urgent = urgent.filter(q => !same(q));
      bg = bg.filter(q => !same(q));
      const want = new Map();
      for (const it of items) { if (!want.has(it.i)) want.set(it.i, []); want.get(it.i).push(it); }
      await decodeGop(first.r, first.ch, S, key, Math.max(...want.keys()), want);
    }
  } finally { busy = false; }
}

function ensureDecoder(S) {
  const sig = `${S.codec}|${S.width}x${S.height}`;
  if (decoder && decoder.state !== 'closed' && decoderSig === sig) return;
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = new VideoDecoder({
    output: frame => { if (collect) collect(frame); else frame.close(); },
    error: err => self.postMessage({ type: 'error', message: String(err && err.message || err) }),
  });
  decoder.configure({ codec: S.codec, codedWidth: S.width, codedHeight: S.height, optimizeForLatency: true });
  decoderSig = sig;
}

async function decodeGop(r, ch, S, key, last, want) {
  ensureDecoder(S);
  const pending = [];
  const t0 = performance.now();
  collect = frame => {
    const i = Math.round(frame.timestamp / 1000);
    const its = want.get(i);
    if (!its) { frame.close(); return; }
    const own = its.map(it => createImageBitmap(frame, resizeOpts(it)).then(bmp => {
      self.postMessage({ type: 'frame', r, ch, i, tier: it.w ? 'proxy' : 'full', bmp }, [bmp]);
    }).catch(() => {}));
    pending.push(...own);
    Promise.all(own).finally(() => frame.close());   // close once this frame's bitmaps exist
  };
  try {
    for (let i = key; i <= last; i++) {
      const f = S.frames[i];
      decoder.decode(new EncodedVideoChunk({ type: i === key ? 'key' : 'delta', timestamp: i * 1000,
        data: S.buf.subarray(f.off, f.off + f.len) }));
    }
    await decoder.flush();
    await Promise.all(pending);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
    try { decoder.close(); } catch {}
    decoder = null;
  } finally { collect = null; }
  self.postMessage({ type: 'gop', r, ch, key, n: last - key + 1, ms: performance.now() - t0 });
}

async function decodeBlob(S, it) {
  const blob = S.blobs[it.i];
  if (!blob) return;
  try {
    const bmp = await createImageBitmap(blob, resizeOpts(it));
    self.postMessage({ type: 'frame', r: it.r, ch: it.ch, i: it.i, tier: it.w ? 'proxy' : 'full', bmp }, [bmp]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
}
