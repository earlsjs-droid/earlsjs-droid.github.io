// flora_compose.js — per-section composition: decides WHAT goes WHERE along the lap, using the Placer helpers.
//   generate(ctx, env, variants, seed) -> Placer (with .lists filled)
// Art direction recap: wall features sit outside the corridor at R*[1.12..1.9] (always anchored by pillars to the seabed);
// the floor carries the bulk of the colour; every composer thins itself near section borders; gaps stay open so the sea shows.
import * as THREE from 'three';
import { Placer } from './flora_place.js';
import { smooth, lerp, clamp01, vnoise2, TAU } from './flora_geo.js';

const PI = Math.PI;

function walk(P, s0, s1, step, fn) {
  let s = s0 + P.rnd() * step * 0.8;
  while (s < s1) {
    const e = Math.max(0.35, smooth(s0, s0 + 22, s) * smooth(s1, s1 - 22, s));
    fn(s, e);
    s += step * (0.65 + 0.7 * P.rnd());
  }
}

// ---------------------------------------------------------------------------------------------------------------
// shared building blocks
// ---------------------------------------------------------------------------------------------------------------
const CORAL_POOL = [['stagA', 3], ['stagB', 2], ['table', 2.5], ['tableL', 1], ['brain', 2], ['pipe', 1.6], ['finger', 1.4], ['mound', 1.8], ['cabbage', 1.2], ['fanA', 2], ['fanB', 1], ['whip', 1.2], ['anem', 1.6]];
const CROWN_POOL = [['stagA', 3], ['stagB', 2], ['table', 2], ['tableL', 1.5], ['brain', 1], ['pipe', 2], ['fanA', 1.5], ['fanB', 1], ['mound', 1]];
const GROWTH_POOL = [['fanA', 3], ['fanB', 2], ['anem', 2], ['stagA', 1.5], ['pipe', 1.5], ['whip', 1], ['cabbage', 1.5], ['finger', 1]];
const GLOW_POOL = [['mush', 3], ['orb', 3], ['crystal', 2.2], ['tendril', 1.6]];

function coralScale(P, key) {
  switch (key) {
    case 'fanA': case 'fanB': return P.range(2.0, 3.6);
    case 'whip': return P.range(1.7, 2.9);
    case 'anem': return P.range(1.5, 2.7);
    case 'pipe': return P.range(1.9, 3.3);
    case 'tableL': return P.range(1.5, 2.8);
    case 'finger': case 'brain': return P.range(1.8, 3.2);
    default: return P.range(2.0, 4.0);
  }
}

/** scatter a patch of identical small things around a floor point */
function patch(P, s, key, count, lat0, spread, scaleA, scaleB, o = {}) {
  for (let i = 0; i < count; i++) {
    const a = P.rnd() * TAU, d = Math.sqrt(P.rnd()) * spread;
    P.onFloor(key, s, lat0 + Math.cos(a) * d, Math.sin(a) * d, { scale: P.range(scaleA, scaleB), lat: lat0, ...o });
  }
}

/**
 * wall stack: pillar from the seabed to a target point on a ring around the corridor, topped with `crown` items and
 * dressed with `growth` items on its flanks. Returns true if the pillar was placed.
 */
function stack(P, s, side, o = {}) {
  const f = P.frame(s), R = P.R(s);
  const a0 = o.angMin ?? -0.7, a1 = o.angMax ?? 0.6;
  const ang = side > 0 ? P.range(a0, a1) : PI - P.range(a0, a1);
  let rad = R * P.range(o.r0 ?? 1.18, o.r1 ?? 1.75);
  let info = null, py = 0, pkey = '';
  for (let t = 0; t < 3; t++) {
    const p = P.polar(s, ang, rad);
    py = o.topY ? o.topY(f, R) : p.y;
    pkey = P.pick(o.pillars || ['pillarA', 'pillarB']);
    info = P.pillar(pkey, p.x, p.z, py, s, { wMax: o.wMax ?? 5, major: true, w: o.w ? P.range(o.w[0], o.w[1]) : undefined, lean: o.lean });
    if (info.ok) break;
    rad *= 1.17;
    if (info.H < 1.5) { // floor is at/above the target: plant a floor item instead
      if (o.crown && o.crown.length) P.onFloor(P.pickW(o.crown), s, side * rad, 0, { scale: P.range(1.4, 2.6) });
      return false;
    }
  }
  if (!info.ok) return false;
  const { x, z, fy, H, w } = info;
  // crown on top
  const flatTop = pkey === 'mesa' || pkey.startsWith('bommie');
  const nc = (flatTop || o.crownAlways) ? P.n(P.range(o.crownN ? o.crownN[0] : 2, o.crownN ? o.crownN[1] : 4)) : 0;
  for (let i = 0; i < nc && o.crown; i++) {
    const key = P.pickW(o.crown), a = P.rnd() * TAU, d = Math.sqrt(P.rnd()) * w * 0.5;
    const sc = (o.crownScale ? P.range(o.crownScale[0], o.crownScale[1]) : P.range(1.0, 2.0)) * clamp01(0.45 + w * 0.14);
    P.spawn(key, x + Math.cos(a) * d, py - 0.25 * sc, z + Math.sin(a) * d, { scale: sc, up: [(P.rnd() - 0.5) * 0.3, 1, (P.rnd() - 0.5) * 0.3], s, lat: side * R });
  }
  // growth on the flanks
  const ng = P.n(P.range(o.growthN ? o.growthN[0] : 3, o.growthN ? o.growthN[1] : 6));
  for (let i = 0; i < ng && o.growth; i++) {
    const key = P.pickW(o.growth), t = P.range(0.25, 0.95), a = P.rnd() * TAU, rr = w * lerp(1.1, 0.62, t) * 0.92;
    const sc = (o.growthScale ? P.range(o.growthScale[0], o.growthScale[1]) : P.range(0.9, 1.8)) * clamp01(0.5 + w * 0.15);
    const ca = Math.cos(a), sa = Math.sin(a);
    P.spawn(key, x + ca * rr, fy - 1.6 + t * (H + 1.6), z + sa * rr, { scale: sc, up: [ca * 0.75, 0.55, sa * 0.75], s, lat: side * R });
  }
  // hanging things under a lip (kelp curtains etc.)
  if (o.hang) {
    const nh = P.n(P.range(o.hangN ? o.hangN[0] : 1, o.hangN ? o.hangN[1] : 3));
    for (let i = 0; i < nh; i++) {
      const key = P.pickW(o.hang), a = P.rnd() * TAU, d = w * P.range(0.5, 0.9);
      P.spawn(key, x + Math.cos(a) * d, py - 0.3, z + Math.sin(a) * d, { scale: P.range(0.7, 1.4), up: [0, -1, 0], s, lat: side * R });
    }
  }
  return true;
}

function boulderPatch(P, s, side, R, n, keys = [['boulderA', 3], ['boulderB', 2], ['boulderC', 1.4]], sc0 = 1.0, sc1 = 2.6) {
  for (let i = 0; i < n; i++) P.onFloor(P.pickW(keys), s, side * R * P.range(0.3, 2.1), P.range(-4, 4), { scale: P.range(sc0, sc1), lat: side * R });
}

function glowScatter(P, s, R, n, o = {}) {
  for (let i = 0; i < n; i++) {
    const key = P.pickW(o.pool || GLOW_POOL), side = P.side();
    const sc = key === 'tendril' ? P.range(0.8, 1.7) : key === 'orb' ? P.range(0.9, 1.8) : key === 'crystal' ? P.range(0.9, 2.4) : P.range(1.0, 2.2);
    P.onFloor(key, s, side * R * P.range(0.3, 2.0), P.range(-4, 4), { scale: sc });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// composers (one per section type)
// ---------------------------------------------------------------------------------------------------------------
function reef(P, s0, s1, F) {
  const fc = 0.45 + 0.55 * F.coral;
  walk(P, s0, s1, 4.5, (s, e) => {
    const R = P.R(s), dens = fc * e;
    // coral clusters: a dominant species with a few companions
    for (let c = P.n(1.7 * dens); c > 0; c--) {
      const side = P.side(), lat = side * R * (0.2 + 1.85 * Math.pow(P.rnd(), 1.15)), dom = P.pickW(CORAL_POOL), n = P.n(P.range(2.4, 4.8));
      for (let i = 0; i < n; i++) {
        const key = P.chance(0.6) ? dom : P.pickW(CORAL_POOL), a = P.rnd() * TAU, d = Math.sqrt(P.rnd()) * 5.5;
        P.onFloor(key, s, lat + Math.cos(a) * d, Math.sin(a) * d, { scale: coralScale(P, key) * P.range(0.75, 1.15), lat });
      }
    }
    if (P.chance(0.2 * dens)) patch(P, s, 'anem', P.n(P.range(4, 7)), P.side() * R * P.range(0.3, 1.6), P.range(3, 5), 1.4, 2.4);
    if (P.chance(0.3 * dens)) patch(P, s, P.chance(0.7) ? 'grass' : 'grassT', P.n(P.range(3, 6)), P.side() * R * P.range(0.2, 1.8), 4.5, 1.6, 2.6);
    if (P.chance(0.22 * e)) boulderPatch(P, s, P.side(), R, 1, undefined, 1.4, 3.0);
    if (P.chance(0.42 * e)) stack(P, s, P.side(), { pillars: ['bommieA', 'bommieB', 'bommieC'], crown: [['stagA', 2], ['table', 1.6], ['fanA', 1.4], ['anem', 1.2], ['pipe', 1.2], ['whip', 1]], growth: GROWTH_POOL, crownN: [1, 3], growthN: [3, 6], wMax: 5.2, growthScale: [1.1, 2.0] });
  });
}

function forest(P, s0, s1, F) {
  const fk = 0.45 + 0.55 * F.kelp;
  walk(P, s0, s1, 3.2, (s, e) => {
    const R = P.R(s), dens = fk * e;
    const n = P.n(5.0 * dens);
    for (let i = 0; i < n; i++) {
      const side = P.side(), lat = side * R * (0.15 + 2.1 * Math.pow(P.rnd(), 0.9));
      const key = P.pickW([['kelpR', 3], ['kelpS', 2.4], ['kelpC', 2.2], ['grass', 1.2], ['grassT', 1]]);
      let sc = P.range(0.9, 1.6);
      if ((key === 'kelpS' || key === 'kelpR') && P.chance(0.14)) sc *= P.range(1.6, 2.5);   // giant kelp
      P.onFloor(key, s, lat, P.range(-2.5, 2.5), { scale: sc, lat, tilt: 0.2 });
    }
    // dark kelp curtain further out (silhouettes)
    if (P.chance(0.8 * dens)) { const side = P.side(); P.onFloor(P.pick(['kelpR', 'kelpS']), s, side * R * P.range(2.2, 3.2), 0, { scale: P.range(1.6, 2.6), tilt: 0.1 }); }
    if (P.chance(0.2 * e)) patch(P, s, 'grass', P.n(P.range(3, 5)), P.side() * R * P.range(0.2, 1.4), 3.5, 1.4, 2.4);
    if (P.chance(0.2 * dens)) { const key = P.pickW(CORAL_POOL); P.onFloor(key, s, P.side() * R * P.range(0.8, 2), 0, { scale: coralScale(P, key) * 0.9 }); }
    if (P.chance(0.2 * e)) stack(P, s, P.side(), { pillars: ['bommieA', 'bommieB'], crown: [['stagA', 2], ['table', 1.5], ['fanA', 1.2]], crownN: [1, 2], growth: GROWTH_POOL, growthN: [2, 4], hang: [['kelpR', 3], ['kelpC', 1]], hangN: [3, 5], r0: 1.2, r1: 1.7, wMax: 4.5 });
    if (P.chance(0.2 * e)) boulderPatch(P, s, P.side(), R, 1, undefined, 1.4, 3.0);
  });
}

function canyon(P, s0, s1, F) {
  const coralOk = F.coral > 0.25, glowOk = F.glowflora > 0.45, kelpOk = F.kelp > 0.2;
  const crown = glowOk ? GLOW_POOL.concat([['spikes', 1]]) : coralOk ? CROWN_POOL : [['spikes', 2], ['boulderA', 1]];
  const growth = glowOk ? [['mush', 2], ['crystal', 2], ['orb', 1.5]] : coralOk ? GROWTH_POOL : [['fanA', 1], ['stagA', 1]];
  walk(P, s0, s1, 5.2, (s, e) => {
    const R = P.R(s);
    for (const side of [-1, 1]) {
      if (P.chance(0.14)) continue;   // gap to see the sea
      stack(P, s + P.range(-2, 2), side, {
        r0: 1.12, r1: 1.5, angMin: -0.55, angMax: 0.5, wMax: 6.5, pillars: ['pillarA', 'pillarA', 'pillarB', 'mesa'], topY: (f, RR) => f.pos.y + RR * P.range(0.35, 1.6),
        crown, crownScale: [1.2, 2.2], crownN: [1, 3],
        growth, growthN: [2, 5], growthScale: [1.1, 2.1], hang: kelpOk ? [['kelpR', 1]] : null, hangN: [0, 2],
      });
      // second row (silhouettes)
      if (P.chance(0.6)) stack(P, s + P.range(-3, 3), side, {
        r0: 1.7, r1: 2.6, angMin: -0.3, angMax: 0.35, wMax: 8, topY: (f, RR) => f.pos.y + RR * P.range(0.9, 2.3),
        pillars: ['pillarB', 'pillarA', 'mesa'], crown, crownScale: [1.5, 3], crownN: [0, 2], growth: null,
      });
    }
    // overhanging mesa rocks and rubble
    if (P.chance(0.35 * e)) stack(P, s, P.side(), { pillars: ['mesa'], r0: 1.25, r1: 1.7, angMin: -0.5, angMax: 0.2, wMax: 5.5, topY: (f, RR) => f.pos.y + RR * P.range(-0.4, 0.5), crown, crownScale: [1.0, 1.8], crownN: [1, 3], growth, growthN: [2, 4] });
    boulderPatch(P, s, P.side(), R, P.n(1.8 * e), undefined, 1.4, 4.0);
    if (P.chance(0.5)) {
      const key = P.pickW(coralOk ? CORAL_POOL : GLOW_POOL);
      P.onFloor(key, s, P.side() * R * P.range(0.3, 1.8), 0, { scale: coralOk ? coralScale(P, key) : P.range(1, 2) });
    }
    if (glowOk && P.chance(0.5)) glowScatter(P, s, R, P.n(1.5));
  });
}

function cavern(P, s0, s1, F) {
  walk(P, s0, s1, 9, (s, e) => {
    const R = P.R(s), f = P.frame(s);
    // roof slab(s)
    const nSlab = P.chance(0.7) ? 1 + (P.chance(0.3) ? 1 : 0) : 0;
    for (let k = 0; k < nSlab; k++) {
      const ang = P.range(0.5, PI - 0.5), rad = R * P.range(1.18, 1.5);
      const p = P.polar(s, ang, rad), sc = P.range(1.6, 3.0);
      const dir = P.dirAt(ang), up = [dir.x * 0.5, 0.5 + dir.y * 0.5, dir.z * 0.5];
      const cx = p.x, cy = p.y, cz = p.z;
      if (P.spawn('slab', cx, cy, cz, { scale: sc, sy: sc * P.range(1.0, 1.5), up, s, major: true, shrink: 'all' })) {
        // stalactites hanging from the underside
        const ns = P.n(P.range(2, 5));
        for (let i = 0; i < ns; i++) {
          const a = P.rnd() * TAU, d = Math.sqrt(P.rnd()) * 4.2 * sc * 0.7;
          P.spawn(P.pick(['spikes', 'spikes', 'spireB']), cx + Math.cos(a) * d, cy - 1.0 * sc * 0.8, cz + Math.sin(a) * d, { scale: P.range(1.4, 2.8), up: [0, -1, 0], s });
        }
        // a supporting pillar at the slab's outer end
        if (P.chance(0.5)) {
          const side = Math.cos(ang) >= 0 ? 1 : -1;
          const q = P.polar(s, side > 0 ? P.range(-0.1, 0.3) : PI - P.range(-0.1, 0.3), R * P.range(1.25, 1.7));
          P.pillar(P.pick(['pillarA', 'pillarB']), q.x, q.z, q.y + R * P.range(0.2, 0.7), s, { wMax: 5 });
        }
      }
    }
    // side walls
    for (const side of [-1, 1]) {
      if (P.chance(0.3)) continue;
      stack(P, s + P.range(-3, 3), side, {
        r0: 1.15, r1: 1.55, angMin: -0.5, angMax: 0.7, wMax: 6, topY: (ff, RR) => ff.pos.y + RR * P.range(0.3, 1.2),
        crown: GLOW_POOL.concat([['spikes', 1.5], ['crystal', 1]]), crownN: [1, 3], growth: [['mush', 2], ['crystal', 2], ['orb', 1]], growthN: [2, 5], growthScale: [0.9, 1.7],
      });
    }
    boulderPatch(P, s, P.side(), R, P.n(1.5), undefined, 1.0, 2.8);
    glowScatter(P, s, R, P.n(2.2 * (0.4 + 0.6 * F.glowflora)));
  });
}

function arch(P, s0, s1, F) {
  const len = s1 - s0, spacing = 40;
  const cnt = Math.max(1, Math.floor(len / spacing));
  const biomeId = P.biome.id;
  for (let k = 0; k < cnt; k++) {
    const s = s0 + (k + 0.5) * (len / cnt) + P.range(-3, 3);
    const R = P.R(s), f = P.frame(s);
    const thick = 0.13, scBase = 1.27 * R / (1 - 1.35 * thick) * 1.03;
    const useRib = P.has('ribArc') && (biomeId === 'fleet' ? P.chance(0.7) : false);
    const segKey = useRib ? 'ribArc' : null;
    const sc = (useRib ? 1.34 * R / 0.9 : scBase) * P.range(0.97, 1.08);
    const nSeg = 7, start = -0.75 + P.range(-0.1, 0.1), step = (PI * 1.45) / nSeg;
    const m = new THREE.Matrix4(), mb = new THREE.Matrix4(), mr = new THREE.Matrix4(), ms = new THREE.Matrix4();
    mb.makeBasis(f.right.clone(), f.up.clone(), f.tangent.clone());
    const ringOut = [];
    for (let i = 0; i < nSeg; i++) {
      const phi = start + i * step;
      const key = segKey || (i % 2 ? 'arcB' : 'arcA');
      mr.makeRotationZ(phi);
      const sz = sc * (0.85 + 0.3 * P.rnd()) * (segKey ? 0.5 : 1);
      ms.makeScale(sc, sc, sz);
      m.copy(mb).multiply(mr).multiply(ms);
      m.setPosition(f.pos.x, f.pos.y, f.pos.z);
      P.spawnM(key, m, s, { major: true, color: P.colorFor(P.variants[P.idx[key]], s, 0) });
      ringOut.push(phi);
    }
    // legs down to the seabed where the ring ends float above it
    for (const phi of [start, start + nSeg * step]) {
      const a = phi + (phi > 1 ? -0.2 : 0.2);
      const p = P.polar(s, a, sc * 0.98);
      const px = p.x, pz = p.z, py = p.y;
      if (py - P.floorY(px, pz) > 2.5) P.pillar('pillarA', px, pz, py + 0.5, s, { w: thick * sc * 1.15, check: false, lean: 0.02, major: true });
    }
    // chunky blocks + growth riding the ring
    const nb = P.n(P.range(3, 6));
    for (let i = 0; i < nb; i++) {
      const phi = start + P.rnd() * (nSeg * step), rr = sc * P.range(0.96, 1.08);
      const p = P.polar(s, phi, rr), x = p.x, y = p.y, z = p.z;
      P.spawn(P.pick(['boulderA', 'boulderB', 'boulderC']), x, y, z, { scale: P.range(1.6, 3.4) * clamp01(R / 16 + 0.3), up: [0, 1, 0], s, margin: 1.0 });
    }
    const ng = P.n(P.range(5, 10) * (0.3 + 0.7 * F.coral));
    for (let i = 0; i < ng; i++) {
      const phi = start + P.rnd() * (nSeg * step), rr = sc * P.range(1.05, 1.25);
      const p = P.polar(s, phi, rr), x = p.x, y = p.y, z = p.z, d = P.dirAt(phi);
      const key = P.pickW(GROWTH_POOL.concat([['stagA', 2], ['table', 1.2]]));
      P.spawn(key, x, y, z, { scale: coralScale(P, key) * 0.9, up: [d.x * 0.6, d.y * 0.6 + 0.5, d.z * 0.6], s });
    }
    if (F.kelp > 0.2 && P.chance(0.7)) for (let i = 0; i < 3; i++) {
      const phi = start + P.range(0.2, 0.9) * (nSeg * step), rr = sc * 1.0, p = P.polar(s, phi, rr);
      P.spawn(P.pick(['kelpR', 'kelpC']), p.x, p.y - 0.4, p.z, { scale: P.range(0.7, 1.3), up: [0, -1, 0], s });
    }
    if (F.glowflora > 0.6) glowScatter(P, s, R, 3);
  }
  // floor dressing between rings
  walk(P, s0, s1, 7, (s, e) => {
    const R = P.R(s);
    const key = P.pickW(CORAL_POOL);
    if (F.coral > 0.3) P.onFloor(key, s, P.side() * R * P.range(0.4, 1.9), 0, { scale: coralScale(P, key) });
    boulderPatch(P, s, P.side(), R, P.n(0.8), undefined, 1, 2.4);
  });
}

function wreck(P, s0, s1, F) {
  const len = s1 - s0;
  const nShips = Math.max(2, Math.round(len / 44));
  for (let k = 0; k < nShips; k++) {
    const s = s0 + (k + 0.5) * (len / nShips) + P.range(-6, 6);
    placeShip(P, s, k % 2 ? 1 : -1, P.range(1.15, 1.8));
    if (P.chance(0.55)) placeShip(P, s + P.range(-25, 25), P.chance(0.5) ? 1 : -1, P.range(2.0, 3.2), true);
  }
  walk(P, s0, s1, 5, (s, e) => {
    const R = P.R(s);
    // debris, anchors, cannons
    if (P.chance(0.8 * e)) P.onFloor(P.pickW([['debrisA', 3], ['debrisB', 3], ['cannon', 1.2], ['anchor', 1.2]]), s, P.side() * R * P.range(0.5, 2.0), 0, { scale: P.range(1.4, 2.4), tilt: 0.7 });
    if (P.chance(0.2 * e) && P.has('net')) P.onFloor('net', s, P.side() * R * P.range(1.2, 1.9), 0, { scale: P.range(1.2, 1.9) });
    boulderPatch(P, s, P.side(), R, P.n(1.1 * (0.4 + F.rocks)), undefined, 1.4, 3.4);
    if (P.chance(0.3 * (0.3 + F.kelp))) P.onFloor(P.pick(['kelpC', 'kelpR', 'grassT']), s, P.side() * R * P.range(0.8, 2.2), 0, { scale: P.range(0.9, 1.6) });
    if (P.chance(0.25 * (0.3 + F.coral))) { const key = P.pickW(CORAL_POOL); P.onFloor(key, s, P.side() * R * P.range(0.8, 2.2), 0, { scale: coralScale(P, key) }); }
    if (P.chance(0.12)) stack(P, s, P.side(), { pillars: ['pillarB'], crown: null, growth: [['fanA', 1.5], ['anem', 1], ['stagA', 1]], growthN: [1, 3], hang: [['kelpR', 1], ['kelpC', 1]], hangN: [1, 3], r0: 1.6, r1: 2.3, wMax: 4.5, topY: (f, RR) => f.pos.y + RR * P.range(-0.5, 0.3) });
    if (F.glowflora > 0.15 && P.chance(0.5)) glowScatter(P, s, R, P.n(1.2), { pool: [['orb', 3], ['mush', 2], ['tendril', 1]] });
  });
}

/** a ship resting on a rock shelf at roughly corridor height (much more visible than one on the deep seabed) */
function placeShelfShip(P, s, side, latMul, key, th, sc) {
  const R = P.R(s), f = P.frame(s), V = P.variants[P.idx[key]];
  const lat = side * R * latMul, fwd = P.range(-6, 6);
  const x = f.pos.x + f.right.x * lat + f.tangent.x * fwd, z = f.pos.z + f.right.z * lat + f.tangent.z * fwd;
  const yT = f.pos.y - R * P.range(0.35, 0.95), fy = P.floorY(x, z);
  if (yT - fy < 7) return false;
  const mk = P.mark();
  const sy = 2.0, sxz = Math.max(1.5, (V.len * sc * 0.62) / 5.0);        // slab local half-length is ~5.5 -> cover the hull
  const slabY = yT - 1.04 * sy;
  if (!P.spawn('slab', x, slabY, z, { sx: sxz, sy, sz: sxz * 0.8, rot: [0, th, 0], s, major: true, shrink: 'none', margin: 1.0 })) { P.rollback(mk); return false; }
  // two legs to the seabed under the shelf
  const ca = Math.cos(th), sa = -Math.sin(th);
  let legs = 0;
  for (const k of [-0.55, 0.5]) {
    const lx = x + ca * k * sxz * 5.2, lz = z + sa * k * sxz * 5.2;
    const r = P.pillar(P.pick(['pillarA', 'pillarB']), lx, lz, slabY + 0.6, s, { w: P.range(2.8, 4.2), wMax: 5, lean: 0.03 });
    if (r.ok) legs++;
  }
  if (!legs) { P.rollback(mk); return false; }
  const roll = P.range(0.06, 0.28) * (P.chance(0.5) ? 1 : -1), pitch = P.range(-0.1, 0.1);
  if (!P.spawn(key, x, yT + (V.sink ?? -2.4) * sc * 0.55, z, { scale: sc, rot: [roll, th, pitch], s, major: true, check: true, shrink: 'none', margin: 1.0 })) { P.rollback(mk); return false; }
  // cargo on the shelf
  for (let i = 0; i < P.n(P.range(1, 3)); i++) {
    const o = P.range(-0.8, 0.8) * sxz * 5, w = P.range(-3, 3);
    P.spawn(P.pickW([['debrisA', 2], ['debrisB', 2], ['cannon', 1]]), x + ca * o - sa * w * 0, yT + 0.4, z + sa * o + ca * w * 0, { scale: P.range(1.2, 2), up: [0, 1, 0], s });
  }
  return true;
}

function placeShip(P, s, side, latMul, far = false) {
  const R = P.R(s), f = P.frame(s);
  const key = P.pickW([['shipA', 3], ['shipB', 2.4], ['shipC', 1.8], ['shipD', 1.8]]);
  if (!P.has(key)) return false;
  const V = P.variants[P.idx[key]], len = V.len || 30;
  // heading: roughly along the track, sometimes crossed
  const th0 = Math.atan2(-f.tangent.z, f.tangent.x);
  if (!far && P.chance(0.6)) {
    for (let tr = 0; tr < 3; tr++) {
      const th = th0 + (P.chance(0.2) ? PI * 0.5 * (P.chance(0.5) ? 1 : -1) : 0) + P.range(-0.4, 0.4);
      if (placeShelfShip(P, s, side, latMul + 0.3 + tr * 0.2, key, th, P.range(0.8, 1.15))) return true;
    }
  }
  for (let tr = 0; tr < 4; tr++) {
    const lat = side * R * (latMul + tr * 0.22);
    const fwd = P.range(-6, 6);
    const x = f.pos.x + f.right.x * lat + f.tangent.x * fwd, z = f.pos.z + f.right.z * lat + f.tangent.z * fwd;
    const fy = P.floorY(x, z);
    const th = th0 + (P.chance(0.28) ? PI * 0.5 * (P.chance(0.5) ? 1 : -1) : 0) + P.range(-0.45, 0.45);
    const roll = P.range(0.12, 0.6) * (P.chance(0.5) ? 1 : -1), pitch = P.range(-0.18, 0.18);
    const sc = far ? P.range(1.2, 1.7) : P.range(0.95, 1.4);
    // slightly buried: keel at ~35% of the hull depth below the floor
    if (P.spawn(key, x, fy + (V.sink ?? 2.0) * sc, z, { scale: sc, rot: [roll, th, pitch], s, major: true, check: true, shrink: 'none', margin: 1.2 })) {
      // debris + life around the hull
      const nd = P.n(P.range(2, 4));
      for (let i = 0; i < nd; i++) P.onFloor(P.pickW([['debrisA', 2], ['debrisB', 2], ['cannon', 1], ['anchor', 1]]), s, lat + P.range(-9, 9), P.range(-len * 0.5, len * 0.5), { scale: P.range(1, 1.8), tilt: 0.7 });
      if (P.has('kelpC') && P.chance(0.7)) for (let i = 0; i < 2; i++) P.onFloor(P.pick(['kelpC', 'kelpR']), s, lat + P.range(-6, 6), P.range(-len * 0.4, len * 0.4), { scale: P.range(0.9, 1.5) });
      return true;
    }
  }
  return false;
}

function vents(P, s0, s1, F) {
  walk(P, s0, s1, 5, (s, e) => {
    const R = P.R(s);
    // tube worm clusters + mineral crusts (the hydrothermal oasis)
    if (P.chance(0.7 * e)) patch(P, s, 'worm', P.n(P.range(2, 5)), P.side() * R * P.range(0.5, 1.8), P.range(2, 5), 1.0, 1.8);
    if (P.chance(0.45 * e)) P.onFloor('crust', s, P.side() * R * P.range(0.4, 1.8), 0, { scale: P.range(1.4, 3.0), tilt: 0.8 });
    if (P.chance(0.5 * e)) P.onFloor('chimney', s, P.side() * R * P.range(0.9, 2.1), P.range(-3, 3), { scale: P.range(1.1, 2.2), tilt: 0.3, major: false });
    boulderPatch(P, s, P.side(), R, P.n(1.3 * e), undefined, 1.0, 3.0);
    if (P.chance(0.55)) glowScatter(P, s, R, P.n(1.8));
    if (P.chance(0.45 * e)) stack(P, s, P.side(), {
      r0: 1.2, r1: 1.9, angMin: -0.5, angMax: 0.45, wMax: 6, topY: (f, RR) => f.pos.y + RR * P.range(0.0, 1.1),
      crown: [['spireA', 2], ['spireB', 1], ['crystal', 1.4], ['mush', 1]], crownScale: [1.2, 2.6], crownN: [1, 2], growth: [['worm', 2], ['crystal', 1.4], ['mush', 1.2]], growthN: [1, 4], growthScale: [0.9, 1.6],
    });
    if (P.chance(0.18 * e)) { const side = P.side(); P.onFloor('tendril', s, side * R * P.range(0.8, 2.2), 0, { scale: P.range(1.2, 2.4) }); }
  });
}

function skim(P, s0, s1, F) {
  walk(P, s0, s1, 3.4, (s, e) => {
    const R = P.R(s);
    const n = P.n(4.6 * e);
    for (let i = 0; i < n; i++) {
      const side = P.side(), lat = side * R * P.range(0.0, 1.8);
      const key = P.pickW([['grass', 3], ['grassT', 1.2], ['anem', 1.6], ['brain', 1.2], ['mound', 1.2], ['finger', 1], ['stagA', 1.2], ['fanA', 1], ['boulderA', 1.2], ['whip', 0.8]]);
      const rock = key.startsWith('boulder');
      P.onFloor(key, s, lat, P.range(-2, 2), { scale: rock ? P.range(0.7, 1.5) : key.startsWith('grass') ? P.range(0.9, 1.7) : P.range(0.9, 1.8) });
    }
    if (P.chance(0.25 * e)) patch(P, s, 'anem', P.n(P.range(4, 8)), P.side() * R * P.range(0.0, 1.5), 3, 0.8, 1.3);
    if (P.chance(0.3 * e)) boulderPatch(P, s, P.side(), R, 1, undefined, 0.6, 1.4);
    if (F.glowflora > 0.5 && P.chance(0.4)) glowScatter(P, s, R, 1);
  });
}

function open(P, s0, s1, F) {
  const hasWreck = F.wrecks > 0.3;
  walk(P, s0, s1, 7.5, (s, e) => {
    const R = P.R(s);
    if (F.coral > 0.1 && P.chance(0.55 * (0.2 + F.coral))) { const key = P.pickW(CORAL_POOL); P.onFloor(key, s, P.side() * R * P.range(0.5, 2.1), 0, { scale: coralScale(P, key) * (F.coral > 0.5 ? 1 : 0.9) }); }
    if (F.kelp > 0.1 && P.chance(0.6 * (0.2 + F.kelp))) P.onFloor(P.pickW([['kelpR', 2], ['kelpS', 2], ['kelpC', 1.5], ['grassT', 1]]), s, P.side() * R * P.range(0.8, 2.3), 0, { scale: P.range(0.9, 1.7), tilt: 0.2 });
    if (F.rocks > 0.1) boulderPatch(P, s, P.side(), R, P.n(1.1 * (0.3 + F.rocks)), undefined, 1.0, 2.8);
    if (F.rocks > 0.25 && P.chance(0.26 * F.rocks)) stack(P, s, P.side(), {
      pillars: F.wrecks > 0.3 ? ['pillarB', 'mesa'] : ['pillarA', 'pillarB'], r0: 1.4, r1: 2.3, angMin: -0.35, angMax: 0.4, wMax: 5, topY: (f, RR) => f.pos.y + RR * P.range(-0.3, 1.1),
      crown: F.glowflora > 0.6 ? GLOW_POOL.concat([['spikes', 1.5]]) : (F.coral > 0.3 ? CROWN_POOL : [['spikes', 1], ['boulderA', 1]]), crownN: [1, 3], growth: F.coral > 0.3 ? GROWTH_POOL : null, growthN: [1, 4],
    });
    if (F.glowflora > 0.2 && P.chance(0.6 * F.glowflora)) glowScatter(P, s, R, P.n(1.4 * (0.3 + F.glowflora)));
    if (hasWreck && P.chance(0.2 * F.wrecks)) placeShip(P, s, P.side(), P.range(1.7, 3.2), true);
    if (hasWreck && P.chance(0.5)) P.onFloor(P.pickW([['debrisA', 2], ['debrisB', 2], ['cannon', 1], ['anchor', 1]]), s, P.side() * R * P.range(0.9, 2.4), 0, { scale: P.range(1.0, 1.8), tilt: 0.7 });
  });
}

const COMPOSERS = { reef, forest, canyon, cavern, arch, wreck, vents, skim, open };

/** universal low-density dressing (everywhere) so section borders never look bare */
function ambient(P, F) {
  const L = P.L;
  walk(P, 0, L, 9, (s) => {
    const R = P.R(s);
    if (F.coral > 0.08 && P.chance(0.35 * F.coral)) { const key = P.pickW(CORAL_POOL); P.onFloor(key, s, P.side() * R * P.range(0.6, 2.2), 0, { scale: coralScale(P, key) }); }
    if (F.rocks > 0.08 && P.chance(0.5 * F.rocks)) boulderPatch(P, s, P.side(), R, 1, undefined, 0.9, 2.4);
    if (F.kelp > 0.08 && P.chance(0.3 * F.kelp)) P.onFloor(P.pickW([['kelpC', 2], ['grassT', 1], ['kelpR', 1]]), s, P.side() * R * P.range(0.5, 2.2), 0, { scale: P.range(0.8, 1.5), tilt: 0.2 });
    if (F.glowflora > 0.2 && P.chance(0.45 * F.glowflora)) glowScatter(P, s, R, 1);
  });
}

export function generate(ctx, env, variants, seed) {
  const P = new Placer(ctx, env, variants, seed);
  const F = ctx.biome.features || {};
  const track = ctx.track, L = track.length;
  const F2 = { coral: F.coral ?? 0.5, kelp: F.kelp ?? 0.3, rocks: F.rocks ?? 0.4, wrecks: F.wrecks ?? 0, arches: F.arches ?? 0.3, vents: F.vents ?? 0, glowflora: F.glowflora ?? 0.1 };
  // segments: sections + the gaps between them (type 'open')
  const secs = track.sections.slice().sort((a, b) => a.s0 - b.s0);
  const segs = [];
  let cur = 0;
  for (const sec of secs) {
    if (sec.s0 > cur + 8) segs.push({ type: 'open', s0: cur, s1: sec.s0 });
    segs.push({ type: sec.type, s0: sec.s0, s1: Math.min(sec.s1, L) });
    cur = Math.max(cur, sec.s1);
  }
  if (cur < L - 8) segs.push({ type: 'open', s0: cur, s1: L });
  for (const seg of segs) (COMPOSERS[seg.type] || open)(P, seg.s0, seg.s1, F2);
  ambient(P, F2);
  P.segs = segs;
  return P;
}
