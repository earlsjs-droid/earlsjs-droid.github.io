// Where every rock is. Pure and deterministic: no three.js, no DOM, so clearances can be checked in node.
import { PLACES, CLEAR_RADIUS } from './config.js';
import { MOUTHS, GATES, MOON, ROUTE, LENGTH, STEP, routeAt } from './track.js';

const LANE = 95, GATE_CLEAR = 170, MOON_CLEAR = 590, DOCK_CLEAR = 200, DOCK = [2400, 3080];      // metres kept free round the route, a gate, the moon's centre and the dock
const rng = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const rotate = (q, v, out = [0, 0, 0]) => {
  const x = q[0], y = q[1], z = q[2], w = q[3], a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]);
  out[0] = v[0] + w * a + y * c - z * b; out[1] = v[1] + w * b + z * a - x * c; out[2] = v[2] + w * c + x * b - y * a; return out;
};
const mulQ = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const euler = (x, y, z) => { const q = (i, a) => { const r = [0, 0, 0, Math.cos(a / 2)]; r[i] = Math.sin(a / 2); return r; }; return mulQ(mulQ(q(1, y), q(0, x)), q(2, z)); };

// A point of the route, which runs on in a straight line past both mouths.
function lineAt(id, s) { const a = routeAt(id, s), over = s < 0 ? s : Math.max(0, s - LENGTH[id]); return over ? { pos: a.pos.map((v, i) => v + a.dir[i] * over), dir: a.dir } : a; }
// A point beside the route: s metres along it, off metres out, side in degrees (0 right, 90 above, 180 left, 270 below).
export function beside(id, s, side, off) {
  const { pos, dir } = lineAt(id, s), r = norm(cross(dir, [0, 1, 0])), u = cross(r, dir), a = (side * Math.PI) / 180, c = Math.cos(a) * off, d = Math.sin(a) * off;
  return pos.map((v, i) => v + r[i] * c + u[i] * d);
}

// Rocks the camera is meant to see. r is the longest half-extent in metres, rot is radians about x, y and z, applied z first, then x, then y.
const HEROES = {
  // something big every six to eight seconds but for the tunnel, by turns left, above, right and below; the last ones stand round the bubble
  A: [
    { shape: 'itokawa', r: 150, s: 700, side: 200, off: 196, rot: [0.25, 1.0, 0.35], albedo: 0.076, warm: 0.75 },
    { shape: 'block', r: 62, s: 985, side: 322, off: 215, rot: [0.1, 0.8, -0.3], albedo: 0.058, warm: 0.6 },
    { shape: 'slab', r: 118, s: 1690, side: 128, off: 204, rot: [0.5, 2.2, 0.2], albedo: 0.064, warm: 0.45 },
    { shape: 'knuckle', r: 112, s: 2130, side: 318, off: 206, rot: [0.9, 1.4, 0.1], albedo: 0.062, warm: 0.4 },
    { shape: 'bennu', r: 185, s: 4040, side: 312, off: 280, rot: [0.2, 0.4, 0.3], albedo: 0.046, warm: 0.15 },
    { shape: 'eros', r: 215, s: 4960, side: 203, off: 322, rot: [0.3, -0.45, 0.35], albedo: 0.084, warm: 0.9 },
    { shape: 'shard', r: 52, s: 5320, side: 332, off: 330, rot: [1.1, 0.3, 0.7], albedo: 0.07, warm: 0.5 },
    { shape: 'tooth', r: 150, s: 6650, side: 222, off: 640, rot: [0.2, 2.0, 1.2], albedo: 0.05, warm: 0.3 },
  ],
  // few, pale, and mostly on the right, where the sun from the left shows their bright side
  B: [
    { shape: 'slab', r: 84, s: 900, side: 24, off: 240, rot: [0.5, 0.9, 0.4], albedo: 0.27, warm: 0.3, frost: 0.3 },
    { shape: 'itokawa', r: 92, s: 2030, side: 12, off: 262, rot: [0.4, 0.7, -0.5], albedo: 0.24, warm: 0.4, frost: 0 },
    { shape: 'shard', r: 40, s: 3430, side: 338, off: 160, rot: [0.9, 0.2, 0.4], albedo: 0.3, warm: 0.1, frost: 0.85 },
    { shape: 'knuckle', r: 72, s: 4640, side: 14, off: 232, rot: [0.5, 0.2, 0.9], albedo: 0.28, warm: 0.3, frost: 0.45 },
    { shape: 'tooth', r: 46, s: 5060, side: 196, off: 300, rot: [0.4, 1.6, 0.9], albedo: 0.26, warm: 0.1, frost: 0.8 },
    { shape: 'block', r: 34, s: 5200, side: 352, off: 330, rot: [0.7, 0.6, 0.2], albedo: 0.26, warm: 0.4, frost: 0.4 },
    { shape: 'eros', r: 95, s: 6300, side: 24, off: 620, rot: [0.5, 0.5, 0.6], albedo: 0.24, warm: 0.3, frost: 0.2 },
  ],
  // black against the Milky Way on the right; then, because the sun rises nearly straight ahead, bodies that lie below the route for it
  // to rake across, and a shattered one whose pieces stand round the sun
  C: [
    { shape: 'itokawa', r: 165, s: 985, side: 6, off: 272, rot: [0.5, 0.5, 0.2], albedo: 0.045, warm: 0.2, frost: 0.3 },
    { shape: 'tooth', r: 58, s: 1720, side: 205, off: 190, rot: [0.2, 1.2, 0.2], albedo: 0.05, warm: 0.3, frost: 0.55 },
    { shape: 'bennu', r: 140, s: 2230, side: 332, off: 270, rot: [0.5, 0.2, 0.9], albedo: 0.042, warm: 0.2, frost: 0.2 },
    { shape: 'shard', r: 78, s: 3040, side: 24, off: 205, rot: [0.3, 0.7, 0.9], albedo: 0.05, warm: 0.2, frost: 0.6 },
    { shape: 'eros', r: 310, scale: [310, 372, 372], s: 3985, side: 246, off: 318, rot: [0.15, 1.62, 0], albedo: 0.055, warm: 0.3, frost: 0.4 },
    { shape: 'block', r: 40, s: 4430, side: 285, off: 190, rot: [0.4, 0.4, 0.9], albedo: 0.05, warm: 0.3, frost: 0.5 },
    { shape: 'slab', r: 92, s: 4560, side: 8, off: 236, rot: [0.5, 1.9, 0.4], albedo: 0.05, warm: 0.3, frost: 0.5 },
    { shape: 'block', r: 70, s: 4700, side: 80, off: 222, rot: [0.3, 0.9, 0.4], albedo: 0.05, warm: 0.3, frost: 0.5 },
    { shape: 'tooth', r: 62, s: 4480, side: 150, off: 212, rot: [1.3, 0.4, 0.4], albedo: 0.05, warm: 0.3, frost: 0.5 },
    { shape: 'knuckle', r: 48, s: 4800, side: 318, off: 196, rot: [0.3, 2.9, 0.4], albedo: 0.05, warm: 0.3, frost: 0.6 },
    { shape: 'itokawa', r: 190, scale: [190, 215, 215], s: 5040, side: 306, off: 350, rot: [0.1, 1.25, 0], albedo: 0.055, warm: 0.3, frost: 0.45 },
    { shape: 'slab', r: 84, s: 5480, side: 338, off: 456, rot: [1.2, 0.5, 0.4], albedo: 0.05, warm: 0.3, frost: 0.6 },
    { shape: 'knuckle', r: 74, s: 5780, side: 214, off: 480, rot: [0.9, 0.4, 1.4], albedo: 0.05, warm: 0.3, frost: 0.5 },
    { shape: 'bennu', r: 180, s: 6260, side: 350, off: 640, rot: [0.3, 2.9, 0.4], albedo: 0.04, warm: 0.3, frost: 0.3 },
  ],
};
// Directions worth seeing from the route: no rock that looks larger than `small` (radius over distance) may stand in them while
// s is between from and to. In C the sun climbs away from the planet's edge (sky_jupiter.js), so its window follows in three steps.
const WINDOWS = {
  A: [{ dir: [0.3206, 0.1736, -0.9312], cos: 0.925, small: 0.006, from: 0 }],
  B: [{ dir: [-0.071, -0.731, -0.678], cos: 0.80, small: 0.06, from: 0 }],
  C: [
    { dir: [-0.080, 0.079, -0.994], cos: 0.9955, small: 0.004, from: 3000, to: 4200 },
    { dir: [-0.030, 0.110, -0.993], cos: 0.9955, small: 0.004, from: 4000, to: 4700 },
    { dir: [0.065, 0.165, -0.984], cos: 0.994, small: 0.004, from: 4600 },
  ],
};
// large: 15-120 m bodies in drifting clumps; small: 2-12 m; far: a thin scatter out to several kilometres that gives the field its depth
const FIELD = {
  A: { seed: 7, large: 150, small: 900, far: 190, out: 900, flat: 0.5, clumps: 17, tilt: 0.16, albedo: [0.034, 0.088], frost: [0, 0] },
  B: { seed: 19, large: 16, small: 80, far: 46, out: 1000, flat: 0.5, clumps: 5, tilt: 0.12, albedo: [0.16, 0.32], frost: [0.1, 1] },
  C: { seed: 41, large: 52, small: 420, far: 90, out: 1000, flat: 0.6, clumps: 9, tilt: 0.1, albedo: [0.028, 0.06], frost: [0.1, 0.75] },
};
const ANGULAR = 5;                                 // the last shapes, the angular ones, make the small rocks and boulders
const BEFORE = 700, BEYOND = 2400;                 // the field starts this far behind the first mouth and ends this far past the last

// A random point on a shape's finest stored mesh, uniform by area: [x, y, z, nx, ny, nz] in units of the shape's radius.
function surfacePoint(S, R) {
  const P = S.pos, I = S.lods[1].index, n = I.length / 3;
  if (!S.area) {
    S.area = new Float32Array(n); let sum = 0;
    for (let t = 0; t < n; t++) {
      const a = I[t * 3] * 4, b = I[t * 3 + 1] * 4, c = I[t * 3 + 2] * 4, ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2], fx = P[c] - P[a], fy = P[c + 1] - P[a + 1], fz = P[c + 2] - P[a + 2];
      S.area[t] = sum += Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx);
    }
  }
  const want = R() * S.area[n - 1]; let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (S.area[m] < want) lo = m + 1; else hi = m; }
  const [a, b, c] = [0, 1, 2].map((k) => { const j = I[lo * 3 + k] * 4; return [P[j] / 32767, P[j + 1] / 32767, P[j + 2] / 32767]; }), sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  return [...a.map((v, k) => (v + b[k] + c[k]) / 3), ...norm(cross(sub(b, a), sub(c, a)))];
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function toSegment(p, a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], t = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / l));
  return Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t, p[2] - a[2] - d[2] * t);
}

// Distance a sphere at p of radius r keeps from everything that must stay clear, at most 900; negative when it is in the way.
export function createRules(id) {
  const route = ROUTE[id], last = route.length - 1, mouths = [MOUTHS[id].in, MOUTHS[id].out], gates = GATES[id], chords = [];
  for (const end of [...gates, { s: LENGTH[id], pos: MOUTHS[id].out }]) for (const back of [900, 600, 300]) chords.push([routeAt(id, end.s - back).pos, end.pos]);
  // the route runs down -Z all the way, so the nearest point is looked for outwards from the one level with p
  function nearest(p, from, to, best) {
    let i = Math.round((-p[2] / -route[last][2]) * last); i = Math.min(to, Math.max(from, i)); while (i < to && route[i][2] > p[2]) i++; while (i > from && route[i][2] < p[2]) i--;
    for (let k = i; k <= to && p[2] - route[k][2] < best; k++) best = Math.min(best, dist(p, route[k]));
    for (let k = i - 1; k >= from && route[k][2] - p[2] < best; k--) best = Math.min(best, dist(p, route[k]));
    return best;
  }
  return (p, r) => {
    let m = nearest(p, 0, last, r + LANE + 900) - LANE; if (m < r) return m - r;
    if (id === 'B') m = Math.min(m, nearest(p, DOCK[0] / STEP, DOCK[1] / STEP, r + DOCK_CLEAR + 900) - DOCK_CLEAR);
    if (id === MOON.place) m = Math.min(m, dist(p, MOON.centre) - MOON_CLEAR);
    for (const q of mouths) m = Math.min(m, dist(p, q) - CLEAR_RADIUS - 6); for (const g of gates) m = Math.min(m, dist(p, g.pos) - GATE_CLEAR);
    for (const [a, b] of chords) m = Math.min(m, toSegment(p, a, b) - LANE * 0.8);
    return m - r;
  };
}
// Whether a rock would stand before something worth seeing.
export function createViews(id) {
  const eyes = Array.from({ length: Math.floor(LENGTH[id] / 200) }, (_, i) => ({ s: i * 200, pos: routeAt(id, i * 200).pos }));
  return (p, r) => WINDOWS[id].some((w) => eyes.some(({ s, pos: x }) => {
    if (s < w.from || s > w.to) return false; const d = dist(p, x); return r > d * w.small && (p[0] - x[0]) * w.dir[0] + (p[1] - x[1]) * w.dir[1] + (p[2] - x[2]) * w.dir[2] > d * w.cos;
  }));
}

// shapes: as unpacked by rocks_mesh.js. density scales the number of rocks, not their sizes.
export function layoutField(id, shapes, density = 1) {
  const F = FIELD[id], R = rng(F.seed), names = shapes.map((s) => s.name), rocks = [], L = LENGTH[id], rules = createRules(id), hides = createViews(id), sun = norm(PLACES[id].sunDir);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - R())) * Math.cos(6.2831853 * R());
  const powr = (a, b, k) => a * (1 - R() * (1 - (b / a) ** -k)) ** (-1 / k);
  const quat = () => norm([gauss(), gauss(), gauss(), gauss()]), mix = (a) => a[0] + (a[1] - a[0]) * R() ** 1.4, somewhere = () => R() * (L + BEFORE + BEYOND) - BEFORE;
  const color = (albedo, warm) => { const c = [0.99 + 0.11 * warm, 0.99, 0.985 - 0.14 * warm]; return c.map((x) => x * albedo); };
  const add = (o) => { const b = { scale: [o.r, o.r, o.r], spin: 0, axis: [0, 1, 0], seed: R(), frost: 0, parent: null, ...o, shape: names.indexOf(o.shape) }; rocks.push(b); return b; };

  for (const h of HEROES[id]) add({ ...h, pos: beside(id, h.s, h.side, h.off), quat: euler(...h.rot), color: color(h.albedo, h.warm), hero: true });
  const heroes = rocks.slice(), big = rocks.slice();
  const shades = (p, r) => r > 20 && heroes.some((h) => { const d = h.pos.map((x, i) => p[i] - x), t = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2]; return t > 0 && t < 1700 && Math.hypot(d[0] - sun[0] * t, d[1] - sun[1] * t, d[2] - sun[2] * t) < r + h.r * 0.85; });     // heroes stay in the sun
  const squash = (r) => [r, r * (0.78 + 0.22 * R()), r * (0.78 + 0.22 * R())];
  const pick = (r) => names[names.length - 1 - Math.floor(R() * (r < 12 ? ANGULAR : names.length))];
  const spot = (s, x, y) => { const c = lineAt(id, s).pos; return [c[0] + x, c[1] + y * F.flat + x * F.tilt, c[2]]; };
  const loose = (r, p) => ({ shape: pick(r), r, scale: squash(r), pos: p, quat: quat(), color: color(mix(F.albedo), R() * 0.9), frost: mix(F.frost) });

  const centres = Array.from({ length: F.clumps }, () => spot(somewhere(), (R() * 2 - 1) * F.out * 0.7, gauss() * F.out * 0.35));
  for (let n = 0, tries = 0; n < F.large * density && tries < 9000; tries++) {
    const r = powr(17, 110, 1.05), c = centres[Math.floor(R() * centres.length)], a = 6.2831853 * R(), q = LANE + r + F.out * R() ** 1.3;
    const p = R() < 0.55 ? [c[0] + gauss() * 200, c[1] + gauss() * 200 * F.flat, c[2] + gauss() * 260] : spot(somewhere(), Math.cos(a) * q, Math.sin(a) * q);
    if (rules(p, r) < 0 || !big.every((b) => dist(p, b.pos) > r + b.r + 14) || hides(p, r) || shades(p, r)) continue;
    big.push(add({ ...loose(r, p), spin: R() < 0.35 ? (0.9 + R() * 2.2) / r : 0, axis: norm([gauss(), gauss(), gauss()]) })); n++;
  }
  for (let n = 0, tries = 0; n < F.small * density && tries < 20000; tries++) {
    const r = powr(2, 12, 1.9), u = R(); let p;
    if (u < 0.45) { const h = big[Math.floor(R() * big.length)], d = norm([gauss(), gauss() * 0.6, gauss()]), q = h.r * (1.06 + 0.9 * R() ** 1.6) + r; p = h.pos.map((x, i) => x + d[i] * q); }                 // halo of spall round the big ones
    else if (u < 0.86) p = beside(id, R() * (L + 600), 360 * R(), LANE + 2 + r + 300 * R() ** 1.5);                                                                                                        // seen going past from the route
    else { const c = centres[Math.floor(R() * centres.length)]; p = [c[0] + gauss() * 260, c[1] + gauss() * 120, c[2] + gauss() * 300]; }
    if (rules(p, r) < 0 || hides(p, r) || !big.every((b) => dist(p, b.pos) > r + b.r * 0.94)) continue;
    add({ ...loose(r, p), spin: R() < 0.5 ? 0.04 + 0.3 * R() ** 2 : 0, axis: norm([gauss(), gauss(), gauss()]) }); n++;
  }
  for (let n = 0, tries = 0; n < F.far * density && tries < 4000; tries++) {
    const r = powr(18, 170, 1.3), a = 6.2831853 * R(), q = 2300 + 5200 * R() ** 0.8, p = [Math.cos(a) * q * 0.9, gauss() * F.out * 0.35 + Math.cos(a) * q * F.tilt, Math.sin(a) * q - L / 2];
    if (rules(p, r) < 600 || hides(p, r * 0.7)) continue;
    add({ ...loose(r, p), far: true }); n++;
  }
  // loose boulders resting on the big static bodies, part sunk, gathered in drifts; each list runs from large to small.
  for (const h of rocks.slice()) {
    if (h.r < 42 || h.spin || h.far) continue;
    const S = shapes[h.shape], n = Math.round((h.hero ? 1000 : 150) * density), top = Math.min(10, h.r * 0.06), f = [0, 0, 0].map(() => R() * 6.28);
    const sizes = Array.from({ length: n }, () => powr(1.1, top, 1.25)).sort((x, y) => y - x);
    for (const r of sizes) {
      let a; for (let k = 0; k < 6; k++) { a = surfacePoint(S, R); if (Math.sin(a[0] * 7 + f[0]) + Math.sin(a[1] * 8 + f[1]) + Math.sin(a[2] * 7 + f[2]) > R() * 2.4 - 1.2) break; }
      const nrm = norm([a[3] / h.scale[0], a[4] / h.scale[1], a[5] / h.scale[2]]), sink = r * (0.32 * R() - 0.06), at = rotate(h.quat, [0, 1, 2].map((k) => a[k] * h.scale[k] - nrm[k] * sink)), t = 0.75 + 0.75 * R() ** 1.5;
      rocks.push({ shape: names.length - 1 - Math.floor(R() * ANGULAR), r, scale: squash(r), pos: at.map((x, k) => x + h.pos[k]), quat: quat(), color: h.color.map((x) => x * t), spin: 0, axis: [0, 1, 0], seed: R(), frost: h.frost, parent: h });
    }
  }
  return rocks;
}

// Collision spheres, kept within about a twentieth of the size of a rock from its skin. Rocks that the ship will not meet get a coarser set.
// A spinning rock remembers where on it they sit, so that they can turn with it.
export function collidersFor(id, rocks, shapes) {
  const out = [], route = ROUTE[id];
  for (const k of rocks) {
    if (k.parent || k.far) continue;
    const g = Math.cbrt(k.scale[0] * k.scale[1] * k.scale[2]), near = k.r > 14 && route.some((p) => dist(p, k.pos) < k.r + 350), fit = shapes[k.shape].spheres.slice(0, k.r > 14 ? (near ? 22 : 8) : 2);
    const balls = fit.map((s) => { const at = [s[0] * k.scale[0], s[1] * k.scale[1], s[2] * k.scale[2]], c = rotate(k.quat, at), ball = { x: k.pos[0] + c[0], y: k.pos[1] + c[1], z: k.pos[2] + c[2], r: s[3] * g }; out.push(ball); return { at, ball }; });
    if (near) k.balls = balls;
  }
  return out;
}
