/*
 * butterfly.js — a scroll-guided naturalist butterfly.
 *
 * createButterfly({ path, size, palette, readingLine, zIndex }) -> { destroy() }
 *
 * The insect is drawn as layered inline SVG (separate fore/hind wings per side,
 * body on its own plane) and animated purely with CSS transforms + opacity.
 * The wings hinge in real 3D (rotateY inside a perspective rig), so a flap
 * foreshortens them the way a living wing does. No dependencies.
 */

let instanceCount = 0;

export const DEFAULT_PALETTE = {
  ground: '#c9bbef', // pale lavender wing field
  violet: '#8c6fc9', // mid violet
  dusk:   '#56307f', // deep violet at the wing roots
  plum:   '#3a1538', // deep plum margins & markings
  gold:   '#efd9a2', // pale gold accents
  pearl:  '#fdfaff', // highlights, fringe, sheen
  mist:   '#f0ebfb', // pearly post-discal field
  iris:   '#7f7ce8', // blue-violet iridescence at the wing roots
  body:   '#2a1428'  // thorax / abdomen
};

/* ------------------------------------------------------------------ */
/* Geometry (art units; hinge on x = 0, head towards -y, right side)   */
/* ------------------------------------------------------------------ */

const HINGE = 1.6; // half body width at the wing root

const FORE_PTS = [
  [0, -4], [8, -28], [26, -58], [52, -84], [80, -100], [94, -104], [102, -100], [103, -90],
  [98, -72], [92, -52], [88, -34], [84, -16], [76, 0], [64, 9], [44, 13], [22, 10], [4, 5]
];
const FORE_MARGIN = [[80, -100], [94, -104], [102, -100], [103, -90], [98, -72], [92, -52], [88, -34], [84, -16], [76, 0], [64, 9], [52, 12]];

const HIND_HEAD = [[0, 2], [24, -4], [52, -2], [74, 8], [87, 24]];
const HIND_MARGIN = [[91, 42], [87, 58], [78, 72], [65, 83], [50, 91], [36, 94], [24, 89]];
const HIND_TAIL = [[15, 77], [8, 58], [3, 36], [1, 16]];

const r2 = (n) => Math.round(n * 100) / 100;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Closed (or open) Catmull-Rom through points -> cubic bezier path data. */
function crPath(pts, closed = true) {
  const n = pts.length;
  let d = `M${r2(pts[0][0])},${r2(pts[0][1])}`;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = pts[closed ? (i - 1 + n) % n : Math.max(i - 1, 0)];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[closed ? (i + 2) % n : Math.min(i + 2, n - 1)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${r2(c1[0])},${r2(c1[1])} ${r2(c2[0])},${r2(c2[1])} ${r2(p2[0])},${r2(p2[1])}`;
  }
  return closed ? d + 'Z' : d;
}

/** Insert inward-pulled midpoints between margin points -> scalloped edge. */
function scallop(margin, centre, depth) {
  const out = [];
  for (let i = 0; i < margin.length; i++) {
    out.push(margin[i]);
    if (i < margin.length - 1) {
      const a = margin[i], b = margin[i + 1];
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const dx = centre[0] - m[0], dy = centre[1] - m[1];
      const L = Math.hypot(dx, dy) || 1;
      out.push([m[0] + (dx / L) * depth, m[1] + (dy / L) * depth]);
    }
  }
  return out;
}

/** Evenly spaced samples along a polyline, pushed `inset` towards centre. */
function alongMargin(margin, count, inset, centre, from = 0.04, to = 0.96) {
  const seg = [];
  let total = 0;
  for (let i = 0; i < margin.length - 1; i++) {
    const L = Math.hypot(margin[i + 1][0] - margin[i][0], margin[i + 1][1] - margin[i][1]);
    seg.push(L);
    total += L;
  }
  const res = [];
  for (let k = 0; k < count; k++) {
    let s = total * lerp(from, to, count === 1 ? 0.5 : k / (count - 1));
    let i = 0;
    while (i < seg.length - 1 && s > seg[i]) { s -= seg[i]; i++; }
    const t = seg[i] ? s / seg[i] : 0;
    const p = [lerp(margin[i][0], margin[i + 1][0], t), lerp(margin[i][1], margin[i + 1][1], t)];
    const dx = centre[0] - p[0], dy = centre[1] - p[1];
    const L = Math.hypot(dx, dy) || 1;
    // tangent for orienting marks
    const tx = margin[i + 1][0] - margin[i][0], ty = margin[i + 1][1] - margin[i][1];
    res.push({ x: p[0] + (dx / L) * inset, y: p[1] + (dy / L) * inset, a: Math.atan2(ty, tx) * 180 / Math.PI });
  }
  return res;
}

const FORE_D = crPath(FORE_PTS);
const HIND_PTS = [...HIND_HEAD, ...scallop(HIND_MARGIN, [38, 40], 1.9), ...HIND_TAIL];
const HIND_D = crPath(HIND_PTS);
// open paths along the outer margins only (for the chequered fringe)
const FORE_EDGE = crPath(FORE_MARGIN, false);
const HIND_EDGE = crPath([[87, 24], ...scallop(HIND_MARGIN, [38, 40], 1.9), [15, 77]], false);

const FORE_BOX = { x: -3, y: -110, w: 112, h: 128 };
const HIND_BOX = { x: -3, y: -9, w: 98, h: 108 };

/* ------------------------------------------------------------------ */
/* Wing artwork                                                        */
/* ------------------------------------------------------------------ */

function vein(d, w, o, P) {
  return `<path d="${d}" fill="none" stroke="${P.plum}" stroke-width="${w}" stroke-linecap="round" opacity="${o}"/>`;
}

function textureDefs(id, P, seed) {
  // fine dark "scale" grain + sparse pale glints, plus two blur strengths
  return `
  <filter id="${id}-tx" x="-10" y="-115" width="140" height="240" filterUnits="userSpaceOnUse">
    <feTurbulence type="fractalNoise" baseFrequency="1.25 0.45" numOctaves="2" seed="${seed}" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.2  0 0 0 0 0.07  0 0 0 0 0.24  1.7 0 0 0 -0.68"/>
  </filter>
  <filter id="${id}-gl" x="-10" y="-115" width="140" height="240" filterUnits="userSpaceOnUse">
    <feTurbulence type="fractalNoise" baseFrequency="0.8 1.6" numOctaves="1" seed="${seed + 7}" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 1  0 0 0 0 0.97  0 0 0 0 1  0 2.6 0 0 -1.6"/>
  </filter>
  <filter id="${id}-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2"/></filter>
  <filter id="${id}-fine" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.9"/></filter>
  <filter id="${id}-softer" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="5.5"/></filter>`;
}

function groundDefs(id, P, r, stops) {
  return `
    <radialGradient id="${id}-g" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="${r}">
      ${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}
    </radialGradient>
    <radialGradient id="${id}-base" gradientUnits="userSpaceOnUse" cx="0" cy="2" r="${r * 0.34}">
      <stop offset="0" stop-color="${P.dusk}" stop-opacity="0.95"/>
      <stop offset="0.55" stop-color="${P.dusk}" stop-opacity="0.45"/>
      <stop offset="1" stop-color="${P.dusk}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="${id}-iri" gradientUnits="userSpaceOnUse" cx="8" cy="0" r="${r * 0.62}">
      <stop offset="0" stop-color="${P.iris}" stop-opacity="0.75"/>
      <stop offset="1" stop-color="${P.iris}" stop-opacity="0"/>
    </radialGradient>`;
}

function fringe(d, P) {
  // chequered cilia along the outer margin (drawn beneath the wing fill)
  return `
  <path d="${d}" fill="none" stroke="${P.pearl}" stroke-width="2.4" stroke-dasharray="1.6 1.1" opacity="0.75"/>
  <path d="${d}" fill="none" stroke="${P.dusk}" stroke-width="2.4" stroke-dasharray="1.1 1.6" stroke-dashoffset="1.35" opacity="0.35"/>`;
}

function foreArt(id, P) {
  const dots = alongMargin(FORE_MARGIN.slice(1, -1), 7, 8.2, [50, -44], 0.12, 0.96);
  const veins = [
    'M2,-4 Q20,-44 64,-90',
    'M44,-44 Q64,-76 84,-100',
    'M46,-42 Q72,-72 97,-103',
    'M49,-38 Q80,-62 102,-88',
    'M52,-31 Q80,-50 98,-68',
    'M53,-26 Q76,-36 92,-50',
    'M50,-21 Q72,-24 88,-33',
    'M44,-16 Q66,-12 84,-15',
    'M34,-11 Q56,-1 75,1',
    'M4,3 Q36,12 60,10'
  ].map((d) => vein(d, 0.7, 0.5, P)).join('') +
    vein('M3,-3 Q22,-30 46,-44 L53,-25 Q28,-13 4,-1', 0.6, 0.35, P);

  const spots = dots.map((p, i) =>
    `<ellipse cx="${r2(p.x)}" cy="${r2(p.y)}" rx="${i < 2 ? 1.2 : 1.65}" ry="${i < 2 ? 1 : 1.15}" transform="rotate(${r2(p.a)} ${r2(p.x)} ${r2(p.y)})" fill="${P.gold}" opacity="${i < 2 ? 0.7 : 0.9}"/>`
  ).join('');

  return `
  <defs>
    <clipPath id="${id}-c"><path d="${FORE_D}"/></clipPath>
    ${groundDefs(id, P, 128, [[0, P.dusk], [0.16, P.violet], [0.36, P.ground], [0.58, P.mist], [0.76, P.ground], [0.9, P.violet], [1, P.dusk]])}
    ${textureDefs(id, P, 3)}
  </defs>
  ${fringe(FORE_EDGE, P)}
  <path d="${FORE_D}" fill="url(#${id}-g)"/>
  <g clip-path="url(#${id}-c)">
    <path d="${FORE_D}" fill="url(#${id}-iri)"/>
    <rect x="-5" y="-112" width="120" height="130" filter="url(#${id}-tx)" opacity="0.5"/>
    <rect x="-5" y="-112" width="120" height="130" filter="url(#${id}-gl)" opacity="0.3"/>
    <path d="M58,-92 Q76,-50 64,2" fill="none" stroke="${P.pearl}" stroke-width="13" opacity="0.32" filter="url(#${id}-softer)"/>
    <path d="${FORE_D}" fill="none" stroke="${P.dusk}" stroke-width="26" opacity="0.6" filter="url(#${id}-soft)"/>
    <path d="${FORE_EDGE}" fill="none" stroke="${P.plum}" stroke-width="16" stroke-linecap="butt" opacity="0.45" filter="url(#${id}-soft)"/>
    <ellipse cx="92" cy="-88" rx="24" ry="14" transform="rotate(-40 92 -88)" fill="${P.plum}" opacity="0.85" filter="url(#${id}-soft)"/>
    ${veins}
    <ellipse cx="49" cy="-34" rx="2.4" ry="6.2" transform="rotate(24 49 -34)" fill="${P.plum}" opacity="0.62" filter="url(#${id}-fine)"/>
    <path d="${FORE_EDGE}" fill="none" stroke="${P.plum}" stroke-width="5"/>
    <ellipse cx="88" cy="-92" rx="2" ry="1.35" transform="rotate(-40 88 -92)" fill="${P.pearl}"/>
    <ellipse cx="94" cy="-85" rx="2.3" ry="1.5" transform="rotate(-40 94 -85)" fill="${P.pearl}" opacity="0.95"/>
    <ellipse cx="98.5" cy="-77" rx="1.4" ry="1" transform="rotate(-40 98.5 -77)" fill="${P.gold}" opacity="0.9"/>
    ${spots}
    <path d="${FORE_D}" fill="url(#${id}-base)"/>
  </g>`;
}

function eyespot(x, y, r, P, id) {
  return `
  <g transform="translate(${x} ${y}) rotate(-25) scale(1 0.9)">
    <circle r="${r * 1.55}" fill="${P.dusk}" opacity="0.4" filter="url(#${id}-soft)"/>
    <circle r="${r}" fill="${P.plum}"/>
    <circle r="${r * 0.84}" fill="url(#${id}-ring)"/>
    <circle r="${r * 0.66}" fill="${P.plum}"/>
    <circle r="${r * 0.56}" fill="url(#${id}-pupil)"/>
    <ellipse cx="${-r * 0.16}" cy="${-r * 0.2}" rx="${r * 0.16}" ry="${r * 0.11}" fill="${P.pearl}" opacity="0.9"/>
  </g>`;
}

function hindArt(id, P) {
  const lunules = alongMargin(HIND_MARGIN, 8, 7.4, [38, 40], 0.03, 0.97);
  const veins = [
    'M3,1 Q40,-2 74,8',
    'M30,10 Q60,10 87,24',
    'M36,18 Q66,26 91,42',
    'M38,26 Q66,42 87,58',
    'M36,32 Q58,54 78,72',
    'M32,34 Q46,60 58,88',
    'M26,34 Q34,62 38,93',
    'M2,8 Q8,50 22,87'
  ].map((d) => vein(d, 0.7, 0.5, P)).join('') +
    vein('M2,3 Q22,4 38,18 L36,33 Q16,26 2,8', 0.6, 0.35, P);

  const lun = lunules.map((p, i) => {
    const s = i === 0 || i === lunules.length - 1 ? 0.7 : 1;
    return `<path d="M-2.8,0.7 Q0,-2.2 2.8,0.7 Q0,-0.4 -2.8,0.7Z" transform="translate(${r2(p.x)} ${r2(p.y)}) rotate(${r2(p.a + 180)}) scale(${s})" fill="${P.gold}" opacity="0.9"/>`;
  }).join('');

  return `
  <defs>
    <clipPath id="${id}-c"><path d="${HIND_D}"/></clipPath>
    ${groundDefs(id, P, 108, [[0, P.dusk], [0.24, P.violet], [0.46, P.ground], [0.64, P.mist], [0.8, P.ground], [0.92, P.violet], [1, P.dusk]])}
    <radialGradient id="${id}-ring" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0.7" stop-color="${P.gold}"/>
      <stop offset="1" stop-color="#c9a865"/>
    </radialGradient>
    <radialGradient id="${id}-pupil" cx="0.38" cy="0.34" r="0.75">
      <stop offset="0" stop-color="#c4cbff"/>
      <stop offset="0.4" stop-color="${P.iris}"/>
      <stop offset="1" stop-color="#1b0a22"/>
    </radialGradient>
    ${textureDefs(id, P, 11)}
  </defs>
  ${fringe(HIND_EDGE, P)}
  <path d="${HIND_D}" fill="url(#${id}-g)"/>
  <g clip-path="url(#${id}-c)">
    <path d="${HIND_D}" fill="url(#${id}-iri)"/>
    <rect x="-5" y="-12" width="100" height="115" filter="url(#${id}-tx)" opacity="0.5"/>
    <rect x="-5" y="-12" width="100" height="115" filter="url(#${id}-gl)" opacity="0.3"/>
    <path d="${HIND_D}" fill="none" stroke="${P.dusk}" stroke-width="24" opacity="0.55" filter="url(#${id}-soft)"/>
    <path d="${HIND_EDGE}" fill="none" stroke="${P.plum}" stroke-width="14" stroke-linecap="butt" opacity="0.4" filter="url(#${id}-soft)"/>
    ${veins}
    <path d="${HIND_EDGE}" fill="none" stroke="${P.plum}" stroke-width="4.4"/>
    ${lun}
    ${eyespot(64, 62, 6.6, P, id)}
    ${eyespot(45, 76, 4.2, P, id)}
    <path d="${HIND_D}" fill="url(#${id}-base)"/>
  </g>`;
}

function bodyArt(id, P) {
  const segs = [];
  for (let y = 12; y <= 46; y += 4.8) {
    const w = 4.1 - (y - 12) * 0.06;
    segs.push(`<path d="M${-w},${y} Q0,${y + 1.7} ${w},${y}" fill="none" stroke="${P.pearl}" stroke-width="0.5" opacity="0.2"/>`);
  }
  return `
  <defs>
    <linearGradient id="${id}-ab" x1="0" x2="1" y1="0" y2="0">
      <stop offset="0" stop-color="${P.body}"/>
      <stop offset="0.5" stop-color="${P.dusk}"/>
      <stop offset="1" stop-color="${P.body}"/>
    </linearGradient>
    <radialGradient id="${id}-th" cx="0.38" cy="0.3" r="0.8">
      <stop offset="0" stop-color="${P.violet}"/>
      <stop offset="0.45" stop-color="${P.dusk}"/>
      <stop offset="1" stop-color="${P.body}"/>
    </radialGradient>
    <filter id="${id}-fur" x="-40%" y="-40%" width="180%" height="180%">
      <feTurbulence type="fractalNoise" baseFrequency="1.6" numOctaves="2" seed="4" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.6"/>
    </filter>
  </defs>
  <path d="M-1.6,-22 C-3,-36 -8,-50 -14,-60" fill="none" stroke="${P.body}" stroke-width="0.75" stroke-linecap="round"/>
  <path d="M1.6,-22 C3,-36 8,-50 14,-60" fill="none" stroke="${P.body}" stroke-width="0.75" stroke-linecap="round"/>
  <ellipse cx="-14.4" cy="-61" rx="1.25" ry="2.6" transform="rotate(-28 -14.4 -61)" fill="${P.body}"/>
  <ellipse cx="14.4" cy="-61" rx="1.25" ry="2.6" transform="rotate(28 14.4 -61)" fill="${P.body}"/>
  <circle cx="-15.2" cy="-62.6" r="0.75" fill="${P.gold}"/>
  <circle cx="15.2" cy="-62.6" r="0.75" fill="${P.gold}"/>
  <path d="M-3.8,6 C-5,18 -4,36 -1.2,50 Q0,53.5 1.2,50 C4,36 5,18 3.8,6 Z" fill="url(#${id}-ab)" filter="url(#${id}-fur)"/>
  ${segs.join('')}
  <ellipse cx="0" cy="-4" rx="6.2" ry="12.5" fill="url(#${id}-th)" filter="url(#${id}-fur)"/>
  <path d="M-2.2,-12 Q0,-4 -1.6,4 M2.2,-12 Q0,-4 1.6,4" fill="none" stroke="${P.violet}" stroke-width="0.6" opacity="0.5"/>
  <circle cx="0" cy="-18.5" r="4.6" fill="url(#${id}-th)" filter="url(#${id}-fur)"/>
  <circle cx="-2.7" cy="-20" r="1.9" fill="#160915"/>
  <circle cx="2.7" cy="-20" r="1.9" fill="#160915"/>
  <circle cx="-3.1" cy="-20.6" r="0.5" fill="${P.pearl}" opacity="0.7"/>
  <circle cx="2.3" cy="-20.6" r="0.5" fill="${P.pearl}" opacity="0.7"/>
  <path d="M-0.9,-23 Q-1.6,-26 -1,-27.5 M0.9,-23 Q1.6,-26 1,-27.5" fill="none" stroke="${P.body}" stroke-width="0.8" stroke-linecap="round"/>`;
}

function shadowArt(id) {
  const one = `<path d="${FORE_D}"/><path d="${HIND_D}"/>`;
  return `
  <defs><filter id="${id}-sh" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4"/></filter></defs>
  <g filter="url(#${id}-sh)" fill="#3a1d4a">
    <g transform="translate(${HINGE} 0)">${one}</g>
    <g transform="translate(${-HINGE} 0) scale(-1 1)">${one}</g>
    <ellipse cx="0" cy="12" rx="3.5" ry="40"/>
  </g>`;
}

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

export function createButterfly(options = {}) {
  const opts = {
    path: [],
    size: 84,
    palette: {},
    readingLine: 0.4, // where (fraction of viewport height) the guide flies while scrolling
    zIndex: 40,
    insetTop: 0,      // px hidden by a sticky header; never perch or fly under it
    ...options
  };
  const P = { ...DEFAULT_PALETTE, ...(opts.palette || {}) };
  const size = opts.size;
  const U = size / 216; // px per art unit — wingspan ≈ 2 × (hinge + 106)
  const id = `bfly${++instanceCount}`;
  const win = window, doc = document;
  const mqReduce = win.matchMedia ? win.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ---------- DOM ---------- */
  const el = (tag, css) => { const n = doc.createElement(tag); if (css) n.style.cssText = css; return n; };
  const svg = (box, inner, extra = '') =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" width="${r2(box.w * U)}" height="${r2(box.h * U)}" style="display:block;overflow:visible;${extra}">${inner}</svg>`;

  const root = el('div', `position:fixed;inset:0;pointer-events:none;z-index:${opts.zIndex};overflow:hidden;contain:strict;`);
  root.setAttribute('aria-hidden', 'true');
  root.className = 'bfly-overlay';

  // shadow
  const shadowBox = { x: -112, y: -100, w: 224, h: 196 };
  const shadow = el('div', 'position:absolute;left:0;top:0;width:0;height:0;will-change:transform,opacity;');
  const shadowInner = el('div', `position:absolute;left:${r2(shadowBox.x * U)}px;top:${r2(shadowBox.y * U)}px;`);
  shadowInner.innerHTML = svg(shadowBox, shadowArt(id));
  shadow.appendChild(shadowInner);

  const bf = el('div', 'position:absolute;left:0;top:0;width:0;height:0;will-change:transform;');
  const rig = el('div', 'position:absolute;left:0;top:0;width:0;height:0;transform-style:preserve-3d;will-change:transform;');
  bf.appendChild(rig);

  function makeWing(kind, side) {
    const box = kind === 'fore' ? FORE_BOX : HIND_BOX;
    const d = kind === 'fore' ? FORE_D : HIND_D;
    const wid = `${id}-${kind}${side > 0 ? 'r' : 'l'}`;
    const w = box.w * U, h = box.h * U;
    const left = side > 0 ? (HINGE + box.x) * U : -(HINGE + box.x + box.w) * U;
    const ox = side > 0 ? -box.x * U : (box.w + box.x) * U;
    const node = el('div', `position:absolute;left:${r2(left)}px;top:${r2(box.y * U)}px;width:${r2(w)}px;height:${r2(h)}px;transform-origin:${r2(ox)}px ${r2(-box.y * U)}px;will-change:transform;backface-visibility:visible;`);
    const inner = el('div', `position:absolute;inset:0;${side < 0 ? 'transform:scaleX(-1);' : ''}`);
    inner.innerHTML = svg(box, kind === 'fore' ? foreArt(wid, P) : hindArt(wid, P));
    // light sheen + shade overlays (opacity-animated, own layers)
    const sheen = el('div', 'position:absolute;inset:0;opacity:0;will-change:opacity;');
    sheen.innerHTML = svg(box,
      `<defs><linearGradient id="${wid}-sh" x1="0" y1="1" x2="1" y2="0">
         <stop offset="0.15" stop-color="${P.pearl}" stop-opacity="0"/>
         <stop offset="0.5" stop-color="${P.pearl}" stop-opacity="0.75"/>
         <stop offset="0.85" stop-color="${P.pearl}" stop-opacity="0"/></linearGradient></defs>
       <path d="${d}" fill="url(#${wid}-sh)"/>`, 'position:absolute;inset:0;');
    const shade = el('div', 'position:absolute;inset:0;opacity:0;will-change:opacity;');
    shade.innerHTML = svg(box, `<path d="${d}" fill="${P.plum}"/>`, 'position:absolute;inset:0;');
    inner.appendChild(sheen);
    inner.appendChild(shade);
    node.appendChild(inner);
    return { node, sheen, shade, side };
  }

  const hl = makeWing('hind', -1), hr = makeWing('hind', 1);
  const fl = makeWing('fore', -1), fr = makeWing('fore', 1);
  const bodyBox = { x: -17, y: -66, w: 34, h: 128 };
  const body = el('div', `position:absolute;left:${r2(bodyBox.x * U)}px;top:${r2(bodyBox.y * U)}px;transform:translateZ(1.2px);`);
  body.innerHTML = svg(bodyBox, bodyArt(id, P));
  [hl, hr, fl, fr].forEach((w) => rig.appendChild(w.node));
  rig.appendChild(body);

  root.appendChild(shadow);
  root.appendChild(bf);
  doc.body.appendChild(root);

  /* ---------- layout cache (read only on resize / mutation) ---------- */
  let vw = win.innerWidth, vh = win.innerHeight, scrollY = win.scrollY;
  let anchors = [];   // {x, y (document), heading}
  let pts = [];       // spline control points (document)
  let keys = [];      // scroll offsets where u hits each anchor

  function textRect(node, align) {
    try {
      const range = doc.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1);
      if (rects.length) {
        // multi-line headings: perch beside the line that sticks out furthest,
        // so the wings never overlap the line above or below
        return rects.reduce((best, r) => (align === 'start' ? r.left < best.left - 1 : r.right > best.right + 1) ? r : best);
      }
    } catch (e) { /* fall through */ }
    return node.getBoundingClientRect();
  }

  function resolveAnchor(spec, i) {
    if (typeof spec === 'string') spec = { selector: spec };
    const margin = size * 0.6;
    const dflHeading = i % 2 ? 18 : -20;
    if (spec && spec.selector) {
      const node = doc.querySelector(spec.selector);
      if (!node) return null;
      const align = spec.align || 'end';
      const r = textRect(node, align);
      let x, y = r.top + r.height * 0.42 + scrollY;
      if (align === 'start') {
        x = r.left - size * 0.62;
        if (x < margin) { x = r.left + size * 0.4; y = r.top + scrollY - size * 0.32; }
      } else {
        x = r.right + size * 0.62;
        if (x > vw - margin) { x = r.right - size * 0.4; y = r.top + scrollY - size * 0.32; }
      }
      x = clamp(x + (spec.dx || 0), margin, vw - margin);
      y += spec.dy || 0;
      return { x, y, heading: spec.heading ?? dflHeading };
    }
    if (spec && typeof spec.x === 'number' && typeof spec.y === 'number') {
      const x = spec.x <= 1 ? spec.x * vw : spec.x;
      const y = spec.y <= 1 ? spec.y * doc.documentElement.scrollHeight : spec.y;
      return { x: clamp(x, margin, vw - margin), y, heading: spec.heading ?? dflHeading };
    }
    return null;
  }

  function layout() {
    vw = win.innerWidth; vh = win.innerHeight; scrollY = win.scrollY;
    anchors = (opts.path || []).map(resolveAnchor).filter(Boolean);
    if (!anchors.length) anchors = [{ x: vw * 0.82, y: vh * 0.4, heading: -20 }];
    pts = [];
    const swing = Math.min(vw * 0.22, 280);
    anchors.forEach((a, i) => {
      pts.push([a.x, a.y]);
      const b = anchors[i + 1];
      if (b) {
        let mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - vh * 0.1;
        if (Math.abs(b.x - a.x) < vw * 0.3) mx += (i % 2 ? 1 : -1) * swing; // loop out across the page
        pts.push([clamp(mx, size, vw - size), my]);
      }
    });
    keys = [];
    const maxScroll = Math.max(0, doc.documentElement.scrollHeight - vh);
    anchors.forEach((a, i) => {
      let k = a.y - vh * opts.readingLine;
      if (i && k <= keys[i - 1] + 1) k = keys[i - 1] + 1;
      keys.push(k);
    });
    // anchors too close to the page end: squeeze their keys into the scrollable range
    for (let i = keys.length - 1; i >= 0; i--) {
      const limit = maxScroll - (keys.length - 1 - i) * 40;
      if (keys[i] > limit) keys[i] = Math.max(limit, i ? keys[i - 1] + 1 : limit);
    }
  }

  function splineAt(u) {
    const n = pts.length;
    if (n === 1) return pts[0];
    u = clamp(u, 0, n - 1);
    const k = Math.min(n - 2, Math.floor(u));
    const t = u - k, t2 = t * t, t3 = t2 * t;
    const p0 = pts[Math.max(k - 1, 0)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(k + 2, n - 1)];
    const f = (i) => 0.5 * (2 * p1[i] + (-p0[i] + p2[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 + (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * t3);
    return [f(0), f(1)];
  }

  function uFromScroll(s) {
    const m = keys.length;
    if (m < 2 || s <= keys[0]) return 0;
    if (s >= keys[m - 1]) return 2 * (m - 1);
    let i = 0;
    while (i < m - 2 && s > keys[i + 1]) i++;
    const f = (s - keys[i]) / (keys[i + 1] - keys[i]);
    const eased = f * 0.45 + (f * f * (3 - 2 * f)) * 0.55; // linger a little near anchors
    return 2 * i + 2 * eased;
  }

  /* ---------- state ---------- */
  const st = {
    x: 0, y: 0, vx: 0, vy: 0,
    h: -20, roll: 0, alt: 0, wob: 0, hover: 0,
    mode: 'perched', land: 0,
    thF: 12, thH: 12, t: 0,
    hoverAt: null,
    flap: { mode: 'rest', phase: 0, left: 0, timer: 0, from: 12, to: 12, dur: 1, tt: 1, hold: 1.5, bob: 0 },
    freeze: null
  };
  let lastScrollT = -1e9;

  function nearestAnchorOnScreen(maxBand = true) {
    let best = -1, bd = Infinity;
    anchors.forEach((a, i) => {
      const sy = a.y - scrollY;
      if (maxBand && (sy < opts.insetTop + size * 0.45 + vh * 0.04 || sy > vh * 0.86)) return;
      const d = Math.hypot(a.x - st.x, a.y - st.y);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  function placeAtStart() {
    let i = nearestAnchorOnScreen(true);
    if (i < 0) {
      // nothing in view: pick the anchor whose scroll key is nearest
      let bd = Infinity;
      keys.forEach((k, j) => { const d = Math.abs(k - scrollY); if (d < bd) { bd = d; i = j; } });
    }
    const a = anchors[Math.max(0, i)];
    st.x = a.x; st.y = a.y; st.h = a.heading; st.land = Math.max(0, i);
    st.mode = 'perched'; st.alt = 0; st.wob = 0;
    st.flap.mode = 'rest';
  }

  /* ---------- wing rhythm ---------- */
  const UP = 0.56; // fraction of the cycle spent on the (slower) upstroke
  const warp = (p) => (p < UP ? 0.5 * p / UP : 0.5 + 0.5 * (p - UP) / (1 - UP));
  const stroke = (p, mid, amp) => mid - amp * Math.cos(2 * Math.PI * warp(p));
  const phaseFor = (th, mid, amp) => UP * Math.acos(clamp((mid - th) / amp, -1, 1)) / Math.PI;
  const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  function restTween(dt) {
    const F = st.flap;
    if (F.tt < F.dur) {
      F.tt = Math.min(F.dur, F.tt + dt);
      st.thF = lerp(F.from, F.to, easeIO(F.tt / F.dur));
      return;
    }
    F.hold -= dt;
    if (F.hold > 0) { st.thF += Math.sin(st.t * 1.3) * 0.02; return; }
    const open = st.thF < 40;
    F.from = st.thF;
    if (open) {
      // close up (sometimes only half-way, sometimes a quick flick)
      const r = Math.random();
      F.to = r < 0.2 ? 42 + Math.random() * 10 : 74 + Math.random() * 6;
      F.dur = r < 0.12 ? 0.22 : 0.7 + Math.random() * 0.5;
      F.hold = r < 0.12 ? 0.05 : 0.5 + Math.random() * 1.2;
    } else {
      F.to = 4 + Math.random() * 10;
      F.dur = 0.9 + Math.random() * 0.7;
      F.hold = 1.6 + Math.random() * 2.4;
    }
    F.tt = 0;
  }

  function updateFlap(dt, effort) {
    const F = st.flap;
    if (st.mode === 'perched') {
      if (F.mode !== 'rest') { F.mode = 'rest'; F.from = st.thF; F.to = 8; F.dur = 0.9; F.tt = 0; F.hold = 1.4 + Math.random(); }
      restTween(dt);
      F.bob = 0;
      return;
    }
    const mid = 27, amp = 40 + effort * 8;
    if (F.mode === 'rest') { F.mode = 'burst'; F.left = 4 + (Math.random() * 3 | 0); F.phase = phaseFor(st.thF, mid, amp); }
    if (F.mode === 'burst') {
      const freq = 4.6 + effort * 3.4;
      F.phase += freq * dt;
      if (F.phase >= 1) {
        F.phase -= 1;
        if (--F.left <= 0) {
          if (effort > 0.75 && Math.random() < 0.75) F.left = 2 + (Math.random() * 3 | 0);
          else { F.mode = 'glide'; F.timer = (0.3 + (1 - effort) * 0.85) * (0.6 + Math.random() * 0.8); }
        }
      }
      if (F.mode === 'burst') {
        st.thF = stroke(F.phase, mid, amp);
        F.bob = -Math.cos(2 * Math.PI * warp(F.phase));
      }
    }
    if (F.mode === 'glide') {
      F.timer -= dt;
      const g = 10 + 4 * Math.sin(st.t * 2.3);
      st.thF += (g - st.thF) * Math.min(1, dt * 6);
      F.bob *= 1 - Math.min(1, dt * 4);
      if (F.timer <= 0 || effort > 0.92) {
        F.mode = 'burst';
        F.left = 2 + (effort * 4 | 0) + (Math.random() * 2 | 0);
        F.phase = phaseFor(st.thF, mid, amp);
      }
    }
  }

  /* ---------- render ---------- */
  const dpr = () => win.devicePixelRatio || 1;
  const snap = (v) => Math.round(v * dpr()) / dpr();
  const persp = r2(size * 5.5);

  function render() {
    const F = st.flap;
    let thF = st.thF, thH = st.thH;
    if (st.freeze != null) { thF = st.freeze; thH = st.freeze * 0.95; }
    const alt = st.alt;
    let x = st.x, y = st.y - scrollY;
    if (st.mode === 'perched') { x = snap(x); y = snap(y); }
    const scale = 1 + alt * 0.07 + F.bob * 0.012 * alt;
    bf.style.transform = `translate3d(${r2(x)}px,${r2(y)}px,0) rotate(${r2(st.h)}deg) scale(${r2(scale * 1000) / 1000})`;
    const pitch = 10 + alt * 10;
    rig.style.transform = `perspective(${persp}px) rotateX(${r2(pitch)}deg) rotateY(${r2(st.roll)}deg)`;
    fr.node.style.transform = `rotateY(${r2(-thF)}deg) translateZ(0.6px)`;
    fl.node.style.transform = `rotateY(${r2(thF)}deg) translateZ(0.6px)`;
    hr.node.style.transform = `rotateY(${r2(-thH)}deg)`;
    hl.node.style.transform = `rotateY(${r2(thH)}deg)`;
    // lighting: light from upper-left; each wing catches it at a different angle
    const light = (th) => 0.04 + 0.5 * Math.exp(-Math.pow((th - 34) / 20, 2));
    const dark = (th) => clamp((th - 38) / 46, 0, 1) * 0.6;
    const thR = thF + st.roll, thL = thF - st.roll;
    fr.sheen.style.opacity = r2(light(thR) * 0.8);
    fl.sheen.style.opacity = r2(light(thL));
    hr.sheen.style.opacity = r2(light(thH + st.roll) * 0.7);
    hl.sheen.style.opacity = r2(light(thH - st.roll) * 0.85);
    fr.shade.style.opacity = r2(dark(thR));
    fl.shade.style.opacity = r2(dark(thL) * 0.85);
    hr.shade.style.opacity = r2(dark(thH + st.roll));
    hl.shade.style.opacity = r2(dark(thH - st.roll) * 0.85);
    // cast shadow: projected wing width ≈ cos(angle); offset grows with altitude
    const proj = clamp((Math.cos(thF * Math.PI / 180) + Math.cos(thH * Math.PI / 180)) / 2, 0.12, 1);
    const ox = size * (0.05 + alt * 0.22), oy = size * (0.08 + alt * 0.34);
    shadow.style.transform = `translate3d(${r2(x + ox)}px,${r2(y + oy)}px,0) rotate(${r2(st.h)}deg) scale(${r2(proj * (1 - alt * 0.08))},${r2(1 - alt * 0.08)})`;
    shadow.style.opacity = r2(0.24 - alt * 0.13);
  }

  /* ---------- simulation ---------- */
  let raf = 0, lastNow = 0, running = false, lastSim = 0;

  function tick(now) {
    raf = win.requestAnimationFrame(tick);
    step(now);
  }

  function step(now) {
    let dt = (now - lastNow) / 1000;
    lastNow = now;
    if (!(dt > 0)) dt = 1 / 60;
    dt = Math.min(dt, 1 / 20);
    st.t += dt;
    const idle = now - lastScrollT;

    if (st.mode === 'fly' && idle > 520) {
      const i = nearestAnchorOnScreen(true);
      if (i >= 0) { st.mode = 'land'; st.land = i; }
    }

    let tx, ty, k, c, wobTarget;
    if (st.mode === 'fly') {
      [tx, ty] = splineAt(uFromScroll(scrollY));
      k = 30; c = 8.6; wobTarget = 1;
      const hovering = idle > 520;
      if (hovering && !st.hoverAt) {
        // nothing to land on: drift to the nearer page gutter instead of hanging over the text
        const sx = st.x < vw / 2 ? size * 0.7 : vw - size * 0.7;
        st.hoverAt = [sx, scrollY + clamp(st.y - scrollY, vh * 0.25, vh * 0.65)];
      } else if (!hovering) st.hoverAt = null;
      if (st.hoverAt) { tx = st.hoverAt[0]; ty = st.hoverAt[1]; k = 6; c = 4.2; }
      st.hover += ((hovering ? 1 : 0) - st.hover) * Math.min(1, dt * 1.5);
    } else {
      const a = anchors[st.land] || anchors[0];
      tx = a.x; ty = a.y; k = 11; c = 6.4; wobTarget = 0; st.hover = 0;
    }
    st.wob += (wobTarget - st.wob) * Math.min(1, dt * (wobTarget ? 1.2 : 2.6));
    const W = st.wob * (1 + st.hover * 0.8), T = st.t;
    tx += size * 0.42 * W * (Math.sin(T * 1.13) * 0.62 + Math.sin(T * 2.41 + 1.3) * 0.38);
    ty += size * 0.3 * W * (Math.sin(T * 1.71 + 2.1) * 0.6 + Math.sin(T * 0.77 + 0.4) * 0.4);
    if (st.mode === 'land') {
      // final approach: drop in from slightly above so it "alights"
      const d = Math.hypot(tx - st.x, ty - st.y);
      ty -= Math.min(d, size * 0.6) * 0.35;
    }
    tx = clamp(tx, size * 0.55, vw - size * 0.55);

    if (st.mode === 'perched') {
      st.x = tx; st.y = ty; st.vx = st.vy = 0;
    } else {
      const ax = k * (tx - st.x) - c * st.vx;
      const ay = k * (ty - st.y) - c * st.vy;
      st.vx += ax * dt; st.vy += ay * dt;
      const sp = Math.hypot(st.vx, st.vy), cap = 2200;
      if (sp > cap) { st.vx *= cap / sp; st.vy *= cap / sp; }
      st.x += st.vx * dt; st.y += st.vy * dt;
      // never lose the guide off-screen for long: re-enter from the edge
      const top = scrollY + opts.insetTop - size * 0.25, bot = scrollY + vh + size * 0.25;
      if (st.y < top) st.y = top;
      if (st.y > bot) st.y = bot;
    }

    const speed = Math.hypot(st.vx, st.vy);
    const dist = Math.hypot(tx - st.x, ty - st.y);
    if (st.mode === 'land') {
      const a = anchors[st.land];
      if (Math.hypot(a.x - st.x, a.y - st.y) < 2.2 && speed < 30) st.mode = 'perched';
    }

    // heading follows travel; settles to the perch pose near the anchor
    let desired = st.h;
    if (st.mode !== 'perched' && speed > 35) desired = Math.atan2(st.vx, -st.vy) * 180 / Math.PI;
    if (st.mode === 'land') {
      const a = anchors[st.land];
      const w = clamp(1 - Math.hypot(a.x - st.x, a.y - st.y) / (size * 1.2), 0, 1);
      desired = desired + wrapDeg(a.heading - desired) * w;
    } else if (st.mode === 'perched') desired = (anchors[st.land] || anchors[0]).heading;
    const diff = wrapDeg(desired - st.h);
    const dh = diff * Math.min(1, dt * (st.mode === 'perched' ? 3 : 4.2));
    st.h = wrapDeg(st.h + dh);
    const angVel = dh / dt;
    st.roll += (clamp(angVel * 0.1, -30, 30) - st.roll) * Math.min(1, dt * 5);

    st.alt += ((st.mode === 'perched' ? 0 : 1) - st.alt) * Math.min(1, dt * (st.mode === 'perched' ? 4 : 2));

    const effort = st.mode === 'perched' ? 0 : clamp(dist / (size * 1.3) + speed / 1100 + (st.mode === 'land' ? 0.15 : 0), 0, 1);
    updateFlap(dt, effort);
    st.thH += (st.thF * 0.94 - st.thH) * Math.min(1, dt * 24); // hindwing trails the forewing
    render();
  }

  function wrapDeg(a) { a = ((a + 180) % 360 + 360) % 360 - 180; return a; }

  function start() {
    if (running || reduced) return;
    running = true;
    lastNow = performance.now();
    raf = win.requestAnimationFrame(tick);
  }
  function stop() { running = false; win.cancelAnimationFrame(raf); }

  /* ---------- events ---------- */
  function onScroll() {
    scrollY = win.scrollY;
    if (reduced) { render(); return; }
    lastScrollT = Math.max(performance.now(), lastSim);
    if (st.mode !== 'fly') {
      st.mode = 'fly';
      st.flap.mode = 'burst'; st.flap.left = 4 + (Math.random() * 3 | 0);
      st.flap.phase = phaseFor(st.thF, 27, 46);
      st.vy -= size * 2; // little hop on take-off
    }
  }
  let resizeTimer = 0;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { layout(); if (reduced) { placeAtStart(); render(); } }, 120);
  }
  function onVisibility() { if (doc.hidden) stop(); else start(); }

  let reduced = !!mqReduce.matches;
  function applyMotionPref() {
    reduced = !!mqReduce.matches;
    if (reduced) {
      stop();
      placeAtStart();
      st.thF = st.thH = 14; st.roll = 0; st.flap.bob = 0;
      render();
    } else start();
  }

  win.addEventListener('scroll', onScroll, { passive: true });
  win.addEventListener('resize', onResize);
  doc.addEventListener('visibilitychange', onVisibility);
  if (mqReduce.addEventListener) mqReduce.addEventListener('change', applyMotionPref);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  if (ro) ro.observe(doc.body);
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(() => { if (root.isConnected) onResize(); });

  layout();
  placeAtStart();
  render();
  applyMotionPref();
  if (doc.hidden) stop();

  return {
    destroy() {
      stop();
      clearTimeout(resizeTimer);
      win.removeEventListener('scroll', onScroll);
      win.removeEventListener('resize', onResize);
      doc.removeEventListener('visibilitychange', onVisibility);
      if (mqReduce.removeEventListener) mqReduce.removeEventListener('change', applyMotionPref);
      if (ro) ro.disconnect();
      root.remove();
    },
    /** @internal debugging hooks for the lab page */
    _debug: {
      state: st,
      freeze(angle) { st.freeze = angle; render(); },
      /** advance the simulation synchronously (for headless inspection) */
      advance(ms, fps = 60) {
        const frames = Math.round(ms / (1000 / fps));
        if (win.scrollY !== scrollY) onScroll();
        let t = Math.max(lastSim, performance.now());
        for (let i = 0; i < frames; i++) { t += 1000 / fps; lastSim = t; step(t); }
        lastNow = performance.now();
      },
      scrolled() { onScroll(); }
    }
  };
}
