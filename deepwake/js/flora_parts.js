// flora_parts.js — the procedural variant catalog (coral, kelp, rock, glow flora). Wrecks live in flora_wreck.js.
//
// Every builder returns a GB (see flora_geo.js) in LOCAL space: +Y up, base at y=0 (buried a little), roughly unit-sized
// (see each entry's comment). Colours are baked into vertex colours (HDR allowed); `col` says how the per-instance colour
// (instanceColor, multiplies the vertex colours) should be chosen by the placement code:
//   'coral'  -> palette.coral entries (hue carried by the instance)     'kelp' -> palette.kelp      'white' -> ~neutral jitter
// `mat` selects the shared material (see flora.js). `flat` = faceted shading. `tier` 0/1/2 = survives at LOW / MED / HIGH only;
// `like` = variant that replaces it at lower tiers (same material family).
import * as THREE from 'three';
import { GB, tube, ribbon, blob, lathe, box, torus, disc, makeNoise3, mulberry32, clamp01, lerp, smooth, mix3, bendPath, palAt, TAU } from './flora_geo.js';
import { buildWreckVariants } from './flora_wreck.js';

// ---------------------------------------------------------------------------------------------------------------
// palettes
// ---------------------------------------------------------------------------------------------------------------
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
export function makePalette(biome) {
  const p = biome.palette || {};
  const arr = (a, d) => (a && a.length ? a : d).map(lin);
  const P = {
    coral: arr(p.coral, ['#ff6f91']), rock: arr(p.rock, ['#6f7f92']), kelp: arr(p.kelp, ['#2ecc71']),
    sand: arr(p.sand, ['#e0d0a0']), metal: arr(p.metal, ['#a8552e']),
    glowA: lin(p.glowA || '#38f2ff'), glowB: lin(p.glowB || '#ff3df0'), accent: lin(p.accent || '#ffd166'),
  };
  const f = biome.features || {};
  P.top = mix3(P.sand[0], P.kelp[0], 0.32 * (f.kelp ?? 0.3));
  // sunlit biomes: warm the grey rock towards sandstone so it pops against the blue-green water
  const sun = clamp01(((biome.light && biome.light.sunIntensity) || 1) / 2.6);
  P.rock = P.rock.map((c, i) => mix3(c, P.sand[i % P.sand.length], 0.55 * sun * sun));
  return P;
}
export { palAt };

// ---------------------------------------------------------------------------------------------------------------
// shared colour helpers
// ---------------------------------------------------------------------------------------------------------------
/** faceted rock colour with sediment on top faces, darker crevices/undersides */
export function rockCol(env, x, y, z, ny, h01, off = 0) {
  const n = env.noise(x * 0.5 + off, y * 0.5, z * 0.5) * 0.5 + 0.5;
  const c = palAt(env.P.rock, n);
  const ao = 0.5 + 0.5 * clamp01(h01);
  let k = ao * (0.88 + 0.26 * env.noise(x * 1.9, y * 1.9 + 3.1, z * 1.9 + off));
  let out = c;
  if (ny > 0.35) out = mix3(c, env.P.top, clamp01((ny - 0.35) * 0.9) * env.topAmt);
  if (ny < -0.25) k *= 0.72;
  return [out[0] * k, out[1] * k, out[2] * k];
}
/** layered sediment bands (canyon walls, towers): t = 0..1 up the object, nb = number of bands */
export function strataCol(env, x, y, z, ny, t, nb, off = 0) {
  const w = env.noise(x * 0.8 + off, t * 3.0, z * 0.8) * 0.45;
  const f = t * nb + w, band = Math.floor(f), fr = f - band;
  const h = Math.abs(Math.sin(band * 12.9898 + off * 7.1)) % 1;
  const c = palAt(env.P.rock, h);
  const edge = 0.82 + 0.18 * smooth(0, 0.18, fr) * smooth(1, 0.8, fr);
  let k = (0.5 + 0.5 * clamp01(t * 1.2)) * edge * (0.9 + 0.2 * env.noise(x * 2.1, y * 2.1, z * 2.1));
  let out = c;
  if (ny > 0.35) out = mix3(c, env.P.top, clamp01((ny - 0.35) * 0.9) * env.topAmt);
  if (ny < -0.25) k *= 0.72;
  return [out[0] * k, out[1] * k, out[2] * k];
}
const dark = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
function glowOf(env, x, y, z, off = 0, amt = 1) {
  // bioluminescent lichen / cracks on rock: only in glowy biomes
  if (env.glowK < 0.25) return 0;
  const r = 1 - Math.abs(env.noise(x * 0.33 + off, y * 0.33, z * 0.33));
  return clamp01((r - 0.9) * 14) * env.glowK * amt;
}
function glowHue(env, t) { return mix3(env.P.glowA, env.P.glowB, clamp01(t)); }

// ---------------------------------------------------------------------------------------------------------------
// geometry helpers
// ---------------------------------------------------------------------------------------------------------------
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
function randPerp(r, dir) {
  const rv = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5);
  const d = v3(dir);
  rv.addScaledVector(d, -rv.dot(d));
  if (rv.lengthSq() < 1e-6) rv.set(1, 0, 0).addScaledVector(d, -d.x);
  return rv.normalize();
}
function bendDir(r, dir, ang, upBias = 0.25) {
  const p = randPerp(r, dir), d = v3(dir).addScaledVector(p, Math.tan(ang));
  d.y += upBias; d.normalize();
  return [d.x, d.y, d.z];
}
const M4 = () => new THREE.Matrix4();
const mTRS = (px, py, pz, ry = 0, sx = 1, sy = sx, sz = sx, rx = 0, rz = 0) => {
  const m = new THREE.Matrix4();
  m.compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
  return m;
};

// ---------------------------------------------------------------------------------------------------------------
// CORAL (hue from the instance colour; vertex colours = value ramp, base dark -> tips bright)
// ---------------------------------------------------------------------------------------------------------------
/** branching staghorn. ~2.4 m tall, ~2.4 m wide */
function stagBuilder(env, { seed, depth = 3, stems = 3, h = 1.5, spread = 0.6, thick = 0.15, kids = 2 }) {
  const r = mulberry32(seed), gb = new GB();
  const sides = 4;
  const grow = (p, dir, len, rad, lvl) => {
    const bend = bendDir(r, dir, 0.12 + r() * 0.2, 0.05);
    const mid = [p[0] + dir[0] * len * 0.5, p[1] + dir[1] * len * 0.5, p[2] + dir[2] * len * 0.5];
    const mid2 = [mid[0] + (bend[0] - dir[0]) * len * 0.35, mid[1] + (bend[1] - dir[1]) * len * 0.35, mid[2] + (bend[2] - dir[2]) * len * 0.35];
    const end = [mid2[0] + bend[0] * len * 0.5, mid2[1] + bend[1] * len * 0.5, mid2[2] + bend[2] * len * 0.5];
    const l0 = lvl / (depth + 1), l1 = (lvl + 1) / (depth + 1);
    const leaf = lvl === depth;
    tube(gb, lvl < 2 ? [p, mid2, end] : [p, end], {
      radius: (t) => rad * (1 - 0.5 * t), sides: lvl >= 2 ? 3 : sides,
      color: (t) => { const k = 0.62 + 0.55 * lerp(l0, l1, t); return [k, k * 0.96, k * 0.92]; },
      glow: leaf ? (t) => env.glowK * smooth(0.5, 1, t) * 0.9 : null, cap: 'tip',
    });
    if (lvl < depth) {
      const nk = lvl === 0 ? kids : 2;
      for (let i = 0; i < nk; i++) {
        const cd = i === 0 && lvl > 0 ? bendDir(r, bend, 0.18 + r() * 0.2, 0.1) : bendDir(r, bend, 0.5 + r() * 0.45, 0.22);
        grow(end, cd, len * (0.72 + r() * 0.1), rad * 0.7, lvl + 1);
      }
    }
  };
  for (let i = 0; i < stems; i++) {
    const a = (i / stems) * TAU + r() * 0.8, lean = 0.25 + r() * spread;
    const d = [Math.cos(a) * lean, 1, Math.sin(a) * lean], l = Math.hypot(d[0], d[1], d[2]);
    grow([Math.cos(a) * 0.12, -0.15, Math.sin(a) * 0.12], [d[0] / l, d[1] / l, d[2] / l], h * (0.7 + r() * 0.4), thick, 0);
  }
  return gb;
}

/** table coral: stalk + wavy plate. ~2.3 m wide, 1.3 m tall */
function tableBuilder(env, seed, rad = 1.15) {
  const r = mulberry32(seed), gb = new GB();
  const ph = r() * 6, ph2 = r() * 6;
  lathe(gb, [[0.5, -0.2], [0.32, 0.3], [0.3, 0.75]], { sides: env.d ? 7 : 5, capTop: false, color: (t) => dark([0.8, 0.78, 0.75], 0.7 + t * 0.2) });
  const prof = [[0.15, 0.7], [rad * 0.45, 0.78], [rad * 0.85, 0.92], [rad, 1.02], [rad * 1.02, 1.12], [rad * 0.95, 1.2], [rad * 0.6, 1.17], [rad * 0.25, 1.12]];
  lathe(gb, prof, {
    sides: env.d ? 14 : 10, capTop: true, capBottom: true,
    wobble: (a, t) => 1 + 0.2 * Math.sin(3 * a + ph) * t + 0.1 * Math.sin(5 * a + ph2) * t,
    color: (t, a, k) => { const top = k >= 4; const kk = top ? 0.9 + 0.35 * t : 0.5 + 0.35 * t; return [kk, kk * 0.97, kk * 0.94]; },
    glow: (t, a, k) => (k >= 3 && k <= 5 ? env.glowK * 0.5 * t : 0),
  });
  return gb;
}

/** brain coral dome. ~2.2 m wide, 1.1 tall */
function brainBuilder(env, seed) {
  const gb = new GB(), n = makeNoise3(seed);
  blob(gb, {
    sub: env.d ? 2 : 1, r: [1.15, 0.85, 1.05], cutY: -0.18,
    disp: (x, y, z) => 1 + 0.06 * n(x * 3.4, y * 3.4, z * 3.4),
    color: (x, y, z, nx, ny) => {
      const g = Math.abs(Math.sin(n(x * 2.6, y * 2.6, z * 2.6) * 9));
      const k = (0.55 + 0.4 * g) * (0.7 + 0.35 * clamp01((y + 0.2) / 0.9));
      return [k, k * 0.95, k * 0.9];
    },
  });
  return gb;
}

/** organ-pipe coral: a clump of open tubes. ~1.4 m wide, 1.6 tall */
function pipeBuilder(env, seed, count = 9, hmax = 1.7) {
  const r = mulberry32(seed), gb = new GB();
  for (let i = 0; i < count; i++) {
    const a = r() * TAU, d = Math.sqrt(r()) * 0.55, h = hmax * (0.35 + 0.65 * (1 - d / 0.7) * (0.6 + 0.4 * r())), lean = (r() - 0.5) * 0.35;
    const x = Math.cos(a) * d, z = Math.sin(a) * d, rad = 0.09 + r() * 0.07;
    const pts = [[x, -0.1, z], [x + lean * h * 0.5, h * 0.5, z], [x + lean * h, h, z + lean * 0.3 * h]];
    tube(gb, pts, {
      radius: (t) => rad * (1 + 0.25 * t), sides: env.d ? 6 : 5, cap: 'none',
      color: (t) => { const k = 0.6 + 0.45 * t; return [k, k * 0.96, k * 0.93]; },
      glow: (t) => env.glowK * smooth(0.82, 1, t) * 0.8,
    });
    // dark hollow top
    const ring = gb.n, last = pts[2];
    const c = gb.v(last[0], last[1] - 0.03, last[2], 0.12, 0.1, 0.12);
    for (let k = 0; k < (env.d ? 6 : 5); k++) { const base = ring - (env.d ? 6 : 5); gb.t(base + k, base + (k + 1) % (env.d ? 6 : 5), c); }
  }
  return gb;
}

/** digitate / finger coral. ~1.6 m wide, 1.2 tall */
function fingerBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB();
  blob(gb, { sub: 1, r: [0.55, 0.35, 0.55], center: [0, 0.05, 0], cutY: -0.4, color: () => [0.55, 0.52, 0.5] });
  const n = env.d ? 9 : 6;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + r() * 0.5, lean = 0.25 + r() * 0.55, h = 0.55 + r() * 0.65, rad = 0.12 + r() * 0.06;
    const pts = [[Math.cos(a) * 0.2, 0.05, Math.sin(a) * 0.2], [Math.cos(a) * (0.2 + lean * h * 0.4), h * 0.55, Math.sin(a) * (0.2 + lean * h * 0.4)], [Math.cos(a) * (0.2 + lean * h), h, Math.sin(a) * (0.2 + lean * h)]];
    tube(gb, pts, { radius: (t) => rad * (1 - 0.15 * t), sides: env.d ? 6 : 5, cap: 'tip', color: (t) => { const k = 0.7 + 0.45 * t; return [k, k * 0.97, k * 0.94]; }, glow: (t) => env.glowK * smooth(0.7, 1, t) * 0.8 });
  }
  return gb;
}

/** boulder / mound coral. ~2.4 m wide, 1.3 tall */
function moundBuilder(env, seed) {
  const gb = new GB(), n = makeNoise3(seed);
  blob(gb, {
    sub: env.d ? 2 : 1, r: [1.25, 0.95, 1.1], cutY: -0.2,
    disp: (x, y, z) => 1 + 0.16 * n(x * 2.2, y * 2.2, z * 2.2) + 0.05 * n(x * 6, y * 6, z * 6),
    color: (x, y, z, nx, ny) => { const k = 0.6 + 0.4 * clamp01((y + 0.3) / 1.2) + 0.12 * n(x * 5, y * 5, z * 5); return [k, k * 0.96, k * 0.92]; },
    glow: (x, y, z) => env.glowK * smooth(0.82, 1.0, n(x * 3, y * 3, z * 3) * 0.5 + 0.5) * 0.7,
  });
  return gb;
}

/** ruffled cabbage / leaf coral. ~1.8 m wide */
function cabbageBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB();
  const layers = 3;
  for (let L = 0; L < layers; L++) {
    const R = 0.4 + L * 0.28, y0 = L * 0.22, ph = r() * 6;
    lathe(gb, [[0.1, y0], [R * 0.6, y0 + 0.16], [R, y0 + 0.34], [R * 1.02, y0 + 0.38], [R * 0.96, y0 + 0.33], [R * 0.55, y0 + 0.12]], {
      sides: 9, capTop: false,
      wobble: (a, t) => 1 + 0.2 * Math.sin(5 * a + ph + L) * t,
      color: (t, a, k) => { const kk = 0.62 + 0.14 * L + 0.18 * t; return [kk, kk * 0.97, kk * 0.93]; },
      glow: (t, a, k) => (k === 2 || k === 3 ? env.glowK * 0.7 : 0),
    });
  }
  return gb;
}

/** sea fan: lace of radial spokes + cross arcs in the XY plane (DoubleSide). ~2 m wide. SWAY */
function fanBuilder(env, seed, size = 1.0) {
  const r = mulberry32(seed), gb = new GB();
  const spokes = env.d ? 11 : 8, span = 1.15 + r() * 0.3;
  const len = [];
  // short stalk
  tube(gb, [[0, -0.3, 0], [0.03, 0.1, 0], [0, 0.3, 0.02]], { radius: 0.05, sides: 4, cap: 'none', color: () => [0.6, 0.58, 0.55] });
  const spokePts = [];
  for (let i = 0; i < spokes; i++) {
    const a = ((i / (spokes - 1)) * 2 - 1) * span;           // angle from vertical
    const L = (1.05 + 0.35 * Math.cos(a * 1.1) + (r() - 0.5) * 0.12) * size;
    const pts = [];
    for (let k = 0; k <= 4; k++) { const t = k / 4, rr = 0.25 + t * L; pts.push([Math.sin(a) * rr, 0.25 + Math.cos(a) * rr, 0.14 * t * t * size * (1 + 0.3 * Math.sin(a * 3))]); }
    spokePts.push(pts);
    ribbon(gb, pts, { width: (t) => 0.075 * (1 - 0.5 * t), widthDir: [0, 0, 1], color: (t) => { const k = 0.75 + 0.4 * t; return [k, k * 0.96, k * 0.9]; }, glow: (t) => env.glowK * smooth(0.6, 1, t) * 0.8 });
  }
  for (const f of [0.3, 0.55, 0.78, 0.95]) {
    const k = Math.round(f * 4), t = f * 4 - Math.floor(f * 4);
    const pts = spokePts.map((sp) => { const a = sp[Math.min(4, Math.floor(f * 4))], b = sp[Math.min(4, Math.floor(f * 4) + 1)]; return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; });
    ribbon(gb, pts, { width: 0.05, widthDir: [0, 0, 1], color: () => [0.95, 0.9, 0.85] });
  }
  return gb;
}

/** sea whips / gorgonian sticks: 4 long thin curved stems. ~3.5 m tall. SWAY */
function whipBuilder(env, seed, h = 3.4, count = 4) {
  const r = mulberry32(seed), gb = new GB();
  for (let i = 0; i < count; i++) {
    const a = r() * TAU, lean = 0.1 + r() * 0.25, hh = h * (0.65 + r() * 0.5), curl = (r() - 0.5) * 0.6;
    const pts = bendPath(8, hh, lean, curl, a, 0.15, r() * 6, 2.5);
    pts.forEach((p) => { p[0] += Math.cos(a) * 0.15 * i - 0.2; p[2] += Math.sin(a) * 0.15; });
    tube(gb, pts, {
      radius: (t) => 0.035 * (1 - 0.65 * t) + 0.006, sides: 3, cap: 'tip',
      color: (t) => { const k = 0.7 + 0.5 * t; return [k, k * 0.96, k * 0.92]; }, glow: (t) => env.glowK * smooth(0.8, 1, t),
    });
  }
  return gb;
}

/** anemone: disc + ring of tentacles. ~0.9 m wide, 0.7 tall. SWAY */
function anemBuilder(env, seed, tent = 12, scale = 1) {
  const r = mulberry32(seed), gb = new GB();
  lathe(gb, [[0.25, -0.1], [0.3, 0.1], [0.34, 0.26], [0.3, 0.3]], { sides: 6, capTop: false, color: (t) => dark([0.8, 0.78, 0.75], 0.55 + t * 0.45) });
  for (let i = 0; i < tent; i++) {
    const ring = i < tent * 0.6 ? 1 : 0, a = (i / tent) * TAU * 1.7 + r() * 0.4, rr = ring ? 0.27 : 0.12;
    const len = (ring ? 0.55 : 0.4) * (0.8 + 0.5 * r()) * scale, out = ring ? 0.45 : 0.2;
    const pts = [[Math.cos(a) * rr, 0.28, Math.sin(a) * rr], [Math.cos(a) * (rr + out * len * 0.6), 0.28 + len * 0.55, Math.sin(a) * (rr + out * len * 0.6)], [Math.cos(a) * (rr + out * len * 1.2), 0.28 + len, Math.sin(a) * (rr + out * len * 1.2)]];
    tube(gb, pts, { radius: (t) => 0.05 * (1 - 0.45 * t), sides: 3, cap: 'tip', color: (t) => { const k = 0.8 + 0.35 * t; return [k, k * 0.98, k]; }, glow: (t) => (0.3 + env.glowK * 0.7) * smooth(0.7, 1, t) });
  }
  return gb;
}

// ---------------------------------------------------------------------------------------------------------------
// KELP & GRASS (uv.y = 0 at the base .. 1 at the tip, for uvy sway)
// ---------------------------------------------------------------------------------------------------------------
function kelpColor(env, glowEdge) {
  const K = env.P.kelp;
  return (t, x, i, kk = 0) => {
    const c = palAt(K, (kk * 0.37) % 1);
    const k = 0.4 + 0.75 * Math.pow(t, 0.8) + 0.12 * Math.abs(x);
    return [c[0] * k, c[1] * k, c[2] * k];
  };
}
/** single long twisted ribbon (like bull kelp blade). ~12 m tall */
function kelpRibbon(env, seed, H = 12, strands = 3) {
  const r = mulberry32(seed), gb = new GB(), cf = kelpColor(env);
  for (let s = 0; s < strands; s++) {
    const a = r() * TAU, n = env.d ? 14 : 10;
    const pts = bendPath(n, H * (0.75 + 0.5 * r()), 0.08 + 0.22 * r(), (r() - 0.5) * 0.4, a, 0.9 + r() * 0.8, r() * 6, 2.2);
    pts.forEach((p) => { p[0] += (r() - 0.5) * 0.4; p[2] += (r() - 0.5) * 0.4; });
    const w0 = 0.55 + r() * 0.5, tw = (r() < 0.5 ? -1 : 1) * (1.2 + r() * 1.5), ph = r() * 6, kk = r();
    ribbon(gb, pts, {
      width: (t) => w0 * (0.55 + 0.45 * Math.sin(Math.PI * Math.pow(t, 0.7))) * (1 - 0.7 * smooth(0.85, 1, t)) + 0.05,
      twist: (t) => tw * t * 3 + ph, widthDir: [1, 0, 0], across: 3,
      cup: (t, x) => 0.12 * (1 - x * x) * Math.sin(t * 9 + ph),
      color: (t, x, i) => cf(t, x, i, kk), glow: (t, x) => (env.glowK > 0.3 ? env.glowK * (Math.abs(x) > 0.8 ? 0.9 : 0) * smooth(0.1, 1, t) : 0),
    });
  }
  return gb;
}
/** giant-kelp style: thin stalk with leaf blades along its length. ~14 m tall */
function kelpStalk(env, seed, H = 14) {
  const r = mulberry32(seed), gb = new GB(), cf = kelpColor(env);
  const a = r() * TAU, n = env.d ? 16 : 12;
  const pts = bendPath(n, H, 0.05 + 0.14 * r(), (r() - 0.5) * 0.3, a, 0.6, r() * 6, 1.6);
  tube(gb, pts, { radius: (t) => 0.09 * (1 - 0.5 * t) + 0.02, sides: 4, cap: 'tip', color: (t) => { const c = palAt(env.P.kelp, 0.5); const k = 0.4 + 0.5 * t; return [c[0] * k, c[1] * k, c[2] * k]; } });
  // uv.y along the stalk for sway
  for (let i = 0; i < gb.n; i++) gb.uv[i * 2 + 1] = Math.min(1, gb.uv[i * 2 + 1]);
  const blades = env.d ? 11 : 7;
  for (let b = 0; b < blades; b++) {
    const tb = 0.12 + 0.86 * (b / blades) + r() * 0.04, idx = Math.min(n - 1, Math.round(tb * (n - 1)));
    const p0 = pts[idx], ang = r() * TAU, len = (2.4 + r() * 1.6) * (1 - 0.4 * tb), out = 0.45 + r() * 0.4;
    const bp = [];
    for (let k = 0; k < 5; k++) { const t = k / 4; bp.push([p0[0] + Math.cos(ang) * out * len * t + 0, p0[1] + len * t * (0.55 + 0.4 * (1 - out)) - 0.25 * len * t * t, p0[2] + Math.sin(ang) * out * len * t]); }
    const tmp = new GB();
    ribbon(tmp, bp, {
      width: (t) => 0.5 * Math.sin(Math.PI * Math.pow(t, 0.6)) + 0.04, widthDir: [-Math.sin(ang), 0, Math.cos(ang)], across: 2, color: (t, x, i) => cf(Math.min(1, tb + t * 0.08), x, i, b * 0.31),
      glow: (t, x) => (env.glowK > 0.3 ? env.glowK * smooth(0.5, 1, t) * 0.8 : 0),
    });
    // global uv.y (height along the plant) so the blade sways with its stalk
    for (let i = 0; i < tmp.n; i++) tmp.uv[i * 2 + 1] = Math.min(1, tb + tmp.uv[i * 2 + 1] * 0.1);
    gb.append(tmp);
  }
  return gb;
}
/** seagrass tuft. h ~ 1.2 m */
function grassBuilder(env, seed, H = 1.2, blades = 12) {
  const r = mulberry32(seed), gb = new GB();
  const K = env.P.kelp;
  for (let i = 0; i < blades; i++) {
    const a = r() * TAU, rr = Math.sqrt(r()) * 0.35, h = H * (0.5 + 0.7 * r()), lean = 0.15 + 0.5 * r();
    const pts = bendPath(4, h, lean, 0.1, a, 0, 0);
    pts.forEach((p) => { p[0] += Math.cos(a + 1) * rr; p[2] += Math.sin(a + 1) * rr; });
    const c = palAt(K, r()), w = 0.07 + 0.05 * r();
    ribbon(gb, pts, { width: (t) => w * (1 - 0.85 * t * t), widthDir: [-Math.sin(a), 0, Math.cos(a)], color: (t) => { const k = 0.45 + 0.7 * t; return [c[0] * k, c[1] * k, c[2] * k]; } });
  }
  return gb;
}

// ---------------------------------------------------------------------------------------------------------------
// ROCK (flat shaded, palette baked)
// ---------------------------------------------------------------------------------------------------------------
/** boulder: unit ~ 2.6 m wide */
function boulderBuilder(env, seed, r3 = [1.4, 1.0, 1.2], sub = 2, rough = 0.28) {
  const gb = new GB(), n = makeNoise3(seed);
  const s = sub - (env.d ? 0 : 1);
  blob(gb, {
    sub: Math.max(1, s), r: r3, cutY: -0.45,
    disp: (x, y, z) => 1 + rough * n(x * 1.5, y * 1.5, z * 1.5) + 0.08 * n(x * 4.1, y * 4.1, z * 4.1),
    color: (x, y, z, nx, ny) => rockCol(env, x, y, z, ny, (y / r3[1] + 0.5) * 0.7, seed),
    glow: (x, y, z) => glowOf(env, x, y, z, seed),
  });
  return gb;
}
/** wide flat slab with a tilted top (ledge / ceiling plate): ~10 x 2.4 x 7 m */
function slabBuilder(env, seed) {
  const gb = new GB(), n = makeNoise3(seed), r3 = [5, 1.3, 3.6];
  blob(gb, {
    sub: env.d ? 2 : 1, r: r3,
    disp: (x, y, z) => 1 + 0.5 * n(x * 1.1 + 3, y * 1.1, z * 1.1) + 0.18 * n(x * 3.1, y * 3.1, z * 3.1),
    color: (x, y, z, nx, ny) => rockCol(env, x, y, z, ny, (y / r3[1] + 1) * 0.5, seed),
    glow: (x, y, z) => glowOf(env, x, y, z, seed, 0.7),
  });
  // flatten top & bottom a little
  for (let i = 0; i < gb.n; i++) { gb.p[i * 3 + 1] = Math.max(-r3[1] * 0.78, Math.min(r3[1] * 0.8, gb.p[i * 3 + 1])); }
  return gb;
}
/** tall tapered spire, base radius ~1, height ~1 (scaled by placement). jagged, faceted */
function spireBuilder(env, seed, { sides = 7, taper = 0.12, jag = 0.3, lean = 0.12, sat = 2 } = {}) {
  const r = mulberry32(seed), gb = new GB(), n = makeNoise3(seed + 7);
  const rings = 7;
  const prof = [];
  for (let k = 0; k < rings; k++) { const t = k / (rings - 1); prof.push([lerp(1.0, taper, Math.pow(t, 0.85)) * (k === 0 ? 1.15 : 1), t * 1.0 - 0.06]); }
  const lx = (r() - 0.5) * lean, lz = (r() - 0.5) * lean;
  lathe(gb, prof, {
    sides: env.d ? sides : Math.max(5, sides - 2), capTop: 'tip',
    wobble: (a, t) => 1 + jag * n(Math.cos(a) * 2 + 3, t * 3.5, Math.sin(a) * 2 + 3) * (1 - 0.3 * t),
    color: (t, a, k) => { const ny = 0.2 + t * 0.3; return rockCol(env, Math.sin(a) * 3, t * 8, Math.cos(a) * 3, ny, t * 0.8 + 0.2, seed); },
    glow: (t, a) => glowOf(env, Math.sin(a) * 3, t * 8, Math.cos(a) * 3, seed, 0.9),
  });
  for (let i = 0; i < gb.n; i++) { const t = (gb.p[i * 3 + 1] + 0.06); gb.p[i * 3] += lx * t * t; gb.p[i * 3 + 2] += lz * t * t; }
  return gb;
}
/** cluster of 2-3 spires of different heights (satellite spikes) */
function spireCluster(env, seed, sats = 2) {
  const r = mulberry32(seed), gb = new GB();
  gb.append(spireBuilder(env, seed, { sides: 7, taper: 0.1, jag: 0.34 }));
  for (let i = 0; i < sats; i++) {
    const a = r() * TAU, d = 0.7 + r() * 0.4, s = 0.35 + r() * 0.3;
    gb.append(spireBuilder(env, seed + 11 * (i + 1), { sides: 6, taper: 0.1, jag: 0.3 }), mTRS(Math.cos(a) * d, -0.05, Math.sin(a) * d, r() * 6, s * 0.9, s * 0.8 + 0.1, s * 0.9));
  }
  return gb;
}
/** shear a tall object sideways with height (organic lean); y assumed -0.1..1 */
function leanShear(gb, r, amt) {
  const lx = (r() - 0.5) * 2 * amt, lz = (r() - 0.5) * 2 * amt;
  for (let i = 0; i < gb.n; i++) { const t = Math.max(0, gb.p[i * 3 + 1] + 0.1); gb.p[i * 3] += lx * t * t; gb.p[i * 3 + 2] += lz * t * t; }
}
/** karst tower: flared foot, strata bands, jagged pointed top. radius ~1.1 at the foot, height 1 (scaled by placement); local y -0.1..0.95 */
function towerBuilder(env, seed, { taper = 0.22, bulge = 0.3, bands = 8 } = {}) {
  const r = mulberry32(seed), gb = new GB(), n = makeNoise3(seed + 3);
  const rings = 8, prof = [];
  for (let k = 0; k < rings; k++) {
    const t = k / (rings - 1);
    const rad = (k === 0 ? 1.35 : lerp(1.1, taper, Math.pow(t, 0.9)) * (1 + 0.14 * Math.sin(t * 6 + r() * 2)));
    prof.push([rad, t * 1.05 - 0.1]);
  }
  lathe(gb, prof, {
    sides: env.d ? 8 : 6, capTop: 'tip', capBottom: false,
    wobble: (a, t) => 1 + bulge * n(Math.cos(a) * 1.5 + 5, t * 2.4, Math.sin(a) * 1.5 + 5) + 0.1 * n(Math.cos(a) * 4, t * 7, Math.sin(a) * 4) + 0.14 * Math.sin(a * 3 + seed),
    color: (t, a, k) => strataCol(env, Math.sin(a) * 2.5, t * 6, Math.cos(a) * 2.5, k === rings - 1 ? 0.9 : 0.1, t, bands, seed),
    glow: (t, a) => glowOf(env, Math.sin(a) * 2.5, t * 6, Math.cos(a) * 2.5, seed, 0.8),
  });
  leanShear(gb, r, 0.35);
  return gb;
}
/** mesa / mushroom rock: narrow neck, overhanging flat cap. local y -0.1..0.95 */
function mesaBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB(), n = makeNoise3(seed + 5);
  const prof = [[1.4, -0.1], [1.0, 0.1], [0.72, 0.38], [0.8, 0.64], [1.12, 0.82], [1.28, 0.9], [1.1, 0.97]];
  lathe(gb, prof, {
    sides: env.d ? 9 : 7, capTop: true, capBottom: false,
    wobble: (a, t) => 1 + 0.42 * n(Math.cos(a) * 1.3 + 9, t * 2.0, Math.sin(a) * 1.3 + 9) + 0.2 * Math.sin(a * 2 + seed) + 0.1 * Math.sin(a * 5 + t * 3),
    color: (t, a, k) => strataCol(env, Math.sin(a) * 2.5, t * 6, Math.cos(a) * 2.5, k >= 5 ? 0.9 : 0.05, t, 7, seed),
    glow: (t, a) => glowOf(env, Math.sin(a) * 2.5, t * 6, Math.cos(a) * 2.5, seed, 0.8),
  });
  leanShear(gb, r, 0.45);
  return gb;
}
/** coral-encrusted reef tower (smooth, hue from the instance colour). profile like a bulbous bommie. local y -0.1..1 */
function bommieBuilder(env, seed, kind = 0) {
  const r = mulberry32(seed), gb = new GB(), n = makeNoise3(seed + 1);
  const profs = [
    [[1.5, -0.12], [0.95, 0.12], [0.75, 0.35], [0.9, 0.58], [1.0, 0.78], [0.82, 0.93], [0.5, 1.02], [0.18, 1.08]],     // bulb tower
    [[1.6, -0.12], [1.0, 0.1], [0.62, 0.4], [0.55, 0.65], [0.72, 0.84], [0.56, 0.97], [0.3, 1.05], [0.1, 1.1]],        // slim tower, knobbly top
    [[1.5, -0.12], [0.9, 0.15], [0.52, 0.45], [0.58, 0.7], [1.15, 0.86], [1.18, 0.96], [0.85, 1.04], [0.35, 1.08]],    // mushroom / table-top
  ];
  const prof = profs[kind % profs.length];
  const sides = env.d ? 11 : 8;
  lathe(gb, prof, {
    sides, capTop: true, capBottom: false,
    wobble: (a, t) => 1 + 0.2 * n(Math.cos(a) * 1.6 + 2, t * 3, Math.sin(a) * 1.6 + 2) + 0.12 * Math.sin(a * 3 + seed * 0.3 + t * 4) + 0.06 * Math.sin(a * 7 + t * 9),
    color: (t, a, k) => {
      const ang = a * TAU, x = Math.sin(ang), z = Math.cos(ang);
      const spots = env.noise(x * 5 + t * 5, t * 11, z * 5) * 0.5 + 0.5;
      const kk = (0.4 + 0.72 * smooth(0.0, 1.0, t)) * (0.72 + 0.5 * spots) * (0.9 + 0.1 * Math.sin(t * 46 + x * 3));
      return [kk, kk * 0.96, kk * 0.93];
    },
    glow: (t, a) => env.glowK * 0.5 * smooth(0.7, 1, t),
  });
  leanShear(gb, r, 0.18);
  // a few knobbly side lobes
  const nl = env.d ? 3 : 2;
  for (let i = 0; i < nl; i++) {
    const a = r() * TAU, y = 0.35 + 0.5 * r(), rr = 0.35 * (0.9 + r() * 0.5), d = 0.82 - 0.2 * (y - 0.3);
    blob(gb, { sub: 1, r: [rr, rr * 0.8, rr], center: [Math.cos(a) * d, y, Math.sin(a) * d], color: (x, yy) => { const k = 0.6 + 0.6 * yy; return [k, k * 0.96, k * 0.93]; }, glow: () => env.glowK * 0.4 });
  }
  return gb;
}

/** unit arch segment: a lumpy rock bar following an arc of radius 1 around Z, spanning `span` rad starting at angle 0 */
function arcSegBuilder(env, seed, span = Math.PI / 4, thick = 0.2) {
  const r = mulberry32(seed), gb = new GB(), n = makeNoise3(seed + 9);
  const pts = [], N = 5;
  for (let i = 0; i <= N; i++) { const a = (i / N) * span; pts.push([Math.cos(a), Math.sin(a), (r() - 0.5) * 0.02]); }
  tube(gb, pts, {
    radius: (t) => thick * (0.82 + 0.3 * n(t * 3, 0, 0) + 0.15 * Math.sin(t * Math.PI)) , sides: env.d ? 7 : 6, cap: 'flat', capStart: true, up0: [0, 0, 1],
    color: (t, a01) => { const ang = a01 * TAU; return rockCol(env, Math.cos(ang) * 2 + t * 5, Math.sin(ang) * 2, t * 5, Math.sin(ang) * 0.6 + 0.2, 0.7, seed); },
    glow: (t, a01) => glowOf(env, t * 5, a01 * 6, 0, seed, 0.9),
  });
  return gb;
}
/** hanging / standing stalactite bunch: 3-5 thin spikes; base at y=0, tips up (flip for ceilings). ~1 unit tall */
function spikeBunch(env, seed, count = 4) {
  const r = mulberry32(seed), gb = new GB();
  for (let i = 0; i < count; i++) {
    const a = r() * TAU, d = i === 0 ? 0 : 0.5 + r() * 0.5, s = i === 0 ? 1 : 0.4 + r() * 0.45;
    gb.append(spireBuilder(env, seed + 5 * i, { sides: 6, taper: 0.06, jag: 0.28, lean: 0.25 }), mTRS(Math.cos(a) * d * 0.9, 0, Math.sin(a) * d * 0.9, r() * 6, 0.55 * (0.7 + 0.5 * s), s, 0.55 * (0.7 + 0.5 * s)));
  }
  return gb;
}

/** mineral crust / flat rock plate for vents & floors: ~3 m wide, very flat */
function crustBuilder(env, seed) {
  const gb = new GB(), n = makeNoise3(seed);
  const ochre = mix3(env.P.accent, [0.35, 0.22, 0.1], 0.65), rust = [0.45, 0.2, 0.1];
  blob(gb, {
    sub: 1, r: [1.6, 0.22, 1.35], cutY: -0.3,
    disp: (x, y, z) => 1 + 0.25 * n(x * 2, y * 2, z * 2),
    color: (x, y, z, nx, ny) => { const t = n(x * 1.2, 0, z * 1.2) * 0.5 + 0.5, c = mix3(ochre, rust, t); const k = 0.55 + 0.35 * clamp01(ny); return [c[0] * k, c[1] * k, c[2] * k]; },
    glow: () => 0,
  });
  return gb;
}

// ---------------------------------------------------------------------------------------------------------------
// GLOW FLORA
// ---------------------------------------------------------------------------------------------------------------
const HDR = 1.5;
/** bio-orb on a stalk. ~2.5 m tall. SWAY(y) */
function orbBuilder(env, seed, H = 2.4) {
  const r = mulberry32(seed), gb = new GB();
  const a = r() * TAU, col = glowHue(env, r());
  const pts = bendPath(6, H, 0.2, 0.2, a, 0.1, 0, 1);
  tube(gb, pts, { radius: (t) => 0.035 * (1 - 0.5 * t) + 0.012, sides: 3, cap: 'none', color: (t) => dark(col, 0.2 + 0.4 * t), glow: (t) => 0.2 * t });
  const top = pts[pts.length - 1];
  blob(gb, { sub: env.d ? 1 : 0, r: 0.2 + r() * 0.08, center: top, color: () => [col[0] * HDR, col[1] * HDR, col[2] * HDR], glow: () => 1 });
  // two small satellites
  for (let i = 0; i < 2; i++) {
    const p = pts[2 + i * 2];
    blob(gb, { sub: 0, r: 0.08 + r() * 0.05, center: [p[0] + (r() - 0.5) * 0.3, p[1] + 0.05, p[2] + (r() - 0.5) * 0.3], color: () => [col[0] * HDR * 0.8, col[1] * HDR * 0.8, col[2] * HDR * 0.8], glow: () => 1 });
  }
  return gb;
}
/** glowing mushroom cluster. ~1.4 m tall, caps up to 1 m wide */
function mushBuilder(env, seed, count = 3) {
  const r = mulberry32(seed), gb = new GB();
  for (let i = 0; i < count; i++) {
    const a = r() * TAU, d = i === 0 ? 0 : 0.35 + r() * 0.3, h = (i === 0 ? 1.1 : 0.5 + r() * 0.5), cr = (i === 0 ? 0.55 : 0.25 + r() * 0.2);
    const cx = Math.cos(a) * d, cz = Math.sin(a) * d, col = glowHue(env, r());
    lathe(gb, [[0.09, -0.1], [0.07, h * 0.5], [0.06, h]], { sides: 5, capTop: false, center: [cx, cz], color: (t) => dark(col, 0.18 + 0.2 * t), glow: (t) => 0.15 * t });
    blob(gb, {
      sub: env.d ? 1 : 0, r: [cr, cr * 0.5, cr], center: [cx, h, cz], cutY: -0.1,
      color: (x, y, z, nx, ny) => { const k = 0.5 + 0.9 * clamp01(ny * 0.8 + 0.4); return [col[0] * HDR * k, col[1] * HDR * k, col[2] * HDR * k]; }, glow: () => 1,
    });
  }
  return gb;
}
/** glowing tendril: tall thin ribbon-tube with a bright bulb at the tip. ~6 m. SWAY(uvy) */
function tendrilBuilder(env, seed, H = 6, strands = 3) {
  const r = mulberry32(seed), gb = new GB();
  for (let s = 0; s < strands; s++) {
    const a = r() * TAU, h = H * (0.6 + 0.6 * r()), col = glowHue(env, r());
    const pts = bendPath(9, h, 0.1 + 0.2 * r(), (r() - 0.5) * 0.4, a, 0.5, r() * 6, 2);
    pts.forEach((p) => { p[0] += (r() - 0.5) * 0.5; p[2] += (r() - 0.5) * 0.5; });
    tube(gb, pts, {
      radius: (t) => 0.045 * (1 - 0.6 * t) + 0.01, sides: 3, cap: 'none',
      color: (t) => { const k = HDR * (0.12 + 0.9 * t * t); return [col[0] * k, col[1] * k, col[2] * k]; }, glow: (t) => 0.15 + 0.85 * t * t,
    });
    const top = pts[pts.length - 1];
    blob(gb, { sub: 0, r: 0.16 + r() * 0.06, center: top, color: () => [col[0] * HDR * 1.2, col[1] * HDR * 1.2, col[2] * HDR * 1.2], glow: () => 1 });
    // uv.y over the whole strand is already 0..1 from tube(); the bulb needs 1:
  }
  for (let i = 0; i < gb.n; i++) if (gb.uv[i * 2 + 1] === 0 && gb.g[i] === 1) gb.uv[i * 2 + 1] = 1;
  return gb;
}
/** glowing crystal cluster (rock-coloured base). ~2.2 m tall */
function crystalBuilder(env, seed, count = 6, H = 2.2) {
  const r = mulberry32(seed), gb = new GB();
  const hue = r() < 0.5 ? 0.15 : 0.85, col = glowHue(env, hue);
  for (let i = 0; i < count; i++) {
    const a = r() * TAU, lean = i === 0 ? 0.08 : 0.2 + r() * 0.45, h = H * (i === 0 ? 1 : 0.35 + r() * 0.55), rad = 0.12 + 0.07 * r() + (i === 0 ? 0.05 : 0);
    const m = mTRS(Math.cos(a) * 0.12 * i, -0.1, Math.sin(a) * 0.12 * i, r() * 6, 1, 1, 1, Math.sin(a) * lean, Math.cos(a) * lean);
    const tmp = new GB();
    lathe(tmp, [[rad * 1.05, 0], [rad, h * 0.75], [rad * 0.02, h]], {
      sides: 6, capTop: false,
      color: (t) => { const k = HDR * (0.35 + 0.65 * t); return [col[0] * k, col[1] * k, col[2] * k]; }, glow: (t) => 0.35 + 0.65 * t,
    });
    gb.append(tmp, m);
  }
  return gb;
}
/** tube worms: dense bundle of white-red tubes with plumes. ~1.3 m. SWAY(y) */
function wormBuilder(env, seed, count = 16, H = 1.3) {
  const r = mulberry32(seed), gb = new GB();
  for (let i = 0; i < count; i++) {
    const a = r() * TAU, d = Math.sqrt(r()) * 0.35, h = H * (0.4 + 0.7 * r()), lean = (r() - 0.5) * 0.5, rad = 0.035 + 0.03 * r();
    const x = Math.cos(a) * d, z = Math.sin(a) * d, la = r() * TAU;
    const pts = [[x, -0.1, z], [x + Math.cos(la) * lean * h * 0.4, h * 0.5, z + Math.sin(la) * lean * h * 0.4], [x + Math.cos(la) * lean * h, h, z + Math.sin(la) * lean * h]];
    tube(gb, pts, { radius: (t) => rad * (1 + 0.3 * t), sides: 4, cap: 'none', color: (t) => [0.85, 0.82 + 0.05 * t, 0.8], glow: () => 0 });
    // red plume tip
    const tip = pts[2];
    const pl = [tip, [tip[0] + Math.cos(la) * 0.03, tip[1] + 0.2, tip[2] + Math.sin(la) * 0.03], [tip[0] + Math.cos(la) * 0.05, tip[1] + 0.4, tip[2] + Math.sin(la) * 0.05]];
    tube(gb, pl, { radius: (t) => rad * (1.6 - 0.9 * t), sides: 4, cap: 'tip', color: (t) => [1.35, 1.05 + 0.1 * t, 0.85], glow: (t) => 0.25 + 0.5 * t });   // pale plumes (red is reserved for hazards)
  }
  lathe(gb, [[0.5, -0.2], [0.42, 0.05], [0.3, 0.1]], { sides: 7, capTop: true, color: () => [0.25, 0.2, 0.2] });
  return gb;
}
/** small vent chimney with a glowing rim. ~3 m tall */
function chimneyBuilder(env, seed) {
  const r = mulberry32(seed), gb = new GB(), n = makeNoise3(seed + 2);
  const hot = mix3(env.P.glowB, [1, 0.35, 0.25], 0.5);
  const ring = lathe(gb, [[1.1, -0.3], [0.9, 0.2], [0.55, 0.9], [0.42, 1.6], [0.36, 2.2], [0.34, 2.5]], {
    sides: env.d ? 8 : 6, capTop: false,
    wobble: (a, t) => 1 + 0.2 * n(Math.cos(a) * 2, t * 3, Math.sin(a) * 2),
    color: (t, a, k) => { const c = rockCol(env, Math.sin(a) * 2, t * 5, Math.cos(a) * 2, 0.1, t * 0.8, seed); const m = smooth(0.7, 1, t); return mix3(c, [0.5, 0.26, 0.12], m * 0.6); },
    glow: (t) => (t > 0.95 ? 0.9 : 0),
  });
  // glowing mouth
  const c = gb.v(0, 2.45, 0, hot[0] * 3, hot[1] * 3, hot[2] * 3, 0.5, 1, 1);
  const base = ring.start + (ring.rings - 1) * ring.sides;
  for (let j = 0; j < ring.sides; j++) gb.t(base + (j + 1) % ring.sides, base + j, c);
  return gb;
}

// ---------------------------------------------------------------------------------------------------------------
// registry
// ---------------------------------------------------------------------------------------------------------------
/**
 * Build the catalogue. Returns an array of variant defs:
 *   { key, mat, flat, tier, like, col, geo(GB), sway(m: horizontal margin for clearance), kind }
 * Only variants listed in `want` (Set of keys) are built.
 */
export function variantDefs(env) {
  const d = env.d;
  const defs = [];
  const add = (key, mat, builder, o = {}) => defs.push({ key, mat, build: builder, flat: false, tier: 0, like: key, col: 'white', sway: 0, far: false, ...o });
  // coral
  add('stagA', 'coral', () => stagBuilder(env, { seed: 11, depth: 3, stems: 2, h: 1.25, spread: 0.5, thick: 0.2, kids: 2 }), { col: 'coral', tier: 0 });
  add('stagB', 'coral', () => stagBuilder(env, { seed: 23, depth: 2, stems: 3, h: 1.5, spread: 0.9, thick: 0.23, kids: 3 }), { col: 'coral', tier: 1, like: 'stagA' });
  add('table', 'coral', () => tableBuilder(env, 31, 1.15), { col: 'coral', tier: 0 });
  add('tableL', 'coral', () => tableBuilder(env, 37, 1.7), { col: 'coral', tier: 1, like: 'table' });
  add('brain', 'coral', () => brainBuilder(env, 41), { col: 'coral', tier: 0 });
  add('pipe', 'coral', () => pipeBuilder(env, 53, 9, 1.7), { col: 'coral', tier: 0 });
  add('finger', 'coral', () => fingerBuilder(env, 61), { col: 'coral', tier: 1, like: 'brain' });
  add('mound', 'coral', () => moundBuilder(env, 67), { col: 'coral', tier: 0 });
  add('cabbage', 'coral', () => cabbageBuilder(env, 71), { col: 'coral', tier: 1, like: 'mound' });
  // sway corals
  add('fanA', 'fan', () => fanBuilder(env, 73, 1.0), { col: 'coral', tier: 0, sway: 0.3 });
  add('fanB', 'fan', () => fanBuilder(env, 79, 1.35), { col: 'coral', tier: 1, like: 'fanA', sway: 0.4 });
  add('whip', 'whip', () => whipBuilder(env, 83, 3.4, 4), { col: 'coral', tier: 0, sway: 0.7 });
  add('anem', 'anem', () => anemBuilder(env, 89, d ? 9 : 7, 1.15), { col: 'coral', tier: 0, sway: 0.2 });
  // kelp & grass
  add('kelpR', 'kelpTall', () => kelpRibbon(env, 101, 12, 3), { col: 'kelp', tier: 0, sway: 1.8, far: true });
  add('kelpS', 'kelpTall', () => kelpStalk(env, 103, 14), { col: 'kelp', tier: 1, like: 'kelpR', sway: 1.8, far: true });
  add('kelpC', 'kelpShort', () => kelpRibbon(env, 107, 5, 4), { col: 'kelp', tier: 0, sway: 0.9 });
  add('grass', 'grass', () => grassBuilder(env, 109, 1.2, d ? 12 : 8), { col: 'kelp', tier: 0, sway: 0.4 });
  add('grassT', 'grass', () => grassBuilder(env, 113, 2.4, d ? 9 : 6), { col: 'kelp', tier: 1, like: 'grass', sway: 0.6 });
  // rock
  add('boulderA', 'rock', () => boulderBuilder(env, 121, [1.4, 1.0, 1.2], 2, 0.28), { flat: true, tier: 0 });
  add('boulderB', 'rock', () => boulderBuilder(env, 127, [1.0, 1.3, 0.9], 1, 0.35), { flat: true, tier: 1, like: 'boulderA' });
  add('boulderC', 'rock', () => boulderBuilder(env, 131, [1.8, 0.8, 1.2], 2, 0.3), { flat: true, tier: 1, like: 'boulderA' });
  add('slab', 'rock', () => slabBuilder(env, 137), { flat: true, tier: 0, far: true });
  add('spireA', 'rock', () => spireCluster(env, 141, 2), { flat: true, tier: 0, far: true });
  add('spireB', 'rock', () => spireBuilder(env, 149, { sides: 7, taper: 0.08, jag: 0.4, lean: 0.2 }), { flat: true, tier: 1, like: 'spireA' });
  add('spireC', 'rock', () => spireCluster(env, 157, 3), { flat: true, tier: 2, like: 'spireA' });
  add('pillarA', 'rock', () => towerBuilder(env, 163, { taper: 0.22, bulge: 0.3, bands: 8 }), { flat: true, tier: 0, far: true, yb: -0.1, yt: 0.95 });
  add('pillarB', 'rock', () => towerBuilder(env, 167, { taper: 0.4, bulge: 0.42, bands: 6 }), { flat: true, tier: 1, like: 'pillarA', far: true, yb: -0.1, yt: 0.95 });
  add('mesa', 'rock', () => mesaBuilder(env, 169), { flat: true, tier: 0, far: true, yb: -0.1, yt: 0.96 });
  add('bommieA', 'coral', () => bommieBuilder(env, 301, 0), { col: 'coral', tier: 0, far: true, yb: -0.12, yt: 1.0 });
  add('bommieB', 'coral', () => bommieBuilder(env, 303, 1), { col: 'coral', tier: 1, like: 'bommieA', far: true, yb: -0.12, yt: 1.0 });
  add('bommieC', 'coral', () => bommieBuilder(env, 307, 2), { col: 'coral', tier: 1, like: 'bommieA', far: true, yb: -0.12, yt: 1.0 });
  add('arcA', 'rock', () => arcSegBuilder(env, 171, Math.PI / 4, 0.2), { flat: true, tier: 0, far: true });
  add('arcB', 'rock', () => arcSegBuilder(env, 173, Math.PI / 3.2, 0.24), { flat: true, tier: 1, like: 'arcA', far: true });
  add('spikes', 'rock', () => spikeBunch(env, 179, 4), { flat: true, tier: 0 });
  add('crust', 'rock', () => crustBuilder(env, 181), { flat: true, tier: 1, like: 'boulderA' });
  // glow
  add('orb', 'glowSway', () => orbBuilder(env, 191, 2.4), { tier: 0, sway: 0.4 });
  add('mush', 'glow', () => mushBuilder(env, 193, 3), { tier: 0 });
  add('tendril', 'glowTall', () => tendrilBuilder(env, 197, 6, 3), { tier: 1, like: 'orb', sway: 1.2 });
  add('crystal', 'glow', () => crystalBuilder(env, 199, 6, 2.2), { tier: 0 });
  add('worm', 'worm', () => wormBuilder(env, 211, 16, 1.3), { tier: 0, sway: 0.2 });
  add('chimney', 'rock', () => chimneyBuilder(env, 223), { flat: true, tier: 1, like: 'spireA' });
  // wrecks
  if (env.wrecks) buildWreckVariants(env, add);
  return defs;
}
