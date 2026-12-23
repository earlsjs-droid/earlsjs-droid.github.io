// flora_wreck.js — sunken ships and ship debris for the DEEPWAKE flora (procedural, rust + verdigris palette from biome.palette.metal).
//
// Ships are lofted hulls (+ broken ribs, planks, deck, masts, funnels, turrets, cannons, glowing portholes). Local frame: hull
// along +X (bow at +X), Y up with the keel at y = 0 and the deck near y = H, Z = beam. Variants are registered through add().
import * as THREE from 'three';
import { GB, tube, ribbon, blob, lathe, box, torus, disc, makeNoise3, mulberry32, clamp01, lerp, smooth, mix3, bendPath, palAt, TAU } from './flora_geo.js';

const HDR = 2.6;
const mTRS = (px, py, pz, ry = 0, sx = 1, sy = sx, sz = sx, rx = 0, rz = 0) => {
  const m = new THREE.Matrix4();
  m.compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
  return m;
};

/** rust / verdigris / brass patches with vertical streaking and darker, barnacled underbody */
function metalColor(env, x, y, z, ny, hN, seed, wear = 1) {
  const M = env.P.metal;
  const n1 = env.noise(x * 0.16 + seed, y * 0.45, z * 0.16) * 0.5 + 0.5;       // patch field (stretched in y: streaks)
  const n2 = env.noise(x * 0.9, y * 0.9 + 4, z * 0.9 + seed) * 0.5 + 0.5;
  // palette layout (fleet): 0 rust, 1 orange, 2/3 verdigris, 4 steel, 5 brass; other biomes just index around
  const c = n1 < 0.42 ? palAt(M, 0.0 + 0.2 * n1) : n1 < 0.72 ? palAt(M, 0.4 + 0.4 * n2) : palAt(M, 0.62 + 0.3 * n2);
  let k = (0.52 + 0.55 * clamp01(hN)) * (0.82 + 0.3 * n2);
  const base = [c[0] * k, c[1] * k, c[2] * k];
  const lowN = smooth(0.35, 0.0, hN);                                          // barnacle / silt crust on the lower hull
  return mix3(base, [0.36 * 1.0, 0.33, 0.28], lowN * 0.55 * wear);
}

/** piecewise-smooth interpolation through knots [[u, v], ...] */
function knotsAt(K, u) {
  if (u <= K[0][0]) return K[0][1];
  for (let i = 0; i < K.length - 1; i++) {
    if (u <= K[i + 1][0]) { const t = (u - K[i][0]) / (K[i + 1][0] - K[i][0]), s = t * t * (3 - 2 * t); return lerp(K[i][1], K[i + 1][1], s); }
  }
  return K[K.length - 1][1];
}

/**
 * Lofted hull. o: { L, B, H, u0, u1 (hull fraction kept), damage 0..1, cut: 'none'|'u0'|'u1' (ragged break side), ribs }
 * returns { gb, stations, x(u) }
 */
function hullBuilder(env, seed, o) {
  const r = mulberry32(seed), n = makeNoise3(seed + 17), gb = new GB();
  const { L, B, H } = o, u0 = o.u0 ?? 0, u1 = o.u1 ?? 1, damage = o.damage ?? 0.4;
  const NS = o.NS || 14, NA = 9;
  const wK = [[0, 0.58], [0.07, 0.78], [0.3, 0.99], [0.55, 1.0], [0.78, 0.8], [0.92, 0.42], [1, 0.03]];
  const sK = [[0, 1.02], [0.3, 0.93], [0.6, 0.95], [0.85, 1.03], [1, 1.2]];
  const kK = [[0, 0.22], [0.2, 0.05], [0.7, 0.05], [1, 0.38]];
  const xOf = (u) => (u - 0.5) * L;
  const st = [];
  for (let i = 0; i <= NS; i++) {
    const u = lerp(u0, u1, i / NS), w = B * knotsAt(wK, u), s = H * knotsAt(sK, u), k = H * knotsAt(kK, u);
    const ring = [];
    for (let j = 0; j < NA; j++) {
      const a = (j / (NA - 1)) * Math.PI, cz = Math.cos(a), ac = Math.abs(cz);
      const z = w * cz * (0.96 + 0.04 * Math.sin(a)), y = k + (s - k) * Math.pow(ac, 1.45);
      ring.push([xOf(u), y, z]);
    }
    st.push({ u, w, s, k, ring });
  }
  const cutEnd = o.cut || 'none';
  const holeAt = (x, y, z, ac, i) => {
    let d = damage * (0.25 + 0.9 * ac * ac);                       // more damage towards the deck edge
    if (cutEnd === 'u0') d += 1.2 * smooth(0.3, 0, i / NS);
    if (cutEnd === 'u1') d += 1.2 * smooth(0.7, 1, i / NS);
    return n(x * 0.21 + 3, y * 0.4, z * 0.21) * 0.5 + 0.5 < d * 0.55;
  };
  // outer planking
  const vi = st.map((S) => S.ring.map((p, j) => {
    const hN = clamp01((p[1] - S.k) / Math.max(S.s - S.k, 0.1));
    const c = metalColor(env, p[0], p[1], p[2], 0.2, hN, seed);
    return gb.v(p[0], p[1], p[2], c[0], c[1], c[2], j / (NA - 1), S.u, 0);
  }));
  for (let i = 0; i < NS; i++) for (let j = 0; j < NA - 1; j++) {
    const S = st[i], ac = Math.abs(Math.cos(((j + 0.5) / (NA - 1)) * Math.PI));
    if (holeAt(S.ring[j][0], S.ring[j][1], S.ring[j][2], ac, i)) continue;
    gb.q(vi[i][j], vi[i + 1][j], vi[i + 1][j + 1], vi[i][j + 1]);
  }
  // ribs: flat bands slightly proud of the hull, standing taller than the planks at the deck edge
  for (let i = 0; i <= NS; i += (o.ribStep || 2)) {
    const S = st[i], path = S.ring.map((p, j) => {
      const a = (j / (NA - 1)) * Math.PI;
      const out = 0.16 + 0.1 * Math.abs(Math.cos(a));
      return [p[0], p[1] + (Math.abs(Math.cos(a)) > 0.9 ? 0.3 : 0), p[2] + Math.sign(Math.cos(a) || 1) * out * Math.abs(Math.cos(a)) + 0 * out];
    });
    const rc = 0.5 + 0.5 * n(i * 1.3, 0, seed);
    ribbon(gb, path, { width: 0.34, widthDir: [1, 0, 0], color: (t) => { const c = metalColor(env, path[0][0], 2 + t * 6, 0, 0.4, 0.8, seed + 1, 0.2); return [c[0] * 0.9, c[1] * 0.9, c[2] * 0.9]; } });
    // rib tips stand up past the deck edge on a few stations (broken rib cage look)
    for (const sgn of [1, -1]) {
      const p = S.ring[sgn > 0 ? 0 : NA - 1], up = 0.8 + 2.4 * r() * (damage + 0.3);
      if (r() < 0.55 + damage * 0.4 && !(cutEnd === 'u0' && i < 2)) tube(gb, [[p[0], p[1] - 0.2, p[2]], [p[0], p[1] + up * 0.5, p[2] - sgn * 0.12], [p[0] + (r() - 0.5) * 0.3, p[1] + up, p[2] - sgn * 0.3]], { radius: (t) => 0.14 - 0.05 * t, sides: 4, cap: 'tip', color: () => metalColor(env, p[0], p[1] + 2, p[2], 0.5, 0.9, seed + 3, 0.3) });
    }
  }
  // deck (some planks collapsed)
  for (let i = 0; i < NS; i++) {
    const a = st[i], b = st[i + 1];
    if ((n(a.ring[0][0] * 0.3, 7, seed) * 0.5 + 0.5) < damage * 0.5 + (cutEnd === 'u1' && i > NS * 0.65 ? 0.5 : 0) + (cutEnd === 'u0' && i < NS * 0.35 ? 0.5 : 0)) continue;
    const dk = (c) => { const k = 0.7 + 0.18 * (i % 2); return [c[0] * k, c[1] * k, c[2] * k]; };
    const col = dk(palAt(env.P.metal, 0.15 + 0.1 * n(i, 1, seed)));
    const y0 = a.s - 0.35, y1 = b.s - 0.35;
    const p = [gb.v(a.ring[0][0], y0, a.ring[0][2] * 0.95, col[0], col[1], col[2]), gb.v(a.ring[0][0], y0, -a.ring[0][2] * 0.95, col[0], col[1], col[2]), gb.v(b.ring[0][0], y1, -b.ring[0][2] * 0.95, col[0], col[1], col[2]), gb.v(b.ring[0][0], y1, b.ring[0][2] * 0.95, col[0], col[1], col[2])];
    gb.q(p[0], p[1], p[2], p[3]);
  }
  return { gb, st, xOf, r, n, L, B, H, NS };
}

/** glowing portholes along the hull sides */
function addPortholes(env, h, density = 0.7) {
  const { gb, st, r } = h;
  const hue = env.P.glowA, k = HDR;
  for (let i = 1; i < st.length - 1; i++) {
    if (r() > density) continue;
    const S = st[i];
    for (const sgn of [1, -1]) {
      if (r() < 0.4) continue;
      const a = sgn > 0 ? 0.28 : Math.PI - 0.28, cz = Math.cos(a), ac = Math.abs(cz);
      const y = S.k + (S.s - S.k) * Math.pow(ac, 1.45) * 0.97, z = S.w * cz;
      disc(gb, S.ring[0][0], y, z + sgn * 0.25, 0, 0, sgn, 0.32, [hue[0] * k, hue[1] * k, hue[2] * k], 1, 7);
    }
  }
}

const darkMetal = (env, t = 0.4) => { const c = palAt(env.P.metal, t); return [c[0] * 0.45, c[1] * 0.45, c[2] * 0.45]; };
const rustCol = (env, x, y, z, seed, hN = 0.7) => metalColor(env, x, y, z, 0.3, hN, seed);

function addMast(env, h, x, deckY, hh, lean, seed, yards = 2) {
  const { gb, r } = h;
  const a = r() * TAU, lx = Math.cos(a) * lean, lz = Math.sin(a) * lean;
  const pts = [[x, deckY - 0.5, 0], [x + lx * hh * 0.3, deckY + hh * 0.35, lz * hh * 0.3], [x + lx * hh * 0.7, deckY + hh * 0.7, lz * hh * 0.7], [x + lx * hh, deckY + hh, lz * hh]];
  tube(gb, pts, { radius: (t) => 0.34 - 0.18 * t, sides: 5, cap: 'tip', color: (t) => metalColor(env, x, deckY + t * hh, 0, 0.5, 0.6 + 0.3 * t, seed, 0.2) });
  for (let y = 0; y < yards; y++) {
    const t = 0.45 + y * 0.3, c = pts[Math.min(3, Math.round(t * 3))], len = (5.5 - y * 1.5) * (0.7 + 0.5 * r()), tilt = (r() - 0.5) * 0.4;
    tube(gb, [[c[0] + 0.0, c[1] + tilt * 2, c[2] - len], [c[0], c[1], c[2]], [c[0], c[1] - tilt * 2, c[2] + len]], { radius: 0.14, sides: 4, cap: 'tip', color: () => darkMetal(env, 0.1) });
    // ragged sail remains
    if (r() < 0.6) ribbon(gb, [[c[0], c[1] - 0.2, c[2] - len * 0.8], [c[0] + 0.2, c[1] - len * 0.5, c[2] - len * 0.6], [c[0] - 0.1, c[1] - len * 0.9, c[2] - len * 0.4]], { width: 0.5, widthDir: [0, 0, 1], color: (t) => [0.62 - 0.2 * t, 0.58 - 0.2 * t, 0.5 - 0.2 * t] });
  }
}

function addFunnel(env, h, x, deckY, rad, ht, seed) {
  const { gb } = h;
  lathe(gb, [[rad * 1.0, deckY - 0.4], [rad * 0.95, deckY + ht * 0.5], [rad * 0.88, deckY + ht], [rad * 0.8, deckY + ht + 0.15]], {
    sides: 10, capTop: false, center: [x, 0],
    color: (t, a) => rustCol(env, x + Math.sin(a * TAU) * 2, deckY + t * ht, Math.cos(a * TAU) * 2, seed, 0.6 + 0.3 * t),
  });
}

function addCannons(env, h, deckY, count, seed) {
  const { gb, st, r } = h;
  for (let i = 0; i < count; i++) {
    const S = st[Math.min(st.length - 2, 2 + Math.floor((i / count) * (st.length - 4)))];
    for (const sgn of [1, -1]) {
      if (r() < 0.3) continue;
      const y = S.k + (S.s - S.k) * 0.7, x = S.ring[0][0] + (r() - 0.5) * 0.6, z0 = sgn * (S.w * 0.88);
      tube(gb, [[x, y, z0 - sgn * 0.8], [x, y + 0.02, z0 + sgn * 0.6], [x, y + 0.05, z0 + sgn * 1.7]], { radius: (t) => 0.26 - 0.07 * t, sides: 5, cap: 'flat', color: () => darkMetal(env, 0.0) });
    }
  }
}

function pointedCol(env, seed, t = 0.3) { return rustCol(env, seed, 3, 0, seed, t); }

// ---------------------------------------------------------------------------------------------------------------
// ship variants
// ---------------------------------------------------------------------------------------------------------------
function galleon(env, seed) {
  const h = hullBuilder(env, seed, { L: 38, B: 7.2, H: 8.2, damage: 0.45, ribStep: 2 });
  const { gb, r, H } = h;
  addPortholes(env, h, 0.55);
  addCannons(env, h, H, 6, seed);
  addMast(env, h, 2, H, 13 + r() * 4, 0.18, seed, 2);
  addMast(env, h, -7, H, 16 + r() * 4, 0.12, seed + 1, 2);
  addMast(env, h, 11, H, 7 + r() * 3, 0.35, seed + 2, 1);
  // stern castle
  box(gb, -19, H - 0.4, -4.2, -11, H + 3.4, 4.2, rustCol(env, 3, 3, 3, seed, 0.8));
  box(gb, -18.2, H + 3.4, -3.8, -11.8, H + 3.8, 3.8, darkMetal(env, 0.3));
  disc(gb, -19.1, H + 1.7, -1.6, -1, 0, 0, 0.5, [env.P.glowA[0] * HDR, env.P.glowA[1] * HDR, env.P.glowA[2] * HDR], 1, 7);
  disc(gb, -19.1, H + 1.7, 1.6, -1, 0, 0, 0.5, [env.P.glowA[0] * HDR, env.P.glowA[1] * HDR, env.P.glowA[2] * HDR], 1, 7);
  // bowsprit
  tube(gb, [[19, H - 0.5, 0], [22.5, H + 0.7, 0], [27, H + 2.4, 0]], { radius: (t) => 0.3 - 0.15 * t, sides: 5, cap: 'tip', color: () => darkMetal(env, 0.2) });
  return gb;
}
function steamer(env, seed) {
  const h = hullBuilder(env, seed, { L: 46, B: 6.8, H: 7.6, damage: 0.38, ribStep: 2 });
  const { gb, r, H } = h;
  addPortholes(env, h, 0.7);
  addFunnel(env, h, -3, H, 2.0, 6.2, seed);
  addFunnel(env, h, 4, H, 1.8, 5.2, seed + 1);
  box(gb, -12, H - 0.3, -3.4, -6.6, H + 3.2, 3.4, rustCol(env, 5, 3, 3, seed, 0.8));
  box(gb, -11.2, H + 3.2, -2.8, -7.2, H + 5.4, 2.8, rustCol(env, 5, 8, 3, seed + 1, 0.7));
  for (const z of [-2.2, 0, 2.2]) disc(gb, -6.55, H + 4.3, z, 1, 0, 0, 0.42, [env.P.glowA[0] * HDR, env.P.glowA[1] * HDR, env.P.glowA[2] * HDR], 1, 7);
  // forward gun turret
  lathe(gb, [[2.4, H - 0.2], [2.3, H + 1.0], [1.9, H + 1.5]], { sides: 9, capTop: true, center: [13, 0], color: (t) => rustCol(env, 3, t * 3, 3, seed + 2, 0.7) });
  for (const z of [-0.6, 0.6]) tube(gb, [[14, H + 1.2, z], [17, H + 1.35, z], [20.5, H + 1.6, z]], { radius: 0.26, sides: 5, cap: 'flat', color: () => darkMetal(env, 0.0) });
  addCannons(env, h, H, 4, seed);
  addMast(env, h, 9, H, 9 + r() * 3, 0.15, seed + 3, 1);
  return gb;
}
function bowSection(env, seed) {
  const h = hullBuilder(env, seed, { L: 52, B: 7.4, H: 8.4, u0: 0.45, u1: 1, NS: 10, damage: 0.55, cut: 'u0', ribStep: 1 });
  const { gb, r, H } = h;
  addPortholes(env, h, 0.5);
  addCannons(env, h, H, 3, seed);
  tube(gb, [[26, H - 0.5, 0], [29.5, H + 0.7, 0], [33.5, H + 2.4, 0]], { radius: (t) => 0.3 - 0.15 * t, sides: 5, cap: 'tip', color: () => darkMetal(env, 0.2) });
  addMast(env, h, 16, H, 7 + r() * 4, 0.35, seed, 1);
  return gb;
}
function sternSection(env, seed) {
  const h = hullBuilder(env, seed, { L: 52, B: 7.2, H: 8.2, u0: 0, u1: 0.55, NS: 10, damage: 0.5, cut: 'u1', ribStep: 1 });
  const { gb, r, H } = h;
  addPortholes(env, h, 0.6);
  // stern castle + rudder + propeller
  box(gb, -26, H - 0.4, -4.4, -17, H + 3.2, 4.4, rustCol(env, 3, 3, 3, seed, 0.8));
  disc(gb, -26.1, H + 1.6, -1.8, -1, 0, 0, 0.55, [env.P.glowA[0] * HDR, env.P.glowA[1] * HDR, env.P.glowA[2] * HDR], 1, 7);
  disc(gb, -26.1, H + 1.6, 1.8, -1, 0, 0, 0.55, [env.P.glowA[0] * HDR, env.P.glowA[1] * HDR, env.P.glowA[2] * HDR], 1, 7);
  box(gb, -27.2, 0.2, -0.3, -26, H * 0.85, 0.3, darkMetal(env, 0.25));       // rudder
  for (let b = 0; b < 3; b++) { const a = (b / 3) * TAU + 0.4; tube(gb, [[-24.5, 1.6, 0], [-24.5 + 0.2, 1.6 + Math.cos(a) * 1.6, Math.sin(a) * 1.6], [-24.4, 1.6 + Math.cos(a) * 2.6, Math.sin(a) * 2.6]], { radius: (t) => 0.2 - 0.08 * t, sides: 4, cap: 'tip', color: () => rustCol(env, 7, 1, b, seed, 0.8) }); }
  addFunnel(env, h, -11, H, 1.9, 5.5, seed);
  addMast(env, h, -4, H, 11 + r() * 3, 0.2, seed + 2, 1);
  return gb;
}

// ---------------------------------------------------------------------------------------------------------------
// debris
// ---------------------------------------------------------------------------------------------------------------
function crateAt(gb, env, seed, x, y, z, s, ry) {
  const tmp = new GB();
  const c = metalColor(env, x * 3, y * 3, z * 3, 0.5, 0.7, seed, 0.1);
  const wood = [0.52 * c[0] / Math.max(c[0], 0.2) * 0.9 + 0.1, 0.36, 0.22];
  box(tmp, -s, 0, -s, s, s * 2, s, [0.5, 0.36, 0.22]);
  // lid planks / straps
  box(tmp, -s * 1.02, s * 0.9, -s * 1.02, s * 1.02, s * 1.1, s * 1.02, [0.32, 0.28, 0.25]);
  gb.append(tmp, mTRS(x, y, z, ry, 1));
}
function barrelAt(gb, env, seed, x, y, z, s, tiltX = 0) {
  const tmp = new GB();
  lathe(tmp, [[0.55 * s, 0], [0.68 * s, 0.3 * s], [0.72 * s, 0.8 * s], [0.68 * s, 1.3 * s], [0.55 * s, 1.6 * s]], { sides: 8, capTop: true, capBottom: true, color: (t, a, k) => (k === 1 || k === 3 ? [0.28, 0.27, 0.28] : [0.46, 0.33, 0.21]) });
  gb.append(tmp, mTRS(x, y, z, 0, 1, 1, 1, tiltX, 0));
}
function debrisBuilder(env, seed, kind) {
  const r = mulberry32(seed), gb = new GB();
  if (kind === 0) {
    crateAt(gb, env, seed, 0, 0, 0, 0.55, r() * 3);
    crateAt(gb, env, seed + 1, 1.3, 0, 0.3, 0.5, r() * 3);
    crateAt(gb, env, seed + 2, 0.5, 1.1, 0.1, 0.45, r() * 3);
    barrelAt(gb, env, seed, -1.4, 0, 0.8, 0.8);
    barrelAt(gb, env, seed + 1, 0.1, 0, -1.3, 0.7, 1.45);
  } else {
    barrelAt(gb, env, seed, 0, 0, 0, 0.9);
    barrelAt(gb, env, seed + 1, 1.3, 0, 0.6, 0.8, 0.0);
    barrelAt(gb, env, seed + 2, -1.1, 0, 0.9, 0.8, 1.5);
    for (let i = 0; i < 4; i++) {
      const a = r() * TAU, d = 1.2 + r() * 2;
      box(gb, -1.4, 0, -0.12, 1.4, 0.16, 0.12, [0.45, 0.33, 0.22]);
      const n = gb.n;
      // rotate/place the plank just added
      const m = mTRS(Math.cos(a) * d, 0.05 + r() * 0.3, Math.sin(a) * d, r() * 3, 1, 1, 1, (r() - 0.5) * 0.3, (r() - 0.5) * 0.3);
      for (let k = n - 24; k < n; k++) { const v = new THREE.Vector3(gb.p[k * 3], gb.p[k * 3 + 1], gb.p[k * 3 + 2]).applyMatrix4(m); gb.p[k * 3] = v.x; gb.p[k * 3 + 1] = v.y; gb.p[k * 3 + 2] = v.z; }
    }
  }
  return gb;
}
function cannonBuilder(env, seed) {
  const gb = new GB();
  tube(gb, [[-1.4, 0.75, 0], [0, 0.85, 0], [1.5, 0.95, 0]], { radius: (t) => 0.34 - 0.1 * t, sides: 6, cap: 'flat', color: () => darkMetal(env, 0.05) });
  box(gb, -0.9, 0, -0.55, 0.7, 0.55, -0.35, [0.4, 0.3, 0.2]);
  box(gb, -0.9, 0, 0.35, 0.7, 0.55, 0.55, [0.4, 0.3, 0.2]);
  return gb;
}
function anchorBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB();
  const c = () => darkMetal(env, 0.3);
  tube(gb, [[0, 0.2, 0], [0.2, 1.8, 0], [0, 3.4, 0]], { radius: 0.17, sides: 5, cap: 'tip', color: c });
  tube(gb, [[-1.0, 3.0, 0], [0, 3.1, 0], [1.0, 3.0, 0]], { radius: 0.12, sides: 4, cap: 'tip', color: c });
  const arm = (sg) => { const pts = []; for (let i = 0; i <= 6; i++) { const a = (i / 6) * 1.2; pts.push([sg * Math.sin(a) * 1.6, 0.4 + (1 - Math.cos(a)) * 1.5, 0]); } return pts; };
  tube(gb, arm(1), { radius: (t) => 0.17 - 0.06 * t, sides: 5, cap: 'tip', color: c });
  tube(gb, arm(-1), { radius: (t) => 0.17 - 0.06 * t, sides: 5, cap: 'tip', color: c });
  torus(gb, 0.3, 0.07, 8, 4, [0.28, 0.27, 0.27]);
  const n = gb.n; for (let i = n - 32; i < n; i++) gb.p[i * 3 + 1] += 3.55;
  // chain: bumpy tube snaking away along the ground
  const pts = []; for (let i = 0; i <= 14; i++) { const t = i / 14; pts.push([Math.sin(t * 4 + 1) * 0.9 + t * 2.8, 0.14 + 0.02 * i % 0.3, -1.6 + t * 4.6]); }
  tube(gb, pts, { radius: (t, i) => (i % 2 ? 0.1 : 0.07), sides: 4, cap: 'tip', color: (t) => [0.34, 0.3, 0.27] });
  return gb;
}
/** draped fishing net between two stakes (sways) */
function netBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB();
  const W = 7, Hh = 3.2, nv = 13, nh = 5, sagAmt = 0.6;
  const rope = [0.55, 0.5, 0.42];
  for (const x of [-W / 2, W / 2]) tube(gb, [[x, -0.2, 0], [x + (r() - 0.5) * 0.4, Hh * 0.55, 0], [x, Hh, 0]], { radius: 0.08, sides: 4, cap: 'tip', color: () => [0.4, 0.3, 0.2] });
  const P = (u, v) => [(u - 0.5) * W, v * Hh - 0.45 * sagAmt * Math.sin(u * Math.PI) * (1 - v) - (1 - v) * 0.1, 0.1 * Math.sin(u * 5 + v * 3) + (v - 0.5) * 0.15];
  for (let i = 0; i < nv; i++) {
    const u = i / (nv - 1), pts = [];
    for (let k = 0; k <= 5; k++) pts.push(P(u, 0.08 + 0.92 * (k / 5) * (0.8 + 0.2 * r())));
    ribbon(gb, pts, { width: 0.07, widthDir: [0, 0, 1], color: () => rope });
  }
  for (let j = 0; j < nh; j++) {
    const v = 0.22 + 0.72 * (j / (nh - 1)), pts = [];
    for (let k = 0; k <= 12; k++) pts.push(P(k / 12, v));
    ribbon(gb, pts, { width: 0.07, widthDir: [0, 1, 0], color: () => rope });
  }
  return gb;
}
/** ship-rib hoop segment (arc of radius 1 around Z spanning pi/4): two rails + cross struts + a few plank patches. Rails sit at r 0.93..1.07 */
function ribArcBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB(), span = Math.PI / 4;
  for (const rr of [0.93, 1.07]) {
    const pts = [];
    for (let i = 0; i <= 4; i++) { const a = (i / 4) * span; pts.push([Math.cos(a) * rr, Math.sin(a) * rr, 0]); }
    tube(gb, pts, { radius: 0.024, sides: 5, cap: 'flat', capStart: true, up0: [0, 0, 1], color: (t, a01) => rustCol(env, t * 4 + seed, a01 * 5 + rr * 3, 0, seed, 0.55) });
  }
  const nS = 4;
  for (let i = 0; i < nS; i++) {
    const a = ((i + 0.5) / nS) * span, tmp = new GB();
    box(tmp, 0.93, -0.02, -0.1, 1.07, 0.02, 0.1, rustCol(env, a * 7 + seed, 2, 1, seed + 1, 0.5));
    gb.append(tmp, mTRS(0, 0, 0, 0, 1, 1, 1, 0, a));
  }
  for (let i = 0; i < 2; i++) {
    if (r() < 0.45) continue;
    const a = (0.1 + 0.7 * r()) * span, w = 0.1 + 0.08 * r(), tmp = new GB();
    box(tmp, 0.9, -w * 0.5, -0.14, 1.1, w * 0.5, 0.14, rustCol(env, a * 9 + seed, 4, 2, seed + 2, 0.35));
    gb.append(tmp, mTRS(0, 0, 0, 0, 1, 1, 1, 0, a));
  }
  return gb;
}

export function buildWreckVariants(env, add) {
  add('shipA', 'metal', () => galleon(env, 401), { tier: 0, far: true, len: 38, sink: -2.6 });
  add('shipB', 'metal', () => steamer(env, 403), { tier: 1, like: 'shipA', far: true, len: 46, sink: -2.4 });
  add('shipC', 'metal', () => bowSection(env, 409), { tier: 0, far: true, len: 26, sink: -2.8 });
  add('shipD', 'metal', () => sternSection(env, 411), { tier: 1, like: 'shipC', far: true, len: 26, sink: -2.6 });
  add('debrisA', 'metal', () => debrisBuilder(env, 421, 0), { tier: 0 });
  add('debrisB', 'metal', () => debrisBuilder(env, 423, 1), { tier: 1, like: 'debrisA' });
  add('cannon', 'metal', () => cannonBuilder(env, 427), { tier: 1, like: 'debrisA' });
  add('anchor', 'metal', () => anchorBuilder(env, 431), { tier: 1, like: 'debrisA' });
  add('net', 'fan', () => netBuilder(env, 433), { tier: 1, like: 'debrisA', sway: 0.3 });
  add('ribArc', 'metal', () => ribArcBuilder(env, 439), { tier: 0, far: true });
}
