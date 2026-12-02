// camera.js — DEEPWAKE camera rig: spring-arm chase / near / cockpit cameras in TRACK coordinates, plus the pose helpers the
// cinematic director (director.js) shares.
//
//   const rig = createCameraRig({ camera, track, settings });
//   rig.update(dt, racer)            // computes rig.pose (never touches the THREE camera)
//   rig.apply(camera, pose)          // writes a pose (rig.pose, or a blend with the director's) + shake + FOV to the camera
//   rig.snap(racer)                  // teleport / restart: no smoothing lag
//   rig.cycleMode() / rig.setMode(m) // 'chase' | 'near' | 'cockpit'
//   rig.kick(a) / rig.shake(t)       // FOV punch (boost pop) / trauma 0..1 (hit, scrape)
//
// The camera lives inside the corridor at all times (radius clamped to R(s) - margin), so it never meets terrain or flora.
// Everything is allocation-free after creation.
import * as THREE from 'three';
import { TrackFrame } from './track.js';
import { clamp, damp, lerp } from './config.js';

export const CAMERA_MODES = ['chase', 'near', 'cockpit'];

const MODES = {
  //            behind  above  look-ahead  base vFOV  speed pull  lateral follow  lag (1/s)
  chase:   { back: 7.0, height: 2.2, ahead: 24, fov: 68, pull: 2.0, follow: 0.74, lag: 5.2, hide: false },
  near:    { back: 4.8, height: 1.4, ahead: 18, fov: 72, pull: 1.3, follow: 0.88, lag: 7.5, hide: false },
  cockpit: { back: -0.9, height: 0.55, ahead: 34, fov: 82, pull: 0, follow: 1.0, lag: 45, hide: true },
};

const DEG = Math.PI / 180;

export class CamPose {
  constructor() {
    this.pos = new THREE.Vector3(); this.look = new THREE.Vector3(); this.up = new THREE.Vector3(0, 1, 0);
    this.fov = 72; this.roll = 0;
  }
  copy(o) { this.pos.copy(o.pos); this.look.copy(o.look); this.up.copy(o.up); this.fov = o.fov; this.roll = o.roll; return this; }
  /** this = a + (b - a) * t */
  blend(a, b, t) {
    this.pos.lerpVectors(a.pos, b.pos, t); this.look.lerpVectors(a.look, b.look, t);
    this.up.lerpVectors(a.up, b.up, t); if (this.up.lengthSq() < 1e-8) this.up.copy(a.up); this.up.normalize();
    this.fov = a.fov + (b.fov - a.fov) * t; this.roll = a.roll + (b.roll - a.roll) * t;
    return this;
  }
}

const _f = new TrackFrame();

// ---------------------------------------------------------------------------------------------------------------------------
// obstacle avoidance for camera positions: obstacles are spheres in (s,u,v) space; a camera that dodged nothing (it follows the player
// with lateral lag) would otherwise fly through the rock / mine the player just steered around.
// ---------------------------------------------------------------------------------------------------------------------------
let HAZ = null;
const HAZ_REACH = 6;
const _uv = { u: 0, v: 0 };

export function setHazards(course, length) {
  const obs = course && course.obstacles ? course.obstacles.slice().sort((a, b) => a.s - b.s) : [];
  const n = obs.length;
  HAZ = n ? { n, L: length, s: new Float32Array(n), u: new Float32Array(n), v: new Float32Array(n), r: new Float32Array(n) } : null;
  for (let i = 0; i < n; i++) { HAZ.s[i] = obs[i].s; HAZ.u[i] = obs[i].u; HAZ.v[i] = obs[i].v; HAZ.r[i] = obs[i].r || 2; }
}

function scanHazards(xx, margin) {
  const H = HAZ, lo = xx - HAZ_REACH;
  let a = 0, b = H.n;
  while (a < b) { const m = (a + b) >> 1; if (H.s[m] < lo) a = m + 1; else b = m; }
  for (let i = a; i < H.n && H.s[i] <= xx + HAZ_REACH; i++) {
    const ds = H.s[i] - xx, need = H.r[i] + margin;
    if (ds >= need || -ds >= need) continue;
    const du = _uv.u - H.u[i], dv = _uv.v - H.v[i], d2 = du * du + dv * dv, min2 = need * need - ds * ds;
    if (d2 >= min2) continue;
    let d = Math.sqrt(d2), nu = du, nv = dv;
    if (d < 1e-3) { nu = 0; nv = 1; d = 1; }                       // dead centre: go over the top
    const k = Math.sqrt(min2) / d;
    _uv.u = H.u[i] + nu * k; _uv.v = H.v[i] + nv * k;
  }
}

function pushOutOfHazards(s, margin) {
  const L = HAZ.L;
  const x = s - Math.floor(s / L) * L;
  scanHazards(x, margin);
  if (x < HAZ_REACH) scanHazards(x + L, margin);
  else if (x > L - HAZ_REACH) scanHazards(x - L, margin);
}

function clampToCorridor(track, s, margin) {
  const R = Math.max(track.radiusAt(s) - margin, 0.5);
  const rho = Math.sqrt(_uv.u * _uv.u + _uv.v * _uv.v);
  if (rho > R && rho > 1e-6) { const k = R / rho; _uv.u *= k; _uv.v *= k; }
}

/**
 * World position of track coords (s,u,v) with the (u,v) offset clamped inside the corridor (radius - margin).
 * Camera positions (margin >= 0.8) are additionally pushed out of obstacle spheres.
 */
export function corridorPoint(track, s, u, v, margin, out) {
  _uv.u = u; _uv.v = v;
  clampToCorridor(track, s, margin);
  if (HAZ && margin >= 0.8) { pushOutOfHazards(s, 1.4); clampToCorridor(track, s, margin); }
  return track.worldPos(s, _uv.u, _uv.v, out);
}

/** Vertical FOV that keeps the horizontal FOV reasonable: widens for portrait screens, narrows for ultra-wide ones. */
export function fovForAspect(baseV, aspect) {
  let f = baseV;
  if (aspect < 1.55) f += 24 * clamp((1.55 - aspect) / 0.95, 0, 1);
  else if (aspect > 1.8) {
    const hMax = 106 * DEG;
    const hf = 2 * Math.atan(Math.tan(baseV * DEG / 2) * aspect);
    if (hf > hMax) f = 2 * Math.atan(Math.tan(hMax / 2) / aspect) / DEG;
  }
  return f;
}

export function createCameraRig({ camera, track, settings = {} }) {
  const pose = new CamPose();
  let mode = 'chase';
  const S = { camU: 0, camV: 0, back: 7.0, boostK: 0, kick: 0, steer: 0, trauma: 0, t: 0, hScale: 1, init: false };
  const _fwd = new THREE.Vector3(), _right = new THREE.Vector3();
  const sh = { x: 0, y: 0, r: 0 };

  function calm() { return settings.reduceMotion ? 0.25 : 1; }

  function update(dt, r) {
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const P = MODES[mode];
    const aspect = camera.aspect || 1.78;
    const ap = clamp((1.55 - aspect) / 0.95, 0, 1);                 // 0 landscape .. 1 narrow portrait
    const sp01 = clamp(r.speed / 122, 0, 1.15);
    const cm = calm();
    S.t += dt;
    S.boostK = damp(S.boostK, r.boosting ? 1 : 0, r.boosting ? 5.5 : 2.2, dt);
    S.kick = damp(S.kick, 0, 5, dt);
    S.trauma = Math.max(0, S.trauma - dt * 1.6);

    if (!S.init) { S.init = true; snap(r); }

    // arm length: speed pull-back + boost drag-back; portrait screens sit further back and higher so the rings stay in view
    let backT = P.back * (1 + 0.30 * ap) + (P.pull * sp01 + 1.2 * S.boostK) * (cm < 1 ? 0.4 : 1);
    if (P.hide) backT = P.back;
    S.back = damp(S.back, backT, 6, dt);
    S.hScale = damp(S.hScale, 1 + 0.42 * ap, 4, dt);
    S.steer = damp(S.steer, r.steerX || 0, 7, dt);
    // lateral / vertical lag: the craft slides in frame when it steers; the camera follows the corridor position
    S.camU = damp(S.camU, r.u * P.follow, P.lag, dt);
    S.camV = damp(S.camV, r.v * P.follow, P.lag, dt);

    const sCam = r.s - S.back;
    corridorPoint(track, sCam, S.camU, S.camV + P.height * S.hScale, 0.9, pose.pos);
    track.frameAt(sCam, _f);
    pose.up.copy(_f.up);
    const lu = lerp(S.camU, r.u, 0.7), lv = lerp(S.camV, r.v, 0.7) + (P.hide ? 0 : 0.15);
    corridorPoint(track, r.s + P.ahead, lu, lv, 0.4, pose.look);

    const kickFov = (11 * S.boostK + 3 * sp01 + 8 * S.kick) * cm;
    pose.fov = fovForAspect(P.fov, aspect) + kickFov;
    pose.roll = settings.reduceMotion ? 0 : -clamp(S.steer, -1, 1) * (P.hide ? 0.09 : 0.17);
    return pose;
  }

  function snap(r) {
    const P = MODES[mode];
    const aspect = camera.aspect || 1.78;
    const ap = clamp((1.55 - aspect) / 0.95, 0, 1);
    S.camU = r.u * P.follow; S.camV = r.v * P.follow;
    S.back = P.hide ? P.back : P.back * (1 + 0.30 * ap);
    S.hScale = 1 + 0.42 * ap;
    S.boostK = 0; S.kick = 0; S.steer = 0; S.trauma = 0;
    S.init = true;
  }

  /** Writes the (possibly blended) pose to the THREE camera, adding trauma shake and the FOV. */
  function apply(cam, p) {
    cam.position.copy(p.pos);
    let roll = p.roll;
    if (S.trauma > 0.002 && !settings.reduceMotion) {
      const a = S.trauma * S.trauma, t = S.t;
      sh.x = (Math.sin(t * 61.3) + Math.sin(t * 37.9 + 1.7) * 0.7) * 0.5 * a * 0.20;
      sh.y = (Math.sin(t * 53.1 + 0.6) + Math.sin(t * 29.3 + 2.9) * 0.7) * 0.5 * a * 0.16;
      sh.r = (Math.sin(t * 47.7 + 2.2)) * a * 0.022;
      _fwd.subVectors(p.look, p.pos).normalize();
      _right.crossVectors(_fwd, p.up).normalize();
      cam.position.addScaledVector(_right, sh.x).addScaledVector(p.up, sh.y);
      roll += sh.r;
    }
    cam.up.copy(p.up);
    cam.lookAt(p.look);
    if (roll) cam.rotateZ(roll);
    if (Math.abs(cam.fov - p.fov) > 0.02) { cam.fov = p.fov; cam.updateProjectionMatrix(); }
  }

  const rig = {
    pose, update, snap, apply,
    get mode() { return mode; },
    get hidesCraft() { return MODES[mode].hide; },
    setMode(m) { if (MODES[m] && m !== mode) { mode = m; S.back = MODES[m].hide ? MODES[m].back : S.back; } return mode; },
    cycleMode() { mode = CAMERA_MODES[(CAMERA_MODES.indexOf(mode) + 1) % CAMERA_MODES.length]; return mode; },
    kick(a = 0.5) { S.kick = Math.min(1, S.kick + a); },
    shake(a = 0.3) { S.trauma = Math.min(1, S.trauma + a); },
    get trauma() { return S.trauma; },
    /** tuning hook: patch the parameters of a mode at runtime, e.g. rig.tune('chase', { back: 7, fov: 66 }) */
    tune(m, patch) { if (MODES[m]) Object.assign(MODES[m], patch); return MODES[m]; },
  };
  return rig;
}
