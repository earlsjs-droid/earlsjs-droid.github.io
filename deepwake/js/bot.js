// bot.js — a small line-following autopilot for the human racer (?bot=1 and automated tests).
// Pure pursuit on the course racing line, aims at rings, steers around obstacles, boosts on straights. Loaded lazily.
//   const bot = createBot(race);  const input = bot.step(dt);   // -> reused { x, y, boost, brake }
import { clamp } from './config.js';

function lowerBound(a, n, x) { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }

export function createBot(race, opts = {}) {
  const w = race.world, r = race.racers[0], T = w.T, L = w.L, course = race.course;
  const P = Object.assign({ look: 0.30, ringAim: 1, pearlHunt: 0.45, avoid: 70, margin: 1.5, KP: 3.0, boostOn: 0.7, boostOff: 0.14, boostCurv: 0.015 }, opts);
  const ln = { u: 0, v: 0 };
  const out = { x: 0, y: 0, boost: false, brake: false };
  let boostOn = false;

  function step(dt) {
    const s = r.s, sp = Math.max(r.speed, 24);
    const sQ = s + Math.max(10, sp * P.look);
    course.lineAt(sQ, ln);
    let tu = ln.u, tv = ln.v;
    // aim at the next ring
    if (w.nRings) {
      const lap = Math.floor(sQ / L), x = sQ - lap * L;
      const i = lowerBound(w.ringS, w.nRings, x);
      const k = i < w.nRings ? i : 0, rs = w.ringS[k] + (i < w.nRings ? lap * L : (lap + 1) * L);
      const d = rs - s;
      if (d > 4 && d < 60) {
        const wgt = P.ringAim * (1 - Math.min(1, (d - 4) / 56));
        tu += (w.ringU[k] - tu) * wgt; tv += (w.ringV[k] - tv) * wgt;
      }
    }
    // pearl hunting
    if (P.pearlHunt > 0 && w.nPearls && r._pearlStamp) {
      const lap = Math.floor(s / L), x = s - lap * L;
      let best = -1, bd = 1e9;
      for (let i = lowerBound(w.pearlS, w.nPearls, x + 8); i < w.nPearls && w.pearlS[i] < x + 26; i++) {
        if (r._pearlStamp[i] === lap) continue;
        const du = w.pearlU[i] - tu, dv = w.pearlV[i] - tv, d = Math.hypot(du, dv);
        if (d < 5 && d < bd) { bd = d; best = i; }
      }
      if (best >= 0) { tu += (w.pearlU[best] - tu) * P.pearlHunt; tv += (w.pearlV[best] - tv) * P.pearlHunt; }
    }
    // obstacle avoidance
    let evasive = false;
    {
      const lap = Math.floor(s / L), x = s - lap * L;
      for (let shift = 0; shift < 2; shift++) {
        for (let i = lowerBound(w.obsS, w.nObs, x - 6 - shift * L); i < w.nObs; i++) {
          const os = w.obsS[i] + shift * L; const d = os - x; if (d > P.avoid) break; if (d < -6) continue;
          let dx = tu - w.obsU[i], dy = tv - w.obsV[i]; let dist = Math.hypot(dx, dy);
          const need = w.obsR[i] + 1.2 + P.margin;
          if (dist < need) {
            if (dist < 0.05) { dx = 1; dy = 0; dist = 1; }
            const wgt = d > 0 ? 1 - Math.max(0, (d - 25) / (P.avoid - 25)) : Math.max(0, 1 + d / 6);
            tu += (dx / dist) * (need - dist) * wgt; tv += (dy / dist) * (need - dist) * wgt; evasive = true;
          }
        }
      }
    }
    const Rl = w.radAt(sQ) - 3.4, tm = Math.hypot(tu, tv); if (tm > Rl) { tu *= Rl / tm; tv *= Rl / tm; }
    const maxLat = T.maxLat * (r.boosting ? T.boostLatScale : 1);
    const yaw = w.yawAt(s), pitch = w.pitchAt(s);
    const dU = clamp(T.drift * sp * yaw, -T.driftMax, T.driftMax), dV = clamp(T.driftV * sp * pitch, -T.driftMax, T.driftMax);
    out.x = clamp((P.KP * (tu - r.u) + dU) / maxLat, -1, 1);
    out.y = clamp((P.KP * (tv - r.v) + dV) / maxLat, -1, 1);
    const clear = !evasive && Math.abs(yaw) < P.boostCurv && r.stun < 0.1;
    if (boostOn) { if (r.boost < P.boostOff * T.boostDrain || !clear) boostOn = false; }
    else if (clear && r.boost >= P.boostOn * T.boostDrain) boostOn = true;
    out.boost = boostOn; out.brake = false;
    return out;
  }
  return { step, input: out };
}
