/* Living-painting hero: Monet "The Water-Lily Pond" (1899, public domain) + cut-out + butterfly punch-through.
   Single WebGL2 canvas, no libraries. Public API: window.HeroIntro = { progress(p, instant), auto(), p, ready }.
   Query: ?p=0.4 (fixed progress)  ?t=12 (frozen time)  ?still (reduced-motion look) */
(() => {
'use strict';
const Q = new URLSearchParams(location.search);
const HB = new URL('./', (document.currentScript && document.currentScript.src) || location.href).href;   // assets are resolved against this script, so the hero works from any folder / domain
const asset = f => HB + f;
const REDUCE = Q.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const canvas = document.getElementById('hero-canvas');
const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
const textEl = document.getElementById('hero-text');
const hintEl = document.getElementById('scroll-hint');
const slotEl = document.getElementById('journey-slot');
if (!gl) { canvas.style.display = 'none'; document.body.style.background = '#2c5a36 url(' + asset('plate_16x9_1200.webp') + ') center/cover'; return; }
const smooth = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
const hashf = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/* ---------------- shaders ---------------- */
const COMMON = `#version 300 es
precision highp float;
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x), mix(hash12(i+vec2(0,1)),hash12(i+vec2(1,1)),f.x), f.y); }
float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<3;i++){ s+=a*vnoise(p); p=p*2.03+17.1; a*=.5; } return s; }
// shared wind: slow soft gusts (0.25 .. 1.0). Willows, grass and the hijab all use this.
float gust(float t){ float g=sin(t*.37)*.5+.5; g*=g; float h=sin(t*.91+1.7)*.5+.5; return .25+.55*g+.2*h*h; }
float windWave(vec2 p, float t){ return (sin(p.x*7.+p.y*2.-t*1.3)*.6 + sin(p.x*19.-t*2.1+p.y*5.)*.4) * gust(t); }
`;
const PLATE_VS = COMMON + `
in vec2 aPos; in vec2 aCent; in vec3 aRnd; in vec3 aBary;
uniform vec2 uRes, uImpact, uShake; uniform float uP, uMaxD;
out vec2 vS; out vec3 vBary; out float vSep, vCrack, vAlpha;
void main(){
  float d = length(aCent-uImpact)/uMaxD;
  float front = mix(-.15, 1.25, smoothstep(.27,.50,uP));
  float crack = clamp((front-d)/.10,0.,1.);
  float st = .34 + .20*d + aRnd.x*.06;
  float s = clamp((uP-st)/.34,0.,1.);
  float e = s*s*(3.-2.*s);
  vec2 dir = normalize(aCent-uImpact+vec2(1e-3));
  vec2 loc = aPos-aCent;
  float ang = (aRnd.y-.5)*5.*e; float cs=cos(ang), sn=sin(ang);
  loc = vec2(cs*loc.x-sn*loc.y, sn*loc.x+cs*loc.y);
  loc.x *= cos((aRnd.z-.5)*3.*e);
  loc.y += (aRnd.z-.5)*loc.x*abs(loc.x)*.012*e;   // slight curl
  float zoom = 1.+e*(1.+2.2*aRnd.x);
  vec2 c = aCent + dir*e*uMaxD*.45*(.4+aRnd.z) + (aRnd.yz-.5)*3.5*crack*(1.-e);
  vec2 ctr = uRes*.5;
  c = ctr + (c-ctr)*zoom;
  vec2 pos = c + loc*zoom + uShake;
  gl_Position = vec4(pos.x/uRes.x*2.-1., 1.-pos.y/uRes.y*2., 0., 1.);
  vS = aPos/uRes; vBary = aBary; vSep = e; vCrack = crack; vAlpha = 1.-smoothstep(.5,1.,s);
}`;
const PLATE_FS = COMMON + `
uniform sampler2D uPlate, uMask;
uniform vec2 uRes, uPar; uniform float uTime, uAspect, uZoom, uMotion;
in vec2 vS; in vec3 vBary; in float vSep, vCrack, vAlpha;
out vec4 o;
vec2 coverUV(vec2 s){
  float sa = uRes.x/uRes.y;
  vec2 sc = sa>uAspect ? vec2(1., uAspect/sa) : vec2(sa/uAspect, 1.);
  return (s-.5)/uZoom*sc + .5;
}
void main(){
  float e = min(vBary.x, min(vBary.y, vBary.z));
  if (vSep > .01 && e < vSep*.07*vnoise(vS*vec2(260.,180.))) discard;
  float t = uTime;
  vec2 uv0 = coverUV(vS);
  float depth = texture(uMask, uv0).a;
  vec2 uv = uv0 + uPar*(depth-.42)*.022;               // depth parallax
  vec4 m = texture(uMask, uv);
  float R = m.r, G = m.g, B = m.b, stab = 1.-B;
  float near = smoothstep(.30,1.,uv.y);
  vec2 d = vec2(0.);
  // water: horizontal ripples (stronger toward the viewer) + a hint of vertical shear
  float rip = sin(uv.y*260.+t*1.1+fbm(uv*vec2(3.,30.)+t*.05)*6.)*.0006 + sin(uv.y*110.-t*.7+uv.x*4.)*.0009;
  d.x += rip*(.5+near)*R;
  d.y += sin(uv.x*60.+t*.8+uv.y*40.)*.00022*R;
  // willows + grass: soft gusts, with a finer flutter
  float sway = windWave(uv, t);
  float flut = vnoise(uv*vec2(70.,45.)+vec2(t*1.4,t*.7))-.5;
  d += vec2(sway*.0030 + flut*.0011*gust(t), sway*.0007)*G*(.55+.45*(1.-uv.y));
  d *= stab*uMotion;                                      // the bridge and lily flowers never move
  vec3 col = texture(uPlate, uv+d, vSep*2.2).rgb;
  // reflection shimmer: stretched horizontal glints on the water
  float sh = smoothstep(.56,.86, fbm(vec2(uv.x*5., uv.y*150.+t*.5)));
  col += sh*R*stab*vec3(.52,.60,.48)*.11*(.4+near)*uMotion;
  // drifting dappled light
  float dap = fbm(uv*vec2(4.,3.5)+vec2(t*.02,-t*.015))*.7 + vnoise(uv*vec2(9.,7.)+vec2(-t*.03,t*.02))*.3;
  float li = smoothstep(.3,.75,dap);
  col *= 1.-.05*uMotion + .13*li*uMotion;
  col += vec3(.07,.06,.015)*li*.32*uMotion;
  col *= mix(1., .86, smoothstep(.45,1.05,length(vS-.5)*1.45));
  // torn canvas: thin paler rim like dried paint, soft painterly edge
  float fw = fwidth(e);
  float rimm = 1.-smoothstep(fw*1.2, fw*5.5+.02, e);
  col = mix(col, col*1.18+vec3(.07,.06,.03), rimm*vCrack*.75);
  col *= 1.-(1.-smoothstep(0.,fw*1.5,e))*vCrack*.25;
  float soft = smoothstep(0., fw*2.5+.035*vSep, e);
  col += (hash12(gl_FragCoord.xy+fract(t)*60.)-.5)*.012;
  float al = vAlpha*mix(1.,soft,vSep);
  o = vec4(col*al, al);
}`;
const FULL_VS = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2)); gl_Position = vec4(p*2.-1., 0., 1.); }`;
const CRACK_FS = COMMON + `
uniform vec2 uRes, uImpact; uniform float uP, uMaxD, uTime;
out vec4 o;
void main(){
  vec2 pix = vec2(gl_FragCoord.x, uRes.y-gl_FragCoord.y);
  float r = length(pix-uImpact)/uMaxD;
  float flash = exp(-r*9.)*smoothstep(.255,.285,uP)*(1.-smoothstep(.29,.42,uP));
  o = vec4(vec3(.95,.8,1.)*flash*.9, flash*.9);
}`;
// warm golden light glowing through the gaps, behind the fragments
const GOLD_FS = COMMON + `
uniform vec2 uRes, uImpact; uniform float uP, uMaxD, uTime;
out vec4 o;
void main(){
  vec2 pix = vec2(gl_FragCoord.x, uRes.y-gl_FragCoord.y);
  float r = length(pix-uImpact)/uMaxD;
  float A = smoothstep(.26,.36,uP)*(1.-smoothstep(.62,.9,uP));
  float n = vnoise(pix*.004+uTime*.1);
  vec3 c = mix(vec3(1.,.82,.4), vec3(.78,.42,.16), smoothstep(0.,.9,r+n*.15));
  float a = A*(.55+.45*exp(-r*2.5));
  o = vec4(c*a, a);
}`;
const ASIM_VS = COMMON + `
in vec2 aQ;
uniform vec4 uRect; uniform vec2 uRes, uShift, uShake; uniform sampler2D uHij;
uniform float uTime, uP, uShadow;
out vec2 vUv;
void main(){
  float t = uTime;
  float hm = textureLod(uHij, aQ, 0.).r;
  // free edges move most: far from the face and toward the lower drape
  float freeEdge = smoothstep(.08,.75,length((aQ-vec2(.46,.18))*vec2(1.,.9)));
  float w = hm*(.10+.90*freeEdge);
  float sway = windWave(aQ*vec2(1.6,1.), t) + sin(t*2.3+aQ.y*6.)*.18*gust(t);
  vec2 pos = uRect.xy + aQ*uRect.zw;
  pos.x += w*(sway*.020+.004*gust(t))*uRect.z;
  pos.y += w*abs(sway)*.006*uRect.w;
  pos += uShift;
  if (uShadow > .5) pos += vec2(.020,.018)*uRect.w;
  float ex = smoothstep(.45,.65,uP);
  pos.y -= ex*.09*uRes.y;
  vec2 ctr = uRes*.5; pos = ctr+(pos-ctr)*(1.+ex*.05) + uShake;
  gl_Position = vec4(pos.x/uRes.x*2.-1., 1.-pos.y/uRes.y*2., 0., 1.);
  vUv = aQ;
}`;
const ASIM_FS = COMMON + `
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uAlpha, uShadow, uTime, uExit;
in vec2 vUv; out vec4 o;
void main(){
  if (uShadow > .5) {                                  // soft cast shadow on the painting
    float a = textureLod(uTex, vUv, 3.).a;
    float k = a*.34*uAlpha;
    o = vec4(vec3(.02,.07,.04)*k, k); return;
  }
  vec4 c = texture(uTex, vUv);                          // premultiplied
  float a1 = texture(uTex, vUv+vec2(1.,-1.)*uTexel*5.).a;   // painterly warm rim on the lit (upper right) edge
  float rim = c.a*(1.-a1);
  vec3 rgb = c.rgb;
  rgb = mix(rgb, rgb*vec3(.97,1.,.95), .3);   // sit in the painting's light
  rgb = mix(rgb, rgb*vec3(1.03,1.0,.80), rim*.6);
  rgb += (hash12(gl_FragCoord.xy)-.5)*.012*c.a;
  rgb += c.a*uExit*vec3(1.,.96,.85)*.7;                 // soft white glow as she leaves
  o = vec4(min(rgb*uAlpha, vec3(c.a*uAlpha)), c.a*uAlpha);
}`;
const PART_VS = `#version 300 es
in vec2 aP; in float aSize; in float aRot; in vec4 aCol; in float aKind;
uniform vec2 uRes; out vec4 vCol; out float vRot, vKind;
void main(){ gl_Position = vec4(aP.x/uRes.x*2.-1., 1.-aP.y/uRes.y*2., 0., 1.); gl_PointSize = aSize; vCol = aCol; vRot = aRot; vKind = aKind; }`;
const PART_FS = `#version 300 es
precision highp float;
in vec4 vCol; in float vRot, vKind; out vec4 o;
void main(){
  vec2 c = gl_PointCoord-.5; float a;
  if (vKind < .5) a = exp(-dot(c,c)*20.);
  else if (vKind < 1.5) { float cs=cos(vRot), sn=sin(vRot); vec2 q = vec2(cs*c.x-sn*c.y, sn*c.x+cs*c.y);
    float d = length(q/vec2(.5,.2))-1.; a = 1.-smoothstep(-.1,.1,d); a *= .75+.25*smoothstep(-.5,.5,q.x); }
  else { a = exp(-dot(c,c)*34.) + .55*exp(-abs(c.x)*55.)*exp(-abs(c.y)*5.) + .55*exp(-abs(c.y)*55.)*exp(-abs(c.x)*5.); a = min(a,1.); }
  float al = vCol.a*a; o = vec4(vCol.rgb*al, al*(vKind>1.5?.35:1.));
}`;
const BF_VS = `#version 300 es
in vec2 aP; in vec2 aUV; in vec2 aKA; uniform vec2 uRes; out vec2 vUV; out vec2 vKA;
void main(){ gl_Position = vec4(aP.x/uRes.x*2.-1., 1.-aP.y/uRes.y*2., 0., 1.); vUV = aUV; vKA = aKA; }`;
const BF_FS = `#version 300 es
precision highp float;
uniform sampler2D uWing; in vec2 vUV; in vec2 vKA; out vec4 o;
void main(){
  if (vKA.x < .5) { vec4 c = texture(uWing, vUV); o = c*vKA.y; }
  else { float d = length(vUV); float a = 1.-smoothstep(.7,1.,d); vec3 c = mix(vec3(.12,.05,.28), vec3(.35,.2,.6), vUV.x*.5+.5); o = vec4(c*a*vKA.y, a*vKA.y); }
}`;

function prog(vs, fs) {
  const mk = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) + '\n' + s.split('\n').map((l, i) => (i + 1) + ' ' + l).join('\n')); return sh; };
  const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const U = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; U[nm] = gl.getUniformLocation(p, nm); }
  p.U = U; p.A = n2 => gl.getAttribLocation(p, n2); return p;
}
let PL, CR, GD, AS, PT, BF;
try { PL = prog(PLATE_VS, PLATE_FS); CR = prog(FULL_VS, CRACK_FS); GD = prog(FULL_VS, GOLD_FS); AS = prog(ASIM_VS, ASIM_FS); PT = prog(PART_VS, PART_FS); BF = prog(BF_VS, BF_FS); }
catch (e) { console.error(e); return; }

/* ---------------- assets ---------------- */
async function bmp(url, opts) { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return createImageBitmap(await r.blob(), opts); }
function tex(bitmap, { mips = true } = {}) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  if (mips) gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
const portrait = () => innerWidth / innerHeight < 0.8;
const T = {};      // textures
let plateAspect = 16 / 9, asimAspect = 1;
async function load() {
  const port = portrait();
  const small = Math.min(innerWidth, 2400) * Math.min(devicePixelRatio || 1, 1.5) <= 1300;
  const plateUrl = port ? 'plate_9x16.webp' : small ? 'plate_16x9_1200.webp' : 'plate_16x9_2400.webp';
  plateAspect = port ? 9 / 16 : 16 / 9;
  const raw = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  const [plate, mask] = await Promise.all([bmp(asset(plateUrl), raw), bmp(asset(port ? 'mask_9x16.webp' : 'mask_16x9.webp'), raw)]);
  T.plate = tex(plate); T.mask = tex(mask, { mips: false });
  const pm = { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' };
  let a, h;
  try { [a, h] = await Promise.all([bmp(asset('asim.webp'), pm), bmp(asset('asim_hijab_mask.webp'), raw)]); }
  catch (e) { [a, h] = await Promise.all([bmp('asim_placeholder.png', pm), bmp('asim_placeholder_hijab_mask.png', raw)]); }
  asimAspect = a.width / a.height; T.asimSize = [a.width, a.height];
  T.asim = tex(a); T.hij = tex(h, { mips: false });
  T.wing = makeWing();
}
function makeWing() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
  const fore = new Path2D('M6 120 C10 20 120 -5 252 18 C250 80 190 130 6 126 Z');
  const hind = new Path2D('M6 120 C130 125 230 150 210 205 C180 250 80 245 6 150 Z');
  const g = x.createLinearGradient(0, 0, 256, 0); g.addColorStop(0, '#a56cff'); g.addColorStop(.45, '#6a35d6'); g.addColorStop(1, '#2a1078');
  const hl = x.createRadialGradient(70, 110, 4, 70, 110, 120); hl.addColorStop(0, 'rgba(255,170,230,.55)'); hl.addColorStop(1, 'rgba(255,170,230,0)');
  for (const p of [fore, hind]) {
    x.fillStyle = g; x.fill(p);
    x.save(); x.clip(p); x.fillStyle = hl; x.fillRect(0, 0, 256, 256); x.strokeStyle = 'rgba(225,205,255,.38)'; x.lineWidth = 1.5;
    for (let i = 0; i < 9; i++) { x.beginPath(); x.moveTo(6, 123); x.quadraticCurveTo(100, 20 + i * 24, 250, -10 + i * 30); x.stroke(); }
    x.fillStyle = 'rgba(255,250,255,.85)';
    for (let i = 0; i < 9; i++) { const a = i / 8; x.beginPath(); x.arc(150 + a * 90, p === fore ? 18 + a * 34 : 200 - Math.sin(a * 3) * 22 + a * 8, 3.2 - a * 1.2, 0, 7); x.fill(); }
    x.restore(); x.lineWidth = 4; x.strokeStyle = '#1a0847'; x.stroke(p);
  }
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

/* ---------------- geometry ---------------- */
const LOWDEV = (navigator.deviceMemory && navigator.deviceMemory < 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);   // weak device: render at CSS resolution

let W = 1, H = 1, DPR = 1, K = 1, dirty = true;
const shard = { vao: null, buf: null, count: 0 };
let asimVAO, asimCount, partVAO, partBuf, bfVAO, bfBuf;
const impactN = () => portrait() ? [.5, .40] : [.72, .40];
let impact = [0, 0], maxD = 1;

function buildShards() {
  const ang = -.38, ca = Math.cos(ang), sa = Math.sin(ang);
  const cw = 170 * K, ch = 30 * K, R = Math.hypot(W, H) / 2 + cw, cx = W / 2, cy = H / 2;
  const nI = Math.ceil(R * 2 / cw) + 2, nJ = Math.ceil(R * 2 / ch) + 2;
  const vx = [], row = nI + 1;
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let j = 0; j <= nJ; j++) for (let i = 0; i <= nI; i++) {
    const lx = (i - nI / 2 + (rnd() - .5) * .55) * cw, ly = (j - nJ / 2 + (rnd() - .5) * .55) * ch;
    vx.push([cx + ca * lx - sa * ly, cy + sa * lx + ca * ly]);
  }
  const out = [];
  const tri = (a, b, c) => {
    const xs = [a[0], b[0], c[0]], ys = [a[1], b[1], c[1]];
    if (Math.max(...xs) < -cw || Math.min(...xs) > W + cw || Math.max(...ys) < -cw || Math.min(...ys) > H + cw) return;
    const cxm = (xs[0] + xs[1] + xs[2]) / 3, cym = (ys[0] + ys[1] + ys[2]) / 3, r = [rnd(), rnd(), rnd()];
    [a, b, c].forEach((p, k) => out.push(p[0], p[1], cxm, cym, r[0], r[1], r[2], k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0));
  };
  for (let j = 0; j < nJ; j++) for (let i = 0; i < nI; i++) {
    const a = vx[j * row + i], b = vx[j * row + i + 1], c = vx[(j + 1) * row + i], d = vx[(j + 1) * row + i + 1];
    if ((i + j) & 1) { tri(a, b, c); tri(b, d, c); } else { tri(a, b, d); tri(a, d, c); }
  }
  const f = new Float32Array(out);
  gl.bindVertexArray(shard.vao); gl.bindBuffer(gl.ARRAY_BUFFER, shard.buf); gl.bufferData(gl.ARRAY_BUFFER, f, gl.STATIC_DRAW);
  shard.count = f.length / 10;
}
function initGeometry() {
  shard.vao = gl.createVertexArray(); shard.buf = gl.createBuffer();
  gl.bindVertexArray(shard.vao); gl.bindBuffer(gl.ARRAY_BUFFER, shard.buf);
  [['aPos', 2, 0], ['aCent', 2, 2], ['aRnd', 3, 4], ['aBary', 3, 7]].forEach(([n, s, o]) => { const l = PL.A(n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, gl.FLOAT, false, 40, o * 4); });
  // professor mesh grid (the hijab deformation lives in the vertex shader)
  const nx = 28, ny = 28, v = [], idx = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v.push(i / nx, j / ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i; idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1); }
  asimVAO = gl.createVertexArray(); gl.bindVertexArray(asimVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  const l = AS.A('aQ'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 8, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW); asimCount = idx.length;
  // particles: x,y,size,rot,r,g,b,a,kind
  partVAO = gl.createVertexArray(); gl.bindVertexArray(partVAO); partBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
  [['aP', 2, 0], ['aSize', 1, 2], ['aRot', 1, 3], ['aCol', 4, 4], ['aKind', 1, 8]].forEach(([n, s, o]) => { const q = PT.A(n); gl.enableVertexAttribArray(q); gl.vertexAttribPointer(q, s, gl.FLOAT, false, 36, o * 4); });
  bfVAO = gl.createVertexArray(); gl.bindVertexArray(bfVAO); bfBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bfBuf);
  [['aP', 2, 0], ['aUV', 2, 2], ['aKA', 2, 4]].forEach(([n, s, o]) => { const q = BF.A(n); gl.enableVertexAttribArray(q); gl.vertexAttribPointer(q, s, gl.FLOAT, false, 24, o * 4); });
  gl.bindVertexArray(null);
}
function resize() {
  DPR = Math.min(devicePixelRatio || 1, portrait() ? 2 : 1.5, LOWDEV ? 1 : 9);
  W = canvas.width = Math.max(2, Math.round(innerWidth * DPR)); H = canvas.height = Math.max(2, Math.round(innerHeight * DPR));
  K = Math.min(W, H) / 900;
  const im = impactN(); impact = [im[0] * W, im[1] * H];
  maxD = Math.max(Math.hypot(impact[0], impact[1]), Math.hypot(W - impact[0], impact[1]), Math.hypot(impact[0], H - impact[1]), Math.hypot(W - impact[0], H - impact[1]));
  if (shard.vao) buildShards();
  dirty = true;
}

/* ---------------- state ---------------- */
let pTarget = Q.has('p') ? +Q.get('p') : 0, pCur = pTarget, manual = Q.has('p');
const par = [0, 0], parT = [0, 0];
const tFreeze = Q.has('t') ? +Q.get('t') : null, t0 = performance.now();
let tLast = t0, onprogress = null;
const scrollP = () => Math.min(1, Math.max(0, scrollY / (innerHeight * 1.2)));
addEventListener('scroll', () => { if (!manual) { pTarget = scrollP(); dirty = true; } }, { passive: true });
addEventListener('pointermove', e => { parT[0] = e.clientX / innerWidth * 2 - 1; parT[1] = e.clientY / innerHeight * 2 - 1; }, { passive: true });
addEventListener('deviceorientation', e => { if (e.gamma == null) return; parT[0] = Math.max(-1, Math.min(1, e.gamma / 28)); parT[1] = Math.max(-1, Math.min(1, ((e.beta || 45) - 50) / 28)); }, { passive: true });
addEventListener('resize', resize);
window.HeroIntro = {
  progress(p, instant) { manual = true; pTarget = Math.min(1, Math.max(0, +p)); if (instant) pCur = pTarget; dirty = true; },
  auto() { manual = false; pTarget = scrollP(); },
  get p() { return pCur; },
  set onprogress(f) { onprogress = f; },
  ready: null,
};

/* ---------------- butterflies ---------------- */
// path keys: [u, x, y, scale] in normalized screen units; u = progress/0.28 (impact at u = 1)
function pathKeys() {
  const [ix, iy] = impactN();
  return portrait()
    ? [[0, -.3, 1.15, 2.0], [.35, .05, .85, 1.5], [.7, .3, .6, 1.0], [1, ix, iy, .6], [1.35, ix + .08, iy - .14, .38], [1.8, ix + .02, iy - .4, .18]]
    : [[0, -.18, 1.12, 2.2], [.35, .14, .8, 1.6], [.7, .45, .64, 1.05], [1, ix, iy, .6], [1.35, ix + .06, iy - .16, .38], [1.8, ix + .02, iy - .42, .18]];
}
const crom = (p0, p1, p2, p3, t) => { const t2 = t * t, t3 = t2 * t; return .5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3); };
function pathAt(keys, u) {
  u = Math.min(1.8, Math.max(0, u)); let i = 0; while (i < keys.length - 2 && u > keys[i + 1][0]) i++;
  const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(keys.length - 1, i + 2)];
  const t = (u - k1[0]) / (k2[0] - k1[0]);
  return [crom(k0[1], k1[1], k2[1], k3[1], t), crom(k0[2], k1[2], k2[2], k3[2], t), crom(k0[3], k1[3], k2[3], k3[3], t)];
}
const GUIDES = [{ delay: 0, size: 1, off: [0, 0], phase: 0, trail: 24 }, { delay: .14, size: .5, off: [-.07, .08], phase: 2, trail: 12 }, { delay: .22, size: .4, off: [.08, .05], phase: 4, trail: 10 }];
const bfData = new Float32Array(3 * 18 * 6), partData = new Float32Array(9 * 400);
const fps = { n: 0, t: performance.now() };

/* ---------------- frame ---------------- */
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (now - tLast) / 1000); tLast = now;
  if (!manual) pTarget = scrollP();
  if (REDUCE) pCur = pTarget;
  else if (Math.abs(pTarget - pCur) > 1e-4) pCur += (pTarget - pCur) * (1 - Math.exp(-dt * 9));
  else pCur = pTarget;
  par[0] += (parT[0] - par[0]) * (1 - Math.exp(-dt * 3)); par[1] += (parT[1] - par[1]) * (1 - Math.exp(-dt * 3));
  if (REDUCE && !dirty) return;
  const t = REDUCE ? 3 : (tFreeze != null ? tFreeze : (now - t0) / 1000);
  const p = REDUCE ? 0 : pCur;
  if (onprogress) onprogress(pCur);
  const done = REDUCE ? pCur >= 1 : p >= .999;
  canvas.style.display = done ? 'none' : 'block';
  if (REDUCE) { const o = 1 - smooth(.05, .9, pCur); canvas.style.opacity = o; textEl.style.opacity = o; hintEl.style.opacity = o; }
  else { textEl.style.opacity = 1 - smooth(.04, .24, p); textEl.style.transform = `translateY(${-smooth(0, .3, p) * 24}px)`; hintEl.style.opacity = 1 - smooth(0, .05, p); }
  slotEl.style.visibility = (window.HeroIntro.keepSlot || (REDUCE ? pCur > .02 : p > .3)) ? 'visible' : 'hidden';   // keepSlot: the page's way back into the hero keeps the journey underneath
  dirty = false;
  if (done) return;

  let U;
  gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const sk = (p > .27 ? Math.exp(-Math.abs(p - .285) * 55) : 0) * 9 * K;
  const shake = REDUCE ? [0, 0] : [Math.sin(t * 91) * sk, Math.cos(t * 83) * sk];
  const zoom = 1.07 + (REDUCE ? 0 : .018 * Math.sin(t * .22) + smooth(0, .28, p) * .035);
  const motion = REDUCE ? 0 : 1;

  if (!REDUCE && p > .26 && p < .9) {
    gl.useProgram(GD); U = GD.U; gl.uniform2f(U.uRes, W, H); gl.uniform2f(U.uImpact, impact[0], impact[1]); gl.uniform1f(U.uP, p); gl.uniform1f(U.uMaxD, maxD); gl.uniform1f(U.uTime, t);
    gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  // 1. painting (intact until the punch, then brushstroke shards)
  gl.useProgram(PL); U = PL.U;
  gl.uniform2f(U.uRes, W, H); gl.uniform2f(U.uImpact, impact[0], impact[1]); gl.uniform2f(U.uShake, shake[0], shake[1]);
  gl.uniform1f(U.uP, p); gl.uniform1f(U.uMaxD, maxD); gl.uniform2f(U.uPar, -par[0], -par[1]);
  gl.uniform1f(U.uTime, t); gl.uniform1f(U.uAspect, plateAspect); gl.uniform1f(U.uZoom, zoom); gl.uniform1f(U.uMotion, motion);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.plate); gl.uniform1i(U.uPlate, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.mask); gl.uniform1i(U.uMask, 1);
  gl.bindVertexArray(shard.vao); gl.drawArrays(gl.TRIANGLES, 0, shard.count);

  // 2. cracks + impact flash
  if (!REDUCE && p > .25 && p < .45) {
    gl.useProgram(CR); U = CR.U; gl.uniform2f(U.uRes, W, H); gl.uniform2f(U.uImpact, impact[0], impact[1]); gl.uniform1f(U.uP, p); gl.uniform1f(U.uMaxD, maxD); gl.uniform1f(U.uTime, t);
    gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // 3. the professor: cast shadow, then the cut-out with moving hijab
  const intro = (tFreeze != null || Q.has('p') || REDUCE) ? 1 : smooth(0, 1.4, (now - t0) / 1000 - .2);
  const alpha = REDUCE ? 1 : (1 - smooth(.45, .65, p)) * intro;
  if (alpha > .003) {
    const port = portrait();
    const rh = port ? Math.min(H * .5, W * .98 / asimAspect) : H * .78, rw = rh * asimAspect;
    const rx = (port ? .5 : .355) * W - rw / 2, ry = port ? H * 1.03 - rh : H * .25;
    gl.useProgram(AS); U = AS.U;
    gl.uniform4f(U.uRect, rx, ry, rw, rh); gl.uniform2f(U.uRes, W, H); gl.uniform2f(U.uShift, par[0] * -.012 * W, par[1] * -.006 * H);
    gl.uniform2f(U.uShake, shake[0], shake[1]); gl.uniform1f(U.uTime, REDUCE ? 0 : t); gl.uniform1f(U.uP, p); gl.uniform2f(U.uTexel, 1 / T.asimSize[0], 1 / T.asimSize[1]);
    gl.uniform1f(U.uAlpha, alpha); gl.uniform1f(U.uExit, smooth(.45, .65, p));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.asim); gl.uniform1i(U.uTex, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.hij); gl.uniform1i(U.uHij, 1);
    gl.bindVertexArray(asimVAO);
    gl.uniform1f(U.uShadow, 1); gl.drawElements(gl.TRIANGLES, asimCount, gl.UNSIGNED_SHORT, 0);
    gl.uniform1f(U.uShadow, 0); gl.drawElements(gl.TRIANGLES, asimCount, gl.UNSIGNED_SHORT, 0);
  }

  // 4. pollen motes + petals
  let n = 0; const pd = partData;
  const put = (x, y, s, r, cr, cg, cb, ca, kind) => { if (n >= 400) return; const o = n++ * 9; pd[o] = x; pd[o + 1] = y; pd[o + 2] = s; pd[o + 3] = r; pd[o + 4] = cr; pd[o + 5] = cg; pd[o + 6] = cb; pd[o + 7] = ca; pd[o + 8] = kind; };
  const flush = () => { if (!n) return; gl.useProgram(PT); gl.uniform2f(PT.U.uRes, W, H); gl.bindVertexArray(partVAO); gl.bindBuffer(gl.ARRAY_BUFFER, partBuf); gl.bufferData(gl.ARRAY_BUFFER, pd.subarray(0, n * 9), gl.DYNAMIC_DRAW); gl.drawArrays(gl.POINTS, 0, n); n = 0; };
  const pfade = 1 - smooth(.3, .6, p);
  if (!REDUCE && pfade > .003) {
    for (let i = 0; i < 64; i++) {
      const bx = hashf(i), by = hashf(i + 99), sp = .4 + hashf(i + 7), dz = .3 + hashf(i + 31) * .7;
      const x = ((bx + t * .004 * sp + Math.sin(t * .23 * sp + i) * .02) % 1 + 1) % 1, y = ((by - t * .0035 * sp + Math.sin(t * .31 + i * 2) * .015) % 1 + 1) % 1;
      const tw = .55 + .45 * Math.sin(t * (.7 + sp) + i * 1.7);
      put(x * W - par[0] * dz * 18 * K, y * H - par[1] * dz * 10 * K, (3 + 7 * dz * hashf(i + 5)) * K * (portrait() ? 1.3 : 1), 0, 1, .96, .72, .55 * tw * pfade, 0);
    }
    for (let i = 0; i < 12; i++) {
      const sp = .018 + hashf(i + 50) * .02, ph = hashf(i + 70);
      const y = ((t * sp + ph) % 1.2) - .1, x = ((hashf(i + 60) + Math.sin(t * .5 + i * 3) * .05 + y * .06) % 1 + 1) % 1;
      const pink = hashf(i + 80) > .35;
      put(x * W, y * H, (14 + 10 * hashf(i + 90)) * K, t * (.6 + hashf(i)) + i, pink ? 1 : .98, pink ? .74 : .93, pink ? .8 : .94, .85 * pfade, 1);
    }
    flush();
  }

  if (!REDUCE && p > .27 && p < .75) {
    const age = (p - .28) / .4, fa = (1 - smooth(.45, 1, age)) * smooth(0, .06, age);
    for (let i = 0; i < 90; i++) {
      const ang = hashf(i) * 6.2832, sp = .25 + hashf(i + 9) * .75, dd = Math.pow(Math.max(age, 0), .55) * sp * maxD * .5;
      const x = impact[0] + Math.cos(ang) * dd, y = impact[1] + Math.sin(ang) * dd + age * age * 60 * K * sp;
      const gold = hashf(i + 3) > .8, tw = .5 + .5 * Math.sin(t * 14 + i * 3.1);
      put(x, y, (5 + 13 * hashf(i + 5)) * K * (1 - age * .5), 0, gold ? 1 : .76, gold ? .85 : .55, gold ? .5 : 1, fa * (.4 + .6 * tw), 2);
    }
    flush();
  }
  // 5. butterflies + sparkle trails: a pure function of progress, so scrolling back is exact
  if (!REDUCE && p > .004 && p < .72) {
    const keys = pathKeys(); const bd = bfData; let bn = 0;
    const vtx = (x, y, u, v, k, a) => { const o = bn++ * 6; bd[o] = x; bd[o + 1] = y; bd[o + 2] = u; bd[o + 3] = v; bd[o + 4] = k; bd[o + 5] = a; };
    const al0 = smooth(.004, .03, p) * (1 - smooth(.5, .66, p));
    for (let id = GUIDES.length - 1; id >= 0; id--) {
      const g = GUIDES[id], uu = p / .28 - g.delay;
      const at = u => { const a = pathAt(keys, u); return [a[0] + g.off[0] + Math.sin(t * 2.1 + id) * .008, a[1] + g.off[1] + Math.cos(t * 1.7 + id * 2) * .008, a[2] * g.size]; };
      for (let q = g.trail; q >= 1; q--) {
        const pt = at(uu - q * .012), fa = 1 - q / g.trail;
        put(pt[0] * W + Math.sin(t * 9 + q * 5 + id) * 3 * K, pt[1] * H + Math.cos(t * 7 + q * 3) * 3 * K + q * .8 * K, (6 + 14 * fa * pt[2]) * K * .6, 0, .86, .78, 1, .85 * fa * al0 * (.6 + .4 * Math.sin(t * 20 + q * 2)), 2);
      }
      const c = at(uu), c2 = at(uu + .01);
      let hx = (c2[0] - c[0]) * W, hy = (c2[1] - c[1]) * H; const hl = Math.hypot(hx, hy) || 1; hx /= hl; hy /= hl;
      const nx = -hy, ny = hx, L = 130 * K * c[2], px = c[0] * W, py = c[1] * H;
      const flap = Math.sin(t * (13 + id) + g.phase), wf = .22 + .78 * Math.abs(flap), a = al0;
      for (const sgn of [1, -1]) {
        const P = (fa, fb) => [px + hx * fa * L + nx * fb * L * sgn, py + hy * fa * L + ny * fb * L * sgn];
        const wd = 1.02 * wf, f1 = .56, f2 = -.62;
        const v0 = P(f1 - .05 * (1 - wf), 0), v1 = P(f1, wd), v2 = P(f2, wd), v3 = P(f2 + .05 * (1 - wf), 0);
        vtx(...v0, 0, 0, 0, a); vtx(...v1, 1, 0, 0, a); vtx(...v2, 1, 1, 0, a); vtx(...v0, 0, 0, 0, a); vtx(...v2, 1, 1, 0, a); vtx(...v3, 0, 1, 0, a);
      }
      const B = (fa, fb) => [px + hx * fa * L + nx * fb * L, py + hy * fa * L + ny * fb * L];
      const b0 = B(.42, -.06), b1 = B(.42, .06), b2 = B(-.5, .06), b3 = B(-.5, -.06);
      vtx(...b0, -1, -1, 1, a); vtx(...b1, 1, -1, 1, a); vtx(...b2, 1, 1, 1, a); vtx(...b0, -1, -1, 1, a); vtx(...b2, 1, 1, 1, a); vtx(...b3, -1, 1, 1, a);
    }
    flush();
    gl.useProgram(BF); gl.uniform2f(BF.U.uRes, W, H); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.wing); gl.uniform1i(BF.U.uWing, 0);
    gl.bindVertexArray(bfVAO); gl.bindBuffer(gl.ARRAY_BUFFER, bfBuf); gl.bufferData(gl.ARRAY_BUFFER, bd.subarray(0, bn * 6), gl.DYNAMIC_DRAW); gl.drawArrays(gl.TRIANGLES, 0, bn);
  }
  fps.n++; if (now - fps.t > 1000) { window.__fps = Math.round(fps.n * 1000 / (now - fps.t)); fps.n = 0; fps.t = now; }
}

/* ---------------- boot ---------------- */
fetch(window.HERO_CONTENT_URL || '../../content/site-content.json').then(r => r.json()).then(j => {
  if (j.person && j.person.name) document.getElementById('hero-name').textContent = j.person.name;
  if (j.person && j.person.title) document.getElementById('hero-title').textContent = j.person.title;
}).catch(() => {});
window.HeroIntro.ready = load().then(() => { initGeometry(); resize(); requestAnimationFrame(frame); requestAnimationFrame(() => { window.__heroReady = true; const q = document.getElementById('lqip'); if (q) { q.classList.add('gone'); setTimeout(() => q.remove(), 600); } }); });
window.HeroIntro.ready.catch(e => console.error('hero init failed', e));
})();
