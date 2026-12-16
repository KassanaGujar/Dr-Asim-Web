#!/usr/bin/env node
// Builds the site's index.html: the live shell (hero layer + journey slot) and the readable static document, both generated
// from content/site-content.json. Run after tools/assemble.mjs:   node tools/build-index.mjs
// The static document is what search engines, no-JS / no-WebGL2 / reduced-motion visitors, print, and the "Read more" sheets show.
// Never edits content/site-copy-raw.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const content = JSON.parse(readFileSync(join(ROOT, 'content/site-content.json'), 'utf8'));
const jcfg = JSON.parse(readFileSync(join(ROOT, 'journey/journey.json'), 'utf8'));
const S = Object.fromEntries(content.sections.map(s => [s.id, s]));
const person = content.person, email = jcfg.contact && jcfg.contact.email;

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (t, cls) => t ? `<p${cls ? ` class="${cls}"` : ''}>${esc(t)}</p>` : '';
const a = l => l && l.url ? `<a href="${esc(l.url)}" rel="noopener" target="_blank">${esc(l.text)}</a>` : '';
const links = ls => { const x = (ls || []).filter(l => l.url).map(a); return x.length ? `<p class="links">${x.join('')}</p>` : ''; };
const blocks = bs => (bs || []).map(b => `<h3>${esc(b.title)}</h3>${(b.paragraphs || []).map(t => p(t)).join('')}`).join('');
const items = (xs, f) => xs && xs.length ? `<ul class="items">${xs.map(f).join('')}</ul>` : '';

/* ---------- the six stations, each with its full text ---------- */
const DOC = {
  home: () => `<h2>${esc(S.home.hero.headline)}</h2>${S.home.hero.paragraphs.map((t, i) => p(t, i === 0 ? 'lede' : '')).join('')}
<h3>${esc(S.home.long_about.title)}</h3>${S.home.long_about.paragraphs.map(t => p(t)).join('')}`,

  teaching: () => `<h2>${esc(S.teaching.title)}</h2>${p(S.teaching.intro, 'lede')}${blocks(S.teaching.blocks)}
<h3>${esc(S.tools.title)}</h3>${S.tools.subgroups.map(g => `<h4>${esc(g.title)}</h4>${p(g.intro)}${items(g.items, it => it.name
    ? `<li><strong>${esc(it.name)}</strong>${p(it.description)}${links(it.links && it.links.length ? it.links : [{ text: 'Link', url: it.url }])}</li>`
    : `<li><strong>${esc(it.title)}</strong>${it.area ? `<span class="meta">${esc(it.area)}</span>` : ''}${p(it.body)}</li>`)}`).join('')}`,

  research: () => `<h2>${esc(S.research.title)}</h2>${p(S.research.intro, 'lede')}${blocks(S.research.blocks)}
<h3>${esc(S.publications.title)}</h3><h4>${esc(S.publications.selected_title)}</h4>${items(S.publications.selected, x =>
    `<li><strong>${esc(x.title)}</strong><span class="meta">${esc(x.year)}</span>${p(x.summary)}${p(x.citation, 'cite')}${links(x.links)}</li>`)}
<h4>${esc(S.publications.more_scholarship.title)}</h4>${links(S.publications.more_scholarship.links)}`,

  consulting: () => `<h2>${esc(S.consulting.title)}</h2>${p(S.consulting.intro, 'lede')}
${S.consulting.services.map(x => `<h3>${esc(x.title)}</h3>${p(x.description)}`).join('')}
<blockquote><p>${esc(S.consulting.testimonial.quote)}</p><footer>${esc(S.consulting.testimonial.name)}, ${esc(S.consulting.testimonial.role)}, ${esc(S.consulting.testimonial.org)}</footer></blockquote>
<h3>${esc(S.presentations.title)}</h3>${p(S.presentations.intro)}<h4>Featured topics</h4>${items(S.presentations.featured_topics, t => `<li><strong>${esc(t.title)}</strong>${p(t.description)}</li>`)}
<h3>${esc(S.media.title)}</h3>${p(S.media.intro)}<h4>${esc(S.media.podcasts.title)}</h4>${items(S.media.podcasts.items, m =>
    `<li><strong>${esc(m.title)}</strong><span class="meta">${esc([m.outlet, m.year].filter(Boolean).join(' · '))}</span>${p(m.description)}${links(m.links)}</li>`)}
<h4>${esc(S.media.news.title)}</h4>${items(S.media.news.items, m => `<li><strong>${esc(m.title)}</strong><span class="meta">${esc([m.outlet, m.year].filter(Boolean).join(' · '))}</span>${links(m.links)}</li>`)}
${p(S.media.cta.text)}${email ? `<p><a class="btn" href="mailto:${esc(email)}">Email Dr. Asim</a></p>` : ''}`,

  awards: () => `<h2>${esc(S.awards.title)}</h2>${p(S.awards.intro, 'lede')}${S.awards.groups.map(g => `<h3>${esc(g.title)}</h3>${items(g.items, x =>
    `<li><strong>${esc(x.name)}</strong><span class="meta">${esc([x.org, x.year].filter(Boolean).join(' · '))}</span>${p(x.note)}</li>`)}`).join('')}`,

  leadership: () => `<h2>${esc(S.leadership.title)}</h2>${p(S.leadership.intro, 'lede')}${blocks(S.leadership.blocks)}
<h3>Contact</h3>${email ? `<p>For collaborations, speaking, professional learning, evaluation work, or questions, email is the best way to reach me.</p><p><a class="btn" href="mailto:${esc(email)}">Email Dr. Asim</a></p><address><p><a href="mailto:${esc(email)}">${esc(email)}</a></p></address>` : ''}
${links(person.profiles)}`,
};

const STAT_FRAME = 'f0029.webp';
const stations = jcfg.realms.map((r, i) => {
  const num = String(i + 1).padStart(2, '0');
  return `<section class="st" id="st-${r.section}" aria-label="${esc(r.label)}">
<figure><picture><source media="(max-aspect-ratio: 4/5)" srcset="journey/frames/${r.id}/fb/p/${STAT_FRAME}"><img src="journey/frames/${r.id}/fb/d/${STAT_FRAME}" alt="" width="1600" height="900" loading="lazy" decoding="async"></picture><figcaption><b>${num}</b>${esc(r.label)}</figcaption></figure>
<div class="doc" id="doc-${r.section}">${DOC[r.section]()}</div>
</section>`;
}).join('\n');

const NAME = esc(person.name), TITLE = esc(person.title), INST = esc(person.institution);
const DESC = `${person.name}, ${person.title} at ${person.institution}. Making STEM meaningful for every learner: teaching, research and grants, professional learning, evaluation, awards and leadership.`;

const staticDoc = `<div id="static">
<header class="st-hero">
<picture><source media="(max-aspect-ratio: 4/5)" srcset="hero/plate_9x16.webp"><img src="hero/plate_16x9_1200.webp" alt="Claude Monet, The Water-Lily Pond (1899), a bridge over a pond of water lilies" width="1200" height="675" decoding="async" fetchpriority="high"></picture>
<div class="st-hero__text">
<h1>${NAME}</h1>
<p>${TITLE}, ${INST}</p>
<nav aria-label="Sections"><ul class="st-nav">${jcfg.realms.map(r => `<li><a href="#st-${r.section}">${esc(r.label)}</a></li>`).join('')}</ul></nav>
</div>
</header>
<main id="st-main">
${stations}
</main>
<footer class="st-foot">
<p>${NAME}, ${TITLE}, ${INST}.${email ? ` <a href="mailto:${esc(email)}">${esc(email)}</a>` : ''}</p>
<p>Hero image: Claude Monet, The Water-Lily Pond (1899), public domain.</p>
</footer>
</div>`;

const ld = { '@context': 'https://schema.org', '@type': 'Person', name: person.name, jobTitle: person.title,
  affiliation: { '@type': 'CollegeOrUniversity', name: person.institution },
  sameAs: (person.profiles || []).map(l => l.url).filter(Boolean), ...(email ? { email } : {}) };

const html = `<!doctype html>
<html lang="en" class="static">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${NAME} | ${TITLE}</title>
<meta name="description" content="${esc(DESC)}">
<meta name="theme-color" content="#0b0c0e">
<meta name="color-scheme" content="dark">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<!-- seo:begin (tools/set-domain.mjs <domain> rewrites this block with absolute URLs once the custom domain is known; relative values work on any domain) -->
<link rel="canonical" href="/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${NAME}">
<meta property="og:title" content="${NAME} | ${TITLE}">
<meta property="og:description" content="${esc(DESC)}">
<meta property="og:image" content="/og-image.jpg">
<meta property="og:image:alt" content="${NAME}">
<meta name="twitter:card" content="summary">
<meta name="twitter:image" content="/og-image.jpg">
<!-- seo:end -->
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<!-- the web font never blocks first paint: loaded as print, switched to all when it arrives (system serif until then) -->
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Libre+Caslon+Display&family=Libre+Caslon+Text:ital,wght@0,400;0,700;1,400&display=swap" media="print" onload="this.media='all'">
<script>
/* Mode: "live" = WebGL2 + motion allowed + not data-saver; otherwise the readable static page (still frames + all text). ?static forces static, ?motion forces live. */
(function () {
  var d = document.documentElement, live = false, q = location.search;
  try {
    var ok = !/[?&]static\\b/.test(q), g = null;
    if (ok) { var c = document.createElement('canvas'); g = c.getContext('webgl2'); if (g) { var x = g.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } else ok = false; }
    if (ok && !/[?&]motion\\b/.test(q)) {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) ok = false;
      var n = navigator.connection; if (n && (n.saveData || /^(slow-2g|2g)$/.test(n.effectiveType))) ok = false;
    }
    live = ok;
  } catch (e) {}
  d.className = live ? 'live' : 'static';
  if (!live) return;
  /* critical path: start the exact hero files hero.js will ask for, before it is parsed */
  var port = innerWidth / innerHeight < 0.8, small = Math.min(innerWidth, 2400) * Math.min(devicePixelRatio || 1, 1.5) <= 1300;
  [['hero/hero.js', 'script'], [port ? 'hero/plate_9x16.webp' : small ? 'hero/plate_16x9_1200.webp' : 'hero/plate_16x9_2400.webp', 'fetch'], [port ? 'hero/mask_9x16.webp' : 'hero/mask_16x9.webp', 'fetch'], ['hero/asim.webp', 'fetch'], ['hero/asim_hijab_mask.webp', 'fetch']].forEach(function (f) {
    var l = document.createElement('link'); l.rel = 'preload'; l.as = f[1]; if (f[1] === 'fetch') l.crossOrigin = 'anonymous'; l.href = f[0]; d.firstChild.appendChild(l);
  });
})();
</script>
<link rel="stylesheet" href="hero/hero.css">
<link rel="stylesheet" href="journey/journey.css">
<link rel="stylesheet" href="site.css">
</head>
<body>
<a class="skip live-only" href="#home">Skip the introduction</a>

<!-- LIVE: the Monet painting with Dr. Asim; its butterflies punch through into the journey -->
<div id="hero-layer" class="live-only">
  <div id="lqip" aria-hidden="true"></div>
  <canvas id="hero-canvas" role="img" aria-label="Claude Monet's The Water-Lily Pond, with Dr. Sumreen Asim in front"></canvas>
  <header class="hero-text" id="hero-text">
    <h1 id="hero-name">${NAME}</h1>
    <p id="hero-title">${TITLE}</p>
  </header>
  <div class="scroll-hint" id="scroll-hint" aria-hidden="true"><span>Scroll</span><b></b></div>
</div>

<!-- LIVE: the journey (six stations); the hero reveals it, the page loops back into the hero at the end -->
<div id="journey-slot" class="journey-slot live-only">
  <canvas id="world" hidden aria-hidden="true"></canvas>
  <canvas id="stage" aria-hidden="true"></canvas>
  <canvas id="bf" aria-hidden="true"></canvas>
  <div class="flash" id="flash" aria-hidden="true"></div>
  <div class="scrim" id="scrim" aria-hidden="true"></div>
  <header class="mark"><a href="#top" id="top-link">${NAME}</a></header>
  <p class="cue" id="cue" aria-hidden="true">Scroll to begin the walk</p>
  <pre class="hud" id="hud" hidden></pre>
  <main id="panels" aria-label="Sections"></main>
  <nav class="timeline" id="timeline" aria-label="Journey stations">
    <p class="timeline__now" id="now" aria-hidden="true"></p>
    <div class="timeline__track">
      <div class="timeline__line" aria-hidden="true"><div class="timeline__fill" id="fill"></div></div>
      <ol class="timeline__stations" id="stations"></ol>
    </div>
  </nav>
  <p class="wait" id="wait" hidden role="status">Loading the next scene</p>
  <p class="sr-only" id="live" aria-live="polite"></p>
</div>
<div id="spacer" class="live-only" aria-hidden="true"></div>

<dialog id="sheet" class="sheet live-only" aria-label="Details">
  <div class="sheet__panel">
    <div class="sheet__bar"><span>${NAME}</span><button class="sheet__close" type="button" data-close>Close</button></div>
    <div class="sheet__body doc" tabindex="0"></div>
  </div>
</dialog>

<!-- STATIC: the readable page (no WebGL2, reduced motion, data saver, no JavaScript, print, search engines) -->
${staticDoc}

<noscript><style>.live-only{display:none!important}#static{display:block!important}</style></noscript>
<script src="site.js"></script>
<script src="sw-register.js" defer></script>
</body>
</html>
`;
writeFileSync(join(ROOT, 'index.html'), html);
console.log('index.html written,', (html.length / 1024).toFixed(1), 'KB');
