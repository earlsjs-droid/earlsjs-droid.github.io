// The course. Three places joined in a loop by wormholes: leave A, arrive in B, leave B, arrive in C, leave C, arrive in A.
// In every place you arrive out of the mouth at the origin flying along -Z, and leave through the other mouth, also
// flying along -Z. Pure data and geometry: runs in node.
export const ORDER = ['A', 'B', 'C'];
export const MOUTHS = {
  A: { in: [0, 0, 0], out: [-300, 140, -5650] },
  B: { in: [0, 0, 0], out: [180, 60, -5450] },
  C: { in: [0, 0, 0], out: [-200, 0, -5400] },
};
// Hexagonal gates: inner is the distance from the centre to the middle of a side, measured clear of all metalwork.
export const GATE = { inner: 34, depth: 16 };
export const GATES = {
  A: [{ pos: [120, 40, -1250], kind: 'whole' }, { pos: [-180, -60, -2610], kind: 'portal' }, { pos: [-360, 105, -4420], kind: 'broken' }],
  B: [{ pos: [-160, -50, -1250], kind: 'whole' }, { pos: [60, -110, -2700], kind: 'dock' }, { pos: [220, 20, -4150], kind: 'broken' }],
  C: [{ pos: [140, 70, -1250], kind: 'broken' }, { pos: [-60, 130, -2650], kind: 'whole' }, { pos: [-260, 30, -4050], kind: 'whole' }],
};
// The small moon in A. The tunnel's middle line runs through these points; clear is the least free radius along it.
export const MOON = { place: 'A', centre: [-250, -30, -3060], radius: 430, clear: 30,
  tunnel: [[-180, -60, -2610], [-205, -72, -2760], [-262, -62, -2950], [-322, -25, -3150], [-345, 15, -3330], [-352, 42, -3500]] };

export const DOCK = 160;                    // the derelict dock reaches this far before and behind its gate, metres of route

// Points the racing line runs through, besides the two mouths and the gates.
const VIA = {
  A: [[0, 0, -450], [30, -35, -1950], [-358, 72, -3760], [-318, 138, -4980]],
  B: [[0, 0, -450], [-95, -105, -1980], [165, -60, -3420], [190, 55, -4800]],
  C: [[0, 0, -450], [60, 125, -1950], [-185, 90, -3350], [-215, 6, -4760]],
};

const gone = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function spline(P, step) {                  // centripetal Catmull-Rom, resampled at even spacing
  const ext = (a, b) => a.map((v, i) => 2 * v - b[i]), Q = [ext(P[0], P[1]), ...P, ext(P.at(-1), P.at(-2))], out = [P[0]]; let last = P[0], need = step;
  for (let i = 1; i < Q.length - 2; i++) {
    const [a, b, c, d] = [Q[i - 1], Q[i], Q[i + 1], Q[i + 2]], t1 = Math.sqrt(gone(a, b)), t2 = t1 + Math.sqrt(gone(b, c)), t3 = t2 + Math.sqrt(gone(c, d));
    const mix = (p, q, s, e, t) => p.map((v, k) => (v * (e - t) + q[k] * (t - s)) / (e - s)), n = Math.ceil(gone(b, c) / 2);
    for (let j = 1; j <= n; j++) {
      const t = t1 + ((t2 - t1) * j) / n, x = mix(a, b, 0, t1, t), y = mix(b, c, t1, t2, t), z = mix(c, d, t2, t3, t), p = mix(mix(x, y, 0, t2, t), mix(y, z, t1, t3, t), t1, t2, t);
      let g = gone(last, p); while (g >= need) { last = last.map((v, k) => v + ((p[k] - v) * need) / g); out.push(last); g = gone(last, p); need = step; } need -= g; last = p;
    }
  }
  return out;
}

export const STEP = 10;                     // spacing of route points, metres
const line = (id) => {
  const { in: a, out: z } = MOUTHS[id], tube = id === MOON.place ? MOON.tunnel.slice(1) : [], mid = [...VIA[id], ...GATES[id].map((g) => g.pos), ...tube].sort((p, q) => q[2] - p[2]);
  return spline([a, [a[0], a[1], a[2] - 200], ...mid, [z[0], z[1], z[2] + 250], z], STEP);
};
export const ROUTE = Object.fromEntries(ORDER.map((id) => [id, line(id)]));
export const LENGTH = Object.fromEntries(ORDER.map((id) => [id, (ROUTE[id].length - 1) * STEP]));

// Distance flown along a place's route at the point nearest to x, and how far off the line x is. hint: the last answer, to look only near it.
export function along(id, x, hint = -1) {
  const R = ROUTE[id], from = hint < 0 ? 0 : Math.max(0, Math.floor(hint / STEP) - 30), to = hint < 0 ? R.length : Math.min(R.length, from + 61); let best = Infinity, at = from;
  for (let i = from; i < to; i++) { const d = (R[i][0] - x[0]) ** 2 + (R[i][1] - x[1]) ** 2 + (R[i][2] - x[2]) ** 2; if (d < best) { best = d; at = i; } }
  const lo = Math.max(0, at - 1), hi = Math.min(R.length - 1, at + 1), p = R[at], u = R[hi].map((v, k) => v - R[lo][k]), k = (hi - lo) * (u[0] * (x[0] - p[0]) + u[1] * (x[1] - p[1]) + u[2] * (x[2] - p[2])) / (u[0] ** 2 + u[1] ** 2 + u[2] ** 2);
  const s = Math.min(R.length - 1, Math.max(0, at + Math.min(0.6, Math.max(-0.6, k)))) * STEP; return { s, off: gone(routeAt(id, s).pos, x) };
}
export function routeAt(id, s) {            // point and unit heading
  const R = ROUTE[id], k = Math.min(R.length - 1.001, Math.max(0, s / STEP)), i = Math.floor(k), a = R[i], b = R[i + 1], f = k - i, d = gone(a, b) || 1;
  return { pos: a.map((v, e) => v + (b[e] - v) * f), dir: a.map((v, e) => (b[e] - v) / d) };
}
// Heading of a gate: the line's own heading where it passes through.
for (const id of ORDER) for (const g of GATES[id]) { g.s = along(id, g.pos).s; g.dir = routeAt(id, g.s).dir; }
MOON.s = [MOON.tunnel[0], MOON.tunnel.at(-1)].map((x) => along(MOON.place, x).s);            // where the route enters and leaves the tunnel

// Where a straight move from a to b goes through the plane of a gate: 1 inside the hexagon (flat side up), -1 past it, 0 not at all.
export function throughGate(g, a, b) {
  const d = g.dir, p = g.pos, da = (a[0] - p[0]) * d[0] + (a[1] - p[1]) * d[1] + (a[2] - p[2]) * d[2], db = (b[0] - p[0]) * d[0] + (b[1] - p[1]) * d[1] + (b[2] - p[2]) * d[2]; if (da < 0 === db < 0) return 0;
  const t = da / (da - db), r = a.map((v, k) => v + (b[k] - v) * t - p[k]), w = Math.hypot(d[0], d[2]), x = Math.abs((r[0] * -d[2] + r[2] * d[0]) / w), y = Math.sqrt(Math.max(0, r[0] ** 2 + r[1] ** 2 + r[2] ** 2 - x * x));
  return Math.max(y, x * 0.8660254 + y * 0.5) <= GATE.inner + 2 ? 1 : -1;
}

const flip = { in: 'out', out: 'in' };
// The other end of a mouth: { place, mouth }.
export const beyond = (place, mouth) => ({ place: ORDER[(ORDER.indexOf(place) + (mouth === 'out' ? 1 : ORDER.length - 1)) % ORDER.length], mouth: flip[mouth] });
export function nearestMouth(place, x) { const m = MOUTHS[place]; return gone(x, m.in) <= gone(x, m.out) ? 'in' : 'out'; }
