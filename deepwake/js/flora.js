// flora.js — DEEPWAKE flora: procedural coral, kelp, rocks, arches, wrecks and bio-flora placed along the circuit.
//
//   const flora = createFlora(ctx);       // adds flora.group to ctx.scene
//   flora.update(frame)                   // per render frame: activates/deactivates ~120 m chunks around frame.playerS (wrap-aware)
//   flora.setQuality(q) / flora.dispose() / flora.prewarm(playerS) / flora.ready (Promise) / flora.stats()
//
// Design: every placement is computed once at build (deterministic, quality independent; quality only thins by a per-instance
// rank). Instances are binned into ~120 m chunks along s; a chunk holds one InstancedMesh per geometry variant it uses.
// All geometries/materials are shared across chunks. Materials go through uw.patchMaterial (caustics + absorption, sway, pulse).
// No per-frame matrix work: update() only adds/removes chunk groups and lazily builds a couple of chunks per frame.
//
// Files: flora_geo.js (geometry kit) · flora_parts.js (coral/kelp/rock/glow variants) · flora_wreck.js (ships/debris)
//        · flora_place.js (placement engine + clearance) · flora_compose.js (per-section composition).
import * as THREE from 'three';
import { mulberry32, hashString } from './config.js';
import { makePalette, variantDefs } from './flora_parts.js';
import { makeNoise3 } from './flora_geo.js';
import { generate } from './flora_compose.js';

const CHUNK = 120;
const KEEP = [0.42, 0.7, 0.92];            // instance thinning per quality (rank < KEEP keeps; "major" pieces always stay)
const RANGE = [0.7, 0.85, 1.0];            // visibility range multiplier per quality
const BUILD_PER_FRAME = 1;

// ---------------------------------------------------------------------------------------------------------------
// materials
// ---------------------------------------------------------------------------------------------------------------
function glowPatch(mat, intensity, base = 0) {
  // emission = emissive * vertexColour * instanceColour * max(aGlow, uFloraBase). `base` is a small self-illumination floor that
  // keeps the stylised hues vivid under the depth absorption (corals, kelp); aGlow (per vertex) adds the real bioluminescence.
  // base is a per-material uniform so materials share shader programs.
  mat.emissive = new THREE.Color(1, 1, 1);
  mat.emissiveIntensity = intensity;
  const uni = { value: base };
  mat.userData.floraBase = uni;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFloraBase = uni;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;')
      .replace('#include <color_vertex>', '#include <color_vertex>\n\tvGlow = aGlow;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;\nuniform float uFloraBase;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= mix(1.0, 0.3, clamp(vGlow, 0.0, 1.0));   // glowing parts: little diffuse response (no headlight white-out)')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor * max(vGlow, uFloraBase);');
  };
  mat.customProgramCacheKey = () => 'flora-glow-v3';
}

function makeMaterials(uw, biome, env) {
  const glowGain = 0.34;
  const rimColor = new THREE.Color((biome.water && biome.water.near) || '#36c9d6').lerp(new THREE.Color((biome.palette && biome.palette.glowA) || '#8fefff'), 0.25).multiplyScalar(0.9);
  const spec = {
    rock: { type: 'lambert', e: 1.8, base: 0.03, p: { pulse: 0.3, pulseSpeed: 0.9 } },
    coral: { type: 'phong', e: 1.8, base: 0.14, shin: 26, p: { pulse: 0.3, pulseSpeed: 1.0 } },
    fan: { type: 'lambert', dbl: true, e: 1.8, base: 0.14, p: { sway: 0.22, swayHeight: 2.3, swayFreq: 1.15, swayScale: 0.08, pulse: 0.3 } },
    whip: { type: 'lambert', dbl: true, e: 1.8, base: 0.14, p: { sway: 0.5, swayHeight: 3.8, swayFreq: 0.95, swayScale: 0.07, pulse: 0.3 } },
    anem: { type: 'lambert', dbl: true, e: 2.2, base: 0.14, p: { sway: 0.09, swayHeight: 0.9, swayFreq: 1.7, swayScale: 0.1, pulse: 0.3 } },
    kelpTall: { type: 'lambert', dbl: true, e: 1.8, base: 0.12, p: { sway: 1.8, swayAxis: 'uvy', swayFreq: 0.7, swayScale: 0.04, pulse: 0.3 } },
    kelpShort: { type: 'lambert', dbl: true, e: 1.8, base: 0.12, p: { sway: 0.75, swayAxis: 'uvy', swayFreq: 0.9, swayScale: 0.05, pulse: 0.3 } },
    grass: { type: 'lambert', dbl: true, e: 1.8, base: 0.1, p: { sway: 0.32, swayHeight: 2.0, swayFreq: 1.35, swayScale: 0.09, pulse: 0.3 } },
    metal: { type: 'phong', dbl: true, shin: 18, spec: 0x4a5258, e: 2.0, base: 0.04, rim: 0.4, p: { pulse: 0.35, pulseSpeed: 0.8 } },
    glow: { type: 'lambert', e: 2.2 * glowGain, p: { pulse: 0.5, pulseSpeed: 1.1 } },
    glowSway: { type: 'lambert', e: 2.2 * glowGain, p: { sway: 0.16, swayHeight: 2.7, swayFreq: 1.0, swayScale: 0.08, pulse: 0.5, pulseSpeed: 1.0 } },
    glowTall: { type: 'lambert', dbl: true, e: 2.2 * glowGain, p: { sway: 0.9, swayAxis: 'uvy', swayFreq: 0.8, swayScale: 0.05, pulse: 0.5, pulseSpeed: 0.9 } },
    worm: { type: 'lambert', e: 2.0, p: { sway: 0.08, swayHeight: 1.7, swayFreq: 1.5, swayScale: 0.1, pulse: 0.3 } },
  };
  const out = {};
  for (const k in spec) {
    const sp = spec[k];
    const o = { vertexColors: true, side: sp.dbl ? THREE.DoubleSide : THREE.FrontSide };
    let m;
    if (sp.type === 'phong') { m = new THREE.MeshPhongMaterial({ ...o, shininess: sp.shin || 24, specular: sp.spec ?? 0x303030 }); }
    else m = new THREE.MeshLambertMaterial(o);
    glowPatch(m, sp.e, (sp.base || 0) * (1 - 0.45 * env.dark));
    m.name = 'flora-' + k;
    // fresnel rim keeps silhouettes readable against dense fog in the dark biomes
    uw.patchMaterial(m, { caustics: true, absorb: true, rim: (sp.rim ?? 1) * (0.04 + 0.42 * env.dark), rimColor: rimColor, ...sp.p });
    out[k] = m;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// variant bounds (clearance cells)
// ---------------------------------------------------------------------------------------------------------------
function computeBounds(gb) {
  const p = gb.p, n = p.length / 3;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  if (!(n > 0)) { x0 = y0 = z0 = -0.5; x1 = y1 = z1 = 0.5; }
  const ex = x1 - x0, ey = y1 - y0, ez = z1 - z0, mx = Math.max(ex, ey, ez, 0.01);
  const cs = mx / 4;
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    const key = Math.min(3, Math.floor((x - x0) / cs)) * 10000 + Math.min(3, Math.floor((y - y0) / cs)) * 100 + Math.min(3, Math.floor((z - z0) / cs));
    let c = map.get(key);
    if (!c) { c = [x, y, z, x, y, z]; map.set(key, c); }
    else { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (z < c[2]) c[2] = z; if (x > c[3]) c[3] = x; if (y > c[4]) c[4] = y; if (z > c[5]) c[5] = z; }
  }
  const cells = [];
  for (const c of map.values()) cells.push((c[0] + c[3]) / 2, (c[1] + c[4]) / 2, (c[2] + c[5]) / 2, Math.max(0.05, (c[3] - c[0]) / 2), Math.max(0.05, (c[4] - c[1]) / 2), Math.max(0.05, (c[5] - c[2]) / 2));
  return {
    bound: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.max(0.05, ex / 2), Math.max(0.05, ey / 2), Math.max(0.05, ez / 2)],
    cells: new Float32Array(cells), size: [ex, ey, ez], len: Math.max(ex, ez),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// createFlora
// ---------------------------------------------------------------------------------------------------------------
export function createFlora(ctx) {
  const { scene, track, biome, uw } = ctx;
  const L = track.length;
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const seed = ((ctx.rng ? Math.floor(ctx.rng() * 0x7fffffff) : 0) ^ (((ctx.trackDef && ctx.trackDef.seed) || 7) * 2654435761) ^ hashString('flora')) >>> 0;
  const t0 = performance.now();

  const group = new THREE.Group();
  group.name = 'flora';
  scene.add(group);

  const F = biome.features || {};
  const env = {
    P: makePalette(biome), noise: makeNoise3(seed ^ 0x9e37), biome,
    d: 1,                                       // geometry detail; placements always use the detailed bounds (world is identical at every quality)
    glowK: Math.min(1, Math.max(0, (biome.glow ?? 0.1) * 0.9 + (F.glowflora ?? 0) * 0.15)),
    topAmt: biome.id === 'trench' ? 0.35 : 0.8,
    dark: Math.min(1, Math.max(0, 1 - ((biome.light && biome.light.sunIntensity) || 2) / 2.6)),   // 0 sunlit .. 1 abyss
    wrecks: (F.wrecks ?? 0) > 0.05,
  };
  env.gain = { rock: 1.2 + 1.2 * env.dark, coral: 0.98 + 0.6 * env.dark, kelp: 1.12 + 0.7 * env.dark };
  const mats = makeMaterials(uw, biome, env);

  // ---- variants -----------------------------------------------------------------------------------------------------
  let defs = variantDefs(env);
  const variants = defs.map((d) => ({ key: d.key, mat: d.mat, flat: d.flat, tier: d.tier, like: d.like, col: d.col, sway: d.sway, far: !!d.far, yb: d.yb, yt: d.yt, len: 0, sink: d.sink, def: d }));
  const keyIdx = {};
  variants.forEach((v, i) => { keyIdx[v.key] = i; });
  let geos = new Array(variants.length).fill(null);
  function buildVariants(withBounds) {
    for (let i = 0; i < variants.length; i++) {
      const gb = defs[i].build();
      if (withBounds) {
        const b = computeBounds(gb);
        Object.assign(variants[i], { bound: b.bound, cells: b.cells, size: b.size, len: defs[i].len || b.len, sink: defs[i].sink });
      }
      geos[i] = gb;
    }
  }
  buildVariants(true);

  // ---- placements (deterministic, quality independent) -------------------------------------------------------------
  const P = generate(ctx, env, variants, seed);
  const lists = P.lists;
  if (quality === 0) { env.d = 0; defs = variantDefs(env); buildVariants(false); }   // lighter geometry on phones

  // ---- chunk index ------------------------------------------------------------------------------------------------
  const nChunks = Math.max(1, Math.round(L / CHUNK));
  const chunkLen = L / nChunks;
  const chunkInst = Array.from({ length: nChunks }, () => new Map());   // vi -> [instance index]
  let totalInst = 0;
  for (let vi = 0; vi < lists.length; vi++) {
    const Lv = lists[vi];
    for (let k = 0; k < Lv.s.length; k++) {
      const c = Math.min(nChunks - 1, Math.floor(Lv.s[k] / chunkLen));
      let a = chunkInst[c].get(vi);
      if (!a) { a = []; chunkInst[c].set(vi, a); }
      a.push(k); totalInst++;
    }
  }

  // ---- geometry cache (built lazily from the GBs) -----------------------------------------------------------------
  const geoCache = new Map();
  function geoOf(vi) {
    let g = geoCache.get(vi);
    if (!g) { g = geos[vi].geo({ flat: variants[vi].flat }); geoCache.set(vi, g); }
    return g;
  }
  /** variant actually drawn for vi at the current quality (tier fallback chain) */
  function effective(vi) {
    let v = vi, guard = 0;
    while (variants[v].tier > quality && guard++ < 6) {
      const nx = keyIdx[variants[v].like];
      if (nx === undefined || nx === v) break;
      v = nx;
    }
    return v;
  }

  // ---- chunk meshes -------------------------------------------------------------------------------------------------
  const chunks = Array.from({ length: nChunks }, (_, c) => ({ c, s0: c * chunkLen, s1: (c + 1) * chunkLen, grp: null, active: false, built: -1, tris: 0, calls: 0 }));
  const mc = { instances: 0, drawn: 0 };
  function buildChunk(ch, lod) {
    disposeChunk(ch);
    const grp = new THREE.Group();
    grp.name = 'flora-chunk-' + ch.c;
    grp.matrixAutoUpdate = false;
    const byVar = new Map();
    for (const [vi, ks] of chunkInst[ch.c]) {
      const Lv = lists[vi], ve = effective(vi);
      let arr = byVar.get(ve);
      const farOk = variants[vi].far;
      for (const k of ks) {
        if (!(Lv.mj[k] || Lv.r[k] < KEEP[quality])) continue;
        if (lod === 1 && !(Lv.mj[k] ? farOk || Lv.r[k] < 0.25 : farOk && Lv.r[k] < KEEP[quality] * 0.75)) continue;
        if (!arr) { arr = []; byVar.set(ve, arr); }
        arr.push(vi, k);
      }
    }
    let tris = 0, calls = 0, inst = 0;
    for (const [ve, arr] of byVar) {
      const n = arr.length / 2;
      const geo = geoOf(ve);
      const mesh = new THREE.InstancedMesh(geo, mats[variants[ve].mat], n);
      mesh.name = 'flora-' + variants[ve].key;
      const ma = mesh.instanceMatrix.array, ca = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const Lv = lists[arr[i * 2]], k = arr[i * 2 + 1];
        for (let j = 0; j < 16; j++) ma[i * 16 + j] = Lv.m[k * 16 + j];
        ca[i * 3] = Lv.c[k * 3]; ca[i * 3 + 1] = Lv.c[k * 3 + 1]; ca[i * 3 + 2] = Lv.c[k * 3 + 2];
      }
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(ca, 3);
      mesh.instanceColor.setUsage(THREE.StaticDrawUsage);
      mesh.count = n;
      mesh.matrixAutoUpdate = false;
      mesh.computeBoundingSphere();
      if (mesh.boundingSphere) mesh.boundingSphere.radius += 2.5 + variants[ve].sway * 1.5;
      grp.add(mesh);
      calls++; inst += n;
      tris += n * ((geo.index ? geo.index.count : geo.attributes.position.count) / 3);
    }
    ch.grp = grp; ch.built = quality * 2 + lod; ch.tris = tris; ch.calls = calls; ch.inst = inst;
    return grp;
  }
  function disposeChunk(ch) {
    if (!ch.grp) return;
    if (ch.active) { group.remove(ch.grp); ch.active = false; }
    ch.grp.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    ch.grp = null; ch.built = -1; ch.tris = 0; ch.calls = 0; ch.inst = 0;
  }

  // ---- culling ------------------------------------------------------------------------------------------------------
  const wrapDelta = (d) => d - L * Math.floor(d / L + 0.5);
  let lastS = 0;
  function range() {
    const vis = Math.min(Number.isFinite(uw.VIS_DISTANCE) ? uw.VIS_DISTANCE : 390, 430);
    return { ahead: vis * RANGE[quality], behind: Math.max(70, vis * 0.28 * RANGE[quality]), near: vis * 0.4 * RANGE[quality] };
  }
  // reduce-motion: calm the vertex sway (settings object may change at runtime)
  const swayBase = [];
  for (const k in mats) { const u = uw.getMaterialUniforms && uw.getMaterialUniforms(mats[k]); if (u && u.uUwSway && u.uUwSway.value.x > 0) swayBase.push([u.uUwSway.value, u.uUwSway.value.x]); }
  let rmState = false;
  function applyMotion() {
    const rm = !!(ctx.settings && ctx.settings.reduceMotion);
    if (rm === rmState) return;
    rmState = rm;
    for (const [v, x] of swayBase) v.x = x * (rm ? 0.3 : 1);
  }
  function update(frame) {
    if (!frame) return;
    applyMotion();
    const ps = Number.isFinite(frame.playerS) ? frame.playerS : lastS;
    lastS = ps;
    const s = track.wrap(ps);
    const { ahead, behind, near } = range();
    let budget = BUILD_PER_FRAME;
    for (let c = 0; c < nChunks; c++) {
      const ch = chunks[c];
      const mid = (ch.s0 + ch.s1) * 0.5, half = (ch.s1 - ch.s0) * 0.5 + 30;
      const d = wrapDelta(mid - s);
      const want = d - half < ahead && d + half > -behind;
      if (want) {
        const lod = d - (half - 30) < near ? 0 : 1, key = quality * 2 + lod;
        if (ch.built !== key) {
          // a chunk with nothing to show is built immediately (never leave a hole); LOD swaps of an existing chunk are budgeted
          if (!ch.grp || budget > 0) { buildChunk(ch, lod); budget--; }
        }
        ch.firstSeen = true;
        if (ch.grp && !ch.active) { group.add(ch.grp); ch.active = true; }
      } else if (ch.active) {
        group.remove(ch.grp); ch.active = false;
      }
    }
  }
  function prewarm(playerS = 0) {
    const t = performance.now();
    const s = track.wrap(playerS);
    const { ahead, behind, near } = range();
    let n = 0;
    for (let c = 0; c < nChunks; c++) {
      const ch = chunks[c], mid = (ch.s0 + ch.s1) * 0.5, half = (ch.s1 - ch.s0) * 0.5 + 30, d = wrapDelta(mid - s);
      const lod = d - (half - 30) < near ? 0 : 1;
      if (d - half < ahead && d + half > -behind && ch.built !== quality * 2 + lod) { buildChunk(ch, lod); n++; }
    }
    return { chunks: n, ms: performance.now() - t };
  }

  function setQuality(q) {
    q = q === 0 || q === 1 || q === 2 ? q : 2;
    if (q === quality) return;
    const detailChange = (q >= 1 ? 1 : 0) !== env.d;
    quality = q;
    for (const ch of chunks) disposeChunk(ch);
    if (detailChange) {
      env.d = q >= 1 ? 1 : 0;
      for (const g of geoCache.values()) g.dispose();
      geoCache.clear();
      defs = variantDefs(env);
      buildVariants(false);      // same variant order/keys; placements and bounds stay valid
    }
    prewarm(lastS);              // quality changes are rare: rebuild what is visible right now so nothing blinks out
  }

  function dispose() {
    for (const ch of chunks) disposeChunk(ch);
    for (const g of geoCache.values()) g.dispose();
    geoCache.clear();
    for (const k in mats) mats[k].dispose();
    scene.remove(group);
  }

  /** optional: compile the flora shader programs now (call once during loading, with the real renderer/camera) */
  function warmup(renderer = ctx.renderer, camera = ctx.camera) {
    if (!renderer || !renderer.compile) return false;
    try {
      const g = new THREE.Group();
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
      geo.setAttribute('aGlow', new THREE.Float32BufferAttribute([0, 0, 0], 1));
      const seen = new Set();
      for (const k in mats) {
        const m = new THREE.InstancedMesh(geo, mats[k], 1);
        m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1]), 3);
        m.frustumCulled = false; g.add(m); seen.add(k);
      }
      scene.add(g);
      renderer.compile(scene, camera);
      scene.remove(g);
      geo.dispose();
      for (const m of g.children) m.dispose();
      return true;
    } catch (e) { return false; }
  }

  function stats() {
    let calls = 0, tris = 0, inst = 0, active = 0;
    for (const ch of chunks) if (ch.active) { calls += ch.calls; tris += ch.tris; inst += ch.inst; active++; }
    return { activeChunks: active, calls, tris, instances: inst, totalInstances: totalInst, quality, buildMs: buildMs, variants: variants.length, rejected: P.rejected, shrunk: P.shrunk };
  }
  const buildMs = performance.now() - t0;

  const handle = {
    group, update, setQuality, dispose, prewarm, warmup, stats,
    ready: Promise.resolve(),
    // debugging / verification hooks (used by dev tools)
    debug: { variants, lists, placer: P, chunks, mats, env, geos, chunkLen },
  };
  return handle;
}
