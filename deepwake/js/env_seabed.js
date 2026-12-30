// env_seabed.js — the seabed mesh of DEEPWAKE.
//
// The terrain height field (terrain.floorY) is meshed lazily in square chunks. Every chunk can exist at four levels of
// detail (fine near the camera, coarse far away) which are generated on demand, in small time-sliced jobs (never a
// hitch), cached while the chunk is in range and freed after it has been out of range for a few seconds. Chunks carry
// short "skirts" so neighbouring LODs never show cracks. Vertex colours come from the biome palette (sand/rock,
// slope, curvature AO, biome tints); the fragment shader adds procedural detail (sand ripples, cracks, grain, sun
// light bars, bioluminescent veins) on top of three's Lambert lighting and the shared underwater look (uw.patchMaterial).
import { clamp, smoothstep, lerp } from './config.js';
import { fbm, vnoise, hash2i, palette } from './env_util.js';

const CHUNK = 128;                                  // metres per chunk side (divisible by every cell size below)
const LOD_CELL = [[4, 8, 16, 32], [4, 8, 16, 32], [2, 4, 8, 16]];          // [quality][lod] -> cell size (m)
const LOD_DIST = [[75, 150, 250], [100, 190, 290], [110, 220, 330]];        // [quality] -> distance where lod 1,2,3 begin
const CUTOFF_K = [0.86, 1.0, 1.06];                  // seabed draw distance as a fraction of the fog visibility distance
const BUDGET_MS = [1.2, 1.8, 2.4];                  // per-frame job budget by quality
const IDLE_FREE_S = 6;                              // free a chunk's geometry this long after it left the range

// ---------------------------------------------------------------------------------------------------------------
// shader detail
// ---------------------------------------------------------------------------------------------------------------
const VERT_DECL = /* glsl */`
attribute float aSand;
varying float vEnvSand;
varying vec3 vEnvPos;
varying vec3 vEnvNrm;
`;
const FRAG_DECL = /* glsl */`
uniform sampler2D uEnvNoise;
uniform vec4 uEnvA;        // x ripple strength, y glow-vein strength, z sun light-bar strength, w boulder strength
uniform vec3 uEnvRock;
uniform vec4 uEnvB;        // xy unit horizontal sun direction, zw unit ripple direction
uniform vec3 uEnvGlowA;
uniform vec3 uEnvGlowB;
uniform vec4 uEnvWall;     // xyz direction TO the wall light (world), w strength (0 = off)
uniform vec3 uEnvWallA;    // its colour
uniform vec3 uEnvWallB;    // colour of its mirror twin (opposite azimuth)
varying float vEnvSand;
varying vec3 vEnvPos;
varying vec3 vEnvNrm;
vec3 envNoise(vec2 p) { return texture2D(uEnvNoise, p).rgb; }
// explicit-gradient lookup: legal inside non-uniform branches (the detail octaves below are skipped where their weight is exactly 0)
vec3 envNoiseG(vec2 p, vec2 dx, vec2 dy) { return textureGrad(uEnvNoise, p, dx, dy).rgb; }
vec2 envHash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
// scattered soft dots: one candidate per grid cell, randomly on/off and jittered (no visible lattice)
float envScatter(vec2 p, float k, float prob, float rad, out float rnd) {
	vec2 q = p * k; vec2 id = floor(q); vec2 f = fract(q);
	vec2 h = envHash22(id); vec2 h2 = envHash22(id + 17.0);
	rnd = h2.y;
	vec2 c = 0.22 + 0.56 * h;
	return step(h2.x, prob) * smoothstep(rad, 0.0, length(f - c));
}
// one jittered boulder per grid cell (kept inside its cell, so a single lookup): returns coverage, writes dome height (m)
float envBoulders(vec2 p, float cell, float prob, float jag, out float hgt) {
	vec2 q = p / cell; vec2 id = floor(q); vec2 f = fract(q);
	vec2 hh = envHash22(id), h2 = envHash22(id + 17.0);
	vec2 c = 0.34 + 0.32 * hh;
	float rad = mix(0.15, 0.30, h2.y);
	float d = length(f - c) + jag;
	float on = step(h2.x, prob);
	hgt = on * max(rad - d, 0.0) * cell * 0.35;
	return on * (1.0 - smoothstep(rad * 0.72, rad, d));
}
`;
const FRAG_ALBEDO = /* glsl */`
#include <color_fragment>
	// ---------------- DEEPWAKE seabed detail ----------------
	// steep faces are mapped along (contour direction, height) instead of top-down so detail never smears down the walls
	vec3 envN = normalize(vEnvNrm);
	vec2 eFlat = vEnvPos.xz;
	vec2 e2 = eFlat;
	if (envN.y < 0.55) {
		// steep face: map along (dominant horizontal axis, height); a hard switch of plane keeps the pattern undistorted
		e2 = abs(envN.x) > abs(envN.z) ? vec2(vEnvPos.z + 311.0, vEnvPos.y) : vec2(vEnvPos.x - 173.0, vEnvPos.y);
	}
	float envD = length(vEnvPos - cameraPosition);
	float envFine = 1.0 - smoothstep(35.0, 220.0, envD);
	float envMid  = 1.0 - smoothstep(110.0, 420.0, envD);
	float envGrain = 1.0 - smoothstep(8.0, 40.0, envD);
	vec3 nMac  = envNoise(e2 * 0.0069 + vec2(0.31, 0.77));
	vec3 nMac2 = envNoise(mat2(0.8, -0.6, 0.6, 0.8) * e2 * 0.0107);
	// domain-warp the finer lookups with the macro fields so the tiled texture never shows a repeating lattice
	vec3 wA = textureLod(uEnvNoise, e2 * 0.0069 + vec2(0.31, 0.77), 4.0).rgb;
	vec3 wB = textureLod(uEnvNoise, mat2(0.8, -0.6, 0.6, 0.8) * e2 * 0.0107, 4.0).rgb;
	vec2 ew = e2 + (wA.rg - 0.5) * 46.0 + (wB.gb - 0.5) * 26.0;
	vec3 nMes  = envNoise(mat2(0.97, -0.26, 0.26, 0.97) * ew * 0.043);
	// Fine / grain octaves only matter inside their distance fade (envFine / envGrain are exactly 0 beyond it), so the taps are skipped
	// there (0.5 = the texture's mean, i.e. what the mip chain converges to). LOW also drops the second octave of each. Gradients are
	// taken outside the branches so textureGrad stays well defined.
	vec2 eDx = dFdx(e2), eDy = dFdy(e2);
	vec3 nFin = vec3(0.5), nFin2 = vec3(0.5), nGr = vec3(0.5), nGr2 = vec3(0.5);
	if (envFine > 0.0) {
		mat2 mF1 = mat2(0.77, 0.64, -0.64, 0.77) * 0.29;
		nFin = envNoiseG(mF1 * e2, mF1 * eDx, mF1 * eDy);
		if (uUwQ > 0.5) {
			mat2 mF2 = mat2(0.34, -0.94, 0.94, 0.34) * 0.213;
			nFin2 = envNoiseG(mF2 * e2 + vec2(0.53, 0.29), mF2 * eDx, mF2 * eDy);
		}
		if (envGrain > 0.0 && uUwQ > 0.5) {
			mat2 mG1 = mat2(0.54, -0.84, 0.84, 0.54) * 1.63;
			nGr = envNoiseG(mG1 * e2, mG1 * eDx, mG1 * eDy);
			mat2 mG2 = mat2(-0.31, 0.95, -0.95, -0.31) * 2.713;
			nGr2 = envNoiseG(mG2 * e2 + vec2(0.37, 0.11), mG2 * eDx, mG2 * eDy);
		}
	}
	float envSand = clamp(vEnvSand, 0.0, 1.0);
	float envRock = 1.0 - envSand;
	// broad tonal patches + mid-scale mottling + fine grain
	diffuseColor.rgb *= 0.74 + 0.58 * (nMac.r * 0.6 + nMac2.g * 0.4);
	diffuseColor.rgb *= 1.0 + (nMes.r - 0.5) * 0.7 * envMid;
	diffuseColor.rgb *= 1.0 + ((nFin.g + nFin2.r - 1.0) * 0.32 + (nGr.r + nGr2.g - 1.0) * 0.2 * envGrain) * envFine;
	// height field for bump lighting (metres): sand ripples, fine undulation, grain
	float rph = dot(eFlat, uEnvB.zw) * 2.1 + (nMes.g - 0.5) * 4.5 + (nFin.b - 0.5) * 1.0;
	float rampM = envSand * envFine * uEnvA.x;
	float envH = rampM * 0.08 * sin(rph);
	envH += (nFin.r + nFin2.b - 1.0) * 0.12 * envFine * (0.4 + 0.6 * envRock);
	envH += (nGr.g + nGr2.r - 1.0) * 0.02 * envGrain * (0.3 + 0.7 * envRock);
	diffuseColor.rgb *= 1.0 - 0.14 * rampM * (0.5 - 0.5 * sin(rph));
	// boulders / rock outcrops scattered over the sand (hash-placed discs: no tiling, round shapes)
	float bh1 = 0.0;
	float jag = (nMes.g - 0.5) * 0.26;
	float bl = envBoulders(e2, 17.0, 0.34 * uEnvA.w, jag, bh1);
	float blob = bl * envMid * (0.35 + 0.65 * envSand);
	diffuseColor.rgb = mix(diffuseColor.rgb, uEnvRock * (0.55 + 0.9 * nFin.r) * (0.8 + 0.4 * nGr.r), clamp(blob * 0.9, 0.0, 0.9));
	envH += bh1 * envMid * (0.35 + 0.65 * envSand);
	// cracks / strata in bare rock
	float crack = (1.0 - smoothstep(0.0, 0.03, abs(nMes.r - 0.5))) * smoothstep(0.45, 0.65, nMac.g);
	float rockOnly = smoothstep(0.55, 0.9, envRock);
	diffuseColor.rgb *= 1.0 - 0.22 * crack * rockOnly * envMid;
	envH -= crack * rockOnly * 0.06 * envFine;
	// sun light bars on the floor (shafts landing on the sand)
	if (uEnvA.z > 0.001) {
		vec2 sd = uEnvB.xy; vec2 sp = vec2(-sd.y, sd.x);
		float al = dot(eFlat, sd), ac = dot(eFlat, sp);
		float bn = envNoise(vec2(ac * 0.037 + uUwTime * 0.006, al * 0.0042 + 0.37)).r * 0.6 + envNoise(vec2(ac * 0.091 - uUwTime * 0.01, al * 0.009)).g * 0.4;
		float bar = smoothstep(0.50, 0.80, bn);
		diffuseColor.rgb *= 1.0 + bar * uEnvA.z * exp(-max(-vEnvPos.y, 0.0) * 0.012) * envMid * (0.4 + 0.6 * envSand);
	}
`;
const FRAG_NORMAL = /* glsl */`
#include <normal_fragment_maps>
	{
		// derivative bump mapping of the procedural height field (metres): consistent lighting at any distance
		vec3 envP = -vViewPosition;
		vec3 dpx = dFdx(envP), dpy = dFdy(envP);
		vec3 R1 = cross(dpy, normal), R2 = cross(normal, dpx);
		float fDet = dot(dpx, R1);
		vec2 dH = vec2(dFdx(envH), dFdy(envH));
		vec3 grad = sign(fDet) * (dH.x * R1 + dH.y * R2);
		normal = normalize(abs(fDet) * normal - grad);
	}
`;
// added as reflected light (not emissive) so the underwater absorption and fog treat it like the sun
const FRAG_WALL = /* glsl */`
#include <lights_fragment_end>
	if (uEnvWall.w > 0.001) {
		// two low lights from opposite sides: whichever way a wall faces, one of them rakes across its gullies
		vec3 wN = inverseTransformDirection(normal, viewMatrix);
		float wSteep = 1.0 - smoothstep(0.6, 0.92, envN.y);
		float k1 = max(dot(wN, uEnvWall.xyz), 0.0);
		float k2 = max(dot(wN, vec3(-uEnvWall.x, uEnvWall.y, -uEnvWall.z)), 0.0);
		reflectedLight.directDiffuse += diffuseColor.rgb * (uEnvWallA * (k1 * k1) + uEnvWallB * (k2 * k2)) * (wSteep * uEnvWall.w);
	}
`;
const FRAG_EMISSIVE = /* glsl */`
#include <emissivemap_fragment>
	if (uEnvA.y > 0.001) {
		// smooth (mip-blurred) field so the seams are clean meandering lines, not hairy noise
		vec3 nV = textureLod(uEnvNoise, mat2(0.97, -0.26, 0.26, 0.97) * e2 * 0.043, 2.0).rgb;
		float vein = (1.0 - smoothstep(0.0, 0.03, abs(nV.g - 0.5))) * smoothstep(0.50, 0.70, nMac.b + (nV.r - 0.5) * 0.6) * envRock;
		float pls = 0.65 + 0.35 * sin(uUwTime * 0.9 + nMac2.r * 25.0);
		vec3 gc = mix(uEnvGlowA, uEnvGlowB, smoothstep(0.35, 0.65, nMac2.g));
		totalEmissiveRadiance += gc * (vein * pls * uEnvA.y * 0.8 * envMid);
		float r1, r2;
		float spk = envScatter(e2, 0.33, 0.3, 0.085, r1) + 0.6 * envScatter(e2 + 31.7, 1.1, 0.2, 0.11, r2);
		float tw = 0.55 + 0.45 * sin(uUwTime * (0.9 + 1.5 * r1) + r1 * 60.0);
		spk *= smoothstep(0.25, 0.6, nMes.r) * envFine;
		totalEmissiveRadiance += mix(uEnvGlowA, uEnvGlowB, step(0.5, r1)) * (spk * uEnvA.y * 1.0 * tw);
	}
`;

// ---------------------------------------------------------------------------------------------------------------
export function createSeabed(ctx, shared) {
  const { THREE, terrain, biome, uw, scene, track } = ctx;
  const P = biome.palette || {};
  const toCols = (arr, fb) => (arr && arr.length ? arr : fb).map(c => new THREE.Color(c));
  const sandCols = toCols(P.sand, ['#d8c9a0']);
  const rockCols = toCols(P.rock, ['#5d6e7e']);
  const coralCols = toCols(P.coral, ['#ff8fb1']);
  const kelpCols = toCols(P.kelp, ['#2ecc71']);
  const metalCols = toCols(P.metal, ['#a8552e']);
  const bid = biome.id;
  const seed = (ctx.trackDef && ctx.trackDef.seed) | 0;
  const b = terrain.bounds;
  const nCx = Math.max(1, Math.ceil((b.maxX - b.minX) / CHUNK)), nCz = Math.max(1, Math.ceil((b.maxZ - b.minZ) / CHUNK));

  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const group = new THREE.Group();
  group.name = 'seabed';
  scene.add(group);

  // ---- material ----------------------------------------------------------------------------------------------
  const noiseTex = shared.noiseTex;
  // anisotropic filtering multiplies the cost of every one of the ~10 noise taps on the (grazing) seabed: 1x LOW, 2x MED, 4x HIGH
  const ANISO = [1, 2, 4];
  const applyAniso = () => { const a = ANISO[quality]; if (noiseTex.anisotropy !== a) { noiseTex.anisotropy = a; noiseTex.needsUpdate = true; } };
  applyAniso();
  const sunLD = uw.state.sunLightDir;
  const hl = Math.hypot(sunLD.x, sunLD.z) || 1;
  const sunXZ = hl < 0.02 ? [0.7, 0.7] : [sunLD.x / hl, sunLD.z / hl];
  const glow = clamp(biome.glow || 0, 0, 1);
  const U = {
    uEnvNoise: { value: noiseTex },
    uEnvA: { value: new THREE.Vector4(1, glow > 0.45 ? glow : 0, clamp((biome.godRays || 0) * 0.55 * (biome.caustics || 0), 0, 0.6), bid === 'shallows' ? 0.9 : bid === 'fleet' ? 0.75 : 0) },
    uEnvRock: { value: rockCols.reduce((c, k) => c.add(k), new THREE.Color(0, 0, 0)).multiplyScalar(1.2 / rockCols.length) },
    uEnvB: { value: new THREE.Vector4(sunXZ[0], sunXZ[1], 0.8, 0.6) },
    uEnvGlowA: { value: new THREE.Color(P.glowA || '#38f2ff') },
    uEnvGlowB: { value: new THREE.Color(P.glowB || '#ff3df0') },
    uEnvWall: { value: new THREE.Vector4(0, 1, 0, 0) },
    uEnvWallA: { value: new THREE.Color(0, 0, 0) },
    uEnvWallB: { value: new THREE.Color(0, 0, 0) },
  };
  const WL = biome.wallLight;
  if (WL && WL.strength > 0) {
    const az = (WL.azimuth || 0) * Math.PI / 180, el = (WL.elevation ?? 25) * Math.PI / 180;
    U.uEnvWall.value.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el), WL.strength);
    U.uEnvWallA.value.set(WL.color || '#ffffff');
    U.uEnvWallB.value.set(WL.color2 || WL.color || '#ffffff');
  }
  // ripple crest direction: perpendicular-ish to the sun azimuth (stable, per biome)
  { const a = (seed % 628) / 100; U.uEnvB.value.z = Math.cos(a); U.uEnvB.value.w = Math.sin(a); }
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0xffffff });
  material.name = 'DeepwakeSeabed';
  material.userData.envUniforms = U;     // test / tuning access
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_DECL)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvEnvSand = aSand; vEnvPos = position; vEnvNrm = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_DECL)
      .replace('#include <color_fragment>', FRAG_ALBEDO)
      .replace('#include <normal_fragment_maps>', FRAG_NORMAL)
      .replace('#include <lights_fragment_end>', FRAG_WALL)
      .replace('#include <emissivemap_fragment>', FRAG_EMISSIVE);
  };
  uw.patchMaterial(material, { caustics: true, absorb: true });

  // ---- shared index buffers per cell-count -------------------------------------------------------------------
  const indexCache = new Map();
  function getIndex(n) {
    let ix = indexCache.get(n);
    if (ix) return ix;
    const w = n + 1, mainV = w * w;
    const arr = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * w + i, bq = (j + 1) * w + i, c = j * w + i + 1, d = (j + 1) * w + i + 1;
      arr.push(a, bq, c, bq, d, c);
    }
    // skirt vertex ids: south(j=0), north(j=n), west(i=0), east(i=n) — each w long, in increasing i / j order
    const S = mainV, N = S + w, Wv = N + w, E = Wv + w;
    for (let k = 0; k < n; k++) {
      // south edge: top ids (k, k+1) ; skirt S+k, S+k+1 ; outward -z
      let a = k, c = k + 1, as = S + k, cs = S + k + 1;
      arr.push(a, c, as, c, cs, as);
      // north edge (j=n): outward +z
      a = n * w + k; c = n * w + k + 1; as = N + k; cs = N + k + 1;
      arr.push(c, a, as, c, as, cs);
      // west edge (i=0): outward -x, increasing j
      a = k * w; c = (k + 1) * w; as = Wv + k; cs = Wv + k + 1;
      arr.push(c, a, as, c, as, cs);
      // east edge (i=n): outward +x
      a = k * w + n; c = (k + 1) * w + n; as = E + k; cs = E + k + 1;
      arr.push(a, c, as, c, cs, as);
    }
    ix = new THREE.BufferAttribute(new Uint16Array(arr), 1);
    indexCache.set(n, ix);
    return ix;
  }

  const warmIndices = () => { for (let l = 0; l < 4; l++) getIndex(CHUNK / LOD_CELL[quality][l]); };
  warmIndices();

  // ---- colour ---------------------------------------------------------------------------------------------------
  const cA = new THREE.Color(), cB = new THREE.Color(), cC = new THREE.Color();
  function surfaceColor(x, z, sand, ny, curv, out) {
    const n1 = fbm(x * 0.011 + 3.3, z * 0.011 - 1.7, seed);
    const n2 = fbm(x * 0.046 - 7.1, z * 0.046 + 2.3, seed + 5);
    const n3 = vnoise(x * 0.16, z * 0.16, seed + 9);
    const slope = 1 - ny;
    const rockSlope = smoothstep(0.07, 0.30, slope);
    const sandM = smoothstep(0.30, 0.68, sand) * (1 - rockSlope);
    palette(sandCols, n1, cA);
    palette(rockCols, n2, cB);
    out.copy(cB).lerp(cA, sandM);
    if (bid === 'shallows') {
      // sea-grass meadows in the sand, rubble of coral colour around the reef rock
      const meadow = smoothstep(0.58, 0.78, n2) * sandM * 0.22;
      palette(kelpCols, n3, cC); out.lerp(cC.multiplyScalar(0.55), meadow);
      const rubble = (1 - sandM) * smoothstep(0.35, 0.7, n3) * 0.36;
      palette(coralCols, n1 * 1.7 % 1, cC); out.lerp(cC.multiplyScalar(0.75), rubble);
      out.multiplyScalar(0.98);
    } else if (bid === 'fleet') {
      // rust staining and verdigris near debris mounds / rock
      const stain = (1 - sandM) * smoothstep(0.5, 0.8, n3 * 0.6 + n1 * 0.4) * 0.34;
      palette(metalCols, n2, cC); out.lerp(cC.multiplyScalar(0.6), stain);
    } else {
      // trench: cold blue-violet cast with brighter pockets of silt
      out.multiplyScalar(0.9 + 0.35 * n3);
    }
    // curvature ambient occlusion: depressions darker, crests lighter
    const ao = clamp(1 - curv * 16, 0.55, 1.22);
    out.multiplyScalar(ao * (0.88 + 0.24 * (0.5 - 0.5 * clamp(slope * 2.5, 0, 1))) * albedoGain);
    return out;
  }

  const albedoGain = bid === 'trench' ? 3.6 : bid === 'fleet' ? 1.5 : 1.1;   // the dark palettes need lifting to stay readable

  // ---- chunk bookkeeping --------------------------------------------------------------------------------------
  const chunks = new Array(nCx * nCz).fill(null);
  const active = [];                 // chunks that currently have a mesh (for idle freeing)
  const jobs = new Map();            // key -> job
  let jobSeq = 0;
  const stat = { chunksVisible: 0, tris: 0, geoBuilt: 0, jobMs: 0 };

  function getChunk(ix, iz) {
    const id = iz * nCx + ix;
    let c = chunks[id];
    if (!c) {
      c = chunks[id] = { id, ix, iz, x0: b.minX + ix * CHUNK, z0: b.minZ + iz * CHUNK, geo: [null, null, null, null], mesh: null, shown: -1, idle: 0, yMid: -60, hasY: false, inList: false };
      c.cx = c.x0 + CHUNK / 2; c.cz = c.z0 + CHUNK / 2;
    }
    return c;
  }

  // Build job (time-sliced): phases 0 heights, 1 sand, 2 finalize
  function makeJob(c, lod) {
    const cell = LOD_CELL[quality][lod], n = CHUNK / cell;
    return { c, lod, cell, n, phase: 0, row: -1, H: new Float32Array((n + 3) * (n + 3)), S: new Float32Array((n + 1) * (n + 1)), q: quality };
  }
  function runJob(job, deadline) {
    const { c, cell, n } = job;
    const w3 = n + 3, w1 = n + 1;
    if (job.phase === 0) {
      for (; job.row <= n + 1; job.row++) {
        const z = c.z0 + job.row * cell, o = (job.row + 1) * w3;
        for (let i = -1; i <= n + 1; i++) job.H[o + i + 1] = terrain.floorY(c.x0 + i * cell, z, cell);
        if (performance.now() > deadline) { job.row++; return false; }
      }
      job.phase = 1; job.row = 0;
    }
    if (job.phase === 1) {
      for (; job.row <= n; job.row++) {
        const z = c.z0 + job.row * cell, o = job.row * w1;
        for (let i = 0; i <= n; i++) job.S[o + i] = terrain.sandAmount(c.x0 + i * cell, z);
        if (performance.now() > deadline) { job.row++; return false; }
      }
      job.phase = 2; job.row = 0; initArrays(job);
    }
    if (job.phase === 2) {
      if (!fillRows(job, deadline)) return false;
      job.phase = 3;
    }
    finalize(job);
    return true;
  }

  const _col = new THREE.Color();
  function initArrays(job) {
    const w1 = job.n + 1, total = w1 * w1 + 4 * w1;
    job.pos = new Float32Array(total * 3); job.nor = new Float32Array(total * 3); job.col = new Float32Array(total * 3); job.sa = new Float32Array(total);
    job.ymin = 1e9; job.ymax = -1e9;
  }
  // vertex attributes row by row (time-sliced)
  function fillRows(job, deadline) {
    const { c, cell, n, H, S, pos, nor, col, sa } = job;
    const w1 = n + 1, w3 = n + 3;
    for (; job.row <= n; job.row++) {
      const j = job.row;
      for (let i = 0; i <= n; i++) {
        const hi = (j + 1) * w3 + i + 1, v = j * w1 + i;
        const h = H[hi];
        const hl = H[hi - 1], hr = H[hi + 1], hd = H[hi - w3], hu = H[hi + w3];
        let nx = (hl - hr) / (2 * cell), nz = (hd - hu) / (2 * cell);
        const il = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
        nx *= il; nz *= il; const ny = il;
        const x = c.x0 + i * cell, z = c.z0 + j * cell;
        const curv = ((hl + hr + hd + hu) * 0.25 - h) / (cell * cell);
        const sand = S[v];
        surfaceColor(x, z, sand, ny, curv, _col);
        const k = v * 3;
        pos[k] = x; pos[k + 1] = h; pos[k + 2] = z;
        nor[k] = nx; nor[k + 1] = ny; nor[k + 2] = nz;
        col[k] = _col.r; col[k + 1] = _col.g; col[k + 2] = _col.b;
        sa[v] = clamp(sand * (1 - smoothstep(0.07, 0.30, 1 - ny) * 0.9), 0, 1);
        if (h < job.ymin) job.ymin = h; if (h > job.ymax) job.ymax = h;
      }
      if (performance.now() > deadline) { job.row++; return false; }
    }
    return true;
  }

  function finalize(job) {
    const { c, lod, cell, n, pos, nor, col, sa } = job;
    const w1 = n + 1, mainV = w1 * w1;
    const skirt = cell * 0.9 + 1.5;
    const ymin = job.ymin, ymax = job.ymax;
    // skirts: copies of the edge vertices pushed down
    const copy = (src, dst) => {
      const s3 = src * 3, d3 = dst * 3;
      pos[d3] = pos[s3]; pos[d3 + 1] = pos[s3 + 1] - skirt; pos[d3 + 2] = pos[s3 + 2];
      nor[d3] = nor[s3]; nor[d3 + 1] = nor[s3 + 1]; nor[d3 + 2] = nor[s3 + 2];
      col[d3] = col[s3]; col[d3 + 1] = col[s3 + 1]; col[d3 + 2] = col[s3 + 2];
      sa[dst] = sa[src];
    };
    for (let k = 0; k <= n; k++) {
      copy(k, mainV + k);                          // south (j=0)
      copy(n * w1 + k, mainV + w1 + k);            // north (j=n)
      copy(k * w1, mainV + 2 * w1 + k);            // west  (i=0)
      copy(k * w1 + n, mainV + 3 * w1 + k);        // east  (i=n)
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aSand', new THREE.BufferAttribute(sa, 1));
    geo.setIndex(getIndex(n));
    const cy = (ymin + ymax) / 2, hy = (ymax - ymin) / 2 + skirt;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(c.cx, cy - skirt * 0.5, c.cz), Math.hypot(CHUNK * 0.7072, hy) + 1);
    geo.userData.tris = n * n * 2 + n * 8;
    c.hasY = true;
    c.yMid = cy;
    if (job.q !== quality) { geo.dispose(); return; }       // quality changed while building: discard
    if (c.geo[lod]) c.geo[lod].dispose();
    c.geo[lod] = geo;
    stat.geoBuilt++;
  }

  // ---- per-frame chunk selection ---------------------------------------------------------------------------------
  function showChunk(c, lod) {
    if (!c.mesh) {
      c.mesh = new THREE.Mesh(c.geo[lod], material);
      c.mesh.matrixAutoUpdate = false;
      c.mesh.name = 'seabed-chunk';
      group.add(c.mesh);
    }
    if (c.shown !== lod) { c.mesh.geometry = c.geo[lod]; c.shown = lod; }
    c.mesh.visible = true;
  }

  function freeChunk(c) {
    for (let l = 0; l < 4; l++) if (c.geo[l]) { c.geo[l].dispose(); c.geo[l] = null; }
    if (c.mesh) { group.remove(c.mesh); c.mesh = null; }
    c.shown = -1; c.idle = 0;
    for (let l = 0; l < 4; l++) jobs.delete(c.id * 4 + l);
  }

  let lastCamX = 1e9, lastCamZ = 1e9;
  function update(dt, camPos) {
    const cutoff = (uw.VIS_DISTANCE || 390) * CUTOFF_K[quality];
    const R = Math.ceil(cutoff / CHUNK) + 1;
    const cix = Math.floor((camPos.x - b.minX) / CHUNK), ciz = Math.floor((camPos.z - b.minZ) / CHUNK);
    const D = LOD_DIST[quality];
    stat.chunksVisible = 0; stat.tris = 0;
    // mark all active chunks as candidates for idling; chunks inside range reset idle below
    for (let a = 0; a < active.length; a++) active[a].seen = false;
    const ix0 = Math.max(0, cix - R), ix1 = Math.min(nCx - 1, cix + R), iz0 = Math.max(0, ciz - R), iz1 = Math.min(nCz - 1, ciz + R);
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      const c = getChunk(ix, iz);
      const dx = Math.max(Math.abs(c.cx - camPos.x) - CHUNK * 0.5, 0), dz = Math.max(Math.abs(c.cz - camPos.z) - CHUNK * 0.5, 0);
      const dy = c.hasY ? camPos.y - c.yMid : 40;
      const dist = Math.hypot(dx, dz, Math.max(Math.abs(dy) - 25, 0));
      if (dist > cutoff) { if (c.mesh) c.mesh.visible = false; continue; }
      c.seen = true;
      if (!c.inList) { c.inList = true; active.push(c); }
      c.idle = 0;
      const target = dist < D[0] ? 0 : dist < D[1] ? 1 : dist < D[2] ? 2 : 3;
      // best available geometry: target, else nearest finer-then-coarser
      let use = -1;
      if (c.geo[target]) use = target;
      else {
        // prefer the finest LOD still coarser than target; else finer ones
        for (let l = target + 1; l < 4 && use < 0; l++) if (c.geo[l]) use = l;
        for (let l = target - 1; l >= 0 && use < 0; l--) if (c.geo[l]) use = l;
      }
      if (use < 0) {
        // no geometry at all yet: build the coarsest immediately (very cheap) so there are never holes
        const jb = makeJob(c, 3); runJob(jb, 1e12); use = c.geo[3] ? 3 : -1;
      }
      if (use !== target && c.geo[target] == null) {
        const key = c.id * 4 + target;
        let jb = jobs.get(key);
        if (!jb) { jb = makeJob(c, target); jb.key = key; jobs.set(key, jb); }
        jb.prio = dist; jb.stamp = jobSeq;
      }
      if (use >= 0) { showChunk(c, use); stat.chunksVisible++; stat.tris += c.geo[use].userData.tris; }
    }
    // idle chunks: free geometry after a while out of range
    for (let a = active.length - 1; a >= 0; a--) {
      const c = active[a];
      if (c.seen) continue;
      if (c.mesh) c.mesh.visible = false;
      c.idle += dt;
      if (c.idle > IDLE_FREE_S) { freeChunk(c); c.inList = false; active.splice(a, 1); }
    }
    // drop stale jobs (not requested this frame), run the best ones within budget
    jobSeq++;
    if (jobs.size) {
      for (const [k, jb] of jobs) if (jb.stamp !== jobSeq - 1 || jb.q !== quality) jobs.delete(k);
      runJobs(BUDGET_MS[quality]);
    }
  }

  function runJobs(budgetMs) {
    const t0 = performance.now(), deadline = t0 + budgetMs;
    while (jobs.size && performance.now() < deadline) {
      let best = null;
      for (const jb of jobs.values()) if (!best || jb.prio < best.prio) best = jb;
      if (!best) break;
      if (runJob(best, deadline)) jobs.delete(best.key);
    }
    stat.jobMs = performance.now() - t0;
  }

  /** synchronous warm-up: select chunks around camPos and finish as many jobs as fit into `ms` */
  function prewarm(camPos, ms = 150) {
    update(0, camPos);
    const t0 = performance.now();
    while (jobs.size && performance.now() - t0 < ms) {
      jobSeq; runJobs(Math.max(4, ms - (performance.now() - t0)));
      // refresh meshes with new geometry
      update(0, camPos);
    }
  }

  function disposeAll() {
    jobs.clear();
    for (const c of active) { freeChunk(c); c.inList = false; }
    active.length = 0;
  }

  return {
    group, material, update, prewarm, stat,
    setQuality(q) {
      const qi = q === 0 || q === 1 || q === 2 ? q : 2;
      if (qi === quality) return;
      disposeAll();
      quality = qi;
      applyAniso();
      warmIndices();
    },
    dispose() {
      disposeAll();
      scene.remove(group);
      material.dispose();
      indexCache.clear();
    },
  };
}
