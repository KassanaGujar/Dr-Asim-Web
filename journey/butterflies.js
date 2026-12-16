/* LiveButterflies: real 3D butterflies + GPU stardust trails (WebGL2, no dependencies).
 * window.LiveButterflies = { init(gl, opts), setRealm(realmId, liveJson, speciesJson), update(frameFloat, timeSec, dtSec, camera), draw(view, proj, depthTex, viewport) }
 * Conventions: butterfly local space: body along Z (head at -Z), up +Y, wings spread along X. Godot/GL world, Y up.
 * liveJson.light.dir = direction the light TRAVELS (scene -> away from light); set opts.lightDirIsToLight=true if it already points toward the light.

 * opts.three=true: draw into a host (three.js) framebuffer without clearing depth. See LIVE-CONTRACT.md.
 * depthTex: aux plate texture, G = log depth; uploaded top-row-first (no FLIP_Y) unless opts.depthFlipY === false.
 */
(function () {
'use strict';
var TAU = Math.PI * 2;
var gl = null, O = {}, ok = false;

/* ------------------------------------------------------------------ utils */
function hex(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }
function rgba(h, a) { var c = hex(h); return 'rgba(' + (c[0] * 255 | 0) + ',' + (c[1] * 255 | 0) + ',' + (c[2] * 255 | 0) + ',' + a + ')'; }
function lin(c) { return [Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2)]; }
function mixc(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function sstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
var rs = 2463534242;
function rnd() { rs ^= rs << 13; rs >>>= 0; rs ^= rs >>> 17; rs ^= rs << 5; rs >>>= 0; return rs / 4294967296; }
function hashStr(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }
function mkCanvas(w, h) {
  if (typeof document !== 'undefined') { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h);
}

/* ------------------------------------------------------------------ species (fallback) */
var SPECIES = {
  gold: { span: .105, tail: .5, wide: 1, irid: { amount: .12, a: [1, .78, .25], b: [1, .55, .15] }, sheen: .6, trail: [1, .82, .38],
    up: { c0: '#ffcf3a', c1: '#ff9a1a', m: '#1b1005', mw: .07, v: '#7a4a08', va: .45, dots: 7, dc: '#ffe680', ex: ['glow'] },
    un: { c0: '#f2d27a', c1: '#d9a443', m: '#5a3a10', mw: .04, v: '#8a5a1a', va: .5, dots: 0, ex: [] } },
  violet: { span: .09, tail: 0, wide: 1.05, irid: { amount: .35, a: [.35, .1, .7], b: [.55, .6, 1] }, sheen: .6, trail: [.8, .64, 1],
    up: { c0: '#3a1470', c1: '#a66bff', m: '#12062a', mw: .06, v: '#1a0a3a', va: .4, dots: 6, dc: '#e8dcff', ex: ['glow'] },
    un: { c0: '#7a5aa8', c1: '#b99ad8', m: '#2a1048', mw: .04, v: '#4a2a78', va: .5, dots: 0, ex: ['spots'], sc: '#e8dcff' } },
  azure: { span: .13, tail: 0, wide: 1.1, irid: { amount: .6, a: [.05, .2, .8], b: [.3, .85, 1] }, sheen: .75, trail: [.35, .82, 1],
    up: { c0: '#0b2fa8', c1: '#3ec8ff', m: '#050a1a', mw: .08, v: '#06124a', va: .3, dots: 8, dc: '#ffffff', ex: ['glow'] },
    un: { c0: '#8a5a3a', c1: '#c79a6a', m: '#3a2412', mw: .04, v: '#5a3a20', va: .5, dots: 0, ex: ['ocelli'] } },
  tiger: { span: .095, tail: .35, wide: 1, irid: { amount: 0, a: [1, 1, 1], b: [1, 1, 1] }, sheen: .4, trail: [1, .69, .31],
    up: { c0: '#ff8c1a', c1: '#ffb040', m: '#140a02', mw: .06, v: '#2a1204', va: .5, dots: 6, dc: '#fff0c0', ex: ['stripes'] },
    un: { c0: '#ffc060', c1: '#ffe0a0', m: '#4a2a08', mw: .04, v: '#6a3a10', va: .5, dots: 0, ex: ['stripes'] } },
  white: { span: .065, tail: 0, wide: .95, irid: { amount: .08, a: [1, 1, 1], b: [.8, .9, 1] }, sheen: .5, trail: [1, 1, 1],
    up: { c0: '#f2f2ec', c1: '#ffffff', m: '#8a8a86', mw: .015, v: '#a0a09a', va: .5, dots: 0, ex: ['apex'] },
    un: { c0: '#e8e6a0', c1: '#f6f4c0', m: '#a8a870', mw: .02, v: '#98986a', va: .6, dots: 0, ex: [] } },
  magpie: { span: .08, tail: 0, wide: 1, irid: { amount: .15, a: [.1, .1, .2], b: [.3, .4, .8] }, sheen: .55, trail: [.85, .92, 1],
    up: { c0: '#0a0a0e', c1: '#16161d', m: '#050507', mw: .05, v: '#2a2a35', va: .5, dots: 5, dc: '#ffffff', ex: ['band'] },
    un: { c0: '#d8d4cc', c1: '#ffffff', m: '#2a2a2a', mw: .04, v: '#707070', va: .5, dots: 0, ex: ['band'] } },
  greenvein: { span: .07, tail: 0, wide: 1, irid: { amount: 0, a: [1, 1, 1], b: [1, 1, 1] }, sheen: .35, trail: [.5, 1, .6],
    up: { c0: '#f4f7d8', c1: '#e6f1b0', m: '#1f6a2a', mw: .03, v: '#2f9a3e', va: .95, vw: 5, dots: 0, ex: [] },
    un: { c0: '#e6f0b0', c1: '#bfe07a', m: '#2f8a3a', mw: .03, v: '#2f8a3a', va: 1, vw: 6, dots: 0, ex: [] } },
  jade: { span: .115, tail: .8, wide: .95, irid: { amount: .3, a: [.05, .5, .3], b: [.3, 1, .75] }, sheen: .6, trail: [.24, 1, .69],
    up: { c0: '#073d2c', c1: '#3ddc9a', m: '#030d09', mw: .07, v: '#022014', va: .4, dots: 0, ex: ['spots', 'glow'], sc: '#b8ffe0' },
    un: { c0: '#3a7a5a', c1: '#8ad8a8', m: '#0a2418', mw: .04, v: '#164a30', va: .5, dots: 0, ex: ['spots'], sc: '#e0ffe8' } },
  crimson: { span: .1, tail: .15, wide: 1, irid: { amount: .2, a: [.5, .02, .1], b: [1, .3, .35] }, sheen: .6, trail: [1, .29, .38],
    up: { c0: '#6a0612', c1: '#ff2a3a', m: '#0c0204', mw: .07, v: '#2a0408', va: .4, dots: 9, dc: '#ffffff', ex: ['glow'] },
    un: { c0: '#a01828', c1: '#ff6a70', m: '#2a0610', mw: .04, v: '#4a0a14', va: .5, dots: 0, ex: ['spots'], sc: '#ffe0e0' } },
  amethyst: { span: .12, tail: .1, wide: 1.05, irid: { amount: .9, a: [.17, .06, .42], b: [.35, .45, 1] }, hi: [.84, .72, 1], sheen: .85, trail: [.78, .55, 1],
    up: { c0: '#1b0840', c1: '#5a2cc0', m: '#06020d', mw: .09, v: '#12062a', va: .35, dots: 10, dc: '#ffffff', ex: ['glow', 'apex'] },
    un: { c0: '#3a2468', c1: '#7a5cc0', m: '#10061f', mw: .05, v: '#1a0a38', va: .5, dots: 6, dc: '#e8d8ff', ex: ['glow'] } }
};
var DEFAULT_SP = SPECIES.violet;

/* ------------------------------------------------------------------ shaders */
var NOISE = 'float hash(vec2 p){p=fract(p*vec2(443.897,441.423));p+=dot(p,p.yx+19.19);return fract((p.x+p.y)*p.x);}' +
  'float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}';
var OCCL = 'uniform sampler2D uDepth;uniform vec3 uVP;' +
  'float occl(vec3 wp,vec3 cam){float g=clamp(log2(1.+distance(wp,cam))/7.6511,0.,1.);vec2 uv=gl_FragCoord.xy/uVP.xy;if(uVP.z>.5)uv.y=1.-uv.y;' +
  'float sg=textureLod(uDepth,uv,0.).g;return smoothstep(0.,.03,g-sg-.02);}';

var WING_VS = '#version 300 es\nprecision highp float;\n' +
  'layout(location=0) in vec3 aPos;layout(location=1) in vec3 aNrm;layout(location=2) in vec2 aUV;layout(location=3) in float aR;' +
  'layout(location=4) in vec3 aH;layout(location=5) in vec3 aAx;layout(location=6) in vec3 aWS;' +
  'uniform mat4 uV,uP,uM;uniform vec4 uAngs,uBends,uFlA;' +
  'out vec3 vW,vN;out vec2 vUV;out float vR;' +
  'void main(){vec3 uH0=aH,uAx=aAx;int wi=int(aWS.z+.5);vec3 r=aPos-uH0;float d=length(r-uAx*dot(uAx,r))/aWS.y;float a=(uAngs[wi]+uBends[wi]*d*d)*aWS.x;float c=cos(a),s=sin(a);' +
  'vec3 rr=r*c+cross(uAx,r)*s+uAx*dot(uAx,r)*(1.-c);vec3 nn=aNrm*c+cross(uAx,aNrm)*s+uAx*dot(uAx,aNrm)*(1.-c);' +
  /* flex wave: travels root -> tip, tip trails the stroke (lag ~ phase); hind wing has its own phase */
  'bool hw=(wi&1)==1;float fa=hw?uFlA.y:uFlA.x,fp=hw?uFlA.w:uFlA.z;float dd=min(d,1.15);float ph=fp-1.5708-2.3*dd;' +
  'float sn=sin(ph),cs=cos(ph);float fx=fa*dd*dd*sn;float sl=fa*(2.*dd*sn-2.3*dd*dd*cs);' +
  'vec3 rad=rr-uAx*dot(uAx,rr);rad/=max(length(rad),1e-6);nn=normalize(nn-rad*sl);rr+=nn*fx*aWS.y;' +
  'vec4 w=uM*vec4(uH0+rr,1.);vW=w.xyz;vN=mat3(uM)*nn;vUV=aUV;vR=aR;gl_Position=uP*uV*w;}';

var WING_FS = '#version 300 es\nprecision highp float;\n' + NOISE + OCCL +
  'in vec3 vW,vN;in vec2 vUV;in float vR;out vec4 o;' +
  'uniform sampler2D uUp,uUn;uniform vec3 uCam,uL,uLc,uAmb,uRim,uIC[3];uniform vec4 uMat;uniform float uTime,uExp,uGlow,uLin;' +
  'void main(){' +
  ' vec3 V=normalize(uCam-vW);vec3 N=normalize(vN);bool up=gl_FrontFacing;if(!up)N=-N;' +
  ' vec4 tx=up?texture(uUp,vUV):texture(uUn,vUV);if(tx.a<.3)discard;' +
  ' vec3 W3=vec3(.3,.59,.11);float lum=dot(tx.rgb,W3);' +
  /* vein / scale micro-normal from the texture's own luminance gradient (cotangent frame, no tangents stored) */
  ' vec2 e=vec2(1.5/1024.,1.5/512.);' +
  ' float hx=dot((up?texture(uUp,vUV+vec2(e.x,0.)):texture(uUn,vUV+vec2(e.x,0.))).rgb,W3)-lum;' +
  ' float hy=dot((up?texture(uUp,vUV+vec2(0.,e.y)):texture(uUn,vUV+vec2(0.,e.y))).rgb,W3)-lum;' +
  ' vec3 dp1=dFdx(vW),dp2=dFdy(vW);vec2 du1=dFdx(vUV),du2=dFdy(vUV);vec3 q2=cross(dp2,N),q1=cross(N,dp1);' +
  ' vec3 Tt=q2*du1.x+q1*du2.x,Bt=q2*du1.y+q1*du2.y;float iv=inversesqrt(max(max(dot(Tt,Tt),dot(Bt,Bt)),1e-20));' +
  ' float g1=vnoise(vUV*vec2(900.,520.)),g2=vnoise(vUV*vec2(180.,900.)+7.),g3=vnoise(vUV*vec2(2400.,1500.)+3.);' +
  ' float grain=.82+.36*(g1*.35+g2*.4+g3*.25);' +
  ' N=normalize(N-(Tt*hx+Bt*hy)*iv*1.6-(Tt*(g1-.5)+Bt*(g2-.5))*iv*.05);' +
  ' vec3 alb=pow(tx.rgb,vec3(2.2));' +
  ' float NdV=max(dot(N,V),0.);float ndl=dot(N,uL);float lit=max(ndl,0.);float wrap=clamp(ndl*.5+.5,0.,1.);float back=max(-ndl,0.);' +
  ' float fr=pow(1.-NdV,1.4);' +
  ' float ph=fr*1.3+(vR-.5)*.5+vnoise(vUV*26.)*.15;' +
  ' float mask=smoothstep(.025,.16,lum);float k=uMat.x*mask*(up?1.:.12);' +
  ' vec3 ia=pow(uIC[0],vec3(2.2)),ib=pow(uIC[1],vec3(2.2)),uHi=uIC[2];' +
  ' vec3 ic=mix(ia,ib,smoothstep(.1,.95,ph))*(.14+1.25*lum+.2*grain);' +
  ' alb=mix(alb,ic,k*.8);' +
  ' alb*=grain;' +
  ' vec3 film=.5+.5*cos(TAU*(vec3(0.,.33,.67)+ph*1.4));' +
  ' vec3 H=normalize(uL+V);float nh=max(dot(N,H),0.);' +
  ' float vdl=max(dot(-V,uL),0.);' +
  ' vec3 illum=uAmb+uLc*(lit*.7+wrap*.3);' +
  ' vec3 col=alb*illum+alb*.06;' +
  /* soft self-glow so colours stay readable on dark scenes */
  ' col+=alb*uGlow*(.09+.36*smoothstep(.1,.7,lum))*(.7+.3*grain);' +
  /* translucency: moonlight through the membrane; veins / dark margins are thick and block it */
  ' float thin=.3+.7*smoothstep(.05,.45,lum);' +
  ' vec3 trc=mix(alb,pow(alb,vec3(.5))*1.15,.65);' +
  ' vec3 trn=trc*(uLc+uRim*.25)*(back*(.6+.45*pow(1.-NdV*.6,1.))+pow(vdl,4.)*.8*back)*(.7+.9*(1.-vR))*thin;' +
  ' col+=trn*1.05;' +
  ' float spec=pow(nh,34.)*.85+pow(nh,7.)*.2;' +
  ' float glint=step(.955,g3)*pow(nh,8.)*1.6;' +
  ' spec=(spec*(.3+.9*grain)*(.3+.9*mask)+glint*mask)*uMat.y*smoothstep(-.05,.25,ndl+.1);' +
  ' vec3 stint=mix(vec3(1.),film*1.4,uMat.x*.7);' +
  ' col+=uLc*spec*stint*(.6+.8*mask);' +
  /* iridescent angle-dependent sheen (light independent, so it still shows at night) */
  ' float irs=uMat.x*uMat.x*mask*(up?1.:.35);' +
  ' vec3 shc=mix(ia,ib,smoothstep(.1,.9,ph))*1.6+film*.45;' +
  ' col+=shc*irs*(.05+.55*pow(1.-NdV,2.))*(.4+.6*lum)*(.6+.4*wrap);' +
  ' col+=uHi*irs*(smoothstep(.35,.6,ph)*(1.-smoothstep(.6,.9,ph))*.35*wrap+pow(nh,10.)*.5);' +
  ' col+=uHi*uMat.x*mask*(pow(nh,10.)*.5+pow(1.-NdV,3.)*.18*wrap)*(up?1.:.4);' +
  /* fresnel rim light */
  ' float rm=pow(1.-NdV,2.6);' +
  ' col+=(uRim*.9+uLc*.2)*rm*(.25+.5*uMat.y)*(.35+.65*mask)*mix(vec3(1.),ic*1.5,.5*uMat.x+.15);' +
  ' col*=uExp;col=1.-exp(-col*1.6);' +
  ' float oc=occl(vW,uCam);' +
  ' o=vec4(uLin>.5?col:pow(col,vec3(1./2.2)),smoothstep(.3,.65,tx.a)*uMat.z*(1.-oc));}';

var BODY_VS = '#version 300 es\nprecision highp float;\n' +
  'layout(location=0) in vec3 aPos;layout(location=1) in vec3 aNrm;layout(location=2) in vec2 aUV;layout(location=3) in float aR;' +
  'uniform mat4 uV,uP,uM;uniform float uTime;uniform vec4 uBP;out vec3 vW,vN;out vec2 vUV;out float vR;' +
  'void main(){float uPh=uBP.y,uTw=uBP.z,uLen=uBP.w;vec3 p=aPos;float tag=aUV.x,t=aUV.y;' +
  ' if(tag>.5&&tag<1.5){float sd=sign(p.x);p.y+=t*t*.10*uLen*sin(uTime*2.3+uPh+sd);p.x+=sd*t*t*(.06*uLen*sin(uTime*1.7+uPh*2.)+uTw*.25*uLen);p.z-=t*t*uTw*.1*uLen;}' +
  ' vec4 w=uM*vec4(p,1.);vW=w.xyz;vN=mat3(uM)*aNrm;vUV=aUV;vR=aR;gl_Position=uP*uV*w;}';

var BODY_FS = '#version 300 es\nprecision highp float;\n' + NOISE + OCCL +
  'in vec3 vW,vN;in vec2 vUV;in float vR;out vec4 o;' +
  'uniform vec3 uCam,uL,uLc,uAmb,uRim,uBC[2];uniform vec4 uBP;uniform float uExp,uGlow,uLin;' +
  'void main(){vec3 V=normalize(uCam-vW);vec3 N=normalize(vN);float tag=vUV.x;if(dot(N,V)<-.2&&tag>.5)N=-N;' +
  ' float uFade=uBP.x;vec3 uDark=uBC[0],uHair=uBC[1];float t=vUV.y;float fur=vnoise(vec2(t*190.,vR*46.));float fur2=vnoise(vec2(t*60.,vR*14.)+4.);' +
  ' float hairW=sstepx(.08,.22,t)*(1.-sstepx(.4,.62,t))*.95+.2*fur;' +
  ' vec3 alb=mix(uDark,uHair,clamp(hairW,0.,1.))*(.8+.4*fur);' +
  /* abdomen: faint segment grooves, lighter belly */
  ' float seg=smoothstep(-.35,.55,sin(t*84.));float abd=sstepx(.6,.72,t);' +
  ' alb*=mix(1.,.72+.38*seg,abd*(tag<.5?1.:0.));alb+=uHair*.22*abd*(1.-fur)*(tag<.5?1.:0.)*step(vR*6.28318,3.14);' +
  ' if(tag>.5)alb=uDark*1.2;' +
  ' bool eye=tag>1.5;if(eye)alb=vec3(.02,.016,.014)+uHair*.05;' +
  ' alb=pow(alb,vec3(2.2));' +
  ' float ndl=dot(N,uL);float wrap=clamp(ndl*.6+.4,0.,1.);' +
  ' float hemi=.5+.5*N.y;vec3 col=alb*(uAmb*(.6+.7*hemi)+uLc*wrap*.9)+alb*.05;' +
  ' col+=alb*uGlow*.14;' +
  ' float NdV=max(dot(N,V),0.);float fr=pow(1.-NdV,2.2);' +
  ' col+=(pow(uHair,vec3(2.2))*.9+uRim)*fr*.5*(.55+.9*fur2)*(tag>.5&&tag<1.5?.3:1.);' +
  ' vec3 H=normalize(uL+V);float nh=max(dot(N,H),0.);col+=uLc*pow(nh,22.)*.12;' +
  ' if(eye)col+=uLc*pow(nh,70.)*1.6+uRim*pow(1.-NdV,2.)*.5+vec3(.12,.1,.1)*pow(nh,12.);' +
  ' col*=uExp;col=1.-exp(-col*1.6);float oc=occl(vW,uCam);' +
  ' o=vec4(uLin>.5?col:pow(col,vec3(1./2.2)),uFade*(1.-oc));}';

/* soft contact / blob shadow on landing: a gaussian ellipse in a plane below the body (gl_VertexID quad, no buffers) */
var SHD_VS = '#version 300 es\nprecision highp float;\n' +
  'uniform mat4 uVP;uniform vec3 uC,uX,uY;out vec2 vP;' +
  'void main(){vec2 q=vec2(float(gl_VertexID&1),float(gl_VertexID>>1))*2.-1.;vP=q;gl_Position=uVP*vec4(uC+uX*q.x+uY*q.y,1.);}';
var SHD_FS = '#version 300 es\nprecision highp float;\n' +
  'in vec2 vP;uniform float uA;out vec4 o;void main(){float r=dot(vP,vP);if(r>1.)discard;float a=exp(-r*3.2)*(1.-r)*uA;o=vec4(0.,0.,.01,a);}';

var PART_VS = '#version 300 es\nprecision highp float;\n' +
  'layout(location=0) in vec4 aA;layout(location=1) in vec4 aB;layout(location=2) in vec4 aC;' +
  'uniform mat4 uVP;uniform vec3 uCam;uniform float uTime,uFocal;uniform sampler2D uDepth;uniform float uFlip;' +
  'out vec4 vCol;out float vGl;' +
  'void main(){float age=uTime-aA.w;float seed=aB.w;float life=1.2+.8*fract(seed*13.37);' +
  ' if(age<0.||age>=life){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;vCol=vec4(0.);vGl=0.;return;}' +
  ' float size=aC.w;float s=size*230.;float kd=1.6;float dr=(1.-exp(-kd*age))/kd;' +
  ' vec3 p=aA.xyz+aB.xyz*dr+vec3(0.,-.018*s*age*age,0.);' +
  ' p+=vec3(sin(age*3.+seed*40.),cos(age*2.3+seed*17.),sin(age*2.6+seed*9.))*.0035*s*age;' +
  ' vec4 cp=uVP*vec4(p,1.);float d=distance(uCam,p);float t=age/life;' +
  ' float fade=smoothstep(0.,.05,t)*pow(1.-t,1.35);' +
  ' float gl=step(.85,fract(seed*91.7));' +
  ' float tw=.62+.38*sin(uTime*(9.+seed*10.)+seed*50.);' +
  ' float core=clamp(size*uFocal/d*(1.-.3*t),1.6,6.5);' +
  ' float gt=pow(.5+.5*sin(uTime*(5.+seed*7.)+seed*31.),3.);' +
  ' float br=mix(tw,.25+1.5*gt,gl);' +
  ' vec2 uv=cp.xy/cp.w*.5+.5;if(uFlip>.5)uv.y=1.-uv.y;' +
  ' float sg=textureLod(uDepth,uv,0.).g;float g=clamp(log2(1.+d)/7.6511,0.,1.);float oc=smoothstep(0.,.03,g-sg-.02);' +
  ' vCol=vec4(aC.rgb*fade*br*(1.-oc),0.);vGl=gl;' +
  ' gl_Position=cp;gl_PointSize=core*mix(3.,5.5,gl);}';

var PART_FS = '#version 300 es\nprecision highp float;\n' +
  'in vec4 vCol;in float vGl;out vec4 o;' +
  'void main(){vec2 p=gl_PointCoord*2.-1.;float r2=dot(p,p);if(r2>1.)discard;' +
  ' float core=exp(-r2*mix(34.,100.,vGl));float halo=exp(-r2*mix(6.,9.,vGl))*.3;' +
  ' float star=(exp(-abs(p.x)*38.)*exp(-abs(p.y)*3.2)+exp(-abs(p.y)*38.)*exp(-abs(p.x)*3.2))*vGl*.75;' +
  ' vec3 c=vCol.rgb*(halo+star)+(vCol.rgb*.55+vec3(max(vCol.r,max(vCol.g,vCol.b))*.8))*core*1.15;' +
  ' o=vec4(c,clamp(max(c.r,max(c.g,c.b)),0.,1.)*.08);}';

function compile(src, type) {
  var s = gl.createShader(type); gl.shaderSource(s, src.replace(/TAU/g, '6.2831853')); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { var m = gl.getShaderInfoLog(s); console.error('[LiveButterflies] shader error', m); throw new Error(m); }
  return s;
}
function program(vs, fs) {
  var p = gl.createProgram(); gl.attachShader(p, compile(vs.replace(/sstepx/g, 'smoothstep'), gl.VERTEX_SHADER)); gl.attachShader(p, compile(fs.replace(/sstepx/g, 'smoothstep'), gl.FRAGMENT_SHADER));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (var i = 0; i < n; i++) { var nm = gl.getActiveUniform(p, i).name; u[nm] = gl.getUniformLocation(p, nm); }
  return { p: p, u: u };
}

/* ------------------------------------------------------------------ matrices */
function mul(o, a, b) {
  for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++)
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
}

/* ------------------------------------------------------------------ mesh helpers */
function gpuMesh(v, idx) {
  var m = { vao: gl.createVertexArray(), vbo: gl.createBuffer(), ibo: gl.createBuffer(), n: idx.length };
  gl.bindVertexArray(m.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 24);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, 32);
  gl.bindVertexArray(null);
  return m;
}
function freeMesh(m) { if (!m) return; gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo); }

/* pack 4 raw wings (fore_l, hind_l, fore_r, hind_r) into ONE mesh: per-vertex hinge, axis, (sign, semispan, wing id) */
function packWings(w) {
  var nv = 0, ni = 0, q, i; for (q = 0; q < 4; q++) { nv += w[q].V.length / 9; ni += w[q].I.length; }
  var V = new Float32Array(nv * 18), I = new Uint16Array(ni), vo = 0, io = 0;
  for (q = 0; q < 4; q++) {
    var r = w[q], n = r.V.length / 9;
    for (i = 0; i < n; i++) { var o = (vo + i) * 18, k; for (k = 0; k < 9; k++) V[o + k] = r.V[i * 9 + k]; V[o + 9] = r.h0[0]; V[o + 10] = r.h0[1]; V[o + 11] = r.h0[2]; V[o + 12] = r.ax[0]; V[o + 13] = r.ax[1]; V[o + 14] = r.ax[2]; V[o + 15] = r.sign; V[o + 16] = r.S; V[o + 17] = q; }
    for (i = 0; i < r.I.length; i++) I[io + i] = r.I[i] + vo;
    vo += n; io += r.I.length;
  }
  var m = { vao: gl.createVertexArray(), vbo: gl.createBuffer(), ibo: gl.createBuffer(), n: ni };
  gl.bindVertexArray(m.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.bufferData(gl.ARRAY_BUFFER, V, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, I, gl.STATIC_DRAW);
  var L = [[3, 0], [3, 12], [2, 24], [1, 32], [3, 36], [3, 48], [3, 60]];
  for (i = 0; i < 7; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, L[i][0], gl.FLOAT, false, 72, L[i][1]); }
  gl.bindVertexArray(null);
  return m;
}

/* static camber: a slight cup (edges lift, spine stays) so the wing is a shell, not a plane. Baked, zero runtime cost. */
function camber(pos, n, h0, h1) {
  var ax = [h1[0] - h0[0], h1[1] - h0[1], h1[2] - h0[2]], al = Math.hypot(ax[0], ax[1], ax[2]) || 1, i, cd = 0, md = 1e-6, dds = new Float32Array(n), rs2 = new Float32Array(n);
  ax = [ax[0] / al, ax[1] / al, ax[2] / al];
  for (i = 0; i < n; i++) {
    var px = pos[i * 3] - h0[0], py = pos[i * 3 + 1] - h0[1], pz = pos[i * 3 + 2] - h0[2], dd = px * ax[0] + py * ax[1] + pz * ax[2];
    dds[i] = dd; cd += dd; rs2[i] = Math.hypot(px - ax[0] * dd, py - ax[1] * dd, pz - ax[2] * dd); md = Math.max(md, rs2[i]);
  }
  cd /= n;
  for (i = 0; i < n; i++) { var c = (dds[i] - cd) / md, d = rs2[i] / md; pos[i * 3 + 1] += md * (.24 * c * c * Math.min(1, d * 2.5) + .03 * d * d); }
}

/* wing from flat arrays: pos[3n], uv[2n], r[n], idx. Orients triangles so the +Y side is the front face, computes smooth normals. */
function wingFromArrays(pos, uv, r, idx, h0, h1) {
  var n = pos.length / 3, i;
  camber(pos, n, h0, h1);
  var ni = idx.length, I = new Uint16Array(ni), nm = new Float32Array(n * 3);
  for (i = 0; i < ni; i += 3) {
    var a = idx[i], b = idx[i + 1], c = idx[i + 2];
    var ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    var vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (ny < 0) { var t = b; b = c; c = t; nx = -nx; ny = -ny; nz = -nz; }
    I[i] = a; I[i + 1] = b; I[i + 2] = c;
    for (var q = 0; q < 3; q++) { var vi = I[i + q]; nm[vi * 3] += nx; nm[vi * 3 + 1] += ny; nm[vi * 3 + 2] += nz; }
  }
  var V = new Float32Array(n * 9), cx = 0, cz = 0, cy = 0;
  for (i = 0; i < n; i++) {
    var l = Math.hypot(nm[i * 3], nm[i * 3 + 1], nm[i * 3 + 2]) || 1;
    V[i * 9] = pos[i * 3]; V[i * 9 + 1] = pos[i * 3 + 1]; V[i * 9 + 2] = pos[i * 3 + 2];
    V[i * 9 + 3] = nm[i * 3] / l; V[i * 9 + 4] = nm[i * 3 + 1] / l; V[i * 9 + 5] = nm[i * 3 + 2] / l;
    V[i * 9 + 6] = uv[i * 2]; V[i * 9 + 7] = uv[i * 2 + 1]; V[i * 9 + 8] = r[i];
    cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2];
  }
  cx /= n; cy /= n; cz /= n;
  var ax = [h1[0] - h0[0], h1[1] - h0[1], h1[2] - h0[2]], al = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  ax = [ax[0] / al, ax[1] / al, ax[2] / al]; if (ax[2] > 0) ax = [-ax[0], -ax[1], -ax[2]];
  var rx = cx - h0[0], ry = cy - h0[1], rz = cz - h0[2];
  var cyv = ax[2] * rx - ax[0] * rz; // (axis x r).y
  var m = { V: V, I: I };
  m.h0 = h0; m.ax = ax; m.sign = cyv >= 0 ? 1 : -1; m.cx = cx;
  var maxd = 0;
  for (i = 0; i < n; i++) {
    var px = pos[i * 3] - h0[0], py = pos[i * 3 + 1] - h0[1], pz = pos[i * 3 + 2] - h0[2], dd = px * ax[0] + py * ax[1] + pz * ax[2];
    maxd = Math.max(maxd, Math.hypot(px - ax[0] * dd, py - ax[1] * dd, pz - ax[2] * dd));
  }
  m.S = maxd || .05;
  return m;
}

function smoothClosed(pts, sub) {
  var n = pts.length, out = [];
  for (var i = 0; i < n; i++) {
    var p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    for (var s = 0; s < sub; s++) {
      var t = s / sub, t2 = t * t, t3 = t2 * t;
      out.push([
        .5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        .5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)]);
    }
  }
  return out;
}
function outlines(cfg) {
  var w = cfg.wide || 1, tl = cfg.tail || 0, i, f, h;
  f = [[.04, -.1], [.35, -.2], [.7, -.3], [.95, -.38], [1.04, -.36], [1.045, -.34], [.99, -.18], [.9, .0], [.8, .15], [.62, .24], [.38, .26], [.12, .2], [.02, .1]];
  h = [[.03, -.12], [.3, -.14], [.62, -.1], [.82, .02], [.88, .2], [.8, .4], [.74, .52 + .35 * tl], [.62, .6 + .9 * tl], [.5, .66 + .2 * tl], [.36, .62], [.18, .52], [.06, .34], [.02, .14]];
  for (i = 0; i < f.length; i++) f[i] = [f[i][0], f[i][1] * w * .82];
  for (i = 0; i < h.length; i++) h[i] = [h[i][0], h[i][1] * w * .9];
  return { fore: smoothClosed(f, 4), hind: smoothClosed(h, 4) };
}
function bbox(poly) {
  var a = 1e9, b = -1e9, c = 1e9, d = -1e9;
  for (var i = 0; i < poly.length; i++) { a = Math.min(a, poly[i][0]); b = Math.max(b, poly[i][0]); c = Math.min(c, poly[i][1]); d = Math.max(d, poly[i][1]); }
  return { u0: Math.min(a, 0), u1: b, w0: Math.min(c, 0), w1: d };
}

/* procedural wing mesh. kind: 'fore'|'hind'; side +1 left (x<0) / -1 right. cell = atlas half (0|1). */
function procWing(sp, kind, side, poly, bb) {
  var span = sp.span, S = span / 2, L = .42 * span, N = poly.length, K = 8, pos = [], uv = [], rr = [], idx = [], i, k;
  var xoff = .022 * span, zroot = kind === 'fore' ? -.27 * L : -.06 * L, yoff = kind === 'fore' ? 0 : -.006 * span;
  var cell = kind === 'fore' ? 0 : .5;
  for (k = 0; k <= K; k++) for (i = 0; i < N; i++) {
    var f = k / K, u = poly[i][0] * f, w = poly[i][1] * f;
    var uu = Math.min(u, 1.05);
    var y = S * .035 * Math.sin(Math.PI * Math.min(uu, 1) * .8) + .006 * S * Math.sin(i * TAU * 4 / N) * f * Math.min(1, uu * 2);
    pos.push(-side * (xoff + u * S), y + yoff, zroot + w * S);
    uv.push(cell + .5 * (u - bb.u0) / (bb.u1 - bb.u0), (w - bb.w0) / (bb.w1 - bb.w0));
    rr.push(f);
  }
  for (k = 0; k < K; k++) for (i = 0; i < N; i++) {
    var a = k * N + i, b = k * N + (i + 1) % N, c = (k + 1) * N + i, d = (k + 1) * N + (i + 1) % N;
    idx.push(a, b, c, b, d, c);
  }
  var m = wingFromArrays(pos, uv, rr, idx, [-side * xoff, yoff, zroot], [-side * xoff, yoff, zroot - 1]);
  m.S = S; return m;
}

function buildBody(sp) {
  var L = .42 * sp.span, prof = [[-.5, 0], [-.49, .035], [-.46, .052], [-.42, .056], [-.39, .046], [-.37, .040], [-.34, .07], [-.26, .085], [-.16, .078], [-.10, .056],
    [-.06, .062], [.05, .064], [.2, .052], [.35, .034], [.46, .016], [.5, 0]];
  var sides = 16, V = [], I = [], i, j, np = prof.length;
  for (i = 0; i < np; i++) {
    var z = prof[i][0], r = prof[i][1], dz = (prof[Math.min(i + 1, np - 1)][0] - prof[Math.max(i - 1, 0)][0]) || 1, dr = (prof[Math.min(i + 1, np - 1)][1] - prof[Math.max(i - 1, 0)][1]);
    var sl = dr / dz;
    for (j = 0; j <= sides; j++) {
      var a = j / sides * TAU, cx = Math.cos(a), cy = Math.sin(a);
      var nx = cx, ny = cy, nz = -sl, nl = Math.hypot(nx, ny, nz);
      V.push(cx * r * L, cy * r * L * .92, z * L, nx / nl, ny / nl, nz / nl, 0, z + .5, j / sides);
    }
  }
  for (i = 0; i < np - 1; i++) for (j = 0; j < sides; j++) {
    var a0 = i * (sides + 1) + j, b0 = a0 + 1, c0 = a0 + sides + 1, d0 = c0 + 1; I.push(a0, b0, c0, b0, d0, c0);
  }
  function tube(pts, rads, ts, tag) { // pts: [[x,y,z]] (units of L); open tube, normals by ring
    var base = V.length / 9, jj, ii, n = pts.length;
    for (ii = 0; ii < n; ii++) {
      var t = ii / (n - 1), p0 = pts[Math.max(ii - 1, 0)], p1 = pts[Math.min(ii + 1, n - 1)], tx = p1[0] - p0[0], ty = p1[1] - p0[1], tz = p1[2] - p0[2], tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      var ux = Math.abs(ty) < .9 ? 0 : 1, uy = ux ? 0 : 1, bx = ty * 0 - tz * uy, by = tz * ux - tx * 0, bz = tx * uy - ty * ux, bl = Math.hypot(bx, by, bz) || 1; bx /= bl; by /= bl; bz /= bl;
      var cx2 = by * tz - bz * ty, cy2 = bz * tx - bx * tz, cz2 = bx * ty - by * tx;
      for (jj = 0; jj <= ts; jj++) {
        var an = jj / ts * TAU, ca = Math.cos(an), sa = Math.sin(an), nx = bx * ca + cx2 * sa, ny = by * ca + cy2 * sa, nz = bz * ca + cz2 * sa;
        V.push((pts[ii][0] + nx * rads[ii]) * L, (pts[ii][1] + ny * rads[ii]) * L, (pts[ii][2] + nz * rads[ii]) * L, nx, ny, nz, tag, t, jj / ts);
      }
    }
    for (ii = 0; ii < n - 1; ii++) for (jj = 0; jj < ts; jj++) { var a1 = base + ii * (ts + 1) + jj, b1 = a1 + 1, c1 = a1 + ts + 1, d1 = c1 + 1; I.push(a1, b1, c1, b1, d1, c1); }
  }
  function ball(cx, cy, cz, rx, ry, rz, tag) { // compound eye
    var base = V.length / 9, la = 8, lo = 10, ii, jj;
    for (ii = 0; ii <= la; ii++) for (jj = 0; jj <= lo; jj++) {
      var th = ii / la * Math.PI, ph = jj / lo * TAU, nx = Math.sin(th) * Math.cos(ph), ny = Math.cos(th), nz = Math.sin(th) * Math.sin(ph);
      V.push((cx + nx * rx) * L, (cy + ny * ry) * L, (cz + nz * rz) * L, nx / rx, ny / ry, nz / rz, tag, .08, jj / lo);
    }
    for (ii = 0; ii < la; ii++) for (jj = 0; jj < lo; jj++) { var a1 = base + ii * (lo + 1) + jj, b1 = a1 + 1, c1 = a1 + lo + 1, d1 = c1 + 1; I.push(a1, c1, b1, b1, c1, d1); }
  }
  for (var sd = -1; sd <= 1; sd += 2) {
    // curled antennae: sweep up/out, club at the tip, tip curls in and down
    var ap = [], ar = [], segs = 14;
    for (i = 0; i <= segs; i++) {
      var t = i / segs, u = Math.max(0, (t - .68) / .32), cu = u * 2.7;
      ap.push([sd * (.016 + .24 * t - .1 * (1 - Math.cos(cu)) * u * .9), .04 + .46 * t - .36 * t * t - .09 * Math.sin(cu) * u, -(.49 + .5 * t) - .03 * u]);
      ar.push((.0065 + (t > .84 ? .016 * sstep(.84, .92, t) * (1 - .6 * sstep(.96, 1, t)) : 0)) * (1 - .25 * t));
    }
    tube(ap, ar, 5, 1);
    ball(sd * .038, .014, -.46, .022, .026, .025, 2);               // compound eye
    for (var lg = 0; lg < 3; lg++) {                                   // legs (tucked, visible when landed)
      var lz = -.33 + lg * .07, sp = [sd * .02, -.065, lz], kn = [sd * (.07 + .015 * lg), -.12 - .01 * lg, lz - .03 + .02 * lg], ft = [sd * (.085 + .02 * lg), -.2 + .02 * lg, lz - .08 + .06 * lg];
      tube([sp, kn, ft], [.005, .004, .0025], 4, 1);
    }
  }
  var m = gpuMesh(new Float32Array(V), new Uint16Array(I)); m.L = L; return m;
}

/* ------------------------------------------------------------------ procedural wing art */
function paintWing(ctx, ox, poly, bb, c, kind, ccfg) {
  var W = 512, M = poly.length, i, P = new Array(M), rx = (0 - bb.u0) / (bb.u1 - bb.u0) * W, ry = (0 - bb.w0) / (bb.w1 - bb.w0) * W;
  for (i = 0; i < M; i++) P[i] = [(poly[i][0] - bb.u0) / (bb.u1 - bb.u0) * W, (poly[i][1] - bb.w0) / (bb.w1 - bb.w0) * W];
  ctx.save(); ctx.translate(ox, 0);
  function path() { ctx.beginPath(); ctx.moveTo(P[0][0], P[0][1]); for (var q = 1; q < M; q++) ctx.lineTo(P[q][0], P[q][1]); ctx.closePath(); }
  path(); ctx.clip();
  var g = ctx.createLinearGradient(0, 0, W, 0); g.addColorStop(0, c.c0); g.addColorStop(1, c.c1); ctx.fillStyle = g; ctx.fillRect(0, 0, W, W);
  var rg = ctx.createRadialGradient(rx, ry, 0, rx, ry, W * .4); rg.addColorStop(0, rgba(c.m, .8)); rg.addColorStop(1, rgba(c.m, 0)); ctx.fillStyle = rg; ctx.fillRect(0, 0, W, W);
  var ex = c.ex || [], has = function (s) { return ex.indexOf(s) >= 0; };
  if (has('glow')) { var gg = ctx.createRadialGradient(W * .52, ry + (kind === 'hind' ? W * .12 : -W * .02), 0, W * .52, ry, W * .42); gg.addColorStop(0, rgba(c.c1, .55)); gg.addColorStop(1, rgba(c.c1, 0)); ctx.fillStyle = gg; ctx.fillRect(0, 0, W, W); }
  var tipI = 0, bx = -1; for (i = 0; i < M; i++) if (P[i][0] > bx) { bx = P[i][0]; tipI = i; }
  if (has('stripes')) {
    ctx.strokeStyle = rgba(c.m, .92); ctx.lineCap = 'round';
    for (var s = 0; s < 5; s++) { var a = Math.round(M * (.08 + .075 * s)), b = M - 1 - a; ctx.lineWidth = 26 - s * 2.5; ctx.beginPath(); ctx.moveTo(P[a][0], P[a][1]); ctx.quadraticCurveTo((P[a][0] + P[b][0]) / 2 + 24, (P[a][1] + P[b][1]) / 2, P[b][0], P[b][1]); ctx.stroke(); }
  }
  if (has('band')) { ctx.fillStyle = '#fbfbff'; ctx.save(); ctx.translate(W * .52, W * .5); ctx.rotate(.25); ctx.fillRect(-W * .09, -W, W * .2, W * 2); ctx.restore(); for (i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(W * (.74 + .04 * (i % 2)), W * (.28 + .13 * i), 14 - i, 0, TAU); ctx.fill(); } }
  if (has('apex')) {
    var ap = P[tipI], ag = ctx.createRadialGradient(ap[0], ap[1], 0, ap[0], ap[1], W * .36); ag.addColorStop(0, 'rgba(5,3,10,1)'); ag.addColorStop(.6, 'rgba(5,3,10,.85)'); ag.addColorStop(1, 'rgba(5,3,10,0)'); ctx.fillStyle = ag; ctx.fillRect(0, 0, W, W);
    ctx.fillStyle = 'rgba(255,255,255,.95)'; for (i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(ap[0] - 40 - i * 12, ap[1] + 14 + i * 20, 5 - i * .6, 0, TAU); ctx.fill(); }
  }
  if (has('ocelli')) { for (i = 0; i < 4; i++) { var ox2 = W * (.45 + .14 * i), oy2 = W * (.45 + .1 * (i % 2)), rr = 26 - i * 2; ctx.fillStyle = '#1a0e06'; ctx.beginPath(); ctx.arc(ox2, oy2, rr, 0, TAU); ctx.fill(); ctx.fillStyle = '#e8c070'; ctx.beginPath(); ctx.arc(ox2, oy2, rr * .7, 0, TAU); ctx.fill(); ctx.fillStyle = '#1a0e06'; ctx.beginPath(); ctx.arc(ox2, oy2, rr * .45, 0, TAU); ctx.fill(); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ox2 - 3, oy2 - 3, rr * .15, 0, TAU); ctx.fill(); } }
  if (has('spots')) { ctx.fillStyle = rgba(c.sc || '#ffffff', .85); for (i = 0; i < 9; i++) { var q = P[Math.floor(M * (.3 + .07 * i)) % M]; ctx.beginPath(); ctx.arc(rx + (q[0] - rx) * .8, ry + (q[1] - ry) * .8, 9, 0, TAU); ctx.fill(); } }
  // veins
  if (c.va > 0) {
    ctx.strokeStyle = rgba(c.v, c.va); ctx.lineCap = 'round';
    for (i = 0; i < 11; i++) { var tgt = P[Math.floor(M * (.04 + .92 * i / 10)) % M]; ctx.lineWidth = (c.vw || 3) * (.6 + .5 * (1 - i / 10)); ctx.beginPath(); ctx.moveTo(rx, ry); ctx.quadraticCurveTo((rx + tgt[0]) / 2, (ry + tgt[1]) / 2 + (i - 5) * 3, tgt[0], tgt[1]); ctx.stroke(); }
  }
  // margin
  path(); ctx.lineJoin = 'round'; ctx.strokeStyle = rgba(c.m, 1); ctx.shadowColor = rgba(c.m, 1); ctx.shadowBlur = c.mw * W * .9; ctx.lineWidth = c.mw * W * 2; ctx.stroke();
  ctx.shadowBlur = 0; ctx.lineWidth = c.mw * W * 1.1; ctx.stroke();
  // margin dots
  if (c.dots) { ctx.fillStyle = rgba(c.dc, .95); for (i = 0; i < c.dots; i++) { var pp = P[Math.floor(M * (.17 + .66 * i / Math.max(1, c.dots - 1))) % M]; ctx.beginPath(); ctx.arc(rx + (pp[0] - rx) * .94, ry + (pp[1] - ry) * .94, 4.5 + (i % 2) * 1.5, 0, TAU); ctx.fill(); } }
  ctx.restore();
}
function paintAtlas(sp, under) {
  var cv = mkCanvas(1024, 512), ctx = cv.getContext('2d'), ol = sp.ol, c = under ? sp.cfg.un : sp.cfg.up;
  ctx.clearRect(0, 0, 1024, 512);
  paintWing(ctx, 0, ol.fore, ol.bf, c, 'fore');
  paintWing(ctx, 512, ol.hind, ol.bh, c, 'hind');
  return cv;
}
function makeTex(src) {
  var t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (O.aniso) gl.texParameterf(gl.TEXTURE_2D, O.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(O.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  return t;
}

/* ------------------------------------------------------------------ species registry */
var spReg = {};
function getSpecies(id, spec) {
  var s = spReg[id], cfg = SPECIES[id] || DEFAULT_SP;
  if (!s) {
    s = spReg[id] = { id: id, cfg: cfg, real: false, wings: null, up: null, un: null, body: null };
    s.span = cfg.span; s.irid = cfg.irid; s.sheen = cfg.sheen; s.trail = cfg.trail; s.hi = cfg.hi || mixc(cfg.irid.b, [1, 1, 1], .6);
    var c0 = hex(cfg.up.c0), c1 = hex(cfg.up.c1);
    s.dark = mixc(c0, [0, 0, 0], .6); s.hair = mixc(c1, [.2, .15, .1], .35);
    var ol = outlines(cfg); s.ol = ol; s.bf = bbox(ol.fore); s.bh = bbox(ol.hind);
    s.ol.bf = s.bf; s.ol.bh = s.bh;
  }
  if (spec && !s.specApplied) {
    s.specApplied = true;
    if (spec.wingspan) s.span = spec.wingspan;
    if (spec.irid) s.irid = { amount: spec.irid.amount, a: spec.irid.a, b: spec.irid.b }, s.hi = spec.irid.hi || mixc(spec.irid.b, [1, 1, 1], .6);
    if (spec.sheen != null) s.sheen = spec.sheen;
    if (spec.body) { s.dark = spec.body.dark; s.hair = spec.body.hair; }
    if (s.body) { freeMesh(s.body); s.body = null; }
    if (s.wings && !s.real) { freeMesh(s.wings); s.wings = null; }
    loadReal(s);
  }
  if (!s.wings) {
    var sp2 = { span: s.span };
    s.wings = packWings([procWing(sp2, 'fore', 1, s.ol.fore, s.bf), procWing(sp2, 'hind', 1, s.ol.hind, s.bh), procWing(sp2, 'fore', -1, s.ol.fore, s.bf), procWing(sp2, 'hind', -1, s.ol.hind, s.bh)]);
  }
  if (!s.up) { var ca = paintAtlas(s, false); s.trail = trailFrom(ca, s.trail); s.up = makeTex(ca); s.un = makeTex(paintAtlas(s, true)); }
  if (!s.body) s.body = buildBody(s);
  s.L = s.body.L;
  var ia = s.irid.amount || 0; s.tk = { g: .06 + .2 * ia + .06 * s.sheen, z: .92 + .22 * ia, d: .85 + .2 * ia }; // per-species stardust: glint chance, size, density
  s.ic = new Float32Array([s.irid.a[0], s.irid.a[1], s.irid.a[2], s.irid.b[0], s.irid.b[1], s.irid.b[2], s.hi[0], s.hi[1], s.hi[2]]);
  s.bc = new Float32Array([s.dark[0], s.dark[1], s.dark[2], s.hair[0], s.hair[1], s.hair[2]]);
  return s;
}
/* stardust colour = lighter, less saturated version of the wing's average colour */
var avgCv = null;
function trailFrom(src, fallback) {
  try {
    if (!avgCv) { avgCv = mkCanvas(16, 8); avgCv.ctx = avgCv.getContext('2d', { willReadFrequently: true }); }
    var c = avgCv.ctx; c.clearRect(0, 0, 16, 8); c.drawImage(src, 0, 0, 16, 8);
    var d = c.getImageData(0, 0, 16, 8).data, r = 0, g = 0, b = 0, a = 0, i;
    for (i = 0; i < d.length; i += 4) { var w = d[i + 3]; r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; a += w; }
    if (a < 1) return fallback;
    r /= a * 255; g /= a * 255; b /= a * 255;
    var m = Math.max(r, g, b, .05), n = [r / m, g / m, b / m], lum = n[0] * .3 + n[1] * .59 + n[2] * .11;
    n = mixc(n, [lum, lum, lum], .25); // slightly less saturated
    return mixc(n, [1, 1, 1], .5);     // lighter
  } catch (e) { return fallback; }
}
function fetchImg(url) {
  return fetch(url).then(function (r) { if (!r.ok) throw new Error(url); return r.blob(); }).then(function (b) { return createImageBitmap(b, { premultiplyAlpha: 'none' }); });
}
function loadReal(s) {
  if (!O.baseUrl || typeof fetch === 'undefined') return;
  var suf = O.lowRes ? '_512' : '', b = O.baseUrl, id = s.id; stats.pending++;
  Promise.all([fetch(b + id + '_wings.json').then(function (r) { if (!r.ok) throw new Error('wings'); return r.json(); }),
    fetchImg(b + id + '_upper' + suf + '.webp').catch(function () { return fetchImg(b + id + '_upper.webp'); }),
    fetchImg(b + id + '_under' + suf + '.webp').catch(function () { return fetchImg(b + id + '_under.webp'); })]).then(function (r) {
    var wj = r[0], names = ['fore_l', 'hind_l'], ws = [], q;
    for (q = 0; q < 2; q++) {
      var w = wj[names[q]]; if (!w) throw new Error('missing ' + names[q]);
      var n = w.pos.length / 3, rr = new Array(n), h0 = w.hinge[0], h1 = w.hinge[1], pos = w.pos;
      ws.push(realMesh(pos, w.uv, w.idx, h0, h1, 1)); ws.push(realMesh(pos, w.uv, w.idx, h0, h1, -1));
    }
    // order: fore_l, fore_r, hind_l, hind_r -> need [fore_l, hind_l, fore_r, hind_r]
    var newW = [ws[0], ws[2], ws[1], ws[3]];
    freeMesh(s.wings);
    s.wings = packWings(newW);
    s.trail = trailFrom(r[1], s.trail);
    gl.deleteTexture(s.up); gl.deleteTexture(s.un);
    s.up = makeTex(r[1]); s.un = makeTex(r[2]); s.real = true; stats.pending--; stats.loaded++;
  }).catch(function (e) { stats.pending--; stats.failed++; console.warn('[LiveButterflies] real assets failed for ' + id + ': ' + (e && e.message)); });
}
function realMesh(pos0, uv, idx, h0, h1, mirror) {
  var n = pos0.length / 3, pos = new Array(n * 3), r = new Array(n), i, maxd = 1e-6, ax = [h1[0] - h0[0], h1[1] - h0[1], h1[2] - h0[2]], al = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  ax = [ax[0] / al, ax[1] / al, ax[2] / al];
  var hh0 = [mirror * h0[0], h0[1], h0[2]], hh1 = [mirror * h1[0], h1[1], h1[2]];
  for (i = 0; i < n; i++) { pos[i * 3] = pos0[i * 3] * mirror; pos[i * 3 + 1] = pos0[i * 3 + 1]; pos[i * 3 + 2] = pos0[i * 3 + 2]; }
  var ymin = 1e9, ymax = -1e9;
  for (i = 0; i < n; i++) {
    var px = pos0[i * 3] - h0[0], py = pos0[i * 3 + 1] - h0[1], pz = pos0[i * 3 + 2] - h0[2], dd = px * ax[0] + py * ax[1] + pz * ax[2];
    r[i] = Math.hypot(px - ax[0] * dd, py - ax[1] * dd, pz - ax[2] * dd); maxd = Math.max(maxd, r[i]);
    ymin = Math.min(ymin, pos0[i * 3 + 1]); ymax = Math.max(ymax, pos0[i * 3 + 1]);
  }
  var flat = (ymax - ymin) < .02 * maxd;
  for (i = 0; i < n; i++) { var u = r[i] / maxd; if (flat) pos[i * 3 + 1] += maxd * .02 * Math.sin(Math.PI * Math.min(u, 1) * .8); r[i] = u; }
  return wingFromArrays(pos, uv, r, idx, hh0, hh1);
}

/* ------------------------------------------------------------------ state */
var L = null, realmId = '', B = [], nB = 0, simT = 0;
var P_CAP = 4096, pool = null, poolBuf = null, head = 0, dirtyA = 0, dirtyN = 0;
var progW, progB, progP, progS, dummyDepth, VP = new Float32Array(16), camPos = [0, 0, 0], vpW = 1, vpH = 1;
var light = { L: [0.3, 0.8, 0.5], c: [1, .95, .85], amb: [.25, .27, .32], rim: [.3, .4, .7] };
var stats = { updateMs: 0, drawMs: 0, particles: 0, draws: 0, pending: 0, loaded: 0, failed: 0 };
var partVao;

function normalize3(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; v[0] /= l; v[1] /= l; v[2] /= l; return v; }

function resetPool() { for (var i = 0; i < P_CAP; i++) pool[i * 12 + 3] = -1e6; dirtyA = 0; dirtyN = P_CAP; head = 0; }

function newBF(j, i) {
  return { id: j.id, sp: null, role: j.role || '', scale: j.scale || 1, ph: hashStr(j.id + i) * TAU, idx: i,
    wF: 1, wG: 0, wL: 0, model: new Float32Array(16), fade: 1, prevFade: 1, state: 0, hasLast: false, lx: 0, ly: 0, lz: 0, lt: 0, acc: 0, burst: false,
    angF: .5, angH: .5, bendF: 0, bendH: 0, tw: 0, vis: false, ex: 0, ey: 0, ez: 0, twT: 0 };
}

/* flap curve: skewed sine (fast downstroke, slower upstroke), hind wing lags the fore wing, short glide phases between bursts */
function glideEnv(b, t) { var per = 2.4 + 1.6 * (.5 + .5 * Math.sin(b.ph * 2.3)), m = (t / per + b.ph * .17) % 1; return sstep(.62, .7, m) * (1 - sstep(.9, .98, m)); }
function flap(b, t, hind) {
  var lag = hind ? .5 : 0, th = TAU * 9 * t + b.ph - lag, thw = th - .4 * Math.sin(th), ge = glideEnv(b, t);
  var fly = .55 - .2 * ge + .75 * (1 - .8 * ge) * Math.sin(thw) + .07 * Math.sin(2 * th + .6) * (1 - ge);
  var m = (t / 1.5 + b.ph * .1) % 1, env = sstep(0, .1, m) * (1 - sstep(.2, .35, m));
  var gl2 = .25 + .18 * env * Math.sin(TAU * 9 * t + b.ph - lag);
  var per = 3 + 2 * (.5 + .5 * Math.sin(b.ph * 3.1)), ld = .65 + .55 * Math.sin(TAU * t / per + b.ph - (hind ? .12 : 0));
  return b.wF * fly + b.wG * gl2 + b.wL * ld;
}

var RATE = [230, 105, 16], AMP = [1, .8, .55];

function emit(b, t, dt, ex, ey, ez, sizeUnit) {
  var st = b.state, hasPrev = b.hasLast && t > b.lt && (t - b.lt) < .4, dx = 0, dy = 0, dz = 0, dist = 0;
  if (hasPrev) { dx = ex - b.lx; dy = ey - b.ly; dz = ez - b.lz; dist = Math.hypot(dx, dy, dz); if (dist / (t - b.lt) > 40) { hasPrev = false; dist = 0; } }
  var fade = b.fade, fading = fade < b.prevFade - 1e-4 && fade > 0.003;
  var rf = fading ? 2.4 : sstep(0, .45, fade), amp = fading ? 1 : Math.min(1, fade * 1.6);
  if (fade >= .95) b.burst = false;
  var dens = st === 2 ? .07 : st === 1 ? .45 : 1;
  var dtE = hasPrev ? t - b.lt : Math.min(dt, .05);
  var n = RATE[st] * b.sp.tk.d * dtE * rf + (hasPrev ? Math.min(dist / (.012 * sizeUnit), 60) * .35 * dens * rf : 0);
  var burstN = 0;
  if (fading && !b.burst && fade < .6) { b.burst = true; burstN = 110; }
  b.acc += n; var k = Math.floor(b.acc); b.acc -= k; if (k > 90) k = 90;
  var tot = k + burstN, tr = b.sp.trail, ampS = amp * AMP[st];
  for (var j = 0; j < tot; j++) {
    var isB = j >= k, u = hasPrev ? (j + rnd()) / Math.max(1, k) : 1; if (u > 1) u = 1;
    var o = head * 12; head = (head + 1) % P_CAP;
    var sp = (isB ? .06 : .028) * sizeUnit;
    pool[o] = b.lx * (1 - u) + ex * u + (rnd() - .5) * 2 * sp * (hasPrev ? 1 : 1);
    pool[o + 1] = b.ly * (1 - u) + ey * u + (rnd() - .5) * 2 * sp;
    pool[o + 2] = b.lz * (1 - u) + ez * u + (rnd() - .5) * 2 * sp;
    if (!hasPrev) { pool[o] = ex + (rnd() - .5) * 2 * sp; pool[o + 1] = ey + (rnd() - .5) * 2 * sp; pool[o + 2] = ez + (rnd() - .5) * 2 * sp; }
    pool[o + 3] = hasPrev ? b.lt + u * (t - b.lt) : t;
    var spd = sizeUnit * ((isB ? .16 : .05) + .1 * rnd());
    var a1 = rnd() * TAU, c1 = rnd() * 2 - 1, s1 = Math.sqrt(1 - c1 * c1);
    pool[o + 4] = Math.cos(a1) * s1 * spd; pool[o + 5] = c1 * spd * .8 + sizeUnit * .02; pool[o + 6] = Math.sin(a1) * s1 * spd;
    var wantG = rnd() < (isB || fading ? .3 : b.sp.tk.g), sd = rnd(), f = (sd * 91.7) % 1, tf = wantG ? .85 + .15 * rnd() : .85 * rnd();
    sd += (tf - f) / 91.7; if (sd < 0) sd += 1 / 91.7; pool[o + 7] = sd;
    var inten = (.7 + .6 * rnd()) * ampS * (wantG ? 1.25 : 1);
    pool[o + 8] = tr[0] * inten; pool[o + 9] = tr[1] * inten; pool[o + 10] = tr[2] * inten;
    var r3 = rnd(); pool[o + 11] = sizeUnit * b.sp.tk.z * (.02 + .035 * r3 * r3 * r3 + (wantG ? .012 : 0));
  }
  if (tot > 0) { if (dirtyN === 0) dirtyA = (head - tot + P_CAP * 4) % P_CAP; dirtyN = Math.min(P_CAP, dirtyN + tot); }
  b.lx = ex; b.ly = ey; b.lz = ez; b.lt = t; b.hasLast = true; b.prevFade = fade;
}

function slerpInto(b, q0, q1, t) { // writes to b.q ; arrays are plain [x,y,z,w]
  var ax = q0[0], ay = q0[1], az = q0[2], aw = q0[3], bx = q1[0], by = q1[1], bz = q1[2], bw = q1[3];
  var d = ax * bx + ay * by + az * bz + aw * bw; if (d < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; d = -d; }
  var s0, s1; if (d > .9995) { s0 = 1 - t; s1 = t; } else { var th = Math.acos(d), sn = Math.sin(th); s0 = Math.sin((1 - t) * th) / sn; s1 = Math.sin(t * th) / sn; }
  var x = ax * s0 + bx * s1, y = ay * s0 + by * s1, z = az * s0 + bz * s1, w = aw * s0 + bw * s1, l = Math.hypot(x, y, z, w) || 1;
  b.qx = x / l; b.qy = y / l; b.qz = z / l; b.qw = w / l;
}

function setModel(b, px, py, pz, pitch) {
  var x = b.qx, y = b.qy, z = b.qz, w = b.qw, s = b.scale * b.sp.span / b.sp.span; // uniform scale = b.scale (mesh already in metres)
  s = b.scale;
  var c0x = 1 - 2 * (y * y + z * z), c0y = 2 * (x * y + z * w), c0z = 2 * (x * z - y * w);
  var c1x = 2 * (x * y - z * w), c1y = 1 - 2 * (x * x + z * z), c1z = 2 * (y * z + x * w);
  var c2x = 2 * (x * z + y * w), c2y = 2 * (y * z - x * w), c2z = 1 - 2 * (x * x + y * y);
  var cp = Math.cos(pitch), sp = Math.sin(pitch), m = b.model;
  m[0] = c0x * s; m[1] = c0y * s; m[2] = c0z * s; m[3] = 0;
  m[4] = (c1x * cp + c2x * sp) * s; m[5] = (c1y * cp + c2y * sp) * s; m[6] = (c1z * cp + c2z * sp) * s; m[7] = 0;
  m[8] = (-c1x * sp + c2x * cp) * s; m[9] = (-c1y * sp + c2y * cp) * s; m[10] = (-c1z * sp + c2z * cp) * s; m[11] = 0;
  m[12] = px; m[13] = py; m[14] = pz; m[15] = 1;
}

/* ------------------------------------------------------------------ API */
function init(g, opts) {
  gl = g; O = opts || {};
  if (O.baseUrl === undefined) O.baseUrl = 'frames/_butterflies/';
  if (O.depthFlipY === undefined) O.depthFlipY = true;
  O.exposure = O.exposure || 1;
  if (O.glow === undefined) O.glow = 1;           // soft self-glow (night look); 0 disables
  O.three = !!O.three;                            // host-framebuffer mode (three.js): no depth clear, depth-test against what is bound
  O.linearOut = !!O.linearOut;                    // output linear colour (host does its own sRGB encode); default: gamma-encoded
  P_CAP = O.maxParticles || 4096;
  O.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  if (O.hasDepth === undefined) O.hasDepth = !!(gl.getContextAttributes() || {}).depth;
  progW = program(WING_VS, WING_FS); progB = program(BODY_VS, BODY_FS); progP = program(PART_VS, PART_FS); progS = program(SHD_VS, SHD_FS);
  pool = new Float32Array(P_CAP * 12);
  poolBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, poolBuf); gl.bufferData(gl.ARRAY_BUFFER, pool.byteLength, gl.DYNAMIC_DRAW);
  partVao = gl.createVertexArray(); gl.bindVertexArray(partVao);
  for (var i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); }
  gl.bindVertexArray(null);
  resetPool(); gl.bufferSubData(gl.ARRAY_BUFFER, 0, pool); dirtyN = 0;
  dummyDepth = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, dummyDepth);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 255, 255, 255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  ok = true;
}

function setRealm(id, live, speciesJson) {
  realmId = id; L = live; B.length = 0; nB = 0;
  if (!ok) return;
  var lt = L && L.light;
  if (lt) {
    var d = lt.dir || [-.3, -.8, -.5]; light.L = normalize3(O.lightDirIsToLight ? [d[0], d[1], d[2]] : [-d[0], -d[1], -d[2]]);
    var nrm = function (c, lim) { var m = Math.max(c[0], c[1], c[2]); var k = m > lim ? lim / m : 1; return [c[0] * k, c[1] * k, c[2] * k]; };
    light.c = nrm(lt.color || light.c, 1.25); light.amb = nrm(lt.ambient || light.amb, .6); light.rim = nrm(lt.rim || light.rim, .8); // exporter values carry energy; keep the shading in a displayable range
  }
  if (L && L.butterflies) for (var i = 0; i < L.butterflies.length; i++) {
    var j = L.butterflies[i], b = newBF(j, i);
    b.sp = getSpecies(j.species, speciesJson && speciesJson[j.species]);
    b.q0 = [0, 0, 0, 1]; b.q1 = [0, 0, 0, 1]; b.qx = 0; b.qy = 0; b.qz = 0; b.qw = 1;
    B.push(b);
  }
  nB = B.length; resetPool();
  gl.bindBuffer(gl.ARRAY_BUFFER, poolBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, pool); dirtyN = 0;
}

function update(frame, t, dt, cam) {
  if (!ok || !L) return;
  var t0 = performance.now();
  simT = t; dt = clamp(dt || 0, 0, .1);
  var nf = L.frames || 1, f = clamp(frame, 0, nf - 1), i0 = Math.floor(f), i1 = Math.min(i0 + 1, nf - 1), u = f - i0;
  var wk = 1 - Math.exp(-dt * 5);
  for (var i = 0; i < nB; i++) {
    var b = B[i], j = L.butterflies[i], p0 = j.pos[i0], p1 = j.pos[i1];
    var px = p0[0] + (p1[0] - p0[0]) * u, py = p0[1] + (p1[1] - p0[1]) * u, pz = p0[2] + (p1[2] - p0[2]) * u;
    slerpInto(b, j.quat[i0], j.quat[i1], u);
    b.state = (u < .5 ? j.state[i0] : j.state[i1]) | 0;
    b.fade = j.fade ? j.fade[i0] + (j.fade[i1] - j.fade[i0]) * u : 1;
    b.scale = (j.scale || 1) * (j.size ? j.size[i0] + (j.size[i1] - j.size[i0]) * u : 1);
    var tF = b.state === 0 ? 1 : 0, tG = b.state === 1 ? 1 : 0, tL = b.state === 2 ? 1 : 0;
    b.wF += (tF - b.wF) * wk; b.wG += (tG - b.wG) * wk; b.wL += (tL - b.wL) * wk;
    var hv = (1 - b.wL) * .03, ph = b.ph;
    px += hv * (.6 * Math.sin(.7 * t + ph) + .4 * Math.sin(1.31 * t + ph * 2));
    py += hv * (.6 * Math.sin(.9 * t + ph * 1.7) + .4 * Math.sin(1.7 * t + ph));
    pz += hv * (.6 * Math.sin(.6 * t + ph * 2.3) + .4 * Math.sin(1.13 * t + ph * .5));
    var wspan = b.sp.span * b.scale, wph = TAU * 9 * t + ph;
    py += (b.wF * Math.sin(wph + 1.2) * .018 + b.wG * Math.sin(t * 1.6 + ph) * .01) * wspan;
    var pitch = b.wF * (.12 * Math.cos(wph) + .03 * Math.cos(2 * wph)) + b.wG * (.05 + .03 * Math.sin(t * 1.6 + ph));
    b.angF = flap(b, t, false); b.angH = flap(b, t, true);
    var e = .002, dF = (flap(b, t + e, false) - b.angF) / e, dH = (flap(b, t + e, true) - b.angH) / e;
    b.bendF = -dF * .010; b.bendH = -dH * .010;
    var fxa = .035 + .2 * b.wF * (1 - .75 * glideEnv(b, t)) + .06 * b.wG;
    b.fxF = fxa; b.fxH = fxa * 1.15; b.fpF = TAU * 9 * t + ph; b.fpH = b.fpF - .5; b.fpL = TAU * t / 4;
    if (b.wL > .5) { b.fpF = b.fpH = TAU * t / (3 + 2 * (.5 + .5 * Math.sin(ph * 3.1))) + ph; }
    // antenna twitch (landed)
    var tw = 0; if (b.wL > .1) { var m = (t * .37 + ph) % 1; tw = b.wL * Math.max(0, Math.sin(m * TAU * 6)) * (m < .25 ? 1 : 0); } b.tw = tw;
    setModel(b, px, py, pz, pitch);
    var m = b.model, zt = .5 * b.sp.L / b.scale * b.scale; // emitter at abdomen tip (local z=+0.5L)
    var lz = .5 * b.sp.L;
    b.ex = m[8] * lz + m[12]; b.ey = m[9] * lz + m[13]; b.ez = m[10] * lz + m[14];
    b.vis = b.fade > .003;
    emit(b, t, dt, b.ex, b.ey, b.ez, b.sp.span * b.scale);
  }
  stats.updateMs = performance.now() - t0;
}

function uploadPool() {
  if (!dirtyN) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, poolBuf);
  if (dirtyN >= P_CAP) gl.bufferSubData(gl.ARRAY_BUFFER, 0, pool);
  else if (dirtyA + dirtyN <= P_CAP) gl.bufferSubData(gl.ARRAY_BUFFER, dirtyA * 48, pool, dirtyA * 12, dirtyN * 12);
  else { var n1 = P_CAP - dirtyA; gl.bufferSubData(gl.ARRAY_BUFFER, dirtyA * 48, pool, dirtyA * 12, n1 * 12); gl.bufferSubData(gl.ARRAY_BUFFER, 0, pool, 0, (dirtyN - n1) * 12); }
  dirtyN = 0;
}

var shP = [0, 0, 0], shX = [0, 0, 0], shY = [0, 0, 0];
function drawShadows(_u, view) {
  var i, any = false; for (i = 0; i < nB; i++) if (B[i].vis && B[i].wL > .04) { any = true; break; }
  if (!any) return;
  gl.useProgram(progS.p); var U = progS.u;
  gl.uniformMatrix4fv(U.uVP, false, VP); gl.depthMask(false);
  var hn = L && L.hold && L.hold.perch_normal;
  for (i = 0; i < nB; i++) {
    var b = B[i]; if (!b.vis || b.wL <= .04) continue;
    var m = b.model, sc = b.scale, span = b.sp.span * sc;
    var n = hn && b.role === 'hero' ? [hn[0], hn[1], hn[2]] : [m[4], m[5], m[6]], nl = Math.hypot(n[0], n[1], n[2]) || 1; n[0] /= nl; n[1] /= nl; n[2] /= nl;
    var ld = light.L, dl = ld[0] * n[0] + ld[1] * n[1] + ld[2] * n[2];            // light direction projected into the plane: the shadow leans away from the light
    var ox = -ld[0] + n[0] * dl, oy = -ld[1] + n[1] * dl, oz = -ld[2] + n[2] * dl, ol = Math.hypot(ox, oy, oz) || 1, off = .07 * span;
    var drop = .22 * b.sp.L * sc;
    shP[0] = m[12] - n[0] * drop + ox / ol * off; shP[1] = m[13] - n[1] * drop + oy / ol * off; shP[2] = m[14] - n[2] * drop + oz / ol * off;
    // axes: wing-spread axis (model X) and body axis (model Z), flattened into the plane
    var xd = m[0] * n[0] + m[1] * n[1] + m[2] * n[2], zd = m[8] * n[0] + m[9] * n[1] + m[10] * n[2];
    var open = .45 + .5 * Math.min(1, b.angF / 1.1), rx = .5 * span * open, rz = .3 * span;
    var xx = m[0] - n[0] * xd, xy = m[1] - n[1] * xd, xz = m[2] - n[2] * xd, xl = Math.hypot(xx, xy, xz) || 1;
    var zx = m[8] - n[0] * zd, zy = m[9] - n[1] * zd, zz = m[10] - n[2] * zd, zl = Math.hypot(zx, zy, zz) || 1;
    gl.uniform3f(U.uC, shP[0], shP[1], shP[2]);
    gl.uniform3f(U.uX, xx / xl * rx, xy / xl * rx, xz / xl * rx); gl.uniform3f(U.uY, zx / zl * rz, zy / zl * rz, zz / zl * rz);
    gl.uniform1f(U.uA, .42 * b.wL * b.fade);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.depthMask(true);
}

function draw(view, proj, depthTex, viewport) {
  if (!ok || !L) return;
  var t0 = performance.now(), i, draws = 0;
  if (viewport) { if (viewport.length >= 4) { vpW = viewport[2]; vpH = viewport[3]; } else if (viewport.length === 2) { vpW = viewport[0]; vpH = viewport[1]; } else { vpW = viewport.width || viewport.w || vpW; vpH = viewport.height || viewport.h || vpH; } }
  camPos[0] = -(view[0] * view[12] + view[1] * view[13] + view[2] * view[14]);
  camPos[1] = -(view[4] * view[12] + view[5] * view[13] + view[6] * view[14]);
  camPos[2] = -(view[8] * view[12] + view[9] * view[13] + view[10] * view[14]);
  mul(VP, proj, view);
  uploadPool();
  /* No gl.getParameter / isEnabled here (they can stall). State on exit is fixed: VAO null, program null, ACTIVE_TEXTURE0, depthMask true, BLEND off, DEPTH_TEST off, CULL_FACE off. */
  if (O.hasDepth) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); if (!O.three) gl.clear(gl.DEPTH_BUFFER_BIT); } else gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, depthTex || dummyDepth);
  var flip = O.depthFlipY ? 1 : 0, Ld = light.L, Lc = light.c, Am = light.amb, Rm = light.rim, U, any = false;
  for (i = 0; i < nB; i++) if (B[i].vis) { any = true; break; }
  if (any) {
    drawShadows(U, view);
    gl.useProgram(progB.p); U = progB.u;
    gl.uniformMatrix4fv(U.uV, false, view); gl.uniformMatrix4fv(U.uP, false, proj);
    gl.uniform3fv(U.uCam, camPos); gl.uniform3fv(U.uL, Ld); gl.uniform3fv(U.uLc, Lc); gl.uniform3fv(U.uAmb, Am); gl.uniform3fv(U.uRim, Rm);
    gl.uniform3f(U.uVP, vpW, vpH, flip); gl.uniform1i(U.uDepth, 7); gl.uniform1f(U.uTime, simT); gl.uniform1f(U.uExp, O.exposure); gl.uniform1f(U.uGlow, O.glow); gl.uniform1f(U.uLin, O.linearOut ? 1 : 0);
    var ubc = U['uBC[0]'];
    for (i = 0; i < nB; i++) {
      var b = B[i]; if (!b.vis) continue; var sp = b.sp;
      gl.uniformMatrix4fv(U.uM, false, b.model); gl.uniform3fv(ubc, sp.bc); gl.uniform4f(U.uBP, b.fade, b.ph, b.tw, sp.L);
      gl.bindVertexArray(sp.body.vao); gl.drawElements(gl.TRIANGLES, sp.body.n, gl.UNSIGNED_SHORT, 0); draws++;
    }
    gl.useProgram(progW.p); U = progW.u;
    gl.uniformMatrix4fv(U.uV, false, view); gl.uniformMatrix4fv(U.uP, false, proj);
    gl.uniform3fv(U.uCam, camPos); gl.uniform3fv(U.uL, Ld); gl.uniform3fv(U.uLc, Lc); gl.uniform3fv(U.uAmb, Am); gl.uniform3fv(U.uRim, Rm);
    gl.uniform3f(U.uVP, vpW, vpH, flip); gl.uniform1i(U.uDepth, 7); gl.uniform1i(U.uUp, 5); gl.uniform1i(U.uUn, 6);
    gl.uniform1f(U.uTime, simT); gl.uniform1f(U.uExp, O.exposure); gl.uniform1f(U.uGlow, O.glow); gl.uniform1f(U.uLin, O.linearOut ? 1 : 0);
    var uic = U['uIC[0]'];
    for (i = 0; i < nB; i++) {
      var b2 = B[i]; if (!b2.vis) continue; var s2 = b2.sp;
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, s2.up); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, s2.un);
      gl.uniformMatrix4fv(U.uM, false, b2.model); gl.uniform3fv(uic, s2.ic);
      gl.uniform4f(U.uMat, s2.irid.amount, s2.sheen, b2.fade, b2.ph);
      gl.uniform4f(U.uAngs, b2.angF, b2.angH, b2.angF, b2.angH); gl.uniform4f(U.uBends, b2.bendF, b2.bendH, b2.bendF, b2.bendH); gl.uniform4f(U.uFlA, b2.fxF, b2.fxH, b2.fpF, b2.fpH);
      gl.bindVertexArray(s2.wings.vao); gl.drawElements(gl.TRIANGLES, s2.wings.n, gl.UNSIGNED_SHORT, 0); draws++;
    }
  }
  gl.depthMask(false); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(progP.p); U = progP.u;
  gl.uniformMatrix4fv(U.uVP, false, VP); gl.uniform3fv(U.uCam, camPos); gl.uniform1f(U.uTime, simT);
  gl.uniform1f(U.uFocal, proj[5] * vpH * .5); gl.uniform1i(U.uDepth, 7); gl.uniform1f(U.uFlip, flip);
  gl.bindVertexArray(partVao);
  gl.drawArrays(gl.POINTS, 0, P_CAP); draws++;
  gl.bindVertexArray(null); gl.useProgram(null); gl.activeTexture(gl.TEXTURE0); gl.depthMask(true);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  stats.drawMs = performance.now() - t0; stats.draws = draws;
}

window.LiveButterflies = { init: init, setRealm: setRealm, update: update, draw: draw, stats: stats, SPECIES_IDS: Object.keys(SPECIES) };
})();
