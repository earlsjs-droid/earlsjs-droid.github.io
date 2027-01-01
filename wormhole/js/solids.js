// The moon as the game feels it: where its rock is, what the sun reaches and how the lamps light something inside.
// Pure arithmetic on small tables (assets/moon/solid.bin), so it also runs in node. Points are [x, y, z] or { x, y, z }.
import { MOON, ROUTE, STEP, routeAt } from './track.js';

const { sin, cos, atan2, hypot, sqrt, max, min, floor, abs, PI } = Math, TAU = 2 * PI;
const smooth = (a, b, v) => { const t = min(1, max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const smax = (a, b, k) => { const h = max(0, 1 - abs(a - b) / k); return max(a, b) + h * h * k * 0.25; };
const xyz = (p) => (p.length === 3 ? p : [p.x, p.y, p.z]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function createSolids(buffer) {
  const view = new DataView(buffer), size = view.getUint32(0, true), H = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size))), at = 4 + size, { n, ms, mt } = H;
  const ground = new Uint16Array(buffer.slice(at, at + 12 * n * n)), wall = new Uint8Array(buffer, at + 12 * n * n, ms * mt), C = H.centre, S = H.sun;
  const k0 = max(1, floor(H.s[0] / STEP) - 8), k1 = min(ROUTE[MOON.place].length - 3, floor(H.s[1] / STEP) + 8), R = ROUTE[MOON.place];

  // Ground level along a direction from the centre
  function level(x, y, z) {
    let f = 0, w = -1; for (let k = 0; k < 6; k++) { const W = H.faces[k][2], d = x * W[0] + y * W[1] + z * W[2]; if (d > w) { w = d; f = k; } }
    const [U, V] = H.faces[f], g = (A) => min(n - 1.001, max(0, (atan2(x * A[0] + y * A[1] + z * A[2], w) / H.ext * 0.5 + 0.5) * n - 0.5)), u = g(U), v = g(V), i = floor(u), j = floor(v), a = u - i, b = v - j, o = f * n * n + j * n + i;
    return ((ground[o] * (1 - a) + ground[o + 1] * a) * (1 - b) + (ground[o + n] * (1 - a) + ground[o + n + 1] * a) * b) / 64;
  }
  // Tunnel coordinates: metres of route, angle and distance from the middle line. The line is a cubic through the route's points.
  const T = [0, 0, 0], c = [0, 0, 0], tube = { s: 0, angle: 0, off: 1e9 };
  function locate(x) {
    let best = Infinity, k = k0; for (let i = k0; i <= k1; i++) { const p = R[i], d = (p[0] - x[0]) ** 2 + (p[1] - x[1]) ** 2 + (p[2] - x[2]) ** 2; if (d < best) { best = d; k = i; } }
    let f = 0; for (let it = 0; it < 3; it++) {
      if (f < 0 && k > k0) { k--; f += 1; } else if (f > 1 && k < k1) { k++; f -= 1; }
      const a = R[k - 1], b = R[k], d = R[k + 1], e = R[k + 2]; let num = 0, den = 0;
      for (let q = 0; q < 3; q++) { const m0 = (d[q] - a[q]) / 2, m1 = (e[q] - b[q]) / 2, h = d[q] - b[q], A = m0 + m1 - 2 * h, B = 3 * h - 2 * m0 - m1; c[q] = ((A * f + B) * f + m0) * f + b[q]; T[q] = (3 * A * f + 2 * B) * f + m0; num += (x[q] - c[q]) * T[q]; den += T[q] * T[q]; }
      f += num / den;
    }
    const l = hypot(...T); T[0] /= l; T[1] /= l; T[2] /= l; const g = hypot(T[0], T[2]), rx = -T[2] / g, rz = T[0] / g, dx = x[0] - c[0], dy = x[1] - c[1], dz = x[2] - c[2], a = dx * rx + dz * rz, b = dx * -rz * T[1] + dy * (rz * T[0] - rx * T[2]) + dz * rx * T[1];
    tube.s = (k + f) * STEP; tube.angle = atan2(b, a); tube.off = hypot(a, b); return tube;
  }
  function radius(s, angle) {
    const u = min(ms - 1.001, max(0, ((s - H.s[0]) / (H.s[1] - H.s[0])) * ms - 0.5)), v = (((angle / TAU) % 1 + 1) % 1) * mt - 0.5 + mt, i = floor(u), j = floor(v), a = u - i, b = v - j, p = i * mt, q = p + mt, j0 = j % mt, j1 = (j + 1) % mt;
    return H.r0 + ((wall[p + j0] * (1 - b) + wall[p + j1] * b) * (1 - a) + (wall[q + j0] * (1 - b) + wall[q + j1] * b) * a) / H.rk;
  }
  const across = (x) => { const q = [x[0] - H.beam[0], x[1] - H.beam[1], x[2] - H.beam[2]]; return { a: dot(q, H.sx), b: dot(q, H.sy), t: dot(q, S) }; };
  function cone(t) { const k = min(H.cone.length - 1.001, max(0, (t / H.coneTop) * (H.cone.length - 1))), i = floor(k); return H.cone[i] + (H.cone[i + 1] - H.cone[i]) * (k - i); }

  function free(p) {
    const x = xyz(p), dx = x[0] - C[0], dy = x[1] - C[1], dz = x[2] - C[2], d = hypot(dx, dy, dz); if (d > 620) return d - 505;
    let f = d < 1 ? -400 : (d - level(dx / d, dy / d, dz / d)) * 0.8;
    const t = locate(x); if (t.off < 75) f = smax(f, (radius(t.s, t.angle) - t.off) * 0.92, 6);
    const b = across(x); if (b.t > 20 && b.t < H.coneTop) { const o = hypot(b.a, b.b); if (o < 70) f = smax(f, (cone(b.t) - o) * 0.95, 4); }
    return f;
  }
  // Moves a ball of radius r out of the rock along the slope of the free space.
  function push(p, r) {
    const x = [...xyz(p)]; let f = free(x); if (f >= r) return null;
    let normal = [0, 1, 0]; const e = 1.2;
    for (let i = 0; i < 6 && f < r - 0.01; i++) {
      const g = [0, 1, 2].map((k) => { const a = [...x], b = [...x]; a[k] += e; b[k] -= e; return (free(a) - free(b)) / (2 * e); }), l = hypot(...g); if (l < 1e-4) break;
      normal = g.map((v) => v / l); const go = (r - f) / max(l, 0.5); for (let k = 0; k < 3; k++) x[k] += normal[k] * go; f = free(x);
    }
    return { pos: x, normal };
  }
  function enclosed(p) { const t = locate(xyz(p)); return t.off > 80 ? 0 : smooth(H.ends[0], H.ends[0] + 60, t.s) * smooth(H.ends[1], H.ends[1] - 60, t.s) * smooth(12, -4, t.off - radius(t.s, t.angle)); }

  const beamEdge = (a) => H.rho + 2.6 * sin(2 * a + 0.7) + 1.5 * sin(3 * a + 2.1) + 0.9 * sin(5 * a + 0.4) + 0.5 * sin(9 * a);
  function sunVisible(p) {
    const x = xyz(p), dx = x[0] - C[0], dy = x[1] - C[1], dz = x[2] - C[2], ahead = -(dx * S[0] + dy * S[1] + dz * S[2]), d2 = dx * dx + dy * dy + dz * dz; if (d2 - ahead * ahead > 520 * 520 || (ahead < 0 && d2 > 520 * 520)) return 1;
    const t = locate(x), inside = t.off < 60 && t.s > H.ends[0] && t.s < H.ends[1] && t.off < radius(t.s, t.angle) + 4;
    if (inside) {
      const b = across(x), o = hypot(b.a, b.b), beam = b.t > -75 && b.t < 110 ? smooth(1.5, -1.5, o - beamEdge(atan2(b.b, b.a))) : 0;
      // through the near mouth: where the ray to the sun leaves the plane of the cut rock
      return max(beam, t.s < H.ends[0] + 120 ? mouth(x) : 0);
    }
    let clear = 1; for (let i = 0, k = 4; i < 48 && k < 1100; i++) {       // a walk toward the sun, over the ground outside
      const a = dx + S[0] * k, b = dy + S[1] * k, e = dz + S[2] * k, d = hypot(a, b, e); if (d > 520 && k > ahead) break; const h = d > 520 ? d - 500 : d - level(a / d, b / d, e / d); clear = min(clear, 0.5 + h / (4 + 0.02 * k)); if (clear <= 0) return 0; k += min(60, max(5, h * 0.7));
    }
    return smooth(0, 1, clear);
  }
  const M = routeAt(MOON.place, H.ends[0]);
  function mouth(x) { const den = -dot(M.dir, S), h = (x[0] - M.pos[0]) * M.dir[0] + (x[1] - M.pos[1]) * M.dir[1] + (x[2] - M.pos[2]) * M.dir[2], k = h / den, q = [0, 1, 2].map((i) => x[i] + S[i] * k - M.pos[i]); return h < 0 ? 1 : smooth(1.5, -1.5, hypot(...q) - H.mouth + 1.5); }

  // Adds the light of the work lamps and of the sunlit rock under the skylight, as it falls on something at p: irradiance, and where most of it comes from.
  const state = { flicker: 1, sun: [10, 10, 10] }, LAMP = [1, 0.6, 0.27], patch = [0, 1, 2].map((k) => H.beam[k] - S[k] * 54);
  function lampLight(p, out) {
    const x = xyz(p), { color, dir } = out, e = enclosed(x), t = tube.s, near = e > 0 || (tube.off < 45 && t > H.ends[0] - 60 && t < H.ends[1] + 90); if (!near) return out;
    let w = (color.r + color.g + color.b) / 3, v = [dir.x * w, dir.y * w, dir.z * w]; const add = (d, E, c) => { color.r += E * c[0]; color.g += E * c[1]; color.b += E * c[2]; const g = E * (c[0] + c[1] + c[2]) / 3; w += g; for (let k = 0; k < 3; k++) v[k] += d[k] * g; };
    for (const l of H.lamps) { if (l[3]) continue; const d = [l[0] - x[0], l[1] - x[1], l[2] - x[2]], q = dot(d, d); if (q > 190 * 190) continue; const r = sqrt(q); add(d.map((c) => c / r), (H.lampPower * (l[4] ? state.flicker : 1) / (q + 6)) * smooth(190, 90, r), LAMP); }
    const d = [patch[0] - x[0], patch[1] - x[1], patch[2] - x[2]], q = dot(d, d), r = sqrt(q); add(d.map((c) => c / r), (75 / (q + 320)) * smooth(260, 120, r), state.sun);
    color.r += 0.012 * e; color.g += 0.008 * e; color.b += 0.005 * e;
    const l = hypot(...v) || 1; dir.x = v[0] / l; dir.y = v[1] / l; dir.z = v[2] / l; return out;
  }
  return { free, push, enclosed, sunVisible, lampLight, state, radius, locate: (p) => ({ ...locate(xyz(p)) }), head: H };
}
