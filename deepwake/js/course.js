// course.js — everything that sits INSIDE the corridor: boost rings, pearls, obstacles, the start grid and the
// ideal racing line. Pure data (no THREE). Deterministic for a given (track, seed).
//
//   const course = generateCourse(track, seed);
//   course.rings      [{ id, s, u, v, r, chain }]      id === index; sorted by s; chains of 3-6 rings on a swooping line
//   course.pearls     [{ id, s, u, v, chain }]         id === index; sorted by s; `chain` = pearl-group id (arc / spiral / line)
//   course.obstacles  [{ id, s, u, v, r, kind, rot }]  id === index; sorted by s; ALWAYS leaves the racing line a clear lane
//   course.grid       [{ s, u, v }] x6                 s negative (wraps), index 0 = pole
//   course.startS = 0
//   course.lineAt(s, out) -> {u, v}                    smooth racing line; threads the rings; |.| < 0.6 * radius
//   course.ringsNear(s, dist) / obstaclesNear(s, dist) items with s' in [s, s + dist) (wrapped; allocates)
//
// Track coordinates: (s, u, v) as in track.js. World = frame.pos + right*u + up*v.
import { mulberry32, clamp, lerp, smoothstep, GAME } from './config.js';

const TAU = Math.PI * 2;

// per-difficulty (stars 1..3) tuning --------------------------------------------------------------------------------
const DIFF = {
  1: { ringR: [4.7, 5.0], obsGap: [150, 260], laneClear: 4.1, gateP: 0.10, slalomP: 0.06, centralP: 0.10 },
  2: { ringR: [4.1, 4.6], obsGap: [95, 175], laneClear: 3.3, gateP: 0.20, slalomP: 0.18, centralP: 0.22 },
  3: { ringR: [3.6, 4.1], obsGap: [62, 125], laneClear: 2.85, gateP: 0.28, slalomP: 0.26, centralP: 0.30 },
};

// obstacle catalogue: [kind, rMin, rMax] ----------------------------------------------------------------------------
const KINDS = {
  shallows: [['coral', 2.0, 3.0], ['urchin', 1.3, 2.0], ['rock', 1.9, 3.3], ['kelpknot', 2.2, 3.0]],
  fleet: [['beam', 1.4, 2.0], ['mine', 1.2, 1.6], ['rock', 1.9, 3.3], ['mine', 1.2, 1.6]],
  trench: [['spire', 1.8, 2.6], ['mine', 1.2, 1.6], ['rock', 2.0, 3.5], ['urchin', 1.4, 2.0]],
};

/** periodic monotone-cubic interpolant through knots [{s,v}] (sorted, 0 <= s < L). Returns fn(s) for s in [0,L). */
function periodicMono(knots, L) {
  const n = knots.length;
  if (n === 0) return () => 0;
  if (n === 1) return () => knots[0].v;
  const S = knots.map(k => k.s), V = knots.map(k => k.v);
  const span = i => { const a = S[i % n] + (i >= n ? L : 0), b = S[(i + 1) % n] + (i + 1 >= n ? L : 0); return Math.max(b - a, 1e-6); };
  const sl = new Array(n), m = new Array(n);
  for (let k = 0; k < n; k++) sl[k] = (V[(k + 1) % n] - V[k]) / span(k);
  for (let k = 0; k < n; k++) { const a = sl[(k - 1 + n) % n], b = sl[k]; m[k] = a * b <= 0 ? 0 : (2 * a * b) / (a + b); }
  return (s) => {
    let k = n - 1;
    for (let i = 0; i < n - 1; i++) if (s >= S[i] && s < S[i + 1]) { k = i; break; }
    let x = s - S[k]; if (x < 0) x += L;
    const sp = span(k), h = x / sp, h2 = h * h, h3 = h2 * h;
    return (2 * h3 - 3 * h2 + 1) * V[k] + (h3 - 2 * h2 + h) * sp * m[k] + (-2 * h3 + 3 * h2) * V[(k + 1) % n] + (h3 - h2) * sp * m[(k + 1) % n];
  };
}

/** index of first element with items[i].s >= s (binary search) */
function lowerBound(items, s) {
  let lo = 0, hi = items.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (items[mid].s < s) lo = mid + 1; else hi = mid; }
  return lo;
}

export function generateCourse(track, seed = 1) {
  const L = track.length;
  const def = track.def || {};
  const stars = clamp(Math.round(def.stars || 2), 1, 3);
  const D = DIFF[stars];
  const biomeId = (def.biome && def.biome.id) || def.id || 'shallows';
  const kinds = KINDS[biomeId] || KINDS.shallows;
  const sd = (seed | 0) || 1;
  const rngRing = mulberry32(sd ^ 0x1a2b3c4d), rngPearl = mulberry32(sd ^ 0x5e6f7081), rngObs = mulberry32(sd ^ 0x92a3b4c5);
  const range = (rng, a, b) => a + (b - a) * rng();
  const craftR = GAME.craftRadius;

  const NSAMP = Math.ceil(L);               // 1 m tables
  const dsT = L / NSAMP;
  const radius = new Float32Array(NSAMP + 1);
  const yawT = new Float32Array(NSAMP + 1), pitchT = new Float32Array(NSAMP + 1);
  {
    const c = { yaw: 0, pitch: 0 };
    for (let i = 0; i <= NSAMP; i++) { const s = i * dsT; radius[i] = track.radiusAt(s); track.curvatureAt(s, c); yawT[i] = c.yaw; pitchT[i] = c.pitch; }
  }
  const radAt = (s) => { const x = track.wrap(s) / dsT, i = x | 0, t = x - i; return radius[i] + (radius[i + 1] - radius[i]) * t; };
  const yawAt = (s) => { const x = track.wrap(s) / dsT, i = x | 0, t = x - i; return yawT[i] + (yawT[i + 1] - yawT[i]) * t; };
  const pitchAt = (s) => { const x = track.wrap(s) / dsT, i = x | 0, t = x - i; return pitchT[i] + (pitchT[i + 1] - pitchT[i]) * t; };

  // =============================================================================================================
  // 1. RING CHAINS
  // =============================================================================================================
  const SAFE_START = 62, SAFE_END = L - 68;     // keep the start/finish zone clean
  const rings = [];
  const chains = [];
  {
    let cursor = SAFE_START + range(rngRing, 0, 14);
    let chainId = 0;
    while (cursor + 2 * 62 <= SAFE_END) {
      let n = 3 + Math.floor(rngRing() * 4);                  // 3..6
      const spacing = range(rngRing, 62, 98);
      // shrink to fit
      while (n > 3 && cursor + (n - 1) * spacing > SAFE_END) n--;
      if (cursor + (n - 1) * spacing > SAFE_END) break;
      const pattern = Math.floor(rngRing() * 4);              // 0 weave, 1 helix, 2 sweep, 3 zig
      const dir = rngRing() < 0.5 ? -1 : 1;
      const rMinLocal = (() => { let m = 99; for (let k = 0; k < n; k++) m = Math.min(m, radAt(cursor + k * spacing)); return m; })();
      const amp = Math.min(range(rngRing, 0.30, 0.52) * rMinLocal, 0.088 * spacing);   // lateral swing limited by spacing (|slope| <= ~0.17)
      const vertDominant = rngRing() < 0.3;
      const ampU = amp * (vertDominant ? range(rngRing, 0.3, 0.5) : range(rngRing, 0.65, 1));
      const ampV = amp * (vertDominant ? 1 : range(rngRing, 0.45, 0.9));
      const th0 = rngRing() * TAU;
      const turns = range(rngRing, 0.55, 1.1) * dir;
      const chain = { id: chainId, s0: cursor, s1: cursor + (n - 1) * spacing, count: n };
      for (let k = 0; k < n; k++) {
        const t = n > 1 ? k / (n - 1) : 0;
        let u, v;
        switch (pattern) {
          case 0: u = ampU * Math.sin(th0 + t * TAU * 0.9 * dir); v = ampV * Math.sin(th0 * 1.7 + t * TAU * 0.55); break;                  // weave
          case 1: { const a = th0 + t * TAU * turns; u = ampU * 0.95 * Math.cos(a); v = ampV * 0.95 * Math.sin(a); break; }                // helix
          case 2: u = lerp(-ampU, ampU, t) * dir; v = ampV * 0.8 * Math.sin(t * Math.PI + th0); break;                                     // sweep across
          default: u = ampU * (k % 2 === 0 ? -1 : 1) * dir * 0.85; v = ampV * 0.7 * Math.sin(k * 1.7 + th0); break;                        // zig-zag
        }
        const s = cursor + k * spacing;
        const R = radAt(s), rr = range(rngRing, D.ringR[0], D.ringR[1]);
        const maxOff = Math.min(0.6 * R, R - rr - 0.5);
        const len = Math.hypot(u, v);
        if (len > maxOff) { u *= maxOff / len; v *= maxOff / len; }
        rings.push({ id: -1, s, u, v, r: +rr.toFixed(2), chain: chainId });
      }
      chains.push(chain);
      chainId++;
      cursor = chain.s1 + range(rngRing, 96, 128);
    }
  }
  rings.sort((a, b) => a.s - b.s);
  if (rings.length) {
    // stretch the layout (<= ~10 %) so the last ring sits right before the start/finish zone: no big hole at the seam
    const last = rings[rings.length - 1].s, f = clamp((SAFE_END - SAFE_START) / Math.max(1, last - SAFE_START), 1, 1.12);
    const map = (s) => SAFE_START + (s - SAFE_START) * f;
    for (const r of rings) {
      r.s = map(r.s);
      const R = radAt(r.s), m = Math.hypot(r.u, r.v), maxOff = Math.min(0.6 * R, R - r.r - 0.5);
      if (m > maxOff) { r.u *= maxOff / m; r.v *= maxOff / m; }
    }
    for (const c of chains) { c.s0 = map(c.s0); c.s1 = map(c.s1); }
  }
  rings.forEach((r, i) => { r.id = i; r.u = +r.u.toFixed(3); r.v = +r.v.toFixed(3); r.s = +r.s.toFixed(2); });

  // =============================================================================================================
  // 2. RACING LINE  (monotone cubic through ring centres + free "apex" knots in the gaps), 1 m table
  // =============================================================================================================
  const lineU = new Float32Array(NSAMP + 1), lineV = new Float32Array(NSAMP + 1);
  {
    const kU = [], kV = [];
    for (const r of rings) { kU.push({ s: r.s, v: r.u }); kV.push({ s: r.s, v: r.v }); }
    // free "apex" knots in the long gaps between chains (also across the start/finish seam): inside of the bend
    // value = apex target (inside of the bend), limited so the line never changes faster than 0.12 m/m towards either neighbour ring
    const addFree = (s, A, B) => {
      s = track.wrap(s);
      const dSeam = Math.min(s, L - s); if (dSeam < 40) return;
      const R = radAt(s);
      let tu = clamp(520 * yawAt(s + 25), -0.38 * R, 0.38 * R), tv = clamp(520 * pitchAt(s + 25), -0.38 * R, 0.38 * R);
      if (A && B) {
        const sa = s - A.s, sb = B.s - s, sA = sa < 0 ? sa + L : sa, sB = sb < 0 ? sb + L : sb;   // distances to the neighbours (wrapped)
        const lim = (a, b, d1, d2) => { const lo = Math.max(a - 0.12 * d1, b - 0.12 * d2), hi = Math.min(a + 0.12 * d1, b + 0.12 * d2); return lo <= hi ? [lo, hi] : [(a * d2 + b * d1) / (d1 + d2), (a * d2 + b * d1) / (d1 + d2)]; };
        const [ul, uh] = lim(A.u, B.u, sA, sB), [vl, vh] = lim(A.v, B.v, sA, sB);
        tu = clamp(tu, ul, uh); tv = clamp(tv, vl, vh);
      }
      kU.push({ s, v: tu }); kV.push({ s, v: tv });
    };
    for (let i = 0; i < rings.length; i++) {
      const A = rings[i], B = i + 1 < rings.length ? rings[i + 1] : rings[0], a = A.s, b = i + 1 < rings.length ? B.s : B.s + L, gap = b - a;
      if (gap > 120) { const m = gap > 190 ? 2 : 1; for (let j = 1; j <= m; j++) addFree(a + (gap * j) / (m + 1), A, B); }
    }
    if (!rings.length) for (let s = 120; s < L - 120; s += 120) addFree(s);
    kU.push({ s: 0, v: 0 }); kV.push({ s: 0, v: 0 });           // line passes the centre of the start/finish straight
    kU.sort((a, b) => a.s - b.s); kV.sort((a, b) => a.s - b.s);
    const fu = periodicMono(kU, L), fv = periodicMono(kV, L);
    for (let i = 0; i <= NSAMP; i++) { const s = (i % NSAMP) * dsT; lineU[i] = fu(s); lineV[i] = fv(s); }
    // light smoothing (periodic box x2, +-3 m) then keep |line| well inside the corridor
    const smooth = (a) => { const t = new Float32Array(NSAMP); for (let p = 0; p < 2; p++) { for (let i = 0; i < NSAMP; i++) { let s = 0; for (let k = -3; k <= 3; k++) s += a[(i + k + NSAMP) % NSAMP]; t[i] = s / 7; } for (let i = 0; i < NSAMP; i++) a[i] = t[i]; } a[NSAMP] = a[0]; };
    smooth(lineU); smooth(lineV);
    for (let i = 0; i <= NSAMP; i++) {
      const R = radius[i], m = Math.hypot(lineU[i], lineV[i]), lim = 0.58 * R;
      if (m > lim) { lineU[i] *= lim / m; lineV[i] *= lim / m; }
    }
  }
  const lineAt = (s, out = { u: 0, v: 0 }) => {
    const x = track.wrap(s) / dsT, i = x | 0, t = x - i;
    out.u = lineU[i] + (lineU[i + 1] - lineU[i]) * t;
    out.v = lineV[i] + (lineV[i + 1] - lineV[i]) * t;
    return out;
  };

  // =============================================================================================================
  // 3. OBSTACLES — always leave the racing line a clear lane (3-D clearance from the line curve >= r + laneClear)
  // =============================================================================================================
  const obstacles = [];
  const ringIndexNear = (s) => lowerBound(rings, s);
  /** can an obstacle (s,u,v,r) be placed without breaking the lane / hitting rings / overlapping others? */
  function obstacleOK(s, u, v, r) {
    const R = radAt(s);
    if (Math.hypot(u, v) + 0.35 * r > R) return false;                      // keep the centre inside, allow wall-hugging
    // lane: 3-D distance from obstacle centre to the racing-line curve must be >= r + laneClear
    const need = r + D.laneClear, reach = Math.ceil(need) + 1;
    const need2 = need * need, tmp = { u: 0, v: 0 };
    for (let k = -reach; k <= reach; k++) {
      lineAt(s + k, tmp);
      const du = u - tmp.u, dv = v - tmp.v;
      if (k * k + du * du + dv * dv < need2) return false;
    }
    // rings
    const wr = r + 7;
    for (let i = Math.max(0, ringIndexNear(s - wr) - 1); i < rings.length && rings[i].s < s + wr; i++) {
      const g = rings[i]; const ds = Math.abs(g.s - s);
      if (ds > wr) continue;
      const du = u - g.u, dv = v - g.v, pd = Math.sqrt(du * du + dv * dv);
      if (Math.sqrt(ds * ds + pd * pd) < g.r + r + 1.2) return false;
    }
    // other obstacles (centre distance >= r1 + r2 + 1)
    for (let i = obstacles.length - 1; i >= 0 && obstacles[i].s > s - 40; i--) {
      const o = obstacles[i];
      const ds = o.s - s, du = o.u - u, dv = o.v - v;
      const rr = o.r + r + 1.0;
      if (ds * ds + du * du + dv * dv < rr * rr) return false;
    }
    return true;
  }
  function pickKind() {
    const k = kinds[Math.floor(rngObs() * kinds.length)];
    let r = range(rngObs, k[1], k[2]);
    return { kind: k[0], r };
  }
  function place(s, theta, extra, kd) {
    const R = radAt(s), ln = lineAt(s);
    let r = Math.min(kd.r, 0.26 * R);
    const D2 = r + D.laneClear + extra;
    const u = ln.u + Math.cos(theta) * D2, v = ln.v + Math.sin(theta) * D2;
    if (!obstacleOK(s, u, v, r)) return null;
    return { id: -1, s: +s.toFixed(2), u: +u.toFixed(3), v: +v.toFixed(3), r: +r.toFixed(2), kind: kd.kind, rot: +(rngObs() * TAU).toFixed(3) };
  }
  /** preferred angle: pointing from the line towards the corridor centre (+ spread) so obstacles fit inside */
  function towardsCentre(s) { const ln = lineAt(s); return Math.atan2(-ln.v, -ln.u + 1e-6); }
  function tryPlace(s, kd, spread, extraMax) {
    for (let a = 0; a < 14; a++) {
      const base = a < 8 ? towardsCentre(s) : rngObs() * TAU;
      const th = base + (rngObs() - 0.5) * spread;
      const o = place(s, th, range(rngObs, 0.3, extraMax), kd);
      if (o) return o;
    }
    return null;
  }
  {
    let s = 85 + range(rngObs, 0, 40);
    const end = L - 78;
    while (s < end) {
      const roll = rngObs();
      const added = [];
      if (roll < D.slalomP) {
        // slalom: 3 obstacles alternating around the line ~ 24 m apart
        let sgn = rngObs() < 0.5 ? -1 : 1;
        for (let k = 0; k < 3 && s + k * 24 < end; k++) {
          const kd = pickKind(); const ss = s + k * 24;
          const ln = lineAt(ss);
          const nrm = Math.atan2(-ln.v, -ln.u + 1e-6);
          const th = nrm + sgn * (0.9 + 0.6 * rngObs());
          const o = place(ss, th, range(rngObs, 0.3, 1.8), kd) || tryPlace(ss, kd, 3.2, 4);
          if (o) { obstacles.push(o); added.push(o); }
          sgn = -sgn;
        }
        s += 3 * 24;
      } else if (roll < D.slalomP + D.gateP) {
        // gate: a pair flanking the line, leaving a lane just wider than the clear-lane requirement
        const kd1 = pickKind(), kd2 = pickKind();
        for (let a = 0; a < 10; a++) {
          const th = a < 4 ? towardsCentre(s) + Math.PI / 2 + (rngObs() - 0.5) * 0.9 : rngObs() * TAU;
          const o1 = place(s, th, range(rngObs, 0.1, 0.9), kd1);
          const o2 = place(s + range(rngObs, -4, 4), th + Math.PI + (rngObs() - 0.5) * 0.5, range(rngObs, 0.1, 0.9), kd2);
          if (o1) { obstacles.push(o1); added.push(o1); }
          if (o2) { obstacles.push(o2); added.push(o2); }
          if (o1 || o2) break;
        }
      } else if (roll < D.slalomP + D.gateP + D.centralP) {
        // "central": block the centre of the corridor (the line is offset from it by the swoop)
        const kd = pickKind();
        const R = radAt(s);
        const r = Math.min(kd.r, 0.26 * R);
        const u = range(rngObs, -0.25, 0.25) * R, v = range(rngObs, -0.25, 0.25) * R;
        if (obstacleOK(s, u, v, r)) { const o = { id: -1, s: +s.toFixed(2), u: +u.toFixed(3), v: +v.toFixed(3), r: +r.toFixed(2), kind: kd.kind, rot: +(rngObs() * TAU).toFixed(3) }; obstacles.push(o); added.push(o); }
        else { const o = tryPlace(s, kd, 5, 5); if (o) { obstacles.push(o); added.push(o); } }
      } else {
        const o = tryPlace(s, pickKind(), 3.6, 6);
        if (o) { obstacles.push(o); added.push(o); }
      }
      s += range(rngObs, D.obsGap[0], D.obsGap[1]);
    }
  }
  obstacles.sort((a, b) => a.s - b.s);
  obstacles.forEach((o, i) => { o.id = i; });

  // =============================================================================================================
  // 4. PEARLS — arcs / spirals / lines along and around the racing line, threading the rings
  // =============================================================================================================
  const pearls = [];
  {
    let group = 0;
    const clearOfObstacles = (s, u, v) => {
      for (let i = Math.max(0, lowerBound(obstacles, s - 8) - 1); i < obstacles.length && obstacles[i].s < s + 8; i++) {
        const o = obstacles[i]; const ds = o.s - s, du = o.u - u, dv = o.v - v, rr = o.r + 1.1;
        if (ds * ds + du * du + dv * dv < rr * rr) return false;
      }
      return true;
    };
    const addPearl = (s, u, v, g) => {
      const R = radAt(s);
      const m = Math.hypot(u, v);
      if (m > 0.64 * R) { u *= 0.64 * R / m; v *= 0.64 * R / m; }
      if (!clearOfObstacles(s, u, v)) return;
      pearls.push({ id: -1, s: +s.toFixed(2), u: +u.toFixed(3), v: +v.toFixed(3), chain: g });
    };
    const ln = { u: 0, v: 0 };
    // run(sA, sB, pattern): emit pearls with ~6-10 m spacing from sA to sB (sA<sB)
    const run = (sA, sB, pattern, g) => {
      const spacing = range(rngPearl, 6.2, 9.4);
      const len = sB - sA; if (len < 12) return;
      const n = Math.max(2, Math.round(len / spacing));
      const phase = rngPearl() * TAU, th = rngPearl() * TAU, lam = range(rngPearl, 22, 34), amp = range(rngPearl, 1.6, 2.6);
      const sgn = rngPearl() < 0.5 ? -1 : 1;
      for (let i = 0; i <= n; i++) {
        const t = i / n, s = sA + t * len;
        lineAt(s, ln);
        let du = 0, dv = 0;
        if (pattern === 1) { // arc: bulge off the line, back to it at both ends (and at rings)
          const b = Math.sin(Math.PI * t) * amp * 1.9; du = Math.cos(th) * b; dv = Math.sin(th) * b;
        } else if (pattern === 2) { // spiral around the line
          const a = phase + sgn * (s - sA) / lam * TAU, taper = smoothstep(0, 10, Math.min(s - sA, sB - s)); du = Math.cos(a) * amp * taper; dv = Math.sin(a) * amp * taper;
        } else if (pattern === 3) { // lazy weave
          du = Math.sin(phase + (s - sA) / lam * TAU * 0.6) * amp * 1.2 * smoothstep(0, 12, Math.min(s - sA, sB - s));
        }
        addPearl(s, ln.u + du, ln.v + dv, g);
      }
    };
    // along each chain: arcs between consecutive rings, or a spiral over the whole chain
    for (const ch of chains) {
      const lead = 24, tail = 22;
      const mode = rngPearl();
      if (mode < 0.38) { run(ch.s0 - lead, ch.s1 + tail, 2, group++); }
      else if (mode < 0.78) {
        const mine = rings.filter(r => r.chain === ch.id);
        run(mine[0].s - lead, mine[0].s - 4, 0, group++);
        for (let i = 0; i + 1 < mine.length; i++) run(mine[i].s + 4, mine[i + 1].s - 4, 1, group++);
        run(mine[mine.length - 1].s + 4, mine[mine.length - 1].s + tail, 0, group++);
      } else { run(ch.s0 - lead, ch.s1 + tail, 3, group++); }
    }
    // gap fillers: lines / arcs / weaves between chains (about two thirds of the gaps)
    for (let i = 0; i < chains.length; i++) {
      const a = chains[i].s1 + 26, b = (i + 1 < chains.length ? chains[i + 1].s0 : SAFE_END) - 26;
      if (b - a > 20 && rngPearl() < 0.7) run(a, b, [0, 1, 3, 2][Math.floor(rngPearl() * 4)], group++);
    }
    // lead-in to the first chain from the start
    if (chains.length && chains[0].s0 - 26 > 50) run(40, chains[0].s0 - 26, 0, group++);
  }
  pearls.sort((a, b) => a.s - b.s);
  pearls.forEach((p, i) => { p.id = i; });

  // =============================================================================================================
  // 5. GRID — 2 columns x 3 rows behind the start line (s < 0), index 0 = pole
  // =============================================================================================================
  const grid = [];
  {
    const R0 = radAt(-8), col = Math.min(3.5, 0.24 * R0);
    for (let row = 0; row < 3; row++) for (let c = 0; c < 2; c++) {
      grid.push({ s: -(10 + row * 10 + (c ? 5 : 0)), u: c ? col : -col, v: 0 });
    }
  }

  // =============================================================================================================
  // 6. neighbourhood queries
  // =============================================================================================================
  function near(items, s, dist) {
    const out = [];
    if (!items.length || !(dist > 0)) return out;
    dist = Math.min(dist, L);
    const s0 = track.wrap(s), s1 = s0 + dist;
    for (let i = lowerBound(items, s0); i < items.length && items[i].s < s1; i++) out.push(items[i]);
    if (s1 > L) for (let i = 0; i < items.length && items[i].s + L < s1; i++) out.push(items[i]);
    return out;
  }

  return {
    rings, pearls, obstacles, grid, startS: 0,
    lineAt,
    ringsNear: (s, dist) => near(rings, s, dist),
    obstaclesNear: (s, dist) => near(obstacles, s, dist),
    // extras (not in the SPEC, handy for tools): chains of rings, lane parameters
    chains, laneClear: D.laneClear, stars, length: L,
  };
}
