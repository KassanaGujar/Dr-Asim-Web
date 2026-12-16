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
html = html.replace(/(<!-- seo:begin[^>]*-->)[\s\S]*?(<!-- seo:end -->)/, (_, a, b) => `${a}
<link rel="canonical" href="${origin}/">
${origin ? `<meta property="og:url" content="${origin}/">\n` : ''}<meta property="og:type" content="website">
<meta property="og:site_name" content="Dr. Sumreen Asim">
<meta property="og:title" content="${html.match(/<title>(.*?)<\/title>/)[1]}">
<meta property="og:description" content="${html.match(/<meta name="description" content="(.*?)">/)[1]}">
<meta property="og:image" content="${origin}/og-image.jpg">
<meta property="og:image:alt" content="Dr. Sumreen Asim">
<meta name="twitter:card" content="summary">
<meta name="twitter:image" content="${origin}/og-image.jpg">
${b}`);
writeFileSync(join(ROOT, 'index.html'), html);
const host = arg || 'YOUR-DOMAIN';
for (const f of ['robots.txt', 'sitemap.xml']) writeFileSync(join(ROOT, f), readFileSync(join(ROOT, f), 'utf8').replace(/https:\/\/[A-Za-z0-9.-]+(?=\/(sitemap\.xml)?<|\/sitemap\.xml|\/<)/g, `https://${host}`));
console.log(origin ? `domain set to ${origin}` : 'reset to relative tags / placeholder');
