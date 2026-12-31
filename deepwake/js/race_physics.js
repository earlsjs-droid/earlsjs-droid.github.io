// race_physics.js — the deterministic, allocation-free core of the race simulation (pure logic, no THREE).
//
// Everything is expressed in TRACK COORDINATES: s (unwrapped arc length), u (right), v (up). A racer is a point
// (s,u,v) with forward speed `speed` and lateral velocity (du,dv). The corridor is a circle of radius radiusAt(s).
//
//   World      holds the track tables, items (rings / pearls / obstacles as typed arrays), tuning and race clock
//   Racer      state holder (public fields per SPEC 4.8 + a few documented extras + private `_x` internals)
//   stepWorld  advances every racer by one small step h (<= 1/120 s): drafting -> per-racer physics + pickups +
//              laps -> racer/racer collisions -> live ranking / overtakes
//
// All gameplay numbers live in TUNING (override per race with createRace({ tuning })).
import { GAME, clamp, smoothstep } from './config.js';

export const TUNING = {
  // ---- forward speed -------------------------------------------------------------------------------------------
  cruise: 78,            // m/s (nominal ~80; 78 so that medal times of tracks.js stay reachable, see report)
  boostSpeed: 122,       // m/s while boosting
  accel: 40,             // m/s^2 towards a higher target
  accelBoost: 58,        // m/s^2 towards a higher target while the boost is on (punchy)
  dragDecel: 26,         // m/s^2 when above target (coasting back down)
  brakeDecel: 70,        // m/s^2 while braking
  brakeFloor: 26,        // braking never takes you below this
  slopeEffect: 0.06,     // +-6 % speed on full climb / dive
  slopeRef: 0.25,        // tangent.y at which the slope effect saturates
  weaveBleed: 0.07,      // up to 7 % speed lost at full lateral speed
  lineGain: 0.6,         // inner-line progress bonus: ds = speed * (1 + lineGain * (yaw*u + pitch*v)) * dt
  // ---- boost economy -------------------------------------------------------------------------------------------
  // The meter is 0..100. A full meter lasts boostMax/boostDrain = 1.8 s of boost. With the pickup values below a competent
  // player earns roughly 0.8-1.0 tank per lap (boost ~10-13 % of the time). The spec's 28/s drain with +18 ring / +3 pearl would
  // keep the boost on ~95 % of the time (lap ~25 s), so the economy is scaled: see the report.
  boostStart: 40,
  boostMax: 100,
  boostDrain: 56,        // meter units per second while boosting
  boostPassive: 1.0,     // meter units per second while not boosting
  boostMin: 8,           // need at least this much to engage
  boostRelock: 40,       // after running dry with the button held: auto-resume once the meter is back to this
  ringEnergy: 4,
  pearlEnergy: 0.25,
  ringSurge: 6,          // m/s extra target speed that decays (tau = surgeTau)
  surgeTau: 0.4,
  ringKick: 2,           // immediate speed gain (m/s) on a ring
  surgeMax: 16,
  // ---- flow (human racer only): a press-your-luck bonus bank --------------------------------------------------
  // Every ring, near miss (skimming an obstacle without touching it) and close pass of a rival adds a link to the chain
  // and banks bonus energy; later links in a chain are worth more. Starting a boost cashes the bank in (it burns before the
  // meter, plus a speed burst). A hit or a missed ring loses the whole bank. Rivals do not use flow (their pace is tuned
  // separately), so it never changes how the AI races.
  flow: true,
  flowRing: 1,           // energy banked per ring link (x the chain multiplier): rings mostly grow the multiplier
  flowNear: 6,           // ... per near miss: the risky links are where the bank grows
  flowPass: 5,           // ... per close pass of a rival
  flowStep: 0.25,        // multiplier grows by this per link: 1, 1.25, 1.5 ...
  flowMultMax: 3,        //   ... up to this
  flowBankMax: 100,      // a full extra tank at most
  nearBand: 1.4,         // m beyond the hit radius that still counts as a near miss (racing lines keep >= 1.65 m, so it
                         // takes a deliberate skim; the test bot's ~1.5 m avoidance margin does not trigger it)
  passLat: 4.0,          // m centre to centre: passing a rival this close (without touching) is a close pass
  passCool: 4,           // s before the same rival can give another close pass
  flowSurge: 4,          // m/s surge on cashing in a chain of >= flowBurstMin links (+ flowSurgeLink per link, capped by surgeMax)
  flowSurgeLink: 0.4,
  flowKick: 2,           // m/s immediate speed on that cash-in
  flowBurstMin: 3,
  // ---- drafting ------------------------------------------------------------------------------------------------
  draftRange: 25,        // m behind a rival
  draftWidth: 3.2,       // m lateral
  draftBonus: 0.10,      // +10 % speed at draft = 1
  // ---- lateral -------------------------------------------------------------------------------------------------
  maxLat: 28,            // m/s
  boostLatScale: 0.88,   // handling is a bit heavier while boosting
  latTau: 0.13,          // s, first-order response of lateral velocity to the stick
  latAccel: 135,         // m/s^2 cap
  drift: 4.6,            // outward drift (m/s) = drift * speed * curvature(yaw)   (cornering push)
  driftV: 3.0,           // same for vertical bends
  driftMax: 9,           // m/s cap on the push
  // ---- walls ---------------------------------------------------------------------------------------------------
  wallMargin: 0.8,       // scraping starts at R - craftRadius - wallMargin
  wallHard: 1.0,         // hard limit of the craft centre: R - wallHard
  wallPush: 55,          // m/s^2 soft push inward at full strength
  wallDrag: 46,          // m/s^2 of speed lost at full strength
  wallFloor: 34,         // m/s: the wall alone never slows a craft below this (a pinned player still crawls round, not stalls)
  wallBounce: 0.18,
  scrapeInterval: 0.1,   // s between 'scrape' events per racer (<= 10/s)
  // ---- pickups / hazards ---------------------------------------------------------------------------------------
  ringForgive: 0.75,     // m extra radius (= craftRadius * 0.5)
  pearlRadius: 2.2,      // m (3-D distance in s,u,v)
  pearlRadiusAI: 2.6,    // rivals are statistically a bit more generous (they do not aim at pearls)
  obstacleScale: 0.8,    // obstacle hit radius = r + craftRadius * obstacleScale
  hitSpeed: 0.55,        // speed multiplier on a hit
  stunTime: 0.7,         // s
  stunControl: 0.3,      // control authority while fully stunned
  hitInvuln: 0.6,        // s
  knock: 13,             // m/s lateral kick away from the obstacle
  // ---- racer / racer -------------------------------------------------------------------------------------------
  bumpHalfS: 3.6,        // m half length of the contact ellipse along s
  bumpHalfL: 2.7,        // m half width
  bumpPush: 70,          // m/s^2 lateral separation accel at full penetration
  bumpSpeed: 30,         // m/s^2 speed exchange (rear loses, front gains) at full penetration
  bumpInterval: 0.45,    // s between 'bump' events per racer
  // ---- race flow -----------------------------------------------------------------------------------------------
  countdownSeconds: 3,
  finishedPace: 0.72,    // finished racers coast around the circuit
  overtakeHyst: 1.5,     // m
  overtakeInterval: 0.6, // s global throttle for 'overtake' events
};

const CRAFT_R = GAME.craftRadius;

export class Racer {
  constructor(index) {
    // ---- public (SPEC 4.8) ----
    this.id = index; this.name = ''; this.isPlayer = false; this.variant = 0; this.color = '#ffffff'; this.accent = '#ffffff';
    this.s = 0; this.lap = 0; this.u = 0; this.v = 0; this.du = 0; this.dv = 0;
    this.speed = 0; this.boost = 40; this.boosting = false;
    this.stun = 0; this.scrape = 0; this.draft = 0; this.steerX = 0; this.steerY = 0;
    this.position = index + 1; this.finished = false; this.finishTime = null;
    this.lapTimes = []; this.bestLap = null; this.lastLapTime = null; this.ringStreak = 0; this.pearls = 0;
    // ---- public extras ----
    this.lapTime = 0;        // elapsed time of the current lap (s)
    this.surge = 0;          // decaying ring surge (m/s)
    this.finishOrder = 0;    // 1-based finishing order (0 = not finished)
    this.slot = 0;           // grid slot index
    this.rings = 0; this.ringsMissed = 0; this.hits = 0; this.scrapes = 0; this.bumps = 0;
    this.pace = 1;           // AI speed factor (1 for humans)
    this.avgSpeed = 0;       // EMA of speed (m/s), for result estimates
    this.ai = false;         // currently driven by the AI
    this.flow = 0;           // links in the current flow chain (human only)
    this.flowBank = 0;       // energy banked by the chain, lost on a hit / missed ring, cashed in by starting a boost
    this.flowBurn = 0;       // cashed-in energy, burnt before the meter while boosting
    this.flowBest = 0; this.nearMisses = 0; this.closePasses = 0; this.flowCashes = 0;
    // ---- internals ----
    this._inX = 0; this._inY = 0; this._inBoost = false; this._inBrake = false;
    this._boostLock = false; this._stunT = 0; this._inv = 0; this._scrapeT = 1; this._bumpT = 1;
    this._ringN = 0; this._lapStart = 0; this._nextLapS = 0; this._pearlStamp = null;
    this._pearlR = 2.2; this._phase = 0; this._wasBoosting = false;
    // pending near misses: obstacles crossed inside the near band, awarded once the craft is clear of them
    this._nmI = new Int32Array(4); this._nmS = new Float64Array(4); this._nmD = new Float32Array(4); this._nmN = 0;
  }
}

/** squared distance from point p to segment a->b (3-D) */
function segPointD2(ax, ay, az, bx, by, bz, px, py, pz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const l2 = dx * dx + dy * dy + dz * dz;
  let t = l2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + dx * t - px, cy = ay + dy * t - py, cz = az + dz * t - pz;
  return cx * cx + cy * cy + cz * cz;
}

/** first index i with arr[i] >= x (arr sorted ascending) */
export function lowerBound(arr, n, x) {
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}

export class World {
  constructor(track, course, opts = {}) {
    this.track = track; this.course = course;
    this.L = track.length;
    this.laps = opts.laps || 3;
    this.T = Object.assign({}, TUNING, opts.tuning || {});
    this.demo = !!opts.demo;
    this.onEvent = opts.onEvent || null;
    this.time = 0;                 // race clock at the START of the step being processed
    this.racers = [];
    this.finishCount = 0;
    this.active = false;           // true once GO (physics running)
    this.leaderFinished = false;
    this.endFlag = 0;              // set to 1 when the human finished, 2 when the demo leader finished (race.js reacts)
    this._evErr = false;
    this._overtakeT = 9;
    this._order = new Int8Array(8); this._aheadOfP = new Uint8Array(8);
    this._passDs = new Float32Array(8); this._passT = new Float32Array(8).fill(-99); this._touchT = new Float32Array(8).fill(-99);
    // ---- 1 m tables ----
    const L = this.L, n = Math.ceil(L);
    this.nT = n; this.dsT = L / n; this.invDsT = n / L;
    this.yaw = new Float32Array(n + 1); this.pitch = new Float32Array(n + 1); this.rad = new Float32Array(n + 1); this.ty = new Float32Array(n + 1);
    const c = { yaw: 0, pitch: 0 }, Tt = track.T, ds = track.ds;
    for (let i = 0; i <= n; i++) {
      const s = i * this.dsT;
      track.curvatureAt(s, c);
      this.yaw[i] = c.yaw; this.pitch[i] = c.pitch; this.rad[i] = track.radiusAt(s);
      const k = Math.min(track.sampleCount - 1, Math.round(track.wrap(s) / ds));
      this.ty[i] = Tt ? Tt[k * 3 + 1] : 0;
    }
    // ---- items ----
    const pack = (arr, key) => { const a = new Float32Array(arr.length); for (let i = 0; i < arr.length; i++) a[i] = arr[i][key]; return a; };
    this.nRings = course.rings.length; this.ringS = pack(course.rings, 's'); this.ringU = pack(course.rings, 'u'); this.ringV = pack(course.rings, 'v'); this.ringR = pack(course.rings, 'r');
    this.nPearls = course.pearls.length; this.pearlS = pack(course.pearls, 's'); this.pearlU = pack(course.pearls, 'u'); this.pearlV = pack(course.pearls, 'v');
    this.nObs = course.obstacles.length; this.obsS = pack(course.obstacles, 's'); this.obsU = pack(course.obstacles, 'u'); this.obsV = pack(course.obstacles, 'v'); this.obsR = pack(course.obstacles, 'r');
    this.obsRMax = 0; for (let i = 0; i < this.nObs; i++) this.obsRMax = Math.max(this.obsRMax, this.obsR[i]);
    // scratch
    this._ln = { u: 0, v: 0 };
  }

  // ---- table lookups (linear interpolation, wrap-safe) ----
  _t(tab, s) {
    const x = (s - this.L * Math.floor(s / this.L)) * this.invDsT;
    let i = x | 0; if (i >= this.nT) i = this.nT - 1;
    return tab[i] + (tab[i + 1] - tab[i]) * (x - i);
  }
  radAt(s) { return this._t(this.rad, s); }
  yawAt(s) { return this._t(this.yaw, s); }
  pitchAt(s) { return this._t(this.pitch, s); }
  tyAt(s) { return this._t(this.ty, s); }
  /** signed wrapped distance b - a in [-L/2, L/2) */
  dWrap(a, b) { const L = this.L; let d = b - a; d -= L * Math.floor(d / L + 0.5); return d; }

  emit(e) {
    const f = this.onEvent;
    if (!f) return;
    try { f(e); } catch (err) { if (!this._evErr) { this._evErr = true; if (typeof console !== 'undefined') console.error('[race] onEvent handler threw', err); } }
  }

  /** put a racer on its grid slot and clear all per-race state */
  resetRacer(r, slot) {
    const T = this.T, g = this.course.grid[slot] || this.course.grid[this.course.grid.length - 1];
    r.slot = slot; r.s = g.s; r.u = g.u; r.v = g.v; r.du = 0; r.dv = 0; r.speed = 0; r.boost = T.boostStart; r.boosting = false;
    r.stun = 0; r.scrape = 0; r.draft = 0; r.steerX = 0; r.steerY = 0; r.lap = 0;
    r.finished = false; r.finishTime = null; r.finishOrder = 0; r.lapTimes.length = 0; r.bestLap = null; r.lastLapTime = null;
    r.ringStreak = 0; r.pearls = 0; r.lapTime = 0; r.surge = 0; r.rings = 0; r.ringsMissed = 0; r.hits = 0; r.scrapes = 0; r.bumps = 0;
    r.pace = 1; r.avgSpeed = 0; r.position = r.id + 1;
    r.flow = 0; r.flowBank = 0; r.flowBurn = 0; r.flowBest = 0; r.nearMisses = 0; r.closePasses = 0; r.flowCashes = 0; r._nmN = 0;
    r._inX = 0; r._inY = 0; r._inBoost = false; r._inBrake = false; r._boostLock = false; r._stunT = 0; r._inv = 0; r._scrapeT = 1; r._bumpT = 1;
    r._lapStart = 0; r._nextLapS = this.L; r._wasBoosting = false;
    r._pearlR = r.ai ? T.pearlRadiusAI : T.pearlRadius;
    if (!r._pearlStamp || r._pearlStamp.length !== this.nPearls) r._pearlStamp = new Int16Array(this.nPearls);
    r._pearlStamp.fill(-32000);
    this.syncPointers(r);
  }

  /** (re)compute the racer's ring pointer and next-lap boundary from its current s (after any teleport) */
  syncPointers(r) {
    const N = this.nRings, L = this.L;
    if (N) {
      const lap = Math.floor(r.s / L);
      r._ringN = lap * N + lowerBound(this.ringS, N, r.s - lap * L + 1e-4);
      if (r._ringN < 0) r._ringN = 0;
    } else r._ringN = 0;
    r._nextLapS = (Math.max(0, Math.floor(r.s / L)) + 1) * L;
    const lp = Math.floor(r.s / L);
    r.lap = lp < 0 ? 0 : lp >= this.laps ? this.laps - 1 : lp;
  }
}

// =====================================================================================================================
// per-racer physics
// =====================================================================================================================

/** flow applies to the human racer only (not rivals, not the attract-mode autopilot) */
function flowOn(w, r) { return w.T.flow && r.isPlayer && !r.ai && !w.demo && !r.finished; }

/** add a link to the racer's flow chain and bank its energy. kind: 'ring' | 'near' | 'pass' */
function addFlow(w, r, kind, extra) {
  const T = w.T;
  r.flow++; if (r.flow > r.flowBest) r.flowBest = r.flow;
  const base = kind === 'near' ? T.flowNear : kind === 'pass' ? T.flowPass : T.flowRing;
  const mult = Math.min(T.flowMultMax, 1 + T.flowStep * (r.flow - 1));
  const add = base * mult;
  r.flowBank = Math.min(T.flowBankMax, r.flowBank + add);
  if (kind !== 'ring') w.emit({ type: kind === 'near' ? 'nearMiss' : 'closePass', racer: r, chain: r.flow, bank: r.flowBank, added: add, ...extra });
}

/** the chain breaks: the bank is gone. reason: 'hit' | 'miss' */
function loseFlow(w, r, reason) {
  r._nmN = 0;
  if (r.flow <= 0 && r.flowBank <= 0) return;
  const chain = r.flow, bank = r.flowBank;
  r.flow = 0; r.flowBank = 0;
  w.emit({ type: 'flowLost', racer: r, chain, bank, reason });
}

function setBoosting(w, r, on) {
  if (r.boosting === on) return;
  r.boosting = on;
  if (on && r.flowBank > 0 && flowOn(w, r)) {               // cash in: the bank burns first, plus a burst of speed
    const T = w.T, chain = r.flow, bank = r.flowBank;
    r.flowBurn += bank; r.flowBank = 0; r.flow = 0; r.flowCashes++;
    if (chain >= T.flowBurstMin) { r.surge = Math.min(T.surgeMax, r.surge + T.flowSurge + T.flowSurgeLink * chain); r.speed += T.flowKick; }
    w.emit({ type: 'flowCash', racer: r, chain, bank });
  }
  if (!r.finished) w.emit({ type: 'boost', racer: r, on });
}

/** idle bob while waiting on the grid (no physics) */
export function idleRacer(w, r, t) {
  const g = w.course.grid[r.slot] || w.course.grid[0];
  const ph = r._phase;
  r.u = g.u + 0.16 * Math.sin(t * 1.9 + ph) + 0.06 * Math.sin(t * 3.7 + ph * 2.1);
  r.v = g.v + 0.14 * Math.sin(t * 1.4 + ph * 1.3) + 0.05 * Math.sin(t * 4.3 + ph);
  r.s = g.s; r.du = 0; r.dv = 0; r.speed = 0; r.boosting = false; r.draft = 0; r.stun = 0; r.scrape = 0;
  r.steerX += (0.12 * Math.sin(t * 1.1 + ph) - r.steerX) * 0.1;
  r.steerY += (0.10 * Math.sin(t * 0.9 + ph * 1.7) - r.steerY) * 0.1;
}

function checkRings(w, r, s0, u0, v0, s1, u1, v1) {
  const N = w.nRings;
  if (!N) return;
  const L = w.L, T = w.T;
  const span = s1 - s0;
  for (let guard = 0; guard < 8; guard++) {
    const n = r._ringN, lap = (n / N) | 0, k = n - lap * N;
    const rs = lap * L + w.ringS[k];
    if (rs > s1) break;
    r._ringN = n + 1;
    if (rs <= s0) continue;                       // (cannot normally happen: pointer is always ahead)
    if (r.finished) continue;
    const f = span > 1e-9 ? (rs - s0) / span : 1;
    const du = u0 + (u1 - u0) * f - w.ringU[k], dv = v0 + (v1 - v0) * f - w.ringV[k];
    const reach = w.ringR[k] + T.ringForgive;
    if (du * du + dv * dv <= reach * reach) {
      r.rings++; r.ringStreak++;
      r.boost = Math.min(T.boostMax, r.boost + T.ringEnergy);
      r.surge = Math.min(T.surgeMax, r.surge + T.ringSurge);
      r.speed += T.ringKick;
      if (flowOn(w, r)) addFlow(w, r, 'ring');
      const ring = w.course.rings[k];
      w.emit({ type: 'ring', racer: r, ring, ringId: k, streak: r.ringStreak, lap, flow: r.flow });
    } else {
      r.ringsMissed++;
      const had = r.ringStreak, hadFlow = r.flow;
      r.ringStreak = 0;
      if (flowOn(w, r)) loseFlow(w, r, 'miss');
      w.emit({ type: 'ringMiss', racer: r, ring: w.course.rings[k], ringId: k, hadStreak: had, hadFlow });
    }
  }
}

function checkPearls(w, r, s0, u0, v0, s1, u1, v1) {
  const n = w.nPearls;
  if (!n || r.finished) return;
  const L = w.L, S = w.pearlS, rad = r._pearlR, rad2 = rad * rad, stamp = r._pearlStamp;
  const lo = s0 - rad, hi = s1 + rad, base = Math.floor(s0 / L) * L;
  // segPointD2 inlined (per-frame call with 9 double arguments boxes every argument on V8): the segment terms are loop-invariant
  const sdx = s1 - s0, sdy = u1 - u0, sdz = v1 - v0, sl2 = sdx * sdx + sdy * sdy + sdz * sdz, pU = w.pearlU, pV = w.pearlV;
  for (let shift = -1; shift <= 1; shift++) {
    const off = base + shift * L;
    if (hi < off || lo > off + L) continue;
    const lapKey = Math.round(off / L);
    for (let i = lowerBound(S, n, lo - off); i < n; i++) {
      const ps = off + S[i];
      if (ps > hi) break;
      if (stamp[i] === lapKey) continue;
      let st = sl2 > 1e-12 ? ((ps - s0) * sdx + (pU[i] - u0) * sdy + (pV[i] - v0) * sdz) / sl2 : 0;
      st = st < 0 ? 0 : st > 1 ? 1 : st;
      const ex = s0 + sdx * st - ps, ey = u0 + sdy * st - pU[i], ez = v0 + sdz * st - pV[i];
      if (ex * ex + ey * ey + ez * ez <= rad2) {
        stamp[i] = lapKey;
        r.pearls++;
        r.boost = Math.min(w.T.boostMax, r.boost + w.T.pearlEnergy);
        w.emit({ type: 'pearl', racer: r, pearl: w.course.pearls[i], pearlId: i });
      }
    }
  }
}

function checkObstacles(w, r, s0, u0, v0, s1, u1, v1) {
  const n = w.nObs;
  if (!n || r._inv > 0 || r.finished) return;
  const L = w.L, T = w.T, S = w.obsS;
  const flow = flowOn(w, r);
  const pad = w.obsRMax + CRAFT_R * T.obstacleScale + 0.1;
  const lo = s0 - pad, hi = s1 + pad, base = Math.floor(s0 / L) * L;
  const sdx = s1 - s0, sdy = u1 - u0, sdz = v1 - v0, sl2 = sdx * sdx + sdy * sdy + sdz * sdz, oU = w.obsU, oV = w.obsV;   // segPointD2 inlined (see checkPearls)
  for (let shift = -1; shift <= 1; shift++) {
    const off = base + shift * L;
    if (hi < off || lo > off + L) continue;
    for (let i = lowerBound(S, n, lo - off); i < n; i++) {
      const os = off + S[i];
      if (os > hi) break;
      const reach = w.obsR[i] + CRAFT_R * T.obstacleScale;
      let st = sl2 > 1e-12 ? ((os - s0) * sdx + (oU[i] - u0) * sdy + (oV[i] - v0) * sdz) / sl2 : 0;
      st = st < 0 ? 0 : st > 1 ? 1 : st;
      const ex = s0 + sdx * st - os, ey = u0 + sdy * st - oU[i], ez = v0 + sdz * st - oV[i];
      if (ex * ex + ey * ey + ez * ez <= reach * reach) {
        // hit!
        let nx = r.u - w.obsU[i], ny = r.v - w.obsV[i];
        let nl = Math.sqrt(nx * nx + ny * ny);
        if (nl < 0.05) { const a = (r.id * 2.399 + i * 1.7); nx = Math.cos(a); ny = Math.sin(a); nl = 1; }
        nx /= nl; ny /= nl;
        r.du += nx * T.knock; r.dv += ny * T.knock;
        r.speed *= T.hitSpeed; r.surge = 0;
        r._stunT = T.stunTime; r.stun = 1; r._inv = T.hitInvuln;
        r.ringStreak = 0; r.hits++;
        if (flow) loseFlow(w, r, 'hit');
        if (r.boosting) { setBoosting(w, r, false); }
        r._boostLock = true;
        w.emit({ type: 'hit', racer: r, obstacle: w.course.obstacles[i], obstacleId: i });
        return;
      }
      // near miss: crossing the obstacle's plane just outside the hit radius. Queued, and only awarded once the craft is past
      // the obstacle's far side without touching it (a late swerve into it is still a hit, and the hit empties the queue)
      if (flow && os > s0 && os <= s1 && r._nmN < 4) {
        const f = sdx > 1e-9 ? (os - s0) / sdx : 1;
        const cu = u0 + sdy * f - oU[i], cv = v0 + sdz * f - oV[i];
        const gap = Math.sqrt(cu * cu + cv * cv) - reach;
        if (gap > 0 && gap <= T.nearBand) { const q = r._nmN++; r._nmI[q] = i; r._nmS[q] = os + reach; r._nmD[q] = gap; }
      }
    }
  }
  // award queued near misses the craft is now clear of
  if (flow) {
    for (let q = 0; q < r._nmN;) {
      if (s1 >= r._nmS[q]) {
        const i = r._nmI[q], gap = r._nmD[q];
        r._nmN--; r._nmI[q] = r._nmI[r._nmN]; r._nmS[q] = r._nmS[r._nmN]; r._nmD[q] = r._nmD[r._nmN];
        r.nearMisses++;
        addFlow(w, r, 'near', { obstacle: w.course.obstacles[i], obstacleId: i, gap });
      } else q++;
    }
  }
}

function stepRacer(w, r, h) {
  const T = w.T, L = w.L;
  const s0 = r.s, u0 = r.u, v0 = r.v;
  // ---- timers --------------------------------------------------------------------------------------------------
  if (r._stunT > 0) r._stunT = r._stunT > h ? r._stunT - h : 0;
  if (r._inv > 0) r._inv -= h;
  r._scrapeT += h; r._bumpT += h;
  r.stun = r._stunT > 0 ? r._stunT / T.stunTime : 0;
  const ctrl = 1 - (1 - T.stunControl) * r.stun;
  r.surge *= Math.exp(-h / T.surgeTau); if (r.surge < 0.01) r.surge = 0;

  // ---- boost state ---------------------------------------------------------------------------------------------
  const avail = r.boost + r.flowBank;                 // a banked flow can start a boost on an empty meter (and cashes in)
  if (!r._inBoost) r._boostLock = false;
  else if (avail >= T.boostRelock) r._boostLock = false;
  const wantBoost = r._inBoost && !r._inBrake;
  if (r.boosting) {
    if (!wantBoost) setBoosting(w, r, false);
    else {
      let use = T.boostDrain * h;
      if (r.flowBurn > 0) { const b = Math.min(r.flowBurn, use); r.flowBurn -= b; use -= b; }
      r.boost -= use;
      if (r.boost <= 0) { r.boost = 0; if (r.flowBurn <= 0) { setBoosting(w, r, false); r._boostLock = true; } }
    }
  } else if (wantBoost && !r._boostLock && avail >= T.boostMin) setBoosting(w, r, true);
  else if (r.boost < T.boostMax) { r.boost += T.boostPassive * h; if (r.boost > T.boostMax) r.boost = T.boostMax; }

  // ---- track samples at s --------------------------------------------------------------------------------------
  const yaw = w.yawAt(s0), pitch = w.pitchAt(s0), R = w.radAt(s0), ty = w.tyAt(s0);

  // ---- forward speed -------------------------------------------------------------------------------------------
  const maxLat = T.maxLat * (r.boosting ? T.boostLatScale : 1);
  const lat2 = Math.min(1, (r.du * r.du + r.dv * r.dv) / (maxLat * maxLat));
  let tgt = r.boosting ? T.boostSpeed : T.cruise;
  let cs0 = ty / T.slopeRef; cs0 = cs0 < -1 ? -1 : cs0 > 1 ? 1 : cs0;                      // clamp() inlined (double args box on V8)
  tgt *= 1 - T.slopeEffect * cs0;
  tgt *= 1 - T.weaveBleed * lat2;
  tgt *= 1 + T.draftBonus * r.draft;
  tgt += r.surge;
  tgt *= r.pace;
  if (r._inBrake) tgt = Math.min(tgt, T.brakeFloor);
  let sp = r.speed;
  if (sp < tgt) { sp += (r.boosting ? T.accelBoost : T.accel) * h; if (sp > tgt) sp = tgt; }
  else if (sp > tgt) { sp -= (r._inBrake ? T.brakeDecel : T.dragDecel) * h; if (sp < tgt) sp = tgt; }

  // ---- lateral velocity ----------------------------------------------------------------------------------------
  let ix = r._inX, iy = r._inY;
  const im = Math.sqrt(ix * ix + iy * iy);
  if (im > 1) { ix /= im; iy /= im; }
  let tdu = ix * maxLat * ctrl, tdv = iy * maxLat * ctrl;
  // cornering push: the craft wants to carry on straight, i.e. drifts to the OUTSIDE of the bend
  let dr0 = T.drift * sp * yaw, dr1 = T.driftV * sp * pitch;
  dr0 = dr0 < -T.driftMax ? -T.driftMax : dr0 > T.driftMax ? T.driftMax : dr0;
  dr1 = dr1 < -T.driftMax ? -T.driftMax : dr1 > T.driftMax ? T.driftMax : dr1;
  tdu -= dr0;
  tdv -= dr1;
  const k = 1 - Math.exp(-h / T.latTau), amax = T.latAccel * h;
  let ddu = (tdu - r.du) * k, ddv = (tdv - r.dv) * k;
  ddu = ddu > amax ? amax : ddu < -amax ? -amax : ddu;
  ddv = ddv > amax ? amax : ddv < -amax ? -amax : ddv;
  r.du += ddu; r.dv += ddv;

  // ---- integrate -----------------------------------------------------------------------------------------------
  let gain = 1 + T.lineGain * (yaw * r.u + pitch * r.v);
  gain = gain < 0.88 ? 0.88 : gain > 1.15 ? 1.15 : gain;
  let u1 = r.u + r.du * h, v1 = r.v + r.dv * h;

  // ---- walls (soft zone + hard limit) --------------------------------------------------------------------------
  const R1 = w.radAt(s0 + sp * h);
  const rWall = R1 - CRAFT_R - T.wallMargin, rHard = R1 - T.wallHard;
  let rr = Math.sqrt(u1 * u1 + v1 * v1), strength = 0, impact = 0;
  if (rr > rWall) {
    const nx = u1 / rr, ny = v1 / rr;
    strength = Math.min(1, (rr - rWall) / Math.max(0.2, rHard - rWall));
    const vr = r.du * nx + r.dv * ny;
    if (vr > 0) {
      const damp = Math.min(1, (6 + 10 * strength) * h) * vr;      // soak outward velocity progressively
      r.du -= nx * damp; r.dv -= ny * damp;
    }
    r.du -= nx * T.wallPush * strength * h; r.dv -= ny * T.wallPush * strength * h;
    if (sp > T.wallFloor) { sp -= T.wallDrag * strength * h; if (sp < T.wallFloor) sp = T.wallFloor; }   // scraping bleeds speed, but never to a crawl
    if (rr > rHard) {                                              // hard limit: clamp + bounce
      const vr2 = r.du * nx + r.dv * ny;
      if (vr2 > 0) { impact = vr2 / 16; r.du -= nx * vr2 * (1 + T.wallBounce); r.dv -= ny * vr2 * (1 + T.wallBounce); }
      u1 = nx * rHard; v1 = ny * rHard; rr = rHard;
      strength = 1;
    }
  }
  // scrape state + throttled event
  r.scrape = strength > r.scrape ? strength : Math.max(strength, r.scrape - 5 * h);
  if ((strength > 0.03 || impact > 0.05) && r._scrapeT >= T.scrapeInterval && !r.finished) {
    r._scrapeT = 0; r.scrapes++;
    w.emit({ type: 'scrape', racer: r, strength: clamp(Math.max(strength, impact), 0.05, 1) });
  }

  if (sp < 0) sp = 0;
  if (!(sp < 400)) sp = 0;                                         // NaN / blow-up guard
  r.speed = sp;
  const s1 = s0 + sp * gain * h;
  r.s = s1; r.u = u1; r.v = v1;
  r.avgSpeed += (sp - r.avgSpeed) * Math.min(1, h * 0.35);

  // ---- visual steering (smoothed) -----------------------------------------------------------------------------
  const kS = 1 - Math.exp(-h * 11);
  let sx = ix * 0.7 * ctrl + (r.du / T.maxLat) * 0.3, sy = iy * 0.7 * ctrl + (r.dv / T.maxLat) * 0.3;
  sx = sx < -1 ? -1 : sx > 1 ? 1 : sx; sy = sy < -1 ? -1 : sy > 1 ? 1 : sy;
  r.steerX += (sx - r.steerX) * kS; r.steerY += (sy - r.steerY) * kS;

  // ---- pickups & hazards --------------------------------------------------------------------------------------
  checkRings(w, r, s0, u0, v0, s1, u1, v1);
  checkPearls(w, r, s0, u0, v0, s1, u1, v1);
  checkObstacles(w, r, s0, u0, v0, s1, u1, v1);

  // ---- laps / finish -------------------------------------------------------------------------------------------
  if (!r.finished) {
    while (r._nextLapS <= s1) {
      const k2 = Math.round(r._nextLapS / L);                      // laps completed (1-based)
      const f = s1 > s0 ? (r._nextLapS - s0) / (s1 - s0) : 1;
      const tc = w.time + h * f;                                   // interpolated crossing time
      const lapTime = tc - r._lapStart;
      r.lapTimes.push(lapTime); r.lastLapTime = lapTime;
      const best = r.bestLap === null || lapTime < r.bestLap;
      if (best) r.bestLap = lapTime;
      r._lapStart = tc; r._nextLapS += L;
      const final = k2 >= w.laps;
      w.emit({ type: 'lap', racer: r, lap: k2, lapTime, best, final, finalNext: k2 === w.laps - 1 });
      if (final) {
        r.finished = true; r.finishTime = tc; r.finishOrder = ++w.finishCount;
        r.lap = w.laps - 1; r.lapTime = 0; r.boosting && setBoosting(w, r, false);
        w.emit({ type: 'finish', racer: r, position: r.finishOrder, time: tc });
        if (r.finishOrder === 1) w.leaderFinished = true;
        if (r.isPlayer && !w.demo && !w.endFlag) w.endFlag = 1;
        if (w.demo && r.finishOrder === 1 && !w.endFlag) w.endFlag = 2;
        break;
      }
    }
    if (!r.finished) {
      const lp = Math.floor(s1 / L);
      r.lap = lp < 0 ? 0 : lp >= w.laps ? w.laps - 1 : lp;
      r.lapTime = w.time + h - r._lapStart;
    }
  }
}

// =====================================================================================================================
// whole-world step
// =====================================================================================================================

function computeDraft(w, h) {
  const T = w.T, R = w.racers, n = R.length, L = w.L;
  for (let i = 0; i < n; i++) {
    const a = R[i];
    let best = 0;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const b = R[j];
      let ds = b.s - a.s; ds -= L * Math.floor(ds / L + 0.5);   // = w.dWrap(a.s, b.s), inlined: >0 means b is ahead of a
      if (ds < 2.5 || ds > T.draftRange) continue;
      const du = b.u - a.u, dv = b.v - a.v, lat = Math.sqrt(du * du + dv * dv);
      if (lat > T.draftWidth) continue;
      let t1 = (ds - 6) / (T.draftRange - 6); t1 = t1 < 0 ? 0 : t1 > 1 ? 1 : t1;        // smoothstep() inlined
      let t2 = (lat - 1.2) / (T.draftWidth - 1.2); t2 = t2 < 0 ? 0 : t2 > 1 ? 1 : t2;
      const q = (1 - t1 * t1 * (3 - 2 * t1)) * (1 - t2 * t2 * (3 - 2 * t2));
      if (q > best) best = q;
    }
    a.draft += (best - a.draft) * (1 - Math.exp(-h * (best > a.draft ? 4 : 2.2)));
    if (a.draft < 0.002) a.draft = 0;
  }
}

function collideRacers(w, h) {
  const T = w.T, R = w.racers, n = R.length, L = w.L;
  for (let i = 0; i < n; i++) {
    const a = R[i];
    for (let j = i + 1; j < n; j++) {
      const b = R[j];
      let ds = b.s - a.s; ds -= L * Math.floor(ds / L + 0.5);   // = w.dWrap(a.s, b.s), inlined: >0 means b is ahead of a
      if (ds > T.bumpHalfS || ds < -T.bumpHalfS) continue;
      let du = b.u - a.u, dv = b.v - a.v;
      const d2 = du * du + dv * dv;
      if (d2 > T.bumpHalfL * T.bumpHalfL) continue;
      const q = (ds / T.bumpHalfS) * (ds / T.bumpHalfS) + d2 / (T.bumpHalfL * T.bumpHalfL);
      if (q >= 1) continue;
      const pen = 1 - Math.sqrt(q);                 // 0..1
      if (i === 0) w._touchT[j] = w.time;           // racer 0 is the human: a touch spoils a close pass on that rival
      let d = Math.sqrt(d2);
      if (d < 0.05) { const ang = (a.id * 7 + b.id * 13) * 0.9 + 0.3; du = Math.cos(ang); dv = Math.sin(ang); d = 1; }
      const nx = du / d, ny = dv / d;               // from a to b in the (u,v) plane
      const push = T.bumpPush * pen * h;
      const sA = a.finished ? 0.3 : 1, sB = b.finished ? 0.3 : 1;
      a.du -= nx * push * sA; a.dv -= ny * push * sA; b.du += nx * push * sB; b.dv += ny * push * sB;
      // gentle positional separation too
      const sep = 0.5 * pen * 0.35;
      a.u -= nx * sep * sA; a.v -= ny * sep * sA; b.u += nx * sep * sB; b.v += ny * sep * sB;
      // tiny speed exchange: whoever is behind loses a little, the one in front gains a little
      const ex = T.bumpSpeed * pen * h * Math.min(1, Math.abs(ds) / 1.5 + 0.2);
      if (ds > 0) { a.speed = Math.max(0, a.speed - ex); b.speed += ex * 0.6; } else { b.speed = Math.max(0, b.speed - ex); a.speed += ex * 0.6; }
      if (pen > 0.18) {
        const human = a.isPlayer || b.isPlayer;
        if (a._bumpT >= T.bumpInterval && b._bumpT >= T.bumpInterval && (human || pen > 0.3) && pen > 0.18) {
          a._bumpT = 0; b._bumpT = 0; a.bumps++; b.bumps++;
          const first = b.isPlayer ? b : a, second = first === a ? b : a;
          w.emit({ type: 'bump', racer: first, other: second, strength: pen });
        }
      }
    }
  }
}

const rankKey = (r) => (r.finished ? 1e9 - r.finishOrder : r.s);

export function initRanks(w) {
  const R = w.racers;
  w._passDs.fill(0); w._passT.fill(-99); w._touchT.fill(-99);        // close-pass memory (the race clock restarts at 0)
  for (let j = 0; j < R.length; j++) w._aheadOfP[j] = R[j].s > R[0].s ? 1 : 0;
  updateRanks(w, false);
  w._overtakeT = 9;
}

export function updateRanks(w, events) {
  const R = w.racers, n = R.length;
  // sort indices by key descending (insertion sort on 6 elements)
  const order = w._order;
  for (let i = 0; i < n; i++) order[i] = i;
  for (let i = 1; i < n; i++) {
    const x = order[i], kx = rankKey(R[x]);
    let j = i - 1;
    while (j >= 0 && (rankKey(R[order[j]]) < kx || (rankKey(R[order[j]]) === kx && order[j] > x))) { order[j + 1] = order[j]; j--; }
    order[j + 1] = x;
  }
  for (let i = 0; i < n; i++) R[order[i]].position = i + 1;
  if (!events) return;
  // overtakes involving the human player (hysteresis on s, throttled)
  const T = w.T, p = R[0];
  if (w.demo || p.finished) return;
  for (let j = 1; j < n; j++) {
    const o = R[j];
    if (o.finished) continue;
    const d = o.s - p.s;
    const was = w._aheadOfP[j];   // racer j (hysteretically) ahead of the player?
    let now = was;
    if (d > T.overtakeHyst) now = 1; else if (d < -T.overtakeHyst) now = 0;
    if (now !== was) {
      w._aheadOfP[j] = now;
      if (w._overtakeT >= T.overtakeInterval && w.active && w.time > 1.0) {
        w._overtakeT = 0;
        if (now) w.emit({ type: 'overtake', racer: o, passed: p });
        else w.emit({ type: 'overtake', racer: p, passed: o });
      }
    }
  }
}

/** close passes: the human overtakes a rival with little room to spare and without touching it */
function checkPasses(w) {
  const R = w.racers, p = R[0], T = w.T, L = w.L;
  if (!p || !flowOn(w, p) || !w.active) return;
  for (let j = 1; j < R.length; j++) {
    const o = R[j];
    let ds = o.s - p.s; ds -= L * Math.floor(ds / L + 0.5);       // > 0: rival ahead
    const was = w._passDs[j]; w._passDs[j] = ds;
    if (o.finished || !(was > 0 && ds <= 0 && was < 6)) continue;   // the rival just went from ahead to level / behind
    const lat = Math.hypot(o.u - p.u, o.v - p.v);
    if (lat > T.passLat || w.time - w._touchT[j] < 0.6 || w.time - w._passT[j] < T.passCool || p._inv > 0) continue;
    w._passT[j] = w.time; p.closePasses++;
    addFlow(w, p, 'pass', { other: o, gap: lat });
  }
}

/** advance the whole race by one small step h (seconds). Only call while the race is running. */
export function stepWorld(w, h) {
  const R = w.racers, n = R.length;
  w._overtakeT += h;
  computeDraft(w, h);
  for (let i = 0; i < n; i++) stepRacer(w, R[i], h);
  collideRacers(w, h);
  checkPasses(w);
  updateRanks(w, true);
  w.time += h;
}
