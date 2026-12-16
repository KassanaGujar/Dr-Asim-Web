// GLSL for the live lavender realm. Everything is RawShaderMaterial / GLSL ES 3.0 so there is no hidden three.js lighting:
// one sun + hemisphere fill, baked sun shadow lookup (tLight), mote glow, height fog.
import * as THREE from './vendor/three.module.js';

export const S = {                       // shared uniforms (same objects in every material). NIGHT look: moon key + violet fill + cool ambient (tuned against the Godot "moonlit" stills with tools/look.mjs)
  uTime: { value: 0 },
  uCamPos: { value: new THREE.Vector3() },
  uSunDir: { value: new THREE.Vector3(0.1196, 0.1908, -0.9743) },    // the moon (replaced from manifest.sun.dir at build)
  uSunColor: { value: new THREE.Vector3(0.90, 1.05, 1.60) },
  uAmbSky: { value: new THREE.Vector3(0.075, 0.095, 0.26) },
  uAmbGround: { value: new THREE.Vector3(0.030, 0.034, 0.080) },
  uFillDir: { value: new THREE.Vector3(-0.137, 0.616, 0.776) },       // the shadowless violet fill from behind the camera (manifest.night.fill_dir)
  uFillColor: { value: new THREE.Vector3(0.17, 0.15, 0.44) },
  uGround: { value: new THREE.Vector4(-34, 1 / 68, 22, 1 / 106) },   // x0, 1/w, z0, 1/d  (ground bake rectangle)
  uLightRange: { value: new THREE.Vector2(0.30, 0.62) },
  tLight: { value: null },
  uMotes: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, -50, 0, 0)) },
  uMoteColor: { value: new THREE.Vector3(1.0, 0.70, 0.30) },
  uFogColor: { value: new THREE.Vector3(0.035, 0.05, 0.15) },
  uFogSun: { value: new THREE.Vector3(0.13, 0.18, 0.42) },
  uFog: { value: new THREE.Vector3(0.0034, 0.30, 2.2) },            // density, height falloff, moon lobe power
  uMist: { value: new THREE.Vector2(1.1, 0.7) },                   // ground mist: extra density at y=0 (x) and its falloff per metre (y)
  uWind: { value: new THREE.Vector4(1.0, 0.35, 0.6, 1.0) },         // dir.xy, strength, speed
  uHero: { value: new THREE.Vector4(0, -50, 0, 0) },                // warm hero key for the macro hold: xyz position, w strength (0 until the hold)
  uHeroCol: { value: new THREE.Vector3(1.0, 0.62, 0.50) },
  tFire: { value: null },                                            // firefly light accumulation (R8, world XZ grid following the camera): warm pools on path / soil / flowers
  uFireGrid: { value: new THREE.Vector4(0, 0, 1 / 40, 1.6) },        // x0, z0, 1/size, gain
};

const HEAD = /* glsl */`precision highp float;
precision highp int;
precision highp sampler2D;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
`;

const COMMON = /* glsl */`
uniform vec3 uCamPos;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uFillDir;
uniform vec3 uFillColor;
uniform vec2 uMist;
uniform vec4 uHero;
uniform vec3 uHeroCol;
uniform vec4 uGround;
uniform vec2 uLightRange;
uniform sampler2D tLight;
uniform vec4 uMotes[8];
uniform vec3 uMoteColor;
uniform vec3 uFogColor;
uniform vec3 uFogSun;
uniform vec3 uFog;
uniform vec4 uWind;
uniform sampler2D tFire;
uniform vec4 uFireGrid;

float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), f.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), f.x), f.y); }

vec3 hemiOf(vec3 n){ return mix(uAmbGround, uAmbSky, n.y * 0.5 + 0.5) + uFillColor * clamp(dot(n, uFillDir) * 0.55 + 0.45, 0.0, 1.0); }
vec3 heroLit(vec3 wp, vec3 n){ if (uHero.w < 0.001) return vec3(0.0); vec3 d = uHero.xyz - wp; float l2 = dot(d, d); vec3 L = d * inversesqrt(l2 + 1e-4); return uHeroCol * uHero.w * clamp(dot(n, L) * 0.6 + 0.4, 0.0, 1.0) / (1.0 + l2 * 2.2); }
float sunVis(vec3 wp){
  vec2 uv = vec2((wp.x - uGround.x) * uGround.y, (uGround.z - wp.z) * uGround.w);
  float l = textureLod(tLight, uv, 3.2).r;
  return smoothstep(uLightRange.x, uLightRange.y, l);
}
vec3 moteGlow(vec3 wp){
  vec3 g = vec3(0.0);
  for (int i = 0; i < 8; i++) { vec3 d = wp - uMotes[i].xyz; g += uMoteColor * (uMotes[i].w / (1.0 + dot(d, d) * 3.2)); }
  return g;
}
float fireAt(vec3 wp){
  vec2 u = (wp.xz - uFireGrid.xy) * uFireGrid.z;
  vec2 e = smoothstep(vec2(0.0), vec2(0.08), u) * (1.0 - smoothstep(vec2(0.92), vec2(1.0), u));
  return textureLod(tFire, u, 0.0).r * uFireGrid.w * e.x * e.y;
}
vec4 fogOf(vec3 wp){
  vec3 dv = wp - uCamPos;
  float d = length(dv);
  vec3 vd = dv / max(d, 1e-4);
  float dens = uFog.x * (1.0 + 1.6 * exp(-max(wp.y, 0.0) * uFog.y) + uMist.x * exp(-max(wp.y, 0.0) * uMist.y));
  float f = 1.0 - exp(-pow(d * dens, 1.35));
  float sunl = pow(clamp(dot(vd, uSunDir), 0.0, 1.0), uFog.z);
  vec3 fc = mix(uFogColor, uFogSun, sunl);
  // slow shimmer in the haze
  f *= 1.0 + 0.07 * sin(uTime * 0.7 + wp.x * 0.11 + wp.z * 0.17) * smoothstep(8.0, 40.0, d);
  return vec4(fc, clamp(f, 0.0, 0.68));
}
vec3 applyFog(vec3 col, vec3 wp){ vec4 f = fogOf(wp); return mix(col, f.rgb, f.a); }
`;

const FRAG_HEAD = HEAD + 'layout(location = 0) out highp vec4 fragColor;\n';

// ---------------------------------------------------------------- lavender (stems + leaves + florets)
const LAV_VS = HEAD + COMMON + /* glsl */`
in vec3 position; in vec3 normal; in vec4 color; in vec2 uv; in vec2 uv1;
in vec4 iR0; in vec4 iR1; in vec4 iR2; in vec4 iC;
uniform float uFlipV;
out vec3 vW; out vec3 vN; out vec3 vAlb; out float vAo; out float vPart; out float vBend; out float vVar; out float vLy;

vec3 hueRotate(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a); return c*ca + cross(k,c)*sin(a) + k*dot(k,c)*(1.0-ca); }

void main(){
  float part = uv.x;
  float bend = mix(uv.y, 1.0 - uv.y, uFlipV);
  vec3 p = position;
  vec3 w = vec3(dot(iR0.xyz, p) + iR0.w, dot(iR1.xyz, p) + iR1.w, dot(iR2.xyz, p) + iR2.w);
  vec3 n = vec3(dot(iR0.xyz, normal), dot(iR1.xyz, normal), dot(iR2.xyz, normal));
  vec3 origin = vec3(iR0.w, iR1.w, iR2.w);
  // ---- colour (port of lavender.gdshader)
  vec3 col = pow(max(color.rgb, vec3(0.0)), vec3(2.2));
  float variety = floor(iC.w + 0.5);
  if (part > 0.75) {
    float hv = 0.035;
    if (variety > 0.5) {
      float l = dot(color.rgb, vec3(0.3, 0.5, 0.2));
      float t = smoothstep(0.28, 0.56, l);
      vec3 pc = mix(vec3(0.60,0.52,0.56), vec3(0.90,0.75,0.84), t);
      vec3 wc = mix(vec3(0.66,0.68,0.61), vec3(0.93,0.93,0.91), t);
      vec3 c = variety < 1.5 ? pc : wc;
      c *= 0.82 + 0.36 * clamp((l - 0.30) / 0.32, 0.0, 1.0);
      col = pow(max(c, vec3(0.0)), vec3(2.2));
      hv = 0.012;
    }
    col = max(hueRotate(col, iC.x * hv * 6.2831), vec3(0.0));
  }
  col *= 1.0 + iC.y * 0.12;
  // ---- wind (travelling gusts + per-stem flutter, weight grows toward the tips)
  vec2 wd = normalize(uWind.xy + vec2(1e-5));
  float t = uTime * uWind.w;
  float pw = dot(origin.xz, wd) * 0.12 * 6.2831;
  float g = 0.5 + 0.5 * sin(t * 0.9 - pw);
  float gust = g * g * 0.85 + 0.3 * (0.5 + 0.5 * sin(t * 2.3 - pw * 2.1 + origin.x * 0.37 + origin.z * 0.21));
  float ph = (uv1.x + iC.z) * 6.2831;
  vec2 fl = vec2(sin(t * 4.1 + ph), cos(t * 3.3 + ph * 1.7)) * 0.45 * (0.35 + gust);
  vec2 d = (wd * gust + fl * 0.4) * uWind.z * 0.09 * bend;
  w += vec3(d.x, -dot(d, d) * 2.5, d.y);
  vW = w; vN = n; vAlb = col; vAo = color.a; vPart = part; vBend = bend; vVar = variety; vLy = position.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const LAV_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec3 vW; in vec3 vN; in vec3 vAlb; in float vAo; in float vPart; in float vBend; in float vVar; in float vLy;
uniform float uFloretGain;
uniform float uSpike;
void main(){
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCamPos - vW);
  float isF = step(0.75, vPart);
  float vis = sunVis(vW);
  float ndl = dot(N, uSunDir);
  float wrap = clamp((ndl + 0.45) / 1.45, 0.0, 1.0);
  float ao = mix(0.45, 1.0, clamp(vAo, 0.0, 1.0));
  ao *= mix(0.78, 1.0, smoothstep(0.0, 0.55, vBend + 0.25 * isF));
  ao *= mix(mix(0.06, 0.22, isF), 1.0, smoothstep(0.04, 0.42, vLy));
  // fine spike texture for the coarse LODs: vertical streaks of florets / gaps
  float streak = vnoise(vec2((vW.x + vW.z) * 55.0, vW.y * 9.0)) * 0.6 + vnoise(vec2((vW.x - vW.z) * 120.0, vW.y * 22.0)) * 0.4;
  float spk = mix(1.0, 0.35 + 1.05 * streak, uSpike * (0.4 + 0.6 * isF));
  vec3 hemi = hemiOf(N);
  vec3 sun = uSunColor * vis;
  // fake translucency: looking toward the sun through petals / leaves
  float vs = clamp(dot(-V, uSunDir), 0.0, 1.0);
  float trans = pow(vs, 2.2) * mix(0.30, 0.85, isF);
  vec3 tint = mix(vec3(1.0), normalize(vAlb + 0.02) * 1.6, 0.35);
  vec3 col = vAlb * spk * (sun * wrap * 0.9 + hemi) * ao;
  col += vAlb * spk * tint * sun * trans * ao * 0.9;
  // rim sheen on the leaf fuzz
  col += vAlb * sun * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0) * 0.18 * (1.0 - isF);
  col += min(moteGlow(vW), vec3(0.5)) * isF * (vAlb * 2.2 + 0.02) * uFloretGain;
  fragColor = vec4(applyFog(col, vW), 1.0);
}`;

// ---------------------------------------------------------------- grass tiles / tufts (instance = x,y,z,yaw | sxz,sy)
const GRASS_VS = HEAD + COMMON + /* glsl */`
in vec3 position; in vec3 normal; in vec4 color; in vec2 uv;
in vec4 iA; in vec2 iB;
uniform float uFlipV; uniform float uGrassH;
out vec3 vW; out vec3 vN; out float vRand; out float vDry; out float vH;
void main(){
  float h = mix(uv.y, 1.0 - uv.y, uFlipV);
  float c = cos(iA.w), s = sin(iA.w);
  vec3 p = vec3(position.x * iB.x, position.y * iB.y * uGrassH, position.z * iB.x);
  vec3 w = vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c) + iA.xyz;
  vec3 n = vec3(normal.x * c + normal.z * s, normal.y, -normal.x * s + normal.z * c);
  vec2 wd = normalize(uWind.xy + vec2(1e-5));
  float gust = 0.5 + 0.5 * sin(uTime * 1.1 - dot(w.xz, wd) * 0.35 + 1.7 * sin(w.x * 0.05));
  float fl = sin(uTime * 3.1 + w.x * 2.3 + w.z * 1.7 + color.r * 6.28);
  float k = h * h;
  vec2 off = wd * (gust * 1.4 - 0.3) * 0.06 + vec2(fl, fl * 0.6) * 0.012;
  w.xz += off * k * iB.y; w.y -= length(off) * k * 0.5;
  vW = w; vN = normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.5)); vRand = color.r; vDry = color.g; vH = h;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const GRASS_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec3 vW; in vec3 vN; in float vRand; in float vDry; in float vH;
void main(){
  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCamPos - vW);
  float patchN = vnoise(vW.xz * 0.35);
  vec3 root = pow(vec3(0.13, 0.19, 0.06), vec3(2.2));
  vec3 tipA = pow(vec3(0.42, 0.47, 0.17), vec3(2.2));
  vec3 tipB = pow(vec3(0.32, 0.42, 0.13), vec3(2.2));
  vec3 tip = mix(tipA, tipB, vRand);
  tip = mix(tip, tip * vec3(1.1, 1.04, 0.85), patchN);
  vec3 alb = mix(root, tip, smoothstep(0.0, 0.9, vH)) * mix(0.8, 1.12, vRand) * 2.2;
  alb = mix(alb, pow(vec3(0.62, 0.55, 0.28), vec3(2.2)) * mix(0.7, 1.0, vH) * 2.2, step(0.95, vDry) * 0.85);
  float vis = sunVis(vW);
  float wrap = clamp((dot(N, uSunDir) + 0.5) / 1.5, 0.0, 1.0);
  float ao = mix(0.35, 1.0, smoothstep(0.0, 0.7, vH));
  vec3 hemi = hemiOf(N);
  float vs = clamp(dot(-V, uSunDir), 0.0, 1.0);
  vec3 col = alb * (uSunColor * vis * (wrap * 0.8 + pow(vs, 2.0) * 0.7) + hemi + heroLit(vW, N)) * ao;
  fragColor = vec4(applyFog(col, vW), 1.0);
}`;

// ---------------------------------------------------------------- generic props (vertex colour albedo), optional instancing (rows)
export function propVS(instanced) {
  return HEAD + COMMON + (instanced ? '#define INSTANCED\n' : '') + /* glsl */`
in vec3 position; in vec3 normal; in vec4 color;
#ifdef INSTANCED
in vec4 iR0; in vec4 iR1; in vec4 iR2; in vec4 iC;
#endif
out vec3 vW; out vec3 vN; out vec4 vCol;
void main(){
#ifdef INSTANCED
  vec3 w = vec3(dot(iR0.xyz, position) + iR0.w, dot(iR1.xyz, position) + iR1.w, dot(iR2.xyz, position) + iR2.w);
  vec3 n = vec3(dot(iR0.xyz, normal), dot(iR1.xyz, normal), dot(iR2.xyz, normal));
#else
  vec3 w = position; vec3 n = normal;
#endif
  vW = w; vN = n; vCol = color;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
}

export const PROP_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec3 vW; in vec3 vN; in vec4 vCol;
uniform float uPropTrans;
uniform float uAlbedoMul;
void main(){
  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCamPos - vW);
  vec3 alb = pow(max(vCol.rgb, vec3(0.0)), vec3(2.2)) * uAlbedoMul;
  float vis = sunVis(vW);
  float wrap = clamp((dot(N, uSunDir) + 0.3) / 1.3, 0.0, 1.0);
  vec3 hemi = hemiOf(N);
  float vs = clamp(dot(-V, uSunDir), 0.0, 1.0);
  vec3 col = alb * (uSunColor * vis * (wrap + pow(vs, 2.0) * uPropTrans) + hemi + heroLit(vW, N));
  col += moteGlow(vW) * alb * 1.5;
  fragColor = vec4(applyFog(col, vW), 1.0);
}`;

// ---------------------------------------------------------------- hedge cores: procedural leafy surface
export const HEDGE_VS = propVS(false);
export const HEDGE_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec3 vW; in vec3 vN; in vec4 vCol;
uniform sampler2D tLeaf;
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  vec3 an = abs(N); an /= (an.x + an.y + an.z);
  float sc = 1.6;
  vec4 a = texture(tLeaf, vW.zy * sc) * an.x + texture(tLeaf, vW.xz * sc) * an.y + texture(tLeaf, vW.xy * sc) * an.z;
  vec4 b = texture(tLeaf, vW.zy * sc * 3.1 + 0.37) * an.x + texture(tLeaf, vW.xz * sc * 3.1 + 0.37) * an.y + texture(tLeaf, vW.xy * sc * 3.1 + 0.37) * an.z;
  float lum = a.r * 0.65 + b.r * 0.35;            // 0 gap .. 1 lit leaf
  vec3 gA = pow(vec3(0.10, 0.20, 0.05), vec3(2.2));
  vec3 gB = pow(vec3(0.30, 0.42, 0.10), vec3(2.2));
  float hv = vnoise(vW.xz * 0.6 + vW.y * 0.8);
  vec3 alb = mix(gA, gB, lum) * mix(0.8, 1.2, hv) * 1.6;
  float vis = sunVis(vW);
  float ndl = dot(N, uSunDir);
  float wrap = clamp((ndl + 0.5) / 1.5, 0.0, 1.0);
  float ao = mix(0.25, 1.0, lum * 0.8 + 0.2) * mix(0.5, 1.0, smoothstep(0.0, 1.4, vW.y));
  vec3 hemi = hemiOf(N);
  float vs = clamp(dot(-V, uSunDir), 0.0, 1.0);
  vec3 col = alb * (uSunColor * vis * (wrap + pow(vs, 2.0) * 0.55) + hemi) * ao;
  fragColor = vec4(applyFog(col, vW), 1.0);
}`;

// ---------------------------------------------------------------- tree leaf cards (alpha tested)
export const LEAF_VS = HEAD + COMMON + /* glsl */`
in vec3 position; in vec3 normal; in vec4 color; in vec2 uv;
out vec3 vW; out vec3 vN; out vec4 vCol; out vec2 vUv;
void main(){
  vec3 w = position;
  float s = sin(uTime * 1.3 + w.x * 0.35 + w.z * 0.21) + 0.5 * sin(uTime * 2.7 + w.y * 1.3 + color.a * 6.28);
  w += vec3(s, 0.2 * s, s * 0.6) * 0.03 * (0.4 + color.a);
  vW = w; vN = normal; vCol = color; vUv = vec2(uv.x, uv.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
export const LEAF_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec3 vW; in vec3 vN; in vec4 vCol; in vec2 vUv;
uniform sampler2D tLeaf;
uniform vec3 uColA; uniform vec3 uColB; uniform vec3 uUnder; uniform vec3 uBack; uniform vec3 uLeafGrade;
void main(){
  vec4 t = texture(tLeaf, vUv);
  if (t.a < 0.30) discard;
  vec3 N = normalize(vN); bool front = gl_FrontFacing; if (!front) N = -N;
  vec3 V = normalize(uCamPos - vW);
  vec3 base = mix(uColA, uColB, vCol.a);
  vec3 tc = pow(t.rgb, vec3(2.2));
  vec3 alb = base * tc * 0.85 * uLeafGrade;
  if (!front) alb = mix(alb, uUnder * tc * uLeafGrade, 0.5);
  float ao = vCol.r;
  float vis = sunVis(vW);
  float wrap = clamp((dot(N, uSunDir) + 0.4) / 1.4, 0.0, 1.0);
  vec3 hemi = hemiOf(N);
  float vs = clamp(dot(-V, uSunDir), 0.0, 1.0);
  vec3 col = alb * (uSunColor * vis * wrap + hemi) * ao + uBack * uSunColor * vis * pow(vs, 2.0) * ao * 0.07;
  fragColor = vec4(applyFog(col, vW), 1.0);
}`;

// ---------------------------------------------------------------- terrain (baked ground colour + procedural detail)
export const GROUND_VS = HEAD + COMMON + /* glsl */`
in vec3 position; in vec2 uv;
out vec3 vW; out vec2 vUv;
void main(){ vW = position; vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
export const GROUND_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec3 vW; in vec2 vUv;
uniform sampler2D tGround;
uniform sampler2D tDetail;
uniform sampler2D tPath;
uniform float uGroundGain; uniform vec3 uGroundTint;
void main(){
  vec3 g = texture(tGround, vUv).rgb;
  g = pow(g, vec3(2.2));
  float dist = length(vW - uCamPos);
  float k = 1.0 / (1.0 + dist * 0.06);
  // detail octaves are only worth their fetches near the eye (the fine ones vanish into the mip chain / haze anyway)
  float d1 = texture(tDetail, vW.xz * 0.9).r - 0.5, d2 = 0.0, d3 = 0.0;
  if (dist < 90.0) d2 = texture(tDetail, vW.xz * 4.3 + 0.3).r - 0.5;
  if (dist < 32.0) d3 = texture(tDetail, vW.xz * 17.0 + 0.7).g - 0.5;
  g *= 1.0 + (d1 * 0.55 + d2 * 0.5 + d3 * 0.45) * k * 1.4;
  float gl = dot(g, vec3(0.2126, 0.7152, 0.0722));
  float pm = texture(tPath, vUv).r;                                           // 1 on the stone path (painted from the route curve), 0 on soil
  vec3 base = mix(vec3(gl), g, 0.55) * uGroundTint * mix(vec3(1.0), vec3(1.22, 0.97, 0.90), pm) + vec3(0.005, 0.008, 0.017);   // night lift: the unlit flanks keep a faint blue-green body
  float fire = fireAt(vW);
  vec3 warm = uMoteColor * fire;
  vec3 col = base * uGroundGain + moteGlow(vW) * base * 1.2 + base * heroLit(vW, vec3(0.0, 1.0, 0.0)) * 0.12 + base * (vec3(0.04, 0.06, 0.16) * uHero.w);
  // warm firefly pools: stones take the colour of the nearby motes (stone albedo carries it, soil only a little)
  col += (base * 2.6 + vec3(0.004, 0.002, 0.0)) * warm * mix(0.8, 1.5, pm);
  // moonlit sheen on the polished stones: GGX-ish lobe along the moon reflection, broken up by the stone texture
  if (pm > 0.02 && dist < 70.0) {
    vec3 V = normalize(uCamPos - vW), H = normalize(uSunDir + V);
    vec3 Nn = normalize(vec3(d2 * 0.22 + d3 * 0.10, 1.0, d3 * 0.14 - d2 * 0.10));
    float nh = max(dot(Nn, H), 0.0);
    float stone = smoothstep(0.012, 0.05, gl);                                // cracks / mortar stay dull
    float sh = (pow(nh, 26.0) * 0.55 + pow(nh, 7.0) * 0.10) * pm * stone * sunVis(vW);
    col += vec3(0.30, 0.42, 0.80) * sh * (1.0 - smoothstep(35.0, 70.0, dist)) * 0.55;
    col += warm * pow(nh, 14.0) * pm * stone * 0.35;                          // warm specular glint where the lights pool
  }
  fragColor = vec4(applyFog(col, vW), 1.0);
}`;

// ---------------------------------------------------------------- sky panes (the 6 baked backdrop faces)
export const SKY_VS = HEAD + /* glsl */`
in vec3 position; in vec2 uv;
uniform vec3 uCamPos;
out vec2 vUv;
void main(){ vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position + uCamPos, 1.0); }`;
export const SKY_FS = FRAG_HEAD + /* glsl */`
in vec2 vUv;
uniform sampler2D tSky;
uniform float uSkyGain;
void main(){ vec3 c = pow(texture(tSky, vUv).rgb, vec3(2.2)); c *= (1.0 + 0.9 * (1.0 - smoothstep(0.0, 0.15, dot(c, vec3(0.3333))))) * uSkyGain; fragColor = vec4(c, 0.0); }   // dark backdrop (tree line) lifted a little: the Godot frame has haze + glow over it   // alpha 0 = backdrop, exempt from the AgX tone map`;

// ---------------------------------------------------------------- light motes (instanced additive billboards)
export const MOTE_VS = HEAD + /* glsl */`
in vec3 position; in vec4 iP;         // xyz = world pos, w = phase
uniform float uTime; uniform vec3 uCamPos; uniform float uPixelScale;
out vec2 vQ; out float vPh; out float vDist; out float vBok;
void main(){
  vec4 mv = viewMatrix * vec4(iP.xyz, 1.0);
  float d = max(-mv.z, 0.1);
  float size = (0.042 + 0.046 * fract(iP.w * 7.13));
  float bok = step(0.90, fract(iP.w * 11.37)) * smoothstep(3.0, 9.0, d);        // ~1 in 6 distant motes becomes an out-of-focus bokeh disc
  mv.xy += position.xy * size * (1.0 + 0.6 * smoothstep(8.0, 1.0, d)) * (1.0 + bok * (2.2 + 0.06 * d));
  vQ = position.xy; vPh = iP.w; vDist = d; vBok = bok;
  gl_Position = projectionMatrix * mv;
}`;
export const MOTE_FS = FRAG_HEAD + `
in vec2 vQ; in float vPh; in float vDist; in float vBok;
uniform float uTime; uniform vec3 uMoteColor;
void main(){
  float r = length(vQ);
  float core = exp(-r * r * 9.0) * (1.0 - smoothstep(0.7, 1.0, r));
  float halo = exp(-r * r * 2.2) * 0.35 * (1.0 - smoothstep(0.55, 1.0, r));   // zero at the quad edge (no square halos on close motes)
  float spike = (exp(-abs(vQ.x) * 22.0) * exp(-abs(vQ.y) * 3.0) + exp(-abs(vQ.y) * 22.0) * exp(-abs(vQ.x) * 3.0)) * 0.5 * step(0.55, fract(vPh * 3.7));
  float tw = 0.55 + 0.45 * sin(uTime * (1.2 + fract(vPh * 5.3) * 2.2) + vPh * 40.0);
  float fade = smoothstep(0.3, 1.5, vDist) * (1.0 - smoothstep(35.0, 60.0, vDist));
  vec3 c = mix(uMoteColor, vec3(1.0, 0.92, 0.7), core) * (core + halo + spike) * tw * fade * 4.2;
  if (vBok > 0.01) {                                                             // bokeh: flat soft disc with a brighter rim (lens look), dimmer than the sharp core
    float disc = 1.0 - smoothstep(0.82, 1.0, r), rim = smoothstep(0.55, 0.9, r) * disc;
    vec3 bc = mix(uMoteColor, vec3(1.0, 0.86, 0.55), 0.3) * (disc * 0.12 + rim * 0.05) * (0.6 + 0.4 * tw) * fade * 1.4;
    c = mix(c, bc, vBok);
  }
  if (c.r + c.g + c.b < 0.002) discard;
  fragColor = vec4(c, 1.0);
}`;

// ---------------------------------------------------------------- god rays (large additive cards along the sun direction)
export const RAY_VS = HEAD + COMMON + /* glsl */`
in vec3 position; in vec2 uv; in float aSeed;
out vec2 vUv; out float vSeed; out vec3 vW;
void main(){ vUv = uv; vSeed = aSeed; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
export const RAY_FS = FRAG_HEAD + COMMON + /* glsl */`
in vec2 vUv; in float vSeed; in vec3 vW;
uniform float uRayGain;
void main(){
  float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
  across = pow(clamp(across, 0.0, 1.0), 1.6);
  float along = smoothstep(0.0, 0.18, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
  float n = 0.55 + 0.45 * sin(vUv.x * 14.0 + vSeed * 20.0 + uTime * 0.35) * sin(vUv.y * 5.0 + vSeed * 9.0 - uTime * 0.22);
  vec3 dv = vW - uCamPos; float d = length(dv); vec3 vd = dv / d;
  float facing = pow(clamp(dot(vd, uSunDir), 0.0, 1.0), 1.5) * 0.9 + 0.1;
  float fade = smoothstep(3.0, 14.0, d) * (1.0 - smoothstep(45.0, 90.0, d));
  float a = across * along * n * facing * fade * uRayGain;
  vec3 c = vec3(0.50, 0.62, 1.0) * a;     // cool moon shafts
  fragColor = vec4(c, 1.0);
}`;

// ---------------------------------------------------------------- blob shadows (multiply)
export const BLOB_VS = HEAD + /* glsl */`
in vec3 position; in vec2 uv; in vec4 iB;   // xyz centre, w radius
out vec2 vUv;
void main(){ vUv = uv; vec3 w = vec3(iB.x + position.x * iB.w, iB.y + 0.025, iB.z + position.z * iB.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`;
export const BLOB_FS = FRAG_HEAD + /* glsl */`
in vec2 vUv;
void main(){ float r = length(vUv * 2.0 - 1.0); float a = pow(clamp(1.0 - r, 0.0, 1.0), 1.5) * 0.55; fragColor = vec4(vec3(1.0 - a), 1.0); }`;


// ---------------------------------------------------------------- lavender spike cards (procedural LODs, see live3d.js makeSpikeBush)
// attributes: aux = (part 0 stem / .5 blade / 1 head, wind weight, phase, tone), cuv = (u across, v along) of a head card; iF = LOD cross-fade (1 full, 0..1 / -1..0 dither)
// Lighting, baked-shadow lookup, mote glow and fog are evaluated per VERTEX (cards are a few cm wide, so it is indistinguishable) - the fragment shader only draws the floret pattern.
export const SPIKE_VS = HEAD + COMMON + /* glsl */`
in vec3 position; in vec3 normal; in vec4 aux; in vec2 cuv;
in vec4 iR0; in vec4 iR1; in vec4 iR2; in vec4 iC; in float iF;
uniform vec4 uLavGain;
out vec3 vLit; out vec3 vTr; out vec3 vGlow; out vec4 vFog; out vec4 vAux; out vec2 vC; out vec4 vI; flat out float vF; out float vLy;
void main(){
  vec3 p = position;
  vec3 w = vec3(dot(iR0.xyz, p) + iR0.w, dot(iR1.xyz, p) + iR1.w, dot(iR2.xyz, p) + iR2.w);
  vec3 n = normalize(vec3(dot(iR0.xyz, normal), dot(iR1.xyz, normal), dot(iR2.xyz, normal)));
  vec3 origin = vec3(iR0.w, iR1.w, iR2.w);
  float bend = aux.y;
  vec2 wd = normalize(uWind.xy + vec2(1e-5));
  float t = uTime * uWind.w;
  float pw = dot(origin.xz, wd) * 0.12 * 6.2831;
  float g = 0.5 + 0.5 * sin(t * 0.9 - pw);
  float gust = g * g * 0.85 + 0.3 * (0.5 + 0.5 * sin(t * 2.3 - pw * 2.1 + origin.x * 0.37 + origin.z * 0.21));
  float ph = (aux.z + iC.z) * 6.2831;
  vec2 fl = vec2(sin(t * 4.1 + ph), cos(t * 3.3 + ph * 1.7)) * 0.45 * (0.35 + gust);
  vec2 d = (wd * gust + fl * 0.4) * uWind.z * 0.09 * bend;
  w += vec3(d.x, -dot(d, d) * 2.5, d.y);
  // lighting at the vertex
  vec3 V = normalize(uCamPos - w);
  vec3 sun = uSunColor * sunVis(w);
  float wrap = clamp((dot(n, uSunDir) + 0.45) / 1.45, 0.0, 1.0);
  vec3 hemi = hemiOf(n);
  float isHead = step(0.75, aux.x), isBlade = step(0.25, aux.x) * (1.0 - isHead);
  float trans = mix(mix(0.25, 0.45, isBlade), 0.85, isHead);
  float vs = clamp(dot(-V, uSunDir), 0.0, 1.0);
  vLit = sun * wrap * 0.9 + hemi + heroLit(w, n) + uMoteColor * (fireAt(w) * (0.45 + 0.4 * n.y));
  vTr = sun * pow(vs, 2.2) * trans * uLavGain.z;
  vTr += sun * pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) * 0.12 * mix(1.0, 0.3, isHead);   // rim sheen rides on the same channel
  vGlow = isHead > 0.5 ? min(moteGlow(w), vec3(0.5)) : vec3(0.0);
  vFog = fogOf(w);
  vAux = aux; vC = cuv; vI = iC; vF = iF; vLy = position.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

export const SPIKE_FS = FRAG_HEAD + /* glsl */`
in vec3 vLit; in vec3 vTr; in vec3 vGlow; in vec4 vFog; in vec4 vAux; in vec2 vC; in vec4 vI; flat in float vF; in float vLy;
uniform float uWhorls;
uniform vec3 uCalyx; uniform vec3 uCorolla;        // violet (linear)
uniform vec3 uPinkA; uniform vec3 uPinkB; uniform vec3 uWhiteA; uniform vec3 uWhiteB;
uniform vec3 uStem; uniform vec3 uBladeA; uniform vec3 uBladeB;
uniform vec4 uLavGain;                              // x floret, y foliage, z sun-trans, w spare
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 hueRotate(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a); return c*ca + cross(k,c)*sin(a) + k*dot(k,c)*(1.0-ca); }
void main(){
  if (vF < 1.0) {                                    // dithered LOD cross-fade (near LOD keeps thr < f, far LOD keeps the complement)
    float thr = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    bool keep = vF >= 0.0 ? (thr < vF) : (thr >= 1.0 + vF);
    if (!keep) discard;
  }
  float part = vAux.x, tone = vAux.w;
  bool head = part > 0.75, blade = !head && part > 0.25;
  float variety = floor(vI.w + 0.5);
  vec3 alb; float ao;
  float ly = smoothstep(0.02, 0.5, vLy);
  if (head) {
    float cx = (vC.x - 0.5) * 2.0, v = vC.y;
    float wv = v * uWhorls, wf = fract(wv), wi = floor(wv);
    float pr = mix(0.38, 1.0, smoothstep(0.0, 0.25, v)) * sqrt(clamp(1.0 - pow(max(v - 0.55, 0.0) / 0.45, 1.8), 0.0, 1.0));
    float edge = pr * (0.72 + 0.28 * sin(3.14159 * wf + wi * 1.7) * (0.6 + 0.6 * hash12(vec2(wi, vAux.z * 17.0))));
    if (abs(cx) > edge) discard;
    float fx = cx / max(edge, 0.05);
    float par = mod(wi, 2.0) * 2.0 - 1.0, jit = (hash12(vec2(wi, vAux.z * 31.0)) - 0.5) * 0.5;
    float bA = smoothstep(0.85, 0.05, length(vec2((fx - 0.5 * par - jit) * 1.1, (wf - 0.55) * 1.6)));
    float bB = smoothstep(0.85, 0.05, length(vec2((fx + 0.5 * par + jit) * 1.1, (wf - 0.35) * 1.6)));
    float hs = hash12(vec2(wi * 3.0 + floor(fx * 1.5 + 1.5), vAux.z * 91.0));
    float lite = clamp(max(bA, bB * 0.8) * (0.55 + 0.55 * hs) + 0.1 + (1.0 - v) * 0.05, 0.0, 1.0);
    vec3 ca, cb;
    if (variety < 0.5) { ca = uCalyx; cb = uCorolla; }
    else if (variety < 1.5) { ca = uPinkA; cb = uPinkB; }
    else { ca = uWhiteA; cb = uWhiteB; }
    alb = mix(ca, cb, lite);
    float hv = variety < 0.5 ? 0.035 : 0.012;
    alb = max(hueRotate(alb, variety < 0.5 ? (tone - 0.5) * 0.08 + (vI.x - 0.25) * 0.38 : (tone - 0.5) * 0.05 + vI.x * hv * 6.2831), vec3(0.0));   // violet: vI.x is the drift field (deep violet <-> blue-violet)
    alb = mix(alb, uBladeA * 1.6, (1.0 - smoothstep(0.0, 0.14, v)) * 0.75);     // calyx base is green
    alb *= uLavGain.x * (variety > 0.5 ? 0.72 : 1.0) * mix(0.62, 1.0, clamp((part - 0.8) * 5.0, 0.0, 1.0));
    ao = mix(0.55, 1.0, ly) * mix(0.8, 1.0, v);
  } else if (blade) {
    alb = mix(uBladeA, uBladeB, smoothstep(0.0, 0.95, vC.y)) * (0.8 + 0.4 * tone) * uLavGain.y;
    ao = mix(0.30, 1.0, smoothstep(0.0, 0.8, vC.y)) * mix(0.55, 1.0, ly);
  } else {
    alb = uStem * mix(0.8, 1.15, vC.y) * (0.85 + 0.3 * tone) * uLavGain.y;
    ao = mix(0.25, 1.0, smoothstep(0.0, 0.5, vLy));
  }
  alb *= 1.0 + vI.y * 0.16;
  vec3 tint = mix(vec3(1.0), normalize(alb + 0.02) * 1.6, 0.35);
  vec3 col = alb * (vLit + tint * vTr) * ao + vGlow * (alb * 2.2 + 0.02);
  fragColor = vec4(mix(col, vFog.rgb, vFog.a), 1.0);
}`;


// far-field lavender (>30 m): opaque lumpy dome, no discard, no floret maths - colour from the same palette, subtle vertical streaks
export const SPIKE_FAR_FS = FRAG_HEAD + /* glsl */`
in vec3 vLit; in vec3 vTr; in vec3 vGlow; in vec4 vFog; in vec4 vAux; in vec2 vC; in vec4 vI; flat in float vF; in float vLy;
uniform vec3 uCalyx; uniform vec3 uCorolla;
uniform vec3 uPinkA; uniform vec3 uPinkB; uniform vec3 uWhiteA; uniform vec3 uWhiteB;
uniform vec3 uBladeA; uniform vec3 uBladeB;
uniform vec4 uLavGain;
vec3 hueRotate(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a); return c*ca + cross(k,c)*sin(a) + k*dot(k,c)*(1.0-ca); }
void main(){
  if (vF < 1.0) {
    float thr = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    bool keep = vF >= 0.0 ? (thr < vF) : (thr >= 1.0 + vF);
    if (!keep) discard;
  }
  float variety = floor(vI.w + 0.5), tone = vAux.w;
  float streak = 0.5 + 0.5 * sin(vC.x * 52.0 + vC.y * 7.0 + vAux.z * 40.0);
  float top = smoothstep(0.22, 0.6, vC.y);
  vec3 ca, cb; if (variety < 0.5) { ca = uCalyx; cb = uCorolla; } else if (variety < 1.5) { ca = uPinkA; cb = uPinkB; } else { ca = uWhiteA; cb = uWhiteB; }
  vec3 head = mix(ca, cb, 0.25 + 0.6 * streak * (0.5 + 0.5 * vC.y));
  head = max(hueRotate(head, variety < 0.5 ? (tone - 0.5) * 0.08 + (vI.x - 0.25) * 0.38 : (tone - 0.5) * 0.05), vec3(0.0)) * uLavGain.x * (variety > 0.5 ? 0.72 : 1.0) * 0.8;
  vec3 leaf = mix(uBladeA, uBladeB, vC.y) * uLavGain.y;
  vec3 alb = mix(leaf, head, top) * (1.0 + vI.y * 0.16) * (0.82 + 0.3 * streak * top);
  float ao = mix(0.35, 1.0, smoothstep(0.0, 0.8, vC.y));
  vec3 col = alb * (vLit + vTr) * ao + vGlow * (alb * 2.2 + 0.02);
  fragColor = vec4(mix(col, vFog.rgb, vFog.a), 1.0);
}`;

// lavender palette (sRGB in the comments, linear in the uniforms); tuned numerically against the Godot stills (tools/look.mjs)
const lin = (r, g, b) => new THREE.Vector3(Math.pow(r, 2.2), Math.pow(g, 2.2), Math.pow(b, 2.2));
export const LAV = {
  uWhorls: { value: 11 },
  uCalyx: { value: lin(0.24, 0.11, 0.62) }, uCorolla: { value: lin(0.56, 0.27, 0.97) },
  uPinkA: { value: lin(0.58, 0.34, 0.54) }, uPinkB: { value: lin(0.90, 0.52, 0.80) },
  uWhiteA: { value: lin(0.62, 0.64, 0.58) }, uWhiteB: { value: lin(0.82, 0.82, 0.80) },
  uStem: { value: lin(0.44, 0.43, 0.28) }, uBladeA: { value: lin(0.27, 0.31, 0.22) }, uBladeB: { value: lin(0.50, 0.54, 0.40) },
  uLavGain: { value: new THREE.Vector4(1.0, 1.9, 0.5, 0) },
};
export const LAV_UNI = () => { const Q = new URLSearchParams(location.search); if (Q.has('lg')) LAV.uLavGain.value.fromArray(Q.get('lg').split(',').map(Number)); return Object.assign({}, LAV); };

export function material(vs, fs, uniforms = {}, opts = {}) {
  return new THREE.RawShaderMaterial(Object.assign({
    glslVersion: THREE.GLSL3,
    vertexShader: vs, fragmentShader: fs,
    uniforms: Object.assign({}, S, uniforms),
    side: THREE.DoubleSide,
  }, opts));
}

export { LAV_VS, LAV_FS, GRASS_VS, GRASS_FS };
