// track.js — the closed racing circuit as a smooth, arc-length-parameterised spline with minimal-twist frames.
//
// Built from a trackDef (see tracks.js). The centerline is a closed centripetal Catmull-Rom curve, resampled at
// ~1 m spacing with TRUE arc-length parameterisation, lightly smoothed (removes curvature spikes at control points)
// and given parallel-transport (rotation-minimising) frames. The twist that parallel transport accumulates around
// the loop is distributed evenly over the lap so there is no seam, then the whole frame field is rolled by the single
// constant that keeps `up` as close to +Y as possible.
//
// Conventions: Y-up, right-handed. right = tangent × up, up = right × tangent. See SPEC §2 / §4.3.
import * as THREE from 'three';

const TAU = Math.PI * 2;

/** Plain holder of 4 Vector3 (a coordinate frame on the track). */
export class TrackFrame {
  constructor() {
    this.pos = new THREE.Vector3();
    this.tangent = new THREE.Vector3(0, 0, -1);
    this.right = new THREE.Vector3(1, 0, 0);
    this.up = new THREE.Vector3(0, 1, 0);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// small numeric helpers (module private)
// ---------------------------------------------------------------------------------------------------------------

/** Circular box blur of a scalar array (in place), `passes` passes of half-width `hw` samples. */
function blurClosed(arr, hw, passes) {
  const n = arr.length;
  if (hw < 1 || n < 4) return arr;
  const tmp = new Float64Array(n);
  const w = 2 * hw + 1;
  for (let p = 0; p < passes; p++) {
    let acc = 0;
    for (let k = -hw; k <= hw; k++) acc += arr[((k % n) + n) % n];
    for (let i = 0; i < n; i++) {
      tmp[i] = acc / w;
      acc += arr[(i + hw + 1) % n] - arr[(((i - hw) % n) + n) % n];
    }
    arr.set(tmp);
  }
  return arr;
}

/** Resample a closed polyline (flat xyz array) to `count` points uniformly spaced in arc length. Returns {P, length}. */
function resampleClosed(src, count) {
  const m = src.length / 3;
  const cum = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const dx = src[j * 3] - src[i * 3], dy = src[j * 3 + 1] - src[i * 3 + 1], dz = src[j * 3 + 2] - src[i * 3 + 2];
    cum[i + 1] = cum[i] + Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const length = cum[m];
  const P = new Float64Array(count * 3);
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const d = (k / count) * length;
    while (seg < m - 1 && cum[seg + 1] <= d) seg++;
    const j = (seg + 1) % m;
    const span = cum[seg + 1] - cum[seg];
    const t = span > 1e-12 ? (d - cum[seg]) / span : 0;
    P[k * 3] = src[seg * 3] + (src[j * 3] - src[seg * 3]) * t;
    P[k * 3 + 1] = src[seg * 3 + 1] + (src[j * 3 + 1] - src[seg * 3 + 1]) * t;
    P[k * 3 + 2] = src[seg * 3 + 2] + (src[j * 3 + 2] - src[seg * 3 + 2]) * t;
  }
  return { P, length };
}

/** Rotate vector (vx,vy,vz) around unit axis (ax,ay,az) by angle with given sin/cos (Rodrigues). Writes into o[0..2]. */
function rodrigues(vx, vy, vz, ax, ay, az, sin, cos, o) {
  const dot = ax * vx + ay * vy + az * vz;
  const cx = ay * vz - az * vy, cy = az * vx - ax * vz, cz = ax * vy - ay * vx;
  const k = dot * (1 - cos);
  o[0] = vx * cos + cx * sin + ax * k;
  o[1] = vy * cos + cy * sin + ay * k;
  o[2] = vz * cos + cz * sin + az * k;
}

/** Periodic monotone-cubic interpolation of radius keys [{t,r}] at lap fraction t in [0,1). */
function makeRadiusFn(radius) {
  const base = radius && Number.isFinite(radius.base) ? radius.base : 15;
  const keys = radius && Array.isArray(radius.keys)
    ? radius.keys.filter(k => k && Number.isFinite(k.t) && Number.isFinite(k.r))
      .map(k => ({ t: ((k.t % 1) + 1) % 1, r: k.r })).sort((a, b) => a.t - b.t)
    : [];
  const n = keys.length;
  if (n === 0) return () => base;
  if (n === 1) return () => keys[0].r;
  // extended arrays with periodic wrap so segment k runs keys[k] -> keys[k+1], last segment wraps with t + 1
  const T = keys.map(k => k.t), R = keys.map(k => k.r);
  const dT = i => { const a = T[i % n] + (i >= n ? 1 : 0), b = T[(i + 1) % n] + (i + 1 >= n ? 1 : 0); return Math.max(b - a, 1e-6); };
  const slope = new Array(n); // secant slope of segment k (per unit t)
  for (let k = 0; k < n; k++) slope[k] = (R[(k + 1) % n] - R[k]) / dT(k);
  const m = new Array(n);     // Fritsch–Carlson style tangents: zero at local extrema => no overshoot
  for (let k = 0; k < n; k++) {
    const a = slope[(k - 1 + n) % n], b = slope[k];
    m[k] = a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  }
  return (t) => {
    t = ((t % 1) + 1) % 1;
    let k = n - 1; // default: wrap segment (last key -> first key + 1)
    for (let i = 0; i < n - 1; i++) if (t >= T[i] && t < T[i + 1]) { k = i; break; }
    const t0 = T[k], span = dT(k);
    let x = t - t0; if (x < 0) x += 1;
    const h = x / span, h2 = h * h, h3 = h2 * h;
    const r0 = R[k], r1 = R[(k + 1) % n];
    return (2 * h3 - 3 * h2 + 1) * r0 + (h3 - 2 * h2 + h) * span * m[k] + (-2 * h3 + 3 * h2) * r1 + (h3 - h2) * span * m[(k + 1) % n];
  };
}

/** squared distance from sample i of flat xyz array P to (px,py,pz) */
function d2At(P, i, px, py, pz) {
  const b = i * 3, dx = P[b] - px, dy = P[b + 1] - py, dz = P[b + 2] - pz;
  return dx * dx + dy * dy + dz * dz;
}

// ---------------------------------------------------------------------------------------------------------------
// Track
// ---------------------------------------------------------------------------------------------------------------

export class Track {
  /** @param {object} def a trackDef (tracks.js) */
  constructor(def) {
    this.def = def;
    this._build(def);
    this._f = new TrackFrame();        // scratch frames (internal use only)
    this._f2 = new TrackFrame();
  }

  _build(def) {
    // ---- 1. control points -> dense, arc-length uniform samples -------------------------------------------------
    let cps = def.controlPoints.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    if (cps.length > 3 && cps[0].distanceToSquared(cps[cps.length - 1]) < 1e-6) cps.pop(); // tolerate duplicated seam point
    if (cps.length < 4) throw new Error('Track needs at least 4 control points');
    const curve = new THREE.CatmullRomCurve3(cps, true, 'centripetal');
    const K = Math.max(6000, cps.length * 400);
    const dense = new Float64Array(K * 3);
    const tmp = new THREE.Vector3();
    for (let i = 0; i < K; i++) {
      curve.getPoint(i / K, tmp);
      dense[i * 3] = tmp.x; dense[i * 3 + 1] = tmp.y; dense[i * 3 + 2] = tmp.z;
    }
    const rough = resampleClosed(dense, Math.round(K / 4));
    let P0 = rough.P;
    // light smoothing of the polyline (removes curvature steps at the Catmull-Rom knots); window ~ +-6 m x3 passes.
    {
      const n0 = P0.length / 3, spacing = rough.length / n0, hw = Math.max(1, Math.round(6 / spacing));
      const ch = new Float64Array(n0);
      for (let c = 0; c < 3; c++) {
        for (let i = 0; i < n0; i++) ch[i] = P0[i * 3 + c];
        blurClosed(ch, hw, 3);
        for (let i = 0; i < n0; i++) P0[i * 3 + c] = ch[i];
      }
    }
    const L0 = resampleClosed(P0, 8).length;                 // post-smoothing length estimate
    const N = Math.max(64, Math.round(L0));                  // ≈ 1 m spacing
    const fin = resampleClosed(P0, N);
    const L = fin.length, ds = L / N;
    this.length = L;
    this.sampleCount = N;
    this.ds = ds;
    this.invDs = 1 / ds;
    const P = fin.P;
    this.P = P; // flat xyz centerline samples (public, read-only) — used by terrain/validation

    // ---- 2. tangents (central differences on the closed polyline) -----------------------------------------------
    const T = new Float64Array(N * 3);
    for (let i = 0; i < N; i++) {
      const a = ((i - 1 + N) % N) * 3, b = ((i + 1) % N) * 3;
      let x = P[b] - P[a], y = P[b + 1] - P[a + 1], z = P[b + 2] - P[a + 2];
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      T[i * 3] = x / l; T[i * 3 + 1] = y / l; T[i * 3 + 2] = z / l;
    }

    // ---- 3. parallel-transport frames ----------------------------------------------------------------------------
    const U = new Float64Array(N * 3), Rt = new Float64Array(N * 3);
    {
      // initial up: world +Y made perpendicular to T0
      let tx = T[0], ty = T[1], tz = T[2];
      let ux = -ty * tx, uy = 1 - ty * ty, uz = -ty * tz;
      let ul = Math.hypot(ux, uy, uz);
      if (ul < 1e-6) { ux = 1; uy = 0; uz = 0; ul = 1; }
      U[0] = ux / ul; U[1] = uy / ul; U[2] = uz / ul;
      const o = [0, 0, 0];
      let cux = U[0], cuy = U[1], cuz = U[2];
      for (let i = 1; i <= N; i++) {
        const ia = (i - 1) * 3, ib = (i % N) * 3;
        const ax = T[ia + 1] * T[ib + 2] - T[ia + 2] * T[ib + 1];
        const ay = T[ia + 2] * T[ib] - T[ia] * T[ib + 2];
        const az = T[ia] * T[ib + 1] - T[ia + 1] * T[ib];
        const sin = Math.hypot(ax, ay, az);
        const cos = T[ia] * T[ib] + T[ia + 1] * T[ib + 1] + T[ia + 2] * T[ib + 2];
        if (sin > 1e-12) rodrigues(cux, cuy, cuz, ax / sin, ay / sin, az / sin, sin, cos, o);
        else { o[0] = cux; o[1] = cuy; o[2] = cuz; }
        // re-orthogonalise against the new tangent to stop drift
        const d = o[0] * T[ib] + o[1] * T[ib + 1] + o[2] * T[ib + 2];
        let qx = o[0] - d * T[ib], qy = o[1] - d * T[ib + 1], qz = o[2] - d * T[ib + 2];
        const ql = Math.hypot(qx, qy, qz) || 1;
        cux = qx / ql; cuy = qy / ql; cuz = qz / ql;
        if (i < N) { U[ib] = cux; U[ib + 1] = cuy; U[ib + 2] = cuz; }
      }
      // (cux,cuy,cuz) is now the transported up arriving back at sample 0; measure the mismatch angle about T0
      const crx = cuy * U[2] - cuz * U[1], cry = cuz * U[0] - cux * U[2], crz = cux * U[1] - cuy * U[0];
      const sinA = crx * T[0] + cry * T[1] + crz * T[2];
      const cosA = cux * U[0] + cuy * U[1] + cuz * U[2];
      const phi = Math.atan2(sinA, cosA); // rotation about T0 that maps transported-up onto up0
      this.closureTwist = phi;
      // distribute the closure twist linearly in arc length
      for (let i = 1; i < N; i++) {
        const a = phi * (i / N), s = Math.sin(a), c = Math.cos(a), ib = i * 3;
        rodrigues(U[ib], U[ib + 1], U[ib + 2], T[ib], T[ib + 1], T[ib + 2], s, c, o);
        U[ib] = o[0]; U[ib + 1] = o[1]; U[ib + 2] = o[2];
      }
    }
    for (let i = 0; i < N; i++) { // right = tangent × up
      const b = i * 3;
      Rt[b] = T[b + 1] * U[b + 2] - T[b + 2] * U[b + 1];
      Rt[b + 1] = T[b + 2] * U[b] - T[b] * U[b + 2];
      Rt[b + 2] = T[b] * U[b + 1] - T[b + 1] * U[b];
    }
    // global roll that keeps `up` closest to +Y on average (a constant rotation: closure is unaffected)
    {
      let sa = 0, sc = 0;
      for (let i = 0; i < N; i++) { sa += U[i * 3 + 1]; sc += Rt[i * 3 + 1]; }
      const alpha = Math.atan2(sc, sa), ca = Math.cos(alpha), sn = Math.sin(alpha);
      this.globalRoll = alpha;
      for (let i = 0; i < N * 3; i++) {
        const u = U[i], r = Rt[i];
        U[i] = u * ca + r * sn;
        Rt[i] = r * ca - u * sn;
      }
    }
    this.T = T; this.U = U; this.Rt = Rt;

    // ---- 4. smooth curvature tables (rad/m) ---------------------------------------------------------------------
    const yaw = new Float64Array(N), pitch = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const a = ((i - 1 + N) % N) * 3, b = ((i + 1) % N) * 3, c = i * 3;
      const dx = (T[b] - T[a]) / (2 * ds), dy = (T[b + 1] - T[a + 1]) / (2 * ds), dz = (T[b + 2] - T[a + 2]) / (2 * ds);
      yaw[i] = dx * Rt[c] + dy * Rt[c + 1] + dz * Rt[c + 2];
      pitch[i] = dx * U[c] + dy * U[c + 1] + dz * U[c + 2];
    }
    const hwC = Math.max(1, Math.round(8 / ds));
    blurClosed(yaw, hwC, 2); blurClosed(pitch, hwC, 2);
    this.yawTab = yaw; this.pitchTab = pitch;

    // ---- 5. corridor radius table --------------------------------------------------------------------------------
    const radFn = makeRadiusFn(def.radius);
    const rad = new Float64Array(N);
    for (let i = 0; i < N; i++) rad[i] = radFn(i / N);
    blurClosed(rad, Math.max(1, Math.round(10 / ds)), 2);
    this.R = rad;
    let maxR = 0; for (let i = 0; i < N; i++) if (rad[i] > maxR) maxR = rad[i];
    this.maxRadius = maxR;

    // ---- 6. sections ---------------------------------------------------------------------------------------------
    this._buildSections(def.sections || [], L);

    // ---- 7. bounds -----------------------------------------------------------------------------------------------
    const box = new THREE.Box3();
    for (let i = 0; i < N; i++) box.expandByPoint(tmp.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
    box.expandByScalar(maxR);
    this.bounds = box;
  }

  _buildSections(defs, L) {
    const raw = [];
    for (const d of defs) {
      if (!d || !Number.isFinite(d.t0) || !Number.isFinite(d.t1)) continue;
      const t0 = Math.min(1, Math.max(0, d.t0)), t1 = Math.min(1, Math.max(0, d.t1));
      if (t1 >= t0) raw.push({ type: d.type || 'open', s0: t0 * L, s1: t1 * L });
      else { raw.push({ type: d.type || 'open', s0: t0 * L, s1: L }); raw.push({ type: d.type || 'open', s0: 0, s1: t1 * L }); }
    }
    raw.sort((a, b) => a.s0 - b.s0);
    const out = [];
    for (const r of raw) { // later-starting section wins overlaps
      if (r.s1 - r.s0 < 1e-6) continue;
      const prev = out[out.length - 1];
      if (prev && r.s0 < prev.s1) prev.s1 = r.s0;
      if (prev && prev.s1 - prev.s0 < 1e-6) out.pop();
      out.push({ type: r.type, s0: r.s0, s1: r.s1 });
    }
    this.sections = out;
    // wrap-around gap (from the end of the last section, through the seam, to the start of the first) as one 'open' span
    this._wrapGap = null;
    const first = out[0], last = out[out.length - 1];
    if (!first) this._wrapGap = { s0: 0, s1: L };
    else if (first.s0 > 1e-6 || last.s1 < L - 1e-6) this._wrapGap = { s0: last.s1, s1: L + first.s0 };
  }

  // ------------------------------------------------------------------------------------------------------------
  // queries
  // ------------------------------------------------------------------------------------------------------------

  /** s mod length, in [0, length). NaN-safe (returns 0). */
  wrap(s) {
    const L = this.length;
    let x = s - L * Math.floor(s / L);
    if (!(x >= 0 && x < L)) x = 0;
    return x;
  }

  /** Orthonormal minimal-twist frame at arc length s (any real; wrapped). Allocation-free when `out` is given. */
  frameAt(s, out = new TrackFrame()) {
    const N = this.sampleCount, L = this.length;
    let x = s - L * Math.floor(s / L);
    if (!(x >= 0 && x < L)) x = 0;
    let f = x * this.invDs;
    let i = f | 0;
    if (i >= N) { i -= N; f -= N; }
    const t = f - i;
    const j = i + 1 === N ? 0 : i + 1;
    const a = i * 3, b = j * 3;
    const P = this.P, T = this.T, U = this.U;
    // Hermite position using the unit tangents (C1, exact on circular arcs to O(ds^4))
    const t2 = t * t, t3 = t2 * t, ds = this.ds;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = (t3 - 2 * t2 + t) * ds, h01 = 3 * t2 - 2 * t3, h11 = (t3 - t2) * ds;
    out.pos.set(
      h00 * P[a] + h10 * T[a] + h01 * P[b] + h11 * T[b],
      h00 * P[a + 1] + h10 * T[a + 1] + h01 * P[b + 1] + h11 * T[b + 1],
      h00 * P[a + 2] + h10 * T[a + 2] + h01 * P[b + 2] + h11 * T[b + 2]);
    // tangent
    let tx = T[a] + (T[b] - T[a]) * t, ty = T[a + 1] + (T[b + 1] - T[a + 1]) * t, tz = T[a + 2] + (T[b + 2] - T[a + 2]) * t;
    const tl = 1 / (Math.sqrt(tx * tx + ty * ty + tz * tz) || 1);
    tx *= tl; ty *= tl; tz *= tl;
    // up: lerp, make perpendicular to tangent, normalise
    let ux = U[a] + (U[b] - U[a]) * t, uy = U[a + 1] + (U[b + 1] - U[a + 1]) * t, uz = U[a + 2] + (U[b + 2] - U[a + 2]) * t;
    const d = ux * tx + uy * ty + uz * tz;
    ux -= d * tx; uy -= d * ty; uz -= d * tz;
    const ul = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1);
    ux *= ul; uy *= ul; uz *= ul;
    out.tangent.set(tx, ty, tz);
    out.up.set(ux, uy, uz);
    out.right.set(ty * uz - tz * uy, tz * ux - tx * uz, tx * uy - ty * ux);
    return out;
  }

  /** Clear-corridor radius (m) at s. */
  radiusAt(s) {
    const N = this.sampleCount;
    let x = s - this.length * Math.floor(s / this.length);
    if (!(x >= 0 && x < this.length)) x = 0;
    const f = x * this.invDs; let i = f | 0; if (i >= N) i -= N;
    const j = i + 1 === N ? 0 : i + 1, t = f - (f | 0);
    return this.R[i] + (this.R[j] - this.R[i]) * t;
  }

  /** Centerline depth (-y) at s. */
  depthAt(s) {
    return -this.frameAt(s, this._f).pos.y;
  }

  /** World position of track coordinates (s,u,v): frame.pos + right*u + up*v. */
  worldPos(s, u, v, out = new THREE.Vector3()) {
    const f = this.frameAt(s, this._f);
    return out.set(
      f.pos.x + f.right.x * u + f.up.x * v,
      f.pos.y + f.right.y * u + f.up.y * v,
      f.pos.z + f.right.z * u + f.up.z * v);
  }

  /**
   * Nearest point on the centerline. With `hintS` a local search is used (fast, and the returned s is unwrapped to
   * lie within half a lap of hintS); without it a global search is done and s is in [0, length).
   * @returns {{s:number,u:number,v:number,dist:number}} (writes into `out` if given)
   */
  project(point, hintS, out = { s: 0, u: 0, v: 0, dist: 0 }) {
    const N = this.sampleCount, P = this.P, L = this.length, ds = this.ds;
    const px = point.x, py = point.y, pz = point.z;
    let best = 0;
    const hasHint = hintS !== undefined && hintS !== null && Number.isFinite(hintS);
    if (hasHint) {
      let c = Math.round(this.wrap(hintS) * this.invDs) % N;
      let bi = c, bd = d2At(P, c, px, py, pz);
      // walk downhill both ways with a small look-ahead (distance along a legal track is unimodal near the answer)
      for (let dir = -1; dir <= 1; dir += 2) {
        let i = c, miss = 0;
        for (let steps = 0; steps < N / 2; steps++) {
          i = (i + dir + N) % N;
          const d = d2At(P, i, px, py, pz);
          if (d < bd) { bd = d; bi = i; miss = 0; } else if (++miss > 12) break;
        }
      }
      best = bi;
    } else {
      const stride = Math.max(1, Math.round(5 / ds));
      let bi = 0, bd = Infinity;
      for (let i = 0; i < N; i += stride) { const d = d2At(P, i, px, py, pz); if (d < bd) { bd = d; bi = i; } }
      for (let k = -stride; k <= stride; k++) { const i = (bi + k + N) % N, d = d2At(P, i, px, py, pz); if (d < bd) { bd = d; bi = i; } }
      best = bi;
    }
    // Newton refinement along the tangent (converges in 2-3 steps)
    const f = this._f2;
    let s = best * ds;
    for (let k = 0; k < 3; k++) {
      this.frameAt(s, f);
      const dx = px - f.pos.x, dy = py - f.pos.y, dz = pz - f.pos.z;
      const step = dx * f.tangent.x + dy * f.tangent.y + dz * f.tangent.z;
      s += step;
      if (Math.abs(step) < 1e-4) break;
    }
    this.frameAt(s, f);
    const dx = px - f.pos.x, dy = py - f.pos.y, dz = pz - f.pos.z;
    out.u = dx * f.right.x + dy * f.right.y + dz * f.right.z;
    out.v = dx * f.up.x + dy * f.up.y + dz * f.up.z;
    out.dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (hasHint) {
      let d = this.wrap(s) - this.wrap(hintS);
      d -= L * Math.round(d / L);           // signed wrapped offset in [-L/2, L/2]
      out.s = hintS + d;
    } else out.s = this.wrap(s);
    return out;
  }

  /** Smoothed curvature in rad/m: +yaw bends toward +right, +pitch bends toward +up. */
  curvatureAt(s, out = { yaw: 0, pitch: 0 }) {
    const N = this.sampleCount;
    let x = s - this.length * Math.floor(s / this.length);
    if (!(x >= 0 && x < this.length)) x = 0;
    const f = x * this.invDs; let i = f | 0; if (i >= N) i -= N;
    const j = i + 1 === N ? 0 : i + 1, t = f - (f | 0);
    out.yaw = this.yawTab[i] + (this.yawTab[j] - this.yawTab[i]) * t;
    out.pitch = this.pitchTab[i] + (this.pitchTab[j] - this.pitchTab[i]) * t;
    return out;
  }

  /** Section at s: { type, t (0..1 progress through that section), index (into this.sections, -1 for open gaps) }. */
  sectionAt(s, out = { type: 'open', t: 0, index: -1 }) {
    const L = this.length, x = this.wrap(s);
    const secs = this.sections;
    for (let i = 0; i < secs.length; i++) {
      const c = secs[i];
      if (x >= c.s0 && x < c.s1) { out.type = c.type; out.t = (x - c.s0) / (c.s1 - c.s0); out.index = i; return out; }
    }
    out.type = 'open'; out.index = -1;
    const g = this._wrapGap;
    if (g && (x >= g.s0 || x < g.s1 - L)) { out.t = ((x >= g.s0 ? x : x + L) - g.s0) / (g.s1 - g.s0); return out; }
    // interior gap between two sections
    let a = 0, b = L;
    for (let i = 0; i < secs.length; i++) { if (secs[i].s1 <= x) a = secs[i].s1; if (secs[i].s0 > x) { b = secs[i].s0; break; } }
    out.t = b > a ? (x - a) / (b - a) : 0;
    return out;
  }

  /** Top-down polyline (evenly spaced in arc length) for the minimap. */
  points2D(n = 256) {
    const pts = new Array(n);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const f = this._f;
    for (let i = 0; i < n; i++) {
      this.frameAt((i / n) * this.length, f);
      const x = f.pos.x, z = f.pos.z;
      pts[i] = [x, z];
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return { pts, minX, maxX, minZ, maxZ };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------------------------------------------

/**
 * Geometry sanity metrics for a Track (used by tools/validate-tracks.mjs).
 *  - minCurvRatio: min over s of (local radius of curvature) / (local corridor radius)   -> want >= 3
 *  - minSepRatio:  min over non-adjacent pairs of centerline distance / max(corridor radii) -> want >= 3
 */
export function validateTrack(track, speed = 78) {
  const N = track.sampleCount, P = track.P, T = track.T, ds = track.ds, R = track.R;
  // --- curvature radius vs corridor radius (3-D curvature from tangent change over +-4 m)
  const span = Math.max(1, Math.round(4 / ds));
  let minRatio = Infinity, minRatioAt = 0, minCurvRadius = Infinity, minCurvAt = 0;
  for (let i = 0; i < N; i++) {
    const a = ((i - span + N) % N) * 3, b = ((i + span) % N) * 3;
    const dx = T[b] - T[a], dy = T[b + 1] - T[a + 1], dz = T[b + 2] - T[a + 2];
    const k = Math.sqrt(dx * dx + dy * dy + dz * dz) / (2 * span * ds);
    const rc = k > 1e-9 ? 1 / k : Infinity;
    const ratio = rc / R[i];
    if (ratio < minRatio) { minRatio = ratio; minRatioAt = i * ds; }
    if (rc < minCurvRadius) { minCurvRadius = rc; minCurvAt = i * ds; }
  }
  // --- self separation (non-adjacent parts)
  const stride = 2;
  let minSep = Infinity, minSepRatio = Infinity, sepA = 0, sepB = 0;
  for (let i = 0; i < N; i += stride) {
    const pi = i * 3, ri = R[i];
    for (let j = i + stride; j < N; j += stride) {
      let arc = (j - i) * ds; if (arc > track.length / 2) arc = track.length - arc;
      const rm = Math.max(ri, R[j]);
      if (arc < Math.max(50, 4 * rm)) continue;
      const pj = j * 3;
      const dx = P[pj] - P[pi], dy = P[pj + 1] - P[pi + 1], dz = P[pj + 2] - P[pi + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const ratio = d / rm;
      if (ratio < minSepRatio) { minSepRatio = ratio; minSep = d; sepA = i * ds; sepB = j * ds; }
    }
  }
  // --- closure at the seam
  const e = 1e-3;
  const fa = track.frameAt(-e), fb = track.frameAt(e);
  const closureGap = Math.abs(fa.pos.distanceTo(fb.pos) - 2 * e);
  const ang = (u, v) => Math.acos(Math.min(1, Math.max(-1, u.dot(v)))) * 180 / Math.PI;
  const closureTangentDeg = ang(fa.tangent, fb.tangent);
  const closureUpDeg = ang(fa.up, fb.up);
  // --- depth, slope, roll
  let minY = Infinity, maxY = -Infinity, maxPitch = 0, maxRoll = 0, maxPitchAt = 0, maxRollAt = 0;
  const U = track.U;
  for (let i = 0; i < N; i++) {
    const y = P[i * 3 + 1];
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    const p = Math.abs(Math.asin(Math.min(1, Math.max(-1, T[i * 3 + 1])))) * 180 / Math.PI;
    if (p > maxPitch) { maxPitch = p; maxPitchAt = i * ds; }
    // roll of `up` away from the horizon-aligned up (world +Y projected perpendicular to tangent)
    const ty = T[i * 3 + 1];
    let hx = -ty * T[i * 3], hy = 1 - ty * ty, hz = -ty * T[i * 3 + 2];
    const hl = Math.hypot(hx, hy, hz) || 1; hx /= hl; hy /= hl; hz /= hl;
    const c = Math.min(1, Math.max(-1, hx * U[i * 3] + hy * U[i * 3 + 1] + hz * U[i * 3 + 2]));
    const roll = Math.acos(c) * 180 / Math.PI;
    if (roll > maxRoll) { maxRoll = roll; maxRollAt = i * ds; }
  }
  // max lateral/vertical curvature (rad/m) from the smooth tables
  let maxYaw = 0, maxPitchK = 0;
  for (let i = 0; i < N; i++) { maxYaw = Math.max(maxYaw, Math.abs(track.yawTab[i])); maxPitchK = Math.max(maxPitchK, Math.abs(track.pitchTab[i])); }
  let minR = Infinity, maxRr = 0; for (let i = 0; i < N; i++) { if (R[i] < minR) minR = R[i]; if (R[i] > maxRr) maxRr = R[i]; }
  // NaN scan
  let nan = false;
  for (let i = 0; i < N * 3; i++) if (!Number.isFinite(P[i]) || !Number.isFinite(T[i]) || !Number.isFinite(U[i]) || !Number.isFinite(track.Rt[i])) { nan = true; break; }
  return {
    length: track.length,
    sampleCount: N,
    minCurvRadius, minCurvAt, minCurvRatio: minRatio, minCurvRatioAt: minRatioAt,
    minSep, minSepRatio, sepA, sepB,
    closureGap, closureTangentDeg, closureUpDeg,
    depthMin: -maxY, depthMax: -minY,       // meters of depth (positive down)
    minRadius: minR, maxRadius: maxRr,
    maxPitchDeg: maxPitch, maxPitchAt, maxRollDeg: maxRoll, maxRollAt,
    maxYawRate: maxYaw, maxPitchRate: maxPitchK,
    closureTwistDeg: track.closureTwist * 180 / Math.PI,
    twistRateDegPerKm: Math.abs(track.closureTwist) * 180 / Math.PI / (track.length / 1000),
    estLapTime: track.length / speed,
    nan,
  };
}
