#!/usr/bin/env node
// Single place to set the canonical domain:   node tools/set-domain.mjs www.example.com
// Rewrites the seo block in index.html (absolute canonical / og:url / og:image / twitter:image), robots.txt and sitemap.xml.
// Run with no argument to go back to relative tags + the placeholder.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (process.argv[2] || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const origin = arg ? `https://${arg}` : '';
let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
html = html.replace(/(<!-- seo:begin[\s\S]*?-->)([\s\S]*?)(<!-- seo:end -->)/, (_, a, body, b) => {
  body = body.replace(/<meta property="og:url"[^>]*>\r?\n?/, '').replace(/(<link rel="canonical" href=")[^"]*(">)/, `$1${origin}/$2`)
    .replace(/(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*(">)/g, `$1${origin}/og-image.jpg$2`);
  if (origin) body = body.replace(/(<link rel="canonical"[^>]*>\r?\n)/, `$1<meta property="og:url" content="${origin}/">\n`);
  return a + body + b;
});
writeFileSync(join(ROOT, 'index.html'), html);
const host = arg || 'YOUR-DOMAIN';
for (const f of ['robots.txt', 'sitemap.xml']) writeFileSync(join(ROOT, f), readFileSync(join(ROOT, f), 'utf8').replace(/https:\/\/[A-Za-z0-9.-]+(?=\/(sitemap\.xml)?<|\/sitemap\.xml|\/<)/g, `https://${host}`));
console.log(origin ? `domain set to ${origin}` : 'reset to relative tags / placeholder');
