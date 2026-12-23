// fauna.js — DEEPWAKE living wildlife: fish schools (scatter + regroup), bait balls, jellyfish, rays, turtles, sharks,
// whales, anglerfish, squid and glowing plankton. Entry: createFauna(ctx) -> handle (see SPEC 4.7 + extras below).
//
// Everything animates in vertex shaders (fauna_shader.js); the CPU only toggles group visibility by distance along the track
// (wrap-around aware) and writes a few scatter-burst uniforms when something fast passes close to a school.
//
// Extras on the handle (not required by SPEC):
//   setDisturbers(list)   optional: array of {s,u,v,speed} (e.g. race.racers) that also scatter schools; the player is automatic
//   debugList()           [{kind,s,u,v,pos:Vector3,count,visible,lat,ext}] for tests;  stats() -> counters
import { clamp, mulberry32 } from './config.js';
import { TrackFrame } from './track.js';
import * as geo from './fauna_geo.js';
import * as sh from './fauna_shader.js';
import { getFloraPlan } from './flora_plan.js';
import { getOccupancy } from './flora_occ.js';

const KINDS = ['fish', 'jelly', 'ray', 'turtle', 'shark', 'whale', 'angler', 'squid'];
// how well each species suits each course section type (rejection-sampling weights 0..1)
const SUIT = {
  fish:   { reef: 1, open: 0.9, forest: 0.8, arch: 0.7, canyon: 0.55, wreck: 0.8, skim: 0.35, vents: 0.3, cavern: 0.3 },
  jelly:  { open: 0.8, wreck: 1, cavern: 1, vents: 0.7, canyon: 0.7, arch: 0.7, reef: 0.5, forest: 0.5, skim: 0.2 },
  ray:    { open: 1, reef: 0.8, arch: 0.6, canyon: 0.4, forest: 0.5, wreck: 0.6, vents: 0.4, cavern: 0.15, skim: 0.1 },
  turtle: { reef: 1, forest: 0.9, open: 0.5, arch: 0.6, canyon: 0.2, skim: 0.5, wreck: 0.3, vents: 0, cavern: 0 },
  shark:  { wreck: 1, open: 0.9, arch: 0.6, canyon: 0.5, reef: 0.4, forest: 0.3, vents: 0.5, cavern: 0.15, skim: 0.2 },
  whale:  { open: 1, reef: 0.5, wreck: 0.4, forest: 0.3, arch: 0.3, canyon: 0.2, vents: 0.5, cavern: 0.1, skim: 0.1 },
  angler: { vents: 1, cavern: 1, canyon: 0.8, open: 0.35, arch: 0.5, wreck: 0.4, reef: 0.1, forest: 0.1, skim: 0.2 },
  squid:  { vents: 0.8, cavern: 0.7, open: 0.8, canyon: 0.6, wreck: 0.6, arch: 0.5, reef: 0.4, forest: 0.3, skim: 0.2 },
};
// view-range multiplier of VIS_DISTANCE per kind, and instance-count scale per quality tier
const RANGE = { fish: 0.8, jelly: 1.0, ray: 1.0, turtle: 0.55, shark: 1.0, whale: 1.15, angler: 0.9, squid: 0.8 };
const QF = { fish: [0.35, 0.65, 1], jelly: [0.5, 0.75, 1], squid: [0.5, 0.75, 1], ray: [0.5, 0.75, 1], shark: [0.5, 0.75, 1], turtle: [0.5, 0.75, 1], whale: [1, 1, 1], angler: [1, 1, 1] };
const BEHIND = 70;
const KIND_LIFT = { ray: 0.2, turtle: 0.25, shark: 0.18, whale: 0.16, angler: 0.3, squid: 0.35 };

export function createFauna(ctx) {
  const { THREE, scene, track, biome, terrain, uw } = ctx;
  const rng = ctx.rng || mulberry32((ctx.trackDef && ctx.trackDef.seed) || 1);
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const L = track.length;
  const FAUNA = biome.fauna || {};
  const P = biome.palette || {};

  const root = new THREE.Group();
  root.name = 'fauna';
  scene.add(root);

  // ---- track frame table (pos/right/up) shared by every creature shader --------------------------------------
  const FN = Math.max(64, Math.ceil(L / 4)), FDS = L / FN;
  const frameData = new Float32Array(FN * 3 * 4);
  {
    const f = new TrackFrame();
    for (let i = 0; i < FN; i++) {
      track.frameAt(i * FDS, f);
      frameData.set([f.pos.x, f.pos.y, f.pos.z, 1], i * 4);
      frameData.set([f.right.x, f.right.y, f.right.z, 0], (FN + i) * 4);
      frameData.set([f.up.x, f.up.y, f.up.z, 0], (2 * FN + i) * 4);
    }
  }
  const frameTex = new THREE.DataTexture(frameData, FN, 3, THREE.RGBAFormat, THREE.FloatType);
  frameTex.minFilter = frameTex.magFilter = THREE.NearestFilter;
  frameTex.generateMipmaps = false; frameTex.wrapS = frameTex.wrapT = THREE.ClampToEdgeWrapping;
  frameTex.needsUpdate = true;
  const shared = {
    frames: { value: frameTex },
    trk: { value: new THREE.Vector4(L, FN, FDS, 0) },
    time: { value: 0 },
    rm: { value: 0 },
  };

  // ---- helpers -----------------------------------------------------------------------------------------------------
  const wrapDelta = (d) => d - L * Math.floor(d / L + 0.5);
  const R = (a, b) => a + (b - a) * rng();
  const pickRng = (arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];
  const _wp = new THREE.Vector3();
  const colorOf = (hex, boost = 1) => { const c = new THREE.Color(hex); return [Math.min(c.r * boost, 4), Math.min(c.g * boost, 4), Math.min(c.b * boost, 4)]; };
  const maxRadius = (s0, ext) => { let m = 0; for (let d = -ext; d <= ext + 1e-3; d += 8) m = Math.max(m, track.radiusAt(s0 + d)); return m; };
  const rectRho = (u0, hu, v0, hvLo, hvHi) => {
    const cu = Math.min(Math.max(0, u0 - hu), u0 + hu), cv = Math.min(Math.max(0, v0 - hvLo), v0 + hvHi);
    return Math.hypot(cu, cv);
  };
  /** floor clearance (m) of a track-space box around (s0,u0,v0): min over samples of (y_bottom - floorY) */
  function floorClearance(s0, ext, u0, hu, v0, hvLo) {
    let worst = 1e9;
    for (let k = -2; k <= 2; k++) {
      const s = s0 + (k / 2) * ext;
      for (const du of [-hu, 0, hu]) {
        track.worldPos(s, u0 + du, v0 - hvLo, _wp);
        worst = Math.min(worst, _wp.y - terrain.floorY(_wp.x, _wp.z));
      }
    }
    return worst;
  }
  function surfaceClearance(s0, ext, u0, hu, v0, hvHi) {
    let worst = 1e9;
    for (let k = -2; k <= 2; k++) for (const du of [-hu, 0, hu]) { track.worldPos(s0 + (k / 2) * ext, u0 + du, v0 + hvHi, _wp); worst = Math.min(worst, -_wp.y); }
    return worst;
  }

  /** pick n anchors along the lap: rejection sampling by section suitability with minimum spacing */
  function chooseS(n, kind, minSep, avoid = []) {
    const out = [];
    const suit = SUIT[kind];
    let tries = 0;
    const ok = (s, sep) => !out.some((o) => Math.abs(wrapDelta(s - o)) < sep) && !avoid.some((o) => Math.abs(wrapDelta(s - o)) < sep * 0.5);
    while (out.length < n && tries < 400 * Math.max(1, n)) {
      tries++;
      const s = rng() * L;
      const type = track.sectionAt(s).type;
      if (rng() > (suit[type] !== undefined ? suit[type] : 0.5)) continue;
      if (!ok(s, minSep * (tries > 300 * n ? 0.5 : 1))) continue;
      out.push(s);
    }
    while (out.length < n) { const s = rng() * L; if (ok(s, minSep * 0.3) || out.length > n * 3) out.push(s); }
    return out;
  }

  // ---- flora avoidance ------------------------------------------------------------------------------------------------
  // The flora placement plan is a pure function of the track (flora_plan.js, memoised), so wildlife can be laid out around it whatever
  // the creation order is. Animals are tested as spheres swept along their analytic (s,u,v) paths.
  let occ = null;
  try { if (ctx.terrain && ctx.trackDef) occ = getOccupancy(getFloraPlan(ctx)); } catch (e) { occ = null; }
  const _sw = new THREE.Vector3();
  const BODY_R = { jelly: 1.2, ray: 1.1, turtle: 0.95, shark: 0.65, whale: 0.55, angler: 0.95, squid: 0.8 };
  /**
   * Number of swept samples at which any body touches flora (stops counting at `bail`).
   * p = analytic path {As,Au,Av,w,p1,p2,p3,ratio}; bodies = [{ds,du,dv,r}] offsets (track space) + sphere radius; margin = extra clearance (m).
   */
  function sweepBlocked(s0, u0, v0, p, bodies, margin, bail) {
    if (!occ) return 0;
    const rMax = bodies.reduce((m, b) => Math.max(m, b.r), 0.5);
    const len = 2 * Math.PI * Math.sqrt((p.As * p.As + p.Au * p.Au) * 0.5) + 4 * p.Av;
    const step = Math.max(2.5, rMax * 0.8);
    const K = Math.abs(p.ratio - 1) < 0.01 ? 2 : 5;                 // revolutions swept (incommensurate axes need several to fill the box)
    const N = Math.min(420, Math.max(120, Math.ceil(len * K / step)));
    const period = 2 * Math.PI / Math.max(1e-3, Math.abs(p.w));
    let hits = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = pass === 0 ? 0 : 1; i < N; i += pass === 0 ? 4 : 1) {
        if (pass === 1 && i % 4 === 0) continue;
        const t = (i / N) * period * K;
        const cx = p.As * Math.sin(p.w * t + p.p1), cy = p.Au * Math.sin(p.w * p.ratio * t + p.p2), cz = p.Av * Math.sin(p.w * 1.3 * t + p.p3);
        for (let b = 0; b < bodies.length; b++) {
          const o = bodies[b];
          track.worldPos(s0 + cx + o.ds, u0 + cy + o.du, v0 + cz + o.dv, _sw);
          if (occ.penetration(_sw.x, _sw.y, _sw.z, o.r + margin) > 0) { if (++hits >= bail) return hits; break; }
        }
      }
    }
    return hits;
  }
  /** bodies for an instance list: up to `maxN` instances (largest offsets first), each possibly with a second sphere (tentacles) */
  function bodiesFor(kind, inst, n, maxN = 5) {
    const idx = [];
    for (let k = 0; k < n; k++) idx.push(k);
    idx.sort((a, b) => Math.hypot(inst.i1[b * 4], inst.i1[b * 4 + 1], inst.i1[b * 4 + 2]) - Math.hypot(inst.i1[a * 4], inst.i1[a * 4 + 1], inst.i1[a * 4 + 2]));
    const out = [];
    for (const k of idx.slice(0, maxN)) {
      const sc = inst.i0[k * 4 + 3], ds = inst.i1[k * 4], du = inst.i1[k * 4 + 1], dv = inst.i1[k * 4 + 2];
      out.push({ ds, du, dv, r: (BODY_R[kind] || 1) * sc });
      if (kind === 'jelly') out.push({ ds, du, dv: dv - 1.7 * sc, r: 1.1 * sc });      // trailing tentacles
    }
    return out;
  }

  // ---- palettes ----------------------------------------------------------------------------------------------------
  const pal = (() => {
    const id = biome.id;
    const coral = (P.coral || []).slice();
    const flash = id === 'shallows' ? ['#ffd23f', '#ff9a3c', '#ff5d8f', '#ffe66d', '#ff7a59', '#7cf5ff', coral[0] || '#ff6f91'] :
      id === 'fleet' ? [P.accent || '#ffb347', P.glowA || '#5fe0ff', ...(P.metal || []).slice(2, 4), '#e8f6ff'] :
      [P.glowA || '#22f0ff', P.glowB || '#ff3df0', '#7a5cff', P.accent || '#ff8a3d'];
    const jelly = id === 'shallows' ? ['#ffc2ea', '#fff0b8', '#bfe9ff'] : id === 'fleet' ? [P.glowA || '#5fe0ff', P.glowB || '#c06bff', P.accent || '#ffb347', '#9cffd8'] : [P.glowA || '#22f0ff', P.glowB || '#ff3df0', '#7a5cff', P.accent || '#ff8a3d'];
    return { flash, jelly };
  })();
  const glowBiome = clamp(biome.glow !== undefined ? biome.glow : 0.2, 0, 1);

  // ---- geometry cache ----------------------------------------------------------------------------------------------
  const geoCache = {};
  const getGeo = (key) => {
    if (geoCache[key]) return geoCache[key];
    let g;
    switch (key) {
      case 'fish0': g = geo.fishGeometry(0); break;
      case 'fish1': g = geo.fishGeometry(1); break;
      case 'jelly0': g = geo.jellyGeometry(0); break;
      case 'jelly1': g = geo.jellyGeometry(1); break;
      case 'ray0': g = geo.rayGeometry(0); break;
      case 'ray1': g = geo.rayGeometry(1); break;
      case 'turtle': g = geo.turtleGeometry(); break;
      case 'shark': g = geo.sharkGeometry(); break;
      case 'whale': g = geo.whaleGeometry(); break;
      case 'angler': g = geo.anglerGeometry(); break;
      case 'squid': g = geo.squidGeometry(); break;
      case 'quad': g = geo.quadGeometry(); break;
      default: throw new Error('fauna: unknown geometry ' + key);
    }
    geoCache[key] = g;
    return g;
  };

  // ---- groups ------------------------------------------------------------------------------------------------------
  const groups = [];
  const allMaterials = [];
  const allGeoms = [];

  /**
   * spec: { kind, geo, matKind|'jelly', s0,u0,v0, path:{As,Au,Av,w,p1,p2,p3,ratio}, n, inst:{i0,i1,tint}, p2:[spread,ball,burstR,0],
   *         p3:[spin,emitGain,baseGlow,0], ext, lat, burst, radius, minQ, jellyGain, lure:{...} }
   */
  function addGroup(spec) {
    const g = { ...spec, id: groups.length, visible: false, lastBurst: -99, slot: 0, meshes: [], mats: [], uni: [] };
    const base = getGeo(spec.geo);
    const buildMesh = (geometry, material, order = 0) => {
      const ig = new THREE.InstancedBufferGeometry();
      for (const name in geometry.attributes) ig.setAttribute(name, geometry.attributes[name]);
      if (geometry.index) ig.setIndex(geometry.index);
      ig.setAttribute('aI0', new THREE.InstancedBufferAttribute(spec.inst.i0, 4));
      ig.setAttribute('aI1', new THREE.InstancedBufferAttribute(spec.inst.i1, 4));
      ig.setAttribute('aTint', new THREE.InstancedBufferAttribute(spec.inst.tint, 3));
      ig.instanceCount = spec.n;
      ig.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
      const mesh = new THREE.Mesh(ig, material);
      mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.visible = false; mesh.renderOrder = order;
      mesh.name = 'fauna-' + spec.kind + '-' + g.id;
      root.add(mesh);
      g.meshes.push(mesh); g.mats.push(material); g.uni.push(material.userData.dw); allMaterials.push(material); allGeoms.push(ig);
      return mesh;
    };
    let mat;
    if (spec.kind === 'jelly') mat = sh.createJellyMaterial(shared, spec.jellyGain || 1);
    else mat = sh.createLitMaterial(uw, spec.matKind, shared, { caustics: spec.caustics });
    buildMesh(base, mat, spec.kind === 'jelly' ? 5 : 0);
    if (spec.lure) {
      const lm = sh.createLureMaterial(shared, spec.lure.a, spec.lure.b, spec.lure.size);
      buildMesh(getGeo('quad'), lm, 6);
    }
    for (let ui = 0; ui < g.uni.length; ui++) {
      const U = g.uni[ui], p = spec.path;
      U.uDwG0.value.set(spec.s0, spec.u0, spec.v0, 0);
      U.uDwP0.value.set(p.As, p.Au, p.Av, p.w);
      U.uDwP1.value.set(p.p1, p.p2, p.p3, p.ratio);
      U.uDwP2.value.set(spec.p2[0], spec.p2[1], spec.p2[2], spec.p2[3] || 0);
      if (ui === 0) { const q3 = spec.p3 || [0, 1, KIND_LIFT[spec.kind] || 0.12, 0]; U.uDwP3.value.set(q3[0], q3[1], q3[2], q3[3] || 0); }
    }
    g.fullN = spec.n;
    groups.push(g);
    return g;
  }

  /** build instance attribute arrays */
  function makeInst(n, fn) {
    const i0 = new Float32Array(n * 4), i1 = new Float32Array(n * 4), tint = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = fn(i);
      i0.set(o.i0, i * 4); i1.set(o.i1, i * 4); tint.set(o.tint, i * 3);
    }
    return { i0, i1, tint };
  }
  const randDirInEllipsoid = (rx, ry, rz, shell = 0) => {
    let x, y, z, l2;
    do { x = rng() * 2 - 1; y = rng() * 2 - 1; z = rng() * 2 - 1; l2 = x * x + y * y + z * z; } while (l2 > 1 || l2 < 1e-4);
    if (shell > 0) { const l = Math.sqrt(l2); const k = (1 - shell + shell * 1) / l * (1 - shell * 0.35 * rng()); x *= k; y *= k; z *= k; }
    return [x * rx, y * ry, z * rz];
  };
  const randDirOnSphere = () => { let x, y, z, l2; do { x = rng() * 2 - 1; y = rng() * 2 - 1; z = rng() * 2 - 1; l2 = x * x + y * y + z * z; } while (l2 > 1 || l2 < 1e-3); const l = Math.sqrt(l2); return [x / l, y / l, z / l]; };

  // =============================================================================================================
  // placement: FISH SCHOOLS
  // =============================================================================================================
  function buildFish() {
    const n = FAUNA.fishSchools | 0;
    if (n <= 0) return;
    const nBall = n >= 7 ? 2 : n >= 3 ? 1 : 0;
    const sList = chooseS(n, 'fish', L / (n * 1.9));
    // guarantee a school in view from the start grid (countdown / attract screen)
    sList[0] = (150 + R(0, 50)) % L;
    // the guaranteed start-line school (index 0) is a streaming one; the bait balls take the last slots
    const types = [];
    for (let i = 0; i < n; i++) types.push(i >= n - nBall ? 'ball' : (i > 0 && rng() < 0.3 ? 'cross' : 'stream'));
    const dens = biome.id === 'shallows' ? 1 : biome.id === 'fleet' ? 0.85 : 0.75;
    let ballSeen = false;
    for (let i = 0; i < n; i++) {
      const type = types[i];
      let s0 = sList[i];
      const Rm = maxRadius(s0, 110);
      const Rl = track.radiusAt(s0);
      let count, spread, path, u0, v0, ballR = 0, spin = 0;
      const w = type === 'ball' ? R(0.2, 0.3) : type === 'cross' ? R(0.4, 0.6) : R(0.085, 0.14);
      const ph = R(0, 6.28);
      if (type === 'ball') {
        ballR = R(4.5, 7.5); count = Math.round(R(260, 400) * dens); spread = ballR; spin = R(0.9, 1.5) * (rng() < 0.5 ? -1 : 1);
        const side = rng() < 0.5 ? -1 : 1, ang = side > 0 ? R(-0.3, 0.9) : R(Math.PI - 0.9, Math.PI + 0.3);
        const rho = Math.max(1.0 * Rm + ballR + 10, 1.15 * Rm + 12);
        u0 = Math.cos(ang) * rho; v0 = Math.sin(ang) * rho * 0.6;
        path = { As: R(10, 22), Au: R(4, 9), Av: R(2, 5), w, p1: ph, p2: R(0, 6.28), p3: R(0, 6.28), ratio: 2 };
      } else if (type === 'cross') {
        count = Math.round(R(70, 130) * dens); spread = R(2.5, 4);
        u0 = R(-0.15, 0.15) * Rl; v0 = R(-0.2, 0.25) * Rl;
        path = { As: R(25, 45), Au: R(1.3, 1.6) * Rm, Av: R(0.15, 0.3) * Rl, w, p1: ph, p2: ph + 1.4, p3: R(0, 6.28), ratio: 1 };
      } else {
        count = Math.round(R(90, 180) * dens); spread = R(3, 5.2);
        const beside = rng() < 0.4;
        if (beside) { u0 = (rng() < 0.5 ? -1 : 1) * R(1.0, 1.5) * Rl; v0 = R(-0.4, 0.4) * Rl; path = { As: R(60, 110), Au: R(0.2, 0.4) * Rl, Av: R(0.15, 0.35) * Rl, w, p1: ph, p2: R(0, 6.28), p3: R(0, 6.28), ratio: 2 }; }
        else { u0 = R(-0.25, 0.25) * Rl; v0 = R(-0.25, 0.25) * Rl; path = { As: R(60, 110), Au: R(0.45, 0.8) * Rl, Av: R(0.15, 0.3) * Rl, w, p1: ph, p2: R(0, 6.28), p3: R(0, 6.28), ratio: 2 }; }
      }
      // keep clear of the seabed & surface: raise the centre when the floor is high
      const hv = (type === 'ball' ? ballR : spread * 0.8) + path.Av;
      const ext = path.As + spread + 8;
      const lift = (sx, pth, ux, vx) => {
        let guard = 0;
        while (guard++ < 24) {
          const fc = floorClearance(sx, ext, ux, Math.abs(pth.Au) + spread, vx, hv);
          const sc = surfaceClearance(sx, ext, ux, Math.abs(pth.Au) + spread, vx, hv);
          if (fc >= 2.5 && sc >= 3) break;
          if (fc < 2.5) vx += Math.min(4, 2.5 - fc + 0.5); else vx -= 2;
        }
        return vx;
      };
      v0 = lift(s0, path, u0, v0);
      // flora avoidance: the school's swept cloud must not pass through rock towers / hulls / coral. Try nearby anchors, keep the least blocked.
      if (occ) {
        const bodies = [{ ds: 0, du: 0, dv: 0, r: (type === 'ball' ? ballR * 1.0 : spread * 1.15) + 0.6 }];
        let best = { s0, u0, v0, path, n: sweepBlocked(s0, u0, v0, path, bodies, 0.3, 60) };
        for (let c = 0; c < 72 && best.n > 0; c++) {
          const sJ = (i === 0 ? 25 : c < 36 ? 80 : 170) * (c < 12 ? 0.4 : 1);
          const s1 = s0 + R(-sJ, sJ);
          let u1, v1, pth = path;
          if (type === 'ball') {
            const sd = rng() < 0.5 ? -1 : 1, a2 = sd > 0 ? R(-0.3, 0.9) : R(Math.PI - 0.9, Math.PI + 0.3);
            const rho2 = Math.max(1.0 * Rm + ballR + 10, 1.15 * Rm + 12) + R(0, 30);
            u1 = Math.cos(a2) * rho2; v1 = Math.sin(a2) * rho2 * 0.6;
          } else {
            u1 = u0 * R(0.5, 1.6) + R(-0.2, 0.2) * Rl; v1 = v0 + R(-0.25, 0.25) * Rl;
            if (type === 'cross') pth = { ...path, Au: path.Au * R(c < 36 ? 0.72 : 0.5, 1.0), As: path.As * (c < 36 ? 1 : R(0.55, 1)) };
            else if (c >= 36) pth = { ...path, Au: path.Au * R(0.6, 1), As: path.As * R(0.6, 1) };
          }
          v1 = lift(s1, pth, u1, v1);
          const n1 = sweepBlocked(s1, u1, v1, pth, bodies, 0.3, best.n);
          if (n1 < best.n) best = { s0: s1, u0: u1, v0: v1, path: pth, n: n1 };
        }
        s0 = best.s0; u0 = best.u0; v0 = best.v0; path = best.path;
      }
      const useVariant = type === 'ball' ? 1 : (biome.id === 'shallows' ? (rng() < 0.55 ? 0 : 1) : 1);
      const base = useVariant === 0 ? R(0.6, 0.85) : R(0.56, 0.8);
      // 2 colours per school + a few outliers
      const c1 = pickRng(pal.flash), c2 = pickRng(pal.flash);
      const col1 = colorOf(c1, 1.15), col2 = colorOf(c2, 1.15);
      const silver = type === 'ball' || rng() < (biome.id === 'shallows' ? 0.25 : biome.id === 'fleet' ? 0.15 : 0);
      const lagMax = type === 'cross' ? 1.4 : (type === 'ball' ? 0.0 : 2.2);
      const inst = makeInst(count, () => {
        const mixc = rng();
        const c = mixc < 0.65 ? col1 : col2;
        const k = 0.8 + 0.4 * rng();
        let off;
        if (type === 'ball') { const d = randDirOnSphere(); const r = ballR * (0.55 + 0.45 * Math.cbrt(rng())); off = [d[0] * r * 1.08, d[1] * r * 0.92, d[2] * r]; }
        else off = randDirInEllipsoid(spread * 1.25, spread * 0.7, spread);
        return {
          i0: [R(0, 6.28), R(0, lagMax), rng(), base * (0.8 + 0.4 * rng())],
          i1: [off[0], off[1], off[2], rng()],
          tint: silver ? [0.55 * k + 0.3, 0.7 * k + 0.2, 0.9 * k + 0.1] : [c[0] * k, c[1] * k, c[2] * k],
        };
      });
      const trench = biome.id === 'trench';
      addGroup({
        kind: 'fish', fishType: type, geo: useVariant === 0 ? 'fish0' : 'fish1', matKind: sh.KIND.FISH, s0, u0, v0, path, n: count, inst,
        p2: [spread, type === 'ball' ? 1 : 0, type === 'ball' ? ballR * 1.5 + 3 : 7.5 + spread * 1.0, 0], p3: [spin, 1.2, trench ? 0.55 : (biome.id === 'fleet' ? 0.34 : 0.42), trench ? 0.25 : 0.55],
        ext, lat: Math.hypot(u0, v0), burst: true, radius: type === 'ball' ? ballR : spread * 1.4 + Math.min(path.Au, 8),
        minQ: (i === 0 || (type === 'ball' && !ballSeen)) ? 0 : (type === 'ball' ? 1 : (rng() < 0.7 ? 0 : 1)), caustics: !trench,
      });
      if (type === 'ball') ballSeen = true;
    }
  }

  // =============================================================================================================
  // placement of "beside the corridor" animals (everything but fish)
  // =============================================================================================================
  /** find (u0,v0) so that the box (+/-hu horizontally, hvLo below, hvHi above) stays >= factor*R from the line and in water */
  function placeOutside(s0, ext, size, factor, opts = {}) {
    const Rm = maxRadius(s0, ext);
    const sides = opts.angles || [0, Math.PI, 0.7, Math.PI - 0.7, -0.5, Math.PI + 0.5, 1.3, Math.PI - 1.3];
    const start = Math.floor(rng() * sides.length);
    for (let a = 0; a < sides.length * 2; a++) {
      const ang = sides[(start + a) % sides.length] + (a >= sides.length ? R(-0.25, 0.25) : 0);
      let rho = factor * Rm * 0.8;
      for (let it = 0; it < 90; it++) {
        const u0 = Math.cos(ang) * rho, v0 = Math.sin(ang) * rho;
        if (rectRho(u0, size.hu, v0, size.hvLo, size.hvHi) >= factor * Rm) {
          const fc = floorClearance(s0, ext, u0, size.hu, v0, size.hvLo);
          const sc = surfaceClearance(s0, ext, u0, size.hu, v0, size.hvHi);
          if (fc >= (opts.floor !== undefined ? opts.floor : 2.5) && sc >= 2.5) {
            if (!opts.sweep) return { u0, v0 };
            if (sweepBlocked(s0, u0, v0, opts.sweep.path, opts.sweep.bodies, opts.sweep.margin !== undefined ? opts.sweep.margin : 0.8, 1) === 0) return { u0, v0 };
            rho += 1.5;         // blocked by flora: step outwards faster
          }
          if (opts.maxRho && rho > opts.maxRho) break;
        }
        rho += 1.5;
        if (rho > (opts.maxRho || 400)) break;
      }
    }
    return null;
  }

  /** placeOutside at s0, else at other suitable anchors (so biome counts are met whenever the track allows) */
  function placeRetry(kind, s0, ext, size, factor, opts) {
    let pos = placeOutside(s0, ext, size, factor, opts);
    if (pos) return { s0, u0: pos.u0, v0: pos.v0 };
    for (let a = 0; a < 16; a++) {
      const s = chooseS(1, kind, 0)[0];
      pos = placeOutside(s, ext, size, factor, opts);
      if (pos) return { s0: s, u0: pos.u0, v0: pos.v0 };
    }
    return null;
  }

  // =============================================================================================================
  // JELLYFISH
  // =============================================================================================================
  function buildJelly() {
    const n = FAUNA.jellyfish | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'jelly', L / (n * 2.2));
    const nGiant = n >= 3 ? Math.max(1, Math.round(n * 0.4)) : (n >= 2 ? 1 : 0);
    const gain = biome.id === 'shallows' ? 0.8 : biome.id === 'fleet' ? 1.3 : 1.7;
    for (let i = 0; i < n; i++) {
      const giant = i < nGiant;
      let s0 = sList[i];
      const variant = rng() < 0.5 ? 0 : 1;
      const count = giant ? (rng() < 0.5 ? 1 : 2) : Math.round(R(5, 9));
      const sizeBase = giant ? R(1.8, 3.2) : R(0.65, 1.25);
      const spreadXZ = giant ? 6 : 5, spreadY = giant ? 3 : 4;
      const Au = giant ? 2.5 : 3, Av = giant ? 3 : 4.5, As = giant ? 4 : 6;
      const sizeMax = sizeBase * 1.35;
      const hu = sizeMax * 1.2 + spreadXZ + Au;
      const hvLo = sizeMax * (variant === 0 ? 2.6 : 3.3) + spreadY + Av, hvHi = sizeMax * 0.9 + spreadY + Av;
      const ext = As + spreadXZ + sizeMax + 6;
      const cA = colorOf(pickRng(pal.jelly)), cB = colorOf(pickRng(pal.jelly));
      const path = { As, Au, Av, w: R(0.16, 0.26), p1: R(0, 6.28), p2: R(0, 6.28), p3: R(0, 6.28), ratio: 1.3 };
      const inst = makeInst(count, (k) => {
        const c = rng() < 0.7 ? cA : cB;
        const sc = giant ? sizeBase * (k === 0 ? 1 : R(0.6, 0.85)) : sizeBase * R(0.55, 1.35);
        const off = giant ? (k === 0 ? [0, 0, 0] : [R(-8, 8), R(-3, 3), R(-8, 8)]) : [R(-spreadXZ, spreadXZ), R(-spreadY, spreadY), R(-spreadXZ, spreadXZ)];
        return { i0: [R(0, 6.28), R(0, 12), rng(), sc], i1: [off[0], off[1], off[2], rng()], tint: [c[0] * (0.8 + 0.4 * rng()), c[1] * (0.8 + 0.4 * rng()), c[2] * (0.8 + 0.4 * rng())] };
      });
      const pos = placeRetry('jelly', s0, ext, { hu, hvLo, hvHi }, giant ? 1.38 : 1.32, { floor: 1.5, sweep: { path, bodies: bodiesFor('jelly', inst, count, 7), margin: 0.6 } });
      if (!pos) continue;
      s0 = pos.s0;
      addGroup({
        kind: 'jelly', geo: 'jelly' + variant, s0, u0: pos.u0, v0: pos.v0, path, n: count, inst, p2: [0, 0, 0, 0], p3: [0, 0, 0, 0],
        ext, lat: Math.hypot(pos.u0, pos.v0), burst: false, radius: 6, jellyGain: gain * (giant ? 1.15 : 1), giant,
        minQ: giant ? (i === 0 ? 0 : 1) : (rng() < 0.7 ? 0 : 1),
      });
    }
  }

  // =============================================================================================================
  // RAYS, TURTLES, SHARKS, WHALES (patrol ovals beside the corridor)
  // =============================================================================================================
  function patrolGroup(kind, geoKey, matKind, s0In, o) {
    // o: { count, scale:[a,b], As, Au, w, spacing(time lag), hu, hvLo, hvHi, factor, offJitter, angles, maxRho, floor, vBias }
    const ext = o.As + 20;
    const size = { hu: o.hu, hvLo: o.hvLo, hvHi: o.hvHi };
    const ph = R(0, 6.28);
    const dir = rng() < 0.5 ? 1 : -1;
    const path = { As: o.As, Au: o.Au, Av: o.Av || 2, w: o.w * dir, p1: ph, p2: ph + 1.5708, p3: R(0, 6.28), ratio: 1 };
    const inst = makeInst(o.count, (k) => {
      const sc = R(o.scale[0], o.scale[1]);
      const lag = k * o.spacing * R(0.8, 1.2);
      const off = [R(-o.offJitter, o.offJitter), R(-0.4, 0.4) * o.offJitter, R(-o.offJitter, o.offJitter)];
      const c = o.tint ? o.tint(k) : [1, 1, 1];
      return { i0: [R(0, 6.28), lag, rng(), sc], i1: [off[0], off[1], off[2], rng()], tint: c };
    });
    const pos = placeRetry(kind, s0In, ext, size, o.factor, { angles: o.angles, maxRho: o.maxRho, floor: o.floor, sweep: { path, bodies: bodiesFor(kind, inst, o.count, 4), margin: kind === 'whale' ? 2 : 0.8 } });
    if (!pos) return null;
    const s0 = pos.s0;
    return addGroup({
      kind, geo: geoKey, matKind, s0, u0: pos.u0, v0: pos.v0, path, n: o.count, inst, p2: [0, 0, 0, 0],
      ext, lat: Math.hypot(pos.u0, pos.v0), burst: false, radius: 6, minQ: o.minQ !== undefined ? o.minQ : 0,
    });
  }

  function buildRays() {
    const n = FAUNA.rays | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'ray', L / (n * 1.8));
    for (let i = 0; i < n; i++) {
      const variant = biome.id === 'fleet' ? (rng() < 0.7 ? 1 : 0) : 0;
      const count = variant === 0 ? (rng() < 0.5 ? 1 : 2) : (rng() < 0.4 ? 1 : 3);
      const half = variant === 0 ? [2.0, 3.0] : [0.9, 1.5];
      const As = R(90, 140), Au = As * R(0.26, 0.34);
      patrolGroup('ray', 'ray' + variant, sh.KIND.RAY, sList[i], {
        count, scale: half, As, Au, w: R(0.07, 0.095), spacing: R(3, 6), hu: half[1] * 1.2 + Au + 4, hvLo: 5, hvHi: 5, factor: 1.35 + Au / 70,
        offJitter: 3, minQ: i < 2 ? 0 : 1,
        tint: () => (variant === 0 && biome.id === 'trench' ? [0.9, 0.95, 1.2] : [1, 1, 1]),
      });
    }
  }
  function buildTurtles() {
    const n = FAUNA.turtles | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'turtle', L / (n * 1.6));
    for (let i = 0; i < n; i++) {
      patrolGroup('turtle', 'turtle', sh.KIND.TURTLE, sList[i], {
        count: rng() < 0.5 ? 1 : 2, scale: [1.1, 1.6], As: R(36, 60), Au: R(10, 16), w: R(0.05, 0.07), spacing: R(5, 9), hu: 18, hvLo: 3, hvHi: 4, factor: 1.3, offJitter: 2.5,
        minQ: i === 0 ? 0 : 1, angles: [0, Math.PI, 0.35, Math.PI - 0.35, -0.3, Math.PI + 0.3],
      });
    }
  }
  function buildSharks() {
    const n = FAUNA.sharks | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'shark', L / (n * 1.5));
    for (let i = 0; i < n; i++) {
      const tight = rng() < 0.45;
      const As = tight ? R(50, 80) : R(110, 160), Au = tight ? R(14, 22) : R(32, 46);
      const len = R(2.4, 3.6);
      patrolGroup('shark', 'shark', sh.KIND.SHARK, sList[i], {
        count: rng() < 0.4 ? 1 : (rng() < 0.6 ? 2 : 3), scale: [len * 0.85, len * 1.1], As, Au, w: tight ? R(0.09, 0.12) : R(0.068, 0.09), spacing: R(3, 7), hu: Au + 8, hvLo: 5, hvHi: 5, factor: 1.4 + Au / 80, offJitter: 5,
        minQ: i < 2 ? 0 : 1,
      });
    }
  }
  function buildWhales() {
    const n = FAUNA.whales | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'whale', L / (n * 1.4));
    for (let i = 0; i < n; i++) {
      const len = R(26, 38);
      const Au = R(50, 80), As = R(220, 300);
      const g = patrolGroup('whale', 'whale', sh.KIND.WHALE, sList[i], {
        count: 1, scale: [len, len], As, Au, w: R(0.016, 0.022), spacing: 0, hu: Au + 20, hvLo: len * 0.2, hvHi: len * 0.2, factor: 4.2 + Au / 30, offJitter: 0, floor: 4,
        minQ: 0, angles: [0, Math.PI, 0.3, Math.PI - 0.3, -0.25, Math.PI + 0.25, 0.6, Math.PI - 0.6], maxRho: 520,
      });
      void g;
    }
  }

  // =============================================================================================================
  // ANGLERFISH (trench) + SQUID
  // =============================================================================================================
  function buildAnglers() {
    const n = FAUNA.anglers | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'angler', L / (n * 1.6));
    const colA = P.glowA || '#22f0ff', colB = P.glowB || '#ff3df0';
    for (let i = 0; i < n; i++) {
      let s0 = sList[i];
      const scale = R(2.3, 3.3);
      const As = R(4, 8), Au = R(3, 5), Av = R(2, 3.5);
      const size = { hu: scale * 0.9 + Au + 2, hvLo: scale * 0.6 + Av, hvHi: scale * 1.1 + Av };
      const ph = R(0, 6.28);
      const path = { As, Au, Av, w: R(0.28, 0.4), p1: ph, p2: R(0, 6.28), p3: R(0, 6.28), ratio: 1.2 };
      const pos = placeRetry('angler', s0, As + 12, size, 1.3, { floor: 2, angles: [0, Math.PI, 0.5, Math.PI - 0.5, -0.4, Math.PI + 0.4, 0.9, Math.PI - 0.9], sweep: { path, bodies: [{ ds: 0, du: 0, dv: 0, r: BODY_R.angler * scale }], margin: 1 } });
      if (!pos) continue;
      s0 = pos.s0;
      const inst = makeInst(1, () => ({ i0: [R(0, 6.28), 0, rng(), scale], i1: [0, 0, 0, rng()], tint: [1, 1, 1] }));
      addGroup({
        kind: 'angler', geo: 'angler', matKind: sh.KIND.ANGLER, s0, u0: pos.u0, v0: pos.v0, path, n: 1, inst, p2: [0, 0, 0, 0], p3: [0, 1, 0.3, 0],
        ext: As + 12, lat: Math.hypot(pos.u0, pos.v0), burst: false, radius: 5, minQ: i < 3 ? 0 : 1,
        lure: { a: new THREE.Color(i % 2 ? colB : colA).lerp(new THREE.Color('#ffffff'), 0.15), b: i % 2 ? colB : colA, size: 0.85 },
      });
    }
  }
  function buildSquid() {
    const n = FAUNA.squid | 0;
    if (n <= 0) return;
    const sList = chooseS(n, 'squid', L / (n * 1.6));
    for (let i = 0; i < n; i++) {
      let s0 = sList[i];
      const As = R(60, 100), Au = R(18, 28), w = R(0.085, 0.115);
      const count = Math.round(R(4, 8));
      const spread = 3.2;
      const hu = Au + spread + 3;
      const ph = R(0, 6.28);
      const path = { As, Au, Av: 3, w: w * (rng() < 0.5 ? 1 : -1), p1: ph, p2: ph + 1.5708, p3: R(0, 6.28), ratio: 1 };
      const cA = colorOf(P.glowB || '#ff3df0', 1.1), cB = colorOf(P.glowA || '#22f0ff', 1.1);
      const inst = makeInst(count, () => {
        const c = rng() < 0.5 ? cA : cB;
        return { i0: [R(0, 6.28), R(0, 2.5), rng(), R(0.95, 1.4)], i1: [R(-spread, spread), R(-spread * 0.5, spread * 0.5), R(-spread, spread), rng()], tint: [c[0], c[1], c[2]] };
      });
      const pos = placeRetry('squid', s0, As + 12, { hu, hvLo: 6, hvHi: 6 }, 1.35, { angles: [0, Math.PI, 0.5, Math.PI - 0.5, -0.4, Math.PI + 0.4], sweep: { path, bodies: bodiesFor('squid', inst, count, 4), margin: 0.8 } });
      if (!pos) continue;
      s0 = pos.s0;
      addGroup({
        kind: 'squid', geo: 'squid', matKind: sh.KIND.SQUID, s0, u0: pos.u0, v0: pos.v0, path, n: count, inst, p2: [spread, 0, 9, 0], p3: [0, 1.6, 0.35, 0.2],
        ext: As + 14, lat: Math.hypot(pos.u0, pos.v0), burst: true, radius: spread + 3, minQ: i < 2 ? 0 : 1, caustics: false,
      });
    }
  }

  // =============================================================================================================
  // PLANKTON (single Points object for the whole lap)
  // =============================================================================================================
  let plankton = null;
  const PLANK_CLOUD = 12;
  function buildPlankton() {
    if (glowBiome < 0.45) return;
    const clouds = Math.max(6, Math.round(glowBiome * L / 130));
    const per = 400, total = clouds * per;
    const pos = new Float32Array(total * 3), aC = new Float32Array(total * 4), aR = new Float32Array(total * 4);
    const cl = [];
    for (let c = 0; c < clouds; c++) {
      const s0 = (c + R(0, 1)) / clouds * L;
      const Rl = track.radiusAt(s0);
      const ang = R(0, 6.28), rho = Rl * R(1.0, 1.9) + 6;
      cl.push({ s0, u0: Math.cos(ang) * rho, v0: Math.sin(ang) * rho, ph: R(0, 6.28) });
    }
    let k = 0;
    for (let p = 0; p < total; p++) {
      const c = cl[Math.floor(rng() * clouds)];
      let dx, dy, dz, tries = 0, okp = false;
      while (tries++ < 8) {
        const d = randDirInEllipsoid(PLANK_CLOUD * 1.8, PLANK_CLOUD * 0.8, PLANK_CLOUD);
        dx = d[0]; dy = d[1]; dz = d[2];
        const sR = track.radiusAt(c.s0 + dx);
        if (Math.hypot(c.u0 + dy, c.v0 + dz) > sR + 2.5) { okp = true; break; }
      }
      if (!okp) { dx = 0; dy *= 0.2; dz *= 0.2; const sR = track.radiusAt(c.s0); const r = Math.hypot(c.u0, c.v0); if (r < sR + 3) { dy += (c.u0 / (r || 1)) * (sR + 4 - r); dz += (c.v0 / (r || 1)) * (sR + 4 - r); } }
      pos.set([dx, dy, dz], k * 3);
      aC.set([c.s0, c.u0, c.v0, c.ph + rng() * 6.28], k * 4);
      aR.set([rng(), rng(), R(0.28, 0.75), R(1.2, 3.8)], k * 4);
      k++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aC', new THREE.BufferAttribute(aC, 4));
    g.setAttribute('aR', new THREE.BufferAttribute(aR, 4));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = sh.createPlanktonMaterial(shared, P.glowA || '#22f0ff', P.glowB || '#ff3df0');
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false; pts.name = 'fauna-plankton'; pts.renderOrder = 4;
    root.add(pts);
    plankton = { pts, geo: g, mat, total, clouds: cl };
    allGeoms.push(g); allMaterials.push(mat);
  }

  // ---- build everything (deterministic order) ------------------------------------------------------------------------
  buildFish(); buildJelly(); buildRays(); buildTurtles(); buildSharks(); buildWhales(); buildAnglers(); buildSquid(); buildPlankton();

  // ---- quality ----------------------------------------------------------------------------------------------------
  function applyQuality() {
    for (const g of groups) {
      const qf = (QF[g.kind] || [1, 1, 1])[quality];
      const n = Math.max(1, Math.round(g.fullN * qf));
      for (const m of g.meshes) m.geometry.instanceCount = n;
      g.n = n;
    }
    for (const g of groups) if (g.kind !== 'jelly') sh.setMaterialLow(g.mats[0], quality === 0);
    if (plankton) { const f = [0.35, 0.65, 1][quality]; plankton.geo.setDrawRange(0, Math.round(plankton.total * f)); }
  }
  applyQuality();

  // ---- scatter bursts ------------------------------------------------------------------------------------------------
  const _proj = { s: 0, u: 0, v: 0, dist: 0 };
  const _tf = new TrackFrame();
  const _c3 = { x: 0, y: 0, z: 0 };
  let disturbers = [];
  const centerRel = (p, t, out) => {
    out.x = p.As * Math.sin(p.w * t + p.p1); out.y = p.Au * Math.sin(p.w * p.ratio * t + p.p2); out.z = p.Av * Math.sin(p.w * 1.3 * t + p.p3);
    return out;
  };
  /** a disturber at track coords (s,u,v) moving at `speed` m/s along +s may trigger a scatter in nearby burst-capable groups */
  function disturb(s, u, v, speed, tNow) {
    for (const g of groups) {
      if (!g.visible || !g.burst) continue;
      const d0 = wrapDelta(g.s0 - s);
      if (Math.abs(d0) > speed * 1.0 + g.ext * 0.6 + 40) continue;
      if (tNow - g.lastBurst < 1.0) continue;
      centerRel(g.path, tNow, _c3);
      const cs = g.s0 + _c3.x, cu = g.u0 + _c3.y, cv = g.v0 + _c3.z;
      const ahead = wrapDelta(cs - s);                       // metres ahead of the disturber to the school centre
      const sp = Math.max(speed, 8);
      const tArr = ahead / sp;                               // seconds until the disturber reaches the school
      if (tArr > 0.45 || ahead < -(g.radius + 12)) continue; // fish only react ~35 m before a racer arrives
      const miss = Math.hypot(cu - u, cv - v);               // lateral miss distance of the racer's line
      if (miss > g.radius + g.p2[2] * 0.8) continue;
      const sO = s + sp * clamp(tArr, 0, 0.45);
      const slot = g.slot; g.slot ^= 1; g.lastBurst = tNow;
      const relx = wrapDelta(sO - g.s0), rely = u - g.u0, relz = v - g.v0;
      for (const U of g.uni) (slot ? U.uDwB1 : U.uDwB0).value.set(relx, rely, relz, tNow);
    }
  }

  // ---- update ----------------------------------------------------------------------------------------------------
  const _camP = new THREE.Vector3();
  let camS = 0, camFar = false;
  const camProj = { s: 0, u: 0, v: 0, dist: 0 };
  let lastTime = -1;
  function update(frame) {
    if (!frame) return;
    if (!prewarmed) prewarm();
    const t = Number.isFinite(frame.time) ? frame.time : 0;
    const ps = Number.isFinite(frame.playerS) ? frame.playerS : 0;
    if (t < lastTime - 0.5) { for (const g of groups) { g.lastBurst = -99; for (const U of g.uni) { U.uDwB0.value.w = -1e5; U.uDwB1.value.w = -1e5; } } }
    lastTime = t;
    shared.time.value = t;
    shared.rm.value = ctx.settings && ctx.settings.reduceMotion ? 1 : 0;
    const vis = Number.isFinite(uw.VIS_DISTANCE) ? uw.VIS_DISTANCE : 390;
    // secondary window for cinematic cameras that are far from the player
    const cam = frame.camera || ctx.camera;
    camFar = false;
    if (cam && frame.playerPos) {
      _camP.copy(cam.position);
      if (_camP.distanceToSquared(frame.playerPos) > 40 * 40) { track.project(_camP, ps, camProj); camS = camProj.s; camFar = true; }
    }
    for (const g of groups) {
      let on = g.minQ <= quality;
      if (on) {
        const rng_ = RANGE[g.kind] * vis;
        const ahead = Math.max(70, Math.sqrt(Math.max(rng_ * rng_ - g.lat * g.lat * 0.6, 0)) + g.ext);
        const d = wrapDelta(g.s0 - ps);
        on = d < ahead && d > -(BEHIND + g.ext);
        if (!on && camFar) { const d2 = wrapDelta(g.s0 - camS); on = d2 < ahead && d2 > -(BEHIND + g.ext); }
      }
      if (on !== g.visible) { g.visible = on; for (const m of g.meshes) m.visible = on; }
    }
    // scatter triggers: the player (and optional rivals) when something fast comes near
    let anyBurstGroup = false;
    for (const g of groups) if (g.visible && g.burst) { anyBurstGroup = true; break; }
    if (anyBurstGroup && frame.playerPos && Number.isFinite(frame.playerSpeed)) {
      track.project(frame.playerPos, ps, _proj);
      disturb(ps, _proj.u, _proj.v, Math.max(frame.playerSpeed, 6), t);
      for (const d of disturbers) if (d && Number.isFinite(d.s)) disturb(d.s, d.u || 0, d.v || 0, Math.max(d.speed || 40, 6), t);
    }
    if (plankton) {
      const U = plankton.mat.userData.dw;
      U.uPlayerS.value = ps;
      const h = ctx.renderer && ctx.renderer.domElement ? ctx.renderer.domElement.height : 540;
      const cam2 = cam || ctx.camera;
      const k = cam2 && cam2.projectionMatrix ? cam2.projectionMatrix.elements[5] : 1.4;
      U.uPl.value.set(vis * 0.7, 40, h * 0.5 * k, 1);
    }
  }

  /** Compile every creature program now (call during loading to avoid a hitch when a new species first appears). */
  let prewarmed = false;
  function prewarm() {
    prewarmed = true;
    const r = ctx.renderer;
    if (!r || typeof r.compile !== 'function') return;
    const prev = groups.map((g) => g.meshes.map((m) => m.visible));
    for (const g of groups) for (const m of g.meshes) m.visible = true;
    if (plankton) plankton.pts.visible = true;
    // post.js renders the scene into a HalfFloat target (linear output): compile against such a target, not the canvas, or three builds the wrong (sRGB) variants
    let rt = null;
    try {
      const prevRT = r.getRenderTarget();
      rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
      r.setRenderTarget(rt);
      try { r.compile(scene, ctx.camera); } finally { r.setRenderTarget(prevRT); }
    } catch (e) { /* non-fatal */ }
    if (rt) rt.dispose();
    groups.forEach((g, i) => g.meshes.forEach((m, j) => { m.visible = prev[i][j]; }));
  }

  function setQuality(q) {
    const qi = q === 0 || q === 1 || q === 2 ? q : 2;
    if (qi === quality) return;
    quality = qi;
    applyQuality();
  }

  function dispose() {
    scene.remove(root);
    for (const g of allGeoms) g.dispose();
    for (const m of allMaterials) m.dispose();
    for (const k in geoCache) geoCache[k].dispose();
    frameTex.dispose();
    groups.length = 0; allGeoms.length = 0; allMaterials.length = 0;
  }

  function debugList() {
    const out = [];
    for (const g of groups) {
      track.worldPos(g.s0, g.u0, g.v0, _wp);
      out.push({ kind: g.kind, type: g.fishType || null, s: g.s0, u: g.u0, v: g.v0, pos: _wp.clone(), count: g.n, visible: g.visible, lat: g.lat, ext: g.ext, path: g.path });
    }
    return out;
  }
  /** world position of a group's path centre at time t (debug / tests) */
  function debugCenter(i, t, out = new THREE.Vector3()) {
    const g = groups[i];
    if (!g) return out.set(0, 0, 0);
    centerRel(g.path, t, _c3);
    return track.worldPos(g.s0 + _c3.x, g.u0 + _c3.y, g.v0 + _c3.z, out);
  }
  /** world position of individual k of group i at time t (path centre lagged + static offset; approximate for fish) */
  function debugInstance(i, k, t, out = new THREE.Vector3()) {
    const g = groups[i];
    if (!g) return out.set(0, 0, 0);
    const lag = g.inst.i0[k * 4 + 1];
    centerRel(g.path, t - lag, _c3);
    return track.worldPos(g.s0 + _c3.x + g.inst.i1[k * 4], g.u0 + _c3.y + g.inst.i1[k * 4 + 1], g.v0 + _c3.z + g.inst.i1[k * 4 + 2], out);
  }
  function debugCenterSUV(i, t) {
    const g = groups[i];
    if (!g) return null;
    centerRel(g.path, t, _c3);
    return { s: g.s0 + _c3.x, u: g.u0 + _c3.y, v: g.v0 + _c3.z };
  }
  function debugPlankton() { return plankton ? plankton.clouds.map((c) => ({ s: c.s0, u: c.u0, v: c.v0 })) : []; }
  function stats() {
    let vis = 0, inst = 0, calls = 0, tris = 0;
    for (const g of groups) if (g.visible) { vis++; inst += g.n; for (const m of g.meshes) { calls++; const gi = m.geometry; tris += (gi.index ? gi.index.count : gi.attributes.position.count) / 3 * gi.instanceCount; } }
    if (plankton) calls++;
    return { groups: groups.length, visibleGroups: vis, visibleInstances: inst, drawCalls: calls, triangles: Math.round(tris) };
  }

  return {
    group: root, update, setQuality, dispose, prewarm, debugList, debugCenter, debugCenterSUV, debugInstance, debugPlankton, stats,
    setDisturbers(list) { disturbers = Array.isArray(list) ? list : []; },
    groups, shared,
  };
}
