// flora_place.js — placement engine for the flora module: instance records, corridor-clearance checks, floor / wall / stack
// helpers. Section "composers" live in flora_compose.js.
//
// Instance record storage (per variant index vi): lists[vi] = { m:[16 floats per inst], c:[3 per inst], s:[wrapped s], r:[rank 0..1], mj:[0/1] }
import * as THREE from 'three';
import { mulberry32, vnoise2, clamp01, lerp, mix3, palAt, TAU } from './flora_geo.js';
import { TrackFrame } from './track.js';

const Y = new THREE.Vector3(0, 1, 0);

// ---- start/finish gate keep-out (guides_gate.js: frame ring R0+1.5, pylons at +-(Rg+2.6) down to the seabed, crown banner above) -------------------
// A list of spheres [x,y,z,r] approximating the gate structure plus a bounding sphere; flora never grows into it.
function buildGateKeepOut(track, terrain) {
  try {
    const R0 = track.radiusAt(0), Rg = R0 + 1.5, tf = track.frameAt(0);
    const M = new THREE.Matrix4().makeBasis(tf.right, tf.up, new THREE.Vector3().copy(tf.tangent).negate()).setPosition(tf.pos);
    const W = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(M);
    const parts = [];
    for (let i = 0; i < 40; i++) { const a = (i / 40) * TAU; const p = W(Math.cos(a) * Rg, Math.sin(a) * Rg, 0); parts.push(p.x, p.y, p.z, 2.6); }
    const crownY = Rg + 4.2, crownW = Math.min(30, Rg * 1.45);
    for (let x = -crownW / 2 - 2; x <= crownW / 2 + 2; x += 3) { const p = W(x, crownY, 0); parts.push(p.x, p.y, p.z, 5.4); }
    const topY = Rg * 0.35;
    let low = tf.pos.y;
    for (const sx of [-1, 1]) {
      const top = W(sx * (Rg + 2.6), topY, 0);
      let fy = terrain && terrain.floorY ? terrain.floorY(top.x, top.z) + 0.8 : top.y - 30;
      fy = Math.min(top.y - 8, Math.max(top.y - 55, Number.isFinite(fy) ? fy : top.y - 30));
      low = Math.min(low, fy);
      for (let d = 0; d <= top.y - fy + 0.01; d += 2.5) parts.push(top.x, top.y - d, top.z, d > top.y - fy - 7 ? 5.0 : 3.6);
      for (let t = 0; t <= 1.001; t += 0.25) {
        const a = W(sx * (Rg + 2.6), topY, 0), b = W(sx * Rg * 0.97, topY * 0.55, 0); a.lerp(b, t); parts.push(a.x, a.y, a.z, 1.9);
        const a2 = W(sx * (Rg + 2.6), -Rg * 0.22, 0), b2 = W(sx * Rg * 0.8, -Rg * 0.52, 0); a2.lerp(b2, t); parts.push(a2.x, a2.y, a2.z, 1.7);
      }
    }
    const rBound = Math.max(Rg + 12, tf.pos.y - low + 8);
    return { parts: new Float32Array(parts), cx: tf.pos.x, cy: tf.pos.y - rBound * 0.35, cz: tf.pos.z, r: rBound * 1.5 };
  } catch (e) { return null; }
}
function gateFree(G, V, e, cx, cy, cz, rr, sx, sy, sz) {
  const dx = cx - G.cx, dy = cy - G.cy, dz = cz - G.cz;
  if (dx * dx + dy * dy + dz * dz > (G.r + rr) * (G.r + rr)) return true;
  const P = G.parts, cells = V.cells;
  for (let i = 0; i < cells.length; i += 6) {
    const x = cells[i], y = cells[i + 1], z = cells[i + 2];
    const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
    const r = Math.hypot(cells[i + 3] * sx, cells[i + 4] * sy, cells[i + 5] * sz) * 0.8 + 0.5;
    for (let j = 0; j < P.length; j += 4) {
      const ax = wx - P[j], ay = wy - P[j + 1], az = wz - P[j + 2], rs = r + P[j + 3];
      if (ax * ax + ay * ay + az * az < rs * rs) return false;
    }
  }
  return true;
}

export class Placer {
  constructor(ctx, env, variants, seed) {
    this.track = ctx.track; this.terrain = ctx.terrain; this.biome = ctx.biome;
    this.env = env; this.variants = variants;
    this.L = this.track.length;
    this.rng = mulberry32(seed);
    this.idx = {};
    variants.forEach((v, i) => { this.idx[v.key] = i; });
    this.lists = variants.map(() => ({ m: [], c: [], s: [], r: [], mj: [] }));
    this.F = this.biome.features || {};
    this.P = env.P;
    this.f = new TrackFrame();
    this._fs = NaN;
    this.q = new THREE.Quaternion(); this.q2 = new THREE.Quaternion(); this.pos = new THREE.Vector3(); this.scl = new THREE.Vector3();
    this.m = new THREE.Matrix4(); this.e = new THREE.Euler(); this.tmp = new THREE.Vector3(); this.nrm = new THREE.Vector3(); this.pp = new THREE.Vector3();
    this.col = [1, 1, 1];
    this.count = 0; this.rejected = 0; this.shrunk = 0;
    this.keepStats = null;
    this.gate = buildGateKeepOut(this.track, this.terrain);
  }

  // ---- random helpers --------------------------------------------------------------------------------------------
  rnd() { return this.rng(); }
  range(a, b) { return a + (b - a) * this.rng(); }
  chance(p) { return this.rng() < p; }
  side() { return this.rng() < 0.5 ? -1 : 1; }
  pick(arr) { return arr[Math.floor(this.rng() * arr.length) % arr.length]; }
  pickW(pairs) {
    let t = 0; for (const p of pairs) t += p[1];
    let r = this.rng() * t;
    for (const p of pairs) { r -= p[1]; if (r <= 0) return p[0]; }
    return pairs[pairs.length - 1][0];
  }
  /** stochastic rounding of an expected count */
  n(x) { const f = Math.floor(x); return f + (this.rng() < x - f ? 1 : 0); }
  has(key) { return this.idx[key] !== undefined; }

  // ---- track queries ----------------------------------------------------------------------------------------------
  frame(s) { if (s !== this._fs) { this.track.frameAt(s, this.f); this._fs = s; } return this.f; }
  R(s) { return this.track.radiusAt(s); }
  floorY(x, z) { return this.terrain.floorY(x, z); }

  /** min over nearby centerline samples of (distance to sample - corridor radius at sample). sHint in meters. */
  clearanceAt(x, y, z, sHint, win = 60, step = 2) {
    const tr = this.track, P = tr.P, Rt = tr.R, N = tr.sampleCount;
    const i0 = Math.round(tr.wrap(sHint) * tr.invDs);
    let best = Infinity;
    for (let k = -win; k <= win; k += step) {
      let i = i0 + k; if (i < 0) i += N; else if (i >= N) i -= N;
      const dx = x - P[i * 3], dy = y - P[i * 3 + 1], dz = z - P[i * 3 + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - Rt[i];
      if (d < best) best = d;
    }
    return best;
  }

  /** fits() for V and for every lower-quality stand-in (its `like` chain), so substituted geometry never intrudes either */
  fitsChain(V, sx, sy, sz, sHint, margin) {
    let guard = 0;
    while (V && guard++ < 6) {
      if (!this.fits(V, sx, sy, sz, sHint, margin)) return false;
      if (V.like === V.key) break;
      const n = this.idx[V.like];
      V = n === undefined ? null : this.variants[n];
    }
    return true;
  }

  /** does variant V (with matrix this.m and scale sx,sy,sz) keep `margin` metres from the corridor? */
  fits(V, sx, sy, sz, sHint, margin) {
    const e = this.m.elements;
    // whole-object sphere first
    const b = V.bound;
    const cx = e[0] * b[0] + e[4] * b[1] + e[8] * b[2] + e[12], cy = e[1] * b[0] + e[5] * b[1] + e[9] * b[2] + e[13], cz = e[2] * b[0] + e[6] * b[1] + e[10] * b[2] + e[14];
    const rr = Math.hypot(b[3] * sx, b[4] * sy, b[5] * sz);
    if (this.gate && !gateFree(this.gate, V, e, cx, cy, cz, rr, sx, sy, sz)) return false;
    if (this.clearanceAt(cx, cy, cz, sHint, 70, 3) - rr >= margin) return true;
    const cells = V.cells;
    for (let i = 0; i < cells.length; i += 6) {
      const x = cells[i], y = cells[i + 1], z = cells[i + 2];
      const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
      const r = Math.hypot(cells[i + 3] * sx, cells[i + 4] * sy, cells[i + 5] * sz);
      if (this.clearanceAt(wx, wy, wz, sHint) - r < margin) return false;
    }
    return true;
  }

  // ---- colours ----------------------------------------------------------------------------------------------------
  colorFor(V, s, lat) {
    const c = this.col, P = this.P, r = this.rng;
    switch (V.col) {
      case 'coral': {
        const n = vnoise2(s * 0.035 + 7.3, lat * 0.05, 5) * 0.8 + 0.1 + (r() - 0.5) * 0.3;
        const base = P.coral[Math.min(P.coral.length - 1, Math.floor(clamp01(n) * P.coral.length))], k = (0.82 + 0.34 * r()) * this.env.gain.coral;
        c[0] = base[0] * k; c[1] = base[1] * k; c[2] = base[2] * k; break;
      }
      case 'kelp': {
        const n = vnoise2(s * 0.03 + 2.1, lat * 0.04, 9) + (r() - 0.5) * 0.25;
        const base = palAt(P.kelp, clamp01(n)), k = (0.8 + 0.45 * r()) * this.env.gain.kelp;
        c[0] = base[0] * k; c[1] = base[1] * k; c[2] = base[2] * k; break;
      }
      case 'glow': {
        const t = r() < 0.55 ? 0.05 + 0.2 * r() : 0.7 + 0.3 * r();
        const g = mix3(P.glowA, P.glowB, t), k = 0.7 + 0.4 * r();
        c[0] = g[0] * k; c[1] = g[1] * k; c[2] = g[2] * k; break;
      }
      default: {
        const k = (0.86 + 0.28 * r()) * (V.mat === 'metal' ? 1 + 0.5 * this.env.dark : this.env.gain.rock), w = (r() - 0.5) * 0.1;
        c[0] = k * (1 + w); c[1] = k; c[2] = k * (1 - w);
      }
    }
    return c;
  }

  // ---- spawning ---------------------------------------------------------------------------------------------------
  /**
   * Add an instance of variant `key` at (px,py,pz).
   * o: scale | sx,sy,sz ; yaw ; up:[x,y,z] (local +Y direction) ; rot:[rx,ry,rz] (Euler YXZ, overrides up/yaw) ; s (clearance hint, default current)
   *    color:[r,g,b] ; lat (for patch colours) ; major (survives LOW) ; check=false to skip clearance ; shrink:'all'|'xz'|'none' ; margin
   * returns true if committed.
   */
  spawn(key, px, py, pz, o = {}) {
    const vi = this.idx[key];
    if (vi === undefined) return false;
    const V = this.variants[vi], sc = o.scale ?? 1;
    let sx = o.sx ?? sc, sy = o.sy ?? sc, sz = o.sz ?? sc;
    const s = o.s !== undefined ? o.s : this._fs;
    if (o.rot) this.q.setFromEuler(this.e.set(o.rot[0], o.rot[1], o.rot[2], 'YXZ'));
    else {
      if (o.up) { this.tmp.set(o.up[0], o.up[1], o.up[2]).normalize(); this.q.setFromUnitVectors(Y, this.tmp); } else this.q.identity();
      this.q2.setFromAxisAngle(Y, o.yaw ?? this.rng() * TAU); this.q.multiply(this.q2);
    }
    this.pos.set(px, py, pz);
    const margin = (o.margin ?? 0.6) + V.sway * 0.8;
    const shrink = o.shrink || 'all', tries = o.check === false || shrink === 'none' ? 1 : 3;
    let ok = false;
    for (let t = 0; t < tries; t++) {
      this.scl.set(sx, sy, sz);
      this.m.compose(this.pos, this.q, this.scl);
      if (o.check === false || this.fitsChain(V, sx, sy, sz, s, margin)) { ok = true; break; }
      if (t === 0) this.shrunk++;
      const k = 0.66;
      sx *= k; sz *= k; if (shrink === 'all') sy *= k;
    }
    if (!ok) { this.rejected++; return false; }
    const L = this.lists[vi];
    const e = this.m.elements;
    for (let i = 0; i < 16; i++) L.m.push(e[i]);
    const c = o.color || this.colorFor(V, s, o.lat ?? 0);
    L.c.push(c[0], c[1], c[2]);
    L.s.push(this.track.wrap(s));
    L.r.push(this.rng());
    L.mj.push(o.major ? 1 : 0);
    this.count++;
    return true;
  }

  /** spawn from an explicit Matrix4 (used by arch rings); scale extents for the clearance test */
  spawnM(key, m, s, o = {}) {
    const vi = this.idx[key];
    if (vi === undefined) return false;
    const V = this.variants[vi];
    if (o.check) {
      this.m.copy(m);
      const sx = o.sx ?? 1, sy = o.sy ?? 1, sz = o.sz ?? 1;
      if (!this.fitsChain(V, sx, sy, sz, s, o.margin ?? 0.5)) { this.rejected++; return false; }
    }
    const L = this.lists[vi], e = m.elements;
    for (let i = 0; i < 16; i++) L.m.push(e[i]);
    const c = o.color || this.colorFor(V, s, 0);
    L.c.push(c[0], c[1], c[2]);
    L.s.push(this.track.wrap(s));
    L.r.push(this.rng());
    L.mj.push(o.major ? 1 : 0);
    this.count++;
    return true;
  }

  /** snapshot / rollback of the instance lists (used by composite placements that must succeed as a whole) */
  mark() { return { n: this.lists.map((l) => l.s.length), count: this.count }; }
  rollback(mk) {
    this.lists.forEach((l, i) => { const n = mk.n[i]; l.m.length = n * 16; l.c.length = n * 3; l.s.length = n; l.r.length = n; l.mj.length = n; });
    this.count = mk.count;
  }

  // ---- floor / wall helpers -----------------------------------------------------------------------------------------
  /** horizontal point at lateral offset `lat` (m, +right) and forward offset `fwd` from the centerline at s; writes this.pp (y = floor) */
  floorPoint(s, lat, fwd) {
    const f = this.frame(s);
    const x = f.pos.x + f.right.x * lat + f.tangent.x * fwd, z = f.pos.z + f.right.z * lat + f.tangent.z * fwd;
    this.pp.set(x, this.floorY(x, z), z);
    return this.pp;
  }
  /** place `key` on the seabed. tilt = how much to follow the slope normal (0..1) */
  onFloor(key, s, lat, fwd, o = {}) {
    const p = this.floorPoint(s, lat, fwd);
    const x = p.x, y = p.y - (o.sink ?? 0.15), z = p.z;
    let up = o.up;
    if (!up) {
      const tilt = o.tilt ?? 0.55;
      this.terrain.normalAt(x, z, this.nrm);
      this.tmp.set(this.nrm.x * tilt, 1 - tilt + this.nrm.y * tilt, this.nrm.z * tilt).normalize();
      up = [this.tmp.x, this.tmp.y, this.tmp.z];
    }
    return this.spawn(key, x, y, z, { ...o, up, s, lat });
  }
  /** point on a ring around the centerline: ang (rad, 0 = +right, PI/2 = up), radius in metres -> this.pp */
  polar(s, ang, rad) {
    const f = this.frame(s), ca = Math.cos(ang) * rad, sa = Math.sin(ang) * rad;
    this.pp.set(f.pos.x + f.right.x * ca + f.up.x * sa, f.pos.y + f.right.y * ca + f.up.y * sa, f.pos.z + f.right.z * ca + f.up.z * sa);
    return this.pp;
  }
  /** unit direction (right*cos + up*sin) into this.tmp */
  dirAt(ang) {
    const f = this.f, ca = Math.cos(ang), sa = Math.sin(ang);
    return this.tmp.set(f.right.x * ca + f.up.x * sa, f.right.y * ca + f.up.y * sa, f.right.z * ca + f.up.z * sa);
  }
  /**
   * A rock pillar rising from the seabed to height yTop at (x,z). Returns { x,z,fy,H,w,ok }.
   * key: pillar variant (local height 1.0 spans -0.1..0.9)
   */
  pillar(key, x, z, yTop, s, o = {}) {
    const fy = this.floorY(x, z), H = yTop - fy;
    if (H < 1.5) return { ok: false, x, z, fy, H, w: 0 };
    const w = o.w ?? Math.min(o.wMax ?? 5, Math.max(1.4, H * 0.3 + this.range(0.6, 1.8)));
    const V = this.variants[this.idx[key]];
    const yb = V && V.yb !== undefined ? V.yb : -0.1, yt = V && V.yt !== undefined ? V.yt : 0.9;
    const base = 1.6, sy = (H + base) / (yt - yb);
    const lean = o.lean ?? 0.05;
    const up = [(this.rnd() - 0.5) * 2 * lean, 1, (this.rnd() - 0.5) * 2 * lean];
    const ok = this.spawn(key, x, yTop - yt * sy, z, { sx: w, sy, sz: w * (0.8 + 0.4 * this.rnd()), up, s, major: o.major ?? true, shrink: 'xz', check: o.check, margin: o.margin ?? 0.8, color: o.color });
    return { ok, x, z, fy, H, w, top: yTop };
  }
}
