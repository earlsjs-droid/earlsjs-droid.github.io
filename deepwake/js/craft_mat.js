// craft_mat.js — materials for the racers: procedural "underwater studio" environment map (PMREM, cached per renderer),
// the glossy livery hull shader (MeshStandardMaterial + injected GLSL: livery masks, panel seams, articulated fins,
// emissive stripes / intakes / nozzle heat / under-glow, stun arcs, scrape glow, draft shimmer) and the canopy glass.
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------------------------
// Environment map
// ---------------------------------------------------------------------------------------------------------------
const ENV_CACHE = new WeakMap();   // renderer -> Map(biomeId -> { tex, refs })

function hdr(c, k) { return new THREE.Color().setRGB(c.r * k, c.g * k, c.b * k); }

// soft-edged emitter texture (rounded rectangle falloff) so reflections have smooth highlight edges
let SOFT_TEX = null;
function softTex() {
  if (SOFT_TEX) return SOFT_TEX;
  const n = 64, c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d'), im = g.createImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = Math.abs((x + 0.5) / n * 2 - 1), v = Math.abs((y + 0.5) / n * 2 - 1);
    const d = Math.max(u, v) * 0.6 + Math.hypot(u, v) * 0.4;
    const a = Math.pow(Math.min(1, Math.max(0, (1 - d) / 0.55)), 1.2);
    const k = Math.round(255 * a), i = (y * n + x) * 4;
    im.data[i] = im.data[i + 1] = im.data[i + 2] = k; im.data[i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  SOFT_TEX = new THREE.CanvasTexture(c); SOFT_TEX.colorSpace = THREE.NoColorSpace;
  return SOFT_TEX;
}

function buildEnvTexture(renderer, biome) {
  const water = biome.water || {}, L = biome.light || {}, P = biome.palette || {};
  const near = new THREE.Color(water.near || '#36c9d6'), far = new THREE.Color(water.far || '#04263a');
  const sun = new THREE.Color(L.sunColor || '#fff4d6');
  const sunI = Math.max(0.3, Math.min(1.3, (L.sunIntensity !== undefined ? L.sunIntensity : 2) / 2.2));
  const glowA = new THREE.Color(P.glowA || '#38f2ff'), glowB = new THREE.Color(P.glowB || '#ff3df0');
  const glow = Math.min(1, biome.glow !== undefined ? biome.glow : 0.3);
  const white = new THREE.Color('#ffffff');

  // gradient "studio": bright rim of the surface overhead, luminous horizon band (what flat wing tops reflect from a chase
  // camera), dark abyssal floor with a faint coloured bounce
  // the studio is deliberately only half-tinted by the water so livery colours stay true (yellow must not turn green)
  const nearN = near.clone().lerp(white, 0.5);
  const top = nearN.clone().lerp(sun, 0.4).multiplyScalar(0.8 + 0.4 * sunI);
  const band = nearN.clone().multiplyScalar(0.7 + 0.5 * sunI);
  const hor = near.clone().lerp(far, 0.45).lerp(white, 0.2).multiplyScalar(0.36);
  const bot = far.clone().multiplyScalar(0.12).lerp(glowA, 0.05 + 0.1 * glow);

  const scene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(40, 32, 20),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { uTop: { value: top }, uBand: { value: band }, uHor: { value: hor }, uBot: { value: bot } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `varying vec3 vP; uniform vec3 uTop, uBand, uHor, uBot;
        void main(){ float y = normalize(vP).y;
          vec3 c = mix(uBot, uHor, smoothstep(-0.8, -0.02, y));
          c = mix(c, uBand, smoothstep(-0.02, 0.16, y) * (1.0 - smoothstep(0.16, 0.55, y)));
          c = mix(c, uTop, smoothstep(0.2, 0.95, y));
          gl_FragColor = vec4(c, 1.0); }`,
    }));
  scene.add(sky);

  const tex = softTex();
  const box = (w, h, color, k, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: hdr(color, k), map: tex, side: THREE.DoubleSide, toneMapped: false }));
    m.position.set(pos[0], pos[1], pos[2]); m.lookAt(0, 0, 0); scene.add(m);
  };
  // key: overhead sun window slightly forward-left; two tall strips either side (long highlights down the flanks);
  // forward horizon bar (flat tops); rear rim strip; coloured side kickers from the biome glow
  box(15, 11, sun, 1.8 + 1.5 * sunI, [-5, 30, -9]);
  box(3.0, 34, white.clone().lerp(near, 0.15), 1.5 + 0.9 * sunI, [-26, 6, 3]);
  box(3.0, 34, white.clone().lerp(near, 0.15), 1.2 + 0.8 * sunI, [26, 6, -4]);
  box(40, 2.4, white.clone().lerp(near, 0.1), 1.2 + 0.8 * sunI, [0, 5, -30]);
  box(34, 3.0, glowA.clone().lerp(white, 0.4), 0.9 + 3.6 * glow, [0, 3, 28]);
  box(2.6, 22, glowB, 0.5 + 3.8 * glow, [-19, -3, -21]);
  box(2.6, 22, glowA, 0.5 + 3.4 * glow, [21, -4, -19]);
  box(30, 30, nearN.clone().lerp(sun, 0.2), 0.25 + 0.2 * sunI, [0, -30, 0]);   // soft seabed bounce

  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.02, 0.1, 100);
  pm.dispose();
  sky.geometry.dispose(); sky.material.dispose();
  scene.traverse(o => { if (o.isMesh && o !== sky) { o.geometry.dispose(); o.material.dispose(); } });
  return rt;
}

/** Acquire the shared env map for (renderer, biome). Returns { texture, release() }. */
export function acquireEnvMap(renderer, biome) {
  let per = ENV_CACHE.get(renderer);
  if (!per) { per = new Map(); ENV_CACHE.set(renderer, per); }
  const key = (biome && biome.id) || 'default';
  let ent = per.get(key);
  if (!ent) { ent = { rt: buildEnvTexture(renderer, biome || {}), refs: 0 }; per.set(key, ent); }
  ent.refs++;
  let released = false;
  return {
    texture: ent.rt.texture,
    release() {
      if (released) return; released = true;
      ent.refs--;
      if (ent.refs <= 0) { ent.rt.dispose(); per.delete(key); }
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Hull material
// ---------------------------------------------------------------------------------------------------------------
const HULL_VS_DECL = /* glsl */`
attribute vec4 aL;
attribute vec4 aE;
attribute vec2 aJ;
uniform vec4 uJP[6];
uniform vec3 uJA[6];
uniform float uCTime;
uniform vec4 uMot;        // x shiver amplitude (m), y tail wave amplitude, z wing ripple amplitude
varying vec4 vL;
varying vec4 vE;
varying vec3 vObj;
varying vec3 vObjN;
vec3 dwRot(vec3 v, vec3 a, float ang) { float c = cos(ang), s = sin(ang); return v * c + cross(a, v) * s + a * dot(a, v) * (1.0 - c); }
`;

const HULL_VS_NORMAL = /* glsl */`
#include <beginnormal_vertex>
int dwJ = int(aJ.x + 0.5);
float dwW = aJ.y;
if (dwJ > 0 && dwJ <= 6) { objectNormal = normalize(mix(objectNormal, dwRot(objectNormal, uJA[dwJ - 1], uJP[dwJ - 1].w), dwW)); }
`;

const HULL_VS_POS = /* glsl */`
#include <begin_vertex>
if (dwJ > 0 && dwJ <= 6) {
	vec4 jp = uJP[dwJ - 1];
	transformed = mix(transformed, jp.xyz + dwRot(transformed - jp.xyz, uJA[dwJ - 1], jp.w), dwW);
} else if (dwJ == 7) {
	float ph = uCTime * 5.0 - transformed.z * 2.2;
	transformed.x += sin(ph) * uMot.y * dwW * dwW;
	transformed.y += sin(ph * 0.8 + 1.0) * uMot.y * 0.35 * dwW * dwW;
} else if (dwJ == 8) {
	transformed.y += sin(uCTime * 2.4 - abs(transformed.x) * 1.5 + transformed.z * 0.4) * uMot.z * dwW;
}
transformed.y += sin(uCTime * 61.0 + transformed.z * 5.3) * uMot.x * 0.5;
transformed.x += sin(uCTime * 53.0 + transformed.z * 4.1 + 1.7) * uMot.x * 0.5;
vObj = transformed; vObjN = objectNormal; vL = aL; vE = aE;
`;

const HULL_FS_DECL = /* glsl */`
uniform vec3 uColor;
uniform vec3 uAccent;
uniform vec3 uTrim;
uniform vec3 uGlowCol;
uniform vec3 uUnderCol;
uniform float uEmK;
uniform float uCTime;
uniform float uBoost;
uniform float uStun;
uniform float uScrape;
uniform float uDraft;
uniform vec4 uPanel;      // x z-spacing, y z-offset, z |x| seam, w seam half width
uniform sampler2D uCausTex;
uniform float uCausK;
uniform vec3 uSunCol;
uniform float uOutline;   // 0 in dark water .. ~0.8 in bright turquoise: darkens the hull body / silhouette edge so it separates from the water
varying vec4 vL;
varying vec4 vE;
varying vec3 vObj;
varying vec3 vObjN;
float dwCrisp(float f) { float w = fwidth(f) * 0.75 + 1e-4; return smoothstep(0.5 - w, 0.5 + w, f); }
float dwHash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
float dwLine(float x, float hw) { float fw = fwidth(x); return 1.0 - smoothstep(hw - fw, hw + fw, abs(x)); }
`;

// sun dapple: the shared caustic texture sampled in craft-local space (so it flows over the hull instead of strobing at race
// speed), added as extra diffuse light on up-facing paint, strength from the biome (uUwCaus), fading with depth
const HULL_FS_CAUS = /* glsl */`
#include <lights_fragment_end>
{
	vec3 cwN = inverseTransformDirection( normal, viewMatrix );
	float cwUp = clamp( cwN.y * 0.85 + 0.2, 0.0, 1.0 );
	float cwDepth = max( -vUwWorld.y, 0.0 );
	float cwK = uCausK * cwUp * exp( -cwDepth * 0.02 );
	vec2 cp = vObj.xz * vec2( 0.42, 0.36 ) + vec2( vObj.y * 0.35, 0.0 );
	vec2 cdx = dFdx( cp ), cdy = dFdy( cp );              // derivatives outside the branch (textureGrad is legal inside it)
	if ( cwK > 0.01 ) {
		mat2 cR = mat2( 0.8, -0.6, 0.6, 0.8 );
		vec3 ca = textureGrad( uCausTex, cp + vec2( uCTime * 0.050, uCTime * 0.031 ), cdx, cdy ).rgb;
		vec3 cb = textureGrad( uCausTex, cR * cp * 1.37 + vec2( -uCTime * 0.043, uCTime * 0.061 ), cR * cdx * 1.37, cR * cdy * 1.37 ).rgb;
		vec3 cc = pow( sqrt( ca * cb ), vec3( 1.5 ) );
		reflectedLight.directDiffuse += diffuseColor.rgb * uSunCol * cc * ( 3.1 * cwK );
	}
}
`;

const HULL_FS_BODY = /* glsl */`
#include <emissivemap_fragment>
{
	// near-camera screen-door fade: a rival that overtakes right through the camera dissolves (interleaved-gradient dither) instead of
	// filling the view with one giant hull. Fully solid beyond 3.2 m (the own craft is 5-10 m from every gameplay camera).
	float dwND = length(vViewPosition);
	if (dwND < 3.2 && smoothstep(0.7, 3.2, dwND) < fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
}
{
	float mA = dwCrisp(vL.x), mT = dwCrisp(vL.y), mW = dwCrisp(vL.z), mP = dwCrisp(vL.w);
	float topness = clamp(vObjN.y * 0.5 + 0.5, 0.0, 1.0);
	vec3 col = uColor * mix(0.80, 1.06, topness);
	col = mix(col, uAccent, mA);
	col = mix(col, uTrim, mT);
	col = mix(col, vec3(0.80, 0.84, 0.88), mW);
	// panel seams (analytic: hoops every uPanel.x along z + a longitudinal seam either side)
	float dz = (fract((vObj.z - uPanel.y) / uPanel.x + 0.5) - 0.5) * uPanel.x;
	float seam = max(dwLine(dz, uPanel.w), dwLine(abs(vObj.x) - uPanel.z, uPanel.w)) * mP;
	col *= 1.0 - 0.6 * seam;
	{
		float olEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 1.5);
		col *= (1.0 - 0.27 * uOutline) * (1.0 - 0.55 * uOutline * olEdge);
	}
	diffuseColor.rgb = col;
	metalnessFactor = mix(0.45, 0.85, mT);
	roughnessFactor = mix(0.36, 0.5, mT);
	roughnessFactor = mix(roughnessFactor, 0.4, mW) + seam * 0.2;

	// ---- emissives (HDR, bloom-friendly) ----
	float eS = dwCrisp(vE.x), eI = dwCrisp(vE.y), eH = vE.z, eU = dwCrisp(vE.w);
	float pul = 0.88 + 0.12 * sin(uCTime * 3.0 + vObj.z * 1.4);
	vec3 em = col * 0.05 * (1.0 - mT * 0.7);          // livery never goes dead-dark, even if the scene lights are weak
	em += uGlowCol * eS * (2.6 + 1.8 * uBoost) * pul * uEmK;
	em += uUnderCol * eU * (2.3 + 1.4 * uBoost) * (0.82 + 0.18 * sin(uCTime * 2.0 - vObj.z * 2.0)) * uEmK;
	em += vec3(0.75, 0.95, 1.0) * eI * (0.9 + 2.2 * (0.5 + 0.5 * sin(uCTime * (4.0 + 9.0 * uBoost) + vObj.x * 3.0)));
	em += mix(uGlowCol, vec3(1.0, 0.92, 0.8), 0.28 + 0.22 * uBoost) * eH * (1.6 + 2.5 * uBoost);   // (was 0.45+0.4 / 1.8+3.4: nacelles read as white blobs in the dark biomes)

	// stun: flickering lights + crawling electric arcs
	float flick = step(0.35, dwHash(floor(uCTime * 14.0) + floor(vObj.z * 1.5)));
	em *= mix(1.0, 0.2 + 0.8 * flick, uStun);
	float arc = pow(max(0.0, sin(vObj.z * 13.0 + uCTime * 37.0) * sin(vObj.x * 9.0 - uCTime * 29.0 + vObj.y * 7.0)), 6.0);
	em += vec3(0.55, 0.9, 1.0) * arc * uStun * 4.0;
	// scrape: hot orange flicker along the flanks
	float flank = pow(abs(vObjN.x), 2.0);
	float sfl = 0.55 + 0.45 * dwHash(floor(uCTime * 34.0) + floor(vObj.z * 2.2));
	em += vec3(1.0, 0.48, 0.14) * uScrape * flank * sfl * 2.4;
	// draft shimmer + boost rim
	float fres = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
	float band = pow(0.5 + 0.5 * sin(vObj.z * 2.5 - uCTime * 9.0), 3.0);
	em += vec3(0.5, 0.9, 1.0) * uDraft * fres * (0.4 + 1.3 * band) * 1.7;
	em += uGlowCol * (uBoost * fres * 0.75 + pow(fres, 2.5) * 0.5);
	// near-camera guard: a rival that passes within a few metres of the lens must not turn into a bloomed white shape
	// (the chase camera sits 7-10 m behind the own craft: factor ~1 there)
	em *= mix(0.2, 1.0, smoothstep(1.5, 7.0, length(vViewPosition)));
	totalEmissiveRadiance += em;
}
`;

/** Neon strength: lights read as pale smears in bright, sunlit water and need full power in the dark biomes. */
function neonK(biome) {
  const w = (biome && biome.water) || {}, L = (biome && biome.light) || {};
  const c = new THREE.Color(w.near || '#36c9d6');
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const sun = Math.min(1.3, (L.sunIntensity !== undefined ? L.sunIntensity : 2) / 2.2);
  return Math.max(0.42, Math.min(1.0, 1.2 - 0.5 * sun - 0.7 * lum));
}

/** Silhouette outline strength: bright turquoise water (shallows) swallows a pale cyan hull, so darken the body/edges there; 0 in dusky water. */
function outlineK(biome) {
  const w = (biome && biome.water) || {};
  const c = new THREE.Color(w.near || '#36c9d6');
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const t = Math.min(1, Math.max(0, (lum - 0.3) / 0.3));
  return t * t * (3 - 2 * t) * 0.8;
}

/**
 * Create the hull material. Returns { material, U } where U are the live uniforms (see below).
 * opts: { color, accent, envMap, ctx(uw), joints: [{pivot, axis}], panel: [spacing, offset, xseam, hw] }
 */
export function createHullMaterial(ctx, o) {
  const color = new THREE.Color(o.color), accent = new THREE.Color(o.accent);
  // keep paint albedo out of the tone-map shoulder (pure white paint would read as an over-exposed smear in sunlit water)
  for (const c of [color, accent]) { const m = Math.max(c.r, c.g, c.b); if (m > 0.8) c.multiplyScalar(0.8 / m); }
  const trim = new THREE.Color(0x0d121c).lerp(color, 0.16);
  // glow hue: whichever of accent / body colour is the more vivid, pushed to a bright saturated tone (bloom-friendly)
  const hc = {}, ha = {};
  color.getHSL(hc); accent.getHSL(ha);
  const score = h => h.s * (0.35 + Math.min(h.l, 1 - h.l) * 1.2);
  const vivid = score(ha) >= score(hc) ? ha : hc, other = vivid === ha ? hc : ha;
  const glowCol = new THREE.Color().setHSL(vivid.h, Math.max(0.78, vivid.s), 0.6);
  const under = new THREE.Color().setHSL(other.h, Math.max(0.75, other.s), 0.56);
  if (Math.abs(other.h - vivid.h) < 0.03 || other.s < 0.25) under.copy(glowCol).offsetHSL(0.04, 0, -0.04);
  const U = {
    uColor: { value: color }, uAccent: { value: accent }, uTrim: { value: trim },
    uGlowCol: { value: glowCol }, uUnderCol: { value: under },
    uCTime: { value: 0 }, uBoost: { value: 0 }, uStun: { value: 0 }, uScrape: { value: 0 }, uDraft: { value: 0 },
    uPanel: { value: new THREE.Vector4(...(o.panel || [0.9, 0.3, 0.45, 0.012])) },
    uMot: { value: new THREE.Vector4(0, 0, 0, 0) },
    uEmK: { value: neonK(ctx.biome) }, uOutline: { value: outlineK(ctx.biome) },
    uCausTex: { value: null }, uCausK: { value: 0 }, uSunCol: { value: new THREE.Color('#fff4d6') },
    uJP: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uJA: { value: Array.from({ length: 6 }, () => new THREE.Vector3(1, 0, 0)) },
  };
  (o.joints || []).forEach((j, i) => { if (i < 6) { U.uJP.value[i].set(j.pivot[0], j.pivot[1], j.pivot[2], 0); U.uJA.value[i].set(j.axis[0], j.axis[1], j.axis[2]).normalize(); } });
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 0.5, roughness: 0.34, envMap: o.envMap || null, envMapIntensity: 0.62,
    clearcoat: o.quality === 0 ? 0 : 0.8, clearcoatRoughness: 0.12,
  });
  mat.name = 'DeepwakeHull';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + HULL_VS_DECL)
      .replace('#include <beginnormal_vertex>', HULL_VS_NORMAL)
      .replace('#include <begin_vertex>', HULL_VS_POS);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + HULL_FS_DECL)
      .replace('#include <emissivemap_fragment>', HULL_FS_BODY)
      .replace('#include <lights_fragment_end>', HULL_FS_CAUS);
  };
  mat.customProgramCacheKey = () => 'dwHull-v6';
  if (ctx.uw && ctx.uw.patchMaterial) ctx.uw.patchMaterial(mat, { caustics: true, absorb: false });
  // share the underwater module's live caustic uniforms (texture, strength, sun colour) by reference
  const uu = ctx.uw && ctx.uw.state && ctx.uw.state.uniforms;
  if (uu) { U.uCausTex = uu.uUwCausTex; U.uCausK = uu.uUwCaus; U.uSunCol = uu.uUwSunCol; }
  return { material: mat, U };
}

// ---------------------------------------------------------------------------------------------------------------
// Canopy glass
// ---------------------------------------------------------------------------------------------------------------
export function createGlassMaterial(ctx, o) {
  const U = {
    uRim: { value: new THREE.Color(o.rim || '#9fefff') },
    uHud: { value: new THREE.Color(o.hud || '#38f2ff') },
    uCTime: { value: 0 },
    uBoost: { value: 0 },
  };
  const mat = new THREE.MeshStandardMaterial({
    color: 0x0b1a2a, metalness: 0.15, roughness: 0.05, envMap: o.envMap || null, envMapIntensity: 2.6,
    transparent: true, opacity: 0.42, depthWrite: false,
  });
  mat.name = 'DeepwakeGlass';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uRim; uniform vec3 uHud; uniform float uCTime; uniform float uBoost;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
	float fr = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.3);
	float sweep = pow(0.5 + 0.5 * sin(vViewPosition.y * 3.0 - vViewPosition.x * 5.0 + uCTime * 1.5), 12.0);
	totalEmissiveRadiance += uRim * (fr * (1.8 + 1.2 * uBoost) + sweep * 0.25) + uHud * 0.10;
	diffuseColor.a = clamp(opacity + fr * 0.65, 0.0, 1.0) * smoothstep(0.7, 3.2, length(vViewPosition));   // near-camera fade (see the hull)
}`);
  };
  mat.customProgramCacheKey = () => 'dwGlass-v2';
  if (ctx.uw && ctx.uw.patchMaterial) ctx.uw.patchMaterial(mat, { caustics: false, absorb: true });
  return { material: mat, U };
}
