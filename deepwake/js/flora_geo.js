// flora_geo.js — tiny procedural low-poly geometry toolkit for the flora module (no external assets).
//
//   GB            geometry accumulator: positions + vertex colours (HDR allowed) + uv + per-vertex glow weight (aGlow) + indices
//   tube / ribbon / blob / lathe / box / torus ...   primitives that append to a GB
//   makeNoise3    seeded value noise
// Winding convention: all closed solids are built counter-clockwise seen from OUTSIDE (so FrontSide materials work).
// Sweep frames use e1 x e2 = tangent; a ring point is  c + r (cos phi e1 + sin phi e2).
import * as THREE from 'three';
import { mulberry32 } from './config.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------------------------------------------
// noise
// ---------------------------------------------------------------------------------------------------------------
function hash3(x, y, z, s) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1274126177) ^ Math.imul((s | 0) + 1013904223, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** seeded 3-D value noise in [-1,1] (smooth). */
export function makeNoise3(seed = 1) {
  return function noise3(x, y, z) {
    const xf = Math.floor(x), yf = Math.floor(y), zf = Math.floor(z);
    let fx = x - xf, fy = y - yf, fz = z - zf;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
    const a = hash3(xf, yf, zf, seed), b = hash3(xf + 1, yf, zf, seed), c = hash3(xf, yf + 1, zf, seed), d = hash3(xf + 1, yf + 1, zf, seed);
    const e = hash3(xf, yf, zf + 1, seed), f = hash3(xf + 1, yf, zf + 1, seed), g = hash3(xf, yf + 1, zf + 1, seed), h = hash3(xf + 1, yf + 1, zf + 1, seed);
    const x0 = a + (b - a) * fx, x1 = c + (d - c) * fx, x2 = e + (f - e) * fx, x3 = g + (h - g) * fx;
    const y0 = x0 + (x1 - x0) * fy, y1 = x2 + (x3 - x2) * fy;
    return (y0 + (y1 - y0) * fz) * 2 - 1;
  };
}
/** 2-D hash/value noise helpers used by placement: [0,1) */
export function hash2(ix, iz, seed = 0) {
  return hash3(ix, 0, iz, seed);
}
export function vnoise2(x, z, seed = 0) {
  const xf = Math.floor(x), zf = Math.floor(z);
  let fx = x - xf, fz = z - zf;
  fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
  const a = hash3(xf, 0, zf, seed), b = hash3(xf + 1, 0, zf, seed), c = hash3(xf, 0, zf + 1, seed), d = hash3(xf + 1, 0, zf + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

// ---------------------------------------------------------------------------------------------------------------
// small math
// ---------------------------------------------------------------------------------------------------------------
export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
/** interpolate a palette array of [r,g,b] by t in 0..1 */
export function palAt(arr, t) {
  const n = arr.length;
  if (n === 1) return arr[0];
  const f = clamp01(t) * (n - 1), i = Math.min(n - 2, Math.floor(f));
  return mix3(arr[i], arr[i + 1], f - i);
}
export const hexToLin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

const _v = new THREE.Vector3(), _w = new THREE.Vector3();

// ---------------------------------------------------------------------------------------------------------------
// geometry builder
// ---------------------------------------------------------------------------------------------------------------
export class GB {
  constructor() { this.p = []; this.c = []; this.uv = []; this.g = []; this.i = []; }
  get n() { return this.p.length / 3; }
  /** add a vertex; returns its index */
  v(x, y, z, r = 1, g = 1, b = 1, u = 0, w = 0, gl = 0) {
    const k = this.p.length / 3;
    this.p.push(x, y, z); this.c.push(r, g, b); this.uv.push(u, w); this.g.push(gl);
    return k;
  }
  t(a, b, c) { this.i.push(a, b, c); }
  q(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  /** append another builder, transformed by a Matrix4 (or array [x,y,z] translation) */
  append(o, m) {
    const base = this.p.length / 3;
    const n = o.p.length / 3;
    if (m && m.isMatrix4) {
      const e = m.elements;
      for (let i = 0; i < n; i++) {
        const x = o.p[i * 3], y = o.p[i * 3 + 1], z = o.p[i * 3 + 2];
        this.p.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
      }
    } else if (Array.isArray(m)) {
      for (let i = 0; i < n; i++) this.p.push(o.p[i * 3] + m[0], o.p[i * 3 + 1] + m[1], o.p[i * 3 + 2] + m[2]);
    } else {
      for (let i = 0; i < n * 3; i++) this.p.push(o.p[i]);
    }
    for (let i = 0; i < o.c.length; i++) this.c.push(o.c[i]);
    for (let i = 0; i < o.uv.length; i++) this.uv.push(o.uv[i]);
    for (let i = 0; i < o.g.length; i++) this.g.push(o.g[i]);
    for (let i = 0; i < o.i.length; i++) this.i.push(o.i[i] + base);
    return this;
  }
  /** apply a Matrix4 to existing vertices in place */
  transform(m) {
    const e = m.elements, p = this.p;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      p[i] = e[0] * x + e[4] * y + e[8] * z + e[12]; p[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; p[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    return this;
  }
  /** multiply all vertex colours */
  tint(r, g, b) { const c = this.c; for (let i = 0; i < c.length; i += 3) { c[i] *= r; c[i + 1] *= g; c[i + 2] *= b; } return this; }
  /**
   * Finish into a BufferGeometry. flat=true de-indexes and uses face normals (faceted rock look).
   * Attributes: position, normal, color, uv, aGlow.
   */
  geo({ flat = false } = {}) {
    const g = new THREE.BufferGeometry();
    let P = this.p, C = this.c, U = this.uv, G = this.g, I = this.i;
    if (flat) {
      const nP = [], nC = [], nU = [], nG = [], nN = [];
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2];
        _v.set(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]);
        _w.set(P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]);
        _v.cross(_w);
        const l = _v.length();
        if (l < 1e-12) continue;
        _v.multiplyScalar(1 / l);
        for (const k of [a, b, c]) {
          nP.push(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]);
          nC.push(C[k * 3], C[k * 3 + 1], C[k * 3 + 2]);
          nU.push(U[k * 2], U[k * 2 + 1]); nG.push(G[k]); nN.push(_v.x, _v.y, _v.z);
        }
      }
      g.setAttribute('position', new THREE.Float32BufferAttribute(nP, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nN, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(nC, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(nU, 2));
      g.setAttribute('aGlow', new THREE.Float32BufferAttribute(nG, 1));
    } else {
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
      g.setAttribute('aGlow', new THREE.Float32BufferAttribute(G, 1));
      g.setIndex(I);
      g.computeVertexNormals();
    }
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// sweep frames
// ---------------------------------------------------------------------------------------------------------------
/** parallel-transport frames along a polyline of [x,y,z]; returns {T:[...], E1:[...], E2:[...]} (arrays of [x,y,z]) */
function sweepFrames(pts, up0) {
  const n = pts.length;
  const T = [], E1 = [], E2 = [];
  const t = new THREE.Vector3(), prev = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), tmp = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    t.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (t.lengthSq() < 1e-12) t.set(0, 1, 0);
    t.normalize();
    if (i === 0) {
      const ref = up0 ? tmp.set(up0[0], up0[1], up0[2]) : (Math.abs(t.y) < 0.9 ? tmp.set(0, 1, 0) : tmp.set(1, 0, 0));
      // e2 = ref - (ref.t) t ; e1 = e2 x t   (so e1 x e2 = t)
      e2.copy(ref).addScaledVector(t, -ref.dot(t)).normalize();
      e1.crossVectors(e2, t).normalize();
    } else {
      // rotate previous frame onto the new tangent (minimal rotation)
      tmp.crossVectors(prev, t);
      const s = tmp.length(), c = prev.dot(t);
      if (s > 1e-8) {
        tmp.multiplyScalar(1 / s);
        const ang = Math.atan2(s, c);
        e1.applyAxisAngle(tmp, ang); e2.applyAxisAngle(tmp, ang);
      }
      e1.crossVectors(e2, t).normalize();
      e2.crossVectors(t, e1).normalize();
    }
    prev.copy(t);
    T.push([t.x, t.y, t.z]); E1.push([e1.x, e1.y, e1.z]); E2.push([e2.x, e2.y, e2.z]);
  }
  return { T, E1, E2 };
}

/**
 * Sweep a (possibly elliptical) tube along a polyline.
 * opts: radius(t) | number, sides, color(t, k) -> [r,g,b], glow(t,k)->0..1, cap: 'tip'|'flat'|'none' (end), capStart: bool, up0, squash [a,b] ellipse scale
 * returns { start, rings } indices.
 */
export function tube(gb, pts, opts = {}) {
  const n = pts.length;
  const sides = opts.sides || 6;
  const rf = typeof opts.radius === 'function' ? opts.radius : (() => opts.radius ?? 0.1);
  const cf = opts.color || (() => [1, 1, 1]);
  const gf = opts.glow || null;
  const sq = opts.squash || [1, 1];
  const { T, E1, E2 } = sweepFrames(pts, opts.up0);
  const start = gb.n;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1), r = Math.max(rf(t, i), 0);
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * TAU, ca = Math.cos(a) * r * sq[0], sa = Math.sin(a) * r * sq[1];
      const col = cf(t, k / sides, i);
      gb.v(pts[i][0] + E1[i][0] * ca + E2[i][0] * sa, pts[i][1] + E1[i][1] * ca + E2[i][1] * sa, pts[i][2] + E1[i][2] * ca + E2[i][2] * sa,
        col[0], col[1], col[2], k / sides, t, gf ? gf(t, k / sides, i) : 0);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const a0 = start + i * sides, b0 = a0 + sides;
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides;
      gb.q(a0 + k, a0 + k1, b0 + k1, b0 + k);
    }
  }
  const cap = opts.cap || 'tip';
  if (cap !== 'none') {
    const l = n - 1, r = Math.max(rf(1, l), 0);
    const h = cap === 'tip' ? Math.max(r * 0.9, 0.001) : 0;
    const col = cf(1, 0, l);
    const tip = gb.v(pts[l][0] + T[l][0] * h, pts[l][1] + T[l][1] * h, pts[l][2] + T[l][2] * h, col[0], col[1], col[2], 0.5, 1, gf ? gf(1, 0, l) : 0);
    const b0 = start + l * sides;
    for (let k = 0; k < sides; k++) gb.t(b0 + k, b0 + (k + 1) % sides, tip);
  }
  if (opts.capStart) {
    const r = Math.max(rf(0, 0), 0);
    const col = cf(0, 0, 0);
    const c0 = gb.v(pts[0][0] - T[0][0] * r * 0.3, pts[0][1] - T[0][1] * r * 0.3, pts[0][2] - T[0][2] * r * 0.3, col[0], col[1], col[2], 0.5, 0, 0);
    for (let k = 0; k < sides; k++) gb.t(start + (k + 1) % sides, start + k, c0);
  }
  return { start, rings: n, sides };
}

/**
 * Ribbon along a polyline: width w(t), twisted about the path by twist(t) radians, optional cupping (curl) cup(t).
 * Two-sided look is done by the material (DoubleSide). uv = (across 0..1, along 0..1). opts.segs ignored (use pts count).
 * widthDir: initial direction of the width axis.
 */
export function ribbon(gb, pts, opts = {}) {
  const n = pts.length;
  const wf = typeof opts.width === 'function' ? opts.width : (() => opts.width ?? 1);
  const tw = opts.twist || (() => 0);
  const cf = opts.color || (() => [1, 1, 1]);
  const gf = opts.glow || null;
  const across = opts.across || 2;          // vertices across the width (2 = flat strip, 3 = with centre rib, ...)
  const cup = opts.cup || null;             // cup(t, x) -> offset along the surface normal for x in -1..1
  const { T, E1, E2 } = sweepFrames(pts, opts.widthDir);
  const start = gb.n;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1), w = wf(t, i) * 0.5, ang = tw(t, i);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    // width axis = E1 rotated by ang about the tangent (towards E2); normal axis = the other one
    const wx = E1[i][0] * ca + E2[i][0] * sa, wy = E1[i][1] * ca + E2[i][1] * sa, wz = E1[i][2] * ca + E2[i][2] * sa;
    const nx = -E1[i][0] * sa + E2[i][0] * ca, ny = -E1[i][1] * sa + E2[i][1] * ca, nz = -E1[i][2] * sa + E2[i][2] * ca;
    for (let k = 0; k < across; k++) {
      const x = across === 1 ? 0 : (k / (across - 1)) * 2 - 1;
      const off = cup ? cup(t, x) : 0;
      const col = cf(t, x, i);
      gb.v(pts[i][0] + wx * w * x + nx * off, pts[i][1] + wy * w * x + ny * off, pts[i][2] + wz * w * x + nz * off,
        col[0], col[1], col[2], (x + 1) * 0.5, t, gf ? gf(t, x, i) : 0);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const a0 = start + i * across, b0 = a0 + across;
    for (let k = 0; k < across - 1; k++) gb.q(a0 + k, a0 + k + 1, b0 + k + 1, b0 + k);
  }
  return { start };
}

// ---------------------------------------------------------------------------------------------------------------
// icosphere blob
// ---------------------------------------------------------------------------------------------------------------
const T_ = (1 + Math.sqrt(5)) / 2;
const ICO_V = [[-1, T_, 0], [1, T_, 0], [-1, -T_, 0], [1, -T_, 0], [0, -1, T_], [0, 1, T_], [0, -1, -T_], [0, 1, -T_], [T_, 0, -1], [T_, 0, 1], [-T_, 0, -1], [-T_, 0, 1]].map(v => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; });
const ICO_I = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
const icoCache = new Map();
function icosphere(sub) {
  if (icoCache.has(sub)) return icoCache.get(sub);
  let V = ICO_V.map(v => v.slice()), I = ICO_I.slice();
  for (let s = 0; s < sub; s++) {
    const mid = new Map(), NI = [];
    const getMid = (a, b) => {
      const key = a < b ? a * 100000 + b : b * 100000 + a;
      let m = mid.get(key);
      if (m === undefined) {
        const x = (V[a][0] + V[b][0]) / 2, y = (V[a][1] + V[b][1]) / 2, z = (V[a][2] + V[b][2]) / 2, l = Math.hypot(x, y, z);
        V.push([x / l, y / l, z / l]); m = V.length - 1; mid.set(key, m);
      }
      return m;
    };
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2], ab = getMid(a, b), bc = getMid(b, c), ca = getMid(c, a);
      NI.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    I = NI;
  }
  const out = { V, I };
  icoCache.set(sub, out);
  return out;
}

/**
 * Displaced / squashed icosphere. opts: sub (0-3), r [rx,ry,rz] | number, disp(nx,ny,nz,i) -> radial multiplier,
 * color(x,y,z,nx,ny,nz) -> [r,g,b], glow(...)->0..1, cutY: flatten everything below this unit-sphere y to it (flat base), center [x,y,z]
 */
export function blob(gb, opts = {}) {
  const { V, I } = icosphere(opts.sub ?? 2);
  const r = Array.isArray(opts.r) ? opts.r : [opts.r ?? 1, opts.r ?? 1, opts.r ?? 1];
  const c0 = opts.center || [0, 0, 0];
  const df = opts.disp || (() => 1), cf = opts.color || (() => [1, 1, 1]), gf = opts.glow || null;
  const cutY = opts.cutY ?? -2;
  const base = gb.n;
  for (let i = 0; i < V.length; i++) {
    let [nx, ny, nz] = V[i];
    const d = df(nx, ny, nz, i);
    let x = nx * d, y = ny * d, z = nz * d;
    if (y < cutY) y = cutY;
    const px = c0[0] + x * r[0], py = c0[1] + y * r[1], pz = c0[2] + z * r[2];
    const col = cf(px, py, pz, nx, ny, nz);
    gb.v(px, py, pz, col[0], col[1], col[2], 0.5 + Math.atan2(nz, nx) / TAU, 0.5 + Math.asin(ny) / Math.PI, gf ? gf(px, py, pz, nx, ny, nz) : 0);
  }
  for (let t = 0; t < I.length; t += 3) gb.t(base + I[t], base + I[t + 1], base + I[t + 2]);
  return gb;
}

/**
 * Surface of revolution around +Y. profile: array of [radius, y] bottom -> top. wobble(angle, t, k) multiplies the radius.
 * opts: sides, color(t, a01, k) -> [r,g,b], glow(t,a01,k), capTop: true|false|'tip', capBottom: bool, center [x,z]
 */
export function lathe(gb, profile, opts = {}) {
  const sides = opts.sides || 8;
  const wob = opts.wobble || (() => 1);
  const cf = opts.color || (() => [1, 1, 1]);
  const gf = opts.glow || null;
  const n = profile.length;
  const cx = opts.center ? opts.center[0] : 0, cz = opts.center ? opts.center[1] : 0;
  const start = gb.n;
  for (let k = 0; k < n; k++) {
    const t = n === 1 ? 0 : k / (n - 1);
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * TAU, rr = profile[k][0] * wob(a, t, k);
      const col = cf(t, j / sides, k);
      gb.v(cx + Math.sin(a) * rr, profile[k][1], cz + Math.cos(a) * rr, col[0], col[1], col[2], j / sides, t, gf ? gf(t, j / sides, k) : 0);
    }
  }
  for (let k = 0; k < n - 1; k++) {
    const a0 = start + k * sides, b0 = a0 + sides;
    for (let j = 0; j < sides; j++) { const j1 = (j + 1) % sides; gb.q(a0 + j, a0 + j1, b0 + j1, b0 + j); }
  }
  const capTop = opts.capTop === undefined ? true : opts.capTop;
  if (capTop) {
    const l = n - 1, b0 = start + l * sides;
    const col = cf(1, 0, l);
    const c = gb.v(cx, profile[l][1] + (capTop === 'tip' ? profile[l][0] * 0.8 : 0), cz, col[0], col[1], col[2], 0.5, 1, gf ? gf(1, 0, l) : 0);
    for (let j = 0; j < sides; j++) gb.t(b0 + j, b0 + (j + 1) % sides, c);
  }
  if (opts.capBottom) {
    const col = cf(0, 0, 0);
    const c = gb.v(cx, profile[0][1], cz, col[0], col[1], col[2], 0.5, 0, 0);
    for (let j = 0; j < sides; j++) gb.t(start + (j + 1) % sides, start + j, c);
  }
  return { start, sides, rings: n };
}

/** Axis-aligned box [x0..x1]x[y0..y1]x[z0..z1] with per-face colour multipliers (top brighter, bottom darker). */
export function box(gb, x0, y0, z0, x1, y1, z1, col = [1, 1, 1], gl = 0) {
  const f = (pts, shade, nrm) => {
    const c = [col[0] * shade, col[1] * shade, col[2] * shade];
    const k = pts.map((p) => gb.v(p[0], p[1], p[2], c[0], c[1], c[2], 0, 0, gl));
    gb.q(k[0], k[1], k[2], k[3]);
  };
  f([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], 0.85);   // +x
  f([[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]], 0.8);    // -x
  f([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], 1.1);    // +y
  f([[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]], 0.55);   // -y
  f([[x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x0, y0, z1]], 0.9);    // +z
  f([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], 0.75);   // -z
  return gb;
}

/** small torus (chain links, rings) in the XY plane around the origin */
export function torus(gb, R, r, segR = 8, segr = 5, col = [1, 1, 1]) {
  const start = gb.n;
  for (let i = 0; i < segR; i++) {
    const a = (i / segR) * TAU;
    for (let j = 0; j < segr; j++) {
      const b = (j / segr) * TAU, rr = R + Math.cos(b) * r;
      gb.v(Math.cos(a) * rr, Math.sin(a) * rr, Math.sin(b) * r, col[0], col[1], col[2]);
    }
  }
  for (let i = 0; i < segR; i++) for (let j = 0; j < segr; j++) {
    const i1 = (i + 1) % segR, j1 = (j + 1) % segr;
    gb.q(start + i * segr + j, start + i1 * segr + j, start + i1 * segr + j1, start + i * segr + j1);
  }
  return gb;
}

/** single quad / disc helpers */
export function disc(gb, cx, cy, cz, nx, ny, nz, rad, col, gl = 0, seg = 8) {
  const n = new THREE.Vector3(nx, ny, nz).normalize();
  const a = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const e1 = new THREE.Vector3().crossVectors(a, n).normalize(), e2 = new THREE.Vector3().crossVectors(n, e1);
  const c = gb.v(cx, cy, cz, col[0], col[1], col[2], 0.5, 0.5, gl);
  const ring = [];
  for (let i = 0; i < seg; i++) {
    const t = (i / seg) * TAU;
    ring.push(gb.v(cx + (e1.x * Math.cos(t) + e2.x * Math.sin(t)) * rad, cy + (e1.y * Math.cos(t) + e2.y * Math.sin(t)) * rad, cz + (e1.z * Math.cos(t) + e2.z * Math.sin(t)) * rad, col[0], col[1], col[2], 0, 0, gl));
  }
  for (let i = 0; i < seg; i++) gb.t(c, ring[i], ring[(i + 1) % seg]);
  return gb;
}

// ---------------------------------------------------------------------------------------------------------------
// misc
// ---------------------------------------------------------------------------------------------------------------
export { mulberry32, TAU };

/** polyline helper: quadratic/cubic bend path from base going up (+Y) with lean/curl. returns array of [x,y,z] */
export function bendPath(n, height, lean = 0, curl = 0, dirAngle = 0, wave = 0, wavePhase = 0, waveFreq = 2) {
  const pts = [];
  const cd = Math.cos(dirAngle), sd = Math.sin(dirAngle), pd = -sd, pc = cd;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1);
    const off = lean * height * t * t + curl * height * t * t * t;
    const wv = wave * Math.sin(wavePhase + t * waveFreq * Math.PI) * t;
    pts.push([cd * off + pd * wv, t * height, sd * off + pc * wv]);
  }
  return pts;
}
