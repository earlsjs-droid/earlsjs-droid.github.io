// fauna_geo.js — procedural low-poly creature geometry for DEEPWAKE fauna.
//
// Conventions (all models): nose points +Z, up is +Y, nominal size ~1 unit (the per-instance scale gives metres).
// Every vertex carries, beyond position/normal/color(rgb, linear):
//   aMask  (float)  : 0..1  "tint mask" — how much the per-instance tint replaces the vertex colour (lit kinds);
//                     for jellyfish: base coverage alpha
//   aEmit  (float)  : 0..n  self-illumination multiplier (eyes, lures, photophores, jelly glow)
//   aAnim  (vec3)   : kind-specific animation weights (tail/flap/tentacle parameter ...), see fauna_shader.js
// Geometry is built indexed, then optionally converted to flat shading (toNonIndexed + computeVertexNormals).
import * as THREE from 'three';

const TAU = Math.PI * 2;
const _c = new THREE.Color();
/** hex -> linear rgb array (vertex colours are used as-is by the shader) */
export const lin = (hex) => { _c.set(hex); return [_c.r, _c.g, _c.b]; };
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp01 = (x) => Math.min(1, Math.max(0, x));
// tiny deterministic hash for colour speckle
const h1 = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export class GeoBuilder {
  constructor() { this.P = []; this.C = []; this.M = []; this.E = []; this.A = []; this.I = []; }
  /** add a vertex; returns its index */
  v(x, y, z, col, mask = 0, emit = 0, anim = null) {
    const i = this.P.length / 3;
    this.P.push(x, y, z); this.C.push(col[0], col[1], col[2]); this.M.push(mask); this.E.push(emit);
    if (anim) this.A.push(anim[0], anim[1], anim[2]); else this.A.push(0, 0, 0);
    return i;
  }
  tri(a, b, c) { this.I.push(a, b, c); }
  quad(a, b, c, d) { this.I.push(a, b, c, a, c, d); }
  /** convex polygon (fan) from vertex index list */
  fan(ids) { for (let i = 1; i < ids.length - 1; i++) this.I.push(ids[0], ids[i], ids[i + 1]); }
  /**
   * Loft an elliptical tube along +z. st = [{z, rx, ry, cx, cy}], n sides, fn(i, k, ang, st) -> {c, m, e, a}
   * ang = 0 is the top (dorsal) and increases clockwise seen from the front, so k = n/2 is the belly.
   */
  loft(st, n, fn, cap = true) {
    const rows = [];
    for (let i = 0; i < st.length; i++) {
      const s = st[i], row = [];
      for (let k = 0; k < n; k++) {
        const a = (k / n) * TAU;
        const r = fn(i, k, a, s);
        row.push(this.v((s.cx || 0) + s.rx * Math.sin(a), (s.cy || 0) + s.ry * Math.cos(a), s.z, r.c, r.m || 0, r.e || 0, r.a || null));
      }
      rows.push(row);
    }
    for (let i = 0; i < st.length - 1; i++) {
      for (let k = 0; k < n; k++) {
        const a = rows[i][k], b = rows[i][(k + 1) % n], c = rows[i + 1][k], d = rows[i + 1][(k + 1) % n];
        this.tri(a, c, b); this.tri(b, c, d);
      }
    }
    if (cap) {
      for (const [ri, rev] of [[0, false], [st.length - 1, true]]) {
        const s = st[ri];
        if (s.rx < 0.0005 && s.ry < 0.0005) continue;
        const r0 = fn(ri, 0, 0, s);
        const ctr = this.v(s.cx || 0, s.cy || 0, s.z, r0.c, r0.m || 0, r0.e || 0, r0.a || null);
        for (let k = 0; k < n; k++) { const a = rows[ri][k], b = rows[ri][(k + 1) % n]; if (rev) this.tri(ctr, b, a); else this.tri(ctr, a, b); }
      }
    }
    return rows;
  }
  /** Build a THREE.BufferGeometry. flat=true -> faceted shading. */
  build(flat = true) {
    let g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setAttribute('aMask', new THREE.Float32BufferAttribute(this.M, 1));
    g.setAttribute('aEmit', new THREE.Float32BufferAttribute(this.E, 1));
    g.setAttribute('aAnim', new THREE.Float32BufferAttribute(this.A, 3));
    g.setIndex(this.I);
    if (flat) g = g.toNonIndexed();
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// small colour helpers
// ---------------------------------------------------------------------------------------------------------------
const SILVER = lin('#e2edf5'), SILVER_D = lin('#b4c8d8'), WHITE = lin('#ffffff');

/** profile helper: stations from [z, rx, ry, cy] rows */
const stations = (rows) => rows.map(([z, rx, ry, cy = 0, cx = 0]) => ({ z, rx, ry, cy, cx }));

// ---------------------------------------------------------------------------------------------------------------
// FISH  (nose +z, length 1). aAnim.x = tail-wag weight, aAnim.y = fin flutter weight.
// variant 0: deep-bodied reef fish · variant 1: slim sardine/mackerel
// ---------------------------------------------------------------------------------------------------------------
export function fishGeometry(variant = 0) {
  const b = new GeoBuilder();
  const rows = variant === 0
    ? [[-0.5, 0.012, 0.04, 0], [-0.38, 0.04, 0.12, 0], [-0.2, 0.085, 0.235, 0], [0.0, 0.11, 0.3, 0.01], [0.2, 0.095, 0.24, 0], [0.38, 0.06, 0.13, -0.02], [0.5, 0.012, 0.03, -0.03]]
    : [[-0.5, 0.01, 0.025, 0], [-0.36, 0.035, 0.075, 0], [-0.15, 0.065, 0.135, 0], [0.08, 0.075, 0.15, 0.005], [0.3, 0.055, 0.1, 0], [0.45, 0.025, 0.045, -0.01], [0.5, 0.006, 0.012, -0.01]];
  const st = stations(rows);
  const tailW = (z) => Math.pow(clamp01((0.18 - z) / 0.68), 1.5);
  b.loft(st, 6, (i, k, ang, s) => {
    // k: 0 top, 1/5 upper flanks, 2/4 lower flanks, 3 belly
    const top = Math.cos(ang) * 0.5 + 0.5;              // 1 on the back, 0 on the belly
    const flankSilver = 1 - Math.abs(Math.cos(ang));      // 1 on the flanks
    const col = mix3(SILVER_D, flankSilver > 0.6 ? WHITE : SILVER, 0.7);
    const eye = (i === 5 && (k === 1 || k === 5)) ? 1 : 0;
    return { c: eye ? [0.02, 0.02, 0.03] : col, m: sstep(0.55, 0.95, top) * 0.95 + (k === 1 || k === 5 ? 0.1 : 0), e: eye ? 0.0 : 0.0, a: [tailW(s.z), 0, 0] };
  });
  // tail fin (forked)
  const tl = variant === 0 ? 0.3 : 0.26, th = variant === 0 ? 0.27 : 0.2;
  const T = (z, y, m = 1) => b.v(0, y, z, [0.9, 0.9, 0.95], m, 0, [tailW(z), 0, 0]);
  b.fan([T(-0.46, 0.02), T(-0.46 - tl, th), T(-0.46 - tl * 0.62, 0), T(-0.46 - tl, -th), T(-0.46, -0.02)]);
  // dorsal fin
  const dz = variant === 0 ? [-0.24, 0.16, -0.1, 0.5] : [-0.1, 0.12, -0.02, 0.28];
  const D = (z, y) => b.v(0, y, z, [0.9, 0.9, 0.95], 1, 0, [tailW(z), 0.6, 0]);
  const ytop = variant === 0 ? 0.27 : 0.14;
  b.fan([D(dz[0], ytop - 0.02), D(dz[1], ytop), D(dz[2], dz[3] * (variant === 0 ? 0.9 : 0.7))]);
  // pectoral fins (a pair, shared vertices on the body flank)
  for (const sx of [-1, 1]) {
    const P0 = b.v(sx * 0.08, -0.03, 0.2, [0.85, 0.9, 0.95], 0.6, 0, [0, 0, 0]);
    const P1 = b.v(sx * 0.17, -0.1, 0.06, [0.9, 0.95, 1], 0.9, 0, [0, 1, 0]);
    const P2 = b.v(sx * 0.08, -0.07, 0.04, [0.85, 0.9, 0.95], 0.6, 0, [0, 0.4, 0]);
    b.tri(P0, P1, P2);
  }
  // eyes: tiny emissive-ish dark/bright points for glinting
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// JELLYFISH  (bell radius 1, apex up, tentacles hang down to ~-3).  Not lit: premultiplied glow shader.
// aMask = coverage alpha · aEmit = additive glow · aAnim = (l along tentacle 0..1, bell contraction weight, part id)
// part ids: 0 bell, 1 tentacle, 2 oral arm, 3 core
// ---------------------------------------------------------------------------------------------------------------
export function jellyGeometry(variant = 0) {
  const b = new GeoBuilder();
  const NS = variant === 0 ? 16 : 14, NR = 7;
  const white = [1, 1, 1];
  // ---- bell: dome from the apex down to a flared, scalloped rim ----
  const bellH = variant === 0 ? 0.78 : 1.0;
  const rimR = variant === 0 ? 1.0 : 0.82;
  const ring = [];
  for (let r = 0; r <= NR; r++) {
    const t = r / NR, th = t * 1.78;
    const row = [];
    for (let k = 0; k < NS; k++) {
      const ph = (k / NS) * TAU;
      let rad = Math.sin(th) * rimR * (1 + 0.14 * t * t);
      const scallop = 1 + (r >= NR - 1 ? 0.07 * Math.cos(ph * (NS / 2)) : 0);
      rad *= scallop;
      const y = Math.cos(th) * bellH - 0.1 + (r === NR ? 0.02 * Math.cos(ph * NS / 2) : 0);
      const edge = t * t;
      row.push(b.v(Math.sin(ph) * rad, y, Math.cos(ph) * rad, white, 0.2 + 0.4 * edge, 0.1 + 0.65 * edge * edge + 0.3 * (r === NR ? 1 : 0), [0, t, 0]));
    }
    ring.push(row);
  }
  for (let r = 0; r < NR; r++) for (let k = 0; k < NS; k++) {
    const a = ring[r][k], bb = ring[r][(k + 1) % NS], c = ring[r + 1][k], d = ring[r + 1][(k + 1) % NS];
    b.tri(a, c, bb); b.tri(bb, c, d);
  }
  // ---- inner core: bright dome (gonads / horseshoe) ----
  const CN = 12;
  const core = [];
  for (let r = 0; r <= 4; r++) {
    const th = (r / 4) * 1.5, row = [];
    for (let k = 0; k < CN; k++) {
      const ph = (k / CN) * TAU, rad = Math.sin(th) * 0.5;
      row.push(b.v(Math.sin(ph) * rad, Math.cos(th) * 0.38 - 0.1, Math.cos(ph) * rad, [1, 1, 1], 0.85, 1.6, [0, 0.35, 3]));
    }
    core.push(row);
  }
  for (let r = 0; r < 4; r++) for (let k = 0; k < CN; k++) {
    const a = core[r][k], bb = core[r][(k + 1) % CN], c = core[r + 1][k], d = core[r + 1][(k + 1) % CN];
    b.tri(a, c, bb); b.tri(bb, c, d);
  }
  // ---- tentacles: thin ribbons from the rim ----
  const NT = variant === 0 ? 14 : 18, SEG = 9;
  for (let j = 0; j < NT; j++) {
    const ph = ((j + 0.5 * h1(j)) / NT) * TAU;
    const len = (variant === 0 ? 2.3 : 3.1) * (0.7 + 0.6 * h1(j * 3.7 + 1));
    const w = 0.028 * (variant === 0 ? 1 : 0.7);
    const bx = Math.sin(ph) * rimR * 0.97, bz = Math.cos(ph) * rimR * 0.97;
    const tx = Math.cos(ph), tz = -Math.sin(ph);       // tangent around the rim
    const ids = [];
    for (let i = 0; i <= SEG; i++) {
      const l = i / SEG, ww = w * (1 - 0.65 * l);
      const y = -0.12 - len * l;
      const em = (1 - l * 0.75) * 0.9 + (i === SEG ? 0.8 : 0);
      const al = 0.55 * (1 - 0.65 * l);
      const A = b.v(bx + tx * ww, y, bz + tz * ww, white, al, em, [l, 0, 1]);
      const B = b.v(bx - tx * ww, y, bz - tz * ww, white, al, em, [l, 0, 1]);
      ids.push([A, B]);
    }
    for (let i = 0; i < SEG; i++) b.quad(ids[i][0], ids[i][1], ids[i + 1][1], ids[i + 1][0]);
  }
  // ---- oral arms: 4 wide, frilly ribbons under the core ----
  const NA = 4;
  for (let j = 0; j < NA; j++) {
    const ph = (j / NA) * TAU + 0.4;
    const ids = [];
    const len = variant === 0 ? 1.5 : 1.9;
    for (let i = 0; i <= 8; i++) {
      const l = i / 8, ww = 0.17 * (1 - 0.7 * l) * (1 + 0.25 * Math.sin(l * 18 + j));
      const rad = 0.18 * (1 - l * 0.4);
      const y = -0.1 - len * l;
      const cx = Math.sin(ph) * rad, cz = Math.cos(ph) * rad;
      const tx = Math.cos(ph), tz = -Math.sin(ph);
      const al = 0.5 * (1 - 0.5 * l), em = 0.8 * (1 - 0.4 * l);
      ids.push([b.v(cx + tx * ww, y, cz + tz * ww, white, al, em, [l, 0, 2]), b.v(cx - tx * ww, y, cz - tz * ww, white, al, em, [l, 0, 2])]);
    }
    for (let i = 0; i < 8; i++) b.quad(ids[i][0], ids[i][1], ids[i + 1][1], ids[i + 1][0]);
  }
  return b.build(false);
}

// ---------------------------------------------------------------------------------------------------------------
// RAYS  (half-span 1 along x, head to +z). aAnim.x = wing flap weight (0 at the body, 1 at the tips), aAnim.y = tail whip weight.
// variant 0: manta (swept wings, cephalic horns) · 1: stingray (round disc, long barbed tail)
// ---------------------------------------------------------------------------------------------------------------
export function rayGeometry(variant = 0) {
  const b = new GeoBuilder();
  const topCol = variant === 0 ? lin('#2d4866') : lin('#9a8466'), botCol = variant === 0 ? lin('#f0f4f6') : lin('#e6dfcf');
  const patch = variant === 0 ? lin('#f4f8fa') : lin('#4d4338');
  // planform: halfwidth as a function of z in [zb, zf]
  const zb = variant === 0 ? -0.85 : -0.95, zf = variant === 0 ? 1.0 : 0.95;
  const NZ = variant === 0 ? 10 : 9, NX = 8;
  const halfW = (z) => {
    if (variant === 0) {
      const t = (z - zb) / (zf - zb);                       // 0 trailing .. 1 head
      const body = Math.sin(clamp01(t * 1.12) * Math.PI);   // diamond-ish
      const sweep = Math.pow(Math.max(0, 1 - Math.abs(t - 0.42) / 0.62), 0.78);
      return Math.max(0.03, (0.05 + 1.0 * sweep) * (0.45 + 0.55 * body) * 1.0);
    }
    const t = (z - zb) / (zf - zb), e = Math.sqrt(Math.max(0, 1 - Math.pow(t * 2 - 1, 2)));
    return Math.max(0.03, e * 1.0);
  };
  const grid = (top) => {
    const g = [];
    for (let i = 0; i <= NZ; i++) {
      const t = i / NZ, z = zb + (zf - zb) * t, w = halfW(z), row = [];
      for (let j = 0; j <= NX; j++) {
        const xs = (j / NX) * 2 - 1;                          // -1..1 across
        const x = xs * w;
        const ax = Math.abs(xs);
        const bulge = Math.pow(Math.max(0, 1 - ax * ax), 1.2) * (0.5 + 0.5 * Math.sin(clamp01(t * 1.1) * Math.PI));
        const th = (top ? 0.16 : 0.06) * bulge;
        const droop = -0.1 * x * x;
        const y = (top ? th : -th) + droop + (top ? 0.015 : 0);
        // colour: dark back, white shoulder patches, light belly
        let col = top ? topCol : botCol;
        if (top) {
          const sh = sstep(0.5, 0.85, ax) * 0.0 + (Math.abs(x) > 0.18 && Math.abs(x) < 0.55 && t > 0.5 && t < 0.78 ? 1 : 0);
          col = mix3(topCol, patch, sh * 0.85);
          col = mix3(col, [col[0] * 0.8, col[1] * 0.85, col[2] * 0.95], h1(i * 7 + j * 3) * 0.5);
        }
        const flap = Math.pow(clamp01(Math.abs(x) / 1.9), 1.15);
        row.push(b.v(x, y, z, col, 0, 0, [flap, 0, 0]));
      }
      g.push(row);
    }
    return g;
  };
  const T = grid(true), B = grid(false);
  for (const [g, flip] of [[T, false], [B, true]]) {
    for (let i = 0; i < NZ; i++) for (let j = 0; j < NX; j++) {
      const a = g[i][j], bb = g[i][j + 1], c = g[i + 1][j], d = g[i + 1][j + 1];
      if (flip) { b.tri(a, bb, c); b.tri(bb, d, c); } else { b.tri(a, c, bb); b.tri(bb, c, d); }
    }
  }
  // cephalic horns (manta) / head bump
  if (variant === 0) {
    for (const sx of [-1, 1]) {
      const a = b.v(sx * 0.2, 0.0, 0.96, topCol, 0, 0, [0.1, 0, 0]);
      const c = b.v(sx * 0.3, -0.02, 1.38, lin('#cfd8df'), 0, 0, [0.15, 0, 0]);
      const d = b.v(sx * 0.12, -0.02, 1.0, topCol, 0, 0, [0.05, 0, 0]);
      b.tri(a, c, d);
    }
    // gill-slit spots on the belly (dark flecks)
  }
  // tail: thin tapered loft going back
  const tailLen = variant === 0 ? 2.4 : 3.2, TS = 6;
  const trows = [];
  for (let i = 0; i <= TS; i++) {
    const t = i / TS, z = zb + 0.04 - tailLen * t, r = (variant === 0 ? 0.045 : 0.06) * (1 - 0.9 * t);
    trows.push({ z, rx: r, ry: r * 0.8, cy: 0.0 });
  }
  b.loft(trows, 4, (i, k) => ({ c: mix3(topCol, botCol, k === 2 ? 1 : 0.2), a: [0, Math.pow(i / TS, 1.2), 0] }), true);
  if (variant === 1) {  // barb
    const z0 = zb - tailLen * 0.4;
    const p0 = b.v(0, 0.04, z0, lin('#e8e1d0'), 0, 0, [0, 0.45, 0]), p1 = b.v(0, 0.12, z0 - 0.25, lin('#e8e1d0'), 0, 0, [0, 0.55, 0]), p2 = b.v(0, 0.02, z0 - 0.3, lin('#e8e1d0'), 0, 0, [0, 0.55, 0]);
    b.tri(p0, p1, p2);
  }
  // eyes (dark, slightly emissive pinpoints) on the head sides
  for (const sx of [-1, 1]) b.fan([
    b.v(sx * 0.2, 0.1, 0.72, [0.01, 0.01, 0.02], 0, 0, [0.05, 0, 0]), b.v(sx * 0.25, 0.11, 0.68, [0.01, 0.01, 0.02], 0, 0, [0.05, 0, 0]), b.v(sx * 0.22, 0.09, 0.64, [0.01, 0.01, 0.02], 0, 0, [0.05, 0, 0])]);
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// TURTLE (shell length 1, nose +z). aAnim.x = flipper flap weight, aAnim.y = flipper pair (1 front / 0.5 hind), aAnim.z = head sway.
// ---------------------------------------------------------------------------------------------------------------
export function turtleGeometry() {
  const b = new GeoBuilder();
  const shellA = lin('#4f6b3a'), shellB = lin('#8a7a3e'), skin = lin('#8fa57a'), belly = lin('#d8d2a0');
  const st = stations([[-0.5, 0.03, 0.03, 0.03], [-0.42, 0.2, 0.1, 0.05], [-0.25, 0.33, 0.17, 0.07], [0.0, 0.38, 0.2, 0.08], [0.25, 0.33, 0.17, 0.07], [0.42, 0.2, 0.1, 0.05], [0.5, 0.05, 0.04, 0.03]]);
  b.loft(st, 8, (i, k, ang) => {
    const under = Math.cos(ang) < -0.25;
    const c = under ? belly : (((i + k) & 1) ? shellA : shellB);
    return { c: mix3(c, [c[0] * 0.8, c[1] * 0.8, c[2] * 0.8], h1(i * 13 + k) * 0.4), m: 0.0 };
  });
  // head + neck
  const hs = stations([[0.46, 0.05, 0.05, 0.02], [0.56, 0.065, 0.07, 0.03], [0.68, 0.07, 0.07, 0.03], [0.76, 0.05, 0.05, 0.02], [0.8, 0.012, 0.015, 0.02]]);
  b.loft(hs, 6, (i, k) => ({ c: i > 1 && k !== 3 ? mix3(skin, [0.35, 0.4, 0.2], 0.3) : skin, a: [0, 0, 0.3 + i * 0.2] }));
  // eyes
  for (const sx of [-1, 1]) b.fan([b.v(sx * 0.055, 0.06, 0.74, [0.0, 0.0, 0.0], 0, 0.0, [0, 0, 1]), b.v(sx * 0.075, 0.07, 0.72, [0, 0, 0], 0, 0, [0, 0, 1]), b.v(sx * 0.06, 0.04, 0.72, [0, 0, 0], 0, 0, [0, 0, 1])]);
  // flippers
  const flip = (sx, z0, zt, xt, len, pair) => {
    const root0 = b.v(sx * 0.3, -0.02, z0 + len * 0.28, skin, 0, 0, [0, pair, 0]);
    const root1 = b.v(sx * 0.3, -0.02, z0 - len * 0.18, skin, 0, 0, [0, pair, 0]);
    const mid = b.v(sx * (0.3 + xt * 0.55), -0.04, z0 + (zt - z0) * 0.4 + len * 0.1, mix3(skin, [0.3, 0.45, 0.25], 0.4), 0, 0, [0.55, pair, 0]);
    const tip = b.v(sx * (0.3 + xt), -0.07, zt, mix3(skin, [0.25, 0.4, 0.2], 0.5), 0, 0, [1, pair, 0]);
    const back = b.v(sx * (0.3 + xt * 0.45), -0.04, z0 - len * 0.35, skin, 0, 0, [0.5, pair, 0]);
    b.fan([root0, mid, tip, back, root1]);
  };
  flip(-1, 0.2, -0.05, 0.65, 0.5, 1); flip(1, 0.2, -0.05, 0.65, 0.5, 1);
  flip(-1, -0.3, -0.42, 0.28, 0.3, 0.5); flip(1, -0.3, -0.42, 0.28, 0.3, 0.5);
  // tail nub
  b.tri(b.v(0, 0.03, -0.48, skin), b.v(0.03, 0.0, -0.48, skin), b.v(0, 0.0, -0.64, skin));
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// SHARK (length 1, nose +z). aAnim.x = tail sweep weight (lateral), aAnim.y = fin wobble.
// ---------------------------------------------------------------------------------------------------------------
export function sharkGeometry() {
  const b = new GeoBuilder();
  const back = lin('#44586a'), backD = lin('#2a3a4a'), belly = lin('#d9e2ea');
  const st = stations([[-0.45, 0.02, 0.035, 0.0], [-0.34, 0.04, 0.06, 0.0], [-0.2, 0.075, 0.09, 0.005], [-0.02, 0.105, 0.115, 0.01], [0.15, 0.115, 0.12, 0.01], [0.33, 0.08, 0.075, 0.0], [0.46, 0.035, 0.03, -0.01], [0.5, 0.008, 0.008, -0.012]]);
  const tw = (z) => Math.pow(clamp01((0.1 - z) / 0.55), 1.6);
  b.loft(st, 8, (i, k, ang, s) => {
    const c = Math.cos(ang);                                  // 1 top .. -1 belly
    const t = sstep(-0.2, 0.25, c);
    let col = mix3(belly, mix3(back, backD, 0.4 + 0.3 * Math.sin(i * 1.7 + k)), t);
    return { c: col, a: [tw(s.z), 0, 0] };
  });
  // gill slits (dark lines) + eyes
  for (const sx of [-1, 1]) {
    b.fan([b.v(sx * 0.1, 0.05, 0.3, [0.01, 0.01, 0.02], 0, 0, [0, 0, 0]), b.v(sx * 0.09, 0.07, 0.34, [0.01, 0.01, 0.02], 0, 0.0, [0, 0, 0]), b.v(sx * 0.07, 0.03, 0.35, [0.01, 0.01, 0.02], 0, 0, [0, 0, 0])]);
  }
  // dorsal fin
  const D = (z, y, w = 0) => b.v(0, y, z, backD, 0, 0, [tw(z), 0.3 + w, 0]);
  b.fan([D(0.1, 0.11), D(-0.06, 0.11), D(0.0, 0.3, 0.4)]);
  b.fan([D(-0.24, 0.07), D(-0.3, 0.07), D(-0.285, 0.13, 0.3)]);
  // pectorals
  for (const sx of [-1, 1]) {
    const a = b.v(sx * 0.09, -0.07, 0.14, mix3(back, belly, 0.5), 0, 0, [0, 0.2, 0]);
    const c = b.v(sx * 0.3, -0.16, -0.02, mix3(back, belly, 0.3), 0, 0, [0, 0.9, 0]);
    const d = b.v(sx * 0.1, -0.06, 0.0, mix3(back, belly, 0.5), 0, 0, [0, 0.2, 0]);
    b.tri(a, c, d);
    const e = b.v(sx * 0.07, -0.1, -0.2, belly, 0, 0, [tw(-0.2), 0.2, 0]);
    const f = b.v(sx * 0.14, -0.13, -0.27, belly, 0, 0, [tw(-0.27), 0.3, 0]);
    const g = b.v(sx * 0.06, -0.09, -0.27, belly, 0, 0, [tw(-0.27), 0.2, 0]);
    b.tri(e, f, g);
  }
  // heterocercal tail
  const T = (z, y) => b.v(0, y, z, y > 0.05 ? back : mix3(back, belly, 0.4), 0, 0, [tw(z), 0.5, 0]);
  b.fan([T(-0.43, 0.02), T(-0.64, 0.3), T(-0.56, 0.05), T(-0.7, -0.14), T(-0.43, -0.02)]);
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// WHALE (humpback-ish, length 1, nose +z). aAnim.x = fluke/body vertical wave weight, aAnim.y = flipper sweep.
// ---------------------------------------------------------------------------------------------------------------
export function whaleGeometry() {
  const b = new GeoBuilder();
  const back = lin('#2c3c52'), belly = lin('#aeb9c2'), groove = lin('#7d8b98');
  const st = stations([[-0.46, 0.012, 0.018, 0.0], [-0.38, 0.03, 0.04, 0.005], [-0.27, 0.06, 0.075, 0.01], [-0.1, 0.105, 0.115, 0.01], [0.08, 0.14, 0.14, 0.0], [0.24, 0.13, 0.125, -0.005], [0.38, 0.09, 0.085, -0.015], [0.47, 0.045, 0.04, -0.025], [0.5, 0.01, 0.01, -0.03]]);
  const tw = (z) => Math.pow(clamp01((0.15 - z) / 0.6), 1.5);
  b.loft(st, 8, (i, k, ang, s) => {
    const c = Math.cos(ang);
    const t = sstep(-0.25, 0.35, c);
    let col = mix3(((k + i) & 1) && c < -0.2 ? groove : belly, back, t);
    col = mix3(col, [col[0] * 0.8, col[1] * 0.85, col[2] * 0.9], h1(i * 5 + k * 3) * 0.35);
    return { c: col, a: [tw(s.z), 0, 0] };
  });
  // flukes
  const F = (x, z, y = 0) => b.v(x, y, z, back, 0, 0, [tw(z), 0, 0]);
  b.fan([F(0, -0.43), F(0.16, -0.5), F(0.26, -0.62), F(0.1, -0.56), F(0, -0.53), F(-0.1, -0.56), F(-0.26, -0.62), F(-0.16, -0.5)]);
  // pectoral flippers (long, pale)
  for (const sx of [-1, 1]) {
    const a = b.v(sx * 0.12, -0.08, 0.2, mix3(back, belly, 0.4), 0, 0, [0, 0.2, 0]);
    const c = b.v(sx * 0.1, -0.09, 0.05, belly, 0, 0, [0, 0.2, 0]);
    const d = b.v(sx * 0.42, -0.2, 0.02, belly, 0, 0, [0, 1, 0]);
    const e = b.v(sx * 0.3, -0.12, 0.14, mix3(back, belly, 0.6), 0, 0, [0, 0.6, 0]);
    b.fan([a, e, d, c]);
  }
  // dorsal nub
  b.fan([b.v(0, 0.1, -0.2, back, 0, 0, [tw(-0.2), 0, 0]), b.v(0, 0.16, -0.25, back, 0, 0, [tw(-0.25), 0, 0]), b.v(0, 0.095, -0.3, back, 0, 0, [tw(-0.3), 0, 0])]);
  // eyes / mouth line hint
  for (const sx of [-1, 1]) b.tri(b.v(sx * 0.1, 0.0, 0.36, [0.02, 0.02, 0.03]), b.v(sx * 0.11, 0.015, 0.39, [0.02, 0.02, 0.03]), b.v(sx * 0.105, -0.015, 0.39, [0.02, 0.02, 0.03]));
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// ANGLERFISH (length 1 body, nose +z, lure stalk rises from the head). aAnim.x = tail/body wag weight,
// aAnim.y = lure marker (1 on the glowing bulb), aAnim.z = stalk sway weight, fins flutter via aAnim.x negative? no: fins use y=0.5.
// ---------------------------------------------------------------------------------------------------------------
export const ANGLER_LURE = [0, 0.92, 0.86];   // local position of the lure bulb centre (nominal units)
export function anglerGeometry() {
  const b = new GeoBuilder();
  const skin = lin('#2a1c34'), skinB = lin('#4b2c4a'), spot = lin('#7a4a70');
  const tw = (z) => Math.pow(clamp01((-0.05 - z) / 0.5), 1.4);
  const st = stations([[-0.52, 0.02, 0.03, 0.0], [-0.4, 0.07, 0.1, 0.02], [-0.22, 0.2, 0.26, 0.02], [0.0, 0.34, 0.38, 0.0], [0.2, 0.36, 0.38, -0.02], [0.36, 0.24, 0.28, -0.04], [0.46, 0.1, 0.14, -0.08]]);
  b.loft(st, 8, (i, k, ang, s) => {
    const c = Math.cos(ang);
    let col = mix3(skin, skinB, sstep(0.3, 1, c) * 0.8);
    if (h1(i * 11 + k * 7) > 0.8) col = spot;
    return { c: col, a: [tw(s.z), 0, 0] };
  });
  // mouth: lower jaw wedge + teeth
  const jawC = lin('#1c1226');
  const jaw = [b.v(-0.2, -0.22, 0.4, jawC), b.v(0.2, -0.22, 0.4, jawC), b.v(0.0, -0.3, 0.74, jawC), b.v(0.0, -0.1, 0.5, jawC)];
  b.tri(jaw[0], jaw[2], jaw[3]); b.tri(jaw[1], jaw[3], jaw[2]); b.tri(jaw[0], jaw[1], jaw[2]);
  const tooth = lin('#e8e6d0');
  for (let i = 0; i < 9; i++) {
    const t = i / 8, x = (t - 0.5) * 0.42, zz = 0.66 - Math.abs(t - 0.5) * 0.5;
    b.tri(b.v(x - 0.025, -0.14 - 0.1 * Math.abs(t - 0.5), zz, tooth, 0, 0.35), b.v(x + 0.025, -0.14 - 0.1 * Math.abs(t - 0.5), zz, tooth, 0, 0.35), b.v(x, -0.02, zz + 0.04 - 0.06 * Math.abs(t - 0.5), tooth, 0, 0.5));
    if (i % 2 === 0) b.tri(b.v(x - 0.03, -0.1, zz - 0.08, tooth, 0, 0.3), b.v(x + 0.03, -0.1, zz - 0.08, tooth, 0, 0.3), b.v(x, -0.28, zz - 0.02, tooth, 0, 0.45));
  }
  // eyes (small, faintly glowing)
  for (const sx of [-1, 1]) b.fan([b.v(sx * 0.2, 0.22, 0.34, [0.5, 0.9, 0.6], 0, 0.9), b.v(sx * 0.26, 0.26, 0.3, [0.5, 0.9, 0.6], 0, 0.9), b.v(sx * 0.24, 0.17, 0.3, [0.5, 0.9, 0.6], 0, 0.9)]);
  // stalk: curves up and forward from the head to the lure
  const stalk = [];
  for (let i = 0; i <= 7; i++) {
    const t = i / 7;
    const y = 0.36 + (ANGLER_LURE[1] - 0.36) * Math.sin(t * Math.PI * 0.5), z = 0.1 + (ANGLER_LURE[2] - 0.1) * (t * t * 0.6 + t * 0.4);
    const r = 0.014 * (1 - 0.4 * t);
    stalk.push({ z, rx: r, ry: r, cy: y });
  }
  b.loft(stalk, 4, (i) => ({ c: skinB, a: [0, 0, i / 7] }), false);
  // lure bulb (emissive)
  const bulbC = lin('#bff8ff');
  const lc = ANGLER_LURE, br = 0.06;
  const bulb = [];
  for (let r = 0; r <= 4; r++) {
    const th = (r / 4) * Math.PI, row = [];
    for (let k = 0; k < 8; k++) {
      const ph = (k / 8) * TAU;
      row.push(b.v(lc[0] + Math.sin(th) * Math.sin(ph) * br, lc[1] + Math.cos(th) * br, lc[2] + Math.sin(th) * Math.cos(ph) * br, bulbC, 0, 2.2, [0, 1, 1]));
    }
    bulb.push(row);
  }
  for (let r = 0; r < 4; r++) for (let k = 0; k < 8; k++) { const a = bulb[r][k], c = bulb[r][(k + 1) % 8], d = bulb[r + 1][k], e = bulb[r + 1][(k + 1) % 8]; b.tri(a, d, c); b.tri(c, d, e); }
  // pectoral fins
  for (const sx of [-1, 1]) b.fan([b.v(sx * 0.3, -0.02, 0.12, skinB, 0, 0, [0, 0.2, 0]), b.v(sx * 0.62, 0.02, 0.0, skin, 0, 0.1, [0, 1, 0]), b.v(sx * 0.58, -0.1, -0.16, skin, 0, 0, [0, 1, 0]), b.v(sx * 0.3, -0.08, -0.06, skinB, 0, 0, [0, 0.2, 0])]);
  // tail fin
  b.fan([b.v(0, 0.02, -0.5, skin, 0, 0, [tw(-0.5), 0, 0]), b.v(0, 0.24, -0.82, skinB, 0, 0.05, [1, 0, 0]), b.v(0, 0.02, -0.76, skin, 0, 0, [1, 0, 0]), b.v(0, -0.24, -0.82, skinB, 0, 0.05, [1, 0, 0])]);
  // dorsal fin
  b.fan([b.v(0, 0.2, -0.2, skin, 0, 0, [tw(-0.2), 0.2, 0]), b.v(0, 0.36, -0.38, skinB, 0, 0, [tw(-0.38), 0.4, 0]), b.v(0, 0.12, -0.44, skin, 0, 0, [tw(-0.44), 0.2, 0])]);
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// SQUID (mantle length ~1, nose/arms +z). aAnim.x = tentacle param l (arms), aAnim.y = fin flap weight, aAnim.z = mantle jet weight.
// aEmit = chromatophore spots (flicker in the shader), aMask = tint mask for chromatophores.
// ---------------------------------------------------------------------------------------------------------------
export function squidGeometry() {
  const b = new GeoBuilder();
  const mant = lin('#e8a39b'), mantB = lin('#b08ad0'), pale = lin('#f4e2d8');
  const st = stations([[-0.52, 0.004, 0.004, 0.0], [-0.42, 0.045, 0.045, 0.0], [-0.25, 0.085, 0.09, 0.0], [-0.02, 0.1, 0.105, 0.0], [0.14, 0.095, 0.1, 0.0], [0.22, 0.07, 0.075, 0.0], [0.3, 0.09, 0.09, 0.0], [0.4, 0.07, 0.07, 0.0], [0.46, 0.03, 0.03, 0.0]]);
  b.loft(st, 7, (i, k, ang, s) => {
    const dorsal = Math.cos(ang) > 0.1;
    const sp = dorsal && i >= 1 && i <= 6 && h1(i * 17 + k * 5) > 0.45;
    return { c: dorsal ? mix3(mant, mantB, 0.5 + 0.4 * Math.sin(i * 2 + k)) : pale, m: dorsal ? 0.8 : 0.15, e: sp ? 1.0 : (dorsal ? 0.22 : 0), a: [0, 0, clamp01((s.z + 0.5) / 0.7)] };
  });
  // eyes
  for (const sx of [-1, 1]) b.fan([b.v(sx * 0.1, 0.02, 0.34, [0.02, 0.03, 0.05], 0, 0.2), b.v(sx * 0.125, 0.045, 0.31, [0.02, 0.03, 0.05], 0, 0.2), b.v(sx * 0.12, -0.01, 0.31, [0.02, 0.03, 0.05], 0, 0.2)]);
  // fins (rhomboid on the rear mantle)
  for (const sx of [-1, 1]) b.fan([b.v(sx * 0.07, 0.01, -0.18, mantB, 0.6, 0.3, [0, 0.1, 0]), b.v(sx * 0.3, 0.0, -0.3, mix3(mant, mantB, 0.5), 0.7, 0.35, [0, 1, 0]), b.v(sx * 0.07, 0.0, -0.5, mantB, 0.6, 0.3, [0, 0.1, 0]), b.v(sx * 0.04, 0.01, -0.34, mantB, 0.6, 0.3, [0, 0.05, 0])]);
  // arms & two long tentacles
  const arm = (ang, len, w, isTent) => {
    const ox = Math.sin(ang) * 0.045, oy = Math.cos(ang) * 0.045;
    const ids = [];
    const N = isTent ? 9 : 6;
    for (let i = 0; i <= N; i++) {
      const l = i / N, z = 0.44 + len * l, ww = w * (1 - 0.7 * l) * (isTent && l > 0.78 ? 2.2 : 1);
      const x = ox * (1 + 1.2 * l), y = oy * (1 + 1.2 * l);
      const c = mix3(pale, mantB, 0.4 + 0.3 * l);
      ids.push([b.v(x - ww, y, z, c, 0.5, 0.3 * (1 - l), [l, 0, 0]), b.v(x + ww, y, z, c, 0.5, 0.3 * (1 - l), [l, 0, 0])]);
    }
    for (let i = 0; i < N; i++) b.quad(ids[i][0], ids[i][1], ids[i + 1][1], ids[i + 1][0]);
  };
  for (let j = 0; j < 8; j++) arm((j / 8) * TAU + 0.2, 0.36, 0.012, false);
  arm(0.0 + 0.9, 0.78, 0.008, true); arm(TAU - 0.9, 0.78, 0.008, true);
  return b.build(true);
}

// ---------------------------------------------------------------------------------------------------------------
// glow sprite quad (instanced billboard): corners (+-1,+-1)
// ---------------------------------------------------------------------------------------------------------------
export function quadGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}
