// craft_geo.js — procedural geometry toolkit for the DEEPWAKE racers.
//
// Everything is built from "rings": a ring is a closed loop of points [x,y,z,tag1,tag2] (tag1/tag2 are free scalars the
// painters can read: chord fraction, side, length fraction ...). Lofting consecutive rings gives a smooth, indexed surface
// with area-weighted vertex normals. Vertices carry three extra attributes that the hull shader (craft_mat.js) uses:
//   aL  vec4  livery fields   x accent paint · y dark trim · z light panel · w panel-line mask      (0..1 linear fields, shader thresholds at 0.5)
//   aE  vec4  emissive fields x accent stripe glow · y intake glow · z nozzle heat · w under-glow
//   aJ  vec2  articulation    x joint id (1..6 hinge, 7 tail-wave, 8 wing ripple, 0 none) · y weight 0..1
// "Fields" are linear in position where possible (signed distance, positive inside), so the 0.5 iso-line the shader
// thresholds is exact even on a coarse mesh: crisp livery edges for ~4k triangles.
import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const sgn = x => (x < 0 ? -1 : 1);
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** linear field from a signed distance (positive inside); soft is the distance mapped to the 0..1 range, keep it large. */
export const F = (sd, soft = 0.5) => clamp(0.5 + 0.5 * sd / soft, 0, 1);
const X3 = [1, 0, 0], Y3 = [0, 1, 0], Z3 = [0, 0, 1];

export function makeDetail(q) {
  const k = [0.5, 0.75, 1][q] ?? 1;
  return {
    q,
    K: n => Math.max(8, Math.round(n * k / 4) * 4),        // ring points (multiple of 4 -> vertices on the crown & sides)
    S: n => Math.max(4, Math.round(n * k)),                  // stations along a loft
    H: n => Math.max(5, Math.round(n * (0.4 + 0.6 * k))),    // half-chord points of a foil ring
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Mesh builder
// ---------------------------------------------------------------------------------------------------------------
export class Builder {
  constructor() { this.P = []; this.N = []; this.L = []; this.E = []; this.J = []; this.I = []; this.n = 0; this._out = { L: [0, 0, 0, 0], E: [0, 0, 0, 0], J: [0, 0] }; }

  /**
   * Add a lofted surface. rings: array of rings (each an array of M points). Rings are closed (wrap) in the ring direction.
   * o: { paint(pt, nx,ny,nz, out), flip: 'auto'|true|false, capStart, capEnd }
   */
  grid(rings, o = {}) {
    const R = rings.length, M = rings[0].length;
    const base = this.n;
    const pts = [];           // local vertices: point arrays
    const vi = [];            // vi[i][j] -> local vertex index
    for (let i = 0; i < R; i++) {
      const ring = rings[i];
      let collapsed = true;
      for (let j = 1; j < M && collapsed; j++) {
        const dx = ring[j][0] - ring[0][0], dy = ring[j][1] - ring[0][1], dz = ring[j][2] - ring[0][2];
        if (dx * dx + dy * dy + dz * dz > 1e-6) collapsed = false;
      }
      const row = new Array(M);
      if (collapsed) { const id = pts.length; pts.push(ring[0]); row.fill(id); }
      else for (let j = 0; j < M; j++) { row[j] = pts.length; pts.push(ring[j]); }
      vi.push(row);
    }
    const tris = [];
    const tri = (a, b, c) => { if (a !== b && b !== c && a !== c) tris.push(a, b, c); };
    for (let i = 0; i < R - 1; i++) {
      for (let j = 0; j < M; j++) {
        const j1 = (j + 1) % M;
        const a = vi[i][j], b = vi[i][j1], c = vi[i + 1][j1], d = vi[i + 1][j];
        tri(a, b, c); tri(a, c, d);
      }
    }
    const cap = (ringIdx, start) => {
      const ring = rings[ringIdx];
      let cx = 0, cy = 0, cz = 0;
      for (const p of ring) { cx += p[0]; cy += p[1]; cz += p[2]; }
      cx /= M; cy /= M; cz /= M;
      const ci = pts.length; pts.push([cx, cy, cz, 0, 0]);
      for (let j = 0; j < M; j++) {
        const j1 = (j + 1) % M;
        if (start) tri(ci, vi[ringIdx][j1], vi[ringIdx][j]); else tri(ci, vi[ringIdx][j], vi[ringIdx][j1]);
      }
    };
    if (o.capStart) cap(0, true);
    if (o.capEnd) cap(R - 1, false);

    // normals
    const nv = pts.length;
    const nor = new Float32Array(nv * 3);
    for (let t = 0; t < tris.length; t += 3) {
      const a = pts[tris[t]], b = pts[tris[t + 1]], c = pts[tris[t + 2]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (let k = 0; k < 3; k++) { const id = tris[t + k] * 3; nor[id] += nx; nor[id + 1] += ny; nor[id + 2] += nz; }
    }
    let flip = o.flip === undefined ? 'auto' : o.flip;
    if (flip === 'auto') {
      let cx = 0, cy = 0, cz = 0;
      for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
      cx /= nv; cy /= nv; cz /= nv;
      let s = 0;
      for (let i = 0; i < nv; i++) s += nor[i * 3] * (pts[i][0] - cx) + nor[i * 3 + 1] * (pts[i][1] - cy) + nor[i * 3 + 2] * (pts[i][2] - cz);
      flip = s < 0;
    }
    if (flip) {
      for (let t = 0; t < tris.length; t += 3) { const tmp = tris[t + 1]; tris[t + 1] = tris[t + 2]; tris[t + 2] = tmp; }
      for (let i = 0; i < nor.length; i++) nor[i] = -nor[i];
    }
    const out = this._out;
    for (let i = 0; i < nv; i++) {
      let nx = nor[i * 3], ny = nor[i * 3 + 1], nz = nor[i * 3 + 2];
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      const p = pts[i];
      out.L[0] = out.L[1] = out.L[2] = out.L[3] = 0;
      out.E[0] = out.E[1] = out.E[2] = out.E[3] = 0;
      out.J[0] = out.J[1] = 0;
      if (o.paint) o.paint(p, nx, ny, nz, out);
      this.P.push(p[0], p[1], p[2]); this.N.push(nx, ny, nz);
      this.L.push(out.L[0], out.L[1], out.L[2], out.L[3]);
      this.E.push(out.E[0], out.E[1], out.E[2], out.E[3]);
      this.J.push(out.J[0], out.J[1]);
    }
    for (let t = 0; t < tris.length; t++) this.I.push(base + tris[t]);
    this.n += nv;
    return this;
  }

  get triCount() { return this.I.length / 3; }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('aL', new THREE.Float32BufferAttribute(this.L, 4));
    g.setAttribute('aE', new THREE.Float32BufferAttribute(this.E, 4));
    g.setAttribute('aJ', new THREE.Float32BufferAttribute(this.J, 2));
    g.setIndex(this.n > 65000 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Ring generators
// ---------------------------------------------------------------------------------------------------------------
/** Superellipse ring in the plane spanned by ex, ey around c. ryT / ryB: half extent above / below. n=2 ellipse, >2 boxier. */
export function ringFrame(c, ex, ey, rx, ryT, ryB, K, n = 2, tag = 0) {
  const out = [], e = 2 / n;
  for (let k = 0; k < K; k++) {
    const a = TAU * k / K, co = Math.cos(a), si = Math.sin(a);
    const px = rx * sgn(co) * Math.pow(Math.abs(co), e);
    const py = (si >= 0 ? ryT : ryB) * sgn(si) * Math.pow(Math.abs(si), e);
    out.push([c[0] + ex[0] * px + ey[0] * py, c[1] + ex[1] * px + ey[1] * py, c[2] + ex[2] * px + ey[2] * py, tag, k / K]);
  }
  return out;
}
/** Ring perpendicular to the z axis (fuselage section). */
export const ringZ = (cx, cy, z, rx, ryT, ryB, K, n = 2, tag = 0) => ringFrame([cx, cy, z], X3, Y3, rx, ryT, ryB, K, n, tag);

const NACA = c => 5 * (0.2969 * Math.sqrt(c) - 0.1260 * c - 0.3516 * c * c + 0.2843 * c * c * c - 0.1036 * c * c * c * c) / 0.4965;
/**
 * Airfoil ring. o = leading-edge point, ch = LE->TE vector, nrm = unit thickness direction, T = max thickness (m).
 * tag1 = chord fraction 0..1, tag2 = +1 on the nrm side, -1 on the other. Sharp trailing edge duplicated (crisp edge).
 */
export function ringFoil(o, ch, nrm, T, half, camber = 0) {
  const out = [];
  const pt = (c, side) => {
    const ht = T * 0.5 * NACA(c) + camber * 4 * c * (1 - c);
    const th = T * 0.5 * NACA(c) * side + camber * 4 * c * (1 - c);
    void ht;
    out.push([o[0] + ch[0] * c + nrm[0] * th, o[1] + ch[1] * c + nrm[1] * th, o[2] + ch[2] * c + nrm[2] * th, c, side]);
  };
  for (let i = 0; i <= half; i++) pt(0.5 - 0.5 * Math.cos(Math.PI * i / half), 1);
  for (let i = half; i >= 1; i--) pt(0.5 - 0.5 * Math.cos(Math.PI * i / half), -1);
  return out;
}

/** Cosine-spaced parameter list 0..1 with n+1 entries (dense at both ends). */
export const cosSpace = n => Array.from({ length: n + 1 }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / n));
export const linSpace = n => Array.from({ length: n + 1 }, (_, i) => i / n);

/** Elliptical nose/tail shape factor: 0 at the ends -> 1 in the middle. */
export function bodyShape(t, tn, tt, pn = 0.5, pt = 0.6, tailMin = 0) {
  if (t < tn) return Math.pow(Math.sin(t / tn * Math.PI / 2), pn);
  if (t > 1 - tt) return lerp(tailMin, 1, Math.pow(Math.sin((1 - t) / tt * Math.PI / 2), pt));
  return 1;
}

/** Loft a fuselage along z. o: { z0, z1, ns, K, prof(t,z)->{w,hT,hB,cy,cx,n}, paint, flip, capStart, capEnd } */
export function fuselage(b, d, o) {
  const ns = d.S(o.ns), K = d.K(o.K || 24);
  const rings = [];
  const ts = o.lin ? linSpace(ns) : cosSpace(ns);
  for (const t of ts) {
    const z = lerp(o.z0, o.z1, t), p = o.prof(t, z);
    rings.push(ringZ(p.cx || 0, p.cy || 0, z, p.w, p.hT, p.hB === undefined ? p.hT : p.hB, K, p.n || 2, t));
  }
  b.grid(rings, { paint: o.paint, flip: o.flip, capStart: o.capStart, capEnd: o.capEnd });
}

/** Ellipsoid / egg: centre c, radii, with n squareness. Built as a z-lofted fuselage. */
export function ellipsoid(b, d, c, rx, ry, rz, o = {}) {
  fuselage(b, d, {
    z0: c[2] - rz, z1: c[2] + rz, ns: o.ns || 10, K: o.K || 20, paint: o.paint, flip: o.flip,
    prof: t => { const s = Math.sin(Math.PI * t); return { w: rx * Math.pow(s, 1 / (o.n || 2) * 1) , hT: ry * Math.pow(s, 1 / (o.n || 2)), hB: (o.ryB || ry) * Math.pow(s, 1 / (o.n || 2)), cx: c[0], cy: c[1], n: o.sq || 2 }; },
  });
}

/**
 * Foil loft. spec(s) -> { o:[x,y,z] LE point, ch:[x,y,z] LE->TE, n:[x,y,z] thickness dir, T }. s in 0..1 across stations (cosSpace/linSpace).
 * Returns nothing; adds the surface. capStart/capEnd close the span ends.
 */
export function foilLoft(b, d, o) {
  const ns = d.S(o.ns), half = d.H(o.half || 14);
  const rings = [];
  const ts = o.lin ? linSpace(ns) : cosSpace(ns);
  for (const s of ts) {
    const st = o.spec(s);
    const r = ringFoil(st.o, st.ch, st.n, st.T, half, st.camber || 0);
    // carry the span coordinate in tag... painters get (c, side) only; span available through position
    rings.push(r);
  }
  b.grid(rings, { paint: o.paint, flip: o.flip, capStart: o.capStart !== false, capEnd: o.capEnd !== false });
}

/** Tube along a path. path(t) -> { c:[x,y,z], ex, ey, rx, ry }. */
export function tube(b, d, o) {
  const ns = d.S(o.ns), K = d.K(o.K || 16);
  const rings = [];
  for (const t of (o.lin ? linSpace(ns) : cosSpace(ns))) {
    const p = o.path(t);
    rings.push(ringFrame(p.c, p.ex, p.ey, p.rx, p.ry, p.ry2 === undefined ? p.ry : p.ry2, K, p.n || 2, t));
  }
  b.grid(rings, { paint: o.paint, flip: o.flip, capStart: o.capStart, capEnd: o.capEnd });
}

/**
 * Rocket nozzle bell (outer shell + hollow glowing interior), exit plane at z = zExit, centred at (x,y).
 * Painter: outer = dark trim, interior ramps into heat emissive towards the inner disc.
 */
export function nozzle(b, d, x, y, zExit, len, r, o = {}) {
  const K = d.K(16);
  const z0 = zExit - len;
  const seq = [   // [z, radius, tag]   tag 0 = outer shell, 0.3..1 = interior heat ramp (tag2 = lip marker)
    [z0 - 0.05, r * 0.92, 0], [z0 + len * 0.35, r * 0.84, 0], [z0 + len * 0.72, r * 0.9, 0], [zExit - 0.02, r * 1.02, 0],
    [zExit, r * 1.0, 0.15], [zExit - len * 0.18, r * 0.84, 0.3], [zExit - len * 0.45, r * 0.7, 0.6], [zExit - len * 0.62, r * 0.45, 1.0], [zExit - len * 0.68, 0.0, 1.0],
  ];
  const rings = seq.map(s => ringZ(x, y, s[0], Math.max(s[1], 0.0001), Math.max(s[1], 0.0001), Math.max(s[1], 0.0001), K, 2, s[2]));
  b.grid(rings, {
    flip: o.flip === undefined ? 'auto' : o.flip,
    paint: (p, nx, ny, nz, out) => {
      const tg = p[3];
      if (tg === 0) { out.L[1] = 1; out.L[0] = F(p[2] - (zExit - 0.16), 0.3) > 0.5 && o.ring ? 1 : 0; out.L[3] = 0; out.E[2] = 0; }
      else { out.L[1] = 1; out.E[2] = tg; }
    },
  });
  return { x, y, z: zExit, r };
}

/** Utility: add all geometry of builders `bs` into one. (Builders already share the attribute layout.) */
export function triangleCount(geo) { return geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3; }
