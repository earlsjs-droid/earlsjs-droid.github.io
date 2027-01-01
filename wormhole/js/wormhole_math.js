// Light and travel through the wormhole. No three.js, no DOM: runs in node.
//
//   ds^2 = -dt^2 + dl^2 + r(l)^2 dOmega^2
//   r = rho                                         for |l| <= a    (the throat, a short cylinder)
//   r = rho + M (x atan x - ln(1 + x^2) / 2)        for |l| >  a,   x = 2 (|l| - a) / (pi M)
//
// after James, von Tunzelmann, Franklin and Thorne, "Visualizing Interstellar's Wormhole" (2015), eqs 5a-c.
// l > 0 is place A, l < 0 is place B. A ray stays in one plane through the centre and keeps b = r sin(psi), psi being
// its angle from the radial direction, so the angle it sweeps about the centre is
//   phi = integral of b dl / (r^2 cos psi) = integral of d psi / r'(l)   at r = b / sin psi,
// which, unlike the first form, is regular at the turning point.
import { WH, Q } from './config.js';

const { rho, a } = WH;
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
export const M = WH.W / 1.42953;            // W: how far r grows from the throat to where the embedded surface slopes at 45 degrees
const HALF_PI = Math.PI / 2;

// ---------------------------------------------------------------- shape
const flare = (x) => x * Math.atan(x) - 0.5 * Math.log1p(x * x);
export function radius(l) { const s = Math.abs(l) - a; return s <= 0 ? rho : rho + M * flare((2 * s) / (Math.PI * M)); }
export function slope(l) { const s = Math.abs(l) - a; return s <= 0 ? 0 : Math.atan((2 * s) / (Math.PI * M)) / HALF_PI; }

function solveFlare(y2, x = Math.max(Math.SQRT2 * Math.sqrt(y2), y2 / HALF_PI)) {     // flare(x) = y2
  if (y2 <= 0) return 0;
  for (let i = 0; i < 40; i++) { const dx = (flare(x) - y2) / Math.atan(x); x -= dx; if (Math.abs(dx) < 1e-13 * x) break; }
  return x;
}

// Flat-looking distance from the mouth's centre <-> |l|. Outside it is the circumferential radius, which is what makes the
// bent rays join up with ordinary perspective; inside, where r is constant, it runs on linearly so that it can be inverted.
export function distanceFromL(l) { const m = Math.abs(l); return m <= a ? rho - a + m : radius(m); }
export function lFromDistance(d, place = 'A') {
  const m = d <= rho ? Math.max(0, d - rho + a) : a + HALF_PI * M * solveFlare((d - rho) / M);
  return place === 'B' ? -m : m;
}

// The pictures seen through the wormhole are taken from the mouth's centre, real geometry from wherever the camera is. So that one can
// turn into the other without rocks jumping, near a mouth the scene is drawn from a point that closes in on the centre: add this to
// the position of the camera, and of anything that travels with it, before drawing (pos is measured from the mouth's centre). Nothing solid is within CLEAR_RADIUS to give it away.
export function eyeShift(l, pos) { const k = smooth(a, a + 200, Math.abs(l)) - 1; return [pos[0] * k, pos[1] * k, pos[2] * k]; }

// ---------------------------------------------------------------- crossing from one place to the other
const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
// Angular position n on one mouth is Q n on the other.
export const mapDir = (n) => [Q[0] * n[0], Q[1] * n[1], Q[2] * n[2]];
// A vector at n. "Away from this mouth" becomes "towards the other one", hence the flip of the radial part. Q is a
// reflection and so is the flip, so the two together are a rotation and nothing comes out mirrored.
export function mapVec(n, v) { const k = 2 * dot(v, n); return [Q[0] * (v[0] - k * n[0]), Q[1] * (v[1] - k * n[1]), Q[2] * (v[2] - k * n[2])]; }
export function mapQuat(n, q) {
  const X = mapVec(n, [1, 0, 0]), Y = mapVec(n, [0, 1, 0]), Z = mapVec(n, [0, 0, 1]);
  const t = X[0] + Y[1] + Z[2]; let r;
  if (t > 0) { const s = 2 * Math.sqrt(t + 1); r = [(Y[2] - Z[1]) / s, (Z[0] - X[2]) / s, (X[1] - Y[0]) / s, s / 4]; }
  else if (X[0] > Y[1] && X[0] > Z[2]) { const s = 2 * Math.sqrt(1 + X[0] - Y[1] - Z[2]); r = [s / 4, (Y[0] + X[1]) / s, (Z[0] + X[2]) / s, (Y[2] - Z[1]) / s]; }
  else if (Y[1] > Z[2]) { const s = 2 * Math.sqrt(1 + Y[1] - X[0] - Z[2]); r = [(Y[0] + X[1]) / s, s / 4, (Z[1] + Y[2]) / s, (Z[0] - X[2]) / s]; }
  else { const s = 2 * Math.sqrt(1 + Z[2] - X[0] - Y[1]); r = [(Z[0] + X[2]) / s, (Z[1] + Y[2]) / s, s / 4, (X[1] - Y[0]) / s]; }
  const [x, y, z, w] = r, [i, j, k, u] = q;
  return [w * i + x * u + y * k - z * j, w * j - x * k + y * u + z * i, w * k + x * j - y * i + z * u, w * u - x * i - y * j - z * k];
}

// ---------------------------------------------------------------- rays
// Excess of 1/r' over its flat value, as a function of r, tabulated as y (1/r' - 1) against ln(1 + y), y^2 = (r - rho) / M.
const GN = 4096, GMAX = 14, excess = new Float64Array(GN + 2);
{
  let x = 0;
  excess[0] = HALF_PI / Math.SQRT2;
  for (let i = 1; i < GN + 2; i++) { const y = Math.expm1((i / GN) * GMAX); x = solveFlare(y * y, i > 1 ? Math.max(x, 1e-9) : undefined); excess[i] = y * (HALF_PI / Math.atan(x) - 1); }
}
function bend(dr) {                          // dr = r - rho
  const y = Math.sqrt(Math.max(dr, 1e-18) / M), u = Math.min(GN, Math.log1p(y) * (GN / GMAX)), i = u | 0, f = u - i;
  return (excess[i] * (1 - f) + excess[i + 1] * f) / y;
}

const NODES = 16, gx = new Float64Array(NODES), gw = new Float64Array(NODES);           // Gauss-Legendre on [0, 1]
for (let i = 0; i < NODES; i++) {
  let z = Math.cos((Math.PI * (i + 0.75)) / (NODES + 0.5)), dp = 1;
  for (let k = 0; k < 50; k++) {
    let p = 1, q = 0;
    for (let j = 1; j <= NODES; j++) { const t = q; q = p; p = ((2 * j - 1) * z * q - (j - 1) * t) / j; }
    dp = (NODES * (z * p - q)) / (z * z - 1); const dz = p / dp; z -= dz; if (Math.abs(dz) < 1e-15) break;
  }
  gx[i] = (1 - z) / 2; gw[i] = 1 / ((1 - z * z) * dp * dp);
}

// Each integral below is the bending along one leg, the swept angle minus what flat space would give. gap = 1 - b / rho is
// passed separately because it is what matters near the critical ray and b itself has lost it to rounding.
// Leg that reaches the throat (b < rho), from psi1 to psi2 measured back from the throat angle psiT = asin(b / rho):
function legToThroat(gap, x1, x2) {
  const c = Math.sqrt(gap * (2 - gap)), s = 1 - gap; if (s <= 0) return 0;
  const t1 = Math.acosh(1 + x1 / c), t2 = Math.acosh(1 + x2 / c), n = t2 - t1; let sum = 0;
  for (let i = 0; i < NODES; i++) {
    const t = t1 + n * gx[i], h = Math.sinh(t / 2), x = 2 * c * h * h, sh = Math.sin(x / 2), down = s * 2 * sh * sh + c * Math.sin(x);     // sin psiT - sin psi
    sum += gw[i] * c * Math.sinh(t) * bend((rho * down) / Math.max(s - down, 1e-12));
  }
  return sum * n;
}
// Leg that stays on one side (b > rho), psi from 0 to theta, through the turning point at 90 degrees when theta is larger:
function legOutside(over, theta) {           // over = b / rho - 1
  const e = Math.sqrt((2 * over) / (1 + over)), t1 = Math.asinh(-HALF_PI / e), t2 = Math.asinh((theta - HALF_PI) / e), n = t2 - t1; let sum = 0;
  for (let i = 0; i < NODES; i++) {
    const t = t1 + n * gx[i], x = e * Math.sinh(t), h = Math.sin(x / 2), c = Math.max(1 - 2 * h * h, 1e-12);
    sum += gw[i] * e * Math.cosh(t) * bend(rho * (over + 2 * h * h) / c);
  }
  return sum * n;
}

const throatAngle = (gap) => HALF_PI - 2 * Math.asin(Math.sqrt(Math.max(gap, 0) / 2));
// Ray that goes through: l is signed towards the camera's own side, psi its angle from straight in.
function sweepFar(l, gap, psi) {
  const pt = throatAngle(gap), c = Math.sqrt(gap * (2 - gap)), inside = Math.abs(l) < a;
  const far = legToThroat(gap, 0, pt) + pt;
  return inside ? ((l + a) * (1 - gap)) / (rho * c) + far : (2 * a * (1 - gap)) / (rho * c) + far + legToThroat(gap, 0, Math.max(0, pt - psi)) + Math.max(0, pt - psi);
}
// Ray that stays: bending only, theta its angle from straight out.
function bendNear(l, gap, theta) {
  if (Math.abs(l) < a) { const c = Math.sqrt(gap * (2 - gap)); return ((a - l) * (1 - gap)) / (rho * c) + legToThroat(gap, 0, throatAngle(gap)); }
  if (gap > 0) { const pt = throatAngle(gap); return legToThroat(gap, Math.max(0, pt - theta), pt); }
  return legOutside(-gap, theta);
}

const sinCrit = (l) => rho / radius(l);
const kCrit = (l) => { const s = sinCrit(l); return s / (1 + Math.sqrt(1 - s * s)); };      // tan of half the mouth's angular radius
export const mouthAngle = (l) => Math.asin(sinCrit(l));                                    // angular radius of the mouth seen from outside

// The exact answer for one ray. l is signed towards the side the camera is on, theta is measured from straight away from the
// mouth (so pi is straight in). far: it comes out in the other place. phi: swept angle, i.e. it leaves towards cos(phi) n + sin(phi) t.
export function trace(l, theta) {
  const k = Math.tan((Math.PI - theta) / 2), kc = kCrit(l), gap = gapAt(k / kc, kc);
  return k < kc ? { far: true, phi: sweepFar(l, gap, Math.PI - theta) } : { far: false, phi: theta + bendNear(l, gap, theta) };
}
// 1 - b / rho for a ray at k = x kc, without cancellation
const gapAt = (x, kc) => ((1 - x) * (1 - kc * kc * x)) / (1 + kc * kc * x * x);

// ---------------------------------------------------------------- lookup table
// Rays are indexed by x = k / kc, k = tan(half the angle from straight in), x = 1 being the critical ray that circles the throat
// for ever. The swept angle diverges logarithmically there, so the columns are even in z = -ln(1 - x) for rays that go through
// and z = ln(x - 1) for those that stay: a straight line near the rim, and as many columns per octave as anywhere else.
export const LUT = { N: 384, farMax: 9, nearMin: -9, nearMax: 10.5 };
const ROWS = 96, S0 = 0.3, H = Math.log(1 + 9000 / S0) / (ROWS - 2), { N } = LUT;
const rowL = (i) => (i === 0 ? 0 : a + S0 * Math.expm1(H * (i - 1)));

let table = null;
function buildTable() {
  table = { far: [], near: [] };
  for (let i = 0; i < ROWS; i++) {
    const l = rowL(i), kc = kCrit(l), F = new Float64Array(N), G = new Float64Array(N);
    for (let j = 0; j < N; j++) {
      const u = j / (N - 1), e = Math.exp(-u * LUT.farMax), x = -Math.expm1(-u * LUT.farMax);
      F[j] = j ? sweepFar(l, (e * (1 - kc * kc * x)) / (1 + kc * kc * x * x), 2 * Math.atan(kc * x)) : 0;
      const d = Math.exp(LUT.nearMin + u * (LUT.nearMax - LUT.nearMin)), X = 1 + d;
      G[j] = bendNear(l, (-d * (1 - kc * kc * X)) / (1 + kc * kc * X * X), 2 * Math.atan(1 / (kc * X)));
    }
    table.far.push(F); table.near.push(G);
  }
}

// Beyond this many mouth radii the last fraction of a degree of bending is faded out, so that the rest of the picture is copied
// untouched. Close to the mouth, where the bending fills the view, nothing is faded.
export const REACH = 8;
const reachOf = (l) => { const r = radius(l) / rho; return 1e5 ** (1 - smooth(1.05, 3.5, r)) * REACH; };

// Writes the two rows for a camera at l (signed towards its own side) as [value, slope per column] pairs: row 0 the swept angle of
// rays that go through, row 1 the bending of rays that stay. Returns what the shader needs beside them.
export function lensRow(l, out) {
  if (!table) buildTable();
  const m = Math.max(l, -a), v = lensRow.tmp ??= [new Float64Array(N), new Float64Array(N)];
  if (m < a) {                                                            // inside, everything is linear in l
    const f = m / a; for (const [T, o] of [[table.far, v[0]], [table.near, v[1]]]) for (let j = 0; j < N; j++) o[j] = T[0][j] + (T[1][j] - T[0][j]) * f;
  } else {
    const u = Math.min(ROWS - 2.001, Math.log1p((m - a) / S0) / H), i = Math.floor(u) + 1, f = u - i + 1;
    const i0 = Math.max(1, i - 1), i3 = Math.min(ROWS - 1, i + 2), f2 = f * f, f3 = f2 * f;
    const w1 = 2 * f3 - 3 * f2 + 1, w2 = 1 - w1, d1 = f3 - 2 * f2 + f, d2 = f3 - f2;
    for (const [T, o] of [[table.far, v[0]], [table.near, v[1]]]) {
      const A = T[i0], B = T[i], C = T[i + 1], D = T[i3], g1 = i0 === i ? 1 : 0.5, g2 = i3 === i + 1 ? 1 : 0.5;
      for (let j = 0; j < N; j++) o[j] = w1 * B[j] + w2 * C[j] + d1 * g1 * (C[j] - A[j]) + d2 * g2 * (D[j] - B[j]);
    }
  }
  const reach = reachOf(m), kc = kCrit(m);
  if (reach < 1e4) for (let j = 0; j < N; j++) {
    const x = 1 + Math.exp(LUT.nearMin + (j / (N - 1)) * (LUT.nearMax - LUT.nearMin)); v[1][j] *= 1 - smooth(reach * 0.5, reach, x);
  }
  for (let r = 0; r < 2; r++) for (let j = 0; j < N; j++) {
    const w = v[r], k = 2 * (r * N + j); out[k] = w[j];
    out[k + 1] = j === 0 ? w[1] - w[0] : j === N - 1 ? w[j] - w[j - 1] : (w[j + 1] - w[j - 1]) / 2;
  }
  return { rc: radius(m), kc, reach };
}

// What the shader does with those rows, for the tests.
export function lookup(row, out, theta) {
  const k = Math.tan((Math.PI - theta) / 2), x = k / row.kc, far = x < 1, L = LUT;
  const u = Math.min(1, Math.max(0, far ? -Math.log(1 - x) / L.farMax : (Math.log(x - 1) - L.nearMin) / (L.nearMax - L.nearMin))) * (N - 1);
  const i = Math.min(N - 2, Math.floor(u)), f = u - i, o = 2 * ((far ? 0 : N) + i), f2 = f * f, f3 = f2 * f;
  const p = (2 * f3 - 3 * f2 + 1) * out[o] + (3 * f2 - 2 * f3) * out[o + 2] + (f3 - 2 * f2 + f) * out[o + 1] + (f3 - f2) * out[o + 3];
  return { far, phi: far ? p : theta + p };
}
