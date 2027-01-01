// Moving through the wormholes. No three.js, no DOM: runs in node.
// A point is { place, mouth, l, n, x }: which place it is in and which of that place's two mouths it is measured from, its
// proper distance l >= 0 from the middle of that mouth's throat (the throat wall is at l = a), the unit direction n from the
// mouth's centre, and its place coordinates x = centre + n * distanceFromL(l).
import { WH } from './config.js';
import { MOUTHS, beyond, nearestMouth } from './track.js';
import { radius, slope, distanceFromL, lFromDistance, mapDir, mapVec, mapQuat } from './wormhole_math.js';

const { a } = WH;

// Space counts as flat beyond FLAT; between BLEND and FLAT the slope eases to exactly 1, so that ordinary flying
// is plain Euclidean motion and there is no seam where the curved part begins.
const BLEND = a + 50, FLAT = a + 130;
const grade = (l) => { const s = slope(l), t = Math.min(1, Math.max(0, (l - BLEND) / (FLAT - BLEND))); return s + (1 - s) * t * t * (3 - 2 * t); };

export const qmul = (p, q) => [
  p[3] * q[0] + p[0] * q[3] + p[1] * q[2] - p[2] * q[1], p[3] * q[1] - p[0] * q[2] + p[1] * q[3] + p[2] * q[0],
  p[3] * q[2] + p[0] * q[1] - p[1] * q[0] + p[2] * q[3], p[3] * q[3] - p[0] * q[0] - p[1] * q[1] - p[2] * q[2]];
export const qnorm = (q) => { const k = 1 / Math.hypot(q[0], q[1], q[2], q[3]); return [q[0] * k, q[1] * k, q[2] * k, q[3] * k]; };
export const qrot = (q, v) => {
  const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
export const qaxis = (x, y, z, angle) => { const s = Math.sin(angle / 2); return [x * s, y * s, z * s, Math.cos(angle / 2)]; };

// The same spot measured from the other mouth of its place, or from the given one.
export function measure(p, mouth) {
  const c = MOUTHS[p.place][mouth], r = [p.x[0] - c[0], p.x[1] - c[1], p.x[2] - c[2]], d = Math.max(Math.hypot(r[0], r[1], r[2]), 1e-6);
  p.mouth = mouth; p.l = lFromDistance(d); p.n = [r[0] / d, r[1] / d, r[2] / d]; return p;
}
export const point = (place, x) => measure({ place, x: [...x] }, nearestMouth(place, x));
export const clonePoint = (p) => ({ place: p.place, mouth: p.mouth, l: p.l, n: [...p.n], x: [...p.x] });

const other = { in: 'out', out: 'in' }, SWITCH = 1000;     // metres from a mouth before the other one may take over: the mouths are more than 5 km apart
function regard(p) {
  if (p.l < SWITCH) return;
  const c = MOUTHS[p.place][other[p.mouth]], d = Math.hypot(p.x[0] - c[0], p.x[1] - c[1], p.x[2] - c[2]); if (d > SWITCH && d < p.l - 100) measure(p, other[p.mouth]);
}

// The lens pass draws one mouth: in open space that is the one the camera looks towards (f: its heading), so that the next
// bubble shows from afar, and close to a mouth always that one.
export function mouthInView(p, f) {
  const c = MOUTHS[p.place], to = (m) => { const d = [c[m][0] - p.x[0], c[m][1] - p.x[1], c[m][2] - p.x[2]], far = Math.hypot(d[0], d[1], d[2]); return far < 300 ? 2 : (d[0] * f[0] + d[1] * f[1] + d[2] * f[2]) / far; };
  return to('out') > to('in') ? 'out' : 'in';
}

// Moves p along the straightest path that starts as the vector `by`, through the throat if it leads there, and
// returns the rotation that carries every vector and orientation along with it (null when nothing turned).
export function advance(p, by) {
  let left = Math.hypot(by[0], by[1], by[2]); if (left < 1e-12) return null;
  if (p.l - left > FLAT) {
    p.x[0] += by[0]; p.x[1] += by[1]; p.x[2] += by[2]; measure(p, p.mouth); regard(p); return null;
  }
  const u = [by[0] / left, by[1] / left, by[2] / left], n = p.n; let R = [0, 0, 0, 1], d = radius(p.l);
  while (left > 1e-9) {
    const h = Math.min(left, 0.5); left -= h;
    const ur = u[0] * n[0] + u[1] * n[1] + u[2] * n[2], tx = u[0] - ur * n[0], ty = u[1] - ur * n[1], tz = u[2] - ur * n[2], t = Math.hypot(tx, ty, tz);
    const inner = Math.abs(p.l + ur * h * 0.5), g = grade(inner), stretch = g / Math.max(slope(inner), 1e-9), sh = inner <= a ? 1 : stretch;
    p.l += (ur * h + (g * t * t * h * h) / (2 * d)) * sh;
    const dm = radius(p.l - ur * h * 0.5);
    if (t > 1e-9) {
      const ax = (n[1] * tz - n[2] * ty) / t, ay = (n[2] * tx - n[0] * tz) / t, az = (n[0] * ty - n[1] * tx) / t, th = (t * h) / dm;
      const nn = qrot(qaxis(ax, ay, az, th), n), k = 1 / Math.hypot(...nn); n[0] = nn[0] * k; n[1] = nn[1] * k; n[2] = nn[2] * k;
      if (g < 1) { const r = qaxis(ax, ay, az, (1 - g) * th), v = qrot(r, u); u[0] = v[0]; u[1] = v[1]; u[2] = v[2]; R = qmul(r, R); }
    }
    if (p.l < 0) {
      const v = mapVec(n, u), m = mapDir(n); R = mapQuat(n, R); for (let k = 0; k < 3; k++) { u[k] = v[k]; n[k] = m[k]; }
      p.l = -p.l; ({ place: p.place, mouth: p.mouth } = beyond(p.place, p.mouth));
    }
    d = radius(p.l);
  }
  d = distanceFromL(p.l);
  const c = MOUTHS[p.place][p.mouth]; p.x[0] = c[0] + n[0] * d; p.x[1] = c[1] + n[1] * d; p.x[2] = c[2] + n[2] * d;
  return qnorm(R);
}
