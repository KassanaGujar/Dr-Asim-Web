/* Entry preloader engine. Inlined in <head> of index.html by tools/build-index.mjs (runs before the stylesheets, so downloads start at once).
   window.__SITE_PLAN (inlined next to it) lists every file the first pass will use, with raw (decoded) and wire sizes.
   Progress is REAL: every file is downloaded here with a streamed fetch (ReadableStream byte counting). The bytes land in the HTTP cache
   (and in the service worker cache when it is on), so the page's own loaders find them later and nothing is downloaded twice:
     - the VP9 plates (.ivf, 1-20 MB each) are handed straight to journey.js (SitePre.take), no cache size limits involved;
     - live3d files, scripts, hero images, butterflies: the page asks for the same URL later and is served from cache.
   Percent = (bytes received / bytes expected, weighted by wire size) + three small fixed steps (fonts, hero decode, world ready: shaders
   compiled + first scene drawn) so that 100% means "truly ready". The shown number only ever moves forward.
   Enter button: hero + first two stations + live world are ready. 100%: enters by itself. After 20 s, or on errors: Enter anyway. */
(function () {
  var D = document.documentElement, P = window.__SITE_PLAN, Q = location.search;
  var has = function (k) { return new RegExp('[?&]' + k + '(=|&|$)').test(Q); };
  if (!P || !D.classList.contains('live')) return;
  var resumed = false;   // journey.js reloads the page when a phone is rotated (other plate set): no preloader again, the files are cached
  try { var rs = JSON.parse(sessionStorage.getItem('journey:resume') || 'null'); resumed = !!(rs && Date.now() - rs.t < 20000); } catch (e) {}
  if (has('nopre') || resumed) { D.classList.add('nopre'); D.classList.remove('pre-lock'); return; }
  var abs = function (r) { return new URL(r, document.baseURI).href; };
  var now = function () { return performance.now(); };
  var PORT = innerWidth / innerHeight < 0.8;
  var SMALL = Math.min(innerWidth, 2400) * Math.min(devicePixelRatio || 1, 1.5) <= 1300;
  var local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  var swOn = 'serviceWorker' in navigator && 'caches' in window && (!local || has('sw'));
  var HEAVY = /\/(frames|live3d\/dist|live3d\/realms|live3d\/vendor)\/|\.(webp|avif|png|jpg|glb|bin|ivf|wasm|woff2|ktx2)$|[.-][0-9a-f]{8,16}\.[a-z0-9]+$/i;
  var VQ = P.ver ? '?v=' + P.ver : '';
  var CONC = 5, BIG = 1e6, MAX_BIG = 2, TIMEOUT = 20000, STALL = 20000;
  var cachePromise = swOn ? caches.open(P.sw).catch(function () { return null; }) : null;

  // repeat visit: when a full first pass finished before (flag below), each file is first looked up in the caches without a request;
  // a hit counts as done at once (no bytes are read again; the page's own loaders are served from the same cache)
  var FLAG = 'sitepre:' + (P.ver || '0'), repeat = false;
  try { repeat = localStorage.getItem(FLAG) === '1'; } catch (e) {}
  async function cached(u) {
    try {
      if (cachePromise) { var c = await cachePromise; if (c && await c.match(u, { ignoreSearch: true })) return true; }
      var r = await fetch(u, { cache: 'only-if-cached', mode: 'same-origin' });
      if (r.ok && r.status === 200) { try { r.body && r.body.cancel(); } catch (e) {} return true; }
    } catch (e) {}
    return false;
  }
  var jobs = [], byUrl = {}, queue = [], running = 0, bigRunning = 0;
  var S = window.__preload = { pct: 0, real: 0, jobs: jobs, entered: false, canEnter: false, forced: false, live: null, useVideo: null, variant: '', tier: '',
    t: { start: 0 }, gateBytes: 0, totalBytes: 0, failed: [], phantom: 0 };
  var steps = { fonts: { share: .02, done: false }, hero: { share: .03, done: false }, world: { share: .07, done: false } };
  var BYTES_SHARE = 1 - .02 - .03 - .07;
  var phantom = 0;

  /* ---------- jobs ---------- */
  function add(entry, pri, o) {
    o = o || {};
    var j = { rel: entry[0], u: abs(entry[0] + (o.q || '')), raw: Math.max(1, entry[1]), w: o.w || entry[2], got: 0, st: 0, pri: pri, gate: !!o.gate, keep: !!o.keep, seq: jobs.length, last: now() };
    if (byUrl[j.u]) return byUrl[j.u];
    j.pr = new Promise(function (res) { j.res = res; });
    jobs.push(j); byUrl[j.u] = j; queue.push(j);
    if (repeat) j.probe = cached(j.u).then(function (hit) { if (hit) { j.hit = true; if (j.st === 0) { j.got = j.raw; j.st = 2; j.td = now(); j.res(null); } } });
    return j;
  }
  function pump() {
    queue.sort(function (a, b) { return a.pri - b.pri || a.seq - b.seq; });
    var gatePending = jobs.some(function (x) { return x.gate && x.st < 2; });   // until the first scenes are in, the whole pipe goes to them (the rest follows, nearest station first)
    for (var i = 0; i < queue.length && running < CONC; i++) {
      var j = queue[i], big = j.raw > BIG;
      if (j.st >= 2) { queue.splice(i--, 1); continue; }
      if (gatePending && !j.gate) continue;
      if (big && bigRunning >= MAX_BIG) continue;
      queue.splice(i--, 1); run(j);
    }
  }
  async function run(j) {
    if (j.st >= 2) return; j.st = 1; running++; if (j.raw > BIG) bigRunning++; j.last = now();
    var ac = new AbortController(); j.abort = function () { ac.abort(); };
    try {
      if (j.probe) { await j.probe; if (j.hit) { j.got = j.raw; j.st = 2; j.td = now(); j.res(null); running--; if (j.raw > BIG) bigRunning--; pump(); return; } }
      var res = await fetch(j.u, { signal: ac.signal });
      if (!res.ok) throw new Error(res.status + '');
      if (cachePromise && res.status === 200 && HEAVY.test(j.u)) { var c2 = res.clone(); cachePromise.then(function (c) { return c && c.put(j.u, c2); }).catch(function () {}); }
      var out = null;
      if (res.body) {
        var rd = res.body.getReader(), parts = [], n = 0;
        for (;;) { var r = await rd.read(); if (r.done) break; n += r.value.length; j.got = n; j.last = now(); if (j.keep) parts.push(r.value); }
        if (j.keep) { var u8 = new Uint8Array(n), o = 0; for (var k = 0; k < parts.length; k++) { u8.set(parts[k], o); o += parts[k].length; } out = u8.buffer; }
      } else { var b = await res.arrayBuffer(); j.got = b.byteLength; if (j.keep) out = b; }
      j.st = 2; j.td = now(); j.res(out);
    } catch (e) {
      j.st = 3; j.err = String(e && e.message || e); S.failed.push(j.rel + ' ' + j.err); j.res(null);
    }
    running--; if (j.raw > BIG) bigRunning--;
    pump();
  }
  var frac = function (j) { return j.st >= 2 ? 1 : Math.min(.995, j.got / j.raw); };
  var settled = function (j) { return j.st >= 2; };

  /* the page's own loader (journey.js fetchBytes) asks for a plate here first: one download, no cache-size dependency */
  window.SitePre = {
    take: function (u) {
      var j = byUrl[u]; if (!j || !j.keep || j.taken) return null;
      j.taken = true; return j.pr.then(function (b) { return b; });
    },
    active: function () { return !S.entered; },
  };

  /* ---------- plan ---------- */
  var rs = P.realms, variantId = PORT ? 'p' : 'd', startRealm = 0;
  (function () {
    var at = new URLSearchParams(Q).get('at'), who = at ? at.split(':')[0] : (location.hash ? location.hash.slice(1) : '');
    var i = rs.findIndex(function (r, k) { return r.id === who || r.section === who || String(k + 1) === who; });
    if (i >= 0) startRealm = i;
  })();
  var order = rs.map(function (_, i) { return i; }).sort(function (a, b) { return Math.abs(a - startRealm) - Math.abs(b - startRealm) || a - b; });
  var rank = {}; order.forEach(function (ri, k) { rank[ri] = k; });
  var stPri = function (k) { return k < 2 ? 10 + k : 40 + (k - 2) * 10; };
  var spPri = function (k) { return k < 2 ? 30 + k : 45 + (k - 2) * 10; };

  function addHero() {
    var h = PORT ? P.hero.portrait : SMALL ? P.hero.small : P.hero.large;
    h.concat(P.hero.all).forEach(function (e) { add(e, 0, { gate: true }); });
  }
  function addCore() {
    P.core.forEach(function (e, i) { add(e, 1, { gate: true }); });
    add(P.speciesIndex, 1, { gate: true, q: VQ });
    rs.forEach(function (r) { r.boot.forEach(function (e, i) { add(e, 1, { gate: true, q: i === 1 ? VQ : '' }); }); });   // live.json carries ?v, the manifest does not
  }
  function stationPlates(r, k) {
    var v = r.v[variantId] || r.v.d || r.v[Object.keys(r.v)[0]], gate = k < 2, base = 'journey/frames/' + r.id + '/';
    if (S.useVideo) add([base + v.video.f, v.video.bytes, v.video.bytes], stPri(k), { gate: gate, keep: true, q: VQ });
    else for (var i = 0; i < v.fb.n; i++) add([base + v.fb.dir + v.fb.prefix + String(i + 1).padStart(v.fb.digits, '0') + '.' + v.fb.ext, v.fb.bytes / v.fb.n, v.fb.bytes / v.fb.n], stPri(k) + (i % 8 ? .2 : 0), { gate: gate, q: VQ });
  }
  function stationLive(r, k, lowTex) {
    var L = P.live[r.id], gate = k < 2;
    Object.keys(L.files).forEach(function (n) {
      var e = (lowTex && L.lo[n]) || L.files[n], crit = L.critical.indexOf(n) >= 0;
      add(e, stPri(k) + (crit ? 0 : .5), { gate: gate });
    });
  }
  function stationSpecies(r, k) {
    r.sp.forEach(function (id) { (P.species[id] || []).forEach(function (e) { add(e, spPri(k), {}); }); });
  }

  async function init() {
    S.t.plan = now();
    addHero(); addCore();
    // is the live world a candidate (mirrors journey.js capable())?
    var liveIds = Object.keys(P.live || {});
    var cand = liveIds.length && !has('plates') && !matchMedia('(prefers-reduced-motion: reduce)').matches && !(navigator.deviceMemory && navigator.deviceMemory < 4) && (!PORT || has('live'));
    var liveJs = [];
    if (cand) P.liveJs.forEach(function (e) { liveJs.push(add(e, 2, { gate: true })); });
    // WebCodecs VP9 present? (journey.js videoSupported()); else the WebP fallback frames are what will be used
    var useVideo = false;
    try {
      var c0 = rs[0].v[variantId] || rs[0].v.d;
      useVideo = !has('webp') && 'VideoDecoder' in self && 'EncodedVideoChunk' in self && !!(await VideoDecoder.isConfigSupported({ codec: c0.video.codec, codedWidth: 1280, codedHeight: 720 })).supported;
    } catch (e) { useVideo = false; }
    S.useVideo = useVideo; S.variant = variantId;
    // stations that can never be live start right away; the live candidates wait for the tier probe (their size is a placeholder meanwhile)
    var undecided = [];
    order.forEach(function (ri) {
      var r = rs[ri], k = rank[ri];
      if (cand && P.live[r.id]) { undecided.push(ri); phantom += P.live[r.id].wire || 2e6; }
      else stationPlates(r, k);
    });
    S.phantom = phantom;
    pump();
    var live = false;
    if (cand) {
      await Promise.all(liveJs.map(function (j) { return j.pr; }));
      try {
        await import(abs('journey/live3d/live3d.js'));          // the same module journey.js imports (one instance); probe() is memoised
        var tier = window.LiveWorld && window.LiveWorld.probe();
        S.tier = tier ? tier.name : 'none';
        live = !!tier && tier.name !== 'none';
      } catch (e) { live = false; }
    }
    S.live = live; S.t.decided = now();
    phantom = 0; S.phantom = 0;
    undecided.forEach(function (ri) { var r = rs[ri], k = rank[ri]; if (live) stationLive(r, k, S.tier === 'low'); else stationPlates(r, k); });
    order.forEach(function (ri) { stationSpecies(rs[ri], rank[ri]); });
    pump();
  }

  /* ---------- fixed steps ---------- */
  function watchSteps() {
    // fonts: the web font css (print -> all swap) + the face actually used by the number
    var fl = document.querySelector('link[href*="fonts.googleapis"]'), t0 = now(), fdone = function () { steps.fonts.done = true; };
    (function chk() {
      if (steps.fonts.done) return;
      if (now() - t0 > 2000) return fdone();
      if (fl && (fl.media === 'all') && document.fonts && document.fonts.load) {
        Promise.all([document.fonts.load('400 40px "Libre Caslon Display"'), document.fonts.load('400 16px "Libre Caslon Text"')]).then(fdone, fdone);
        return;
      }
      if (!fl) return fdone();
      setTimeout(chk, 80);
    })();
    if (fl) fl.addEventListener('error', fdone);
  }

  /* ---------- UI ---------- */
  var els = {}, shown = 0, lastT = 0, shownPct = -1, entered = false, readyAt = 0, fullAt = 0, bytesDoneAt = 0, msgState = '';
  var $ = function (id) { return els[id] || (els[id] = document.getElementById(id)); };
  function setInert(v) {
    var b = document.body; if (!b) return;
    Array.prototype.forEach.call(b.children, function (e) { if (e.id !== 'pre' && !/^(SCRIPT|STYLE|NOSCRIPT)$/.test(e.tagName)) { if (v) e.setAttribute('inert', ''); else e.removeAttribute('inert'); } });
  }
  function gateDone() {
    for (var i = 0; i < jobs.length; i++) if (jobs[i].gate && !settled(jobs[i])) return false;
    return S.live !== null;
  }
  function msg(txt) { var m = $('pre-msg'); if (m && msgState !== txt) { msgState = txt; m.textContent = txt; } }

  function enter(how) {
    if (entered) return; entered = S.entered = true; S.t.entered = now(); S.how = how || 'auto';
    var pre = $('pre'), h = document.getElementById('hero-name');
    setInert(false); D.classList.remove('pre-lock');
    if (pre) { pre.classList.add('is-leaving'); pre.setAttribute('aria-hidden', 'true'); setTimeout(function () { pre.hidden = true; }, 1000); }
    if (h) { h.tabIndex = -1; try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); } }
    window.dispatchEvent(new Event('site-entered'));
  }
  function abandon() {   // the page fell back to the static version (or the journey failed): no loader, nothing locked
    if (entered) return; entered = S.entered = true; S.how = 'static'; setInert(false); D.classList.remove('pre-lock');
  }

  function frame(t) {
    if (entered) return;
    if (!D.classList.contains('live')) return abandon();
    var dt = lastT ? Math.min(.25, (t - lastT) / 1000) : .016; lastT = t;
    // real progress
    var bw = phantom, bd = 0, allBytes = true;
    for (var i = 0; i < jobs.length; i++) { var j = jobs[i]; bw += j.w; bd += j.w * frac(j); if (!settled(j)) allBytes = false; }
    if (phantom > 0 || S.live === null) allBytes = false;
    var unit = bw / BYTES_SHARE || 1, fixed = 0, pend = 0;
    steps.hero.done = !!window.__heroReady; steps.world.done = !!window.__journeyBootDone;
    for (var k in steps) { if (steps[k].done && !S.t[k]) S.t[k] = now(); if (steps[k].done) fixed += steps[k].share; else pend += steps[k].share; }
    var real = (allBytes && pend === 0) ? 1 : Math.min(.999, (bd / unit) + fixed);
    S.real = real; S.totalBytes = bw;
    if (allBytes && !steps.fonts.done && bytesDoneAt && t - bytesDoneAt > 500) steps.fonts.done = true;   // fonts never hold up 100% once everything else is in
    if (allBytes && !bytesDoneAt) { bytesDoneAt = t; S.t.bytes = now(); }
    if (!S.t.gate && gateDone()) S.t.gate = now();
    var target = real + (allBytes && real < 1 ? pend * .5 * (1 - Math.exp(-(t - bytesDoneAt) / 2500)) : 0);
    var tau = real >= 1 ? .08 : .22;
    if (target > shown) shown += (target - shown) * (1 - Math.exp(-dt / tau));
    if (real >= 1 && shown > .996) shown = 1;
    var pct = shown >= 1 ? 100 : Math.min(99, Math.floor(shown * 100));
    if (pct !== shownPct) {
      shownPct = pct; S.pct = pct;
      var n = $('pre-n'), bar = $('pre-bar'); if (n) n.textContent = pct;
      if (bar) { bar.setAttribute('aria-valuenow', pct); bar.setAttribute('aria-valuetext', pct + ' percent'); }
    }
    var f = $('pre-fill'); if (f) f.style.transform = 'scaleX(' + shown.toFixed(4) + ')';
    // entry
    var el = now();
    if (!S.canEnter && (el > TIMEOUT || S.failed.length > 6 && el > 6000)) { S.forced = true; }
    var ready = gateDone() && steps.hero.done && steps.world.done;
    if (!S.canEnter && (ready || S.forced) && $('pre-enter')) {
      S.canEnter = true; S.t.enterBtn = el; readyAt = t;
      var pre = $('pre'), b = $('pre-enter');
      pre.classList.add('is-ready'); b.removeAttribute('aria-hidden'); b.tabIndex = 0;
      try { b.focus({ preventScroll: true }); } catch (e) {}
    }
    if (real >= 1 && !S.t.full) { S.t.full = el; fullAt = t; if (!S.failed.length) try { localStorage.setItem(FLAG, '1'); } catch (e) {} }
    if (S.canEnter) msg(real >= 1 ? 'Welcome' : S.forced && !ready ? 'Ready when you are. The rest keeps loading.' : 'Ready. The rest keeps loading in the background.');
    else msg('Loading the journey');
    if (real >= 1 && shown >= 1 && t - Math.max(fullAt, 0) > 260) return enter('auto');
    requestAnimationFrame(frame);
  }

  function ui() {
    var b = $('pre-enter'); if (b) b.addEventListener('click', function () { enter('button'); });
    // Enter or Space anywhere while the button is up (the button itself handles its own keys natively)
    addEventListener('keydown', function (e) {
      if (S.canEnter && !entered && (e.key === 'Enter' || e.key === ' ') && e.target !== b) { e.preventDefault(); enter('key'); }
    });
    setInert(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ui); else ui();
  watchSteps();
  S.t.start = now();
  init().catch(function (e) { S.failed.push('init ' + e); S.live = S.live === null ? false : S.live; });
  requestAnimationFrame(frame);
  setInterval(function () {      // a connection that has stalled for 20 s is given up on (counts as done): the bar never freezes
    jobs.forEach(function (j) { if (j.st === 1 && now() - j.last > STALL && j.abort) j.abort(); });
  }, 2000);
  window.addEventListener('journey-state', function () {});
})();
