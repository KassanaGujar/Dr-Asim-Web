#!/usr/bin/env node
// Builds the site's index.html: the live shell (hero layer + journey slot) and the readable static document, both generated
// from content/site-content.json. Run after tools/assemble.mjs:   node tools/build-index.mjs
// The static document is what search engines, no-JS / no-WebGL2 / reduced-motion visitors, print, and the "Read more" sheets show.
// Never edits content/site-copy-raw.md.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { brotliCompressSync, constants as zc } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const content = JSON.parse(readFileSync(join(ROOT, 'content/site-content.json'), 'utf8'));
const jcfg = JSON.parse(readFileSync(join(ROOT, 'journey/journey.json'), 'utf8'));
const S = Object.fromEntries(content.sections.map(s => [s.id, s]));
const person = content.person, email = jcfg.contact && jcfg.contact.email;

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (t, cls) => t ? `<p${cls ? ` class="${cls}"` : ''}>${esc(t)}</p>` : '';
// a link whose text is a bare URL or the generic "Link" gets a readable name from its host (the URL stays the same)
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const label = l => {
  const t = (l.text || '').trim();
  if (t && t !== 'Link' && !/^https?:\/\//.test(t)) return t;
  const h = host(l.url);
  if (h === 'doi.org') return 'Read the article';
  if (/(^|\.)amazon\./.test(h)) return 'View on Amazon';
  if (/(^|\.)walmart\./.test(h)) return 'View at Walmart';
  return 'Visit ' + h;
};
const a = l => l && l.url ? `<a href="${esc(l.url)}" rel="noopener" target="_blank">${esc(label(l))}</a>` : '';
const links = ls => { const x = (ls || []).filter(l => l.url).map(a); return x.length ? `<p class="links">${x.join('')}</p>` : ''; };
const blocks = bs => (bs || []).map(b => `<h3>${esc(b.title)}</h3>${(b.paragraphs || []).map(t => p(t)).join('')}`).join('');
const items = (xs, f) => xs && xs.length ? `<ul class="items">${xs.map(f).join('')}</ul>` : '';

/* ---------- the seven stops (six scenes + the text-only Consulting / Contact tail), each with its full text ---------- */
const STOPS = [...jcfg.realms, ...(jcfg.tail ? [{ ...jcfg.tail, id: null }] : [])];
const cite = t => esc(t).replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" rel="noopener" target="_blank">${u}</a>`);
const mail = `mailto:${email}`;
const det = (title, inner, cls) => `<details class="fold${cls ? ' ' + cls : ''}"><summary>${esc(title)}</summary>${inner}</details>`;
const timeline = xs => `<ol class="tl">${xs.map(x => `<li>${x.when ? `<span class="when">${esc(x.when)}</span>` : ''}<div><strong>${esc(x.title)}</strong>${p(x.description)}${links(x.links)}</div></li>`).join('')}</ol>`;
// CV records: each is one collapsed drop-down holding an intro, a plain list, a citation list, or dated groups
const refList = xs => `<ol class="bib">${xs.map(x => `<li>${cite(x.text).replace(/\bAsim, S\./g, '<b>$&</b>')}${(x.links || []).map(l => ` <a class="pl" href="${esc(l.url)}" rel="noopener" target="_blank">${esc(l.text)}</a>`).join('')}</li>`).join('')}</ol>`;
const records = (rs, list = refList) => (rs || []).map(r => det(r.title, `${p(r.intro)}${r.plain ? `<ul class="plain">${r.plain.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${r.refs ? list(r.refs) : ''}${(r.groups || []).map(g => r.fold_groups && g.title ? det(`${g.title} (${g.items.length})`, p(g.intro) + timeline(g.items), 'pubgroup') : `${g.title ? `<h4>${esc(g.title)}</h4>` : ''}${p(g.intro)}${timeline(g.items)}`).join('')}`)).join('\n');
// STEM Education records: the same lists, split into one collapsed drop-down per year (newest first, undated last)
const refYear = x => (x.text.match(/\((?:[A-Za-z]+ )?((?:19|20)\d{2})\b/) || [])[1] || 'Other';
const byYear = xs => {
  const g = new Map();
  for (const x of xs) { const y = refYear(x); g.set(y, [...(g.get(y) || []), x]); }
  return [...g].sort(([m], [n]) => (m === 'Other') - (n === 'Other') || n - m).map(([y, v]) => det(`${y} (${v.length})`, refList(v), 'pubgroup')).join('');
};
const page = (id, title, inner) => `<div class="doc-page" id="page-${id}" data-title="${esc(title)}">${inner}</div>`;
const PAGES = [{ id: 'publications', title: S.publications.title }, { id: 'media', title: S.media.title }, { id: 'tools', title: S.tools.title }];

const pubItem = it => {
  const sel = it.use_selected != null ? S.publications.selected[it.use_selected] : null;
  const dot = t => /[.?!]$/.test(t) ? t : t + '.';
  const head = sel ? cite(sel.citation)
    : `<span class="t">${esc(dot(it.title))}</span> <span class="a">${esc(dot(it.authors)).replace('S Asim', '<b>S Asim</b>')}</span> <span class="v">${esc(dot((it.venue ? it.venue + ', ' : '') + it.year))}</span>`;
  const c = it.cited ? ` <span class="c">Cited ${it.cited} ${it.cited === 1 ? 'time' : 'times'}.</span>` : '';
  const ls = (it.links && it.links.length ? it.links : sel && sel.links) || [];
  return `<li>${head}${c}${ls.filter(l => l.url).map(l => ` <a class="pl" href="${esc(l.url)}" rel="noopener" target="_blank">${esc(l.text)}</a>`).join('')}</li>`;
};
const CL = S.publications.complete_list;
// Selected Publications show the description only; a link that sat in the citation goes on the description
const selSummary = x => {
  const u = (String(x.citation).match(/https?:\/\/[^\s<]+/) || [])[0];
  return u ? `<p><a href="${esc(u)}" rel="noopener" target="_blank">${esc(x.summary)}</a></p>` : p(x.summary);
};
const pubsPage = () => page('publications', S.publications.title, `<h3>${esc(S.publications.title)}</h3>${p(S.publications.intro, 'lede')}
<h4>${esc(S.publications.selected_title)}</h4>${items(S.publications.selected, x =>
    `<li><strong>${esc(x.title)}</strong><span class="meta">${esc(x.year)}</span>${selSummary(x)}${links((x.links || []).filter(l => !String(x.citation).includes(l.url)))}</li>`)}
${det(S.publications.most_cited.title, `<ul class="cited">${S.publications.most_cited.items.map(m => `<li><b>${m.citations}<small>citations</small></b><span>${esc(m.title)}</span><em>${esc(m.venue)}</em></li>`).join('')}</ul>`)}
<h4>${esc(CL.title)}</h4>
<div class="pubsearch"><label>${esc(CL.search_label)}<input type="search" data-pubsearch autocomplete="off" placeholder="Search"></label><p class="count" data-pubcount aria-live="polite"></p></div>
<div data-pubs>${CL.groups.map(g => det(`${g.title} (${g.items.length})`, `<ol class="bib">${g.items.map(pubItem).join('')}</ol>`, 'pubgroup')).join('')}</div>
<p class="count" data-pubnone hidden>No publications match. Try a coauthor’s surname or a word like STEM.</p>
<h4>${esc(S.publications.more_scholarship.title)}</h4>${p(S.publications.about)}${links(S.publications.more_scholarship.links)}`);

const mediaPage = () => page('media', S.media.title, `<h3>${esc(S.media.title)}</h3>${p(S.media.intro, 'lede')}<h4>${esc(S.media.podcasts.title)}</h4>${items(S.media.podcasts.items, m =>
    `<li><strong>${esc(m.title)}</strong><span class="meta">${esc([m.outlet, m.year].filter(Boolean).join(' · '))}</span>${p(m.description)}${links(m.links)}</li>`)}
<h4>${esc(S.media.news.title)}</h4>${items(S.media.news.items, m => `<li><strong>${esc(m.title)}</strong><span class="meta">${esc([m.outlet, m.year].filter(Boolean).join(' · '))}</span>${links(m.links)}</li>`)}
${det(S.media.more_news.title, items(S.media.more_news.items, m => `<li><strong>${esc(m.title)}</strong><span class="meta">${esc([m.outlet, m.year].filter(Boolean).join(' · '))}</span>${links(m.links)}</li>`))}
<p>${esc(S.media.cta.text)} <a href="${esc(S.media.cta.link.url || mail)}">${esc(S.media.cta.link.text)}</a></p>`);

const toolsPage = () => page('tools', S.tools.title, `<h3>${esc(S.tools.title)}</h3>${S.tools.subgroups.map(g => `<h4>${esc(g.title)}</h4>${p(g.intro)}${items(g.items, it => it.name
    ? `<li><strong>${esc(it.name)}</strong>${p(it.description)}${links(it.links && it.links.length ? it.links : [{ text: 'Link', url: it.url }])}</li>`
    : `<li><strong>${esc(it.title)}</strong>${it.area ? `<span class="meta">${esc(it.area)}</span>` : ''}${p(it.body)}</li>`)}${p(g.closing)}`).join('')}`);

const DOC = {
  home: () => `<h2>${esc(S.home.hero.headline)}</h2>${S.home.hero.paragraphs.map((t, i) => p(t, i === 0 ? 'lede' : '')).join('')}
<h3>${esc(S.home.long_about.title)}</h3>${S.home.long_about.paragraphs.map(t => p(t)).join('')}
${det(S.home.at_a_glance.title, `<ul class="ledger">${S.home.at_a_glance.items.map(x => `<li><b>${esc(x.value)}</b><span>${esc(x.label)}</span></li>`).join('')}</ul>`)}
${det(S.home.gallery.title, `<div class="gallery">${S.home.gallery.items.map(g => `<figure><a href="${esc(g.src)}" target="_blank" rel="noopener" aria-label="Open the full photo: ${esc(g.alt)}"><img src="${esc(g.src)}" width="${g.width}" height="${g.height}" alt="${esc(g.alt)}" loading="lazy" decoding="async"></a><figcaption>${esc(g.caption)}</figcaption></figure>`).join('')}</div>`)}`,

  teaching: () => `<h2>${esc(S.teaching.title)}</h2>${p(S.teaching.intro, 'lede')}${blocks(S.teaching.blocks).replace('listed in my CV.', `listed in my <a href="${esc(person.cv_url)}" rel="noopener" target="_blank">CV</a>.`)}
${det(S.teaching.areas_of_focus.title, `<ul class="plain">${S.teaching.areas_of_focus.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`)}
${records(S.teaching.records)}
${toolsPage()}`,

  research: () => `<h2>${esc(S.research.title)}</h2>${p(S.research.intro, 'lede')}${blocks(S.research.blocks)}
${det(S.research.funding_roles.title, timeline(S.research.funding_roles.items))}
${det(S.research.conferences.title, `${p(S.research.conferences.intro)}<ul class="plain cols">${S.research.conferences.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`)}
${records(S.research.records)}
${pubsPage()}`,

  stem: () => `<h2>${esc(S.presentations.title)}</h2>${p(S.presentations.intro, 'lede')}
<h4>Featured topics</h4>${items(S.presentations.featured_topics, t => `<li><strong>${esc(t.title)}</strong>${p(t.description)}</li>`)}
${records(S.presentations.records, byYear)}
${links([{ text: 'CV', url: S.presentations.cv_url }])}
${mediaPage()}`,

  awards: () => `<h2>${esc(S.awards.title)}</h2>${p(S.awards.intro, 'lede')}${S.awards.groups.map(g => `<h3>${esc(g.title)}</h3>${items(g.items, x =>
    `<li><strong>${esc(x.name)}</strong><span class="meta">${esc([x.org, x.year].filter(Boolean).join(' · '))}</span>${p(x.note)}</li>`)}`).join('')}
${det(S.awards.more_recognition.title, p(S.awards.more_recognition.intro) + items(S.awards.more_recognition.items, x => `<li><strong>${esc(x.name)}</strong><span class="meta">${esc([x.org, x.year].filter(Boolean).join(' · '))}</span>${links(x.links)}</li>`) + (S.awards.more_recognition.groups || []).map(g => `<h4>${esc(g.title)}</h4>${items(g.items, x => `<li><strong>${esc(x.name)}</strong><span class="meta">${esc([x.org, x.year].filter(Boolean).join(' · '))}</span>${links(x.links)}</li>`)}`).join(''))}`,

  leadership: () => `<h2>${esc(S.leadership.title)}</h2>${p(S.leadership.intro, 'lede')}${blocks(S.leadership.blocks)}
${det(S.leadership.career.title, S.leadership.career.groups.map(g => `<h4>${esc(g.title)}</h4>${timeline(g.items)}`).join(''))}
${det(S.leadership.degrees.title, timeline(S.leadership.degrees.items))}
${det(S.leadership.certifications.title, timeline(S.leadership.certifications.items))}
${records(S.leadership.records)}
${links(person.profiles)}`,

  contact: () => `<h2>${esc(STOPS[STOPS.length - 1].label)}</h2><h3>${esc(S.consulting.title)}</h3>${p(S.consulting.intro, 'lede')}
${S.consulting.services.map(x => `<p class="svc"><strong>${esc(x.title)}</strong>${x.description ? ' ' + esc(x.description) : ''}</p>`).join('')}
<blockquote><p>${esc(S.consulting.testimonial.quote)}</p><footer>${esc(S.consulting.testimonial.name)}, ${esc(S.consulting.testimonial.role)}, ${esc(S.consulting.testimonial.org)}</footer></blockquote>
<h3>Contact</h3><p>For collaborations, speaking, professional learning, evaluation work, or questions, email is the best way to reach me.</p><p><a class="btn" href="${mail}">Email me</a></p><address><p><a href="${mail}">${esc(email)}</a></p></address>
${det(S.consulting.contact.more_ways.title, `<ul class="plain">${S.consulting.contact.more_ways.items.map(x => `<li>${esc(x.label)}: ${x.url ? `<a href="${esc(x.url)}" rel="noopener" target="_blank">${esc(x.text)}</a>` : esc(x.text)}</li>`).join('')}</ul>`)}`,
};

const STAT_FRAME = 'f0029.webp';
const stations = STOPS.map((r, i) => {
  const num = String(i + 1).padStart(2, '0');
  const fig = r.id ? `<figure><picture><source media="(max-aspect-ratio: 4/5)" srcset="journey/frames/${r.id}/fb/p/${STAT_FRAME}"><img src="journey/frames/${r.id}/fb/d/${STAT_FRAME}" alt="" width="1600" height="900" loading="lazy" decoding="async"></picture><figcaption><b>${num}</b>${esc(r.label)}</figcaption></figure>` : '';
  return `<section class="st${r.id ? '' : ' st--text'}" id="st-${r.section}" aria-label="${esc(r.label)}">
${fig}<div class="doc" id="doc-${r.section}">${DOC[r.section]()}</div>
</section>`;
}).join('\n');

/* Table of Contents (live): every stop, then the secondary pages. journey.js wires it up; without it these are plain anchors. */
const tocHtml = `<div class="toc live-only" id="toc">
  <button class="toc__btn" id="toc-btn" type="button" aria-expanded="false" aria-controls="toc-menu"><span class="toc__icon" aria-hidden="true"><i></i><i></i><i></i></span><span class="toc__label">Table of Contents</span></button>
  <nav class="toc__menu" id="toc-menu" aria-label="Table of Contents" hidden>
    <ol>${STOPS.map((r, i) => `<li><a href="#${r.section}" data-section="${r.section}"><span class="toc__num">${String(i + 1).padStart(2, '0')}</span>${esc(r.label)}</a></li>`).join('')}</ol>
    <p class="toc__sub">Pages</p>
    <ol>${PAGES.map(g => `<li><a href="#page-${g.id}" data-page="page-${g.id}" data-title="${esc(g.title)}">${esc(g.title)}</a></li>`).join('')}</ol>
  </nav>
</div>`;

/* ---------- the preloader's plan: every file the first pass needs, with its real size ([path, raw, wire]: raw = decoded bytes,
   wire = what the network carries, brotli for text / glb / bin, raw for media that is already compressed). Inlined in index.html,
   so the loader needs no request to know its totals and always agrees with this build. Video sizes come from the manifests. ---------- */
const rd = rel => readFileSync(join(ROOT, rel));
const F = rel => {
  const b = rd(rel);
  const wire = /\.(js|json|glb|bin|css)$/.test(rel) ? brotliCompressSync(b, { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } }).length : b.length;
  return [rel, b.length, wire];
};
const swVersion = (rd('sw.js').toString().match(/const VERSION = '([^']+)'/) || [])[1] || '';
const realmsIdx = existsSync(join(ROOT, 'journey/live3d/realms.json')) ? JSON.parse(rd('journey/live3d/realms.json')).realms || {} : {};
const livePlan = {};
for (const id of Object.keys(realmsIdx)) {
  const rj = JSON.parse(rd('journey/live3d/dist/' + id + '/' + realmsIdx[id].realm.split('/').pop()));
  const D = n => F('journey/live3d/dist/' + id + '/' + n);
  livePlan[id] = { files: Object.fromEntries(Object.entries(rj.files).filter(([k]) => k !== 'lav_near.bin').map(([k, v]) => [k, D(v)])),
    lo: Object.fromEntries(Object.entries(rj.lo || {}).map(([k, v]) => [k, D(v)])), critical: rj.critical || [], wire: realmsIdx[id].wireBytes };
}
const PLAN = {
  ver: jcfg.version || '', sw: swVersion,
  hero: { portrait: ['hero/plate_9x16.webp', 'hero/mask_9x16.webp'].map(F), small: ['hero/plate_16x9_1200.webp', 'hero/mask_16x9.webp'].map(F),
    large: ['hero/plate_16x9_2400.webp', 'hero/mask_16x9.webp'].map(F), all: ['hero/asim.webp', 'hero/asim_hijab_mask.webp'].map(F) },
  core: ['hero/hero.js', 'journey/gl.js', 'journey/butterflies.js', 'journey/journey.js', 'journey/decoder.worker.js', 'content/site-content.json'].map(F),
  liveJs: ['journey/live3d/live3d.js', 'journey/live3d/tier.js', 'journey/live3d/shaders.js', 'journey/live3d/post.js', 'journey/live3d/vendor/three.module.js', 'journey/live3d/vendor/three.core.js',
    'journey/live3d/vendor/jsm/loaders/GLTFLoader.js', 'journey/live3d/vendor/jsm/utils/BufferGeometryUtils.js', 'journey/live3d/vendor/jsm/utils/SkeletonUtils.js'].map(F),
  live: livePlan,
  realms: jcfg.realms.map(r => {
    const m = JSON.parse(rd('journey/frames/' + r.id + '/manifest.json')), lj = JSON.parse(rd('journey/frames/' + r.id + '/live_src/live.json'));
    const sp = [...new Set((lj.butterflies || []).map(b => b.species).filter(Boolean))];
    const v = {};
    for (const x of m.variants) v[x.id] = { portrait: !!x.portrait, video: { f: x.video.file, bytes: x.video.bytes, codec: x.video.codec },
      fb: { dir: x.fallback.dir, n: x.fallback.count, bytes: x.fallback.bytes, prefix: x.fallback.prefix || '', digits: x.fallback.digits || 4, ext: x.fallback.ext || 'webp' } };
    return { id: r.id, section: r.section, boot: [F('journey/frames/' + r.id + '/manifest.json'), F('journey/frames/' + r.id + '/live_src/live.json')], sp, v };
  }),
};
PLAN.species = Object.fromEntries([...new Set(PLAN.realms.flatMap(r => r.sp))].map(id => [id, ['wings.json', 'upper.webp', 'under.webp'].map(x => F('journey/frames/_butterflies/' + id + '_' + x))]));
PLAN.speciesIndex = F('journey/frames/_butterflies/species.json');
const planJson = JSON.stringify(PLAN).replace(/</g, '\\u003c');
const PRE_JS = readFileSync(join(ROOT, 'tools/preloader.inline.js'), 'utf8');
const PRE_CSS = readFileSync(join(ROOT, 'tools/preloader.inline.css'), 'utf8');

const NAME = esc(person.name), TITLE = esc(person.title), INST = esc(person.institution);
// The browser-tab and search-result title. Her official job title stays in the description and the page text.
const PAGE_TITLE = `${person.name} | STEM Education Professor, IU Southeast`;
const DESC = `Official website of ${person.name}, ${person.title} at ${person.institution}. Making STEM meaningful for every learner: biography, CV, publications, grants, awards and consulting.`;

const staticDoc = `<div id="static">
<header class="st-hero">
<picture><source media="(max-aspect-ratio: 4/5)" srcset="hero/plate_9x16.webp"><img src="hero/plate_16x9_1200.webp" alt="Claude Monet, The Water-Lily Pond (1899), a bridge over a pond of water lilies" width="1200" height="675" decoding="async" fetchpriority="high"></picture>
<div class="st-hero__text">
<h1>${NAME}</h1>
<p>${TITLE}, ${INST}</p>
<nav aria-label="Sections"><ul class="st-nav">${STOPS.map(r => `<li><a href="#st-${r.section}">${esc(r.label)}</a></li>`).join('')}${PAGES.map(g => `<li><a href="#page-${g.id}">${esc(g.title)}</a></li>`).join('')}</ul></nav>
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

/* ---------- structured data + the files for search engines and AI assistants (sitemap.xml, llms.txt). All facts come from site-content.json. ---------- */
// the domain lives in robots.txt (set by tools/set-domain.mjs)
const domain = (readFileSync(join(ROOT, 'robots.txt'), 'utf8').match(/Sitemap: https:\/\/([^/\s]+)/) || [])[1];
const SITE = domain && domain !== 'YOUR-DOMAIN' ? `https://${domain}` : '';
const abs = u => /^https?:/.test(u) ? u : `${SITE}/${u.replace(/^\//, '')}`;
const plainName = person.name.replace(/^Dr\. /, '');
const more = S.consulting.contact.more_ways.items;
// only profiles that are hers (there is another Dr. Sumreen Asim, a chemist): the site's own links
const sameAs = [...(person.profiles || []), ...more].map(l => l.url).filter(u => /^https?:/.test(u || ''));
const awards = S.awards.groups.flatMap(g => g.items).map(x => `${x.name}${x.org ? ', ' + x.org : ''} (${x.year})`);
const degrees = S.leadership.degrees.items;
const TOPICS = ['STEM education', 'Science education', 'Elementary science teacher preparation', 'Educational technology', 'Culturally responsive teaching', 'Inquiry-based learning', 'Teacher professional development'];
const gallery = S.home.gallery.items;
const PERSON = {
  '@type': 'Person', '@id': `${SITE}/#person`, name: plainName, alternateName: [person.name, `${plainName}, Ph.D.`, 'S. Asim'],
  givenName: plainName.split(' ')[0], familyName: plainName.split(' ').slice(1).join(' '), honorificPrefix: 'Dr.', honorificSuffix: 'Ph.D.',
  jobTitle: person.title, description: `${person.title} at ${person.institution} in New Albany, Indiana, working in STEM education, elementary teacher preparation and educational technology.`,
  disambiguatingDescription: `STEM education professor at ${person.institution}, USA`,
  url: `${SITE}/`, image: abs('og-image.jpg'), ...(email ? { email } : {}),
  worksFor: { '@type': 'CollegeOrUniversity', name: person.institution, url: 'https://southeast.iu.edu/', address: { '@type': 'PostalAddress', addressLocality: 'New Albany', addressRegion: 'IN', addressCountry: 'US' } },
  alumniOf: [...new Set(degrees.filter(d => /^(Ph\.D|M\.S|B\.S)/.test(d.title)).map(d => d.description.split(',')[0]))].map(name => ({ '@type': 'CollegeOrUniversity', name })),
  award: awards, knowsAbout: TOPICS, sameAs,
};
const ld = { '@context': 'https://schema.org', '@graph': [
  { '@type': 'WebSite', '@id': `${SITE}/#website`, url: `${SITE}/`, name: person.name, alternateName: [plainName, ...(domain ? [domain.replace(/^www\./, '')] : [])], inLanguage: 'en-US', publisher: { '@id': `${SITE}/#person` } },
  { '@type': 'ProfilePage', '@id': `${SITE}/#profilepage`, url: `${SITE}/`, name: PAGE_TITLE, isPartOf: { '@id': `${SITE}/#website` }, mainEntity: { '@id': `${SITE}/#person` }, primaryImageOfPage: abs('og-image.jpg'), inLanguage: 'en-US', dateCreated: '2026-09-16', dateModified: 'PAGE-MODIFIED' },
  PERSON,
] };

const glance = Object.fromEntries(S.home.at_a_glance.items.map(x => [x.label, x.value]));
const llms = `# ${person.name}

> Official website of ${person.name}, Ph.D., ${person.title} at ${person.institution} in New Albany, Indiana, USA. STEM education, elementary science teacher preparation, educational technology, grants, publications, and consulting.

Not to be confused with the chemistry researcher of the same name in Pakistan.

## Key facts

- Name: ${plainName}, Ph.D.
- Position: ${person.title}, ${person.institution} (since ${glance['joined IU Southeast']})
- Fields: ${TOPICS.join(', ')}
- Publications: ${glance.publications}, with ${glance.citations} citations
- Contact: ${email}

## Education

${degrees.map(d => `- ${d.title}, ${d.description} (${d.when})`).join('\n')}

## Awards

${awards.map(x => `- ${x}`).join('\n')}

## Selected publications

${S.publications.selected.map(x => `- ${x.citation.replace(/\*/g, '')}`).join('\n')}

## Pages

- [Website](${SITE}/): biography, teaching, research and grants, publications, awards, academic leadership, consulting
- [Full CV (PDF)](${abs(person.cv_url)})

## Profiles

${[...(person.profiles || []), ...more].filter(l => /^https?:/.test(l.url)).map(l => `- [${l.label || l.text}](${l.url})`).join('\n')}
`;

const html = `<!doctype html>
<html lang="en" class="static">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(PAGE_TITLE)}</title>
<meta name="description" content="${esc(DESC)}">
<meta name="author" content="${NAME}">
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
<meta name="theme-color" content="#0b0c0e">
<meta name="color-scheme" content="dark">
<link rel="icon" href="favicon.ico" sizes="48x48">
<link rel="icon" href="favicon-96.png" type="image/png" sizes="96x96">
<link rel="icon" href="favicon.svg" type="image/svg+xml" sizes="any">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<!-- seo:begin (tools/set-domain.mjs <domain> rewrites this block with absolute URLs once the custom domain is known; relative values work on any domain) -->
<link rel="canonical" href="/">
<meta property="og:type" content="profile">
<meta property="og:site_name" content="${NAME}">
<meta property="og:title" content="${NAME}">
<meta property="og:description" content="${esc(DESC)}">
<meta property="og:image" content="/og-image.jpg">
<meta property="og:image:alt" content="${NAME}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${NAME}">
<meta name="twitter:description" content="${esc(DESC)}">
<meta name="twitter:image" content="/og-image.jpg">
<!-- seo:end -->
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<!-- the web font never blocks first paint: loaded as print, switched to all when it arrives (system serif until then) -->
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Libre+Caslon+Display&family=Libre+Caslon+Text:ital,wght@0,400;0,700;1,400&display=swap" media="print" onload="this.media='all'">
<script>
/* Search engines are never detected by name: Googlebot has no WebGL, so it gets the readable page the same way any such visitor does. */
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
  if (live) d.classList.add("pre-lock");   // the entry preloader (below) owns the first seconds; it removes this when you enter
})();
</script>
<!-- entry preloader: its look is inline (first paint, no request); its engine starts fetching at once, before the stylesheets below -->
<style>${PRE_CSS}</style>
<script>window.__SITE_PLAN=${planJson};</script>
<script>${PRE_JS}</script>
<link rel="stylesheet" href="hero/hero.css">
<link rel="stylesheet" href="journey/journey.css">
<link rel="stylesheet" href="site.css">
</head>
<body>
<!-- LIVE: entry preloader (real byte progress, Enter button once the first scenes are ready) -->
<div id="pre" class="pre live-only" role="region" aria-label="Loading Dr. Sumreen Asim">
  <div class="pre__in">
    <svg class="pre__mark" viewBox="0 0 80 64" aria-hidden="true" focusable="false"><defs><g id="pre-wr"><path d="M40 30C44 12 62 2 74 8c6 10-2 24-16 28-8 2-14 0-18-6z"/><path d="M40 34c10-2 22 2 26 12 2 8-6 14-14 12-8-2-12-10-12-24z"/></g></defs><g class="pre__wing"><use href="#pre-wr"/></g><g class="pre__wing"><use href="#pre-wr" transform="translate(80 0) scale(-1 1)"/></g><path class="pre__body" d="M40 22v36"/><path class="pre__ant" d="M40 22c-2-6-6-9-9-10M40 22c2-6 6-9 9-10"/></svg>
    <p class="pre__name">${NAME}</p>
    <p class="pre__num" aria-hidden="true"><span id="pre-n">0</span><i>%</i></p>
    <div class="pre__bar" id="pre-bar" role="progressbar" aria-label="Loading the site" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0 percent"><span id="pre-fill"></span></div>
    <p class="pre__msg" id="pre-msg" role="status" aria-live="polite">Loading the journey</p>
    <button class="pre__enter" id="pre-enter" type="button" aria-hidden="true" tabindex="-1">Enter</button>
  </div>
</div>
<a class="skip live-only" href="#home">Skip the introduction</a>
${tocHtml}

<!-- LIVE: the Monet painting with me in front; its butterflies punch through into the journey -->
<div id="hero-layer" class="live-only">
  <div id="lqip" aria-hidden="true"></div>
  <canvas id="hero-canvas" role="img" aria-label="Claude Monet's The Water-Lily Pond, with me, Dr. Sumreen Asim, in front"></canvas>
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
<!-- Vercel Web Analytics (page views, no cookies). Served by Vercel only, so skipped on localhost. -->
<script>
window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};
if(!/^(localhost|127\\.|\\[::1\\])/.test(location.hostname))document.head.appendChild(Object.assign(document.createElement('script'),{defer:true,src:'/_vercel/insights/script.js'}));
</script>
</body>
</html>
`;
const before = existsSync(join(ROOT, 'index.html')) ? readFileSync(join(ROOT, 'index.html'), 'utf8') : '';
// The modified date (profile data and sitemap) moves only when the page really changed.
const today = new Date().toISOString().slice(0, 10), oldDate = (before.match(/"dateModified":"([^"]+)"/) || [])[1] || today;
const same = t => t.replace(/\r\n/g, '\n');
const writePage = date => {
  writeFileSync(join(ROOT, 'index.html'), html.replace('PAGE-MODIFIED', date));
  if (domain && domain !== 'YOUR-DOMAIN') execFileSync(process.execPath, [join(ROOT, 'tools/set-domain.mjs'), domain], { stdio: 'inherit' });   // absolute canonical / share tags
  return readFileSync(join(ROOT, 'index.html'), 'utf8');
};
let lastmod = oldDate;
if (same(writePage(oldDate)) !== same(before) && oldDate !== today) writePage(lastmod = today);
writeFileSync(join(ROOT, 'llms.txt'), llms);
const imgs = ['og-image.jpg', ...gallery.map(g => g.src)];
writeFileSync(join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<!-- Written by tools/build-index.mjs -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>${SITE || 'https://YOUR-DOMAIN'}/</loc>
    <lastmod>${lastmod}</lastmod>
${imgs.map(u => `    <image:image><image:loc>${SITE || 'https://YOUR-DOMAIN'}/${esc(u)}</image:loc></image:image>`).join('\n')}
  </url>
  <url>
    <loc>${SITE || 'https://YOUR-DOMAIN'}/${esc(person.cv_url)}</loc>
  </url>
</urlset>
`);
console.log('index.html written,', (html.length / 1024).toFixed(1), 'KB');
