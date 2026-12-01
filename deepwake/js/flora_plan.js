// flora_plan.js — the flora PLACEMENT PLAN as a shared, memoised, quality-independent object.
//
//   getFloraPlan(ctx) -> { seed, env, variants, defs, geos, P (Placer with .lists), ms }
//
// Why this exists: flora, fauna and env (vents) are built independently by the integrator in any order, yet wildlife / vent chimneys must not swim
// through rock towers, ship hulls and coral. The plan is a pure function of (track, terrain, biome, trackDef.seed), so whichever module asks first
// computes it (~100 ms) and the others reuse it (WeakMap keyed by the terrain field / track). Nothing here touches the GPU.
//
// The flora seed used to consume one value of ctx.rng; it now derives that value from the same expression the harness/integrator use for ctx.rng
// (mulberry32(trackDef.seed ^ hashString('flora'))), so the layout is unchanged and independent of who calls first.
import { mulberry32, hashString } from './config.js';
import { makePalette, variantDefs } from './flora_parts.js';
import { makeNoise3 } from './flora_geo.js';
import { generate } from './flora_compose.js';

const cache = new WeakMap();

export function floraSeed(ctx) {
  const ts = ((ctx.trackDef && ctx.trackDef.seed) || 7);
  const first = Math.floor(mulberry32((ts ^ hashString('flora')) >>> 0)() * 0x7fffffff);
  return (first ^ (ts * 2654435761) ^ hashString('flora')) >>> 0;
}

/** per-variant bounds + a 4x4x4 grid of local AABB "cells" (used for clearance and occupancy tests) */
export function computeBounds(gb) {
  const p = gb.p, n = p.length / 3;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  if (!(n > 0)) { x0 = y0 = z0 = -0.5; x1 = y1 = z1 = 0.5; }
  const ex = x1 - x0, ey = y1 - y0, ez = z1 - z0, mx = Math.max(ex, ey, ez, 0.01);
  const cs = mx / 4;
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    const key = Math.min(3, Math.floor((x - x0) / cs)) * 10000 + Math.min(3, Math.floor((y - y0) / cs)) * 100 + Math.min(3, Math.floor((z - z0) / cs));
    let c = map.get(key);
    if (!c) { c = [x, y, z, x, y, z]; map.set(key, c); }
    else { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (z < c[2]) c[2] = z; if (x > c[3]) c[3] = x; if (y > c[4]) c[4] = y; if (z > c[5]) c[5] = z; }
  }
  const cells = [];
  for (const c of map.values()) cells.push((c[0] + c[3]) / 2, (c[1] + c[4]) / 2, (c[2] + c[5]) / 2, Math.max(0.05, (c[3] - c[0]) / 2), Math.max(0.05, (c[4] - c[1]) / 2), Math.max(0.05, (c[5] - c[2]) / 2));
  return {
    bound: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.max(0.05, ex / 2), Math.max(0.05, ey / 2), Math.max(0.05, ez / 2)],
    cells: new Float32Array(cells), size: [ex, ey, ez], len: Math.max(ex, ez),
  };
}

export function getFloraPlan(ctx) {
  const key = ctx.terrain || ctx.track;
  let plan = cache.get(key);
  if (plan && plan.track === ctx.track && plan.biome === ctx.biome) return plan;
  const t0 = performance.now();
  const { track, biome } = ctx;
  const seed = floraSeed(ctx);
  const F = biome.features || {};
  const env = {
    P: makePalette(biome), noise: makeNoise3(seed ^ 0x9e37), biome,
    d: 1,                                       // geometry detail; placements always use the detailed bounds (world is identical at every quality)
    glowK: Math.min(1, Math.max(0, (biome.glow ?? 0.1) * 0.9 + (F.glowflora ?? 0) * 0.15)),
    topAmt: biome.id === 'trench' ? 0.35 : 0.8,
    dark: Math.min(1, Math.max(0, 1 - ((biome.light && biome.light.sunIntensity) || 2) / 2.6)),   // 0 sunlit .. 1 abyss
    wrecks: (F.wrecks ?? 0) > 0.05,
  };
  env.gain = { rock: 1.2 + 1.2 * env.dark, coral: 0.98 + 0.6 * env.dark, kelp: 1.12 + 0.7 * env.dark };
  const defs = variantDefs(env);
  const variants = defs.map((d) => ({ key: d.key, mat: d.mat, flat: d.flat, tier: d.tier, like: d.like, col: d.col, sway: d.sway, far: !!d.far, yb: d.yb, yt: d.yt, len: 0, sink: d.sink, def: d }));
  const geos = new Array(variants.length).fill(null);
  for (let i = 0; i < variants.length; i++) {
    const gb = defs[i].build();
    const b = computeBounds(gb);
    Object.assign(variants[i], { bound: b.bound, cells: b.cells, size: b.size, len: defs[i].len || b.len, sink: defs[i].sink });
    geos[i] = gb;
  }
  const P = generate(ctx, env, variants, seed);
  plan = { seed, env, variants, defs, geos, P, lists: P.lists, track, biome, ms: performance.now() - t0, occ: null };
  cache.set(key, plan);
  return plan;
}
