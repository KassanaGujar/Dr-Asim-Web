/* Journey player v3: a LIVE WebGL2 compositor.
   Pre-rendered world plate (+ aux wind/depth/sky plate) scrubbed by a critically damped scroll,
   with live wind, 3D particles, optional live butterflies (window.LiveButterflies) and a
   "dimension tear" between realms instead of a crossfade.
   Data: journey.json, frames/<realm>/manifest.json, frames/<realm>/live_src/live.json.
   Architecture + budgets: PERF.md, LIVE-CONTRACT.md. No dependencies. */
(() => {
  'use strict';

  const $ = sel => document.querySelector(sel);
  /* Embed mode (the real site): the journey follows the hero in one page, so scroll positions are offset by the hero's
     length, URLs are resolved against this script (any folder / any domain), and the page loops back into the hero.
     Standalone (the lab page): everything as before. */
  const EMBED = !!window.JOURNEY_EMBED;
  const BASE = new URL('./', (document.currentScript && document.currentScript.src) || location.href).href;
  const U = p => BASE + p;
  const HERO_VH = 1.2, LOOP_VH = 0.9;
  const offY = () => EMBED ? innerHeight * HERO_VH : 0;          // doc scroll where the journey starts
  const loopPx = () => EMBED ? innerHeight * LOOP_VH : 0;        // doc scroll after the finale: the hero comes back
  const curY = () => scrollY - offY();
  const canvas = $('#stage');
  const GL = window.JourneyGL;
  const reduceMQ = matchMedia('(prefers-reduced-motion: reduce)');
  const params = new URLSearchParams(location.search);
  const DEBUG = params.has('debug');
  const FORCE_FALLBACK = params.has('webp');             // test the WebP path (no WebCodecs)
  const NO_LIVE = params.has('nolive');                  // ignore live.json / aux (plain plate)
  const TEXT_FADE = 0.045;
  const SMOOTH_S = 0.12;                                 // scroll smoothing time (critically damped)
  const PORTRAIT = innerWidth / innerHeight < 0.8;
  let resumeAt = null;                                   // set when the page reloaded itself after a rotation (see resize)
  try { const r = JSON.parse(sessionStorage.getItem('journey:resume') || 'null'); sessionStorage.removeItem('journey:resume'); if (r && Date.now() - r.t < 20000) resumeAt = Number(r.f) || 0; } catch {}
  const LOWEND = PORTRAIT || (matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 820) || params.has('phone');
  const PROXY_W = LOWEND ? 288 : 512;                    // low-res stand-ins kept for every realm

  let cfg, content, realms = [], species = null;
  let items = [], tail = null, tocOpen = false;   // items = the scenes + the text-only tail stop (Consulting / Contact) that follows the last scene
  let vh = innerHeight, lastW = innerWidth;
  let cw = 0, ch = 0, R = null;
  let variantId = null, useVideo = false, worker = null, ready = false;
  let targetY = 0, shownY = 0, scrollVel = 0, lastT = 0, t0 = performance.now();
  const snap = { pos: 0, spring: null, coast: null, touch: null, idle: 0 };
  let jumping = null, jumpTarget = null, currentIdx = -1, arrivedIdx = -1;
  let useLive = false, liveRealm = null, liveLoading = new Map();
  let startRealm = 0, frameNo = 0, lastWantSig = '', revealed = false;
  let FB = '', VQ = '', totalLen = 0, lastTotalDoc = 0, liveSet = new Set(), backend = '', lbRealm = null, OV = null, loopMode = false, wrapping = false;
  const liveLoaded = new Set();
  const inbox = [];
  const keep = { p: new Set(), a: new Set() };
  const par = { x: 0, y: 0, tx: 0, ty: 0, lastMove: -1e9 }, parOut = [0, 0];
  const stats = window.__journeyStats = { frames: 0, proxyDraws: 0, nearDraws: 0, uploads: 0, bytes: 0, mode: '', gopMs: [],
    cpu: new Float32Array(900), cpuN: 0, gpuMB: 0, tears: 0 };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const reduced = () => reduceMQ.matches;
  const pad2 = n => String(n).padStart(2, '0');
  const padN = (n, d) => String(n).padStart(d, '0');

  /* ============================== boot ============================== */
  async function boot() {
    history.scrollRestoration = 'manual';
    cfg = await (await fetch(U('journey.json'))).json();
    FB = new URL(cfg.framesBase, BASE).href;
    VQ = cfg.version ? `?v=${cfg.version}` : '';                  // bumped by tools/assemble.mjs: frames/dist are cached immutable
    const contentP = fetch(new URL(cfg.content, BASE)).then(r => r.json()).catch(() => null);
    const speciesP = fetch(`${FB}_butterflies/species.json${VQ}`).then(r => r.ok ? r.json() : null).catch(() => null);
    const manifests = await Promise.all(cfg.realms.map(r =>
      fetch(`${FB}${r.id}/manifest.json`).then(x => x.ok ? x.json() : null).catch(() => null)));
    const lives = await Promise.all(cfg.realms.map((r, i) => NO_LIVE ? null : loadLive(r, manifests[i])));
    content = await contentP; species = await speciesP;
    realms = cfg.realms.map((r, i) => ({ ...r, index: i, m: manifests[i], live: lives[i]?.json || null, liveBase: lives[i]?.base || '',
      frames: lives[i]?.json?.frames || manifests[i]?.frames || 0, holdStart: manifests[i]?.holdStart ?? 0.85,
      start: 0, len: 0, variant: null, plate: null, aux: null, theme: null, hero: null, loaded: false }));
    tail = cfg.tail ? { ...cfg.tail, id: 'tail', index: realms.length, tail: true, textSide: cfg.tail.textSide || 'left', start: 0, len: 0, vis: -1 } : null;
    items = tail ? [...realms, tail] : realms;
    buildPanels();
    fitPanels();
    buildTimeline();
    buildToc();
    if (!EMBED && realms.some(r => r.m && r.m.placeholder)) $('#badge').hidden = false;
    if (DEBUG) $('#hud').hidden = false;

    R = GL && GL.create(canvas, { phone: LOWEND, preserve: params.has('preserve') });
    if (!R) throw new Error('WebGL2 is not available');
    useVideo = !FORCE_FALLBACK && await videoSupported();
    startWorker();
    variantId = pickVariantId();
    realms.forEach(setupRealm);
    layout(true);
    resize(true);
    initButterflies();

    // initial position
    if (params.get('at')) {                 // test hook: ?at=<realm>:<0..1> or <realm>:t<0..1> (tear progress), or ?at=loop:<0..1> (the way back into the hero)
      const [who, pp = '0.95'] = params.get('at').split(':');
      const i = items.findIndex((r, k) => r.id === who || r.section === who || String(k + 1) === who);
      if (i >= 0) {
        const r = items[i], off = i > 0 ? tearPx() : 0;
        const y = r.tail ? holdY(i) : pp[0] === 't' ? r.start + off * clamp(Number(pp.slice(1)), 0, 1) : pY(i, clamp(Number(pp), 0, 1));
        scrollTo(0, y + offY());
      } else if (who === 'loop') scrollTo(0, offY() + totalLen + loopPx() * clamp(Number(pp), 0, 1));
      else if (who === 'hero') scrollTo(0, offY() * clamp(Number(pp), 0, 1));
    } else if (resumeAt != null) {
      scrollTo(0, resumeAt * lastTotalDoc);
    } else if (location.hash) {
      const i = items.findIndex(r => r.section === location.hash.slice(1));
      if (i >= 0) scrollTo(0, holdY(i) + offY());
    }
    targetY = shownY = curY();
    startRealm = locate(shownY).i;

    addEventListener('scroll', () => { targetY = curY(); }, { passive: true });
    addEventListener('resize', () => { resize(false); fitPanels(); });
    ['wheel', 'touchstart', 'keydown'].forEach(t => addEventListener(t, e => {
      if (jumping && !(e.type === 'keydown' && e.target.closest?.('.timeline'))) { jumping = null; jumpTarget = null; }   // a snap move is not interrupted by the momentum of the gesture that started it
    }, { passive: true }));
    if (EMBED) setupEmbed();
    addEventListener('pointermove', e => {
      par.tx = (e.clientX / innerWidth - 0.5) * 2; par.ty = (e.clientY / innerHeight - 0.5) * 2; par.lastMove = performance.now();
    }, { passive: true });
    addEventListener('deviceorientation', e => {
      if (e.gamma == null || performance.now() - par.lastMove < 2000) return;
      par.tx = clamp(e.gamma / 25, -1, 1); par.ty = clamp((e.beta - 45) / 25, -1, 1);
    }, { passive: true });
    $('#top-link').addEventListener('click', e => { e.preventDefault(); jumpToDoc(0, 'Top of the page'); });

    window.__preloadExpected = true;
    window.__journeyAPI = { moving: () => !!jumping || !!snap.spring || !!snap.coast, holdDoc: i => holdY(i) + offY(), loopDoc: () => offY() + totalLen, totalDoc: () => lastTotalDoc, backend: () => backend, live: () => [...liveSet], realms: () => realms.map(r => r.id), items: () => items.map(r => r.section), tocOpen: () => tocOpen };   // test hooks
    window.__journeyReady = () => revealed && (!loaderEl || loaderEl.hidden) && sceneReady(locate(shownY));
    requestAnimationFrame(loop);
    // Which backend carries which realm: LiveWorld (three.js) for every realm that has a built live realm, when the device
    // passes the tier check; the pre-rendered plates for all the others (and for everything when live is off / fails).
    const liveOK = await capable();
    if (liveOK) { liveSet = new Set(realms.filter(r => liveHas(r.id)).map(r => r.id)); prefetchLiveStart(); }
    startLoading(r => !liveSet.has(r.id), !liveOK || !liveSet.has(realms[startRealm].id));   // plates: coarse-to-fine preload; gates the reveal only when the start realm is a plate realm
    if (liveOK) {
      await embedTrigger();                           // embedded: build the GL world once the visitor starts scrolling the hero (or after a quiet 5 s)
      useLive = await tryLiveWorld();
      if (useLive) { revealed = true; setProgress(1); gateResolve(); prefetchLive(); }
      else { liveSet = new Set(); startLoading(r => true, true); }   // LiveWorld failed: plates for everything
    }
    await gate;
    hideLoader();
    window.__journeyBootDone = true;                   // the entry preloader (index.html) waits for this: world built, shaders compiled, first scene on screen
  }

  /* Pluggable background: window.LiveWorld (three.js, live3d/) when the device passes the capability
     check, else the pre-rendered plate compositor below (the low-end fallback).
     LiveWorld = { init(canvas), loadRealm(id) -> Promise, setProgress(realmId, p), camera, renderer, scene } */
  // The live module (three.js, ~0.5 MB brotli) is only fetched when this check passes. Until every realm has a built live
  // realm (live3d/realms.json) the plates carry the journey; ?live forces the live world for the realms that exist.
  let liveIndex = null;
  async function capable() {
    if (params.has('plates') || reduced() || !R) return false;          // R: WebGL2 already verified by the plate renderer
    if (navigator.deviceMemory && navigator.deviceMemory < 4) return false;
    if (PORTRAIT && !params.has('live')) return false;                  // the live realm is framed for landscape; phones in portrait use the plates
    try { liveIndex = await (await fetch(U('live3d/realms.json'), { cache: 'no-cache' })).json(); } catch { liveIndex = null; }
    if (!liveIndex || !liveIndex.realms || !realms.some(r => liveIndex.realms[r.id])) return false;   // hybrid: any built realm is enough
    if (!window.LiveWorld) { try { await import(U('live3d/live3d.js')); } catch (e) { console.warn('live3d module', e); return false; } }
    if (!window.LiveWorld) return false;
    const tier = window.LiveWorld.probe();                              // quick GPU benchmark + device hints
    stats.tier = tier.name; stats.tierMs = tier.ms;
    return tier.name !== 'none';                                         // weak GPU: plates (or the static painted frame)
  }
  const liveHas = id => !!(liveIndex && liveIndex.realms[id]);
  // idle-time preload of every other live realm (low priority, nearest first); __preloaded flips when all are in the cache
  let platesDone = false, liveDone = false;
  const markLoaded = () => { if (platesDone && liveDone) { window.__preloaded = true; stats.loadedAll = true; } };
  // the first live realm's bytes at low priority right away (the GL world itself is built later, see embedTrigger)
  const liveFirst = () => { const i = liveSet.has(realms[startRealm].id) ? startRealm : realms.findIndex(r => liveSet.has(r.id)); return realms[Math.max(0, i)].id; };
  function prefetchLiveStart() { try { Promise.resolve(window.LiveWorld.prefetch(liveFirst())).catch(() => {}); } catch {} }
  function prefetchLive() {
    const order = realms.map((_, i) => i).sort((a, b) => Math.abs(a - startRealm) - Math.abs(b - startRealm)).map(i => realms[i].id).filter(id => liveHas(id));
    const go = async () => { for (const id of order) { try { await window.LiveWorld.prefetch(id); } catch {} } liveDone = true; markLoaded(); };
    ('requestIdleCallback' in window) ? requestIdleCallback(go, { timeout: 1500 }) : setTimeout(go, 300);
  }
  async function tryLiveWorld() {
    try {
      const c = $('#world');
      c.hidden = false;
      await window.LiveWorld.init(c);
      const id = liveFirst();
      await Promise.race([window.LiveWorld.loadRealm(id), new Promise((_, j) => setTimeout(() => j(new Error('timeout')), 60000))]);
      liveLoaded.add(id); liveLoading.set(id, Promise.resolve());
      if (window.LiveWorld.hooks && window.LiveWorld.hooks.afterScene) window.LiveWorld.hooks.afterScene.push(liveButterflies);
      document.body.classList.add('is-live');
      return true;
    } catch (e) { console.warn('LiveWorld unavailable, using plates:', e); $('#world').hidden = true; return false; }
  }
  const ensureLive = id => {
    if (!liveLoading.has(id)) liveLoading.set(id, Promise.resolve(window.LiveWorld.loadRealm(id)).then(() => { liveLoaded.add(id); }).catch(e => console.warn('loadRealm', id, e)));
    return liveLoading.get(id);
  };
  // embedded: wait until the visitor has started to scroll the hero (or 5 s of quiet after the painting is up)
  function embedTrigger() {
    if (!EMBED || (window.SitePre && window.SitePre.active())) return Promise.resolve();   // behind the entry preloader: build the world now, so the visitor enters a finished scene
    return new Promise(res => {
      const go = () => { removeEventListener('scroll', chk); res(); };
      const chk = () => { if (scrollY > innerHeight * 0.06) go(); };
      addEventListener('scroll', chk, { passive: true }); chk();
      setTimeout(go, 5000);
    });
  }
  const isLive = r => useLive && liveSet.has(r.id);
  const liveReady = r => liveLoaded.has(r.id);
  // Live background for a live realm: scroll position -> setProgress; the next live realm is prefetched.
  function renderLiveRealm(r, p) {
    const W = window.LiveWorld, nx = realms[r.index + 1];
    ensureLive(r.id);
    if (nx && liveSet.has(nx.id) && p > 0.55) ensureLive(nx.id);
    W.setProgress(r.id, p);
  }
  // which canvas is on screen: the GL world (live realms) or the plate compositor; the live loop sleeps while hidden (when it can)
  function setBackend(k) {
    if (backend === k) return;
    backend = k;
    $('#world').style.visibility = k === 'live' ? 'visible' : 'hidden';
    canvas.style.visibility = k === 'live' ? 'hidden' : 'visible';
    const W = window.LiveWorld; if (W && W.pause) { try { W.pause(k !== 'live'); } catch {} }
  }
  let flashO = '';
  const setFlash = f => { const fo = f.toFixed(3); if (fo !== flashO) { flashO = fo; $('#flash').style.opacity = fo; } };
  // live realms draw their butterflies inside the world's own frame (so they never lag the camera)
  const _bfT = { t: 0 };
  function liveButterflies(renderer, camera, world) {
    if (backend !== 'live' || !OV) return;
    const cur = world.current && world.current.id;
    const r = realms.find(x => x.id === cur) || realms.find(x => liveSet.has(x.id));
    if (!r || !r.live) return bfClear();
    const now = performance.now(), dt = _bfT.t ? Math.min(0.1, (now - _bfT.t) / 1000) : 0.016; _bfT.t = now;
    camera.updateMatrixWorld();
    bfDraw(r, world.progress * (r.frames - 1), camera.matrixWorldInverse.elements, camera.projectionMatrix.elements, (now - t0) / 1000, dt);
  }

  async function loadLive(r, m) {
    const rel = m && m.live ? m.live : 'live_src/live.json';
    const url = `${FB}${r.id}/${rel}`;
    try {
      const res = await fetch(url + VQ);
      if (!res.ok) return null;
      const json = await res.json();
      return { json, base: url.slice(0, url.lastIndexOf('/') + 1) };
    } catch { return null; }
  }

  async function videoSupported() {
    if (!('VideoDecoder' in self) || !('EncodedVideoChunk' in self)) return false;
    const v = realms.find(r => r.m)?.m.variants?.[0]?.video;
    if (!v) return false;
    try { return !!(await VideoDecoder.isConfigSupported({ codec: v.codec, codedWidth: 1280, codedHeight: 720 })).supported; }
    catch { return false; }
  }

  function pickVariantId() {
    const any = realms.find(r => r.m)?.m;
    const p = any?.variants?.find(v => v.portrait);
    return PORTRAIT && p ? p.id : (any?.variants?.find(v => !v.portrait)?.id ?? 'd');
  }

  function startWorker() {
    worker = new Worker(U('decoder.worker.js'));
    worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'frame') inbox.push(m);
      else if (m.type === 'gop') { stats.gopMs.push(+m.ms.toFixed(1)); if (stats.gopMs.length > 200) stats.gopMs.shift(); }
      else if (m.type === 'error') {
        console.warn('decoder:', m.message);
        if (useVideo && !params.has('webp')) { const u = new URL(location.href); u.searchParams.set('webp', '1'); location.replace(u); }
      }
    };
  }

  /* ============================== realm sources ============================== */
  // Each channel (plate / aux) is a "sequence" of n entries spread linearly over the realm's frames.
  function setupRealm(r) {
    const m = r.m;
    if (!m) return;
    const v = m.variants.find(x => x.id === variantId) || m.variants[0];
    r.variant = v;
    const base = `${FB}${r.id}/`;
    const files = (r.live && r.live.files) || {};
    const landscape = !v.portrait;
    const seqFiles = (f, dirBase) => ({ kind: 'webp', n: f.count, w: f.width || v.width, h: f.height || v.height, ext: f.ext || 'webp',
      est: f.bytes ? f.bytes / f.count : 60000,
      url: k => `${dirBase}${f.dir}${f.prefix || ''}${padN(k + 1, f.digits || 4)}.${f.ext || 'webp'}${VQ}` });
    const fr = r.frames || m.frames;
    r.frames = fr;
    let plate;
    const pf = landscape ? files.plate : files.plate_p;
    if (pf) plate = seqFiles(pf, r.liveBase);
    else if (useVideo && v.video) plate = { kind: 'vp9', n: m.frames, w: v.width, h: v.height, url: base + v.video.file + VQ, bytes: v.video.bytes, codec: v.video.codec };
    else plate = seqFiles({ ...v.fallback, width: v.width, height: v.height }, base);
    plate.ch = 'p';
    const af = landscape ? files.aux : files.aux_p;
    const aux = af && !NO_LIVE ? seqFiles(af, r.liveBase) : null;
    if (aux) aux.ch = 'a';
    for (const q of [plate, aux]) {
      if (!q) continue;
      q.have = new Uint8Array(q.n);
      const per = Math.max(1, Math.round((LOWEND ? 8 : 4) * (q.n - 1) / Math.max(1, fr - 1)));   // proxy stride in entries
      q.stride = per;
      q.pw = q.ch === 'p' ? PROXY_W : 256; q.ph = Math.round(q.pw * q.h / q.w);
    }
    r.plate = plate; r.aux = aux;
    if (r.live) {
      r.theme = R.themeFor(r.live.theme?.motes, r.live);
      const hero = (r.live.butterflies || []).find(b => b.role === 'hero') || (r.live.butterflies || [])[0];
      r.hero = hero && hero.pos && hero.pos.length ? hero : null;
    }
  }

  // Butterflies are drawn on their own transparent canvas (#bf) above whichever backend is showing, so one GL context and one
  // species cache serve both the plates and the live world. API: LiveButterflies.init / setRealm / update / draw.
  function initButterflies() {
    const LB = window.LiveButterflies, c = $('#bf');
    if (!LB || !LB.init || !c || OV) return;
    try {
      const gl = c.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false, powerPreference: 'high-performance' });
      if (!gl) return;
      LB.init(gl, { phone: LOWEND, dpr: devicePixelRatio || 1, webgl2: true, baseUrl: `${FB}_butterflies/` });
      OV = { c, gl, dirty: false, warned: false };
      sizeOverlay();
    } catch (e) { console.warn('LiveButterflies.init failed:', e); OV = null; }
  }
  function sizeOverlay() {
    if (!OV) return;
    const s = Math.min(devicePixelRatio || 1, LOWEND ? 1.25 : 1.5), w = Math.round(innerWidth * s), h = Math.round(innerHeight * s);
    if (OV.c.width !== w || OV.c.height !== h) { OV.c.width = w; OV.c.height = h; }
  }
  function bfClear() {
    if (!OV || !OV.dirty) return;
    const gl = OV.gl; gl.viewport(0, 0, OV.c.width, OV.c.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); OV.dirty = false;
  }
  function bfDraw(r, fpos, view, proj, time, dt) {
    const LB = window.LiveButterflies;
    if (!OV || !LB || params.has('nobf') || !r.live) return bfClear();
    try {
      if (lbRealm !== r.index) { lbRealm = r.index; LB.setRealm && LB.setRealm(r.id, r.live, species || {}); }
      LB.update && LB.update(fpos, time, dt, null);
      const gl = OV.gl, w = OV.c.width, h = OV.c.height;
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      LB.draw && LB.draw(view, proj, null, [0, 0, w, h]);
      OV.dirty = true;
    } catch (e) { if (!OV.warned) { OV.warned = true; console.warn('LiveButterflies failed:', e); } }
  }

  /* ============================== loading (coarse to fine) ============================== */
  let gateResolve; const gate = new Promise(res => { gateResolve = res; });
  function startLoading(want = () => true, gateReveal = true) {
    const jobs = [];
    const order = [startRealm, ...realms.map((_, i) => i).filter(i => i !== startRealm)].filter(i => want(realms[i]));
    if (!order.length) { platesDone = true; markLoaded(); return; }
    const rank = new Map(order.map((ri, k) => [ri, k]));
    for (const ri of order) {
      const r = realms[ri];
      if (!r.m) continue;
      for (const q of [r.plate, r.aux]) {
        if (!q) continue;
        if (q.kind === 'vp9') { jobs.push({ r, q, e: -1, level: 0, bytes: q.bytes || 3e6 }); continue; }
        for (let e = 0; e < q.n; e++) {
          const lv = e % 8 === 0 || e === q.n - 1 ? 0 : e % 4 === 0 ? 1 : e % 2 === 0 ? 2 : 3;
          jobs.push({ r, q, e, level: lv, bytes: q.est || 60000 });
        }
      }
    }
    // the first realm's coarse levels first (that is the loader), then level by level over every realm
    const grp = j => (j.r.index === startRealm && j.level <= 1) ? 0 : 1 + j.level;
    jobs.sort((a, b) => grp(a) - grp(b) || rank.get(a.r.index) - rank.get(b.r.index) || (a.q.ch === b.q.ch ? 0 : a.q.ch === 'p' ? -1 : 1) || a.e - b.e);
    const gateJobs = jobs.filter(j => grp(j) === 0);
    const gateBytes = gateJobs.reduce((s, j) => s + j.bytes, 0) || 1;
    let gateDone = 0, next = 0, running = 0;
    // the first realm's coarse set gets the whole pipe first; big one-unit VP9 files go two at a time, nearest realm first,
    // so each realm becomes usable as early as possible instead of all of them finishing at the very end
    const gateLeft = () => gateJobs.some(g => !g.done);
    const pump = () => {
      while (next < jobs.length) {
        const j = jobs[next];
        if (grp(j) !== 0 && running > 0 && gateLeft()) break;
        if (running >= (j.q.kind === 'vp9' ? 2 : 6)) break;
        next++;
        running++;
        runJob(j, n => { if (grp(j) === 0) { gateDone += n; setProgress(Math.min(0.9, gateDone / gateBytes * 0.9)); } })
          .catch(err => console.warn('load failed:', err.message))
          .finally(() => { running--; pump(); });
      }
      if (next >= jobs.length && running === 0) { platesDone = true; markLoaded(); }
    };
    pump();
    // reveal when the first realm is decodable and its first frames are on the GPU (only when the plates carry the start realm)
    if (!gateReveal) return;
    const t = performance.now();
    (function poll() {
      const r0 = realms[startRealm];
      const done = gateJobs.every(j => j.done);
      const fp = r0.plate && framesReadyAt(shownY);
      if ((done && fp) || performance.now() - t > 12000) { setProgress(1); revealed = true; gateResolve(); }
      else setTimeout(poll, 50);
    })();
  }

  async function runJob(j, onBytes) {
    const { r, q } = j;
    if (q.kind === 'vp9') {
      const buf = await fetchBytes(q.url, n => { stats.bytes += n; onBytes(n); });
      worker.postMessage({ type: 'ivf', r: r.index, ch: q.ch, buffer: buf, codec: q.codec, width: q.w, height: q.h }, [buf]);
      q.have.fill(1);
      stats.mode = 'vp9';
    } else {
      const buf = await fetchBytes(q.url(j.e), n => { stats.bytes += n; onBytes(n); });
      worker.postMessage({ type: 'blob', r: r.index, ch: q.ch, i: j.e, buffer: buf, mime: 'image/' + q.ext }, [buf]);
      q.have[j.e] = 1;
      if (q.ch === 'p') stats.mode = stats.mode || 'webp';
    }
    j.done = true;
    r.loaded = true;
    scheduleBg();
  }

  async function fetchBytes(url, onChunk) {
    const pre = window.SitePre && window.SitePre.take(url);           // the entry preloader already streamed (or is streaming) this file: same download, handed over
    if (pre) { const b = await pre; if (b) { onChunk(b.byteLength); return b; } }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    if (!res.body) { const b = await res.arrayBuffer(); onChunk(b.byteLength); return b; }
    const reader = res.body.getReader();
    const parts = []; let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); n += value.length; onChunk(value.length);
    }
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out.buffer;
  }

  // Low-res proxies for every realm, coarse (every 8th) first, then every 4th: replaced as data arrives.
  let bgTimer = 0;
  function scheduleBg() { if (!bgTimer) bgTimer = setTimeout(() => { bgTimer = 0; sendBg(); }, 60); }
  function sendBg() {
    const order = [startRealm, ...realms.map((_, i) => i).filter(i => i !== startRealm)];
    const items = [], seen = new Set();
    for (const pass of (LOWEND ? [1] : [2, 1])) {
      for (const ri of order) {
        const r = realms[ri];
        for (const q of [r.plate, r.aux]) {
          if (!q) continue;
          const st = q.stride * (pass === 2 ? 2 : 1);
          for (let e = 0; e < q.n; e++) {
            if (!(e % st === 0 || e === q.n - 1)) continue;
            const key = ri * 1000 + e + (q.ch === 'a' ? 1e6 : 0);
            if (seen.has(key) || !q.have[e]) continue;
            seen.add(key);
            const pool = q.ch === 'p' ? R.pools.plateP : R.pools.auxP;
            if (pool.has(ri * 1000 + e) || inboxHas(q.ch, ri, e, 'proxy')) continue;
            items.push({ r: ri, ch: q.ch, i: e, w: q.pw, h: q.ph });
          }
        }
      }
    }
    worker.postMessage({ type: 'bgset', items });
  }
  const inboxHas = (ch, ri, e, tier) => inbox.some(m => m.ch === ch && m.r === ri && m.i === e && m.tier === tier);

  const loaderEl = $('#loader');
  function setProgress(f) {
    if (!loaderEl) return;
    const pct = Math.min(100, Math.round(f * 100));
    $('#loader-pct').textContent = `${pct}`;
    loaderEl.style.setProperty('--p', f.toFixed(3));
    loaderEl.setAttribute('aria-valuenow', String(pct));
  }

  function hideLoader() {
    setProgress(1);
    document.body.classList.remove('is-loading');
    if (!loaderEl) return;
    loaderEl.classList.add('is-done');
    setTimeout(() => { loaderEl.hidden = true; }, reduced() ? 0 : 900);
  }

  /* ============================== layout ============================== */
  function resize(force) {
    const w = innerWidth, h = innerHeight;
    if (force || w !== lastW || Math.abs(h - vh) > 160) { vh = h; lastW = w; layout(false); }
    const v = realms.find(r => r.plate)?.plate;
    const dpr = devicePixelRatio || 1;
    const cap = v ? 1.25 * Math.max(v.w / w, v.h / h) : 2;
    const s = clamp(Math.min(dpr, cap), 1, LOWEND ? 1.75 : 2);
    cw = Math.round(w * s); ch = Math.round(h * s);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    R.resize(cw, ch);
    sizeOverlay();
    if (revealed && (innerWidth / innerHeight < 0.8) !== PORTRAIT) {    // other plate variant: reload, but keep the place and skip the preloader
      try { sessionStorage.setItem('journey:resume', JSON.stringify({ f: lastTotalDoc > 0 ? scrollY / lastTotalDoc : 0, t: Date.now() })); } catch {}
      location.reload();
    }
  }

  function tearPx() { return cfg.transitionVh * vh / 100; }

  function layout(first) {
    const y0 = scrollY, frac = lastTotalDoc > 0 ? y0 / lastTotalDoc : 0;
    let acc = 0;
    for (const r of realms) { r.start = acc; r.len = r.lengthVh * vh / 100; acc += r.len; }
    if (tail) { tail.start = acc; tail.len = tail.lengthVh * vh / 100; acc += tail.len; }     // the tail: the last scene stays frozen on its final frame while the text stop scrolls through
    totalLen = acc;
    lastTotalDoc = offY() + acc + loopPx();                 // the largest scrollY
    $('#spacer').style.height = `${lastTotalDoc + innerHeight}px`;
    if (!first && y0 > 0) scrollTo(0, frac * lastTotalDoc);
  }

  // scroll position of progress p (0..1) of realm i's own frame range (after its tear)
  function pY(i, p) { const r = realms[i], off = i > 0 ? tearPx() : 0; return r.start + off + (r.len - off) * p; }
  const TAIL_HOLD = 0.72;    // the tail stop's rest position, as a fraction of its length
  function holdY(i) { const r = items[i]; return r.tail ? r.start + r.len * TAIL_HOLD : pY(i, Math.min(0.96, r.holdStart + TEXT_FADE + 0.04)); }

  function locate(y) {
    let i = realms.length - 1;
    for (let k = 0; k < realms.length; k++) if (y < realms[k].start + realms[k].len) { i = k; break; }
    const r = realms[i], off = i > 0 ? tearPx() : 0, into = y - r.start;
    if (i > 0 && into < off) return { i, tear: true, u: clamp(into / off, 0, 1), p: 0 };
    return { i, tear: false, u: 0, p: clamp((into - off) / Math.max(1, r.len - off), 0, 1) };
  }

  /* ============================== frame residency ============================== */
  const key = (ri, e) => ri * 1000 + e;
  const entryOf = (r, q, fpos) => r.frames > 1 ? fpos * (q.n - 1) / (r.frames - 1) : 0;

  function lookup(poolF, poolP, ri, e, n) {
    let t = poolF.get(key(ri, e));
    if (t) return t;
    t = poolP.get(key(ri, e));
    if (t) { stats.proxyDraws++; return t; }
    for (let d = 1; d < n; d++) {
      for (const s of [e - d, e + d]) {
        if (s < 0 || s >= n) continue;
        t = poolP.get(key(ri, s)) || poolF.get(key(ri, s));
        if (t) { stats.nearDraws++; return t; }
      }
    }
    return null;
  }

  function framesReadyAt(y) {
    const st = locate(y), r = realms[st.i];
    if (!r.plate) return false;
    const ok = (rr, p) => {
      const e = Math.round(entryOf(rr, rr.plate, p * (rr.frames - 1)));
      return R.pools.plate.has(key(rr.index, clamp(e, 0, rr.plate.n - 1)));
    };
    return st.tear ? ok(realms[st.i - 1], 1) && ok(r, 0) : ok(r, st.p);
  }

  // Which full-res entries should live on the GPU, in priority order; ask the worker for the missing ones.
  function wantFrames(st) {
    const listP = [], listA = [];
    const add = (r, q, list, e) => { if (q && e >= 0 && e < q.n) list.push(key(r.index, e)); };
    const addBoth = (r, e) => {                       // plate entry e + the aux entry that goes with it
      add(r, r.plate, listP, e);
      if (r.aux) add(r, r.aux, listA, Math.round(e * (r.aux.n - 1) / Math.max(1, r.plate.n - 1)));
    };
    const win = (r, fpos, dir, ahead, behind) => {
      if (!r.plate || isLive(r)) return;
      const sc = (r.plate.n - 1) / Math.max(1, r.frames - 1);
      const e = entryOf(r, r.plate, fpos), b = Math.floor(e);
      addBoth(r, b); addBoth(r, b + 1);
      const A = Math.max(3, Math.round(ahead * sc)), B = Math.max(2, Math.round(behind * sc));
      for (let d = 1; d <= Math.max(A, B); d++) { if (d <= A) addBoth(r, b + 1 + d * dir); if (d <= B) addBoth(r, b - d * dir); }
    };
    const dir = scrollVel < -4 ? -1 : 1;
    const r = realms[st.i];
    if (st.tear) {
      const a = realms[st.i - 1];
      win(a, a.frames - 1, -1, 2, 3); win(r, 0, 1, 8, 1);
    } else {
      win(r, st.p * (r.frames - 1), dir, 14, 4);
      const nx = realms[st.i + 1], pv = realms[st.i - 1];
      if (nx && st.p > 0.7) win(nx, 0, 1, 6, 0);
      if (pv && st.p < 0.1) win(pv, pv.frames - 1, -1, 2, 3);
    }
    if (jumpTarget != null && realms[jumpTarget] && jumpTarget !== st.i) { const t = realms[jumpTarget]; win(t, 0.93 * (t.frames - 1), 1, 3, 3); }
    const cap = [R.pools.plate.max, R.pools.aux.max];
    const uniq = (l, c) => [...new Set(l)].slice(0, c);
    const lp = uniq(listP, cap[0]), la = uniq(listA, cap[1]);
    keep.p = new Set(lp); keep.a = new Set(la);
    const items = [];
    const need = (ch, k, pool, q) => {
      const ri = Math.floor(k / 1000), e = k % 1000;
      if (pool.has(k) || !realms[ri][q].have[e] || inboxHas(ch, ri, e, 'full')) return;
      items.push({ r: ri, ch, i: e, w: 0, h: 0 });
    };
    const n = Math.max(lp.length, la.length);
    for (let i = 0; i < n; i++) { if (lp[i] != null) need('p', lp[i], R.pools.plate, 'plate'); if (la[i] != null) need('a', la[i], R.pools.aux, 'aux'); }
    const sig = items.map(x => `${x.r}${x.ch}${x.i}`).join(',');
    if (sig !== lastWantSig) { lastWantSig = sig; worker.postMessage({ type: 'want', items }); }
  }

  // Upload decoded bitmaps to GPU textures, limited per frame so a burst never costs a dropped frame.
  function uploadInbox(budgetMs, maxFull) {
    const t0 = performance.now(); let nFull = 0, nAll = 0;
    const P = R.pools;
    while (inbox.length) {
      const m = inbox.shift();
      const k = key(m.r, m.i), full = m.tier === 'full';
      const pool = m.ch === 'p' ? (full ? P.plate : P.plateP) : (full ? P.aux : P.auxP);
      if (full && !(m.ch === 'p' ? keep.p : keep.a).has(k)) { m.bmp.close(); continue; }       // stale
      const u0 = performance.now();
      pool.put(k, m.bmp, full ? (m.ch === 'p' ? keep.p : keep.a) : null);
      const ud = performance.now() - u0; DEBUG && (stats.up = stats.up || []).push([m.ch, m.tier, m.bmp.width, +ud.toFixed(1)]);
      m.bmp.close();
      stats.uploads++;
      if (full && ++nFull >= maxFull) break;
      if (performance.now() - t0 > budgetMs || (revealed && ++nAll >= 2)) break;
    }
  }

  /* ============================== scene assembly ============================== */
  function framing(r, p) {
    const v = r.variant || {}, m = r.m || {};
    const a = v.anchor || m.anchor || [0.5, 0.5], h = v.holdAnchor || m.holdAnchor || a;
    const t = smooth(r.holdStart - 0.12, Math.min(1, r.holdStart + 0.05), p);
    const portrait = cw / ch < 0.9 && !v.portrait;      // landscape plate on a portrait screen: zoom a little, lift the hero
    return { ax: lerp(a[0], h[0], t), ay: lerp(a[1], h[1], t),
      zoom: portrait ? 1 + 0.35 * t : 1, sy: portrait ? lerp(0.5, 0.27, t) : (v.portrait ? lerp(0.5, 0.36, t) : 0.5) };
  }

  function coverRect(iw, ih, f, out) {
    const s = Math.max(cw / iw, ch / ih) * f.zoom;
    const w = iw * s, h = ih * s;
    out[0] = clamp(cw / 2 - f.ax * w, cw - w, 0); out[1] = clamp(ch * f.sy - f.ay * h, ch - h, 0); out[2] = w; out[3] = h;
    return out;
  }

  const mkScene = () => ({ A: null, B: null, mix: 0, aux: null, rect: [0, 0, 1, 1], time: 0, wind: 1, sway: 1, par: [0, 0], asp: 1.78,
    view: new Float32Array(16), proj: new Float32Array(16), camPos: [0, 0, 0], focal: 1000, theme: null, split: 6, lb: false,
    toScreen: false, pIntensity: 1, cam: { pos: [0, 0, 0], quat: [0, 0, 0, 1], fovV: 45, fovVRad: 0.785, aspect: 1.78, near: 0.05, far: 400 },
    hero: [0, 0, 0], heroSS: [0.5, 0.5] });
  const scenes = [mkScene(), mkScene()];
  const _q = [0, 0, 0, 1];

  function cameraAt(live, fpos, cam) {
    const c = live.camera, n = live.frames;
    const f = clamp(fpos, 0, n - 1), i = Math.min(n - 2, Math.floor(f)), t = n > 1 ? f - Math.max(0, i) : 0, j = Math.min(n - 1, i + 1);
    const a = Math.max(0, i);
    for (let k = 0; k < 3; k++) cam.pos[k] = lerp(c.pos[a][k], c.pos[j][k], t);
    GL.slerp(c.quat[a], c.quat[j], t, cam.quat);
    cam.fovV = lerp(c.fov_v[a], c.fov_v[j], t);
    cam.fovVRad = cam.fovV * Math.PI / 180;
    cam.near = c.near || 0.05; cam.far = c.far || 400;
    return cam;
  }

  function heroAt(r, fpos, out) {
    const h = r.hero; if (!h) return null;
    const n = h.pos.length, f = clamp(fpos, 0, n - 1), i = Math.min(n - 2, Math.floor(f)), t = n > 1 ? f - Math.max(0, i) : 0, a = Math.max(0, i), j = Math.min(n - 1, i + 1);
    for (let k = 0; k < 3; k++) out[k] = lerp(h.pos[a][k], h.pos[j][k], t);
    return out;
  }

  function buildScene(S, ri, p, time, wantLB) {
    const r = realms[ri], pl = r.plate;
    S.theme = null; S.lb = false; S.A = S.B = S.aux = null; S.mix = 0;
    if (!pl) return S;
    const fpos = p * (r.frames - 1);
    const e = entryOf(r, pl, fpos);
    const k0 = clamp(Math.floor(e), 0, pl.n - 1), k1 = Math.min(pl.n - 1, k0 + 1);
    S.A = lookup(R.pools.plate, R.pools.plateP, ri, k0, pl.n);
    S.B = k1 !== k0 ? lookup(R.pools.plate, R.pools.plateP, ri, k1, pl.n) : null;
    S.mix = k1 !== k0 ? e - k0 : 0;
    if (!S.A) { S.A = S.B; S.B = null; S.mix = 0; }
    if (r.aux) {
      const ea = clamp(Math.round(fpos * (r.aux.n - 1) / Math.max(1, r.frames - 1)), 0, r.aux.n - 1);
      S.aux = lookup(R.pools.aux, R.pools.auxP, ri, ea, r.aux.n);
    }
    coverRect(pl.w, pl.h, framing(r, p), S.rect);
    S.asp = pl.w / pl.h;
    S.time = time; S.sway = reduced() ? 0 : 1; S.wind = r.live?.theme?.wind ?? 1;
    S.par[0] = parOut[0]; S.par[1] = parOut[1];
    if (r.live && r.live.camera) {
      const cam = cameraAt(r.live, fpos, S.cam);
      cam.aspect = S.rect[2] / S.rect[3];
      GL.viewMatrix(cam.pos, cam.quat, S.view);
      GL.projMatrix(cam.fovV, S.rect, cw, ch, cam.near, cam.far, S.proj);
      S.camPos = cam.pos;
      S.focal = 0.5 * S.rect[3] / Math.tan(cam.fovVRad / 2);
      S.theme = r.theme;
      const hp = heroAt(r, fpos, S.hero);
      S.split = hp ? Math.hypot(hp[0] - cam.pos[0], hp[1] - cam.pos[1], hp[2] - cam.pos[2]) : 6;
      S.lb = !!wantLB;
    }
    return S;
  }

  // Hero position on screen (gl-style 0..1, origin bottom-left) for the tear centre, at realm r's last frame.
  function heroScreen(r, S, out) {
    const p = r.live && heroAt(r, r.frames - 1, S.hero);
    if (p && r.live.camera) {
      const cam = cameraAt(r.live, r.frames - 1, S.cam);
      GL.viewMatrix(cam.pos, cam.quat, S.view);
      GL.projMatrix(cam.fovV, S.rect, cw, ch, cam.near, cam.far, S.proj);
      const v = S.view, P = S.proj, x = p[0], y = p[1], z = p[2];
      const vx = v[0] * x + v[4] * y + v[8] * z + v[12], vy = v[1] * x + v[5] * y + v[9] * z + v[13], vz = v[2] * x + v[6] * y + v[10] * z + v[14];
      const cx = P[0] * vx + P[4] * vy + P[8] * vz + P[12], cy = P[1] * vx + P[5] * vy + P[9] * vz + P[13], cwv = P[3] * vx + P[7] * vy + P[11] * vz + P[15];
      if (cwv > 0.01) { out[0] = clamp(cx / cwv * 0.5 + 0.5, 0.05, 0.95); out[1] = clamp(cy / cwv * 0.5 + 0.5, 0.05, 0.95); return out; }
    }
    const f = framing(r, 1);                                       // fallback: the hold anchor of the plate
    const px = S.rect[0] + f.ax * S.rect[2], py = S.rect[1] + f.ay * S.rect[3];
    out[0] = px / cw; out[1] = 1 - py / ch;
    return out;
  }

  // a realm's picture is ready: live (GL world built) or plates (frame on the GPU)
  function sceneReady(st) {
    const rd = (r, p) => isLive(r) ? liveReady(r)
      : !!(r.plate && R.pools.plate.has(key(r.index, clamp(Math.round(entryOf(r, r.plate, p * (r.frames - 1))), 0, r.plate.n - 1))));
    return st.tear ? rd(realms[st.i - 1], 1) && rd(realms[st.i], 0) : rd(realms[st.i], st.p);
  }

  const heroSS = [0.5, 0.5], tearLight = [1, 0.9, 0.7];
  function plateOne(ri, p, time, dt, tt) {
    const r = realms[ri];
    setBackend('plate');
    const S = buildScene(scenes[0], ri, p, tt, false);
    S.toScreen = true;
    R.renderScene(S, 0);
    bfDraw(r, p * (r.frames - 1), S.view, S.proj, time, dt);
  }
  function render(st, time, dt) {
    const tt = reduced() ? 0 : time;
    R.pools.plate.tick = R.pools.plateP.tick = R.pools.aux.tick = R.pools.auxP.tick = frameNo;
    if (st.tear) {
      const ia = st.i - 1, ib = st.i, ra = realms[ia], rb = realms[ib];
      const la = isLive(ra), lb = isLive(rb);
      if (!la && !lb) {                                  // plate -> plate: the dimension tear
        const SA = buildScene(scenes[0], ia, 1, tt, false), SB = buildScene(scenes[1], ib, 0, tt, false);
        SA.toScreen = SB.toScreen = false;
        setBackend('plate'); setFlash(0);
        R.ensureColor(0); R.ensureColor(1);
        R.renderScene(SA, 0); R.renderScene(SB, 1);
        heroScreen(ra, SA, heroSS);
        const ta = ra.theme?.colB || [1, 0.9, 0.7];
        tearLight[0] = lerp(ta[0], 1, 0.45); tearLight[1] = lerp(ta[1], 0.93, 0.45); tearLight[2] = lerp(ta[2], 0.8, 0.45);
        R.tear({ cx: heroSS[0], cy: heroSS[1], u: st.u, time, reduced: reduced(), light: tearLight });
        const first = st.u < 0.5, r = first ? ra : rb, S = first ? SA : SB;
        bfDraw(r, first ? r.frames - 1 : 0, S.view, S.proj, time, dt);
        stats.tears++;
      } else {                                           // one side is the live world: swap the backends under a light burst
        const first = st.u < 0.5, r = first ? ra : rb, p = first ? 1 : 0;
        setFlash(Math.pow(Math.sin(Math.PI * st.u), 2));
        if (isLive(r)) { setBackend('live'); renderLiveRealm(r, p); } else plateOne(r.index, p, time, dt, tt);
        stats.tears++;
      }
    } else {
      const r = realms[st.i];
      setFlash(0);
      if (isLive(r)) { setBackend('live'); renderLiveRealm(r, st.p); } else plateOne(st.i, st.p, time, dt, tt);
    }
  }

  /* ============================== text panels ============================== */
  function sentences(text, n) {
    const parts = text.match(/[^.!?]+[.!?]+["”’)]*\s*/g) || [text];
    return parts.slice(0, n).join('').trim();
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  const withUrl = (a, f) => (a || []).filter(f);
  function sectionText(id) {
    const s = content?.sections?.find(x => x.id === ({ stem: 'presentations', contact: 'consulting' }[id] || id));
    const person = content?.person;
    if (!s) return { title: id, body: 'Section text could not be loaded.' };
    const titles = a => (a || []).map(x => ({ text: x.title }));
    switch (id) {
      case 'home': return { eyebrow: person ? `${person.name}, ${person.title}` : null, title: s.hero.headline, body: sentences(s.hero.paragraphs[0], 3) };
      case 'teaching': return { title: s.title, body: s.intro, list: titles(s.blocks) };
      case 'research': return { title: s.title, body: sentences(s.intro, 2), list: titles(s.blocks) };
      case 'stem': return { title: s.title, body: s.intro, list: titles(s.featured_topics) };       // topic descriptions are empty: titles only
      case 'contact': return { title: items[items.length - 1].label, body: s.intro, list: titles(s.services), contact: true };
      case 'awards': return { title: s.title, body: s.intro,
        list: (s.groups?.[0]?.items || []).slice(0, 2).map(it => ({ text: it.name, meta: [it.org, it.year].filter(Boolean).join(' · ') })) };
      case 'leadership': return { title: s.title, body: sentences(s.intro, 2), links: withUrl(person?.profiles, l => l.url) };
      default: return { title: s.title, body: s.intro };
    }
  }

  function buildPanels() {
    const host = $('#panels');
    items.forEach((r, i) => {
      const t = sectionText(r.section);
      const sec = el('section', 'panel');
      sec.id = r.section;
      sec.dataset.side = r.textSide || 'left';
      sec.setAttribute('aria-labelledby', `h-${r.section}`);
      const k = el('p', 'panel__kicker');
      k.append(el('span', 'num', pad2(i + 1)), el('span', 'rule'), el('span', null, r.label));
      sec.append(k);
      if (t.eyebrow) sec.append(el('p', 'panel__eyebrow', t.eyebrow));
      const h = el('h2', 'panel__title', t.title);
      h.id = `h-${r.section}`;
      sec.append(h, el('p', 'panel__body', t.body));
      if (t.list?.length) {
        const ul = el('ul', 'panel__list');
        t.list.forEach(it => { const li = el('li', null, it.text); if (it.meta) li.append(el('small', null, it.meta)); ul.append(li); });
        sec.append(ul);
      }
      const acts = el('div', 'panel__actions');
      if (t.contact && cfg.contact && cfg.contact.email) {
        const a = el('a', 'btn btn--solid', cfg.contact.label || 'Email'); a.href = `mailto:${cfg.contact.email}`; acts.append(a);
        sec.append(el('p', 'panel__mail', cfg.contact.email));
      }
      if (document.getElementById('doc-' + r.section)) {
        const b = el('button', 'btn', 'Read more'); b.type = 'button'; b.setAttribute('aria-haspopup', 'dialog');
        b.addEventListener('click', () => openSheet(r.section, r.label));
        acts.append(b);
      }
      if (acts.children.length) sec.append(acts);
      if (t.links?.length) {
        const ul = el('ul', 'panel__links');
        t.links.forEach(l => { const li = el('li'); const a = el('a', null, l.text); a.href = l.url; a.rel = 'noopener'; a.target = '_blank'; li.append(a); ul.append(li); });
        sec.append(ul);
      }
      if (EMBED && i === items.length - 1) {
        const re = el('a', 'panel__again', 'Back to the start'); re.href = '#restart'; sec.append(re);
      }
      sec.addEventListener('focusin', () => { if (textVis(i, shownY) < 0.5) jumpTo(i, null, true); });
      host.append(sec);
      r.panel = sec;
      r.vis = -1;
    });
  }

  /* Keep every panel (and its Read more button) clear of the timeline bar and the top marks: a panel too tall for the screen
     drops list items, then the list, then shrinks its type (classes in journey.css). The full text is always in the sheet. */
  function fitPanels() {
    const cs = getComputedStyle(document.documentElement);
    const bar = parseFloat(cs.getPropertyValue('--bar-h')) || 92, top = innerWidth > 760 ? (parseFloat(cs.getPropertyValue('--panel-top')) || 72) : (innerHeight <= 500 ? 58 : 64);
    const room = innerHeight - bar - top - 24;
    items.forEach(r => {
      const p = r.panel; if (!p) return;
      p.classList.remove('fit-1', 'fit-2', 'fit-3');
      const body = p.querySelector('.panel__body');
      if (body) { body.classList.remove('is-clamped'); body.style.webkitLineClamp = ''; }
      for (const c of ['fit-1', 'fit-2', 'fit-3']) { if (p.offsetHeight <= room) break; p.classList.add(c); }
      if (body && p.offsetHeight > room) {          // still too tall (a phone turned sideways): cut the intro to the lines that fit
        const lh = parseFloat(getComputedStyle(body).lineHeight) || 22;
        const lines = Math.max(2, Math.floor((body.offsetHeight - (p.offsetHeight - room)) / lh));
        body.classList.add('is-clamped'); body.style.webkitLineClamp = String(lines);
      }
    });
  }

  /* "Read more": the full text of a station in a modal sheet (cloned from the static document, which is also what
     search engines, screen readers without the journey and the no-WebGL / reduced-motion version show).
     The secondary pages (Publications, Podcasts & Media, Favorite Tools) sit inside their station's document as .doc-page blocks:
     the station sheet shows a button for each, and the page opens on its own (also from the Table of Contents). */
  function openSheet(id, label) {
    const dlg = $('#sheet'), page = /^page-/.test(id), src = document.getElementById(page ? id : 'doc-' + id);
    if (!dlg || !src || !dlg.showModal) return;
    const body = dlg.querySelector('.sheet__body');
    const clone = n => { const c = n.cloneNode(true); c.removeAttribute('id'); return c; };
    const nodes = page ? [clone(src)] : [...src.children].map(c => {
      if (!c.classList.contains('doc-page')) return c.cloneNode(true);
      const p = el('p', 'pagelink'), b = el('button', 'btn', c.dataset.title || 'Open'); b.type = 'button'; b.dataset.page = c.id; p.append(b); return p;
    });
    body.replaceChildren(...nodes);
    dlg.setAttribute('aria-label', label);
    if (!dlg.open) dlg.showModal();
    body.scrollTop = 0; dlg.scrollTop = 0;
  }
  function initSheet() {
    const dlg = $('#sheet'); if (!dlg) return;
    dlg.addEventListener('click', e => {
      const b = e.target.closest('[data-page]'); if (b) { openSheet(b.dataset.page, b.textContent.trim()); return; }
      if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
    });
  }

  /* Table of Contents: a burger button (top left) with a drop-down of every page title. Sections jump to their station through the
     same jumpTo as the timeline dots; the secondary pages open in the sheet. Esc / a click outside / choosing an entry closes it. While it is open the
     syrup scroll is off and the wheel / touch scroll natively (see snapFree). The links are in index.html (plain anchors without this code). */
  let toc = null;
  function buildToc() {
    const root = $('#toc'), btn = $('#toc-btn'), menu = $('#toc-menu');
    if (!root || !btn || !menu) return;
    const links = [...menu.querySelectorAll('a')];
    const open = () => {
      if (tocOpen) return;
      tocOpen = true; menu.hidden = false; root.classList.add('is-open'); btn.setAttribute('aria-expanded', 'true');
      (links.find(a => a.classList.contains('is-current')) || links[0]).focus({ preventScroll: true });
    };
    const close = refocus => {
      if (!tocOpen) return;
      tocOpen = false; menu.hidden = true; root.classList.remove('is-open'); btn.setAttribute('aria-expanded', 'false');
      if (refocus) btn.focus({ preventScroll: true });
    };
    btn.addEventListener('click', () => tocOpen ? close(true) : open());
    menu.addEventListener('click', e => {
      const a = e.target.closest('a'); if (!a) return;
      e.preventDefault();
      close(true);
      if (a.dataset.page) { openSheet(a.dataset.page, a.dataset.title || a.textContent.trim()); return; }
      const i = items.findIndex(r => r.section === a.dataset.section);
      if (i >= 0) { jumpTo(i); setHash(i); }
    });
    root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && tocOpen) { e.preventDefault(); e.stopPropagation(); close(true); return; }
      if (!tocOpen || !menu.contains(e.target)) return;
      const k = links.indexOf(document.activeElement), to = { ArrowDown: k + 1, ArrowUp: k - 1, Home: 0, End: links.length - 1 }[e.key];
      if (to == null) return;
      e.preventDefault(); links[clamp(to, 0, links.length - 1)].focus({ preventScroll: true });
    });
    root.addEventListener('focusout', e => { if (tocOpen && e.relatedTarget && !root.contains(e.relatedTarget)) close(false); });
    document.addEventListener('pointerdown', e => { if (tocOpen && !root.contains(e.target)) close(false); }, true);
    toc = { links, close };
  }
  function markToc(i) {
    if (!toc) return;
    toc.links.forEach(a => { const on = a.dataset.section === items[i].section; a.classList.toggle('is-current', on); if (on) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); });
  }

  function textVis(j, y) {
    const r = items[j];
    if (r.tail) return smooth(r.start + r.len * 0.30, r.start + r.len * 0.58, y);     // fades in as the leadership text fades out; stays until the way back to the hero
    const a = pY(j, r.holdStart);
    let v = smooth(a, a + r.len * TEXT_FADE, y);
    const next = realms[j + 1];
    if (next) v *= 1 - smooth(next.start - 0.02 * r.len, next.start + 0.3 * tearPx(), y);
    else if (tail) v *= 1 - smooth(tail.start + tail.len * 0.08, tail.start + tail.len * 0.36, y);
    return v;
  }

  /* ============================== timeline ============================== */
  function buildTimeline() {
    const ol = $('#stations');
    const n = items.length;
    items.forEach((r, i) => {
      const li = el('li', 'station');
      li.style.left = `${((i + 0.5) / n) * 100}%`;
      li.style.setProperty('--wing', r.dot.wing);
      li.style.setProperty('--halo', r.dot.spot || r.dot.half || r.dot.wing);
      if (r.dot.spot) { li.dataset.dot = 'spot'; li.style.setProperty('--spot', r.dot.spot); }
      if (r.dot.half) { li.dataset.dot = 'half'; li.style.setProperty('--half', r.dot.half); }
      if (r.tbd) li.dataset.tbd = '';
      const b = el('button', 'station__btn');
      b.type = 'button';
      b.setAttribute('aria-label', `${r.label}, station ${i + 1} of ${n}`);
      b.setAttribute('aria-controls', r.section);
      b.title = r.tbd || r.tail ? `${r.label}` : `${r.label} · ${r.butterfly}`;
      const lab = el('span', 'station__label');
      lab.append(el('span', 'station__num', pad2(i + 1)), el('span', 'station__name', r.short || r.label));
      b.append(el('span', 'station__dot'), lab);
      b.addEventListener('click', () => jumpTo(i));
      b.addEventListener('keydown', e => {
        const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[e.key];
        if (to == null) return;
        e.preventDefault();
        ol.children[clamp(to, 0, n - 1)].querySelector('button').focus();
      });
      li.append(b);
      ol.append(li);
      r.station = li;
    });
  }

  function fillFraction(y) {
    const n = items.length;
    const pts = [[0, 0], ...items.map((r, i) => [holdY(i), (i + 0.5) / n]), [items[n - 1].start + items[n - 1].len, 1]];
    for (let k = 1; k < pts.length; k++) {
      if (y <= pts[k][0]) {
        const [y0, f0] = pts[k - 1], [y1, f1] = pts[k];
        return lerp(f0, f1, y1 > y0 ? clamp((y - y0) / (y1 - y0), 0, 1) : 1);
      }
    }
    return 1;
  }

  let lastFill = '';
  function updateTimeline(i, y) {
    const fill = `${(fillFraction(y) * 100).toFixed(2)}%`;
    if (fill !== lastFill) { $('#fill').style.width = fill; lastFill = fill; }
    if (i !== currentIdx) {
      currentIdx = i;
      items.forEach((r, j) => {
        r.station.classList.toggle('is-current', j === i);
        r.station.classList.toggle('is-passed', j < i);
        const b = r.station.querySelector('button');
        if (j === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      });
      markToc(i);
      const r = items[i];
      $('#fill').style.setProperty('--head', r.dot.spot || r.dot.half || r.dot.wing);
      $('#now').replaceChildren(el('span', 'num', `${pad2(i + 1)} / ${pad2(items.length)}`), document.createTextNode(r.label));
    }
  }

  /* ============================== jumps ============================== */
  // all jumps work in document scroll positions (docY), eased by hand
  function jumpToDoc(docY, label, i = null, instant = false, done = null, dur = 0, ease = null) {
    const target = clamp(docY, 0, lastTotalDoc);
    const announce = () => { if (label) $('#live').textContent = label; jumpTarget = null; if (done) done(); };
    jumpTarget = i;
    if (instant || reduced()) { jumping = null; scrollTo(0, target); targetY = shownY = target - offY(); scrollVel = 0; announce(); return; }
    const from = scrollY, dist = target - from;
    if (Math.abs(dist) < 2) { announce(); return; }
    jumping = { from, dist, dur: dur || clamp(700 + Math.abs(dist) / vh * 200, 900, 3000), ease, t0: performance.now(), announce };
  }
  function jumpTo(i, y = null, instant = false) { jumpToDoc((y ?? holdY(i)) + offY(), items[i].label, i, instant); }

  function stepJump(now) {
    const j = jumping;
    const t = clamp((now - j.t0) / j.dur, 0, 1);
    const y = j.from + j.dist * (j.ease || easeInOut)(t);
    scrollTo(0, y);
    scrollVel = (y - offY() - shownY) / Math.max(0.001, (now - lastT) / 1000);
    targetY = shownY = y - offY();         // the jump is already eased: no extra smoothing
    if (t >= 1) { jumping = null; scrollVel = 0; j.announce(); }
  }

  /* ============================== loop ============================== */
  // Critically damped follower (same maths as Unity's SmoothDamp): no overshoot, ~SMOOTH_S to settle.
  function damp(dt) {
    const om = 2 / SMOOTH_S, x = om * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const d = shownY - targetY, tmp = (scrollVel + om * d) * dt;
    scrollVel = (scrollVel - om * tmp) * e;
    shownY = targetY + (d + tmp) * e;
    if (Math.abs(shownY - targetY) < 0.05 && Math.abs(scrollVel) < 0.5) { shownY = targetY; scrollVel = 0; }
  }

  function loop(now) {
    requestAnimationFrame(loop);
    const dtMs = lastT ? Math.min(64, now - lastT) : 16.7;
    const dt = dtMs / 1000;
    snapStep(now, dt);
    if (jumping) stepJump(now);
    else if (reduced()) { shownY = targetY; scrollVel = 0; }
    else damp(dt);
    lastT = now;
    if (!R || !realms.length) return;
    frameNo++;
    const c0 = performance.now();
    const y = shownY;
    const time = (now - t0) / 1000;
    // mouse / gyro parallax, plus a very slow idle drift so it is never perfectly still
    const k = 1 - Math.exp(-dt / 0.35);
    par.x += (par.tx - par.x) * k; par.y += (par.ty - par.y) * k;
    const idle = reduced() ? 0 : 0.22;
    parOut[0] = par.x + Math.sin(time * 0.11) * idle; parOut[1] = par.y + Math.cos(time * 0.087) * idle;

    const st = locate(y);
    const hidden = EMBED && y < -offY() * 0.72;               // the hero still covers the journey
    if (EMBED) embedTick(y);
    wantFrames(st);
    uploadInbox(revealed ? 1.5 : 14, revealed ? 1 : 6);
    if (!hidden && (revealed || stats.mode || useLive)) render(st, time, dt);
    updateUi(st, y, now);
    if (EMBED && waitEl) { const w = !hidden && y > -offY() * 0.4 && !sceneReady(st); if (waitEl.hidden === w) waitEl.hidden = !w; }

    const cpu = performance.now() - c0;
    stats.cpu[stats.cpuN++ % stats.cpu.length] = cpu;
    stats.frames++;
    if (frameNo % 30 === 0) stats.gpuMB = Math.round(R.gpuBytes() / 1e6);
    if (DEBUG && frameNo % 6 === 0) hud(st, cpu);
  }

  const waitEl = $('#wait');
  // Embedded: the hero's chrome handover (journey UI fades in when the painting is gone) and the way back into the hero.
  function embedTick(y) {
    const H = window.HeroIntro, layer = $('#hero-layer'), u = clamp((y - totalLen) / loopPx(), 0, 1), want = u > 0.02;
    if (H && want !== loopMode) {
      loopMode = want;
      if (want) { H.keepSlot = true; H.progress(0, true); }
      else { H.progress(clamp(scrollY / offY(), 0, 1), true); if (H.auto) H.auto(); H.keepSlot = false; }
    }
    if (layer) { const o = (loopMode ? smooth(0.2, 0.85, u) : 1).toFixed(3); if (layer.style.opacity !== o) layer.style.opacity = o; }
  }
  function wrapToTop() {
    if (wrapping) return;
    wrapping = true; jumping = null; jumpTarget = null;
    const de = document.documentElement;
    de.style.overflowY = 'hidden';                            // swallow the rest of the wheel / touch momentum
    scrollTo(0, 0); targetY = shownY = curY(); scrollVel = 0; setHash(null);
    if (useLive) { try { window.LiveWorld.setProgress(realms[0].id, 0, true); } catch {} }
    $('#live').textContent = 'Back at the start';
    setTimeout(() => { de.style.overflowY = ''; wrapping = false; }, 900);
  }
  function setupEmbed() {
    const atEnd = () => scrollY >= lastTotalDoc - 2;
    const tryWrap = () => { if (atEnd() && !wrapping) wrapToTop(); };
    addEventListener('wheel', e => { if (e.deltaY > 0) tryWrap(); }, { passive: true });
    addEventListener('keydown', e => { if (['ArrowDown', 'PageDown', ' '].includes(e.key) && !(e.target.closest && e.target.closest('button,a,input,textarea,select,dialog'))) tryWrap(); });
    let ty = null;
    addEventListener('touchstart', e => { ty = e.touches[0].clientY; }, { passive: true });
    addEventListener('touchmove', e => { if (ty != null && ty - e.touches[0].clientY > 14) tryWrap(); }, { passive: true });
    document.addEventListener('click', e => {
      const a = e.target.closest && e.target.closest('a[href^="#"]'); if (!a || e.defaultPrevented) return;
      const id = a.getAttribute('href').slice(1);
      if (id === 'top') { e.preventDefault(); jumpToDoc(0, 'Top of the page'); }
      else if (id === 'restart') { e.preventDefault(); jumpToDoc(lastTotalDoc, 'Back to the start', null, false, () => setTimeout(wrapToTop, 350)); }
      else { const i = items.findIndex(r => r.section === id); if (i >= 0) { e.preventDefault(); jumpTo(i); try { history.replaceState(null, '', '#' + id); } catch {} } }
    });
    initSheet();
    setupSnap();
  }

  /* ============================== free scroll with syrup stops + rubber band ============================== */
  // The visitor scrolls at their own pace; wheel / trackpad / touch drive the page scroll position through a gain that drops near each
  // stop (hero rest, each station's hold, the loop end): "syrup". Arriving at a stop eases in the same way. When input ends inside a stop's
  // zone but off the stop, a critically damped spring returns to it ("rubber band"); past the zone edge the position stays where it was left.
  // Keys glide to the next / previous stop. No snapping with reduced motion, behind the entry preloader, inside the Read-more sheet or any
  // scrollable area; without JS nothing here exists, so the page scrolls natively.
  const SYRUP_K = 2.8;            // input needed to leave / enter a stop, as a multiple of normal (gain at the stop = 1 / SYRUP_K)
  const SYRUP_ZONE_VH = 0.45;     // half-width of a stop's zone, in viewport heights; the damping fades smoothly to none at its edge
  const SPRING_OMEGA = 9;         // rad/s of the spring back (critically damped, no overshoot): at rest in about 0.6 s
  const WHEEL_IDLE_MS = 140;      // wheel silence that counts as "input stopped"
  const INERTIA_TAU = 0.35;       // s, decay of the touch release momentum (native-like); it runs through the syrup
  const KEY_GLIDE_MS = 900;       // PageDown / PageUp / Space / arrows: eased glide to the next / previous stop
  const snapEase = t => 0.5 - 0.5 * Math.cos(Math.PI * t);
  const snapActive = () => EMBED && revealed && !wrapping && !reduced() && !(window.SitePre && window.SitePre.active());
  const stops = () => [0, ...items.map((_, i) => holdY(i) + offY()), lastTotalDoc];
  const zonePx = () => vh * SYRUP_ZONE_VH;
  function nearestStop(y) {
    let s = 0, d = Infinity;
    for (const x of stops()) { const q = Math.abs(x - y); if (q < d) { d = q; s = x; } }
    return { s, d };
  }
  function syrupGain(y) {
    const Z = zonePx(), d = nearestStop(y).d;
    if (d >= Z) return 1;
    const t = 1 - d / Z, w = t * t * (3 - 2 * t);
    return 1 / (1 + (SYRUP_K - 1) * w);
  }
  function snapFree(el) {
    const dlg = $('#sheet'); if (dlg && dlg.open) return true;
    if (tocOpen) return true;                       // Table of Contents open: no syrup anywhere, the wheel / touch scroll natively
    for (; el && el.nodeType === 1 && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1) return true;
    }
    return false;
  }
  function setHash(i) { try { history.replaceState(null, '', i == null ? location.pathname + location.search : '#' + items[i].section); } catch {} }
  // our own float position; re-read the page whenever something else (scrollbar, jump, wrap, hash) moved it
  function applyInput(px) {
    if (Math.abs(scrollY - snap.pos) > 2) snap.pos = scrollY;
    snap.spring = null;
    snap.pos = clamp(snap.pos + px * syrupGain(snap.pos), 0, lastTotalDoc);
    scrollTo(0, snap.pos);
  }
  function settle() {              // input has ended: rubber band back to the stop when inside its zone
    if (!snapActive() || jumping || snap.touch) return;
    if (Math.abs(scrollY - snap.pos) > 2) snap.pos = scrollY;
    const { s, d } = nearestStop(snap.pos);
    if (d > 0.5 && d < zonePx()) snap.spring = { s, x0: snap.pos - s, t0: performance.now() };
  }
  function snapStep(now, dt) {
    if (jumping) { snap.spring = null; snap.coast = null; return; }
    const sp = snap.spring;
    if (sp) {
      const t = (now - sp.t0) / 1000, x = sp.x0 * (1 + SPRING_OMEGA * t) * Math.exp(-SPRING_OMEGA * t);
      if (Math.abs(x) < 0.4) { snap.pos = sp.s; snap.spring = null; } else snap.pos = sp.s + x;
      scrollTo(0, snap.pos);
      return;
    }
    const c = snap.coast;
    if (c) {
      c.v *= Math.exp(-dt / INERTIA_TAU);
      const before = snap.pos; applyInput(c.v * dt);
      if (Math.abs(c.v) < 25 || snap.pos === before) { snap.coast = null; settle(); }
    }
  }
  function snapMove(dir) {         // keys: one eased glide to the next / previous stop
    const S = stops(), y = scrollY, tol = Math.max(6, vh * 0.012);
    const near = S.findIndex(s => Math.abs(s - y) < tol);
    const to = near >= 0 ? S[near + dir] : (dir > 0 ? S.find(s => s > y) : [...S].reverse().find(s => s < y));
    if (to == null) { if (dir > 0 && y >= lastTotalDoc - 2) wrapToTop(); return; }
    const k = S.indexOf(to), i = k >= 1 && k <= items.length ? k - 1 : null;
    if (k === S.length - 1) jumpToDoc(to, 'Back to the start', null, false, () => { setHash(null); setTimeout(wrapToTop, 350); }, KEY_GLIDE_MS, snapEase);
    else jumpToDoc(to, i == null ? 'Top of the page' : items[i].label, i, false, () => setHash(i), KEY_GLIDE_MS, snapEase);
  }
  function setupSnap() {
    addEventListener('wheel', e => {
      if (!snapActive() || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || snapFree(e.target)) return;
      e.preventDefault();
      snap.coast = null;
      applyInput(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vh : 1));
      clearTimeout(snap.idle); snap.idle = setTimeout(settle, WHEEL_IDLE_MS);
    }, { passive: false });
    // touch: our own finger-follow through the same syrup, then release momentum that decays like native
    addEventListener('touchstart', e => {
      snap.spring = null; snap.coast = null;
      snap.touch = e.touches.length === 1 && snapActive() && !snapFree(e.target) ? { x: e.touches[0].clientX, y: e.touches[0].clientY, ly: e.touches[0].clientY, axis: 0, smp: [[e.timeStamp, e.touches[0].clientY]] } : null;
    }, { passive: true });
    addEventListener('touchmove', e => {
      const t = snap.touch; if (!t) return;
      if (e.touches.length > 1) { snap.touch = null; return; }             // pinch: leave it to the browser
      const y = e.touches[0].clientY, x = e.touches[0].clientX;
      if (!t.axis) { if (Math.hypot(x - t.x, y - t.y) < 8) return; t.axis = Math.abs(y - t.y) >= Math.abs(x - t.x) ? 1 : 2; }
      if (t.axis !== 1 || !snapActive()) return;
      if (e.cancelable) e.preventDefault();
      applyInput(t.ly - y); t.ly = y;
      t.smp.push([e.timeStamp, y]); while (t.smp.length > 2 && e.timeStamp - t.smp[0][0] > 100) t.smp.shift();
    }, { passive: false });
    const end = e => {
      const t = snap.touch; snap.touch = null;
      if (!t || t.axis !== 1) return;
      const a = t.smp[0], b = t.smp[t.smp.length - 1], dtm = (b[0] - a[0]) / 1000;
      const v = dtm > 0.005 && e.timeStamp - b[0] < 80 ? (a[1] - b[1]) / dtm : 0;
      if (Math.abs(v) > 120) snap.coast = { v }; else settle();
    };
    addEventListener('touchend', end, { passive: true }); addEventListener('touchcancel', end, { passive: true });
    addEventListener('keydown', e => {
      if (!snapActive() || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target.closest && e.target.closest('button,a,input,textarea,select,dialog,summary,[contenteditable]')) return;
      const dir = e.key === 'PageDown' || e.key === 'ArrowDown' || (e.key === ' ' && !e.shiftKey) ? 1 : e.key === 'PageUp' || e.key === 'ArrowUp' || (e.key === ' ' && e.shiftKey) ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      if (!e.repeat && !jumping) snapMove(dir);
    });
    addEventListener('hashchange', () => {
      const id = location.hash.slice(1), i = items.findIndex(r => r.section === id);
      if (i >= 0) jumpTo(i); else if (!id) jumpToDoc(0, 'Top of the page');
    });
  }

  function updateUi(st, y, now) {
    let maxVis = 0, side = 'left';
    const u = EMBED ? clamp((y - totalLen) / loopPx(), 0, 1) : 0;
    const chrome = EMBED ? smooth(-0.1 * offY(), 0, y) * (1 - smooth(0, 0.35, u)) : 1;     // journey UI: in when the painting is gone, out on the way back
    if (EMBED) { const c = chrome.toFixed(3); if (document.documentElement.dataset.chrome !== c) { document.documentElement.dataset.chrome = c; document.documentElement.style.setProperty('--chrome', c); document.documentElement.classList.toggle('chrome-off', chrome < 0.02); } }
    items.forEach((q, j) => {
      const v = Math.round(textVis(j, y) * chrome * 1000) / 1000;
      if (v !== q.vis) {
        q.vis = v;
        q.panel.style.opacity = String(v);
        q.panel.style.translate = `0 ${((1 - v) * 16).toFixed(1)}px`;
        q.panel.classList.toggle('is-live', v > 0.5);
      }
      if (v > maxVis) { maxVis = v; side = q.textSide || 'left'; }
    });
    const scrim = $('#scrim');
    const so = maxVis.toFixed(3);
    if (scrim.style.opacity !== so) scrim.style.opacity = so;
    if (scrim.dataset.side !== side) scrim.dataset.side = side;
    let idx = st.tear && st.u < 0.5 ? st.i - 1 : st.i;
    if (tail && y >= tail.start + tail.len * 0.45) idx = tail.index;
    const arrived = maxVis > 0.6 ? idx : -1;
    if (arrived !== arrivedIdx) {
      items.forEach((q, j) => q.station.classList.toggle('is-arrived', j === arrived));
      arrivedIdx = arrived;
    }
    const cue = ((1 - smooth(0, vh * 0.25, y)) * chrome).toFixed(2);
    if ($('#cue').style.opacity !== cue) $('#cue').style.opacity = cue;
    updateTimeline(idx, y);
  }

  function hud(st, cpu) {
    const P = R.pools;
    const a = [...stats.cpu.subarray(0, Math.min(stats.cpuN, stats.cpu.length))].sort((x, y) => x - y);
    $('#hud').textContent =
      `${stats.mode} ${variantId}  ${realms[st.i].id} ${st.tear ? 'tear ' + st.u.toFixed(2) : 'p=' + st.p.toFixed(3)}\n` +
      `cpu ${cpu.toFixed(1)} ms  p95 ${(a[Math.floor(a.length * 0.95)] || 0).toFixed(1)}\n` +
      `plate ${P.plate.map.size}/${P.plate.max} full, ${P.plateP.map.size} proxy   aux ${P.aux.map.size}/${P.auxP.map.size}\n` +
      `gpu ~${stats.gpuMB} MB  net ${(stats.bytes / 1e6).toFixed(1)} MB  proxyDraws ${stats.proxyDraws} near ${stats.nearDraws}\n` +
      `LB ${window.LiveButterflies ? 'yes' : 'no'}  live ${realms.filter(r => r.live).length}/${realms.length}  aux ${realms.filter(r => r.aux).length}`;
  }

  boot().catch(err => {
    console.error(err);
    document.body.insertAdjacentHTML('beforeend', `<p class="noscript">The journey could not load (${String(err.message || err).slice(0, 80)}). Serve the repo root over http: node _lab/journey/serve.mjs</p>`);
    const l = $('#loader'); if (l) l.hidden = true;
    document.body.classList.remove('is-loading');
  });
})();
