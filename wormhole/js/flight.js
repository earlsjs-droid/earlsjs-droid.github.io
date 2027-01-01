// The ship, its chase camera and the trips through the throats. No three.js, no DOM: runs in node.
// Everything is simulated in fixed 1/120 s steps, so the same input always gives the same flight.
import { WH, CAM } from './config.js';
import { MOUTHS, GATES, LENGTH, MOON, DOCK, along, routeAt, throughGate } from './track.js';
import { point, clonePoint, measure, mouthInView, advance, qmul, qnorm, qrot, qaxis } from './throat.js';
import { distanceFromL } from './wormhole_math.js';
import { newHand, cloneHand, stepHand, handPose } from './handheld.js';
import { steer } from './autopilot.js';

const H = 1 / 120, HULL = 3.5, LENS = 2.5;              // the ship and the camera as spheres, metres
const SPEED = { cruise: 120, boost: 240, brake: 50 };
const LEASH = { off: 1400, end: 450, soft: 300 };       // metres from the route, and past either end of it, before the ship is turned back
const THROAT = WH.a + 6;                                // inside this proper distance the throat carries the ship on
const SURGE = 46;                                       // a gate's pull, m/s; the path's slip leaves about 35 of it
const FRESH = { place: 'A', s: 500 };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const ease = (h, tau) => 1 - Math.exp(-h / tau);
const atLeast = (v, low, soft) => { const k = clamp(0.5 + (v - low) / (2 * soft), 0, 1); return lerp(low, v, k) + soft * k * (1 - k); };       // max(v, low) without the corner
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const unit = (a) => { const k = 1 / (Math.hypot(a[0], a[1], a[2]) || 1); return [a[0] * k, a[1] * k, a[2] * k]; };
const nlerp = (p, q, t) => { const s = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3] < 0 ? -t : t; return qnorm(p.map((v, i) => v * (1 - t) + q[i] * s)); };
// Turns orientation q so that its nose swings towards direction `to` by at most `max` radians.
function swing(q, to, max) {
  const f = qrot(q, [0, 0, -1]); let ax = cross(f, to), s = Math.hypot(...ax); const ang = Math.atan2(s, dot(f, to));
  if (ang < 1e-6) return q;
  if (s < 1e-4) { ax = qrot(q, [0, 1, 0]); s = 1; }
  return qnorm(qmul(qaxis(ax[0] / s, ax[1] / s, ax[2] / s, Math.min(ang, max)), q));
}
const facing = (dir) => swing([0, 0, 0, 1], dir, Math.PI);
const surge = (t) => smooth(0, 0.16, t) * (1 - smooth(0.16, 1.7, t));          // t = seconds since a gate went by
const inTunnel = (id, s, off) => (id === MOON.place && off < 90 ? smooth(MOON.s[0] - 50, MOON.s[0] + 40, s) * (1 - smooth(MOON.s[1] - 40, MOON.s[1] + 50, s)) : 0);

const inDock = (id, s, off) => { const g = GATES[id].find((k) => k.kind === 'dock'); return g && off < 60 ? smooth(DOCK + 40, DOCK - 20, Math.abs(s - g.s)) : 0; };

const FUNNEL = { from: 340, rate: 0.5 };                  // metres from a mouth, radians a second
function swingV(v, to, a) { const m = Math.hypot(...v), u = v.map((c) => c / m), on = dot(u, to), w = to.map((c, i) => c - on * u[i]), n = Math.hypot(...w); return n < 1e-6 ? v : u.map((c, i) => m * (c * Math.cos(a) + (w[i] / n) * Math.sin(a))); }
export function createFlight({ places = {} } = {}) {
  const solid = (id) => places[id]?.moon?.solid;
  let b, left;                                          // b = the whole simulated state, left = time not yet stepped
  const s = { time: 0, place: 'A', shipPlace: 'A', speed: SPEED.cruise, distance: 0, transit: 0, flash: 0, rush: 0, exposure: 1, auto: false, gate: 0, gates: [],
    camera: { place: 'A', mouth: 'in', pos: [0, 0, 0], quat: [0, 0, 0, 1], fov: CAM.fov, l: 0, n: [0, 0, 1] },
    ship: { pos: [0, 0, 0], quat: [0, 0, 0, 1], throttle: 0.6, boost: 0, brake: 0, yaw: 0, pitch: 0, roll: 0, heat: 0, tuck: 0, lights: 0, aim: [0, 0, -1], l: 0 }, events: [] };

  function place({ place: id = FRESH.place, s: at = FRESH.s, pos, dir, speed = SPEED.cruise } = {}) {
    const on = routeAt(id, at), x = pos ?? on.pos, d = unit(dir ?? on.dir), q = facing(d), near = along(id, x);
    b = { t: 0, p: point(id, x), q, v: d.map((v) => v * speed), S: speed, stick: [0, 0], w: [0, 0], bank: 0, lag: q, lagW: [0, 0], lagBank: 0, back: 16, fov: CAM.fov,
      film: 0, yaw: 0, pitch: 0, far: 0, calm: 0, pace: speed, throttle: 0.6, boost: 0, brake: 0, heat: 0, tuck: 0, tube: inTunnel(id, near.s, near.off), duck: 0, dodge: [0, 0, 0], trail: [],
      exit: 0, cool: 0, deflect: 0, jolt: 0, flash: 0, scrape: 9, since: 9, pass: 0, near: [], nearAt: null, held: null, auto: false, hand: newHand(),
      s: near.s, off: near.off, gates: GATES[id].map((g) => (g.s < near.s ? 'missed' : 'ahead')), aim: d };
    b.aim = target(b); left = 0; s.events.length = 0; publish();
  }
  // State as it will be a little later, without touching the real one.
  const copy = (b) => ({ ...b, p: clonePoint(b.p), trail: [...b.trail], stick: [...b.stick], w: [...b.w], lagW: [...b.lagW], gates: [...b.gates], hand: cloneHand(b.hand) });

  // Colliders around the ship, looked up again every 30 m.
  function nearby(b) {
    const x = b.p.x, n = b.nearAt; if (n && n.id === b.p.place && Math.hypot(x[0] - n.x[0], x[1] - n.x[1], x[2] - n.x[2]) < 30) return b.near;
    b.nearAt = { id: b.p.place, x: [...x] };
    return (b.near = (places[b.p.place]?.colliders ?? []).filter((c) => { const dx = c.x - x[0], dy = c.y - x[1], dz = c.z - x[2], r = c.r + 70; return dx * dx + dy * dy + dz * dz < r * r; }));
  }

  // ---------------------------------------------------------------- the course
  const nextGate = (b) => { const i = GATES[b.p.place].findIndex((g, k) => b.gates[k] === 'ahead' && g.s > b.s - 40); return i < 0 ? GATES[b.p.place].length : i; };
  function target(b) {                                  // direction from the ship to the next gate, or to the mouth that leads on
    const id = b.p.place, g = GATES[id][nextGate(b)]; if (g) return unit(add(g.pos, b.p.x, -1));
    const d = add(MOUTHS[id].out, b.p.x, -1), nose = qrot(b.q, [0, 0, -1]), k = smooth(60, 160, Math.hypot(...d)); return unit(add(nose.map((v) => v * (1 - k)), unit(d), k));
  }
  function passGates(b, from) {
    GATES[b.p.place].forEach((g, index) => {
      if (b.gates[index] === 'passed') return;
      if (b.gates[index] === 'missed' && b.s < g.s - 60) b.gates[index] = 'ahead';
      const hit = throughGate(g, from, b.p.x); if (!hit) return;
      if (hit > 0) { b.gates[index] = 'passed'; b.since = 0; b.pass = 1; s.events.push({ type: 'gate', place: b.p.place, index }); } else if (dot(b.v, g.dir) > 0) { b.gates[index] = 'missed'; s.events.push({ type: 'miss', place: b.p.place, index }); }
    });
  }
  // Which way to turn a ship that has strayed: on along the route, or round the side of a mouth when it is behind one.
  function homeward(b, past) {
    const x = b.p.x, m = MOUTHS[b.p.place]; if (past <= 0) return unit(add(routeAt(b.p.place, clamp(b.s + 500, 400, LENGTH[b.p.place] - 900)).pos, x, -1));
    const c = x[2] > m.in[2] ? m.in : m.out, side = Math.hypot(x[0] - c[0], x[1] - c[1]) > 1 ? unit([x[0] - c[0], x[1] - c[1], 0]) : [1, 0, 0]; return unit(add(add(c, side, 220), x, -1));
  }

  // ---------------------------------------------------------------- moving and touching
  function carry(b, by) {                               // move and turn everything that travels with the ship
    const from = b.p.place, R = advance(b.p, by);
    if (R) { b.q = qnorm(qmul(R, b.q)); b.lag = qnorm(qmul(R, b.lag)); b.v = qrot(R, b.v); b.aim = qrot(R, b.aim); }
    if (b.p.place === from) return;
    b.cool = 1.5; b.exit = -1; b.gates = GATES[b.p.place].map(() => 'ahead'); b.off = Infinity; s.events.push({ type: 'cross', place: b.p.place });
  }
  // Slide along a surface: keep the sideways part, lose speed by how square the hit was, leave at a shallow angle.
  function glance(b, nrm) {
    const into = -dot(b.v, nrm), speed = Math.hypot(...b.v); if (into <= 0) return;
    const along = (d) => unit(add(d, nrm, -dot(d, nrm))), up = along(qrot(b.q, [0, 1, 0])), square = into / speed; let side = unit(add(add(b.v, nrm, into), up, 0.08 * speed * square));
    if (b.tube > 0) { const on = routeAt(b.p.place, b.s).dir; side = unit(add(side, along(on.map((v) => v * (dot(b.v, on) < 0 ? -1 : 1))), b.tube * (0.3 + 1.5 * square))); }       // the tunnel's walls send the ship on, not back and forth
    const keep = Math.min(speed, Math.max(b.tube > 0.5 ? 80 : SPEED.brake, speed * (0.985 - 0.7 * square))), go = unit(add(side, nrm, 0.07 + 0.29 * square)); b.v = go.map((v) => v * keep);
    b.S = Math.min(b.S, keep); b.deflect = Math.max(b.deflect, 0.14 + 0.71 * square);
    const force = clamp(into / 120, 0.05, 1); if (b.scrape < 0.15 && force < 0.5) { s.events.push({ type: 'scrape' }); return; }
    b.scrape = 0; b.jolt = Math.max(b.jolt, 0.25 + 0.75 * force); b.flash = Math.max(b.flash, 0.1 + 0.9 * force); s.events.push({ type: 'hit', force });
  }
  function collide(b, by) {                             // swept sphere against the nearest rock; returns the travel allowed
    const len = Math.hypot(...by); if (len < 1e-9) return by;
    const d = by.map((v) => v / len), x = b.p.x; let hit = null, at = len;
    for (const c of nearby(b)) {
      const r = c.r + HULL, m = [x[0] - c.x, x[1] - c.y, x[2] - c.z], away = dot(m, d), q = dot(m, m) - r * r;
      if (q > 0 && away > 0) continue;
      const disc = away * away - q; if (disc < 0) continue;
      const t = q <= 0 ? 0 : -away - Math.sqrt(disc); if (t < at) { at = t; hit = c; }
    }
    if (hit) { const c = [hit.x, hit.y, hit.z], nrm = unit(add(add(x, d, at), c, -1)); glance(b, nrm); by = add(add(c, nrm, hit.r + HULL + 0.02), x, -1); }
    const rock = solid(b.p.place)?.push(add(x, by), HULL); if (!rock) return by;
    glance(b, rock.normal); const out = add(rock.pos, x, -1), most = 1.4 * len + 0.02, far = Math.hypot(...out); return far > most ? out.map((v) => (v * most) / far) : out;
  }

  // ---------------------------------------------------------------- one step
  function sub(b, h, input, live) {
    if (live) { b.auto = !!input.auto; b.held = b.auto ? steer(b) : input; }
    const cmd = b.held ?? input, id = b.p.place, from = [...b.p.x], inward = b.p.n.map((v) => -v), l = b.p.l, ends = MOUTHS[id];
    b.t += h; b.calm = input.calm ? 1 : 0; b.pass = 0; for (const k of ['cool', 'deflect']) b[k] = Math.max(0, b[k] - h); b.scrape += h; b.since += h;

    // Steering: stick -> turn rate through two short lags, which is what gives the ship its weight.
    const past = Math.max(from[2] - ends.in[2], ends.out[2] - from[2]), out = clamp(Math.max(b.off < 1e5 ? b.off - LEASH.off : 0, past - LEASH.end) / LEASH.soft, 0, 1);
    const home = out > 0 ? homeward(b, past) : null, turnBack = home ? out * smooth(0.8, 0.2, dot(qrot(b.q, [0, 0, -1]), home)) : 0, free = (1 - turnBack) * (b.deflect > 0 ? 0.35 : 1);
    for (let i = 0; i < 2; i++) b.stick[i] += (clamp((i ? cmd.y : cmd.x) || 0, -1, 1) * free - b.stick[i]) * ease(h, 0.07);
    const rate = clamp(1.06 - 0.0022 * b.S, 0.5, 0.95);
    for (let i = 0; i < 2; i++) b.w[i] += (b.stick[i] * rate * (i ? 0.85 : 1) - b.w[i]) * ease(h, 0.17);
    b.q = qmul(b.q, qmul(qaxis(0, 1, 0, -b.w[0] * h), qaxis(1, 0, 0, b.w[1] * h)));
    const right = qrot(b.q, [1, 0, 0]), upY = qrot(b.q, [0, 1, 0])[1], level = 1 - qrot(b.q, [0, 0, -1])[1] ** 2;
    b.q = qnorm(qmul(b.q, qaxis(0, 0, 1, -clamp(Math.atan2(right[1], upY), -1, 1) * level * level * smooth(WH.a, 80, l) * h)));
    if (turnBack > 0) b.q = swing(b.q, home, 0.75 * turnBack * h);

    // Speed
    const boost = cmd.boost && !cmd.brake ? 1 : 0, want = cmd.speed ?? (cmd.brake ? SPEED.brake : boost ? SPEED.boost : SPEED.cruise);
    b.S += (want - b.S) * ease(h, want > b.S ? (b.S < SPEED.cruise ? 0.8 : 1.3) : cmd.brake ? 0.9 : 2.2);
    b.boost += (boost - b.boost) * ease(h, 0.35); b.throttle += ((cmd.brake ? 0.12 : boost ? 1 : 0.55) - b.throttle) * ease(h, 0.25); b.brake += ((cmd.brake ? 1 : clamp((b.S - want) / 60 - 0.35, 0, 0.6)) - b.brake) * ease(h, 0.25);
    b.heat += ((boost ? 1 : cmd.brake ? 0 : 0.12) - b.heat) * ease(h, boost ? 2.2 : 5);

    // The path follows the nose with some slip.
    const nose = qrot(b.q, [0, 0, -1]), grip = ease(h, b.deflect > 0 ? 1.6 : lerp(0.28, 0.42, smooth(SPEED.cruise, SPEED.boost, b.S))), pull = SURGE * surge(b.since);
    b.v = b.v.map((v, i) => v + (nose[i] * (b.S + pull) - v) * grip);
    if (b.deflect > 0) b.q = swing(b.q, unit(b.v), 3.4 * h);

    // A mouth draws the ship gently to its middle: straight in comes straight out, while a few metres off would be flung far aside.
    if (!b.exit && b.cool === 0 && l < FUNNEL.from) {
      const u = unit(b.v), on = dot(u, inward), miss = Math.acos(clamp(on, -1, 1)); if (on > 0.75) { const turn = Math.min(miss, FUNNEL.rate * smooth(FUNNEL.from, 180, l) * h); b.v = swingV(b.v, inward, turn); b.q = swing(b.q, unit(b.v), 1.6 * h); }
    }
    // In the throat the ship is always carried on towards the far side, and given a gentle push as it leaves.
    if (b.exit < 0 && l > WH.a + 45) b.exit = 0;
    if (b.exit === 0 && b.cool === 0 && l < THROAT && dot(b.v, inward) > 0) b.exit = 1;
    if (b.exit === 1 && l > THROAT + 1 && dot(b.v, inward) <= 0) b.exit = 0;
    if (b.exit) {
      const way = b.exit > 0 ? inward : b.p.n, k = smooth(WH.a + 45, WH.a, l), on = dot(b.v, way), sp = Math.hypot(...b.v), least = 0.8 * Math.max(sp, 90);
      b.S += (Math.max(b.S, 165) - b.S) * ease(h, 0.5) * k;
      if (on < least) b.v = add(b.v, way, Math.min(least - on, 420 * h) * k);
      const off = 1 - dot(qrot(b.q, [0, 0, -1]), way); b.q = swing(b.q, way, 2.6 * k * smooth(0.04, 0.5, off) * h);
    }
    carry(b, collide(b, b.v.map((v) => v * h)));
    if (b.p.place === id) { passGates(b, from); if (!b.trail.length || Math.hypot(...add(b.p.x, b.trail.at(-1), -1)) > 1.5) { b.trail.push([...b.p.x]); if (b.trail.length > 24) b.trail.shift(); } } else b.trail = [];
    { const at = along(b.p.place, b.p.x, b.off < 900 ? b.s : -1); b.s = at.s; b.off = at.off; }

    // Moving parts: where the nose points for, and when to fold everything in.
    b.tube += (inTunnel(b.p.place, b.s, b.off) - b.tube) * ease(h, 0.25);
    b.aim = unit(add(b.aim.map((v) => v * (1 - ease(h, 0.4))), target(b), ease(h, 0.4)));
    const gate = Math.min(...GATES[b.p.place].map((g, i) => (b.gates[i] === 'missed' ? 999 : Math.hypot(...add(g.pos, b.p.x, -1))))), tuck = Math.max(b.tube, 0.85 * boost, smooth(190, 110, b.p.l), smooth(230, 130, gate));
    b.tuck += (tuck - b.tuck) * ease(h, 0.45);

    // Camera followers
    b.lag = nlerp(b.lag, b.q, ease(h, 0.24)); for (let i = 0; i < 2; i++) b.lagW[i] += (b.w[i] - b.lagW[i]) * ease(h, 0.4);
    b.bank += (-b.w[0] / rate * 0.95 - b.bank) * ease(h, 0.24); b.lagBank += (b.bank - b.lagBank) * ease(h, 0.45);
    b.pace += (b.S - b.pace) * ease(h, 0.2); const fast = smooth(SPEED.cruise * 0.9, SPEED.boost, b.pace), shot = cmd.shot ?? { yaw: 0, pitch: 0, back: 0 }, film = ease(h, b.auto ? 0.5 : 0.9);
    b.yaw += (shot.yaw - b.yaw) * film; b.pitch += (shot.pitch - b.pitch) * film; b.far += (shot.back - b.far) * film;
    b.back += (15.4 + 2.6 * fast - 1.6 * b.tube + clamp((want - b.S) * 0.008, -0.4, 0.6) + 1.3 * surge(b.since) - b.back) * ease(h, 0.5);
    b.fov += (CAM.fov - 4 * smooth(SPEED.cruise, SPEED.brake, b.S) + 13 * fast + 3.5 * surge(b.since) - b.fov) * ease(h, 0.35);
    dodge(b, h); b.jolt *= Math.exp(-h * 3.2); b.flash *= Math.exp(-h * 7);
    stepHand(b.hand, h, { speed: fast, boost: b.boost, brake: b.brake, turn: [b.w[0] / rate, b.w[1] / rate], jolt: b.jolt, enclosed: Math.max(b.tube, 0.6 * inDock(b.p.place, b.s, b.off)), pass: b.pass, calm: b.calm });
  }

  // ---------------------------------------------------------------- the camera
  // It hangs behind and above the ship, turned by the film moves of the title.
  const aimed = (b) => qmul(b.lag, qmul(qaxis(0, 1, 0, b.yaw), qaxis(1, 0, 0, b.pitch)));
  const armOf = (b, view) => qrot(view, [-3.2 * Math.sin(b.yaw), 4.1 + 0.3 * smooth(SPEED.cruise * 0.9, SPEED.boost, b.pace) - 0.5 * b.tube, b.back + b.far]);
  // Where the ship was when it was `far` metres short of here. Nothing it has flown through can be in the way of the lens.
  function wake(b, far) {
    let at = b.p.x; for (let i = b.trail.length - 1; i >= 0; i--) { const d = add(b.trail[i], at, -1), n = Math.hypot(...d); if (n >= far) return add(add(at, d, far / n), b.p.x, -1); far -= n; at = b.trail[i]; }
    return add(add(at, qrot(b.lag, [0, 0, 1]), far), b.p.x, -1);
  }
  // Where the arm has to go to keep the lens out of things, as a change to it. Seen in time for it to be a smooth move: pushed away from
  // rock, and dropped in behind the ship when something would come between the two.
  function dodge(b, h) {
    const plain = armOf(b, aimed(b)), arm = clear(b, plain, 4), sp = Math.max(Math.hypot(...b.v), 20), u = unit(b.v), side = add(arm, u, -dot(arm, u)), D = dot(side, side); let drop = 0;
    if (D > 0.01) for (const k of nearby(b)) {          // bars and small stones that the ship has cleared and the lens is about to go through
      if (k.r >= 12) continue;
      const e = [b.p.x[0] + arm[0] - k.x, b.p.x[1] + arm[1] - k.y, b.p.x[2] + arm[2] - k.z], need = k.r + LENS + 0.5, when = Math.abs(dot(e, u)) - need, soon = 1 - smooth(4, 0.4 * sp, when); if (soon <= 0) continue;
      const c = add(e, u, -dot(e, u)), B = dot(c, side), q = dot(c, c) - need * need; if (q < 0) drop = Math.max(drop, soon * Math.min(1, (B + Math.sqrt(B * B - D * q)) / D));
    }
    const rock = solid(b.p.place); if (rock && rock.free(b.p.x) < 60) { let least = Infinity; for (let k = 1; k <= 5; k++) least = Math.min(least, rock.free(add(b.p.x, arm, k / 5))); drop = Math.max(drop, 1 - smooth(LENS * 0.8, LENS + 2, least)); }
    b.duck += (drop - b.duck) * ease(h, 0.07); const to = b.duck > 1e-4 ? add(arm, add(wake(b, Math.hypot(...arm)), arm, -1), b.duck) : arm, want = qrot([-b.lag[0], -b.lag[1], -b.lag[2], b.lag[3]], add(to, plain, -1));
    b.dodge = add(b.dodge.map((v) => v * (1 - ease(h, 0.05))), want, ease(h, 0.05));
  }
  function clear(b, arm, soft) {                        // keeps the lens out of rock
    const x = b.p.x; for (const k of nearby(b)) {
      if (k.r < 12) continue;
      const e = [x[0] + arm[0] - k.x, x[1] + arm[1] - k.y, x[2] + arm[2] - k.z], d = Math.max(Math.hypot(...e), 1e-6), gap = d - k.r; if (gap < LENS + soft) arm = add(arm, e, (atLeast(gap, LENS, soft) - gap) / d);
    }
    const rock = solid(b.p.place), at = add(x, arm), gap = rock ? rock.free(at) : Infinity; if (gap >= LENS + soft) return arm;
    const out = rock.push(at, atLeast(gap, LENS + 0.05, soft)); return out ? add(out.pos, x, -1) : arm;
  }

  function publish() {
    const c = s.camera, fast = smooth(SPEED.cruise * 0.9, SPEED.boost, b.pace), hand = handPose(b.hand), side = Math.cos(b.yaw) ** 2;
    let view = aimed(b); const arm = clear(b, add(add(armOf(b, view), qrot(b.lag, b.dodge)), qrot(view, hand.pos)), 0.05);
    view = qmul(view, qmul(qaxis(0, 1, 0, -b.lagW[0] * 0.13 * side), qaxis(1, 0, 0, b.lagW[1] * 0.1 * side)));
    view = qmul(view, qmul(qmul(qaxis(0, 1, 0, hand.rot[1]), qaxis(1, 0, 0, hand.rot[0])), qaxis(0, 0, 1, b.lagBank * 0.3 * side + hand.rot[2])));

    // The camera hangs at the end of a straight arm from the ship. Near the mouth that arm is a straight line of
    // the curved space, so it reaches back through the throat, and the same line carried back to the camera says
    // where the eye sees the ship: always at the arm's length, straight ahead through the glass.
    const cam = clonePoint(b.p), R = advance(cam, arm) ?? [0, 0, 0, 1], hull = qmul(b.q, qaxis(0, 0, 1, b.bank)), seen = qrot(R, arm), g = s.ship;
    const same = cam.place === b.p.place, depth = same ? Math.min(cam.l, b.p.l) : 0, close = Math.min(cam.l, b.p.l), quiet = b.calm ? 0.12 : 1;
    c.quat = qnorm(qmul(R, view)); c.fov = b.fov * hand.zoom; if (cam.l > 300) measure(cam, mouthInView(cam, qrot(c.quat, [0, 0, -1])));
    c.place = s.place = cam.place; s.shipPlace = b.p.place; c.mouth = cam.mouth; c.pos = cam.x; c.n = cam.n; c.l = cam.l;
    g.pos = add(c.pos, seen, -1); g.quat = qnorm(qmul(R, hull)); g.l = b.p.l; g.aim = qrot(R, b.aim);
    g.throttle = b.throttle; g.boost = Math.min(1, b.boost + 0.5 * surge(b.since)); g.brake = b.brake; g.heat = b.heat; g.tuck = b.tuck;
    g.yaw = b.stick[0]; g.pitch = b.stick[1]; g.roll = clamp(-b.w[0] * 1.1 - b.bank, -1, 1);
    s.transit = 1 - smooth(5, 46, depth);
    s.rush = (0.28 * smooth(150, SPEED.boost, b.pace) + 0.08 * surge(b.since) + 0.13 * (1 - smooth(6, 42, close))) * quiet;
    s.exposure = 1 + 0.5 * b.flash * quiet; s.flash = 0.012 * b.flash * quiet;
    s.gate = nextGate(b); s.gates = b.gates; s.auto = b.auto; s.time = b.t; s.speed = Math.hypot(...b.v);
    s.distance = Math.max(0, lerp(LENGTH[b.p.place] - b.s, distanceFromL(b.p.l), b.p.mouth === 'out' ? smooth(900, 300, b.p.l) : 0) - WH.rho);
  }

  place();
  return {
    state: s, place,
    reset() { place(); },
    step(dt, input = {}) {
      s.events.length = 0; left = Math.min(left + dt, 0.25);
      while (left >= H - 1e-9) { sub(b, H, input, true); left -= H; }
      left = Math.max(0, left);
      if (left < 1e-6) { publish(); return s; }
      // Show the moment in between two fixed steps by taking a shorter step on a copy.
      const real = b, n = s.events.length; b = copy(b); sub(b, left, input, false); publish(); b = real; s.events.length = n;
      return s;
    },
  };
}
