// fauna_shader.js — GLSL kernel + material factories for DEEPWAKE fauna.
//
// All animals are "GPU creatures": ONE Mesh per group over an InstancedBufferGeometry, no per-instance CPU work. The vertex
// shader computes everything:
//   1. the animal's position in TRACK coordinates relative to the group anchor (s0,u0,v0):  rel = dwBase(t) (+ scatter bursts)
//   2. world position by fetching the track frame (pos/right/up) from a DataTexture (RGBA32F, N x 3) at s0 + rel.x
//   3. orientation from the numeric derivative of the path (velocity) + bank from its 2nd derivative
//   4. species specific body deformation (tail wag, wing flap, bell pulse ...) in local space
// Lit kinds are MeshLambertMaterial patched by uw.patchMaterial (caustics/absorption/fog) with our chunks injected
// through onBeforeCompile (we keep the <begin_vertex> include so patchMaterial can still hook in).
import * as THREE from 'three';

export const KIND = { FISH: 0, RAY: 1, TURTLE: 2, SHARK: 3, WHALE: 4, ANGLER: 5, SQUID: 6 };

// ---------------------------------------------------------------------------------------------------------------
// shared kernel (vertex)
// ---------------------------------------------------------------------------------------------------------------
const KERNEL = /* glsl */`
#define DW_PI 3.14159265
uniform sampler2D uDwFrames;   // N x 3 RGBA32F: row0 pos, row1 right, row2 up
uniform vec4 uDwTrk;           // lap length, N, ds, -
uniform float uDwTime;
uniform float uDwRM;          // reduce-motion: softer scatter
uniform vec4 uDwG0;            // anchor s0,u0,v0, -
uniform vec4 uDwP0;            // path amplitudes As,Au,Av and angular speed w
uniform vec4 uDwP1;            // path phases phi1,phi2,phi3 and u-frequency ratio
uniform vec4 uDwP2;            // spread, ballFlag, burst radius, -
uniform vec4 uDwP3;            // kind extras (ball spin, emissive gain, base glow, ...)
uniform vec4 uDwB0;            // scatter burst slot 0: origin rel xyz, start time
uniform vec4 uDwB1;
attribute vec4 aI0;            // phase, lag(s), rnd2, scale
attribute vec4 aI1;            // offset xyz (m), rnd3
attribute vec3 aTint;
attribute float aMask;
attribute float aEmit;
attribute vec3 aAnim;
float gDwFlash = 0.0;
vec3 gW; vec3 gX; vec3 gY; vec3 gZ; float gS; vec3 gDp; float gSpd; float gPan;

void dwFrame(float s, out vec3 P, out vec3 R, out vec3 U) {
  float L = uDwTrk.x; int N = int(uDwTrk.y + 0.5);
  float f = mod(s, L) / uDwTrk.z;
  float i0 = floor(f); float w = f - i0;
  int a = int(i0); a = a >= N ? a - N : a;
  int b = a + 1; b = b >= N ? 0 : b;
  P = mix(texelFetch(uDwFrames, ivec2(a, 0), 0).xyz, texelFetch(uDwFrames, ivec2(b, 0), 0).xyz, w);
  R = normalize(mix(texelFetch(uDwFrames, ivec2(a, 1), 0).xyz, texelFetch(uDwFrames, ivec2(b, 1), 0).xyz, w));
  U = normalize(mix(texelFetch(uDwFrames, ivec2(a, 2), 0).xyz, texelFetch(uDwFrames, ivec2(b, 2), 0).xyz, w));
}

// group centre path (Lissajous in track space). ratio 2 -> figure eight, 1 (+quarter phase) -> oval
vec3 dwCenter(float t) {
  float w = uDwP0.w;
  return vec3(uDwP0.x * sin(w * t + uDwP1.x),
              uDwP0.y * sin(w * uDwP1.w * t + uDwP1.y),
              uDwP0.z * sin(w * 1.3 * t + uDwP1.z));
}

// scatter: fish near a burst origin flee outwards, ripple delayed by distance, then regroup as the burst decays
vec3 dwBurst(vec3 p, vec4 b, float tn) {
  float tt = tn - b.w;
  if (tt <= 0.0 || tt > 7.0) return p;
  vec3 d = p - b.xyz;
  float dist = length(d) + 1e-3;
  float tl = tt - dist * 0.02;
  if (tl <= 0.0) return p;
  float a = smoothstep(0.0, 0.26, tl) * (1.0 - smoothstep(0.7, 4.2, tl));
  float R = uDwP2.z * (0.75 + 0.6 * aI0.z);
  float fall = 1.0 - smoothstep(R * 1.1, R * 3.0, dist);
  vec3 dir = d / dist;
  vec3 sw = cross(dir, vec3(aI1.w - 0.5, 0.9, 0.5 - aI0.z));
  sw = sw / (length(sw) + 1e-4);
  R *= 1.0 - 0.35 * uDwRM;
  float push = max(R - dist, 0.0) + R * 0.4 * fall;
  p += dir * push * a + sw * (R * 0.45 * fall * a * (aI1.w * 2.0 - 1.0));
  gDwFlash = max(gDwFlash, a * (0.25 + 0.75 * fall));
  return p;
}

vec3 dwBase(float tn) {
  float t = tn - aI0.y;
  float ph = aI0.x;
  #if DW_KIND == 6
    t += 0.34 * sin(2.4 * t + ph);               // squid jet pulses: speed oscillates around the mean
  #endif
  vec3 c = dwCenter(t);
  vec3 off = aI1.xyz;
  #if DW_KIND == 0
  if (uDwP2.y > 0.5) {
    // bait ball: dense shell rotating about a tilted axis, breathing
    float ang = t * uDwP3.x * (0.75 + 0.5 * aI0.z) + ph;
    float ca = cos(ang), sa = sin(ang);
    vec3 q = vec3(off.x * ca + off.z * sa, off.y, -off.x * sa + off.z * ca);
    q = vec3(q.x, q.y * 0.85 - q.z * 0.53, q.y * 0.53 + q.z * 0.85);
    float br = 1.0 + 0.14 * sin(t * 0.9 + 1.0) + 0.07 * sin(t * 2.3 + ph);
    return c + q * br;
  }
  vec3 wob = vec3(sin(t * 0.83 + ph * 3.1), sin(t * 1.07 + ph * 5.3), sin(t * 0.61 + ph * 7.7));
  return c + off * (1.0 + 0.25 * sin(t * 0.9 + ph * 2.0)) + wob * (uDwP2.x * 0.16);
  #else
  return c + off;
  #endif
}

vec3 dwRel(float tn) {
  vec3 p = dwBase(tn);
  #if DW_KIND == 0 || DW_KIND == 6
  p = dwBurst(p, uDwB0, tn);
  p = dwBurst(p, uDwB1, tn);
  #endif
  return p;
}

// orientation + position of the creature for this instance (fills the g* globals)
void dwXform() {
  float tn = uDwTime;
  const float e = 0.2;
  vec3 r0 = dwRel(tn);
  vec3 r1 = dwRel(tn + e);
  #ifdef DW_LOW
    vec3 vel = (r1 - r0) / e;           // LOW tier: forward difference, no banking
    vec3 acc = vec3(0.0);
  #else
    vec3 rm = dwRel(tn - e);
    vec3 vel = (r1 - rm) / (2.0 * e);
    vec3 acc = (r1 - 2.0 * r0 + rm) / (e * e);
  #endif
  vec3 P, R, U;
  dwFrame(uDwG0.x + r0.x, P, R, U);
  vec3 T = cross(U, R);
  gW = P + R * (uDwG0.y + r0.y) + U * (uDwG0.z + r0.z);
  vec3 vW = T * vel.x + R * vel.y + U * vel.z;
  vec3 aW = T * acc.x + R * acc.y + U * acc.z;
  gSpd = length(vW);
  vec3 f = gSpd > 0.03 ? vW / gSpd : T;
  #if DW_KIND == 5
    // anglerfish hover facing back towards the oncoming racers, slightly turned to the corridor
    vec3 toC = P - gW; toC = toC / (length(toC) + 1e-3);
    vec3 fa = mix(-T, toC, 0.4); f = fa / (length(fa) + 1e-3);
  #endif
  vec3 Xb = cross(vec3(0.0, 1.0, 0.0), f);
  float xl = length(Xb);
  Xb = xl > 1e-3 ? Xb / xl : R;
  vec3 Yb = cross(f, Xb);
  #if DW_KIND == 5
    float bank = 0.0;
  #else
    float bank = clamp(dot(aW, Xb) * DW_BANK_K, -DW_BANK_MAX, DW_BANK_MAX);
  #endif
  float cb = cos(bank), sb = sin(bank);
  gX = Xb * cb - Yb * sb;
  gY = Yb * cb + Xb * sb;
  gZ = f;
  gS = aI0.w;
  gPan = clamp(gDwFlash, 0.0, 1.0);
}

float dwHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }

// body deformation in nominal (unscaled) local space
vec3 dwDeform(vec3 p) {
  float t = uDwTime, ph = aI0.x;
  #if DW_KIND == 0     // fish: tail wag travelling down the body, fin flutter
    float om = 6.2832 * (1.7 + 0.22 * min(gSpd, 10.0)) * (1.0 + 0.4 * gPan);
    float tw = aAnim.x;
    p.x += sin(om * t + ph - p.z * 5.5) * (0.015 + 0.2 * tw * tw) * (1.0 + 0.5 * gPan);
    p.y += sin(om * 1.4 * t + ph * 2.0) * aAnim.y * 0.035;
  #elif DW_KIND == 1   // ray: slow wing beat as a travelling wave out to the tips
    float fl = aAnim.x;
    float amp = 0.55 + 0.45 * sin(0.21 * t + ph * 1.7);
    float w = 1.9 * (0.8 + 0.4 * aI0.z);
    p.y += sin(w * t + ph - abs(p.x) * 1.5) * fl * 0.34 * amp;
    p.z -= abs(sin(w * t + ph - abs(p.x) * 1.5)) * fl * 0.04;
    p.x += sin(w * 1.15 * t + ph - p.z * 2.2) * aAnim.y * 0.14;
    p.y += sin(w * 1.15 * t + ph - p.z * 2.2 + 1.2) * aAnim.y * 0.05;
  #elif DW_KIND == 2   // turtle: rowing flippers, head bob
    float w2 = 2.2 * (0.85 + 0.3 * aI0.z);
    float stroke = sin(w2 * t + ph + aAnim.y * 3.0);
    p.y += stroke * aAnim.x * 0.2 * aAnim.y;
    p.z += cos(w2 * t + ph + aAnim.y * 3.0) * aAnim.x * 0.09 * aAnim.y;
    p.y += sin(w2 * t + ph) * aAnim.z * 0.02;
  #elif DW_KIND == 3   // shark: lateral body sweep growing towards the tail, pectoral wobble
    float om3 = 6.2832 * (0.55 + 0.1 * min(gSpd, 8.0));
    float tw3 = aAnim.x;
    p.x += sin(om3 * t + ph - p.z * 4.5) * (0.01 + 0.19 * tw3 * tw3);
    p.y += sin(om3 * 0.5 * t + ph) * aAnim.y * 0.03;
  #elif DW_KIND == 4   // whale: slow vertical undulation, fluke beat
    float tw4 = aAnim.x;
    p.y += sin(0.95 * t + ph - p.z * 3.0) * (0.004 + 0.075 * tw4 * tw4);
    p.x += sin(0.5 * t + ph - p.z * 2.0) * tw4 * 0.02;
    p.y += sin(0.7 * t + ph) * aAnim.y * 0.03;
  #elif DW_KIND == 5   // anglerfish: lazy tail wag, fin flutter, swaying stalk
    float tw5 = aAnim.x;
    p.x += sin(1.8 * t + ph - p.z * 3.0) * (0.01 + 0.12 * tw5 * tw5);
    p.y += sin(4.2 * t + ph) * aAnim.y * 0.045 * (1.0 - step(0.9, aAnim.y));
    p.x += sin(1.7 * t + ph) * aAnim.z * 0.05;
    p.y += sin(1.3 * t + ph * 2.0) * aAnim.z * 0.03;
  #elif DW_KIND == 6   // squid: mantle jet contraction, arms streaming, fin ripple
    float jet = 0.5 + 0.5 * cos(2.4 * (t - aI0.y) + ph + 0.0);
    float l = aAnim.x;
    p.xy *= 1.0 - 0.2 * jet * aAnim.z * (1.0 - step(0.5, l + 0.001));
    p.x += sin(t * 3.0 - l * 8.0 + ph) * 0.05 * l;
    p.y += sin(t * 2.3 - l * 7.0 + ph * 2.0) * 0.05 * l;
    p.z -= jet * 0.12 * l;
    p.y += sin(5.0 * t + ph - abs(p.x) * 6.0) * aAnim.y * 0.06;
  #endif
  return p;
}
`;

// per kind bank constants
const BANK = [
  [0.1, 0.9], [0.32, 0.95], [0.1, 0.35], [0.22, 0.6], [0.18, 0.35], [0.0, 0.0], [0.12, 0.6],
];

// vertex injection for lit (Lambert) materials
const LIT_VS_DECL = /* glsl */`
varying float vDwEmit;
varying float vDwFlash;
varying float vDwSheen;
${KERNEL}
`;
const LIT_FS_DECL = /* glsl */`
varying float vDwEmit;
varying float vDwFlash;
varying float vDwSheen;
`;

/** Build a lit creature material (MeshLambertMaterial + onBeforeCompile). `shared` = { frames, trk, time } uniform objects. */
export function createLitMaterial(uw, kind, shared, extra = {}) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const [bk, bm] = BANK[kind];
  mat.defines = { DW_KIND: kind, DW_BANK_K: bk.toFixed(3), DW_BANK_MAX: bm.toFixed(3) };
  const U = {
    uDwG0: { value: new THREE.Vector4() }, uDwP0: { value: new THREE.Vector4() }, uDwP1: { value: new THREE.Vector4() },
    uDwP2: { value: new THREE.Vector4() }, uDwP3: { value: new THREE.Vector4(1.2, 0, 0, 0) },
    uDwB0: { value: new THREE.Vector4(0, 0, 0, -1e5) }, uDwB1: { value: new THREE.Vector4(0, 0, 0, -1e5) },
  };
  mat.userData.dw = U;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDwFrames = shared.frames; shader.uniforms.uDwTrk = shared.trk; shader.uniforms.uDwTime = shared.time; shader.uniforms.uDwRM = shared.rm;
    Object.assign(shader.uniforms, U);
    let v = shader.vertexShader;
    v = v.replace('#include <common>', '#include <common>\n' + LIT_VS_DECL);
    v = v.replace('#include <color_vertex>', `#include <color_vertex>
	#ifdef USE_COLOR
		vColor.rgb = mix( vColor.rgb, vColor.rgb * aTint, aMask );
	#endif`);
    v = v.replace('#include <beginnormal_vertex>', `dwXform();
	gDp = dwDeform( position );
	#include <beginnormal_vertex>
	objectNormal = gX * normal.x + gY * normal.y + gZ * normal.z;
	vDwFlash = gPan * ( 1.0 - 0.7 * uDwRM );
	{
		float em = aEmit * uDwP3.y + uDwP3.z;
		vDwSheen = ( 1.0 - aMask ) * uDwP3.w;
		#if DW_KIND == 5
			if ( aAnim.y > 0.99 ) em *= 0.7 + 0.3 * sin( uDwTime * 2.4 + aI0.x ) ;
			else { float dl = distance( position, vec3( 0.0, 0.92, 0.86 ) ); em += 2.2 * exp( - dl * dl * 1.6 ) * ( 0.8 + 0.2 * sin( uDwTime * 2.4 + aI0.x ) ); }
		#endif
		#if DW_KIND == 6
			em *= 0.25 + 0.75 * smoothstep( 0.35, 0.8, sin( uDwTime * ( 2.0 + 3.0 * dwHash( position ) ) + dwHash( position.zxy ) * 40.0 ) * 0.5 + 0.5 );
		#endif
		#if DW_KIND == 0
			// school-wide glint wave: silvery flanks flash as a ripple travels through the shoal
			float glw = pow( 0.5 + 0.5 * sin( dot( gW, vec3( 0.23, 0.11, 0.31 ) ) * 2.6 - uDwTime * 2.4 + aI0.x * 0.5 ), 7.0 );
			vDwSheen *= 1.0 + 3.2 * glw;
			em += 0.25 * glw * ( 1.0 - aMask );
		#endif
		vDwEmit = em;
	}`);
    v = v.replace('#include <begin_vertex>', `#include <begin_vertex>
	transformed = gW + ( gX * gDp.x + gY * gDp.y + gZ * gDp.z ) * gS;`);
    shader.vertexShader = v;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + LIT_FS_DECL)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
	{
		float dwFace = abs( dot( normal, normalize( vViewPosition ) ) );
		totalEmissiveRadiance += diffuseColor.rgb * vDwEmit + vec3( 0.85, 0.95, 1.0 ) * ( vDwSheen * dwFace * dwFace * 0.55 ) + ( diffuseColor.rgb * 1.1 + vec3( 0.22, 0.26, 0.3 ) ) * ( vDwFlash * ( 0.45 + 0.55 * dwFace ) );
	}`);
  };
  mat.customProgramCacheKey = () => 'dw-fauna-lit-' + kind + (mat.defines.DW_LOW ? 'L' : '');
  uw.patchMaterial(mat, { caustics: extra.caustics !== false, absorb: true });
  return mat;
}

/** switch a lit creature material between the full and the LOW (cheaper vertex shader) variant */
export function setMaterialLow(mat, low) {
  const had = !!mat.defines.DW_LOW;
  if (low === had) return;
  if (low) mat.defines.DW_LOW = 1; else delete mat.defines.DW_LOW;
  mat.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------------------------
// Jellyfish: premultiplied-alpha glow shader (translucent body + additive glow in one pass, order independent enough)
// ---------------------------------------------------------------------------------------------------------------
const JELLY_VS = /* glsl */`
#define DW_KIND 9
#define DW_BANK_K 0.0
#define DW_BANK_MAX 0.0
#include <fog_pars_vertex>
varying vec3 vNW;
varying vec3 vWP;
varying vec3 vCol;
varying float vCover;
varying float vGlow;
varying float vPart;
${KERNEL}
void main() {
  float t = uDwTime;
  float ph = aI0.x;
  vec3 rel = dwCenter(t - aI0.y) + aI1.xyz;
  vec3 P, R, U;
  dwFrame(uDwG0.x + rel.x, P, R, U);
  vec3 Wc = P + R * (uDwG0.y + rel.y) + U * (uDwG0.z + rel.z);
  // bell pulse: fast contraction, slow relaxation
  float Tp = 2.3 + 1.7 * aI0.z;
  float pu = fract(t / Tp + ph * 0.159);
  float con = pu < 0.28 ? sin(pu / 0.28 * DW_PI) : 0.0;
  con *= con;
  float rlx = pu >= 0.28 ? sin((pu - 0.28) * 9.0) * exp(-(pu - 0.28) * 7.0) * 0.18 : 0.0;
  float cc = con + rlx;
  vec3 p = position;
  float part = aAnim.z;
  float l = aAnim.x;
  if (part < 0.5 || part > 2.5) {
    float k = aAnim.y;
    p.xz *= 1.0 - 0.24 * cc * k;
    p.y *= 1.0 + 0.14 * cc;
    p.y += 0.1 * cc * k;
  } else {
    p.x += sin(t * 1.5 - l * 7.0 + ph) * 0.14 * l * (1.0 + 0.7 * cc);
    p.z += cos(t * 1.15 - l * 6.0 + ph * 1.7) * 0.14 * l * (1.0 + 0.7 * cc);
    p.y *= 1.0 - 0.2 * cc;
    p.xz *= 1.0 + 0.22 * cc * l;
  }
  float yaw = t * 0.16 * (aI0.z - 0.5) + ph;
  float cy = cos(yaw), sy = sin(yaw);
  p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
  vec3 n = vec3(normal.x * cy + normal.z * sy, normal.y, -normal.x * sy + normal.z * cy);
  vec3 wp = Wc + p * aI0.w;
  vNW = n;
  vWP = wp;
  vec3 tint = aTint;
  vec3 col = part > 2.5 ? mix(tint, vec3(1.0), 0.45) : (part > 0.5 ? mix(tint, vec3(1.0), 0.15) : tint);
  vCol = col;
  vCover = aMask;
  vGlow = aEmit * (1.0 + 0.55 * cc + 0.2 * sin(t * 0.9 + ph * 3.0));
  vPart = part;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;
const JELLY_FS = /* glsl */`
#include <fog_pars_fragment>
uniform vec4 uJ;     // x glow gain, y body alpha gain, z, w
varying vec3 vNW;
varying vec3 vWP;
varying vec3 vCol;
varying float vCover;
varying float vGlow;
varying float vPart;
void main() {
  vec3 N = normalize(vNW);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vWP);
  float fr = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.0);
  float cover = vCover * (0.55 + 1.1 * fr) * uJ.y;
  if (!gl_FrontFacing && vPart < 0.5) cover *= 0.5;
  cover = clamp(cover, 0.0, 0.92);
  float glow = vGlow * (0.4 + 1.3 * fr) * uJ.x;
  // top-lit hint: bells are brighter towards the apex
  float topLit = 0.75 + 0.25 * N.y;
  vec3 rgb = vCol * cover * 0.6 * topLit + vCol * glow;
  float a = cover;
  #ifdef USE_FOG
    float ff = 1.0 - exp(-fogDensity * vFogDepth);
    float nf = smoothstep(1.2, 6.0, vFogDepth);          // near-camera guard: a bell that the camera brushes past fades out instead of flooding the screen
    rgb *= (1.0 - ff) * nf; a *= (1.0 - ff) * nf;
  #endif
  gl_FragColor = vec4(rgb, a);
}
`;

export function createJellyMaterial(shared, gain = 1.0) {
  const U = {
    uDwG0: { value: new THREE.Vector4() }, uDwP0: { value: new THREE.Vector4() }, uDwP1: { value: new THREE.Vector4() },
    uDwP2: { value: new THREE.Vector4() }, uDwP3: { value: new THREE.Vector4() },
    uDwB0: { value: new THREE.Vector4(0, 0, 0, -1e5) }, uDwB1: { value: new THREE.Vector4(0, 0, 0, -1e5) },
    uJ: { value: new THREE.Vector4(gain, 1, 0, 0) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), { uDwFrames: shared.frames, uDwTrk: shared.trk, uDwTime: shared.time, uDwRM: shared.rm }, U),
    vertexShader: JELLY_VS, fragmentShader: JELLY_FS, fog: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  mat.userData.dw = U;
  mat.customProgramCacheKey = () => 'dw-fauna-jelly';
  return mat;
}

// ---------------------------------------------------------------------------------------------------------------
// Anglerfish lure glow: additive billboard that follows the creature kernel (kind 5)
// ---------------------------------------------------------------------------------------------------------------
const LURE_VS = /* glsl */`
#define DW_KIND 5
#define DW_BANK_K 0.0
#define DW_BANK_MAX 0.0
#include <fog_pars_vertex>
varying vec2 vQ;
varying float vPulse;
${KERNEL}
void main() {
  dwXform();
  vec3 l = vec3(0.0, 0.92, 0.86);
  l.x += sin(uDwTime * 1.7 + aI0.x) * 0.05;
  l.y += sin(uDwTime * 1.3 + aI0.x * 2.0) * 0.03;
  vec3 lw = gW + (gX * l.x + gY * l.y + gZ * l.z) * gS;
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float pulse = 0.72 + 0.28 * sin(uDwTime * 2.4 + aI0.x);
  float size = gS * uDwP3.w * (0.85 + 0.25 * pulse);
  vec3 wp = lw + (camR * position.x + camU * position.y) * size;
  vQ = position.xy;
  vPulse = pulse;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;
const LURE_FS = /* glsl */`
#include <fog_pars_fragment>
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec4 uJ;
varying vec2 vQ;
varying float vPulse;
void main() {
  float r = length(vQ);
  if (r > 1.0) discard;
  float core = exp(-r * r * 38.0);
  float halo = pow(1.0 - r, 2.4);
  vec3 rgb = (uColA * 3.2 + vec3(0.6)) * core + uColB * halo * 0.85;
  rgb *= uJ.x * (0.65 + 0.5 * vPulse);
  #ifdef USE_FOG
    rgb *= exp(-fogDensity * vFogDepth) * smoothstep(1.5, 7.0, vFogDepth);   // near-camera guard
  #endif
  gl_FragColor = vec4(rgb, 1.0);
}
`;
export function createLureMaterial(shared, colA, colB, size) {
  const U = {
    uDwG0: { value: new THREE.Vector4() }, uDwP0: { value: new THREE.Vector4() }, uDwP1: { value: new THREE.Vector4() },
    uDwP2: { value: new THREE.Vector4() }, uDwP3: { value: new THREE.Vector4(0, 0, 0, size) },
    uDwB0: { value: new THREE.Vector4(0, 0, 0, -1e5) }, uDwB1: { value: new THREE.Vector4(0, 0, 0, -1e5) },
    uColA: { value: new THREE.Color(colA) }, uColB: { value: new THREE.Color(colB) }, uJ: { value: new THREE.Vector4(1, 0, 0, 0) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), { uDwFrames: shared.frames, uDwTrk: shared.trk, uDwTime: shared.time, uDwRM: shared.rm }, U),
    vertexShader: LURE_VS, fragmentShader: LURE_FS, fog: true, transparent: true, depthWrite: false, depthTest: true,
    blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  mat.userData.dw = U;
  mat.customProgramCacheKey = () => 'dw-fauna-lure';
  return mat;
}

// ---------------------------------------------------------------------------------------------------------------
// Plankton: one Points object for the whole lap, vertex-culled around the player
// ---------------------------------------------------------------------------------------------------------------
const PLANK_VS = /* glsl */`
#include <fog_pars_vertex>
uniform sampler2D uDwFrames;
uniform vec4 uDwTrk;
uniform float uDwTime;
uniform float uPlayerS;
uniform vec4 uPl;          // x range ahead, y range behind, z pixel scale, w size gain
attribute vec4 aC;         // cloud anchor s0,u0,v0, phase
attribute vec4 aR;         // rnd, colour mix, size, twinkle speed
varying vec3 vC;
varying float vA;
void dwFrame(float s, out vec3 P, out vec3 R, out vec3 U) {
  float L = uDwTrk.x; int N = int(uDwTrk.y + 0.5);
  float f = mod(s, L) / uDwTrk.z;
  float i0 = floor(f); float w = f - i0;
  int a = int(i0); a = a >= N ? a - N : a;
  int b = a + 1; b = b >= N ? 0 : b;
  P = mix(texelFetch(uDwFrames, ivec2(a, 0), 0).xyz, texelFetch(uDwFrames, ivec2(b, 0), 0).xyz, w);
  R = normalize(mix(texelFetch(uDwFrames, ivec2(a, 1), 0).xyz, texelFetch(uDwFrames, ivec2(b, 1), 0).xyz, w));
  U = normalize(mix(texelFetch(uDwFrames, ivec2(a, 2), 0).xyz, texelFetch(uDwFrames, ivec2(b, 2), 0).xyz, w));
}
uniform vec3 uColA;
uniform vec3 uColB;
void main() {
  float t = uDwTime, ph = aC.w;
  vec3 rel = position + vec3(sin(t * 0.21 + ph * 3.0), sin(t * 0.27 + ph * 5.0), cos(t * 0.19 + ph * 7.0)) * 1.6
           + vec3(0.0, sin(t * 0.4 + ph) * 0.6, 0.0);
  float s = aC.x + rel.x;
  float L = uDwTrk.x;
  float d = mod(s - uPlayerS + 0.5 * L, L) - 0.5 * L;
  if (d > uPl.x || d < -uPl.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vC = vec3(0.0); vA = 0.0; return; }
  vec3 P, R, U;
  dwFrame(s, P, R, U);
  vec3 wp = P + R * (aC.y + rel.y) + U * (aC.z + rel.z);
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  float dist = max(-mvPosition.z, 0.5);
  float tw = 0.55 + 0.45 * sin(t * aR.w + ph * 11.0);
  float edge = smoothstep(uPl.x, uPl.x * 0.7, d) * smoothstep(-uPl.y, -uPl.y * 0.6, d);
  gl_PointSize = clamp(aR.z * uPl.w * uPl.z / dist, 2.0, 26.0);
  vC = mix(uColA, uColB, aR.y) * (1.1 + 1.6 * tw);
  vA = edge;
  #include <fog_vertex>
}
`;
const PLANK_FS = /* glsl */`
#include <fog_pars_fragment>
varying vec3 vC;
varying float vA;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float g = exp(-r2 * 4.5) + 0.35 * (1.0 - r2) * (1.0 - r2);
  vec3 rgb = vC * g * vA;
  #ifdef USE_FOG
    rgb *= exp(-fogDensity * vFogDepth) * smoothstep(1.5, 7.0, vFogDepth);   // near-camera guard
  #endif
  gl_FragColor = vec4(rgb, 1.0);
}
`;
export function createPlanktonMaterial(shared, colA, colB) {
  const U = {
    uPlayerS: { value: 0 }, uPl: { value: new THREE.Vector4(400, 80, 400, 1) },
    uColA: { value: new THREE.Color(colA) }, uColB: { value: new THREE.Color(colB) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), { uDwFrames: shared.frames, uDwTrk: shared.trk, uDwTime: shared.time, uDwRM: shared.rm }, U),
    vertexShader: PLANK_VS, fragmentShader: PLANK_FS, fog: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  mat.userData.dw = U;
  mat.customProgramCacheKey = () => 'dw-fauna-plankton';
  return mat;
}
