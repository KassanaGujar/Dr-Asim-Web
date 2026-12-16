// Shared static server for the lab (no dependencies). Mimics what Vercel does for static files:
//   - honours Accept-Encoding: serves a precompressed sibling (<file>.br / <file>.gz, written by tools/precompress.mjs)
//     and otherwise compresses compressible types once (brotli) and keeps the result in memory
//   - ETag + 304, Vary, long-lived immutable caching for content-hashed names, short caching + SWR for the rest,
//     no-cache for html / json configs / the service worker
//   - HTTP range for video / big binaries
import { createServer } from 'node:http';
import { createReadStream, statSync, readFileSync, existsSync } from 'node:fs';
import { join, normalize, extname, basename } from 'node:path';
import { brotliCompressSync, gzipSync, constants as Z } from 'node:zlib';

export const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.avif': 'image/avif',
  '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.wasm': 'application/wasm', '.ivf': 'video/x-ivf', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.ktx2': 'image/ktx2',
};
// types worth compressing (already-compressed image / video / font formats are not)
export const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.glb', '.bin', '.wasm']);
const HASHED = /[.-][0-9a-f]{8,16}\.[a-z0-9]+$/i;
const memo = new Map();   // path -> { mtime, br, gz }

function negotiate(accept) {
  const a = String(accept || '');
  return { br: /\bbr\b/.test(a), gz: /\bgzip\b/.test(a) };
}

export function cacheControl(target, ext) {
  const name = basename(target);
  if (/(^|[\\/])sw\.js$/.test(target) || ext === '.html' || /^realm\.json$|^realms\.json$|^journey\.json$/.test(name)) return 'no-cache';   // the realm index + plain manifest are always revalidated (realm.<hash>.json is immutable)
  if (HASHED.test(name)) return 'public, max-age=31536000, immutable';
  if (ext === '.json') return 'public, max-age=300, stale-while-revalidate=86400';
  return 'public, max-age=3600, stale-while-revalidate=604800';
}

export function startServer({ root, port, redirectTo, indexFile = 'index.html', label = 'lab' }) {
  const ROOT = normalize(root);
  const srv = createServer((req, res) => {
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
    if (path === '/' && redirectTo) { res.writeHead(302, { Location: redirectTo }); return res.end(); }
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    let target = file, st;
    try { st = statSync(target); if (st.isDirectory()) { target = join(target, indexFile); st = statSync(target); } } catch { res.writeHead(404); return res.end('not found'); }
    const ext = extname(target).toLowerCase();
    const type = TYPES[ext] || 'application/octet-stream';
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': type, 'Cache-Control': cacheControl(target, ext), ETag: etag, Vary: 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    // --- encoding
    const enc = negotiate(req.headers['accept-encoding']);
    let body = null, encoding = null;
    if (COMPRESSIBLE.has(ext) && st.size > 1024 && (enc.br || enc.gz)) {
      const pre = enc.br ? target + '.br' : null, preGz = enc.gz ? target + '.gz' : null;
      if (pre && existsSync(pre) && statSync(pre).mtimeMs >= st.mtimeMs) { encoding = 'br'; body = pre; }
      else if (preGz && existsSync(preGz) && statSync(preGz).mtimeMs >= st.mtimeMs) { encoding = 'gzip'; body = preGz; }
      else {
        let m = memo.get(target);
        if (!m || m.mtime !== st.mtimeMs) { m = { mtime: st.mtimeMs, br: null, gz: null }; memo.set(target, m); }
        const raw = readFileSync(target);
        if (enc.br) { m.br ||= brotliCompressSync(raw, { params: { [Z.BROTLI_PARAM_QUALITY]: 8, [Z.BROTLI_PARAM_SIZE_HINT]: raw.length } }); encoding = 'br'; body = m.br; }
        else { m.gz ||= gzipSync(raw, { level: 9 }); encoding = 'gzip'; body = m.gz; }
      }
    }
    if (encoding) {
      headers['Content-Encoding'] = encoding;
      if (typeof body === 'string') { headers['Content-Length'] = statSync(body).size; res.writeHead(200, headers); return createReadStream(body).pipe(res); }
      headers['Content-Length'] = body.length; res.writeHead(200, headers); return res.end(body);
    }
    // --- range (video / bins) or plain
    headers['Accept-Ranges'] = 'bytes';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size) {
      const a = range[1] === '' ? Math.max(0, st.size - Number(range[2])) : Number(range[1]);
      const b = range[1] === '' || range[2] === '' ? st.size - 1 : Math.min(st.size - 1, Number(range[2]));
      if (a > b || a >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      headers['Content-Range'] = `bytes ${a}-${b}/${st.size}`; headers['Content-Length'] = b - a + 1;
      res.writeHead(206, headers); return createReadStream(target, { start: a, end: b }).pipe(res);
    }
    headers['Content-Length'] = st.size;
    res.writeHead(200, headers);
    createReadStream(target).pipe(res);
  });
  srv.listen(port, () => console.log(`${label}: http://localhost:${port}/`));
  return srv;
}
