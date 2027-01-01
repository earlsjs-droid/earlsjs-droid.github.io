// The camera operator: someone braced in the door of a chase craft, holding a heavy lens on the ship. Pure JS, runs in node. The state is a
// plain object of numbers and arrays, so that flight.js can copy it.
//   Unrest (wander, breath, tremor, reframing) is a function of time alone and the reactions (late follow, buffet, knocks) are oscillators
//   solved exactly over each step, so the same cues give the same footage whatever the step.
const DEG = Math.PI / 180, { sin, cos, exp, sqrt, abs, max, min, floor } = Math;

const hash = (i, k) => { let h = Math.imul(i ^ 0x5bd1e995, 0x27d4eb2d) ^ Math.imul(k + 101, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); return ((h ^ (h >>> 15)) >>> 0) / 2147483648 - 1; };
// Smooth random wandering between -1 and 1 (cubic B-spline through random values, rate of them a second): typically 0.4 off centre.
function drift(t, rate, k) {
  const x = t * rate, i = floor(x), u = x - i, v = 1 - u;
  return (hash(i - 1, k) * v * v * v + hash(i, k) * (3 * u * u * u - 6 * u * u + 4) + hash(i + 1, k) * (3 * v * v * v - 6 * v * v + 4) + hash(i + 2, k) * u * u * u) / 6;
}
// Answer of a damped oscillator t seconds after it is told to move from 0 to 1.
const settle = (t, w, z) => { if (t <= 0) return 0; const d = w * sqrt(1 - z * z); return 1 - exp(-z * w * t) * (cos(d * t) + (z * w / d) * sin(d * t)); };
// Every few seconds the operator notices the framing has slipped and nudges it: the sum of those nudges, each a quick move that settles.
const EVERY = 4.3, nudgeAt = (k) => (k + 0.5 + 0.38 * hash(k, 40)) * EVERY;
function nudges(t, c) {
  const k = floor(t / EVERY); let v = hash(k - 3, c);
  for (let j = k - 2; j <= k + 1; j++) v += (hash(j, c) - hash(j - 1, c)) * settle(t - nudgeAt(j), 8 + 2.5 * hash(j, 41), 0.62);
  return v;
}

function spring(x, v, i, h, w, z, to) {          // exact step of a damped oscillator towards `to`
  const c = z * w, d = w * sqrt(1 - z * z), e = exp(-c * h), C = cos(d * h), S = sin(d * h) / d, p = x[i] - to, q = v[i];
  x[i] = to + e * (p * (C + c * S) + q * S); v[i] = e * (q * (C - c * S) - p * w * w * S);
}

const REACT = 0.13, FOLLOW = { w: 5.4, z: 0.46 };                                     // the follow: how late it starts, how fast and how loosely it catches up
const BUFFET = [29, 25, 20], KNOCK = [17, 15, 12], SHOVE = [8, 9, 7];                  // rad/s: wash of a passing wall, a blow to the hull (pitch, yaw, roll), the body pushed aside (x, y, z)
const LIMIT = [2.6 * DEG, 2.6 * DEG, 3 * DEG];

export const newHand = () => ({ t: 0, n: 0, calm: 1, speed: 0, boost: 0, walls: 0, jolt: 0, shock: 0, rattle: 0,
  turn: [0, 0], late: [0, 0], aim: [0, 0], aimV: [0, 0], buf: [0, 0, 0], bufV: [0, 0, 0], hit: [0, 0, 0], hitV: [0, 0, 0], off: [0, 0, 0], offV: [0, 0, 0] });
export const cloneHand = (s) => { const c = {}; for (const k in s) c[k] = Array.isArray(s[k]) ? s[k].slice() : s[k]; return c; };

// cues: { speed 0..1 (cruise to boost), boost 0..1, brake 0..1, turn [yaw, pitch] -1..1 (right and up are positive), jolt 0..1, enclosed 0..1,
//         pass (1 in the step a gate goes by), calm }
export function stepHand(s, h, cues) {
  const { speed = 0, boost = 0, turn = [0, 0], jolt = 0, enclosed = 0, pass = 0, calm = 0 } = cues, ease = (k, to, tau) => { s[k] = to + (s[k] - to) * exp(-h / tau); };
  const kick = (x, by, w, k) => { for (let i = 0; i < 3; i++) { const r = hash(s.n, k + i); x[i] += by * w[i] * (r + 0.35 * Math.sign(r)); } };
  if (pass) { s.n++; kick(s.bufV, pass * (0.30 + 0.30 * speed) * DEG, BUFFET, 50); kick(s.offV, pass * (0.05 + 0.05 * speed), SHOVE, 60); }
  if (jolt > s.jolt) { s.n++; const by = jolt - s.jolt; kick(s.hitV, by * 2.1 * DEG, KNOCK, 70); kick(s.offV, by * 0.30, SHOVE, 80); }
  s.jolt = jolt; s.shock = max(jolt, s.shock * exp(-h / 0.3)); ease('rattle', s.shock, 0.03);
  for (let i = 0; i < 2; i++) {
    const was = s.late[i], k = exp(-h / REACT), mean = h > 1e-9 ? turn[i] + (was - turn[i]) * (REACT / h) * (1 - k) : was;
    s.turn[i] = turn[i] + (s.turn[i] - turn[i]) * exp(-h / 0.05); s.late[i] = turn[i] + (was - turn[i]) * k; spring(s.aim, s.aimV, i, h, FOLLOW.w, FOLLOW.z, mean);
  }
  for (let i = 0; i < 3; i++) { spring(s.buf, s.bufV, i, h, BUFFET[i], 0.15, 0); spring(s.hit, s.hitV, i, h, KNOCK[i], 0.26, 0); spring(s.off, s.offV, i, h, SHOVE[i], 0.42, 0); }
  ease('speed', speed, 0.3); ease('boost', boost, 0.25); ease('walls', enclosed, 0.35); ease('calm', 1 - 0.85 * min(1, +calm), 0.3); s.t += h;
}

// What the operator's hands add: rot [pitch, yaw, roll], radians about the camera's own x, y and z axes, pos [x, y, z] metres in the camera's
// own frame, zoom multiplies the field of view.
export function handPose(s) {
  const t = s.t, k = s.calm, T = 1 + 1.5 * s.boost + 0.4 * s.speed + 0.8 * s.walls, burst = 0.7 + 0.5 * drift(t, 0.7, 30);
  const breath = 6.28318531 * (t / 3.9 + 0.35 * drift(t, 0.13, 31)), chest = sin(breath) + 0.3 * sin(2 * breath + 0.6);
  const slow = (c) => 0.62 * drift(t, 0.42, c) + 0.38 * drift(t, 1.15, c + 1), shiver = (c) => (0.6 * drift(t, 13, c) + 0.55 * drift(t, 21, c + 1)) * burst;
  const wash = (c) => (0.7 * drift(t, 4.5, c) + 0.5 * drift(t, 9, c + 1)) * s.walls * (0.4 + 0.6 * s.speed), rattle = (c) => drift(t, 24, c) * s.rattle * s.rattle;
  const lag = [s.aim[0] - s.turn[0], s.aim[1] - s.turn[1]];          // behind the turn at first, past it a moment later
  const rot = [
    (0.66 * slow(1) + 0.23 * nudges(t, 42) + 0.045 * chest + 0.050 * T * shiver(3) + 0.20 * wash(5) + 0.55 * rattle(7) + 0.85 * lag[1]) * DEG + s.buf[0] + s.hit[0],
    (0.78 * slow(9) + 0.30 * nudges(t, 43) + 0.050 * T * shiver(11) + 0.20 * wash(13) + 0.55 * rattle(15) - 1.0 * lag[0]) * DEG + s.buf[1] + s.hit[1],
    (1.25 * drift(t, 0.17, 17) + 0.30 * drift(t, 0.8, 18) + 0.035 * T * shiver(19) + 0.18 * wash(21) + 0.4 * rattle(23) + 0.45 * lag[0]) * DEG + s.buf[2] + s.hit[2],
  ].map((v, i) => LIMIT[i] * Math.tanh(v / LIMIT[i]) * k);
  const pos = [0.10 * drift(t, 0.55, 25) + s.off[0], 0.07 * drift(t, 0.5, 26) + 0.012 * chest + s.off[1], 0.10 * drift(t, 0.3, 27) + s.off[2]].map((v) => max(-0.5, min(0.5, v)) * k);
  return { rot, pos, zoom: 1 + (0.008 * nudges(t, 44) + 0.006 * drift(t, 0.35, 28)) * k };
}
