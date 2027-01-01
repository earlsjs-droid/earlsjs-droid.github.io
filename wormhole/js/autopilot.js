// Flies the course behind the title, for ever: the route, taken like a film pilot would, and where the camera goes for a look
// from the side in the long open stretches. Pure geometry, runs in node.
import { WH } from './config.js';
import { DOCK, GATES, LENGTH, MOON, ORDER, routeAt } from './track.js';
import { qrot } from './throat.js';

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const DASH = 980;                           // the last stretch to a bubble is flown on boost
const DRIFT = [11, 7];                      // how far off the middle line the ship wanders, sideways and up, metres

// Everything worth being exact for: gates, the tunnel, the mouths. Distance along the route to the nearest of them.
const keep = Object.fromEntries(ORDER.map((id) => [id, [[0, 260], ...GATES[id].map((g) => (g.kind === 'dock' ? [g.s - DOCK, g.s + DOCK] : [g.s, g.s])), ...(id === MOON.place ? [MOON.s] : []), [LENGTH[id] - DASH, LENGTH[id]]]]));
const room = (id, s) => Math.min(...keep[id].map(([a, b]) => Math.max(a - s, s - b, 0)));

// Camera moves: a slow arc round the ship and back again between two points of the route. yaw > 0 turns the lens to the left. One in A and one
// in B goes far enough to bring the sun, which stands a little behind the racing line there, into the picture.
const MOVES = {
  A: [{ from: 1480, to: 2420, yaw: -1.62, pitch: 0.13, back: 3 }],
  B: [{ from: 1540, to: 2380, yaw: -0.58, pitch: 0.10, back: 3 }, { from: 3060, to: 3980, yaw: 1.3, pitch: 0.27, back: 3 }],
  C: [{ from: 1540, to: 2400, yaw: 0.55, pitch: -0.06, back: 2 }, { from: 2970, to: 3820, yaw: -0.6, pitch: 0.04, back: 3 }],
};
export function shot(id, s) {
  const m = MOVES[id].find((k) => s > k.from && s < k.to); if (!m) return { yaw: 0, pitch: 0, back: 0 };
  const k = smooth(0, 330, Math.min(s - m.from, m.to - s)); return { yaw: m.yaw * k, pitch: m.pitch * k, back: m.back * k };
}

// Pure pursuit: curve towards a point of the line about a second ahead. b is the state of flight.js.
export function steer(b) {
  const id = b.p.place, L = LENGTH[id], sp = Math.hypot(...b.v), x = b.p.x.map((v, k) => v + b.v[k] * 0.3), s = b.s + sp * 0.3;      // allow for the ship's lag
  const to = s + Math.min(260, Math.max(90, sp * 1.15)), on = routeAt(id, to), past = Math.max(0, to - L), free = smooth(40, 330, room(id, to));
  const aim = on.pos.map((v, k) => v + on.dir[k] * past); aim[0] += DRIFT[0] * free * Math.sin(to / 212 + 1.1); aim[1] += DRIFT[1] * free * Math.sin(to / 149);
  const q = b.q, d = qrot([-q[0], -q[1], -q[2], q[3]], aim.map((v, k) => v - x[k])), far = Math.hypot(...d);
  const near = smooth(WH.a + 8, WH.a + 60, b.p.l), gain = (2.3 * sp) / Math.max(far, 60) / 0.75, turn = Math.min(1, Math.hypot(d[0], d[1]) / far / 0.35);
  const tunnel = id === MOON.place ? smooth(MOON.s[0] - 320, MOON.s[0] - 60, b.s) * (1 - smooth(MOON.s[1] - 120, MOON.s[1] + 20, b.s)) : 0, boost = L - b.s < DASH && -d[2] / far > 0.97;
  return { x: (d[0] / far) * gain * near, y: (d[1] / far) * gain * near, boost, speed: boost ? 225 : 124 - 24 * turn - 28 * tunnel + 5 * Math.sin(b.s / 260), shot: shot(id, b.s) };
}
