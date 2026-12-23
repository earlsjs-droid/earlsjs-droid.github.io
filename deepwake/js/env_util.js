// env_util.js — small shared helpers for the ENV modules (deterministic value noise, wrap helpers, scratch objects).
import { clamp, smoothstep } from './config.js';

/** integer hash -> [0,1) */
export function hash2i(ix, iz, seed = 0) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul((seed | 0) + 1013904223, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** smooth 2-D value noise, ~[0,1] */
export function vnoise(x, z, seed = 0) {
  const xf = Math.floor(x), zf = Math.floor(z);
  const fx = x - xf, fz = z - zf;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2i(xf, zf, seed), b = hash2i(xf + 1, zf, seed), c = hash2i(xf, zf + 1, seed), d = hash2i(xf + 1, zf + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** 3-octave fBm of vnoise, ~[0,1] */
export function fbm(x, z, seed = 0) {
  return vnoise(x, z, seed) * 0.55 + vnoise(x * 2.07 + 5.2, z * 2.07 - 3.1, seed + 17) * 0.30 + vnoise(x * 4.3 - 1.7, z * 4.3 + 8.4, seed + 31) * 0.15;
}

/** signed wrapped distance along a closed loop of length L: result in [-L/2, L/2) */
export function wrapDelta(d, L) {
  return d - L * Math.floor(d / L + 0.5);
}

export { clamp, smoothstep };

/** pick a colour out of a palette (array of THREE.Color) by continuous index t in [0,1] (lerps neighbours) */
export function palette(colors, t, out) {
  const n = colors.length;
  if (n === 1) return out.copy(colors[0]);
  const f = clamp(t, 0, 0.9999) * (n - 1);
  const i = Math.floor(f);
  return out.copy(colors[i]).lerp(colors[i + 1], f - i);
}

/**
 * Tileable gradient-noise texture (RGBA8, repeat, mip-mapped). R, G, B are independent 5-octave fBm fields roughly
 * centred on 0.5 (A = a 4th field). Gradient noise avoids the axis-aligned "grid" look of value noise.
 */
export function makeGradientNoiseTexture(THREE, size = 256, seed = 1) {
  let a = ((seed | 0) * 2654435761 + 12345) >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const octs = [4, 8, 16, 32, 64];
  const data = new Uint8Array(size * size * 4);
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  for (let ch = 0; ch < 4; ch++) {
    const lat = octs.map((p) => { const g = new Float32Array(p * p * 2); for (let i = 0; i < p * p; i++) { const an = rnd() * 6.2831853; g[i * 2] = Math.cos(an); g[i * 2 + 1] = Math.sin(an); } return g; });
    const amps = octs.map((_, i) => Math.pow(0.52, i));
    let ampSum = 0; for (const v of amps) ampSum += v;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let v = 0;
      for (let o = 0; o < octs.length; o++) {
        const p = octs[o], G = lat[o];
        const fx = (x / size) * p, fy = (y / size) * p;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        const xa = x0 % p, xb = (x0 + 1) % p, ya = y0 % p, yb = (y0 + 1) % p;
        const ia = (ya * p + xa) * 2, ib = (ya * p + xb) * 2, ic = (yb * p + xa) * 2, id = (yb * p + xb) * 2;
        const n00 = G[ia] * tx + G[ia + 1] * ty;
        const n10 = G[ib] * (tx - 1) + G[ib + 1] * ty;
        const n01 = G[ic] * tx + G[ic + 1] * (ty - 1);
        const n11 = G[id] * (tx - 1) + G[id + 1] * (ty - 1);
        const u = fade(tx), w = fade(ty);
        v += amps[o] * ((n00 + (n10 - n00) * u) + ((n01 + (n11 - n01) * u) - (n00 + (n10 - n00) * u)) * w);
      }
      const val = 0.5 + 1.15 * v / ampSum * 1.4;
      data[(y * size + x) * 4 + ch] = Math.round(Math.min(1, Math.max(0, val)) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true; tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}
