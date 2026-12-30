// terrain.js — pure-math seabed height field for a circuit (no THREE meshes; env.js turns it into geometry).
//
//   const terrain = createTerrainField(track, biome, seed);
//   terrain.floorY(x, z, cell?) -> y (negative)  deterministic, always below y = -6; `cell` = mesh spacing (LOD)
//   terrain.normalAt(x, z, out) -> out       unit normal (Vector3-like: needs .set or x/y/z fields)
//   terrain.sandAmount(x, z) -> 0..1         0 = bare rock, 1 = clean sand (vertex colouring)
//   terrain.bounds = { minX, maxX, minZ, maxZ }
//
// HARD GUARANTEE (SPEC 4.4): for every centerline point P with corridor radius r, every (x,z) whose horizontal
// distance to P is <= r + 4 has floorY(x,z) <= P.y - r - 3. (This also holds inside 'skim' sections: the *natural*
// seabed is raised to hug the corridor there — ~5.5 m below its edge — but the hard 3 m limit is never violated.)
//
// How it works:
//   natural(x,z) = blend( local "track-following level", biome far-field plateau ) + biome features (dunes, reef
//                  ridges, silt mounds, canyon walls, rock) — all analytic noise on top of three baked coarse grids;
//   ceiling(x,z) = baked, eroded+blurred envelope of per-centerline-sample "cones": flat at P.y - r - 3 across the
//                  corridor footprint, rising smoothly (quadratic) away from it;
//   floorY      = smoothMin(natural, ceiling)   (smooth-min is always <= min, so the guarantee survives smoothing),
//                  minus erosion gullies and ledges on slopes (trench and fleet; only ever carves downward).
import { mulberry32, clamp, smoothstep, lerp } from './config.js';

// ---------------------------------------------------------------------------------------------------------------
// noise
// ---------------------------------------------------------------------------------------------------------------
function makeNoise(seed) {
  const rng = mulberry32(seed);
  const perm = new Uint8Array(512), gx = new Float32Array(256), gz = new Float32Array(256);
  const p = new Uint8Array(256); for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  for (let i = 0; i < 256; i++) { const a = rng() * Math.PI * 2; gx[i] = Math.cos(a); gz[i] = Math.sin(a); }
  // gradient noise, ~[-1, 1]
  return function noise(x, z) {
    const xf = Math.floor(x), zf = Math.floor(z);
    const xi = xf & 255, zi = zf & 255;
    const fx = x - xf, fz = z - zf;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
    const a = perm[perm[xi] + zi], b = perm[perm[xi + 1] + zi], c = perm[perm[xi] + zi + 1], d = perm[perm[xi + 1] + zi + 1];
    const n00 = gx[a] * fx + gz[a] * fz;
    const n10 = gx[b] * (fx - 1) + gz[b] * fz;
    const n01 = gx[c] * fx + gz[c] * (fz - 1);
    const n11 = gx[d] * (fx - 1) + gz[d] * (fz - 1);
    const nx0 = n00 + (n10 - n00) * u, nx1 = n01 + (n11 - n01) * u;
    return (nx0 + (nx1 - nx0) * v) * 1.41;
  };
}

// hash for scattered features (mounds): returns [0,1)
function hash2(ix, iz, seed) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------------------------------------------
// grid helpers
// ---------------------------------------------------------------------------------------------------------------
class Grid {
  constructor(minX, minZ, maxX, maxZ, cell, fill) {
    this.cell = cell; this.inv = 1 / cell; this.minX = minX; this.minZ = minZ;
    this.nx = Math.ceil((maxX - minX) / cell) + 2; this.nz = Math.ceil((maxZ - minZ) / cell) + 2;
    this.a = new Float32Array(this.nx * this.nz).fill(fill);
  }
  /** bilinear sample, clamped at the edges */
  at(x, z) {
    let fx = (x - this.minX) * this.inv, fz = (z - this.minZ) * this.inv;
    if (fx < 0) fx = 0; else if (fx > this.nx - 1.001) fx = this.nx - 1.001;
    if (fz < 0) fz = 0; else if (fz > this.nz - 1.001) fz = this.nz - 1.001;
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, nx = this.nx, a = this.a;
    const i = iz * nx + ix;
    const v0 = a[i] + (a[i + 1] - a[i]) * tx, v1 = a[i + nx] + (a[i + nx + 1] - a[i + nx]) * tx;
    return v0 + (v1 - v0) * tz;
  }
}

/** separable running min over a (2r+1) window (naive, r small) */
function erode(g, r) {
  const { nx, nz, a } = g, tmp = new Float32Array(a.length);
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    let m = Infinity; const x0 = Math.max(0, x - r), x1 = Math.min(nx - 1, x + r);
    for (let k = x0; k <= x1; k++) { const v = a[z * nx + k]; if (v < m) m = v; }
    tmp[z * nx + x] = m;
  }
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    let m = Infinity; const z0 = Math.max(0, z - r), z1 = Math.min(nz - 1, z + r);
    for (let k = z0; k <= z1; k++) { const v = tmp[k * nx + x]; if (v < m) m = v; }
    a[z * nx + x] = m;
  }
}
/** separable box blur, radius r (edge-clamped) */
function blur(g, r) {
  const { nx, nz, a } = g, tmp = new Float32Array(a.length), w = 2 * r + 1;
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    let s = 0; for (let k = -r; k <= r; k++) s += a[z * nx + Math.min(nx - 1, Math.max(0, x + k))];
    tmp[z * nx + x] = s / w;
  }
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    let s = 0; for (let k = -r; k <= r; k++) s += tmp[Math.min(nz - 1, Math.max(0, z + k)) * nx + x];
    a[z * nx + x] = s / w;
  }
}

/** polynomial smooth minimum: always <= min(a,b) */
function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

// per-biome terrain character --------------------------------------------------------------------------------
const CHARACTER = {
  shallows: { clear: 12, follow0: 40, follow1: 240, farAmp: 7, dune: 3.4, duneWL: 75, ridge: 15, ridgeWL: 190, ridgeFrom: 24, mound: 0, wall: 0, rock: 0.25, sand: 0.92, erode: null },
  fleet:    { clear: 20, follow0: 50, follow1: 220, farAmp: 3, dune: 1.3, duneWL: 190, ridge: 9, ridgeWL: 320, ridgeFrom: 45, mound: 1, wall: 0, rock: 0.35, sand: 0.8,
              erode: { depth: 4, wl: 42, fine: 1.6, fineWl: 21, ledge: 0.3, band: 9 } },
  trench:   { clear: 9, follow0: 22, follow1: 115, farAmp: 8, dune: 0.8, duneWL: 90, ridge: 0, ridgeWL: 120, ridgeFrom: 25, mound: 0, wall: 1, rock: 1, sand: 0.22,
              erode: { depth: 7, wl: 46, fine: 2.6, fineWl: 22, ledge: 0.5, band: 11 } },
};

// ---------------------------------------------------------------------------------------------------------------
// createTerrainField
// ---------------------------------------------------------------------------------------------------------------
export function createTerrainField(track, biome, seed = 1) {
  const kind = CHARACTER[biome && biome.id] ? biome.id : 'shallows';
  const C = CHARACTER[kind];
  const sd = (seed | 0) || 1;
  const N1 = makeNoise(sd * 7 + 11), N2 = makeNoise(sd * 13 + 5), N3 = makeNoise(sd * 29 + 3);

  const P = track.P, Rr = track.R, nS = track.sampleCount;
  const MARGIN = 350;
  const bb = track.bounds;
  const bounds = { minX: bb.min.x - MARGIN, maxX: bb.max.x + MARGIN, minZ: bb.min.z - MARGIN, maxZ: bb.max.z + MARGIN };

  // --- track statistics -----------------------------------------------------------------------------------------
  let yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < nS; i++) { const y = P[i * 3 + 1]; if (y < yMin) yMin = y; if (y > yMax) yMax = y; }
  const farBase = kind === 'trench' ? yMax + 28 /* plateau above the shallowest corridor */ : yMin - 22 - (kind === 'fleet' ? 8 : 0);

  // per-sample clearance target below the corridor edge (natural seabed), by section type
  const clr = new Float32Array(nS);
  for (let i = 0; i < nS; i++) {
    const sec = track.sectionAt(i * track.ds);
    let c = C.clear;
    if (sec.type === 'skim') c = 5.5;               // seabed hugs the corridor
    else if (sec.type === 'canyon' || sec.type === 'cavern') c = Math.min(c, 8);
    clr[i] = c;
  }

  // --- baked grids ------------------------------------------------------------------------------------------------
  // (a) distance to the centerline (horizontal) + track-following level, 8 m cells
  const CELL = 8, DMAX = C.follow1 + 24, SIG = 48;
  const gDist = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, CELL, DMAX);
  const gNum = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, CELL, 0);
  const gDen = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, CELL, 0);
  {
    const stride = Math.max(1, Math.round(4 / track.ds));
    const rad = Math.ceil(DMAX / CELL);
    const inv2s = 1 / (2 * SIG * SIG);
    for (let i = 0; i < nS; i += stride) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      const target = y - Rr[i] - clr[i];
      const cx = Math.round((x - gDist.minX) / CELL), cz = Math.round((z - gDist.minZ) / CELL);
      for (let dz = -rad; dz <= rad; dz++) {
        const gz = cz + dz; if (gz < 0 || gz >= gDist.nz) continue;
        for (let dx = -rad; dx <= rad; dx++) {
          const gx = cx + dx; if (gx < 0 || gx >= gDist.nx) continue;
          const px = gDist.minX + gx * CELL - x, pz = gDist.minZ + gz * CELL - z;
          const d2 = px * px + pz * pz;
          if (d2 > DMAX * DMAX) continue;
          const idx = gz * gDist.nx + gx, d = Math.sqrt(d2);
          if (d < gDist.a[idx]) gDist.a[idx] = d;
          const w = Math.exp(-d2 * inv2s);
          gNum.a[idx] += w * target; gDen.a[idx] += w;
        }
      }
    }
    blur(gDist, 1);
  }

  // (b) hard ceiling envelope, 3 m cells
  const CC = 3, E = 46, HCONE = 62;
  const gCeil = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, CC, 400);
  {
    const stride = Math.max(1, Math.round(2 / track.ds));
    for (let i = 0; i < nS; i += stride) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], r = Rr[i];
      const rho = r + 4 + 1.5;                         // footprint radius (+ stride coverage)
      const hp = y - r - 3 - 0.9;                      // plateau height (+ safety)
      const H = Math.max(HCONE, 12 - hp);              // ramp reaches above the surface at e = E, so the reach edge never binds
      const reach = rho + E, rc = Math.ceil(reach / CC);
      const cx = Math.round((x - gCeil.minX) / CC), cz = Math.round((z - gCeil.minZ) / CC);
      for (let dz = -rc; dz <= rc; dz++) {
        const gz = cz + dz; if (gz < 0 || gz >= gCeil.nz) continue;
        for (let dx = -rc; dx <= rc; dx++) {
          const gx = cx + dx; if (gx < 0 || gx >= gCeil.nx) continue;
          const px = gCeil.minX + gx * CC - x, pz = gCeil.minZ + gz * CC - z;
          const d = Math.sqrt(px * px + pz * pz);
          const e = d - rho;
          const v = e <= 0 ? hp : (e >= E ? hp + H : hp + H * (e / E) * (e / E));
          const idx = gz * gCeil.nx + gx;
          if (v < gCeil.a[idx]) gCeil.a[idx] = v;
        }
      }
    }
    // erode (radius 4 cells = 12 m) then blur (2 x radius 2 => reach 4 cells) : blur(erode(C)) <= C everywhere
    erode(gCeil, 4); blur(gCeil, 2); blur(gCeil, 2);
    for (let i = 0; i < gCeil.a.length; i++) gCeil.a[i] -= 1.1;   // bilinear/interpolation safety margin
  }

  // --- natural height ---------------------------------------------------------------------------------------------
  const tmp = { h: 0, rock: 0, sand: 1 };
  function natural(x, z, out) {
    const d = gDist.at(x, z);
    const den = gDen.at(x, z);
    const far = farBase + N3(x / 420 + 31.7, z / 420 - 12.3) * C.farAmp;
    let lv = den > 1e-12 ? gNum.at(x, z) / den : far;
    const wFollow = 1 - smoothstep(C.follow0, C.follow1, d);
    let h = lerp(far, lv, wFollow);
    let rock = 0, sand = 1;
    const nearMask = smoothstep(6, 70, d);                   // features calm down right next to the corridor
    // gentle large-scale undulation (all biomes)
    h += N1(x / 160, z / 160) * 2.2;
    if (kind === 'shallows') {
      const dune = N2(x / C.duneWL, z / (C.duneWL * 1.4)) * 0.65 + N1(x / (C.duneWL * 0.37) + 7, z / (C.duneWL * 0.5)) * 0.35;
      h += dune * C.dune * (0.35 + 0.65 * nearMask);
      // reef ridges: ridged noise, only well away from the corridor
      let rg = 1 - Math.abs(N3(x / C.ridgeWL + 3.1, z / C.ridgeWL - 7.7));
      rg = rg * rg;
      const rm = smoothstep(0.5, 0.9, rg) * smoothstep(C.ridgeFrom, C.ridgeFrom + 50, d);
      h += rm * C.ridge * (0.7 + 0.3 * N2(x / 33, z / 33));
      rock = clamp(rm * 1.2, 0, 1);
      sand = clamp(0.96 - rm * 1.05 - 0.1 * smoothstep(0.1, 0.9, 0.5 - 0.5 * dune), 0, 1);
    } else if (kind === 'fleet') {
      h += N2(x / C.duneWL, z / C.duneWL) * C.dune;
      // debris mounds
      let m = 0;
      const cs = 85, ix = Math.floor(x / cs), iz = Math.floor(z / cs);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const cx = ix + a, cz = iz + b;
        if (hash2(cx, cz, sd) > 0.5) continue;
        const mx = (cx + 0.15 + 0.7 * hash2(cx, cz, sd + 1)) * cs, mz = (cz + 0.15 + 0.7 * hash2(cx, cz, sd + 2)) * cs;
        const rad = 14 + 22 * hash2(cx, cz, sd + 3), ht = 3 + 6 * hash2(cx, cz, sd + 4);
        const dd = ((x - mx) * (x - mx) + (z - mz) * (z - mz)) / (rad * rad);
        if (dd < 4) m += ht * Math.exp(-dd * 1.2);
      }
      h += m * smoothstep(14, 55, d);
      let rg = 1 - Math.abs(N3(x / C.ridgeWL + 9.1, z / C.ridgeWL + 2.2)); rg = rg * rg * rg * rg;
      const rm = smoothstep(0.6, 0.95, rg) * smoothstep(C.ridgeFrom, C.ridgeFrom + 70, d);
      h += rm * C.ridge;
      rock = clamp(m * 0.09 + rm * 0.9, 0, 1);
      sand = clamp(0.85 - m * 0.07 - rm * 0.8, 0, 1);
    } else { // trench
      // canyon wall rock: ridged multi-octave, strongest on the walls
      let amp = 1, f = 1 / 95, sum = 0, nrm = 0;
      for (let o = 0; o < 3; o++) { const n0 = N1(x * f + o * 17.3, z * f - o * 9.1); const n = 1 - Math.sqrt(n0 * n0 + 0.02); sum += n * n * amp; nrm += amp; amp *= 0.42; f *= 2.2; }
      sum /= nrm;                                              // ~0..1 (soft ridges)
      const wall = smoothstep(C.follow0 - 4, C.follow1, d);
      h += (sum - 0.45) * (5 + 26 * wall);
      h += N2(x / 26, z / 26) * 0.9 * (0.3 + wall);
      // sediment terraces on the walls (smooth steps)
      const tv = N2(x / 150 + 5, z / 150) * 3.2 + 3.2, tf = Math.floor(tv), tt = tv - tf;
      h += (tf + tt * tt * (3 - 2 * tt)) * 1.3 * wall;
      rock = clamp(0.55 + wall * 0.5 + (sum - 0.45) * 0.8, 0, 1);
      // dark silt pockets on the trench floor, bare rock on the walls
      sand = clamp((1 - wall) * (0.15 + 0.7 * smoothstep(-0.25, 0.45, N2(x / 45 + 71, z / 45 - 5))) - 0.1 * (sum - 0.45), 0, 1);
    }
    // never above the surface band; soft clamp
    h = smin(h, -6, 8);
    out.h = h; out.rock = rock; out.sand = sand;
    return out;
  }

  // --- erosion: gullies and rock ledges on slopes -------------------------------------------------------------------
  // Both only ever LOWER the floor, and are applied after the corridor clamp, so the HARD GUARANTEE still holds.
  // Gully direction comes from a coarse, blurred copy of the uneroded floor: stripes run downhill, and the second
  // octave is steered by the first one's own slopes, which makes the small gullies branch into the big ones.
  const ER = C.erode, EC = 8;
  let gGx = null, gGz = null;
  if (ER) {
    const base = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, EC, 0);
    for (let j = 0; j < base.nz; j++) {
      const z = base.minZ + j * EC;
      for (let i = 0; i < base.nx; i++) {
        const x = base.minX + i * EC;
        natural(x, z, tmp);
        base.a[j * base.nx + i] = smin(tmp.h, gCeil.at(x, z), 3.5);
      }
    }
    blur(base, 2);
    gGx = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, EC, 0);
    gGz = new Grid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, EC, 0);
    const { nx, nz, a } = base;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      gGx.a[k] = (a[j * nx + Math.min(nx - 1, i + 1)] - a[j * nx + Math.max(0, i - 1)]) / (2 * EC);
      gGz.a[k] = (a[Math.min(nz - 1, j + 1) * nx + i] - a[Math.max(0, j - 1) * nx + i]) / (2 * EC);
    }
  }

  // one octave of directional stripes: v in [-1, 1] varies ACROSS (ax, az), dv = its derivative along that vector
  const gul = { v: 0, dv: 0 };
  function stripes(x, z, wl, ax, az, salt) {
    const px = x / wl, pz = z / wl, ix = Math.floor(px), iz = Math.floor(pz);
    let c = 0, s = 0, wsum = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = ix + i, cz = iz + j;
      const ux = px - cx - 0.25 - 0.5 * hash2(cx, cz, salt), uz = pz - cz - 0.25 - 0.5 * hash2(cx, cz, salt + 1);
      const r2 = (ux * ux + uz * uz) / 1.5625;             // support radius 1.25 cells: nothing outside the 3x3
      if (r2 >= 1) continue;
      const w = (1 - r2) * (1 - r2) * (1 - r2), ph = (ux * ax + uz * az) * Math.PI * 2;
      c += Math.cos(ph) * w; s += Math.sin(ph) * w; wsum += w;
    }
    const len = Math.max(Math.sqrt(c * c + s * s), 0.4 * wsum) || 1;
    gul.v = c / len; gul.dv = (-s / len) * (Math.PI * 2 / wl);
  }

  /** `cell` = vertex spacing of the mesh asking (0 = full detail): features it cannot resolve are left out */
  function erosion(x, z, h, cell) {
    if (cell > 16) return h;
    const gx = gGx.at(x, z), gz = gGz.at(x, z), slope = Math.sqrt(gx * gx + gz * gz);
    const mask = smoothstep(0.1, 0.55, slope);
    if (mask <= 0) return h;
    const ax = -gz / slope, az = gx / slope;                 // unit vector across the slope
    const wx = x + N1(x / 37 + 11, z / 37) * 9, wz = z + N1(x / 37, z / 37 + 23) * 9;     // meandering channels
    const vary = clamp(0.75 + 0.9 * N3(x / 130 - 4, z / 130 + 6), 0.25, 1.25);            // not evenly combed
    stripes(wx, wz, ER.wl, ax, az, sd + 101);
    const v1 = gul.v, dv1 = gul.dv;
    let cut = ER.depth * (0.5 - 0.5 * v1) * vary;
    if (cell <= 7) {
      // steer the small gullies by the slope *including* the big ones
      const k = ER.depth * 0.5 * dv1 * 0.9;
      const sx = gx + k * ax, sz = gz + k * az, l = Math.sqrt(sx * sx + sz * sz) || 1;
      stripes(wx, wz, ER.fineWl, -sz / l, sx / l, sd + 211);
      cut += ER.fine * (0.5 - 0.5 * gul.v) * (1.5 - vary * 0.7);
    }
    h -= cut * mask;
    const ledge = cell <= 8 ? ER.ledge * mask * (1 - smoothstep(0.6, 1.3, slope)) * smoothstep(-0.05, 0.35, N2(x / 55 - 9, z / 55 + 4)) : 0;
    if (ledge > 0) {
      const t = (h + N2(x / 48 + 3, z / 48 - 8) * 6) / ER.band, f = t - Math.floor(t);
      h += (f * f * f - f) * ER.band * ledge;                 // flat bench, then a steep riser (always <= 0)
    }
    return h;
  }

  function floorY(x, z, cell = 0) {
    natural(x, z, tmp);
    const h = smin(tmp.h, gCeil.at(x, z), 3.5);
    return ER ? erosion(x, z, h, cell) : h;
  }

  function normalAt(x, z, out) {
    const e = 1.5;
    const hx = floorY(x + e, z) - floorY(x - e, z), hz = floorY(x, z + e) - floorY(x, z - e);
    let nx = -hx, ny = 2 * e, nz = -hz;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= l; ny /= l; nz /= l;
    if (out && typeof out.set === 'function') return out.set(nx, ny, nz);
    if (!out) out = {};
    out.x = nx; out.y = ny; out.z = nz; return out;
  }

  function sandAmount(x, z) {
    natural(x, z, tmp);
    const grain = N2(x / 18 + 100, z / 18) * 0.5 + N1(x / 5 + 40, z / 5) * 0.2;
    return clamp(tmp.sand + grain * 0.14, 0, 1);
  }

  return { floorY, normalAt, sandAmount, bounds, kind };
}
