// env_far.js — distant silhouettes: layered ridges / rock spires / kelp walls on the horizon (opaque rings that follow
// the camera, coloured from the live fog colour tinted darker so they dissolve into the haze with distance), plus
// faint far-away bioluminescent glimmers in the dark biomes. A handful of draw calls, no per-frame CPU work beyond uniforms.
import { clamp, lerp, mulberry32 } from './config.js';
import { TrackFrame } from './track.js';

const RING_SEG = 384;

const RING_VERT = /* glsl */`
attribute float aTop;      // elevation (tan) of the silhouette edge at this azimuth
attribute float aLayer;
uniform float uTime;
uniform vec4 uL[3];        // per layer: x radius, y gradient height (tan), z sway, w unused
varying float vBelow;      // how far (tan units) below the silhouette edge this point lies
varying float vLayer;
varying float vElev;       // elevation (tan) of this point seen from the camera
void main() {
	int li = int(aLayer + 0.5);
	vec4 L = uL[li];
	vec3 p = position;
	float th = atan(p.z, p.x);
	// kelp fronds sway: the top edge moves, the body follows proportionally
	float sw = L.z * (sin(uTime * 0.7 + th * 61.0) + 0.5 * sin(uTime * 1.3 + th * 137.0));
	vBelow = (aTop - p.y) / L.y;
	vLayer = aLayer;
	vElev = p.y;
	p.y += sw * smoothstep(-0.7, aTop, p.y);
	p *= L.x;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const RING_FRAG = /* glsl */`
uniform vec3 uCol[3];
uniform vec3 uFog;
uniform vec3 uRim;
varying float vBelow;
varying float vLayer;
varying float vElev;
void main() {
	// darkest at the silhouette edge, dissolving into the haze over one gradient height below it
	float f = smoothstep(0.0, 1.0, vBelow);
	f = f * f * (1.5 - 0.5 * f);
	// everything at or below the horizon dissolves into the haze (the real seabed takes over there)
	f = max(f, 1.0 - smoothstep(-0.03, 0.014, vElev));
	vec3 c = mix(uCol[int(vLayer + 0.5)], uFog, f);
	c += uRim * (1.0 - smoothstep(0.0, 0.07, vBelow));
	gl_FragColor = vec4(c, 1.0);
}`;

// periodic 1-D profile made of sines (periodic in theta by construction)
function makeProfile(rng, type) {
  const harm = [];
  const add = (k, a) => harm.push({ k, a, p: rng() * 6.283 });
  if (type === 'hills') { [1, 2, 3, 4, 6, 9, 14].forEach((k) => add(k, 1 / Math.pow(k, 0.8))); }
  else if (type === 'ridge') { [3, 4, 7, 11, 19, 31, 53, 89].forEach((k) => add(k, 1 / Math.pow(k, 0.7))); }
  else if (type === 'spires') { [3, 6, 11, 19, 37, 71, 113].forEach((k) => add(k, 1 / Math.pow(k, 0.45))); }
  else { [2, 4, 9, 15, 26].forEach((k) => add(k, 1 / Math.pow(k, 0.8))); }   // kelp base
  let norm = 0; for (const h of harm) norm += h.a;
  return (th) => {
    let v = 0;
    for (const h of harm) v += h.a * Math.sin(h.k * th + h.p);
    return v / norm;     // ~[-1,1]
  };
}

function buildRingGeometry(type, amp, base, rng, layer, out) {
  const prof = makeProfile(rng, type);
  const comb = makeProfile(rng, 'spires');
  const pos = [], aTop = [], aLay = [], idx = [];
  const base0 = out.pos.length / 3;
  for (let i = 0; i <= RING_SEG; i++) {
    const th = (i % RING_SEG) / RING_SEG * Math.PI * 2;
    let e;
    const v = prof(th);
    if (type === 'hills') e = base + amp * (0.5 + 0.5 * v);
    else if (type === 'ridge') e = base + amp * Math.pow(clamp(0.5 + 0.55 * v, 0, 1), 1.4);
    else if (type === 'spires') { const c = comb(th * 1.0); e = base + amp * Math.pow(clamp(0.55 + 0.6 * v, 0, 1), 1.8) * (0.7 + 0.3 * Math.abs(c)); }
    else { // kelp walls: rolling base with soft, swaying fronds (smooth bumps, no needles)
      const frond = Math.pow(0.5 + 0.5 * Math.sin(th * 41 + prof(th * 3) * 5), 2.5);
      e = base + amp * (0.4 + 0.35 * v) + amp * 0.45 * frond * (0.4 + 0.6 * (0.5 + 0.5 * comb(th)));
    }
    out.pos.push(Math.cos(th), e, Math.sin(th), Math.cos(th), -0.7, Math.sin(th));
    out.aTop.push(e, e); out.aLayer.push(layer, layer);
  }
  for (let i = 0; i < RING_SEG; i++) { const a = base0 + i * 2, b = a + 1, c = a + 2, d = a + 3; out.idx.push(a, b, c, c, b, d); }
}

// per-biome ring recipe: [type, amp (tan of elevation), base, darkness 0..1, radius fraction of far plane, sway]
const RECIPES = {
  shallows: [['hills', 0.085, 0.004, 0.36, 0.6, 0], ['kelp', 0.10, 0.008, 0.27, 0.8, 0.01], ['hills', 0.12, 0.02, 0.19, 0.93, 0]],
  fleet:    [['ridge', 0.10, 0.004, 0.55, 0.6, 0], ['spires', 0.12, 0.01, 0.42, 0.78, 0], ['hills', 0.10, 0.016, 0.3, 0.93, 0]],
  trench:   [['spires', 0.18, 0.01, 0.55, 0.58, 0], ['ridge', 0.14, 0.014, 0.45, 0.76, 0], ['hills', 0.10, 0.02, 0.33, 0.93, 0]],
};

const GLIM_VERT = /* glsl */`
attribute vec4 aSeed;
uniform float uTime;
uniform float uDensity;
uniform float uScale;
uniform vec3 uColA;
uniform vec3 uColB;
varying vec3 vCol;
varying float vA;
void main() {
	vec4 mv = modelViewMatrix * vec4(position, 1.0);
	float d = length(mv.xyz);
	float tw = 0.55 + 0.45 * sin(uTime * (0.8 + 1.6 * aSeed.x) + aSeed.y * 40.0);
	vA = exp(-uDensity * 0.42 * d) * tw * smoothstep(40.0, 120.0, d);
	vCol = mix(uColA, uColB, step(0.5, aSeed.z)) * (1.4 + 1.2 * tw);
	gl_PointSize = clamp(uScale * (0.5 + aSeed.w) * 55.0 / max(d, 1.0), 2.0, 9.0);
	gl_Position = projectionMatrix * mv;
}`;
const GLIM_FRAG = /* glsl */`
varying vec3 vCol;
varying float vA;
void main() {
	vec2 q = gl_PointCoord - 0.5;
	float r2 = dot(q, q) * 4.0;
	float f = exp(-r2 * 3.0) * (1.0 - r2);
	if (f * vA < 0.003) discard;
	gl_FragColor = vec4(vCol * (f * vA), 1.0);
}`;

export function createFar(ctx, shared) {
  const { THREE, scene, camera, track, terrain, biome, uw } = ctx;
  const seed = ((ctx.trackDef && ctx.trackDef.seed) | 0) ^ 0x5bd1e995;
  const rng = mulberry32(seed);
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const group = new THREE.Group();
  group.name = 'env-far';
  scene.add(group);
  const P = biome.palette || {};
  const glow = clamp(biome.glow || 0, 0, 1);
  const sunI = clamp(((biome.light && biome.light.sunIntensity) || 2) / 2.2, 0, 1.3);
  const recipe = RECIPES[biome.id] || RECIPES.shallows;

  const acc = { pos: [], aTop: [], aLayer: [], idx: [] };
  recipe.forEach((r, i) => buildRingGeometry(r[0], r[1], r[2], rng, i, acc));
  const ringGeo = new THREE.BufferGeometry();
  ringGeo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  ringGeo.setAttribute('aTop', new THREE.Float32BufferAttribute(acc.aTop, 1));
  ringGeo.setAttribute('aLayer', new THREE.Float32BufferAttribute(acc.aLayer, 1));
  ringGeo.setIndex(acc.idx);
  ringGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const ringU = {
    uTime: uw.state.uniforms.uUwTime,
    uL: { value: recipe.map((r) => new THREE.Vector4(900, 0.012 + r[1] * 0.75, r[5], 0)) },
    uCol: { value: recipe.map(() => new THREE.Color()) },
    uFog: { value: new THREE.Color() }, uRim: { value: new THREE.Color() },
  };
  const ringMat = new THREE.ShaderMaterial({ name: 'DeepwakeFar', uniforms: ringU, vertexShader: RING_VERT, fragmentShader: RING_FRAG, fog: false, depthWrite: true, depthTest: true, side: THREE.DoubleSide });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.name = 'far-rings'; ringMesh.frustumCulled = false; ringMesh.renderOrder = -20;
  group.add(ringMesh);
  const rings = recipe.map((r, i) => ({ dark: r[3], rf: r[4] }));

  // ---- distant glimmers (dark biomes) -------------------------------------------------------------------------------
  let glim = null;
  const nGlim = Math.round(180 * clamp((glow - 0.15) / 0.85, 0, 1));
  if (nGlim > 0) {
    const pos = new Float32Array(nGlim * 3), seeds = new Float32Array(nGlim * 4);
    const fr = new TrackFrame();
    for (let i = 0; i < nGlim; i++) {
      const s = rng() * track.length;
      track.frameAt(s, fr);
      const ang = rng() * 6.283, dist = 60 + Math.pow(rng(), 0.8) * 300;
      const x = fr.pos.x + Math.cos(ang) * dist, z = fr.pos.z + Math.sin(ang) * dist;
      const y = terrain.floorY(x, z) + 1 + rng() * 14;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
      seeds[i * 4] = rng(); seeds[i * 4 + 1] = rng(); seeds[i * 4 + 2] = rng(); seeds[i * 4 + 3] = rng();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    const mat = new THREE.ShaderMaterial({
      name: 'DeepwakeGlimmers', vertexShader: GLIM_VERT, fragmentShader: GLIM_FRAG, fog: false, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: uw.state.uniforms.uUwTime, uDensity: { value: uw.state.density }, uScale: { value: 1 },
        uColA: { value: new THREE.Color(P.glowA || '#38f2ff') }, uColB: { value: new THREE.Color(P.glowB || '#ff3df0') },
      },
    });
    const pts = new THREE.Points(geo, mat);
    pts.name = 'far-glimmers'; pts.frustumCulled = false; pts.renderOrder = 25;
    group.add(pts);
    glim = { pts, geo, mat };
  }

  const tmpC = new THREE.Color(), tmpF = new THREE.Color(), tmpDark = new THREE.Color();
  const warmRim = new THREE.Color(biome.id === 'shallows' ? '#bff3ff' : P.glowA || '#38f2ff');
  function update(frame) {
    const cam = frame.camera || camera;
    const far = (cam.far || 1200);
    const fog = uw.state.fogColor;
    ringMesh.position.copy(cam.position);
    ringU.uFog.value.copy(fog);
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      ringU.uL.value[i].x = Math.min(far * r.rf, 1100);
      // silhouette colour = fog tinted towards the deep-water colour; trench ridges just a little darker than the fog (it is near black there)
      tmpDark.copy(uw.state.farColor).multiplyScalar(0.55);
      tmpC.copy(fog).lerp(tmpDark, r.dark * (1 - 0.3 * glow));
      if (biome.id === 'trench') tmpC.copy(fog).multiplyScalar(1 - 0.4 * r.dark);
      ringU.uCol.value[i].copy(tmpC);
    }
    ringU.uRim.value.copy(warmRim).multiplyScalar(biome.id === 'shallows' ? 0.05 : biome.id === 'fleet' ? 0.02 : 0);
    if (glim) { glim.mat.uniforms.uDensity.value = uw.state.density; glim.pts.visible = quality > 0; }
  }

  return {
    group, update,
    setQuality(q) { quality = q === 0 || q === 1 || q === 2 ? q : 2; if (glim) glim.pts.visible = quality > 0; },
    dispose() {
      scene.remove(group);
      ringGeo.dispose(); ringMat.dispose();
      if (glim) { glim.geo.dispose(); glim.mat.dispose(); }
    },
  };
}
