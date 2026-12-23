// underwater.js — the shared "underwater look" layer of DEEPWAKE.
//
//  * shared uniforms + biome setup (fog, clear colour, caustic/absorption constants)
//  * patchMaterial(): injects caustics / depth absorption / sway / pulse / rim into three's built-in materials
//  * createBackdrop(): camera-following dome (depth gradient, rippling surface seen from below with Snell's
//    window + sun glints, god-ray beams, haze) rendered as ONE draw call at the far plane
//  * procedural texture helpers (caustics, soft dot, noise) and waterColorAtDepth()
//
// Fog note: three's built-in FogExp2 shader chunk is exp(-(d*density)^2). The art direction wants the long exponential
// tail "hides everything past ~3.9/density", so this module REPLACES THREE.ShaderChunk.fog_fragment (globally, at import)
// with plain exp(-d*density). Every built-in material and every ShaderMaterial that includes <fog_fragment> follows.

import * as THREE from 'three';
import { mulberry32, clamp, TAU } from './config.js';

// ---------------------------------------------------------------------------------------------------------------
// Global fog override (exponential instead of exponential-squared)
// ---------------------------------------------------------------------------------------------------------------
const UW_FOG_FRAGMENT = /* glsl */`
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * vFogDepth );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	#endif
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;
THREE.ShaderChunk.fog_fragment = UW_FOG_FRAGMENT;

/** Distance (m) at which fog reaches ~98 %: ln(50)/density ≈ 3.9/density. Live binding, updated by initUnderwater. */
export let VIS_DISTANCE = 390;

// ---------------------------------------------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------------------------------------------
const WATER_DEPTH_SCALE = 110;   // metres: fog colour goes near -> far as 1 - exp(-depth / scale)

export const state = {
  uniforms: {
    uUwTime:      { value: 0 },
    uUwQ:         { value: 2 },                       // quality tier as float (0 LOW, 1 MED, 2 HIGH)
    uUwCaus:      { value: 0.6 },                     // caustic strength (biome.caustics, quality scaled)
    uUwCausK:     { value: 0.017 },                   // caustic depth falloff (1/m)
    uUwCausTex:   { value: null },
    uUwSunCol:    { value: new THREE.Color('#fff4d6') },
    uUwSlant:     { value: new THREE.Vector2(0.15, 0.1) },
    uUwAbsDist:   { value: new THREE.Vector3(0.012, 0.0035, 0.0012) },  // per-metre extinction along the view ray
    uUwAbsDepth:  { value: new THREE.Vector3(0.03, 0.0075, 0.0) },      // per-metre-of-depth tint (reds die first)
    uUwDepthDim:  { value: 0.0035 },
    uUwFog:       { value: new THREE.Color('#36c9d6') },                // current fog colour (camera depth)
    uUwDensity:   { value: 0.01 },
  },
  biome: null,
  quality: 2,
  // extras (not part of the spec'd surface but handy for other modules)
  scene: null, renderer: null,
  fogColor: new THREE.Color('#36c9d6'),
  nearColor: new THREE.Color('#36c9d6'),
  farColor: new THREE.Color('#04263a'),
  density: 0.01,
  camDepth: 0,
  biomeEpoch: 0,
  causticsTexture: null,
  sunLightDir: new THREE.Vector3(0.1, -1, 0.05),   // direction the sun's light travels (normalised, as authored)
  sunWaterDir: new THREE.Vector3(0, 1, 0),         // unit vector towards the sun as seen from under water (refracted)
};

const U = state.uniforms;

function ensureCausticsTexture() {
  if (!state.causticsTexture) {
    state.causticsTexture = makeCausticsTexture(THREE, 256);
    U.uUwCausTex.value = state.causticsTexture;
    applyCausticsAniso(state.quality);
  }
  return state.causticsTexture;
}
/** anisotropic filtering multiplies the cost of every caustic tap on grazing floors: 1x LOW, 2x MED, 4x HIGH */
function applyCausticsAniso(qi) {
  const t = state.causticsTexture;
  if (!t) return;
  const a = qi === 0 ? 1 : qi === 1 ? 2 : 4;
  if (t.anisotropy !== a) { t.anisotropy = a; t.needsUpdate = true; }
}

// ---------------------------------------------------------------------------------------------------------------
// Public: water colour helpers
// ---------------------------------------------------------------------------------------------------------------
/** Fog colour for a given depth (m, positive down). Writes into outColor (or a new Color). */
export function waterColorAtDepth(depth, outColor) {
  const out = outColor || new THREE.Color();
  const d = Number.isFinite(depth) ? Math.max(depth, 0) : 0;
  const t = 1 - Math.exp(-d / WATER_DEPTH_SCALE);
  return out.copy(state.nearColor).lerp(state.farColor, t);
}

// ---------------------------------------------------------------------------------------------------------------
// initUnderwater / updateUnderwater / setQuality
// ---------------------------------------------------------------------------------------------------------------
export function initUnderwater({ THREE: _T, scene, renderer, biome, quality = 2 } = {}) {
  state.scene = scene || state.scene;
  state.renderer = renderer || state.renderer;
  state.biome = biome || state.biome;
  const b = state.biome;
  if (!b) throw new Error('initUnderwater: biome required');
  ensureCausticsTexture();

  const w = b.water || {};
  state.nearColor.set(w.near || '#36c9d6');
  state.farColor.set(w.far || '#04263a');
  state.density = clamp(Number.isFinite(w.density) ? w.density : 0.01, 0.002, 0.08);
  VIS_DISTANCE = 3.91 / state.density;
  U.uUwDensity.value = state.density;

  const L = b.light || {};
  const sd = L.sunDir || [0.25, -1, 0.15];
  state.sunLightDir.set(sd[0], Math.min(sd[1], -0.2), sd[2]).normalize();
  const sdir = state.sunLightDir.clone();
  // light under water is refracted towards the vertical (n = 1.33): shrink the horizontal part
  sdir.x /= 1.33; sdir.z /= 1.33; sdir.normalize();
  U.uUwSlant.value.set(-sdir.x / sdir.y, -sdir.z / sdir.y);
  state.sunWaterDir.set(-sdir.x, -sdir.y, -sdir.z);
  U.uUwSunCol.value.set(L.sunColor || '#fff4d6');

  // absorption scales with how murky the biome is
  // (clear reefs keep their warm colours; murkier biomes lose reds sooner)
  const k = clamp((state.density - 0.006) / 0.012, 0.35, 1.5);
  U.uUwAbsDist.value.set(0.014 * k, 0.0040 * k, 0.0014 * k);
  U.uUwAbsDepth.value.set(0.034 * k, 0.0085 * k, 0.0);
  U.uUwDepthDim.value = 0.0032 * clamp(state.density / 0.012, 0.5, 1.6);
  U.uUwCausK.value = 0.017;

  state.biomeEpoch++;
  setQuality(quality);

  if (renderer) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;       // tone mapping happens in post.js
    if (renderer.shadowMap) renderer.shadowMap.enabled = false;
  }
  if (scene) {
    waterColorAtDepth(state.camDepth, state.fogColor);
    U.uUwFog.value.copy(state.fogColor);
    if (scene.fog && scene.fog.isFogExp2) { scene.fog.color.copy(state.fogColor); scene.fog.density = state.density; }
    else scene.fog = new THREE.FogExp2(state.fogColor.clone(), state.density);
    if (!scene.background || !scene.background.isColor) scene.background = new THREE.Color();
    scene.background.copy(state.fogColor);
  }
  return state;
}

export function setQuality(q) {
  const qi = q === 0 || q === 1 || q === 2 ? q : 2;
  state.quality = qi;
  U.uUwQ.value = qi;
  const caus = state.biome && Number.isFinite(state.biome.caustics) ? state.biome.caustics : 0.6;
  U.uUwCaus.value = clamp(caus, 0, 1) * (qi === 0 ? 0.9 : 1.0) * 1.35;
  applyCausticsAniso(qi);
}

/** Per render frame: time + camera depth -> fog colour, background, shared uniforms. */
export function updateUnderwater(frame) {
  if (!frame) return;
  const t = Number.isFinite(frame.time) ? frame.time : 0;
  U.uUwTime.value = t;
  const cam = frame.camera;
  if (cam && cam.position && Number.isFinite(cam.position.y)) state.camDepth = Math.max(-cam.position.y, 0);
  waterColorAtDepth(state.camDepth, state.fogColor);
  U.uUwFog.value.copy(state.fogColor);
  const sc = state.scene;
  if (sc) {
    if (sc.fog && sc.fog.isFogExp2) sc.fog.color.copy(state.fogColor);
    if (sc.background && sc.background.isColor) sc.background.copy(state.fogColor);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// patchMaterial
// ---------------------------------------------------------------------------------------------------------------
const PATCHED = new WeakMap();   // material -> { opts, flags, key, uniforms }

const GLSL_FRAG_DECL = /* glsl */`
uniform float uUwTime;
uniform float uUwQ;
uniform sampler2D uUwCausTex;
uniform float uUwCaus;
uniform float uUwCausK;
uniform vec3  uUwSunCol;
uniform vec2  uUwSlant;
uniform vec3  uUwAbsDist;
uniform vec3  uUwAbsDepth;
uniform float uUwDepthDim;
uniform vec4  uUwFx;       // x pulse, y pulseSpeed, z rim, w unused
uniform vec3  uUwRimCol;
varying vec3  vUwWorld;

// two drifting layers of the tileable caustic texture (rgb = slightly dispersed channels).
// dx/dy = screen-space derivatives of xz, computed by the caller OUTSIDE any non-uniform branch (textureGrad is legal inside one)
vec3 uwCaustic(vec2 xz, float t, vec2 dx, vec2 dy) {
	vec2 w = 0.015 * sin(xz.yx * 0.45 + t * vec2(0.55, 0.43));
	vec2 p1 = xz * 0.075 + vec2(t * 0.019, t * 0.011) + w;
	vec3 a = textureGrad(uUwCausTex, p1, dx * 0.075, dy * 0.075).rgb;
	mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
	vec2 p2 = (rot * xz) * 0.118 + vec2(-t * 0.015, t * 0.021) - w;
	// LOW: one layer only (the second tap + its gradient maths is ~1/3 of the caustic cost); the mix keeps the contrast close to the 2-layer look
	if (uUwQ < 0.5) return sqrt(a * (0.4 + 0.6 * a));
	vec3 b = textureGrad(uUwCausTex, p2, (rot * dx) * 0.118, (rot * dy) * 0.118).rgb;
	vec3 c = sqrt(a * b);
	if (uUwQ > 1.5) {
		vec2 p3 = xz * 0.31 + vec2(t * 0.05, -t * 0.03);
		c += 0.35 * textureGrad(uUwCausTex, p3, dx * 0.31, dy * 0.31).rgb * a;
	}
	return c;
}
`;

function buildFlags(material, o) {
  const lit = !!(material.isMeshStandardMaterial || material.isMeshLambertMaterial ||
                 material.isMeshPhongMaterial || material.isMeshToonMaterial);
  const points = !!material.isPointsMaterial;
  return {
    lit, points,
    c: !!o.caustics, a: !!o.absorb,
    s: o.sway > 0, sa: o.swayAxis === 'uvy' ? 'uvy' : 'y',
    p: o.pulse > 0, r: o.rim > 0 && lit,
  };
}
const flagsKey = f => `${f.lit ? 'L' : 'N'}${f.points ? 'P' : ''}${f.c ? 'c' : ''}${f.a ? 'a' : ''}${f.s ? 's' + f.sa : ''}${f.p ? 'p' : ''}${f.r ? 'r' : ''}`;

function injectShader(shader, rec) {
  const f = rec.flags;
  if (shader.vertexShader.includes('vUwWorld')) return;       // already patched (idempotent)
  const vs = shader.vertexShader, fs = shader.fragmentShader;
  if (!vs.includes('#include <project_vertex>') || !vs.includes('#include <begin_vertex>') ||
      !fs.includes('#include <opaque_fragment>')) {
    if (!rec.warned) { rec.warned = true; console.warn('[underwater] material shader has no patch points; left unpatched'); }
    return;
  }

  // ---- vertex ----
  let v = vs.replace('#include <common>', `#include <common>
uniform float uUwTime;
varying vec3 vUwWorld;
${f.s ? 'uniform vec4 uUwSway; // amp, freq, phaseScale, height' : ''}`);

  if (f.s) {
    const hExpr = f.sa === 'uvy' ? 'clamp(uv.y, 0.0, 1.0)' : 'clamp(position.y / max(uUwSway.w, 0.01), 0.0, 1.0)';
    v = v.replace('#include <begin_vertex>', `#include <begin_vertex>
	{
		// world-space sway: coherent current direction, per-instance phase, bend grows towards the tip
		#ifdef USE_INSTANCING
			mat4 uwM = modelMatrix * instanceMatrix;
		#else
			mat4 uwM = modelMatrix;
		#endif
		vec3 uwBase = uwM[3].xyz;
		float uwH = ${hExpr};
		float uwWt = uwH * uwH * (0.55 + 0.45 * uwH);
		float uwPh = dot(uwBase.xz, vec2(0.71, 0.43)) * uUwSway.z * 6.2831853 + fract(sin(dot(uwBase.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
		float uwT = uUwTime * uUwSway.y;
		float uwS1 = sin(uwT + uwPh + uwH * 1.7);
		float uwS2 = sin(uwT * 1.71 + uwPh * 1.3 + uwH * 3.1 + 1.7);
		vec3 uwD = vec3(0.35 + uwS1 + 0.3 * uwS2, 0.0, 0.55 * cos(uwT * 0.83 + uwPh * 0.7 + uwH * 1.3) + 0.25 * uwS2) * (uUwSway.x * uwWt);
		mat3 uwR = mat3(uwM);
		float uwSc2 = max(dot(uwR[0], uwR[0]), 1e-6);
		transformed += (transpose(uwR) * uwD) / uwSc2;
	}`);
  }

  v = v.replace('#include <project_vertex>', `#include <project_vertex>
	{
		vec4 uwP = vec4( transformed, 1.0 );
		#ifdef USE_INSTANCING
			uwP = instanceMatrix * uwP;
		#endif
		vUwWorld = ( modelMatrix * uwP ).xyz;
	}`);
  shader.vertexShader = v;

  // ---- fragment ----
  const emis = f.lit ? 'totalEmissiveRadiance' : 'vec3(0.0)';
  const normalW = f.lit ? 'inverseTransformDirection( normal, viewMatrix )'
    : (f.points ? 'vec3(0.0, 1.0, 0.0)' : 'normalize( cross( dFdx( vUwWorld ), dFdy( vUwWorld ) ) )');
  let body = `{
	// ---------------- DEEPWAKE underwater ----------------
	vec3 uwEm  = ${emis};
	vec3 uwLit = max( outgoingLight - uwEm, vec3( 0.0 ) );
	float uwDepth = max( -vUwWorld.y, 0.0 );
`;
  if (f.c) {
    body += `
	{
		vec3 uwN = ${normalW};
		float uwFacing = clamp( uwN.y * 0.9 + 0.12, 0.0, 1.0 );
		float uwFade = exp( -uwDepth * uUwCausK );
		vec2 uwXZ = vUwWorld.xz + vUwWorld.y * uUwSlant;
		vec2 uwDx = dFdx( uwXZ ), uwDy = dFdy( uwXZ );
		if ( uUwCaus * uwFacing * uwFade > 0.004 ) {
			vec3 uwC = uwCaustic( uwXZ, uUwTime, uwDx, uwDy );
			uwC = pow( uwC, vec3( 1.35 ) );
			uwLit += diffuseColor.rgb * uUwSunCol * uwC * ( 2.4 * uUwCaus * uwFacing * uwFade );
		}
	}`;
  }
  if (f.a) {
    body += `
	{
		float uwDist = length( vUwWorld - cameraPosition );
		uwLit *= exp( -uUwAbsDepth * uwDepth ) * max( exp( -uwDepth * uUwDepthDim ), 0.35 );
		uwLit *= exp( -uUwAbsDist * uwDist );
	}`;
  }
  body += `
	vec3 uwOut = uwLit + uwEm;`;
  if (f.p) {
    body += `
	{
		float uwWv = sin( uUwTime * uUwFx.y + dot( vUwWorld, vec3( 0.31, 0.17, 0.23 ) ) * 1.7 ) * 0.5 + 0.5;
		float uwPf = mix( 1.0 - 0.6 * uUwFx.x, 1.0 + 0.9 * uUwFx.x, uwWv * uwWv * ( 3.0 - 2.0 * uwWv ) );
		uwOut += ( ${f.lit ? 'uwEm' : 'uwLit'} ) * ( uwPf - 1.0 );
	}`;
  }
  if (f.r) {
    body += `
	{
		float uwFr = pow( 1.0 - clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 ), 2.6 );
		uwOut += uUwRimCol * ( uUwFx.z * uwFr );
	}`;
  }
  body += `
	outgoingLight = uwOut;
}
#include <opaque_fragment>`;

  shader.fragmentShader = fs
    .replace('#include <common>', '#include <common>\n' + GLSL_FRAG_DECL)
    .replace('#include <opaque_fragment>', body);

  // ---- uniforms ----
  Object.assign(shader.uniforms, state.uniforms, rec.uniforms);
}

/**
 * Make a built-in material look underwater. Idempotent (calling again updates options). See SPEC 4.5.
 * Extra options beyond the spec: swayHeight (m, default 6: object-space height at which swayAxis 'y' reaches full bend).
 * Per-material uniforms are reachable with getMaterialUniforms(material) (e.g. to animate pulse).
 * MeshBasicMaterial is treated as fully "reflected light" (caustics/absorption apply); pass {caustics:false, absorb:false}
 * for glowing unlit things that should stay pure.
 */
export function patchMaterial(material, opts = {}) {
  if (!material || material.isShaderMaterial || material.isRawShaderMaterial || material.isSpriteMaterial) return material;
  ensureCausticsTexture();
  const o = {
    caustics: opts.caustics !== false,
    absorb: opts.absorb !== false,
    sway: Number(opts.sway) || 0,
    swayAxis: opts.swayAxis === 'uvy' ? 'uvy' : 'y',
    swayFreq: Number.isFinite(opts.swayFreq) ? opts.swayFreq : 1.2,
    swayScale: Number.isFinite(opts.swayScale) ? opts.swayScale : 0.15,
    swayHeight: Number.isFinite(opts.swayHeight) ? opts.swayHeight : 6,
    pulse: clamp(Number(opts.pulse) || 0, 0, 1),
    pulseSpeed: Number.isFinite(opts.pulseSpeed) ? opts.pulseSpeed : 1,
    rim: Math.max(Number(opts.rim) || 0, 0),
    rimColor: opts.rimColor !== undefined ? opts.rimColor : '#8fefff',
  };
  let rec = PATCHED.get(material);
  const flags = buildFlags(material, o);
  const key = flagsKey(flags);
  if (rec) {
    // re-patch: update options/uniform values; recompile only if the code variant changed
    rec.opts = o;
    writeUniforms(rec, o);
    if (rec.key !== key) { rec.key = key; rec.flags = flags; material.needsUpdate = true; }
    return material;
  }
  rec = {
    opts: o, flags, key, warned: false,
    uniforms: {
      uUwSway: { value: new THREE.Vector4(0, 1.2, 0.15, 6) },
      uUwFx: { value: new THREE.Vector4(0, 1, 0, 0) },
      uUwRimCol: { value: new THREE.Color('#8fefff') },
    },
  };
  writeUniforms(rec, o);
  PATCHED.set(material, rec);

  const prevOBC = material.onBeforeCompile;
  const protoKeyFn = THREE.Material.prototype.customProgramCacheKey;
  const prevKeyFn = material.customProgramCacheKey;
  const prevKey = prevKeyFn === protoKeyFn ? prevOBC.toString() : prevKeyFn.call(material);
  material.onBeforeCompile = function (shader, renderer) {
    prevOBC.call(this, shader, renderer);
    const r = PATCHED.get(this) || rec;
    injectShader(shader, r);
  };
  material.customProgramCacheKey = function () {
    const r = PATCHED.get(this) || rec;
    return prevKey + '|uw:' + r.key;
  };
  rec.key = key;
  // three's Material.clone() drops onBeforeCompile: keep clones of a patched material patched
  const origClone = material.clone;
  material.clone = function () { const c = origClone.call(this); return patchMaterial(c, (PATCHED.get(this) || rec).opts); };
  material.needsUpdate = true;
  return material;
}

function writeUniforms(rec, o) {
  rec.uniforms.uUwSway.value.set(o.sway, o.swayFreq, o.swayScale, o.swayHeight);
  rec.uniforms.uUwFx.value.set(o.pulse, o.pulseSpeed, o.rim, 0);
  rec.uniforms.uUwRimCol.value.set(o.rimColor);
}

/** Per-material uniforms of a patched material ({uUwSway, uUwFx, uUwRimCol}) or null. */
export function getMaterialUniforms(material) {
  const r = PATCHED.get(material);
  return r ? r.uniforms : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Texture helpers
// ---------------------------------------------------------------------------------------------------------------
function dataTexture(T, data, size, { srgb = false } = {}) {
  const tex = new T.DataTexture(data, size, size, T.RGBAFormat, T.UnsignedByteType);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Pure pixel generator for the tileable caustic texture (RGBA8, size x size). Exported for node-side testing.
 * Method: photon splatting through a periodic wavy height field — light rays are bent by the surface gradient and
 * accumulate where they converge (that is what real caustics are). Three slightly different "depths" per colour
 * channel give subtle chromatic dispersion.
 */
export function generateCausticsPixels(size = 256) {
  const N = size, rng = mulberry32(7771);
  const waves = [];
  while (waves.length < 18) {
    const kx = Math.floor(rng() * 15) - 7, ky = Math.floor(rng() * 15) - 7;
    const k2 = kx * kx + ky * ky;
    if (k2 === 0 || k2 > 50) continue;
    const kk = Math.sqrt(k2);
    waves.push({ kx: kx * TAU, ky: ky * TAU, a: Math.pow(kk, -1.25) * (0.6 + 0.8 * rng()), ph: rng() * TAU });
  }
  const D0 = 0.0036, disp = 0.07;
  const D = [D0 * (1 - disp), D0, D0 * (1 + disp)];
  const bins = [new Float32Array(N * N), new Float32Array(N * N), new Float32Array(N * N)];
  const sub = 2, W = waves.length;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      for (let sy = 0; sy < sub; sy++) {
        for (let sx = 0; sx < sub; sx++) {
          const u = (i + (sx + rng()) / sub) / N, v = (j + (sy + rng()) / sub) / N;
          let gx = 0, gy = 0;
          for (let w = 0; w < W; w++) {
            const wv = waves[w];
            const c = Math.cos(wv.kx * u + wv.ky * v + wv.ph) * wv.a;
            gx += c * wv.kx; gy += c * wv.ky;
          }
          for (let ch = 0; ch < 3; ch++) {
            let lx = u + D[ch] * gx, ly = v + D[ch] * gy;
            lx = (lx - Math.floor(lx)) * N - 0.5; ly = (ly - Math.floor(ly)) * N - 0.5;
            const x0 = Math.floor(lx), y0 = Math.floor(ly);
            const fx = lx - x0, fy = ly - y0;
            const xa = ((x0 % N) + N) % N, xb = (xa + 1) % N, ya = ((y0 % N) + N) % N, yb = (ya + 1) % N;
            const b = bins[ch];
            b[ya * N + xa] += (1 - fx) * (1 - fy); b[ya * N + xb] += fx * (1 - fy);
            b[yb * N + xa] += (1 - fx) * fy;       b[yb * N + xb] += fx * fy;
          }
        }
      }
    }
  }
  // 3x3 tent blur (wrap) to calm photon noise, normalise by mean, soft-clip into 0..1
  const out = new Uint8Array(N * N * 4);
  const norm = 1 / (sub * sub);
  const tmp = new Float32Array(N * N);
  for (let ch = 0; ch < 3; ch++) {
    const b = bins[ch];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const xm = (x + N - 1) % N, xp = (x + 1) % N, ym = (y + N - 1) % N, yp = (y + 1) % N;
      tmp[y * N + x] = (4 * b[y * N + x] + 2 * (b[y * N + xm] + b[y * N + xp] + b[ym * N + x] + b[yp * N + x]) +
        (b[ym * N + xm] + b[ym * N + xp] + b[yp * N + xm] + b[yp * N + xp])) / 16 * norm;
    }
    for (let k = 0; k < N * N; k++) {
      const x = tmp[k];                                   // 1.0 == uniform illumination
      const v = 1 - Math.exp(-Math.max(x - 0.55, 0) * 0.62);
      out[k * 4 + ch] = Math.round(clamp(v, 0, 1) * 255);
    }
  }
  for (let k = 0; k < N * N; k++) out[k * 4 + 3] = 255;
  return out;
}

/** Tileable animated-friendly caustic pattern (repeat wrapping, mip-mapped). Static; animate by scrolling UVs. */
export function makeCausticsTexture(T, size = 256) {
  return dataTexture(T, generateCausticsPixels(size), size);
}

/** Radial-falloff sprite for particles/glows: white with a smooth alpha falloff (use with additive/normal blending). */
export function makeSoftDotTexture(T, size = 64) {
  const data = new Uint8Array(size * size * 4);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r = Math.hypot(x - c, y - c) / (size / 2);
    let a = clamp(1 - r, 0, 1);
    a = a * a * (3 - 2 * a);                // smoothstep
    a = Math.pow(a, 1.35);
    const k = (y * size + x) * 4;
    data[k] = data[k + 1] = data[k + 2] = 255;
    data[k + 3] = Math.round(a * 255);
  }
  const tex = new T.DataTexture(data, size, size, T.RGBAFormat, T.UnsignedByteType);
  tex.magFilter = T.LinearFilter; tex.minFilter = T.LinearMipmapLinearFilter; tex.generateMipmaps = true;
  tex.wrapS = tex.wrapT = T.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Tileable fBm value noise; R,G,B are independent noise fields, A = 255. */
export function makeNoiseTexture(T, size = 128, seed = 1) {
  const rng = mulberry32((seed | 0) * 2654435761 + 12345);
  const data = new Uint8Array(size * size * 4);
  const octaves = [4, 8, 16, 32].filter(p => p <= size / 2);
  const amps = octaves.map((_, i) => Math.pow(0.5, i));
  const ampSum = amps.reduce((a, b) => a + b, 0);
  const q = t => t * t * t * (t * (t * 6 - 15) + 10);
  for (let ch = 0; ch < 3; ch++) {
    const lattices = octaves.map(p => { const l = new Float32Array(p * p); for (let i = 0; i < l.length; i++) l[i] = rng(); return l; });
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let v = 0;
      for (let o = 0; o < octaves.length; o++) {
        const p = octaves[o], L = lattices[o];
        const fx = (x / size) * p, fy = (y / size) * p;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = q(fx - x0), ty = q(fy - y0);
        const xa = x0 % p, xb = (x0 + 1) % p, ya = y0 % p, yb = (y0 + 1) % p;
        const a = L[ya * p + xa], b = L[ya * p + xb], c = L[yb * p + xa], d = L[yb * p + xb];
        v += amps[o] * ((a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty);
      }
      data[(y * size + x) * 4 + ch] = Math.round(clamp(v / ampSum, 0, 1) * 255);
    }
  }
  for (let i = 0; i < size * size; i++) data[i * 4 + 3] = 255;
  return dataTexture(T, data, size);
}

// ---------------------------------------------------------------------------------------------------------------
// Backdrop: dome gradient + water surface seen from below + sun beams, one full-sky draw call at the far plane
// ---------------------------------------------------------------------------------------------------------------
const DOME_VERT = /* glsl */`
varying vec3 vDir;
void main() {
	vDir = position;
	// skybox trick: rotation only, depth pinned to the far plane so it never clips and only fills empty pixels
	vec4 p = projectionMatrix * vec4( mat3( viewMatrix ) * position, 1.0 );
	gl_Position = vec4( p.xy, p.w * 0.99999, p.w );
}`;

const DOME_FRAG = /* glsl */`
uniform vec3  uUwFog;
uniform float uUwTime;
uniform float uUwDensity;
uniform float uUwQ;
uniform sampler2D uUwCausTex;
uniform vec3  uZenith;     // luminous colour just under the surface (HDR)
uniform vec3  uSkyHor;     // sky seen through the surface window
uniform vec3  uSkyTop;
uniform vec3  uSunCol;
uniform vec3  uSunAir;     // unit vector towards the sun (air side)
uniform vec3  uSunWater;   // ... refracted (water side), apex of the beams
uniform vec3  uB1;
uniform vec3  uB2;
uniform float uSurf;       // surface visibility 0..1.x
uniform float uBeams;      // god-ray strength
uniform float uAbyss;      // nadir darkness 0..1
uniform float uEta;        // stylised refraction index (smaller -> wider Snell window)
varying vec3 vDir;

float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }

float beamNoise(float x, float n) {
	float i = floor(x), f = fract(x);
	float a = hash11(mod(i, n)), b = hash11(mod(i + 1.0, n));
	return mix(a, b, f * f * (3.0 - 2.0 * f));
}

// gradient of the surface height field: sum of travelling waves, fine ones fade with pixel footprint (foot, metres)
vec2 waveGrad(vec2 p, float t, float foot) {
	vec2 g = vec2(0.0);
	#define WAVE(dx, dy, k, sp, sl) { float lam = 6.2831853 / (k); float fd = smoothstep(3.0 * foot, 10.0 * foot, lam); g += vec2(dx, dy) * (cos(dot(p, vec2(dx, dy) * (k)) + t * (sp)) * (sl) * fd); }
	WAVE( 0.83,  0.56, 0.46, 0.90, 0.040)
	WAVE(-0.60,  0.80, 0.74, 1.20, 0.048)
	WAVE( 0.20, -0.98, 1.20, 1.55, 0.055)
	WAVE(-0.95, -0.31, 1.90, 1.95, 0.055)
	WAVE( 0.71,  0.70, 3.10, 2.55, 0.050)
	if (uUwQ > 0.5) {
		WAVE(-0.34,  0.94, 4.90, 3.10, 0.045)
		WAVE( 0.97,  0.26, 7.80, 3.70, 0.040)
	}
	return g;
}

vec3 skyColor(vec3 r) {
	float h = pow(clamp(r.y, 0.0, 1.0), 0.45);
	vec3 c = mix(uSkyHor, uSkyTop, h);
	float s = max(dot(r, uSunAir), 0.0);
	c += uSunCol * (pow(s, 700.0) * 60.0 + pow(s, 60.0) * 2.2 + pow(s, 7.0) * 0.45);
	return c;
}

void main() {
	vec3 d = normalize(vDir);
	float depth = max(-cameraPosition.y, 0.0);
	float e = d.y;
	float lightAtDepth = exp(-depth * 0.024);
	float zenLight = exp(-depth * 0.0125);

	// ---- vertical gradient: horizon == fog colour, luminous toward the surface, darker toward the abyss ----
	vec3 zen = mix(uUwFog * 1.12, uZenith, zenLight);
	vec3 nad = uUwFog * mix(0.62, 0.22, uAbyss);
	vec3 grad = uUwFog;
	grad = mix(grad, zen, pow(max(e, 0.0), 0.85));
	grad = mix(grad, nad, smoothstep(0.0, 0.95, -e));
	vec3 col = grad;

	// surface hit point + shimmer samples are computed outside any branch (explicit LOD from the pixel footprint)
	float t = depth / max(e, 0.0015);                         // distance to the surface along the ray
	vec2 hit = cameraPosition.xz + d.xz * t;
	float foot = t * 0.0030 / max(e, 0.08);                   // pixel footprint on the surface (m)
	float lod = clamp(log2(max(foot * 13.5, 1.0)), 0.0, 6.0);
	float sh = textureLod(uUwCausTex, hit * 0.052 + vec2(uUwTime * 0.011, -uUwTime * 0.016), lod).g;
	float sh2 = textureLod(uUwCausTex, (mat2(0.8, -0.6, 0.6, 0.8) * hit) * 0.091 - vec2(uUwTime * 0.013, uUwTime * 0.009), lod).r;

	if (e > 0.0015 && depth > 0.05) {
		// ---- the water surface (y = 0) seen from below ----
		vec2 g = waveGrad(hit, uUwTime, foot);
		vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
		float cosI = clamp(dot(d, n), 0.0, 1.0);
		float sinT2 = uEta * uEta * (1.0 - cosI * cosI);
		vec3 rf = reflect(d, -n);
		vec3 mirror = mix(uUwFog * 0.95, uUwFog * 0.40, smoothstep(0.0, 1.0, -rf.y));
		vec3 surf;
		if (sinT2 >= 1.0) {
			surf = mirror;                                    // total internal reflection
		} else {
			vec3 refr = refract(d, -n, uEta);
			float R = smoothstep(0.52, 1.0, sinT2);       // smooth Fresnel-ish roll-off into total internal reflection
			// bright refractive shimmer: caustic-like network drifting across the window
			float fade = smoothstep(2.0 * foot, 14.0 * foot, 3.0);
			float shimmer = mix(0.55, 0.45 + 1.1 * sh * sh2 * 3.0 + 0.5 * sh, fade);
			surf = mix(skyColor(refr) * shimmer, mirror, R);
		}
		float fogF = 1.0 - exp(-uUwDensity * t);
		vec3 s2 = mix(surf, grad, fogF);
		col = mix(grad, s2, clamp(uSurf, 0.0, 1.0));
	}

	// ---- sun beams radiating from the (refracted) sun position ----
	if (uBeams > 0.001 && e > -0.05) {
		float c = dot(d, uSunWater);
		if (c > 0.15) {
			float az = atan(dot(d, uB2), dot(d, uB1)) * 0.15915494 + 0.5;   // 0..1 around the sun axis
			float n1 = beamNoise(az * 26.0 + uUwTime * 0.04, 26.0);
			float n2 = beamNoise(az * 71.0 - uUwTime * 0.07, 71.0);
			float bm = smoothstep(0.30, 0.95, n1 * 0.62 + n2 * 0.38);
			float fall = pow(clamp(c, 0.0, 1.0), 1.7);
			float vis = smoothstep(-0.05, 0.22, e) * lightAtDepth;
			col += uSunCol * uBeams * vis * (bm * fall * 1.0 + pow(clamp(c, 0.0, 1.0), 14.0) * 0.30);
		}
	}

	// ---- soft luminous haze band above the horizon (volumetric scatter feel) ----
	if (uUwQ > 0.5) {
		float band = exp(-pow((e - 0.26) / 0.20, 2.0)) * smoothstep(0.03, 0.2, e);
		float mod1 = 0.55 + 0.45 * sin(atan(d.z, d.x) * 3.0 + uUwTime * 0.05) * sin(atan(d.z, d.x) * 5.0 - uUwTime * 0.031);
		col += uUwFog * 0.20 * band * mod1 * (0.35 + 0.65 * lightAtDepth);
	}

	if (any(isnan(col)) || any(isinf(col))) col = uUwFog;
	gl_FragColor = vec4(col, 1.0);
}`;

/**
 * Sky-less underwater dome. ctx = { scene, quality, ... }. Adds itself to ctx.scene.
 * Returns { group, mesh, update(frame), setQuality(q), dispose() }.
 */
export function createBackdrop(ctx) {
  const scene = ctx.scene || state.scene;
  ensureCausticsTexture();
  const geo = new THREE.SphereGeometry(1, 32, 20);
  const mat = new THREE.ShaderMaterial({
    name: 'DeepwakeBackdrop',
    vertexShader: DOME_VERT,
    fragmentShader: DOME_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    uniforms: {
      uUwFog: U.uUwFog, uUwTime: U.uUwTime, uUwDensity: U.uUwDensity, uUwQ: U.uUwQ, uUwCausTex: U.uUwCausTex,
      uZenith: { value: new THREE.Color() }, uSkyHor: { value: new THREE.Color() }, uSkyTop: { value: new THREE.Color() },
      uSunCol: { value: new THREE.Color() },
      uSunAir: { value: new THREE.Vector3(0, 1, 0) }, uSunWater: { value: new THREE.Vector3(0, 1, 0) },
      uB1: { value: new THREE.Vector3(1, 0, 0) }, uB2: { value: new THREE.Vector3(0, 0, 1) },
      uSurf: { value: 1 }, uBeams: { value: 0.5 }, uAbyss: { value: 0.5 }, uEta: { value: 1.2 },
    },
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'deepwake-backdrop';
  mesh.frustumCulled = false;
  mesh.renderOrder = 10000;         // after all opaque geometry: only fills pixels nothing else covered
  mesh.matrixAutoUpdate = false;
  const group = new THREE.Group();
  group.name = 'backdrop';
  group.add(mesh);
  if (scene) scene.add(group);

  let epoch = -1;
  const u = mat.uniforms;
  function applyBiome() {
    const b = state.biome;
    if (!b) return;
    epoch = state.biomeEpoch;
    const L = b.light || {};
    const sd = L.sunDir || [0.25, -1, 0.15];
    const air = new THREE.Vector3(-sd[0], Math.max(-sd[1], 0.25), -sd[2]).normalize();
    u.uSunAir.value.copy(air);
    const wat = new THREE.Vector3(air.x / 1.33, air.y, air.z / 1.33).normalize();
    u.uSunWater.value.copy(wat);
    const ref = Math.abs(wat.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const b1 = new THREE.Vector3().crossVectors(wat, ref).normalize();
    const b2 = new THREE.Vector3().crossVectors(wat, b1).normalize();
    u.uB1.value.copy(b1); u.uB2.value.copy(b2);
    const sun = new THREE.Color(L.sunColor || '#fff4d6');
    u.uSunCol.value.copy(sun);
    const near = state.nearColor;
    // luminous zenith: near colour pushed toward white-ish sun light, HDR so the bloom picks it up
    u.uZenith.value.copy(near).lerp(sun, 0.22).multiplyScalar(1.55);
    u.uSkyHor.value.copy(new THREE.Color(L.skyAmbient || '#7fd8ff')).lerp(sun, 0.45).multiplyScalar(1.7);
    u.uSkyTop.value.copy(new THREE.Color(L.skyAmbient || '#7fd8ff')).multiplyScalar(1.1);
    const sunI = clamp((L.sunIntensity !== undefined ? L.sunIntensity : 2) / 2.2, 0, 1.3);
    const caus = clamp(b.caustics !== undefined ? b.caustics : 0.6, 0, 1);
    const rays = clamp(b.godRays !== undefined ? b.godRays : 0.5, 0, 1);
    u.uSurf.value = clamp(sunI * 0.55 + caus * 0.25 + rays * 0.2, 0, 1.15);
    u.uBeams.value = rays * (0.35 + 0.65 * sunI) * 0.75;
    u.uAbyss.value = clamp(state.density / 0.02, 0.2, 1);
  }
  applyBiome();

  return {
    group, mesh,
    update(frame) {
      if (epoch !== state.biomeEpoch) applyBiome();
    },
    setQuality(q) { /* quality is read from the shared uUwQ uniform */ },
    dispose() {
      if (group.parent) group.parent.remove(group);
      geo.dispose(); mat.dispose();
    },
  };
}
