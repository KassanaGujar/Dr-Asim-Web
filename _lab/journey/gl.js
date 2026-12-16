/* Live journey compositor: WebGL2 renderer (plate + wind, 3D particles, tear transition).
   No dependencies. Exposes window.JourneyGL.create(canvas, opts).
   Pass order per scene:  depth pass (half res) -> plate -> particles behind -> butterflies
                          -> particles in front.  A tear transition renders two scenes into
   FBOs and composites them radially (no crossfade). See PERF.md. */
(() => {
  'use strict';

  /* ------------------------------ math ------------------------------ */
  function slerp(a, b, t, o) {
    let bx = b[0], by = b[1], bz = b[2], bw = b[3];
    let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
    if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    let s0, s1;
    if (d > 0.9995) { s0 = 1 - t; s1 = t; }
    else { const th = Math.acos(d), sn = Math.sin(th); s0 = Math.sin((1 - t) * th) / sn; s1 = Math.sin(t * th) / sn; }
    const x = s0 * a[0] + s1 * bx, y = s0 * a[1] + s1 * by, z = s0 * a[2] + s1 * bz, w = s0 * a[3] + s1 * bw;
    const l = 1 / (Math.hypot(x, y, z, w) || 1);
    o[0] = x * l; o[1] = y * l; o[2] = z * l; o[3] = w * l;
    return o;
  }

  // Column-major view matrix = inverse of the camera's world transform (quat is [x,y,z,w]).
  function viewMatrix(p, q, out) {
    const [x, y, z, w] = q;
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    const r00 = 1 - 2 * (yy + zz), r01 = 2 * (xy - wz), r02 = 2 * (xz + wy);
    const r10 = 2 * (xy + wz), r11 = 1 - 2 * (xx + zz), r12 = 2 * (yz - wx);
    const r20 = 2 * (xz - wy), r21 = 2 * (yz + wx), r22 = 1 - 2 * (xx + yy);
    out[0] = r00; out[1] = r01; out[2] = r02; out[3] = 0;
    out[4] = r10; out[5] = r11; out[6] = r12; out[7] = 0;
    out[8] = r20; out[9] = r21; out[10] = r22; out[11] = 0;
    out[12] = -(r00 * p[0] + r10 * p[1] + r20 * p[2]);
    out[13] = -(r01 * p[0] + r11 * p[1] + r21 * p[2]);
    out[14] = -(r02 * p[0] + r12 * p[1] + r22 * p[2]);
    out[15] = 1;
    return out;
  }

  // Perspective for the plate image, then remapped so clip space is the SCREEN (the plate is
  // drawn cover-fitted into rect = [x, y, w, h] canvas px, top-left origin).
  function projMatrix(fovDeg, rect, cw, ch, near, far, out) {
    const f = 1 / Math.tan(fovDeg * Math.PI / 360), asp = rect[2] / rect[3];
    const sx = rect[2] / cw, tx = (2 * rect[0] + rect[2]) / cw - 1;
    const sy = rect[3] / ch, ty = 1 - (2 * rect[1] + rect[3]) / ch;
    const nf = 1 / (near - far);
    const P = [f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
    for (let c = 0; c < 4; c++) {
      out[c * 4] = sx * P[c * 4] + tx * P[c * 4 + 3];
      out[c * 4 + 1] = sy * P[c * 4 + 1] + ty * P[c * 4 + 3];
      out[c * 4 + 2] = P[c * 4 + 2];
      out[c * 4 + 3] = P[c * 4 + 3];
    }
    return out;
  }

  /* ------------------------------ shaders ------------------------------ */
  const VS_FS = `#version 300 es
out vec2 vUv;
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  const NOISE = `
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + 1.0), f.x), f.y); }`;

  // Plate: two neighbouring frames blended by the fractional frame, wind sway from aux.R,
  // depth parallax from aux.G, sky shimmer from aux.B. Everything moves with uTime.
  const FS_PLATE = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uA, uB, uAux;
uniform vec4 uRect; uniform vec2 uRes, uPar;
uniform float uMix, uTime, uWind, uHasAux, uAsp, uSway;
${NOISE}
void main(){
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uRes;
  vec2 uv = (px - uRect.xy) / uRect.zw;
  float sky = 0.0;
  if (uHasAux > 0.5) {
    vec3 a = texture(uAux, uv).rgb;
    float t = uTime;
    float w = a.r * uWind * uSway;
    float gust  = vn(vec2(uv.x * 1.5 - t * 0.21, uv.y * 0.9 + t * 0.05)) * 2.0 - 1.0;      // slow, large
    float gust2 = vn(vec2(uv.x * 3.3 - t * 0.47 + 7.0, uv.y * 2.1 - t * 0.11)) * 2.0 - 1.0;
    float fl1 = vn(uv * vec2(24.0, 17.0) + vec2(t * 1.6, -t * 1.1)) * 2.0 - 1.0;            // small flutter
    float fl2 = vn(uv * vec2(31.0, 22.0) + vec2(-t * 1.3, t * 1.7) + 11.0) * 2.0 - 1.0;
    vec2 d = vec2(0.30 + gust * 0.8 + gust2 * 0.35 + fl1 * 0.32, gust * 0.12 + fl2 * 0.22);
    uv += w * d * vec2(2.4 / 1600.0, 2.4 / 1600.0 * uAsp);                                   // <= ~3.5 px at 1600 w
    uv += uPar * (1.0 - a.g) * 0.004 * vec2(1.0, uAsp);                                      // depth parallax
    sky = a.b;
  }
  vec3 c = texture(uA, uv).rgb;
  if (uMix > 0.002) c = mix(c, texture(uB, uv).rgb, uMix);
  if (sky > 0.0) {
    float s = vn(vec2(uv.x * 2.2 + uTime * 0.07, uv.y * 1.6 - uTime * 0.05)) * 2.0 - 1.0;
    float s2 = vn(uv * vec2(9.0, 6.0) + vec2(uTime * 0.25, uTime * 0.18)) * 2.0 - 1.0;
    c *= 1.0 + sky * (0.032 * s + 0.012 * s2 * uSway);
    c += sky * vec3(0.006, 0.004, 0.012) * (s * 0.5 + 0.5);
  }
  o = vec4(c, 1.0);
}`;

  const FS_DEPTH = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uAux; uniform vec4 uRect; uniform vec2 uRes;
void main(){
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uRes;
  vec3 a = texture(uAux, (px - uRect.xy) / uRect.zw).rgb;
  o = vec4(a.g, a.b, 0.0, 1.0);
}`;

  // Particles: world-space points, wrapped in a box around the camera (so they stay put in
  // the world and parallax is real), fully GPU-side.
  const VS_PART = `#version 300 es
precision highp float;
in vec4 aSeed;
uniform mat4 uView, uProj;
uniform vec3 uCam, uBox, uDrift;
uniform float uTime, uFocal, uGlow, uSize, uGlowSize, uTwinkle, uSplit, uPass, uIntensity;
uniform vec3 uColA, uColB;
out vec3 vCol; out float vD; out float vRound;
void main(){
  float k = aSeed.w;
  float glow = step(k, uGlow);
  float spd = 0.45 + fract(k * 7.31);
  vec3 p = aSeed.xyz * uBox + uDrift * uTime * spd;
  p += vec3(sin(uTime * 0.31 + k * 40.0), sin(uTime * 0.23 + k * 70.0) * 0.6, cos(uTime * 0.27 + k * 90.0)) * 0.18;
  vec3 rel = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 world = uCam + rel;
  vec4 v = uView * vec4(world, 1.0);
  float d = length(v.xyz);
  float edge = 1.0 - smoothstep(0.36, 0.5, max(max(abs(rel.x) / uBox.x, abs(rel.y) / uBox.y), abs(rel.z) / uBox.z));
  float tw = 1.0 - uTwinkle + uTwinkle * (0.5 + 0.5 * sin(uTime * (1.4 + fract(k * 13.7) * 3.2) + k * 80.0));
  float near = smoothstep(0.25, 0.9, d);
  float layer = (uPass < 0.5) ? step(uSplit, d) : step(d, uSplit);   // 0 pass = behind the hero distance
  float sz = (glow > 0.5 ? uGlowSize : uSize) * (0.6 + 0.8 * fract(k * 3.77));
  gl_PointSize = clamp(sz * uFocal / max(d, 0.2), 1.3, 46.0);
  vCol = (glow > 0.5 ? uColB * 0.85 : uColA * (0.55 + 0.45 * fract(k * 5.1))) * uIntensity * tw * edge * near * layer;
  vD = d; vRound = glow;
  gl_Position = (v.z < -0.1) ? uProj * v : vec4(2.0, 2.0, 2.0, 1.0);
}`;

  const FS_PART = `#version 300 es
precision highp float;
in vec3 vCol; in float vD; in float vRound;
uniform sampler2D uDepth; uniform vec2 uRes;
out vec4 o;
void main(){
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float a = exp(-r2 * 8.0) + exp(-r2 * 2.4) * (vRound > 0.5 ? 0.55 : 0.22);
  float g = texture(uDepth, gl_FragCoord.xy / uRes).r;
  float ds = exp2(g * 7.651) - 1.0;                       // log2(201) = 7.651
  a *= 1.0 - smoothstep(-0.2, 0.6, vD - ds);
  o = vec4(vCol * a, a);
}`;

  // The tear: outgoing scene A and incoming scene B, split by an expanding, wobbling rim
  // centred on the hero. Warp + chromatic split + rim light + light burst; at u=0 it is
  // exactly A, at u=1 exactly B. Nothing is crossfaded.
  const FS_TEAR = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uA, uB;
uniform vec2 uRes, uC; uniform float uU, uTime, uReduced; uniform vec3 uLight;
${NOISE}
void main(){
  float asp = uRes.x / uRes.y;
  float u = clamp(uU, 0.0, 1.0);
  if (uReduced > 0.5) { o = vec4(mix(texture(uA, vUv).rgb, texture(uB, vUv).rgb, smoothstep(0.3, 0.7, u)), 1.0); return; }
  vec2 dv = vUv - uC;
  vec2 d = dv * vec2(asp, 1.0);
  float r = length(d);
  float maxR = length(max(uC, 1.0 - uC) * vec2(asp, 1.0)) * 1.08;
  float ph = smoothstep(0.03, 0.92, u);
  float R = mix(-0.06, maxR * 1.14, ph * ph * (3.0 - 2.0 * ph));
  float env = pow(sin(3.14159265 * u), 0.85);
  float wob = (vn(d * 3.6 + vec2(uTime * 0.5, -uTime * 0.4)) - 0.5) * 0.16 * sin(3.14159265 * clamp(ph, 0.0, 1.0))
            + (vn(d * 11.0 - vec2(uTime * 0.9, uTime * 0.7)) - 0.5) * 0.04 * env;
  float edge = r - R - wob;                                   // > 0 outside (A), < 0 inside (B)
  float rim = exp(-pow(edge / 0.13, 2.0));
  float ang = atan(d.y, d.x);
  vec2 dir = d / max(r, 1e-4);

  // A: pulled in towards the tear (flying into it), refracted at the rim, split into colours
  float kA = smoothstep(0.0, 0.65, u) * 0.42;
  float sA = 1.0 - kA * exp(-r * 1.5) - rim * 0.05 * env;
  float ca = 0.008 * env * (0.4 + rim * 2.2);
  vec2 ac = vec2(uC);
  vec3 cA = vec3(texture(uA, ac + dv * sA * (1.0 - ca)).r, texture(uA, ac + dv * sA).g, texture(uA, ac + dv * sA * (1.0 + ca)).b);
  // B: arrives zoomed-in and settles
  float zb = 1.0 - smoothstep(0.15, 1.0, u);
  float sB = 1.0 - 0.5 * zb * zb * (0.7 + 0.3 * exp(-r * 1.2)) - rim * 0.04 * env;
  float cb = 0.006 * env * (0.4 + rim * 2.0) + 0.012 * zb;
  vec3 cB = vec3(texture(uB, ac + dv * sB * (1.0 - cb)).r, texture(uB, ac + dv * sB).g, texture(uB, ac + dv * sB * (1.0 + cb)).b);

  float inside = smoothstep(0.010, -0.010, edge);
  vec3 col = mix(cA, cB, inside);

  // light: bright seam on the rim, a wide bloom, rays and a hot core around the hero
  float g1 = exp(-pow(edge / 0.030, 2.0));
  float g2 = exp(-abs(edge) * 4.5) * 0.45;
  float burst = smoothstep(0.10, 0.48, u) * (1.0 - smoothstep(0.52, 0.96, u));
  float rays = 0.5 + 0.5 * sin(ang * 9.0 + uTime * 0.8) * (0.6 + 0.4 * sin(ang * 5.0 - uTime * 0.5));
  vec3 add = uLight * (g1 * 1.7 + g2 * 0.8) * env;
  add += uLight * burst * (exp(-r * 2.6) * (0.35 + 1.1 * pow(rays, 3.0)) + 1.1 * exp(-r * r * 38.0));
  col = 1.0 - (1.0 - col) * exp(-add);
  col += (h21(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  o = vec4(col, 1.0);
}`;

  /* ------------------------------ particle themes ------------------------------ */
  const THEMES = {
    pollen:    { count: 2600, box: [18, 8, 18],  drift: [0.05, 0.10, 0.03], size: 0.014, glowSize: 0.05, glow: 0.16, colA: [1.0, 0.90, 0.58], colB: [1.0, 0.96, 0.78], twinkle: 0.45, intensity: 0.95 },
    fireflies: { count: 1800, box: [20, 8, 20],  drift: [0.00, 0.05, 0.00], size: 0.012, glowSize: 0.07, glow: 0.42, colA: [0.85, 1.0, 0.7],  colB: [0.7, 1.0, 0.85],  twinkle: 0.85, intensity: 1.0 },
    dust:      { count: 2200, box: [18, 8, 18],  drift: [0.07, 0.02, 0.04], size: 0.013, glowSize: 0.045, glow: 0.12, colA: [1.0, 0.78, 0.55], colB: [1.0, 0.9, 0.7],   twinkle: 0.5, intensity: 0.9 },
    embers:    { count: 1900, box: [18, 10, 18], drift: [0.10, 0.55, 0.04], size: 0.012, glowSize: 0.05, glow: 0.30, colA: [1.0, 0.5, 0.14],  colB: [1.0, 0.78, 0.38],  twinkle: 0.9, intensity: 1.1 },
    holo:      { count: 2400, box: [18, 9, 18],  drift: [0.00, 0.12, 0.00], size: 0.012, glowSize: 0.05, glow: 0.35, colA: [0.4, 0.95, 1.0],  colB: [1.0, 0.5, 0.95],   twinkle: 1.0, intensity: 1.1 },
    stars:     { count: 4200, box: [140, 90, 140], drift: [0.01, 0.0, 0.0], size: 0.22,  glowSize: 0.5,  glow: 0.08, colA: [0.85, 0.92, 1.0], colB: [1.0, 0.95, 0.85],  twinkle: 0.8, intensity: 0.95 },
  };

  /* ------------------------------ texture pool ------------------------------ */
  class Pool {
    constructor(gl, max) { this.gl = gl; this.max = max; this.slots = []; this.map = new Map(); this.tick = 0; this.bytes = 0; }
    get(key) { const s = this.map.get(key); if (s) { s.used = this.tick; return s.tex; } return null; }
    has(key) { return this.map.has(key); }
    // Upload bmp under key. `keep` = Set of keys that must not be evicted. Returns false if full.
    put(key, bmp, keep) {
      const gl = this.gl;
      let s = this.map.get(key);
      if (!s) {
        if (this.slots.length < this.max) {
          const tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          s = { tex, key: null, used: 0, w: 0, h: 0 };
          this.slots.push(s);
        } else {
          let best = null;
          for (const q of this.slots) { if (keep && keep.has(q.key)) continue; if (!best || q.used < best.used) best = q; }
          if (!best) return false;
          this.map.delete(best.key);
          s = best;
        }
        s.key = key; this.map.set(key, s);
      }
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      if (s.w !== bmp.width || s.h !== bmp.height) {
        this.bytes += bmp.width * bmp.height * 4 - s.w * s.h * 4;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
        s.w = bmp.width; s.h = bmp.height;
      } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
      s.used = this.tick;
      return true;
    }
    clear() { for (const s of this.slots) this.gl.deleteTexture(s.tex); this.slots = []; this.map.clear(); this.bytes = 0; }
  }

  function seeded(n) {
    let a = 0x9e3779b9; const out = new Float32Array(n * 4);
    const rnd = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    for (let i = 0; i < out.length; i++) out[i] = rnd();
    return out;
  }

  /* ------------------------------ renderer ------------------------------ */
  function create(canvas, opts = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: true, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: !!opts.preserve });
    if (!gl) return null;
    const phone = !!opts.phone;
    const R = { gl, cw: 0, ch: 0, phone, pools: null, scenes: [], theme: null };

    const compile = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
      return s;
    };
    const program = (vs, fs, attribs) => {
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
      if (attribs) for (const [n, i] of attribs) gl.bindAttribLocation(p, i, n);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
      return { p, u };
    };
    const P = {
      plate: program(VS_FS, FS_PLATE), depth: program(VS_FS, FS_DEPTH), tear: program(VS_FS, FS_TEAR),
      part: program(VS_PART, FS_PART, [['aSeed', 0]]),
    };

    const vaoEmpty = gl.createVertexArray();
    const vaoPart = gl.createVertexArray();
    const maxParticles = phone ? 1400 : 4200;
    const partBuf = gl.createBuffer();
    gl.bindVertexArray(vaoPart);
    gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seeded(maxParticles), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const whiteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, whiteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    R.whiteTex = whiteTex;

    // texture memory budget (see PERF.md)
    const B = opts.budget || {};
    R.pools = {
      plate: new Pool(gl, B.plateFull || (phone ? 10 : 22)),       // full-res plate frames around the playhead
      plateP: new Pool(gl, B.plateProxy || 260),                    // low-res plate frames, every realm, never evicted
      aux: new Pool(gl, B.auxFull || (phone ? 6 : 22)),
      auxP: new Pool(gl, B.auxProxy || 260),
    };

    const makeTarget = (w, h, withDepth) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      let rb = null;
      if (withDepth) {
        rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      }
      return { tex, fbo, rb, w, h };
    };
    const freeTarget = t => { if (!t) return; gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); if (t.rb) gl.deleteRenderbuffer(t.rb); };

    R.resize = (cw, ch) => {
      if (cw === R.cw && ch === R.ch && R.scenes.length) return;
      R.cw = cw; R.ch = ch;
      for (const s of R.scenes) { freeTarget(s.color); freeTarget(s.depth); }
      R.scenes = [];
      const dw = Math.max(2, cw >> 1), dh = Math.max(2, ch >> 1);
      for (let i = 0; i < 2; i++) R.scenes.push({ color: null, depth: makeTarget(dw, dh, false) });
    };
    // colour targets exist only once a tear needs them; a lone scene renders straight to the canvas
    R.ensureColor = idx => { const s = R.scenes[idx]; if (!s.color) s.color = makeTarget(R.cw, R.ch, true); };

    const bindTex = (unit, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); };
    const baseState = () => {
      gl.bindVertexArray(vaoEmpty);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST);
      gl.colorMask(true, true, true, true); gl.depthMask(true);
    };

    const viewportArr = [0, 0, 0, 0];
    viewportArr.x = 0; viewportArr.y = 0; viewportArr.w = 0; viewportArr.h = 0;

    // One scene: S = { A, B, mix, aux, rect, time, wind, sway, par, asp, view, proj, camPos, focal,
    //                  theme, split, lb: {draw:bool, depthIsAux} }
    R.renderScene = (S, idx) => {
      const sc = R.scenes[idx];
      const { cw, ch } = R;
      S.idx = idx;
      S._target = S.toScreen ? null : sc.color;
      gl.bindVertexArray(vaoEmpty);
      // 1. depth pass (half res) from aux.G / aux.B
      let depthTex = whiteTex;
      if (S.aux) {
        baseState();
        gl.bindFramebuffer(gl.FRAMEBUFFER, sc.depth.fbo);
        gl.viewport(0, 0, sc.depth.w, sc.depth.h);
        gl.useProgram(P.depth.p);
        bindTex(0, S.aux);
        gl.uniform1i(P.depth.u.uAux, 0);
        gl.uniform4f(P.depth.u.uRect, S.rect[0], S.rect[1], S.rect[2], S.rect[3]);
        gl.uniform2f(P.depth.u.uRes, cw, ch);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        depthTex = sc.depth.tex;
      }
      // 2. plate
      baseState();
      const target = S._target;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      gl.viewport(0, 0, cw, ch);
      gl.clearColor(0.043, 0.047, 0.055, 1); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (S.A) {
        const u = P.plate.u;
        gl.useProgram(P.plate.p);
        bindTex(0, S.A); bindTex(1, S.B || S.A); bindTex(2, S.aux || whiteTex);
        gl.uniform1i(u.uA, 0); gl.uniform1i(u.uB, 1); gl.uniform1i(u.uAux, 2);
        gl.uniform4f(u.uRect, S.rect[0], S.rect[1], S.rect[2], S.rect[3]);
        gl.uniform2f(u.uRes, cw, ch); gl.uniform2f(u.uPar, S.par[0], S.par[1]);
        gl.uniform1f(u.uMix, S.B ? S.mix : 0); gl.uniform1f(u.uTime, S.time % 3600);
        gl.uniform1f(u.uWind, S.wind); gl.uniform1f(u.uHasAux, S.aux ? 1 : 0);
        gl.uniform1f(u.uAsp, S.asp); gl.uniform1f(u.uSway, S.sway);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      // 3. particles behind, butterflies, particles in front
      if (S.theme && S.view) drawParticles(S, depthTex, 0);
      if (S.lb && window.LiveButterflies && window.LiveButterflies.draw) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
        gl.viewport(0, 0, cw, ch);
        viewportArr[2] = cw; viewportArr[3] = ch; viewportArr.w = cw; viewportArr.h = ch;
        try { window.LiveButterflies.draw(S.view, S.proj, depthTex, viewportArr); }
        catch (e) { if (!R.lbWarned) { R.lbWarned = true; console.warn('LiveButterflies.draw failed:', e); } }
        gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      }
      if (S.theme && S.view) drawParticles(S, depthTex, 1);
    };

    function drawParticles(S, depthTex, pass) {
      const th = S.theme, u = P.part.u;
      const n = Math.min(maxParticles, Math.round(th.count * (phone ? 0.5 : 1)));
      baseState();
      gl.bindVertexArray(vaoPart);
      gl.bindFramebuffer(gl.FRAMEBUFFER, S._target ? S._target.fbo : null);
      gl.viewport(0, 0, R.cw, R.ch);
      gl.useProgram(P.part.p);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.depthMask(false);
      bindTex(0, depthTex);
      gl.uniform1i(u.uDepth, 0); gl.uniform2f(u.uRes, R.cw, R.ch);
      gl.uniformMatrix4fv(u.uView, false, S.view); gl.uniformMatrix4fv(u.uProj, false, S.proj);
      gl.uniform3f(u.uCam, S.camPos[0], S.camPos[1], S.camPos[2]);
      gl.uniform3f(u.uBox, th.box[0], th.box[1], th.box[2]);
      gl.uniform3f(u.uDrift, th.drift[0] * S.wind, th.drift[1], th.drift[2] * S.wind);
      gl.uniform1f(u.uTime, S.time % 3600); gl.uniform1f(u.uFocal, S.focal);
      gl.uniform1f(u.uGlow, th.glow); gl.uniform1f(u.uSize, th.size); gl.uniform1f(u.uGlowSize, th.glowSize);
      gl.uniform1f(u.uTwinkle, th.twinkle); gl.uniform1f(u.uSplit, S.split); gl.uniform1f(u.uPass, pass);
      gl.uniform1f(u.uIntensity, th.intensity * (S.pIntensity == null ? 1 : S.pIntensity));
      gl.uniform3f(u.uColA, th.colA[0], th.colA[1], th.colA[2]); gl.uniform3f(u.uColB, th.colB[0], th.colB[1], th.colB[2]);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.bindVertexArray(vaoEmpty);
    }

    // Composite scenes 0 (A) and 1 (B) onto the canvas.
    R.tear = T => {
      baseState();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, R.cw, R.ch);
      const u = P.tear.u;
      gl.useProgram(P.tear.p);
      bindTex(0, R.scenes[0].color.tex); bindTex(1, R.scenes[1].color.tex);
      gl.uniform1i(u.uA, 0); gl.uniform1i(u.uB, 1);
      gl.uniform2f(u.uRes, R.cw, R.ch); gl.uniform2f(u.uC, T.cx, T.cy);
      gl.uniform1f(u.uU, T.u); gl.uniform1f(u.uTime, T.time % 3600); gl.uniform1f(u.uReduced, T.reduced ? 1 : 0);
      gl.uniform3f(u.uLight, T.light[0], T.light[1], T.light[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    R.gpuBytes = () => {
      const p = R.pools;
      let b = p.plate.bytes + p.plateP.bytes + p.aux.bytes + p.auxP.bytes;
      for (const s of R.scenes) { if (s.color) b += s.color.w * s.color.h * 8; b += s.depth.w * s.depth.h * 4; }
      return b + maxParticles * 16;
    };
    R.themeFor = (name, live) => {
      const base = THEMES[name] || THEMES.pollen;
      const t = { ...base };
      const mc = live && live.theme && live.theme.mote_color;
      if (mc && mc.length === 3) t.colB = mc;
      return t;
    };
    R.dispose = () => { try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch {} };
    return R;
  }

  window.JourneyGL = { create, slerp, viewMatrix, projMatrix, THEMES };
})();
