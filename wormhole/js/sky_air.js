// Earth's air, solved once at load. The camera's height and the sun's direction are fixed, so everything the
// shader needs is a function of two numbers: how high the sight line passes, and its bearing from the sun.
// Pure: no three.js, runs in node. Lengths in km, coefficients per km.
const RB = 6371, TOP = 90, RT = RB + TOP;
const RAY = [0.0039, 0.0094, 0.0236], MIE = 0.0011, MIE_EXT = 0.00125, OZONE = [0.0003, 0.0008, 0.00004];
const HR = 8, HM = 1.2, G = 0.76;
const MS = [0.10, 0.17, 0.28], DIFFUSE = [0.50, 0.58, 0.55];         // light reaching a parcel of air from the ground, and from sunlight already scattered elsewhere
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const dens = (h) => [Math.exp(-h / HR), Math.exp(-h / HM), Math.max(0, 1 - Math.abs(h - 25) / 15)];

// Column of [rayleigh, mie, ozone] from height h towards a direction with cosine mu from the vertical
function column(h, mu, n = 40) {
  const r = RB + h, b2 = r * r * (1 - mu * mu), s0 = r * mu, s1 = Math.sqrt(Math.max(0, RT * RT - b2)), out = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const x0 = i / n, x1 = (i + 1) / n, a = s0 + (s1 - s0) * x0 * x0, c = s0 + (s1 - s0) * x1 * x1, s = (a + c) / 2;
    const d = dens(Math.max(0, Math.sqrt(b2 + s * s) - RB)); for (let k = 0; k < 3; k++) out[k] += d[k] * (c - a);
  }
  return out;
}
const fade = (c, k) => Math.exp(-(RAY[k] * c[0] + MIE_EXT * c[1] + OZONE[k] * c[2]));
// Sunlight reaching height h when the sun stands at cosine mu, including the soft edge of the Earth's own shadow
function sunTable(nh = 40, nm = 160) {
  const t = new Float32Array(nh * nm * 3);
  for (let i = 0; i < nh; i++) {
    const h = TOP * (i / (nh - 1)) ** 2, hor = -Math.sqrt(1 - (RB / (RB + h)) ** 2);
    for (let j = 0; j < nm; j++) {
      const mu = -0.25 + 1.25 * (j / (nm - 1)) ** 1.6, up = smooth(hor - 0.006, hor + 0.006, mu), c = column(h, Math.max(mu, hor + 1e-4));
      for (let k = 0; k < 3; k++) t[(i * nm + j) * 3 + k] = fade(c, k) * up;
    }
  }
  return (h, mu, k) => {
    const y = Math.sqrt(clamp(h / TOP)) * (nh - 1), x = clamp((mu + 0.25) / 1.25) ** 0.625 * (nm - 1), i = Math.min(nh - 2, y | 0), j = Math.min(nm - 2, x | 0), fy = y - i, fx = x - j, p = (i * nm + j) * 3 + k;
    return (t[p] * (1 - fx) + t[p + 3] * fx) * (1 - fy) + (t[p + nm * 3] * (1 - fx) + t[p + nm * 3 + 3] * fx) * fy;
  };
}

// D: camera distance in Earth radii. sunC: cosine between the sun and the direction to the Earth's centre.
// air: W x H RGB, radiance scattered towards the camera per unit sunlight. Columns = bearing 0..180 degrees from the sun;
//      rows 0..HG-1 = sight lines that meet the ground, x = sqrt(depth below the limb / RB); the rest = above the limb, 0..TOP km.
// ramp: L x 4 RGB. 0 sunlight at the ground, 1 sunlight at cloud tops, 2 skylight at the ground (all over mu = -0.2..1), 3 clearness of the sight line (over the rows of air)
export function solveAir(D, sunC, { W = 40, HG = 160, HL = 64, L = 256, steps = 16 } = {}) {
  const H = HG + HL, air = new Float32Array(W * H * 3), ramp = new Float32Array(L * 4 * 3), sun = sunTable(), sunS = Math.sqrt(1 - sunC * sunC);
  const view = new Float32Array(H * 3);
  for (let j = 0; j < H; j++) {
    const ground = j < HG, x = ground ? j / (HG - 1) : (j - HG) / (HL - 1), b = ground ? RB * (1 - x * x) : RB + TOP * x;
    const st = b / (D * RB), ct = Math.sqrt(1 - st * st), far = D * RB * ct, half = Math.sqrt(Math.max(0, RT * RT - b * b)), end = ground ? -Math.sqrt(Math.max(0, RB * RB - b * b)) : half;
    const n = ground ? steps : steps * 2, col = [0, 0, 0], path = [];
    for (let i = 0; i < n; i++) {                    // samples crowd towards the densest air
      const f = (q) => ground ? -half + (end + half) * (1 - (1 - q) ** 2.4) : half * Math.sign(q - 0.5) * Math.abs(2 * q - 1) ** 2.4;
      const s0 = f(i / n), s1 = f((i + 1) / n), s = (s0 + s1) / 2, r = Math.sqrt(b * b + s * s), d = dens(r - RB);
      for (let k = 0; k < 3; k++) col[k] += d[k] * (s1 - s0) / 2;
      path.push({ t: far + s, r, d, ds: s1 - s0, T: [0, 1, 2].map((k) => fade(col, k)) });
      for (let k = 0; k < 3; k++) col[k] += d[k] * (s1 - s0) / 2;
    }
    for (let k = 0; k < 3; k++) view[j * 3 + k] = fade(col, k);
    for (let i = 0; i < W; i++) {
      const cp = Math.cos(Math.PI * i / (W - 1)), nu = ct * sunC + st * cp * sunS, out = [0, 0, 0];
      const pr = 3 / (16 * Math.PI) * (1 + nu * nu), pm = 3 / (8 * Math.PI) * (1 - G * G) * (1 + nu * nu) / ((2 + G * G) * (1 + G * G - 2 * G * nu) ** 1.5);
      for (const p of path) {
        const mu = ((p.t * ct - D * RB) * sunC + p.t * st * cp * sunS) / p.r, ms = clamp((mu + 0.09) / 1.09) ** 0.9 / (4 * Math.PI), dif = smooth(-0.08, 0.3, mu) / (4 * Math.PI);
        for (let k = 0; k < 3; k++) { const R = RAY[k] * p.d[0], M = MIE * p.d[1], q = sun(p.r - RB, mu, k); out[k] += p.T[k] * p.ds * ((R * pr + M * pm) * q + (R + M) * (ms * MS[k] + dif * DIFFUSE[k] * (1 - q))); }
      }
      for (let k = 0; k < 3; k++) air[(j * W + i) * 3 + k] = out[k];
    }
  }
  for (let i = 0; i < L; i++) {
    const mu = -0.2 + 1.2 * i / (L - 1), y = i / (L - 1) * (H - 1), j = Math.min(H - 2, y | 0), c = column(0, Math.max(mu, 0.001));
    for (let k = 0; k < 3; k++) {
      ramp[i * 3 + k] = sun(0, mu, k); ramp[(L + i) * 3 + k] = sun(9, mu, k);
      const lost = 1 - Math.exp(-RAY[k] * c[0] - MIE * c[1]);
      ramp[(2 * L + i) * 3 + k] = (0.62 * Math.max(mu, 0) * lost + 0.035 * MS[k] * smooth(-0.14, 0.12, mu)) * (1 + MS[k]);
      ramp[(3 * L + i) * 3 + k] = view[j * 3 + k] * (1 - (y - j)) + view[(j + 1) * 3 + k] * (y - j);
    }
  }
  return { W, H, HG, HL, L, TOP, RB, air, ramp, view };
}
