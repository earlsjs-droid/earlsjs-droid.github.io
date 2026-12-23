// race.js — DEEPWAKE race simulation (SPEC 4.8 + addendum). Pure logic; THREE is only used for Vector3/Quaternion in writePose.
//
//   const race = createRace({ track, course, trackDef, difficulty: 'normal', laps: 3, seed: 1, playerSlot: 4, demo: false, onEvent });
//   race.start();                                    // 3-2-1-GO
//   race.update(dt, { x, y, boost, brake });         // any dt in [0, 0.1]; internally split into steps <= 1/120 s
//   race.writePose(race.racers[i], pos, quat);       // world transform of a craft
//
// Module layout:  race_physics.js (World/Racer/stepWorld: dynamics, pickups, laps, collisions, ranks)
//                 race_ai.js      (Driver: rival AI + RIVALS personalities + AI_LEVELS difficulty table)
//                 race.js         (this file: state machine, countdown, events, results, pose, minimap)
//
// Extra events beyond SPEC: 'ringMiss' {racer, ring}, 'restart' {}.  Event payload extras: ring/pearl/obstacle events also carry
// ringId/pearlId/obstacleId; 'ring' has streak; 'bump' has strength; 'lap' has finalNext (true when the NEXT lap is the last).
import * as THREE from 'three';
import { TrackFrame } from './track.js';
import { GAME, clamp, hashString } from './config.js';
import { World, Racer, stepWorld, idleRacer, initRanks, TUNING } from './race_physics.js';
import { Driver, RIVALS, DEMO_PLAYER, AI_LEVELS } from './race_ai.js';

export { TUNING, RIVALS, AI_LEVELS };

const STEP = 1 / 120;        // maximum internal step (s)
const THINK = 1 / 30;        // AI decision period (s)

export function createRace(opts) {
  const { track, course, trackDef } = opts;
  const difficulty = AI_LEVELS[opts.difficulty] ? opts.difficulty : 'normal';
  const laps = Math.max(1, (opts.laps | 0) || GAME.laps || 3);
  const seed = ((opts.seed === undefined ? 1 : opts.seed) | 0) || 1;
  const demo = !!opts.demo;
  const slotCount = course.grid.length;
  const playerSlot = clamp(opts.playerSlot === undefined || opts.playerSlot === null ? 4 : opts.playerSlot | 0, 0, slotCount - 1);
  const level = Object.assign({}, AI_LEVELS[difficulty], opts.aiLevel || {});

  const w = new World(track, course, { laps, tuning: opts.tuning, demo, onEvent: opts.onEvent });
  const L = w.L;
  const racers = w.racers;

  // ---- racers: [0] = human (or demo "you"), [1..5] = rivals ---------------------------------------------------------
  const personas = [DEMO_PLAYER, ...RIVALS];
  const slotsFor = [];                                   // racer index -> grid slot
  { slotsFor[0] = playerSlot; let k = 0; for (let i = 1; i < 6; i++) { if (k === playerSlot) k++; slotsFor[i] = k++; } }
  for (let i = 0; i < 6; i++) {
    const r = new Racer(i), p = personas[i];
    r.name = p.name; r.color = p.color; r.accent = p.accent; r.variant = p.variant; r.isPlayer = i === 0;
    r.ai = i > 0 || demo;
    racers.push(r);
  }
  const drivers = new Array(6).fill(null);
  const thinkT = new Float64Array(6);

  const race = {
    track, course, trackDef: trackDef || track.def, world: w, difficulty, laps, seed, demo,
    racers, drivers,
    state: 'grid', time: 0, countdown: 0,
    onEvent: opts.onEvent || null,
  };

  let idleClock = 0, cdN = 0;

  function resetAll() {
    w.time = 0; w.finishCount = 0; w.endFlag = 0; w.leaderFinished = false; w.active = false; w._overtakeT = 9;
    w._order.fill(0); w._aheadOfP.fill(0);
    for (let i = 0; i < 6; i++) {
      const r = racers[i];
      r.ai = i > 0 || demo;
      r._phase = ((hashString('ph' + seed + ':' + i) % 6283) / 1000);
      w.resetRacer(r, slotsFor[i]);
      idleRacer(w, r, 0);
      drivers[i] = new Driver(w, r, personas[i], level, seed);
      thinkT[i] = (i / 6) * THINK;
    }
    initRanks(w);
    race.state = 'grid'; race.time = 0; race.countdown = 0; cdN = 0; idleClock = 0;
  }
  resetAll();

  // ---- state machine --------------------------------------------------------------------------------------------------
  race.start = function start() {
    if (race.state !== 'grid') return;
    race.state = 'countdown';
    race.countdown = w.T.countdownSeconds;
    cdN = Math.ceil(race.countdown);
    w.emit({ type: 'countdown', n: cdN });
  };

  race.restart = function restart() {
    resetAll();
    w.emit({ type: 'restart' });
  };

  function go() {
    race.state = 'racing'; race.countdown = 0; race.time = 0; w.time = 0; w.active = true;
    for (let i = 0; i < 6; i++) { const r = racers[i]; r.speed = 0; thinkT[i] = THINK; }   // everyone thinks on the first step
    w.emit({ type: 'go' });
  }

  function applyInput(input) {
    const p = racers[0];
    if (p.ai || demo) return;
    const ix = input && Number.isFinite(+input.x) ? +input.x : 0, iy = input && Number.isFinite(+input.y) ? +input.y : 0;
    p._inX = clamp(ix, -1, 1); p._inY = clamp(iy, -1, 1);
    p._inBoost = !!(input && input.boost); p._inBrake = !!(input && input.brake);
  }

  function substep(h) {
    const st = race.state;
    if (st === 'grid' || st === 'countdown') {
      idleClock += h;
      for (let i = 0; i < 6; i++) idleRacer(w, racers[i], idleClock);
      if (st === 'countdown') {
        race.countdown -= h;
        if (race.countdown <= 0) go();
        else { const n = Math.ceil(race.countdown); if (n < cdN) { cdN = n; w.emit({ type: 'countdown', n }); } }
      }
      return;
    }
    // racing / finished: AI decisions at 30 Hz, then the physics step
    const player = demo ? null : racers[0];
    for (let i = 0; i < 6; i++) {
      const r = racers[i];
      if (!(r.ai || r.finished)) continue;
      thinkT[i] += h;
      if (thinkT[i] >= THINK) { thinkT[i] -= THINK; if (thinkT[i] > THINK) thinkT[i] = 0; drivers[i].think(THINK, player); }
    }
    stepWorld(w, h);
    race.time = w.time;
    if (w.endFlag) {
      const f = w.endFlag; w.endFlag = 0;
      if (f === 1) {
        racers[0].ai = true;                                  // autopilot takes the finished craft round
        race.state = 'finished';
        w.emit({ type: 'raceEnd', results: race.results() });
      } else if (f === 2) {                                   // attract mode: loop
        race.restart(); race.start();
      }
    }
  }

  race.update = function update(dt, input) {
    if (!(dt > 0)) return;
    if (dt > 0.1) dt = 0.1;
    applyInput(input);
    const n = Math.max(1, Math.ceil(dt / STEP - 1e-6)), h = dt / n;
    for (let i = 0; i < n; i++) substep(h);
  };

  // ---- results ------------------------------------------------------------------------------------------------------
  const resultRows = [];
  race.results = function results() {
    const rows = resultRows; rows.length = 0;
    const order = racers.slice().sort((a, b) => a.position - b.position);
    const total = laps * L;
    let prev = 0;
    for (const r of order) {
      let time = null, estimated = false;
      if (r.finished) time = r.finishTime;
      else if (r.s > -1e8) {
        const pace = r.avgSpeed > 30 ? r.avgSpeed : (r.speed > 30 ? r.speed : w.T.cruise * (r.pace || 1) * 0.9);
        time = Math.max(w.time, 0) + Math.max(0, total - r.s) / Math.max(30, pace);
        estimated = true;
      }
      if (time !== null) { if (time <= prev) time = prev + 0.02; prev = time; }
      rows.push({
        name: r.name, isPlayer: r.isPlayer, position: r.position, time, bestLap: r.bestLap,
        dnf: !r.finished && r.isPlayer && !demo, estimated, color: r.color, accent: r.accent, variant: r.variant, racerId: r.id,
      });
    }
    // human player who has not finished: no time
    for (const row of rows) if (row.dnf) { row.time = null; }
    return rows.slice();
  };

  // ---- convenience: HUD progress -----------------------------------------------------------------------------------
  const pp = { lap: 0, lapNumber: 1, laps, position: 1, s: 0, lapT: 0, lapTime: 0, bestLap: null, finished: false, gapAhead: null, gapBehind: null, speed: 0 };
  Object.defineProperty(race, 'playerProgress', {
    get() {
      const p = racers[0];
      pp.lap = p.lap; pp.lapNumber = Math.min(laps, p.lap + 1); pp.position = p.position; pp.s = p.s;
      pp.lapT = p.finished ? 1 : clamp((p.s - p.lap * L) / L, 0, 1);
      pp.lapTime = p.finished ? (p.lastLapTime || 0) : p.lapTime; pp.bestLap = p.bestLap; pp.finished = p.finished; pp.speed = p.speed;
      pp.gapAhead = null; pp.gapBehind = null;
      if (!p.finished) {
        const spd = Math.max(30, p.speed);
        for (let i = 1; i < 6; i++) {
          const o = racers[i];
          if (o.position === p.position - 1 && !o.finished) pp.gapAhead = Math.max(0, (o.s - p.s) / spd);
          else if (o.position === p.position + 1 && !o.finished) pp.gapBehind = Math.max(0, (p.s - o.s) / Math.max(30, o.speed));
        }
      }
      return pp;
    },
  });

  // ---- pose / minimap ---------------------------------------------------------------------------------------------------
  const f0 = new TrackFrame(), f1 = new TrackFrame();
  const mX = new THREE.Vector3(), mY = new THREE.Vector3(), mZ = new THREE.Vector3(), mM = new THREE.Matrix4();
  race.writePose = function writePose(r, outPos, outQuat) {
    track.frameAt(r.s, f0);
    outPos.set(
      f0.pos.x + f0.right.x * r.u + f0.up.x * r.v,
      f0.pos.y + f0.right.y * r.u + f0.up.y * r.v,
      f0.pos.z + f0.right.z * r.u + f0.up.z * r.v);
    track.frameAt(r.s + 4, f1);                                   // look a little ahead so the nose leads into bends
    const sp = r.speed > 30 ? r.speed : 30;
    const lu = r.du / sp * 0.85 + r.steerX * 0.10, lv = r.dv / sp * 0.85 + r.steerY * 0.09;
    let fx = f1.tangent.x + f1.right.x * lu + f1.up.x * lv;
    let fy = f1.tangent.y + f1.right.y * lu + f1.up.y * lv;
    let fz = f1.tangent.z + f1.right.z * lu + f1.up.z * lv;
    let fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (!(fl > 1e-6)) { fx = f0.tangent.x; fy = f0.tangent.y; fz = f0.tangent.z; fl = 1; }
    fx /= fl; fy /= fl; fz /= fl;
    // reference right/up perpendicular to the nose
    let rx = fy * f1.up.z - fz * f1.up.y, ry = fz * f1.up.x - fx * f1.up.z, rz = fx * f1.up.y - fy * f1.up.x;   // fwd x up
    let rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (!(rl > 1e-6)) { rx = f0.right.x; ry = f0.right.y; rz = f0.right.z; rl = 1; }
    rx /= rl; ry /= rl; rz /= rl;
    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;                               // right x fwd
    // roll: right wing down when steering right, lean into bends, wobble when stunned
    const yaw = w.yawAt(r.s);
    let phi = r.steerX * 0.5 + clamp(yaw * sp * 0.5, -0.3, 0.3);
    if (r.stun > 0) phi += Math.sin(w.time * 38 + r.id) * 0.38 * r.stun;
    if (!(phi === phi)) phi = 0;
    const c = Math.cos(phi), sn = Math.sin(phi);
    mX.set(rx * c - ux * sn, ry * c - uy * sn, rz * c - uz * sn);
    mY.set(ux * c + rx * sn, uy * c + ry * sn, uz * c + rz * sn);
    mZ.set(-fx, -fy, -fz);
    mM.makeBasis(mX, mY, mZ);
    outQuat.setFromRotationMatrix(mM);
    return outQuat;
  };

  race.snapshotMinimap = function snapshotMinimap(out) {
    const n = racers.length;
    for (let k = 0; k < n; k++) {
      const r = racers[k === n - 1 ? 0 : k + 1];                  // player last, so it is drawn on top
      let d = out[k];
      if (!d) d = out[k] = { x: 0, z: 0, isPlayer: false, color: '#ffffff' };
      track.frameAt(r.s, f0);
      d.x = f0.pos.x + f0.right.x * r.u + f0.up.x * r.v;
      d.z = f0.pos.z + f0.right.z * r.u + f0.up.z * r.v;
      d.isPlayer = r.isPlayer; d.color = r.color;
    }
    out.length = n;
    return out;
  };

  /** teleport a racer (tests / tools): sets s,u,v and re-syncs ring + lap pointers */
  race.placeRacer = function placeRacer(r, s, u = 0, v = 0) { r.s = s; r.u = u; r.v = v; w.syncPointers(r); return r; };

  /** world position of a racer (Vector3 out) */
  race.worldPos = function worldPos(r, out) { return track.worldPos(r.s, r.u, r.v, out); };

  return race;
}
