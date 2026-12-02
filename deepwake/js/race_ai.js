// race_ai.js — rival drivers for the race simulation (pure logic, deterministic, allocation-free in think()).
//
// A Driver steers one racer exactly like a human would: it only writes the racer's input fields
// (_inX, _inY, _inBoost, _inBrake) and its `pace` factor; all physics are the shared ones in race_physics.js.
//
//   path(s)  = racing line (course.lineAt)  + lane preference + smooth wobble  (+ ring miss, + obstacle bumps, + rival avoidance)
//   steering = pure pursuit towards path(s + look) with look = speed / KP  (so the lateral lag is cancelled)
//   skill    = per-difficulty numbers: pace, wobble, ring-miss probability, late reactions, avoidance margin, rubber band
import { clamp, smoothstep, mulberry32, hashString, GAME } from './config.js';
import { lowerBound } from './race_physics.js';

/** the five rivals (racers[1..5]); the player is racers[0] (cyan / white, variant 0). */
export const RIVALS = [
  { name: 'RIPTIDE',   color: '#ff3df0', accent: '#ffd0fb', variant: 1, aggression: 0.80, consistency: 0.62, greed: 0.85, lane: 0.30,  laneV: 0.10, skill: 0.65 },
  { name: 'KRAKEN',    color: '#ffb020', accent: '#fff0c2', variant: 2, aggression: 0.55, consistency: 0.88, greed: 0.60, lane: 0.00,  laneV: 0.00, skill: 1.00 },
  { name: 'NAUTILUS',  color: '#9dff3a', accent: '#efffc9', variant: 3, aggression: 0.35, consistency: 0.72, greed: 0.50, lane: -0.40, laneV: 0.15, skill: 0.00 },
  { name: 'BARRACUDA', color: '#9b6bff', accent: '#e0d3ff', variant: 4, aggression: 0.92, consistency: 0.45, greed: 0.95, lane: 0.15,  laneV: -0.20, skill: 0.82 },
  { name: 'MORAY',     color: '#ff6a55', accent: '#ffd5ce', variant: 5, aggression: 0.50, consistency: 0.66, greed: 0.70, lane: -0.20, laneV: -0.10, skill: 0.38 },
];
/** persona used when racers[0] is AI driven (attract mode) */
export const DEMO_PLAYER = { name: 'YOU', color: '#38f2ff', accent: '#ffffff', variant: 0, aggression: 0.60, consistency: 0.80, greed: 0.75, lane: 0.0, laneV: 0.0, skill: 0.7 };

/**
 * per-difficulty AI skill. `pace` = speed factor of the BEST rival (skill 1) relative to the competent-bot pace; the rest of the
 * field is slower by up to `spread` (persona.skill ranks the rivals), and every rival has a per-race "form" scatter of `form` (1 sigma).
 * Calibrated headlessly (tools/race/calib.mjs): competent bot wins ~70 % easy / ~40 % normal / ~15 % hard.
 */
export const AI_LEVELS = {
  easy:   { pace: 1.006, spread: 0.080, form: 0.012, rubber: 0.050, wobble: 1.30, ringMiss: 0.26, late: 0.14, margin: 1.1, laneScale: 1.0, greedAdd: -0.10, lapseEvery: 22, lapseSize: 5.0, blunder: 0.020 },
  normal: { pace: 1.010, spread: 0.050, form: 0.010, rubber: 0.032, wobble: 0.85, ringMiss: 0.13, late: 0.07, margin: 1.5, laneScale: 0.9, greedAdd: 0.0, lapseEvery: 38, lapseSize: 4.2, blunder: 0.008 },
  hard:   { pace: 1.018, spread: 0.030, form: 0.008, rubber: 0.022, wobble: 0.55, ringMiss: 0.06, late: 0.03, margin: 1.9, laneScale: 0.75, greedAdd: 0.08, lapseEvery: 70, lapseSize: 3.4, blunder: 0.002 },
};

/** harder circuits are harder for humans too: AI pace trim per course star rating (calibrated with the competent bot, see tools) */
export const STAR_TRIM = [1, 1.0, 0.994, 0.988];
const KP = 3.4;                       // 1/s: lateral position gain of the pure pursuit
const CRAFT_R = GAME.craftRadius;
const MAX_OBS = 8;

/** cheap deterministic hash -> [0,1) */
function hash01(a, b, c) {
  let h = (Math.imul(a + 1, 0x9E3779B1) ^ Math.imul(b + 7, 0x85EBCA77) ^ Math.imul(c + 13, 0xC2B2AE3D)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297A2D39) >>> 0; h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export class Driver {
  /**
   * @param world  World from race_physics.js
   * @param racer  the Racer to drive
   * @param persona one of RIVALS (aggression, consistency, greed, lane, laneV, pace)
   * @param level  one of AI_LEVELS (or a custom object with the same keys)
   * @param seed   int
   */
  constructor(world, racer, persona, level, seed) {
    this.w = world; this.r = racer; this.P = persona; this.D = level;
    const rng = mulberry32((seed ^ hashString('ai:' + persona.name)) >>> 0);
    this.seed = (seed ^ hashString(persona.name)) >>> 0;
    this.ph1 = rng() * 6.28; this.ph2 = rng() * 6.28; this.ph3 = rng() * 6.28; this.ph4 = rng() * 6.28;
    this.f1 = 0.55 + rng() * 0.5; this.f2 = 1.6 + rng() * 1.2;
    // per-race 'day form': a fixed offset (so the field differs between seeds) plus a slow wave (so the order is not frozen)
    let g = 0; for (let i = 0; i < 6; i++) g += rng(); g = (g - 3) / 0.7071;
    const stars = clamp(Math.round((world.course && world.course.stars) || 2), 1, 3);
    this.basePace = level.pace * (1 - level.spread * (1 - persona.skill)) * STAR_TRIM[stars] * (1 + level.form * g);
    this.formAmp = 0.008; this.formW = 6.2832 / (28 + 14 * rng()); this.formPh = rng() * 6.28;
    this.passSide = 0; this.passT = 0;
    this.boostOn = false;
    this.rubberOn = true;
    // scratch (obstacle bumps)
    this.oN = 0;
    this.oS = new Float64Array(MAX_OBS); this.oPU = new Float64Array(MAX_OBS); this.oPV = new Float64Array(MAX_OBS); this.oFront = new Float64Array(MAX_OBS);
    this.rng = rng;
    this.lapseT = 0; this.lapseLen = 1; this.lapseU = 0; this.lapseV = 0; this.lapseCheck = 0;
    this.tu = 0; this.tv = 0;      // current target (debug)
    this.pu = 0; this.pv = 0;
    this.evasive = 0;
  }

  /** base path (racing line + lane + wobble + ring-miss) at absolute s; writes this.pu/this.pv */
  _base(sQ, time, withLane) {
    const w = this.w, P = this.P, D = this.D, L = w.L;
    const ln = w._ln;
    w.course.lineAt(sQ, ln);
    let pu = ln.u, pv = ln.v;
    const R = w.radAt(sQ);
    // distance to the nearest ring plane (lane / wobble fade out near rings so they are threaded)
    let dRing = 99, ringK = -1, ringAbs = 0;
    if (w.nRings) {
      const lap = Math.floor(sQ / L), x = sQ - lap * L;
      let i = lowerBound(w.ringS, w.nRings, x);
      const iN = i < w.nRings ? i : 0, iP = i > 0 ? i - 1 : w.nRings - 1;
      const sN = w.ringS[iN] + (i < w.nRings ? lap * L : (lap + 1) * L), sP = w.ringS[iP] + (i > 0 ? lap * L : (lap - 1) * L);
      if (sN - sQ < sQ - sP) { dRing = sN - sQ; ringK = iN; ringAbs = sN; } else { dRing = sQ - sP; ringK = iP; ringAbs = sP; }
    }
    const wLane = smoothstep(5, 24, dRing);
    if (withLane) {
      const lane = D.laneScale * Math.min(4.6, 0.30 * R);
      pu += P.lane * lane * wLane; pv += P.laneV * lane * wLane;
      const amp = D.wobble * (1.55 - P.consistency) * (0.3 + 0.7 * wLane);
      pu += amp * (0.6 * Math.sin(this.f1 * time + this.ph1) + 0.4 * Math.sin(this.f2 * time + this.ph2));
      pv += amp * 0.7 * (0.6 * Math.sin(this.f1 * 0.83 * time + this.ph3) + 0.4 * Math.sin(this.f2 * 0.9 * time + this.ph4));
      // believable mistake: occasionally skim past a ring instead of threading it
      if (ringK >= 0 && dRing < 40) {
        const lapR = Math.floor((ringAbs + 1e-3) / L);
        const pm = D.ringMiss * (1.6 - P.consistency);
        if (hash01(this.seed, ringK, lapR) < pm) {
          const ang = hash01(this.seed + 5, ringK, lapR) * 6.2832;
          const mag = w.ringR[ringK] + 1.5;
          const cu = w.ringU[ringK] + Math.cos(ang) * mag, cv = w.ringV[ringK] + Math.sin(ang) * mag;
          const k = 1 - smoothstep(0, 36, dRing);
          pu += (cu - pu) * k; pv += (cv - pv) * k;
        }
      }
    }
    this.pu = pu; this.pv = pv;
  }

  /** scan the obstacles ahead and compute the displacement each one needs from the path at its own s */
  _scanObstacles(s, time) {
    const w = this.w, L = w.L, D = this.D, P = this.P;
    this.oN = 0; this.evasive = 0;
    const n = w.nObs;
    if (!n) return;
    const lo = s - 8, hi = s + 115, base = Math.floor(lo / L) * L;
    const margin = D.margin + 0.9 * P.consistency;
    for (let shift = 0; shift <= 2 && this.oN < MAX_OBS; shift++) {
      const off = base + shift * L;
      if (hi < off || lo > off + L) continue;
      for (let i = lowerBound(w.obsS, n, lo - off); i < n && this.oN < MAX_OBS; i++) {
        const os = off + w.obsS[i];
        if (os > hi) break;
        this._base(os, time, true);
        const ou = w.obsU[i], ov = w.obsV[i];
        let dx = this.pu - ou, dy = this.pv - ov;
        let dist = Math.sqrt(dx * dx + dy * dy);
        const need = w.obsR[i] + CRAFT_R * w.T.obstacleScale + margin;
        let pushU = 0, pushV = 0;
        // rare blunder: the driver misjudges this obstacle and flies into it (expected ~1 / 0.4 / 0.1 extra hits per race on easy / normal / hard)
        const bl = D.blunder * (1.7 - P.consistency) * 16 / Math.max(16, w.nObs);
        if (bl > 0 && hash01(this.seed + 23, i, Math.floor(os / L)) < bl) {
          if (dist < 0.05) { dx = 1; dy = 0; dist = 1; }
          const reach = w.obsR[i] + CRAFT_R * w.T.obstacleScale;
          pushU = ou + (dx / dist) * reach * 0.45 - this.pu; pushV = ov + (dy / dist) * reach * 0.45 - this.pv;
        } else if (dist < need) {
          if (dist < 0.05) { const a = this.ph1 + i; dx = Math.cos(a); dy = Math.sin(a); dist = 0.05; }
          let nx = dx / dist, ny = dy / dist;
          // option A: push away from the obstacle; option B: swing round the other side. Take the one that stays inside the corridor.
          const Rm = w.radAt(os) - 3.0;
          let ax = ou + nx * need, ay = ov + ny * need;
          if (ax * ax + ay * ay > Rm * Rm) {
            const bx = ou - nx * need, by = ov - ny * need;
            if (bx * bx + by * by < ax * ax + ay * ay) { ax = bx; ay = by; }
          }
          pushU = ax - this.pu; pushV = ay - this.pv;
          if (Math.abs(pushU) + Math.abs(pushV) > 0.8) this.evasive = 1;
        }
        const k = this.oN++;
        this.oS[k] = os; this.oPU[k] = pushU; this.oPV[k] = pushV;
        // reaction distance (target-s) before the obstacle; occasionally "late"
        const lateRoll = hash01(this.seed + 11, i, Math.floor(os / L));
        this.oFront[k] = lateRoll < D.late * (1.5 - P.consistency) ? 3 + lateRoll * 60 : 36;
      }
    }
  }

  /** drive: called ~30 times a second. `player` is the human racer for rubber banding (or null). */
  think(dt, player) {
    const w = this.w, r = this.r, T = w.T, D = this.D, P = this.P, L = w.L;
    const time = w.time;
    const s = r.s, sp = r.speed > 24 ? r.speed : 24;
    // ---- pace -----------------------------------------------------------------------------------------------
    if (r.finished) r.pace = T.finishedPace;
    else {
      let rb = 1;
      if (player && !player.finished && this.rubberOn) rb = 1 - D.rubber * Math.tanh((s - player.s) / 140);
      r.pace = this.basePace * (1 + this.formAmp * Math.sin(time * this.formW + this.formPh)) * rb;
    }
    const finished = r.finished;
    // ---- path target at the look-ahead point ---------------------------------------------------------------
    const look = clamp(sp / KP, 12, 44);
    const sQ = s + look;
    this._scanObstacles(s, time);
    this._base(sQ, time, !finished);
    let tu = this.pu, tv = this.pv;
    for (let k = 0; k < this.oN; k++) {
      const front = this.oFront[k], os = this.oS[k];
      const wgt = smoothstep(os - front, os - front * 0.35, sQ) * (1 - smoothstep(os + 3, os + 13, sQ));
      tu += this.oPU[k] * wgt; tv += this.oPV[k] * wgt;
    }
    // ---- rivals ahead: keep a lateral gap ------------------------------------------------------------------
    const R = w.racers;
    const sep = 3.9 - 1.0 * P.aggression;
    for (let j = 0; j < R.length; j++) {
      const o = R[j];
      if (o === r) continue;
      const ds = w.dWrap(s, o.s);
      if (ds < -5 || ds > 30) continue;
      const ou = o.u + o.du * 0.25, ov = o.v + o.dv * 0.25;
      let dx = tu - ou, dy = tv - ov;
      let dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= sep) continue;
      if (dist < 0.3) {                                   // dead ahead: choose a side and stick to it
        if (this.passT <= 0 || this.passSide === 0) { this.passSide = (hash01(this.seed, o.id, Math.floor(time * 0.5)) < 0.5 ? -1 : 1); this.passT = 1.5; }
        dx = this.passSide; dy = 0.25 * this.passSide * (r.v > 0 ? -1 : 1); dist = Math.sqrt(dx * dx + dy * dy);
      }
      const gain = ds < 1.5 ? 0.7 : 1 - smoothstep(12, 30, ds);
      const need = (sep - dist) * gain;
      tu += (dx / dist) * need; tv += (dy / dist) * need;
    }
    if (this.passT > 0) this.passT -= dt;
    // ---- keep off the walls -----------------------------------------------------------------------------------
    const Rl = w.radAt(sQ) - 3.4;
    const tm = Math.sqrt(tu * tu + tv * tv);
    if (tm > Rl) { tu *= Rl / tm; tv *= Rl / tm; }
    // ---- mistakes: now and then the driver over-steers / loses the line for a moment ------------------------
    if (!finished) {
      if (this.lapseT > 0) {
        this.lapseT -= dt;
        const ph = clamp(1 - this.lapseT / this.lapseLen, 0, 1), bump = Math.sin(ph * Math.PI);
        tu += this.lapseU * bump; tv += this.lapseV * bump;
        const Rm = w.radAt(sQ) - 1.2, tm2 = Math.sqrt(tu * tu + tv * tv);
        if (tm2 > Rm) { tu *= Rm / tm2; tv *= Rm / tm2; }
      } else if (w.active) {
        this.lapseCheck += dt;
        if (this.lapseCheck >= 0.5) {
          this.lapseCheck = 0;
          if (this.rng() < 0.5 / (D.lapseEvery * (0.55 + P.consistency))) {
            const a = this.rng() * 6.2832, m = D.lapseSize * (0.6 + 0.8 * this.rng());
            this.lapseU = Math.cos(a) * m; this.lapseV = Math.sin(a) * m * 0.6;
            this.lapseLen = 0.7 + 0.5 * this.rng(); this.lapseT = this.lapseLen;
          }
        }
      }
    }
    this.tu = tu; this.tv = tv;
    // ---- steering: pure pursuit + cancel the cornering drift ---------------------------------------------------
    const maxLat = T.maxLat * (r.boosting ? T.boostLatScale : 1);
    const yaw = w.yawAt(s), pitch = w.pitchAt(s);
    const dU = clamp(T.drift * sp * yaw, -T.driftMax, T.driftMax), dV = clamp(T.driftV * sp * pitch, -T.driftMax, T.driftMax);
    r._inX = clamp((KP * (tu - r.u) + dU) / maxLat, -1, 1);
    r._inY = clamp((KP * (tv - r.v) + dV) / maxLat, -1, 1);
    r._inBrake = false;
    // ---- boost -------------------------------------------------------------------------------------------------
    if (finished) { r._inBoost = false; return; }
    const lapsLeft = w.laps - r.lap - (s / L - Math.floor(s / L));
    const greed = clamp(P.greed + D.greedAdd + (lapsLeft < 1.2 ? 0.25 : 0), 0, 1);
    const eScale = T.boostDrain / 28;                    // thresholds below are written for a 28/s drain
    const onAt = (78 - 58 * greed) * eScale;             // meter level at which this driver starts a boost
    const straightish = Math.abs(yaw) < 0.0165;
    const clear = !this.evasive && straightish && r.stun < 0.2;
    if (this.boostOn) { if (r.boost < 5 * eScale || !clear) this.boostOn = false; }
    else if (clear && r.boost >= onAt) this.boostOn = true;
    r._inBoost = this.boostOn;
  }
}
