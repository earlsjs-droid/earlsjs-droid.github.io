// director.js — DEEPWAKE cinematic cameras.
//   attract : slow "title-screen reel" over the AI demo race: side-track, pass-by, low front three-quarter, over-the-wing, crane, high chase
//   grid    : orbit from the front three-quarter around the player's craft that settles into the chase rig before GO
//   finish  : orbiting / trailing shot of the player's craft after the line
//   results : slow cycling shots of the player's craft behind the results screen
// Every shot is expressed in TRACK coordinates relative to a racer and clamped inside the corridor, so it never meets terrain.
// director.update() returns the blend weight (0..1) of the director pose over the chase rig pose.
import * as THREE from 'three';
import { TrackFrame } from './track.js';
import { CamPose, corridorPoint } from './camera.js';
import { clamp, lerp, smoothstep, mulberry32, damp } from './config.js';

const ATTRACT_SHOTS = ['side', 'frontLow', 'crane', 'wing', 'pass', 'highChase', 'side', 'frontLow', 'highChase', 'wing'];
const RESULT_SHOTS = ['frontLow', 'side', 'highChase', 'wing', 'crane'];
const ease = (t) => t * t * (3 - 2 * t);

export function createDirector({ track, settings = {}, seed = 7 }) {
  const rng = mulberry32(seed);
  const pose = new CamPose();
  const _f = new TrackFrame();
  const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _look = new THREE.Vector3();
  const sorted = [];

  const D = {
    mode: 'off', t: 0, dur: 3.6, shot: null, shotIdx: 0, lastTarget: -1, pending: 0,
    onCut: null, target: null,
  };
  const shot = { kind: 'side', t: 0, dur: 7, side: 1, target: 0, sC: 0, uC: 0, vC: 0, phase: 0, fov: 60, lookInit: false };
  D.shot = shot;

  function placeUp(s) { track.frameAt(s, _f); pose.up.copy(_f.up); }

  function pickTarget(racers, player, k) {
    if (D.mode === 'results' || D.mode === 'finish') return player.id;
    sorted.length = 0;
    for (let i = 0; i < racers.length; i++) sorted.push(racers[i]);
    sorted.sort((a, b) => a.position - b.position);
    let idx = k % 3 === 0 ? 0 : Math.floor(rng() * sorted.length);
    if (sorted[idx].id === D.lastTarget) idx = (idx + 1) % sorted.length;
    return sorted[idx].id;
  }

  function startShot(kind, racers, player) {
    shot.kind = kind; shot.t = 0; shot.lookInit = false;
    shot.dur = kind === 'pass' ? 4.2 : D.mode === 'results' ? 5.6 : 6 + rng() * 3;
    shot.target = pickTarget(racers, player, D.shotIdx);
    D.lastTarget = shot.target;
    const T = racers[shot.target];
    shot.side = Math.abs(T.u) > 0.8 ? (T.u > 0 ? -1 : 1) : (rng() < 0.5 ? -1 : 1);
    shot.phase = rng() * 6.28;
    if (kind === 'pass') {                      // static camera ahead of the target, low in the corridor, it rushes past
      shot.sC = T.s + 118;
      const R = track.radiusAt(shot.sC);
      shot.uC = shot.side * R * 0.62; shot.vC = -R * 0.42;
    }
  }

  function nextShot(racers, player) {
    D.shotIdx++;
    const list = D.mode === 'results' ? RESULT_SHOTS : ATTRACT_SHOTS;
    startShot(list[D.shotIdx % list.length], racers, player);
  }

  /** begin a director mode. 'grid' takes opts.duration (seconds until the rig takes over). */
  function start(mode, racers, player, opts = {}) {
    D.mode = mode; D.t = 0; D.pending = 0;
    if (mode === 'grid') { D.dur = opts.duration || 3.6; shot.target = player.id; shot.side = (rng() < 0.5 ? -1 : 1); }
    else if (mode === 'finish') { D.dur = 99; shot.target = player.id; shot.side = Math.abs(player.u) > 1 ? (player.u > 0 ? -1 : 1) : (rng() < 0.5 ? -1 : 1); shot.t = 0; }
    else if (mode === 'attract' || mode === 'results') { D.shotIdx = (rng() * 6) | 0; if (mode === 'results') D.shotIdx = 0; D.lastTarget = -1; startShot((mode === 'results' ? RESULT_SHOTS : ATTRACT_SHOTS)[D.shotIdx % (mode === 'results' ? RESULT_SHOTS : ATTRACT_SHOTS).length], racers, player); }
  }

  function stop() { D.mode = 'off'; }

  // ---------------------------------------------------------------------------------------------------- shots
  function writeShot(kind, T, k, R0) {
    const side = shot.side;
    let s, u, v, ls, lu, lv, fov = 60, roll = 0;
    switch (kind) {
      case 'side': {
        s = T.s + lerp(-6, 7, ease(k)); u = T.u + side * 9.5; v = T.v + 0.7 + 0.9 * Math.sin(k * 2.1 + shot.phase);
        ls = T.s + 1.5; lu = T.u; lv = T.v + 0.15; fov = 50 + 7 * k; break;
      }
      case 'frontLow': {
        s = T.s + lerp(19, 10.5, ease(k)); u = T.u + 3.4 * Math.sin(k * 1.5 + shot.phase); v = T.v - 2.3 + 1.4 * k;
        ls = T.s; lu = T.u; lv = T.v + 0.5; fov = 63; break;
      }
      case 'wing': {
        s = T.s - 1.2 + 1.0 * k; u = T.u + side * 3.0; v = T.v + 1.2;
        ls = T.s + 36; lu = T.u + side * 0.5; lv = T.v + 0.1; fov = 80; roll = -T.steerX * 0.14; break;
      }
      case 'highChase': {
        s = T.s - lerp(19, 15, ease(k)); u = T.u * 0.45; v = T.v + lerp(6.5, 9, ease(k));
        ls = T.s + 7; lu = T.u; lv = T.v; fov = 67; break;
      }
      case 'crane': {
        s = T.s - lerp(36, 22, ease(k)); const R = track.radiusAt(s);
        u = side * R * 0.42; v = R * lerp(0.08, 0.6, ease(k));
        ls = T.s + 8; lu = T.u * 0.8; lv = T.v; fov = 58 - 3 * k; break;
      }
      default: break;
    }
    corridorPoint(track, s, u, v, 1.3, pose.pos);
    corridorPoint(track, ls, lu, lv, 0.3, _look);
    placeUp(s);
    pose.fov = fov; pose.roll = settings.reduceMotion ? 0 : roll;
    return _look;
  }

  function writePass(T, k) {
    corridorPoint(track, shot.sC, shot.uC, shot.vC, 1.2, pose.pos);
    corridorPoint(track, T.s + 3, T.u, T.v + 0.2, 0.3, _w);
    if (!shot.lookInit) { _look.copy(_w); shot.lookInit = true; }
    return _w;
  }

  // ---------------------------------------------------------------------------------------------------- update
  /** @returns blend weight of the director pose over `rigPose` (0 = chase rig) */
  function update(dt, racers, player, rigPose, aspect) {
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    if (D.mode === 'off') return 0;
    D.t += dt;

    if (D.mode === 'grid') {
      const p = clamp(D.t / D.dur, 0, 1);
      const T = player;
      // orbit: a = 0 is exactly behind the craft (the chase-rig position), a > 0 swings round towards the front
      const a = (1 - ease(Math.pow(p, 0.85))) * 2.35;
      const r = lerp(6.2, 8.6, ease(p)) * (1 + 0.28 * clamp((1.55 - aspect) / 0.95, 0, 1));
      const h = lerp(1.0, 2.4, ease(p)) * (1 + 0.3 * clamp((1.55 - aspect) / 0.95, 0, 1));
      const s = T.s - r * Math.cos(a), u = T.u + shot.side * r * Math.sin(a);
      corridorPoint(track, s, u, T.v + h, 1.2, pose.pos);
      corridorPoint(track, T.s + 1.8, T.u, T.v + 0.15, 0.3, _look);
      pose.look.lerpVectors(_look, rigPose.look, smoothstep(0.5, 0.95, p));
      placeUp(s);
      pose.fov = lerp(54, rigPose.fov, ease(p));
      pose.roll = 0;
      return 1 - smoothstep(0.72, 1.0, p);
    }

    const T = racers[shot.target] || player;

    if (D.mode === 'finish') {
      shot.t += dt;
      const p = clamp(shot.t / 3.6, 0, 1);
      const a = lerp(0.3, 2.85, ease(p));
      const s = T.s + (-Math.cos(a) * 11.5 + 4.5), u = T.u + shot.side * Math.sin(a) * 9.5, v = T.v + 1.3 + 1.8 * Math.sin(a * 0.6);
      corridorPoint(track, s, u, v, 1.2, pose.pos);
      corridorPoint(track, T.s + 3, T.u, T.v + 0.2, 0.3, pose.look);
      placeUp(s);
      pose.fov = 56 + 9 * Math.sin(a); pose.roll = 0;
      return 1;
    }

    // attract / results: cycling shots with soft cuts
    shot.t += dt;
    if (D.pending > 0) {
      D.pending -= dt;
      if (D.pending <= 0) { D.pending = 0; nextShot(racers, player); }
    } else if (shot.t >= shot.dur) {
      D.pending = 0.07;
      if (D.onCut) D.onCut();
    }
    const kk = clamp(shot.t / shot.dur, 0, 1);
    const TT = racers[shot.target] || player;
    if (shot.kind === 'pass') {
      const tgt = writePass(TT, kk);
      _look.x = damp(_look.x, tgt.x, 9, dt); _look.y = damp(_look.y, tgt.y, 9, dt); _look.z = damp(_look.z, tgt.z, 9, dt);
      pose.look.copy(_look); placeUp(shot.sC); pose.fov = 56 - 8 * Math.sin(kk * 3.1); pose.roll = 0;
    } else {
      pose.look.copy(writeShot(shot.kind, TT, kk));
    }
    return 1;
  }

  return {
    pose, update, start, stop,
    get mode() { return D.mode; },
    get shotKind() { return shot.kind; },
    get time() { return D.t; },
    get duration() { return D.dur; },
    set onCut(fn) { D.onCut = fn; },
    forceNextShot(racers, player) { nextShot(racers, player); },
  };
}
