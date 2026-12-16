// Post chain: HDR scene target -> one mip-chain bloom (5 down + 4 up) -> grade/tonemap/vignette/grain composite.
import * as THREE from './vendor/three.module.js';

const HEAD = `precision highp float; precision highp int; precision highp sampler2D;\n`;
const FS_HEAD = HEAD + 'layout(location = 0) out highp vec4 fragColor;\n';
const VS = HEAD + `in vec3 position; out vec2 vUv;
void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DOWN_FS = FS_HEAD + `
in vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold; uniform float uFirst;
vec3 fetch(vec2 uv){ vec3 c = texture(tSrc, uv).rgb;
  if (uFirst > 0.5) { float l = max(c.r, max(c.g, c.b)); float k = clamp((l - uThreshold) / max(l, 1e-4), 0.0, 1.0); c = c * k * k * (3.0 - 2.0 * k) + c * k * 0.0; c = min(c, vec3(24.0)); }
  return c; }
void main(){
  vec2 t = uTexel;
  vec3 c = fetch(vUv) * 4.0;
  c += fetch(vUv + vec2(-t.x, -t.y)) + fetch(vUv + vec2(t.x, -t.y)) + fetch(vUv + vec2(-t.x, t.y)) + fetch(vUv + vec2(t.x, t.y));
  fragColor = vec4(c / 8.0, 1.0);
}`;

const UP_FS = FS_HEAD + `
in vec2 vUv; uniform sampler2D tSrc; uniform sampler2D tAdd; uniform vec2 uTexel; uniform float uMix;
void main(){
  vec2 t = uTexel;
  vec3 c = texture(tSrc, vUv + vec2(-t.x, 0.0)).rgb + texture(tSrc, vUv + vec2(t.x, 0.0)).rgb
         + texture(tSrc, vUv + vec2(0.0, -t.y)).rgb + texture(tSrc, vUv + vec2(0.0, t.y)).rgb
         + texture(tSrc, vUv).rgb * 4.0
         + texture(tSrc, vUv + vec2(-t.x, -t.y)).rgb + texture(tSrc, vUv + vec2(t.x, -t.y)).rgb
         + texture(tSrc, vUv + vec2(-t.x, t.y)).rgb + texture(tSrc, vUv + vec2(t.x, t.y)).rgb;
  c /= 12.0;
  fragColor = vec4(c * uMix + texture(tAdd, vUv).rgb, 1.0);
}`;


// depth of field: scatter-as-gather disc blur driven by the resolved scene depth; CoC is signed (<0 near, >0 far), no extra scene pass
const DOF_FS = FS_HEAD + `
in vec2 vUv; uniform sampler2D tScene; uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNF; uniform vec4 uDof; uniform float uMaxR; uniform int uTaps;
float linD(float z){ float zn = z * 2.0 - 1.0; return 2.0 * uNF.x * uNF.y / (uNF.y + uNF.x - zn * (uNF.y - uNF.x)); }
float cocOf(float z){ float d = z >= 0.99999 ? uNF.y : linD(z);
  float far = (1.0 - exp(-max(d - uDof.x, 0.0) / uDof.y)) * uDof.w;
  float near = (1.0 - exp(-max(uDof.x - d, 0.0) / (0.55 * uDof.x))) * uDof.z;
  return far - near; }
void main(){
  float c0 = cocOf(texture(tDepth, vUv).r);
  vec4 s0 = texture(tScene, vUv); vec3 col = s0.rgb; float wsum = 1.0, alpha = s0.a;
  float rad = abs(c0) * uMaxR;
  if (rad > 0.6) {
    float rot = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831;
    vec2 px = 1.0 / uRes; col *= 0.5; wsum = 0.5; alpha *= 0.5;
    for (int i = 0; i < 24; i++) {
      if (i >= uTaps) break;
      float fi = (float(i) + 0.5) / float(uTaps), r = sqrt(fi) * rad, a = float(i) * 2.39996 + rot;
      vec2 o = vec2(cos(a), sin(a)) * r; vec2 uv = vUv + o * px;
      float sc = cocOf(texture(tDepth, uv).r);
      float w = sc >= 0.0 ? 1.0 : clamp(-sc * uMaxR - r + 1.0, 0.0, 1.0);
      w *= (sc >= 0.0 && c0 > 0.0) ? 1.0 : 1.0;
      vec4 s4 = texture(tScene, uv); vec3 s = min(s4.rgb, vec3(12.0));
      col += s * w; alpha += s4.a * w; wsum += w;
    }
  }
  fragColor = vec4(col / wsum, alpha / wsum);
}`;

const COMP_FS = FS_HEAD + `
in vec2 vUv; uniform sampler2D tScene; uniform sampler2D tBloom;
uniform float uTime; uniform float uBloom; uniform float uExposure; uniform float uVignette; uniform float uGrain;
uniform float uSat; uniform float uContrast; uniform vec2 uRes; uniform vec3 uShadowTint; uniform vec3 uHighTint;
uniform vec2 uSunScreen; uniform float uSunGlare; uniform float uAgx; uniform vec3 uHeroScreen; uniform float uHeroGlow;
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 tonemap(vec3 x){ vec3 a = max(x - 0.62, 0.0); return min(x, vec3(0.62)) + 0.38 * (1.0 - exp(-a / 0.38)); }
// AgX (same transform Godot's TONE_MAPPER_AGX uses; constants from three.js) for everything in the scene; the painted sky backdrop (alpha 0) stays on the old pass-through knee
const mat3 REC2020_TO_SRGB = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
const mat3 SRGB_TO_REC2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
const mat3 AGX_IN = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
const mat3 AGX_OUT = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
vec3 agxCurve(vec3 x){ vec3 x2 = x * x, x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
vec3 agx(vec3 c){
  c = SRGB_TO_REC2020 * c; c = AGX_IN * c; c = max(c, 1e-10); c = log2(c); c = (c + 12.47393) / (12.47393 + 4.026069); c = clamp(c, 0.0, 1.0);
  c = agxCurve(c); c = AGX_OUT * c; c = pow(max(c, 0.0), vec3(2.2)); return clamp(REC2020_TO_SRGB * c, 0.0, 1.0); }
void main(){
  vec4 sc = texture(tScene, vUv); vec3 c = sc.rgb; float inScene = clamp(sc.a, 0.0, 1.0);
  vec3 b = texture(tBloom, vUv).rgb;
  c += b * uBloom;
  // sun glare: a soft wide additive lobe around the sun when it is on screen
  vec2 sd = (vUv - uSunScreen) * vec2(uRes.x / uRes.y, 1.0);
  c += vec3(0.62, 0.74, 1.0) * uSunGlare * (exp(-dot(sd, sd) * 9.0) * 0.55 + exp(-dot(sd, sd) * 60.0) * 0.5);
  if (uHeroGlow > 0.001) {   // warm bloom of the butterfly's perch during the macro hold
    vec2 hd = (vUv - uHeroScreen.xy) * vec2(uRes.x / uRes.y, 1.0); float hr = dot(hd, hd) / (uHeroScreen.z * uHeroScreen.z);
    c += vec3(1.0, 0.62, 0.30) * uHeroGlow * (exp(-hr * 3.0) * 0.55 + exp(-hr * 0.35) * 0.05);
  }
  c *= mix(1.0, uExposure, inScene);      // the painted sky keeps its own exposure
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // night grade: silver-blue highlights, violet shadows
  c *= mix(uShadowTint, uHighTint, smoothstep(0.02, 0.7, l));
  c = mix(tonemap(c), agx(c), inScene * uAgx);
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uSat);
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  vec2 q = vUv - 0.5; q.x *= uRes.x / uRes.y;
  float v = smoothstep(0.95, 0.25, length(q));
  c *= mix(1.0 - uVignette, 1.0, v);
  float g = hash(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5;
  c += g * uGrain;
  fragColor = vec4(c, 1.0);
}`;

export class Post {
  constructor(renderer) {
    this.r = renderer;
    this.levels = 5;
    this.scale = 1;
    this.params = { bloom: 0.7, threshold: 0.8, exposure: 1.5, vignette: 0.40, grain: 0.022, sat: 1.10, contrast: 0.22,
      shadowTint: new THREE.Vector3(0.95, 0.96, 1.08), highTint: new THREE.Vector3(0.97, 1.0, 1.05), sunGlare: 0.0, heroGlow: 0, dofMaxR: 0.021, dofAmt: 0, dofFocus: 10, dofL: 20, dofNear: 0, dofFar: 0 };
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.geo = geo;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.scene = new THREE.Scene();
    this.mesh = new THREE.Mesh(geo, null);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    const mk = (fs, u) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, uniforms: u, depthTest: false, depthWrite: false });
    this.matDown = mk(DOWN_FS, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0.85 }, uFirst: { value: 0 } });
    this.matUp = mk(UP_FS, { tSrc: { value: null }, tAdd: { value: null }, uTexel: { value: new THREE.Vector2() }, uMix: { value: 1 } });
    this.matComp = mk(COMP_FS, {
      tScene: { value: null }, tBloom: { value: null }, uTime: { value: 0 }, uBloom: { value: 0.5 }, uExposure: { value: 1 }, uVignette: { value: 0.3 },
      uGrain: { value: 0.02 }, uSat: { value: 1.05 }, uContrast: { value: 0.2 }, uRes: { value: new THREE.Vector2(1, 1) },
      uShadowTint: { value: this.params.shadowTint }, uHighTint: { value: this.params.highTint },
      uSunScreen: { value: new THREE.Vector2(0.5, 0.5) }, uSunGlare: { value: 0 }, uAgx: { value: 1 }, uHeroScreen: { value: new THREE.Vector3(0.5, 0.5, 0.2) }, uHeroGlow: { value: 0 },
    });
    this.matDof = mk(DOF_FS, { tScene: { value: null }, tDepth: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uNF: { value: new THREE.Vector2(0.05, 900) }, uDof: { value: new THREE.Vector4(10, 20, 0, 0) }, uMaxR: { value: 12 }, uTaps: { value: 16 } });
    this.dofMode = 0;          // 0 off, 1 half taps, 2 full (tier); params.dofAmt 0..1 is set per frame by the world (pass is skipped near 0)
    { const Q = new URLSearchParams(location.search); for (const k of ['exposure', 'sat', 'contrast', 'bloom', 'vignette', 'grain', 'threshold']) if (Q.has('p_' + k)) this.params[k] = parseFloat(Q.get('p_' + k)); }
    this.sceneRT = null; this.dofRT = null; this.down = []; this.up = [];
  }

  resize(w, h, msaa = 4) {
    this.w = w; this.h = h;
    const opt = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
    if (this.sceneRT) { this.sceneRT.dispose(); this.down.forEach(t => t.dispose()); this.up.forEach(t => t.dispose()); if (this.dofRT) this.dofRT.dispose(); if (this.sceneRT.depthTexture) this.sceneRT.depthTexture.dispose(); }
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, Object.assign({}, opt, { depthBuffer: true, samples: msaa }));
    if (this.dofMode) { const dt = new THREE.DepthTexture(w, h); dt.type = THREE.UnsignedIntType; dt.minFilter = dt.magFilter = THREE.NearestFilter; this.sceneRT.depthTexture = dt; this.dofRT = new THREE.WebGLRenderTarget(w, h, opt); } else this.dofRT = null;
    this.down = []; this.up = [];
    let cw = Math.max(2, w >> 1), ch = Math.max(2, h >> 1);
    for (let i = 0; i < this.levels; i++) {
      this.down.push(new THREE.WebGLRenderTarget(cw, ch, opt));
      if (i < this.levels - 1) this.up.push(new THREE.WebGLRenderTarget(cw, ch, opt));
      cw = Math.max(2, cw >> 1); ch = Math.max(2, ch >> 1);
    }
  }

  // link every pass program up front (against a half-float target, like the real passes)
  async compile() {
    const rt = this.r.getRenderTarget(), mats = [this.matDown, this.matUp, this.matComp]; if (this.dofMode) mats.push(this.matDof);
    this.r.setRenderTarget(this.down[0] || this.sceneRT);
    for (const m of mats) { this.mesh.material = m; try { await this.r.compileAsync(this.scene, this.cam); } catch (e) {} }
    this.mesh.material = this.matComp; this.r.setRenderTarget(rt);
  }

  _pass(mat, target) {
    this.mesh.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.scene, this.cam);
  }

  render(time, toScreen = true) {
    const P = this.params, r = this.r;
    // bloom: down chain
    let src = this.sceneRT.texture;
    const useDof = this.dofMode > 0 && this.dofRT && P.dofAmt > 0.02;
    if (useDof) {
      const u = this.matDof.uniforms; u.tScene.value = this.sceneRT.texture; u.tDepth.value = this.sceneRT.depthTexture; u.uRes.value.set(this.w, this.h);
      u.uNF.value.set(this.near || 0.05, this.far || 900); u.uDof.value.set(P.dofFocus, P.dofL, P.dofNear * P.dofAmt, P.dofFar * P.dofAmt); u.uMaxR.value = P.dofMaxR * this.h; u.uTaps.value = this.dofMode === 2 ? 14 : 8;
      this._pass(this.matDof, this.dofRT); src = this.dofRT.texture;
    }
    const sceneTex = src;
    this.matDown.uniforms.uThreshold.value = P.threshold;
    for (let i = 0; i < this.levels; i++) {
      const t = this.down[i];
      this.matDown.uniforms.tSrc.value = src;
      this.matDown.uniforms.uTexel.value.set(0.5 / t.width * (i === 0 ? 2 : 1), 0.5 / t.height * (i === 0 ? 2 : 1));
      this.matDown.uniforms.uFirst.value = i === 0 ? 1 : 0;
      this._pass(this.matDown, t);
      src = t.texture;
    }
    // up chain
    let cur = this.down[this.levels - 1].texture;
    for (let i = this.levels - 2; i >= 0; i--) {
      const t = this.up[i];
      this.matUp.uniforms.tSrc.value = cur;
      this.matUp.uniforms.tAdd.value = this.down[i].texture;
      this.matUp.uniforms.uTexel.value.set(1 / this.down[i + 1].width, 1 / this.down[i + 1].height);
      this.matUp.uniforms.uMix.value = 1.0;
      this._pass(this.matUp, t);
      cur = t.texture;
    }
    const u = this.matComp.uniforms;
    u.tScene.value = sceneTex; u.tBloom.value = cur;
    u.uTime.value = time; u.uBloom.value = P.bloom; u.uExposure.value = P.exposure; u.uVignette.value = P.vignette; u.uGrain.value = P.grain;
    u.uSat.value = P.sat; u.uContrast.value = P.contrast; u.uRes.value.set(this.w, this.h); u.uSunGlare.value = P.sunGlare; u.uHeroGlow.value = P.heroGlow;
    this._pass(this.matComp, toScreen ? null : this.sceneRT);
  }
}
