// config.js — shared constants and tiny math helpers. Lead-owned: other modules IMPORT from here, never edit.
// Units everywhere: meters, seconds, radians. World is Y-up; the water surface is the plane y = 0 and the
// whole course lives below it (negative y). Depth = -y.

export const GAME = {
  id: 'deepwake',
  title: 'DEEPWAKE',
  subtitle: 'Abyss Circuit',
  laps: 3,
  racerCount: 6,        // 1 player + 5 rivals
  craftRadius: 1.5,     // collision radius of a racer (m)
};

/** Render quality tiers. Every visual module must honor ctx.quality / setQuality(q). */
export const QUALITY = { LOW: 0, MED: 1, HIGH: 2 };

/** Difficulty levels understood by race.js */
export const DIFFICULTY = ['easy', 'normal', 'hard'];

export const TAU = Math.PI * 2;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, x) => (x - a) / (b - a);
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** Frame-rate independent exponential smoothing. lambda ~ 1/seconds-to-settle. */
export const damp = (cur, target, lambda, dt) => lerp(cur, target, 1 - Math.exp(-lambda * dt));
/** Positive modulo. */
export const mod = (x, m) => ((x % m) + m) % m;

/** Deterministic PRNG (mulberry32). rng() -> [0,1). Seed with any int. */
export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function rng() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Hash a string to a 32-bit int seed. */
export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
/** rng helpers: range(rng,a,b), pick(rng,array) */
export const range = (rng, a, b) => a + (b - a) * rng();
export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
