// The racer's mechanics: turns what the flight asks for into the position of every hinge, ram and sliding part.
// No rendering here, so it also runs in node. Ship axes: +X right, +Y up, -Z nose, metres, every part modelled stowed.
import { Matrix4, Quaternion, Vector3, MathUtils } from 'three';
import { AT } from './ship_parts.js';

const { clamp, smoothstep } = MathUtils, V = (a) => new Vector3(...a), X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0);
const SIDED = ['noz', 'mid', 'skirt', 'ga0b', 'ga0r', 'ga1b', 'ga1r', 'fin', 'flap', 'jkb', 'jkr', 'rad', 'leaf', 'rrb', 'rrr', 'lat', 'rdu', 'rdl', 'rarm', 'rbel', 'hl'];
const SINGLE = ['covR', 'covL', 'mast', 'az', 'el', 'wly', 'wl', 'rotor', 'head', 'shake0', 'shake1'];
export const NODES = ['body', ...SIDED.map((n) => n + 'R'), ...SIDED.map((n) => n + 'L'), ...SINGLE];
// Soft parts hang between two nodes.
export const BLENDS = { flexR: ['body', 'nozR'], flexL: ['body', 'nozL'], rhoseR: ['body', 'rarmR'], rhoseL: ['body', 'rarmL'], cable0: ['body', 'shake0'], cable1: ['body', 'shake1'] };

// Travel of each joint, radians or metres.
export const LIMIT = { gimbal: 0.15, fin: 0.30, flap: 0.32, door: 2.36, leaf: 3.05, retroUpper: 1.92, retroLower: 2.42, arm: 1.38, cover: 1.95 };

// A position servo: pulls towards its target like a damped spring, but no faster than its motor allows.
class Servo {
  constructor(x, rate, freq, damp = 0.72) { this.x = x; this.v = 0; this.rate = rate; this.w = freq; this.z = damp; }
  step(h, to) { this.v = clamp(this.v + h * (this.w * this.w * (to - this.x) - 2 * this.z * this.w * this.v), -this.rate, this.rate); this.x += this.v * h; return this.x; }
  set(x) { this.x = x; this.v = 0; }
}
const ramp = (p, a, b) => smoothstep(p, a, b), toward = (x, to, d) => (x < to ? Math.min(to, x + d) : Math.max(to, x - d));

export function createRig() {
  const at = Object.fromEntries(Object.entries(AT).map(([k, v]) => [k, typeof v === 'number' ? v : Array.isArray(v[0]) ? v.map(V) : V(v)]));
  const index = Object.fromEntries(NODES.map((n, i) => [n, i])), data = new Float32Array(16 * NODES.length), mat = NODES.map(() => new Matrix4());
  const q = new Quaternion(), q2 = new Quaternion(), a = new Vector3(), b = new Vector3(), c = new Vector3(), T = new Matrix4();
  const turnArm = new Quaternion().setFromUnitVectors(at.rdir[0], at.rdir[1]), ID = new Quaternion();

  // m = move to `to`, turned by r about the rest position p
  const place = (m, p, r, to = p) => m.makeRotationFromQuaternion(r).setPosition(c.copy(p).negate().applyQuaternion(r).add(to));
  const hinge = (m, [p, axis], angle) => place(m, p, q.setFromAxisAngle(axis, angle));
  // Barrel and rod of a ram, each turned to face the other end.
  function ram(barrel, rod, [p, r], end) { a.copy(r).sub(p).normalize(); b.copy(r).applyMatrix4(end); q.setFromUnitVectors(a, c.copy(b).sub(p).normalize()); place(barrel, p, q); place(rod, r, q, b); }

  const side = (late) => ({
    gp: new Servo(0, 0.75, 15, 0.62), gy: new Servo(0, 0.75, 15, 0.62), skirt: new Servo(0, 0.95, 7, 0.78), fin: new Servo(0, 2.1, 12, 0.58), flap: new Servo(0, 1.9, 14, 0.62),
    late, hold: 0, fold: 0, door: new Servo(0, 2.3, 8, 0.60), leaf: new Servo(0, 2.9, 7.5, 0.62), latch: new Servo(0, 6, 22),
    upper: new Servo(0, 9, 26, 0.45), lower: new Servo(0, 9, 24, 0.45), arm: new Servo(0, 5.2, 17, 0.55), hy: new Servo(0, 0.9, 9), hp: new Servo(0, 0.9, 9), retro: 0,
  });
  const S = { R: side(0), L: side(0.45) }, dish = { p: 0, cover: new Servo(0, 3.2, 10, 0.6), lift: new Servo(0, 1.3, 9, 0.7), az: new Servo(0, 1.9, 8, 0.75), el: new Servo(Math.PI / 2, 1.5, 8, 0.75) };
  const lamp = { y: new Servo(0, 1.6, 9), p: new Servo(0, 1.6, 9) }, head = { y: new Servo(0, 4.2, 10, 0.85), p: new Servo(0, 3, 10, 0.85), r: new Servo(0, 1.5, 6, 0.8) };
  const st = { bell: 0, skirt: 0, radiator: 0, retroHeat: 0, main: 0, small: 0, retro: 0, lights: 0, boost: 0, spin: 0, time: 0 };
  let want = false, primed = false;

  function advance(h, s) {
    st.time += h;
    const ty = s.aim ? Math.atan2(-s.aim.x, -s.aim.z) : 0, tp = s.aim ? Math.asin(clamp(s.aim.y, -1, 1)) : 0, ahead = Math.cos(tp) > 0.05 ? ty : 0;
    // Main engines stop at once for a braking burn and come back once the doors have begun to close.
    const braking = s.brake > 0.06, flame = braking ? 0 : s.throttle; st.main += (flame - st.main) * (1 - Math.exp(-h / (flame > st.main ? 0.09 : 0.05))); st.boost += ((braking ? 0 : s.boost) - st.boost) * (1 - Math.exp(-h / 0.10)); st.small += ((braking ? 0 : Math.min(1, s.throttle * 1.3)) - st.small) * (1 - Math.exp(-h / 0.08));
    // Radiators: out when there is heat to lose and nothing near to hit.
    if (s.heat > 0.30 && s.tuck < 0.25 && !braking) want = true; if (s.heat < 0.10 || s.tuck > 0.45) want = false;
    for (const k of ['R', 'L']) {
      const u = S[k], sd = k === 'R' ? 1 : -1, x = clamp(s.roll, -1, 1);
      // Jets go where the tail should not: nose up sends them up, nose right sends them right.
      u.gp.step(h, clamp(-s.pitch + sd * x * 0.6, -1, 1) * LIMIT.gimbal); u.gy.step(h, clamp(s.yaw, -1, 1) * LIMIT.gimbal * 0.9);
      u.skirt.step(h, s.boost > 0.25 && !braking ? 1 : 0); if (u.skirt.x > 1) { u.skirt.x = 1; u.skirt.v *= -0.25; } if (u.skirt.x < 0) { u.skirt.x = 0; u.skirt.v *= -0.25; }
      u.fin.step(h, clamp(sd * (s.yaw * 0.85 + x * 0.55) - s.pitch * 0.55, -1, 1) * LIMIT.fin); const f = clamp(s.pitch * 0.85 - sd * x * 0.5, -1, 1); u.flap.step(h, f * LIMIT.flap * (f > 0 ? 0.72 : 1));
      const goal = want ? 1 : 0; u.hold = u.fold === goal ? 0 : u.hold + h;
      if (u.hold >= u.late) u.fold = toward(u.fold, goal, h / (want ? 2.7 : 1.5));
      u.latch.step(h, u.door.x > 0.015 ? 1 : ramp(u.fold, 0, 0.10)); u.door.step(h, ramp(u.fold, 0.10, 0.62) * LIMIT.door); u.leaf.step(h, ramp(u.fold, 0.50, 1) * LIMIT.leaf); if (u.door.x < 0) { u.door.x = 0; u.door.v *= -0.2; } u.leaf.x = Math.max(0, u.leaf.x);
      u.retro = toward(u.retro, braking ? 1 : 0, h / (braking ? 0.50 : 0.95)); const clear = u.arm.x > 0.06 ? 1 : ramp(u.retro, 0, 0.34), open = Math.min(u.upper.x / LIMIT.retroUpper, u.lower.x / LIMIT.retroLower) > 0.94;      // doors and arm wait for each other
      u.upper.step(h, clear * LIMIT.retroUpper); u.lower.step(h, clear * LIMIT.retroLower); u.arm.step(h, open ? ramp(u.retro, 0.30, 0.92) : Math.min(u.arm.x, 0)); for (const d of [u.upper, u.lower, u.arm]) if (d.x < 0) { d.x = 0; d.v *= -0.25; }
      u.hy.step(h, clamp(ahead * 0.5 - s.yaw * 0.16, -0.22, 0.22)); u.hp.step(h, clamp(tp * 0.5 + s.pitch * 0.08, -0.12, 0.12));
    }
    const ready = smoothstep(Math.min(S.R.retro, S.L.retro), 0.82, 1); st.retro += ((braking ? s.brake * ready : 0) - st.retro) * (1 - Math.exp(-h / 0.05));
    // Dish: covers, then mast, then it may turn; the other way round it must first be back at rest.
    const up = s.tuck < 0.5, home = Math.abs(dish.az.x) < 0.04 && Math.abs(dish.el.x - Math.PI / 2) < 0.05; if (up || home || dish.p < 0.74) dish.p = toward(dish.p, up ? 1 : 0, h / 2.6);
    const free = up && dish.lift.x > 0.985 && dish.p > 0.78; dish.cover.step(h, (dish.lift.x > 0.03 ? 1 : ramp(dish.p, 0, 0.36)) * LIMIT.cover); dish.lift.step(h, dish.cover.x > 0.85 * LIMIT.cover ? ramp(dish.p, 0.28, 0.78) : 0); if (dish.cover.x < 0) { dish.cover.x = 0; dish.cover.v = 0; }
    dish.az.step(h, free ? clamp(ty, -2.9, 2.9) : 0); dish.el.step(h, free ? clamp(tp, -0.12, 1.4) : Math.PI / 2);
    lamp.y.step(h, clamp(ahead - s.yaw * 0.25, -1.1, 1.1)); lamp.p.step(h, clamp(tp + s.pitch * 0.12, -0.35, 0.6));
    head.y.step(h, clamp(ahead * 0.9 - s.yaw * 0.45, -0.95, 0.95)); head.p.step(h, clamp(tp * 0.8 + s.pitch * 0.12, -0.35, 0.35)); head.r.step(h, clamp(s.roll * 0.16, -0.2, 0.2));
    const warm = (n, to, rise, fall) => { st[n] += (to - st[n]) * (1 - Math.exp(-h / (to > st[n] ? rise : fall))); };
    warm('bell', Math.min(1, st.main * 0.62 + 0.28 * Math.min(1, st.main * 8) + st.boost * 0.2), 0.9, 2.6); warm('skirt', st.boost * S.R.skirt.x, 1.3, 2.2); warm('radiator', Math.max(s.heat, 0.12), 2.5, 5); warm('retroHeat', st.retro, 0.35, 1.8);
    st.lights += (clamp(s.lights, 0, 1) - st.lights) * (1 - Math.exp(-h / 0.12)); st.spin += h * (0.9 + 5 * st.radiator);
  }

  const get = (n) => mat[index[n]];
  function solve(s) {
    for (const k of ['R', 'L']) {             // solved as if on the right, then mirrored
      const u = S[k], sd = k === 'R' ? 1 : -1, g = (n) => get(n + k);
      q.setFromAxisAngle(X, u.gp.x).multiply(q2.setFromAxisAngle(Y, sd * u.gy.x)); const noz = place(g('noz'), at.noz, q);
      g('mid').copy(noz).multiply(T.makeTranslation(0, 0, u.skirt.x * at.travel * 0.5)); g('skirt').copy(noz).multiply(T.makeTranslation(0, 0, u.skirt.x * at.travel));
      ram(g('ga0b'), g('ga0r'), at.ga0, noz); ram(g('ga1b'), g('ga1r'), at.ga1, noz);
      hinge(g('fin'), at.fin, u.fin.x); ram(g('jkb'), g('jkr'), at.jk, place(g('flap'), at.flap, q.setFromAxisAngle(X, -0.06 - u.flap.x)));
      const door = hinge(g('rad'), at.rad, u.door.x); g('leaf').copy(door).multiply(hinge(T, at.leaf, u.leaf.x)); ram(g('rrb'), g('rrr'), at.rr, door); g('lat').makeTranslation(c.copy(at.latch).multiplyScalar(u.latch.x));
      hinge(g('rdu'), at.rdu, u.upper.x); hinge(g('rdl'), at.rdl, u.lower.x); hinge(g('rarm'), at.rarm, u.arm.x * LIMIT.arm); b.copy(at.rbel).applyMatrix4(g('rarm')); place(g('rbel'), at.rbel, q.copy(ID).slerp(turnArm, clamp(u.arm.x, 0, 1.1)), b);
      place(g('hl'), at.hl, q.setFromAxisAngle(Y, sd * u.hy.x).multiply(q2.setFromAxisAngle(X, u.hp.x)));
      if (k === 'L') for (const n of SIDED) { const e = g(n).elements; for (const i of [1, 2, 4, 8, 12]) e[i] = -e[i]; }
    }
    const mirror = (m) => { const e = m.elements; for (const i of [1, 2, 4, 8, 12]) e[i] = -e[i]; };
    hinge(get('covR'), at.cov, dish.cover.x); mirror(get('covL').copy(get('covR')));
    a.set(0, dish.lift.x * at.mast, 0); get('mast').makeTranslation(a); b.copy(at.dish).add(a); q.setFromAxisAngle(Y, dish.az.x); place(get('az'), at.dish, q, b); place(get('el'), at.dish, q.multiply(q2.setFromAxisAngle(X, dish.el.x - Math.PI / 2)), b);
    q.setFromAxisAngle(Y, lamp.y.x); place(get('wly'), at.wl, q); place(get('wl'), at.wl, q.multiply(q2.setFromAxisAngle(X, lamp.p.x)));
    q.setFromAxisAngle(Y, head.y.x).multiply(q2.setFromAxisAngle(X, head.p.x)); place(get('head'), at.head, q.multiply(q2.setFromAxisAngle(a.set(0, 0, 1), head.r.x)));
    hinge(get('rotor'), at.rotor, st.spin);
    const w = st.time, k = 0.0012 + 0.011 * st.boost + 0.004 * st.main + 0.008 * st.retro;
    get('shake0').makeTranslation(k * Math.sin(w * 71), k * (0.6 * Math.sin(w * 53 + 1) + 0.5 * Math.sin(w * 97)), 0); get('shake1').makeTranslation(k * Math.sin(w * 61 + 2), k * (0.7 * Math.sin(w * 83) + 0.3 * Math.sin(w * 47)), 0);
    mat.forEach((m, i) => m.toArray(data, i * 16)); return s;
  }

  return {
    index, data, state: st, sides: S, dish, lamp,
    // dt 0 before the first real step jumps straight to where everything would come to rest.
    step(dt, s) { if (!primed) { for (let i = 0; i < 720; i++) advance(1 / 120, s); st.time = 0; if (dt > 0) primed = true; } const n = Math.ceil(dt * 120 - 1e-6); for (let i = 0; i < n; i++) advance(dt / n, s); solve(s); },
    matrix: get,
  };
}
