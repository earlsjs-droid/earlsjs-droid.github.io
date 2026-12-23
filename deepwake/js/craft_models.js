// craft_models.js — the six racer silhouettes. Local space: nose toward -Z, up +Y, thrusters at +Z, ~5 m long.
//   0 Manta  swept wing body, long fins (hero)        3 Shell  nautilus canopy, curved fins
//   1 Dart   needle fuselage, tiny delta fins         4 Twin   twin torpedo hulls + bridge wing
//   2 Hammer hammerhead prow, twin rear pods          5 Ray    flat delta stingray, whip tail
// buildVariant(variant, quality) -> { hull, glass, nozzles, joints, panel, tris, size }
//   joints: [{ pivot, axis, kx, ky, idle }]   (ids 1..6 in aJ.x): angle = kx*steerX + ky*steerY (+ idle flutter), rad
import * as THREE from 'three';
import { Builder, F, sstep, makeDetail, ringZ, ringFrame, fuselage, foilLoft, tube, nozzle, ellipsoid, bodyShape, cosSpace, linSpace } from './craft_geo.js';

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const mx = Math.max, mn = Math.min, ab = Math.abs;

export const VARIANT_NAMES = ['Manta', 'Dart', 'Hammer', 'Shell', 'Twin', 'Ray'];

// elliptical tip rounding factor for a span fraction a (1 = tip)
const tipRound = (a, from) => Math.sqrt(mx(0.0004, 1 - Math.pow(mx(0, (a - from) / (1 - from)), 2)));

// generic painters ---------------------------------------------------------------------------------------------------
const trimBelly = (ny, k = 0.35) => F(-ny - k, 0.8);          // dark underside
function nozzleMeta(list, x, y, z, r) { list.push({ x, y, z, r }); }

// ===============================================================================================================
// 0  MANTA
// ===============================================================================================================
function manta(d) {
  const b = new Builder(), g = new Builder(), nozzles = [], joints = [];
  const X = 2.5;
  // joints: 1 right elevon, 2 left elevon, 3 right rudder, 4 left rudder
  joints.push({ pivot: [1.5, 0, 0.8], axis: [1, 0, 0.08], kx: -0.30, ky: -0.38, idle: 0.025 });
  joints.push({ pivot: [-1.5, 0, 0.8], axis: [1, 0, -0.08], kx: 0.30, ky: -0.38, idle: 0.025 });
  joints.push({ pivot: [0.56, 0.5, 1.8], axis: [0.12, 1, 0], kx: 0.5, ky: 0, idle: 0.02 });
  joints.push({ pivot: [-0.56, 0.5, 1.8], axis: [-0.12, 1, 0], kx: 0.5, ky: 0, idle: 0.02 });

  // wing body (one continuous loft, tip to tip)
  foilLoft(b, d, {
    ns: 26, half: 14,
    spec: s => {
      const sx = 2 * s - 1, a = ab(sx), x = sx * X, tr = tipRound(a, 0.8);
      const zLE = -2.55 + 3.0 * Math.pow(a, 1.55), zTE = 1.9 - 0.7 * Math.pow(a, 1.4);
      const zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
      return { o: [x, 0.2 * a * a, zc - hc], ch: [0, 0, 2 * hc], n: [0, 1, 0], T: (0.12 + 0.6 * Math.pow(1 - a, 1.7)) * (0.35 + 0.65 * tr) };
    },
    paint: (p, nx, ny, nz, o) => {
      const [x, y, z, c, side] = p, a = ab(x) / X;
      o.L[0] = mx(F(0.1 - c, 0.9), F((a - 0.78) * 3, 1.2), side > 0 ? F(0.11 - ab(x), 0.9) * F(1.3 - c * 3, 1) : 0);
      o.L[1] = mx(trimBelly(ny, 0.05) * (side < 0 ? 1 : 0), side > 0 ? F(c - 0.93, 0.3) : 0);
      o.L[3] = 1;
      o.E[0] = mx(mx(F((a - 0.9) * 4, 1.2) * (side > 0 ? 1 : 0), F(0.03 - c, 0.025) * F(0.9 - a, 0.3)),
        (side > 0 ? 1 : 0) * F(c - 0.972, 0.02) * F(a - 0.2, 0.2) * F(0.86 - a, 0.15));   // neon leading edge + trailing-edge line + tip lights
      // elevon hinge: trailing 30% outboard
      const w = sstep(0.66, 0.78, c) * sstep(0.34, 0.5, a) * (1 - sstep(0.9, 0.98, a));
      if (w > 0) { o.J[0] = x > 0 ? 1 : 2; o.J[1] = w; o.L[0] = mx(o.L[0], F(c - 0.72, 0.4) * sstep(0.34, 0.5, a) * (1 - sstep(0.9, 0.98, a)) * (side > 0 ? 1 : 0)); }
    },
  });
  // spine / engine housing
  fuselage(b, d, {
    z0: -0.55, z1: 2.15, ns: 14, K: 20,
    prof: t => { const s = bodyShape(t, 0.45, 0.12, 0.8, 0.5, 0.8); return { w: 0.36 * s, hT: 0.62 * s, hB: 0.2 * s, cy: 0.18, n: 2.3 }; },
    paint: (p, nx, ny, nz, o) => {
      o.L[0] = F(0.1 - ab(p[0]), 0.8) * (ny > 0.2 ? 1 : 0);
      o.L[1] = trimBelly(ny, 0.1); o.L[3] = 1;
      o.E[0] = F(0.028 - ab(p[0]), 0.02) * (ny > 0.55 ? 1 : 0) * F(p[2] - 0.35, 0.3) * F(1.95 - p[2], 0.2);   // dorsal spine light
    },
  });
  // engine nacelles + nozzles
  for (const sx of [-1, 1]) {
    fuselage(b, d, {
      z0: -0.1, z1: 2.3, ns: 12, K: 16,
      prof: t => { const s = bodyShape(t, 0.28, 0.1, 0.6, 0.4, 0.92); return { w: 0.31 * s, hT: 0.31 * s, hB: 0.29 * s, cx: sx * 0.55, cy: 0.04, n: 2 }; },
      paint: (p, nx, ny, nz, o) => {
        o.L[1] = mx(F(-ny - 0.25, 0.7), F(p[2] - 1.95, 0.6)); o.L[0] = F(0.12 - ab(ny - 0.15), 0.5) * F(p[2] - 0.3, 1.5); o.L[3] = 1;
        o.E[1] = F(0.14 - (p[2] + 0.02), 0.2) * F(0.2 - ab(nx), 0.5);    // intake glow at the nacelle nose
        o.E[3] = F(-ny - 0.55, 0.3) * F(p[2] - 0.5, 1.0) * F(1.9 - p[2], 1.0);       // under-glow strip
      },
    });
    nozzle(b, d, sx * 0.55, 0.04, 2.66, 0.5, 0.27);
    nozzleMeta(nozzles, sx * 0.55, 0.04, 2.66, 0.27);
  }
  // rudders (vertical fins on the nacelles) — hinge the rear 40%
  for (const sx of [-1, 1]) {
    foilLoft(b, d, {
      ns: 8, half: 10, lin: true,
      spec: s => {
        const h = s * 0.95, tr = tipRound(s, 0.78);
        const zLE = 1.0 + 0.8 * h, zTE = 2.35;
        const zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [sx * (0.55 + 0.14 * h), 0.3 + h, zc - hc], ch: [0, 0, 2 * hc], n: [1, 0, 0], T: 0.075 * (0.5 + 0.5 * tr) };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3];
        o.L[0] = mx(F(0.14 - c, 0.8), F(c - 0.62, 0.8)); o.L[1] = F(p[1] - 1.15, 0.2) * 0; o.L[3] = 1;
        o.E[0] = F(p[1] - 1.05, 0.14) * F(0.9 - c, 0.5);
        const w = sstep(0.52, 0.7, c);
        if (w > 0) { o.J[0] = sx > 0 ? 3 : 4; o.J[1] = w; }
      },
    });
  }
  // winglets: long swept fins at the wing tips
  for (const sx of [-1, 1]) {
    foilLoft(b, d, {
      ns: 8, half: 10, lin: true,
      spec: s => {
        const h = s * 0.8, tr = tipRound(s, 0.75);
        const zLE = 0.0 + 1.05 * h, zTE = 1.55 + 0.1 * h;
        const zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [sx * (2.36 + 0.4 * h), 0.19 + h * 0.95, zc - hc], ch: [0, 0, 2 * hc], n: [1, 0, 0], T: 0.06 * (0.5 + 0.5 * tr) };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3];
        o.L[0] = F(0.5 - c * 0.9, 0.9); o.L[1] = F(c - 0.9, 0.25); o.L[3] = 1;
        o.E[0] = F(p[1] - 0.82, 0.12) * F(0.7 - c, 0.5);
      },
    });
  }
  // canopy + cockpit
  ellipsoid(g, d, [0, 0.3, -0.95], 0.27, 0.3, 0.72, { K: 16, ns: 10 });
  ellipsoid(b, d, [0, 0.26, -0.95], 0.23, 0.24, 0.62, {
    K: 12, ns: 8,
    paint: (p, nx, ny, nz, o) => { o.L[1] = 1; o.E[0] = F(p[1] - 0.38, 0.1) * F(0.18 - ab(p[0]), 0.3); },
  });
  return { b, g, nozzles, joints, panel: [0.85, 0.2, 0.55, 0.011], size: [5, 1.3, 5.3] };
}

// ===============================================================================================================
// 1  DART
// ===============================================================================================================
function dart(d) {
  const b = new Builder(), g = new Builder(), nozzles = [], joints = [];
  // joints: 1/2 all-moving tailplanes, 3 rudder, 4/5 canards
  joints.push({ pivot: [0.3, -0.04, 1.2], axis: [1, 0, 0], kx: -0.25, ky: -0.4, idle: 0.02 });
  joints.push({ pivot: [-0.3, -0.04, 1.2], axis: [1, 0, 0], kx: 0.25, ky: -0.4, idle: 0.02 });
  joints.push({ pivot: [0, 0.4, 1.95], axis: [0, 1, 0], kx: 0.5, ky: 0, idle: 0.015 });
  joints.push({ pivot: [0.3, 0, -1.4], axis: [1, 0, 0], kx: 0.15, ky: 0.35, idle: 0 });
  joints.push({ pivot: [-0.3, 0, -1.4], axis: [1, 0, 0], kx: -0.15, ky: 0.35, idle: 0 });

  fuselage(b, d, {
    z0: -3.05, z1: 2.1, ns: 26, K: 20,
    prof: t => { const s = bodyShape(t, 0.56, 0.2, 1.5, 0.55, 0.66); return { w: 0.31 * s, hT: 0.29 * s, hB: 0.22 * s, cy: 0.0, n: 2.2 }; },
    paint: (p, nx, ny, nz, o) => {
      const z = p[2];
      o.L[0] = mx(F(0.14 - ab(ny - 0.0), 0.7) * F(z + 2.4, 1.2), F(0.16 - ab(p[0]), 0.8) * (ny > 0.45 ? 1 : 0) * F(z + 0.4, 0.8));
      o.L[1] = mx(trimBelly(ny, 0.42), F(z - 1.75, 0.35));
      o.L[2] = F(0.2 - ab(z - 0.2), 0.3) * F(ab(nx) - 0.7, 0.2);
      o.L[3] = 1;
      o.E[0] = F(0.04 - ab(z + 1.55), 0.1) * F(ab(nx) - 0.55, 0.3) * 0;
      o.E[1] = F(0.3 - ab(z + 0.55), 0.2) * F(0.075 - ab(p[1] + 0.0), 0.06) * F(ab(nx) - 0.55, 0.2);   // side intake slits
      o.E[3] = F(-ny - 0.78, 0.15) * F(z + 0.2, 0.8) * F(1.4 - z, 0.8);
    },
  });
  // tail block carrying the two nozzles (flat & wide)
  fuselage(b, d, {
    z0: 1.2, z1: 2.3, ns: 6, K: 16,
    prof: t => { const s = bodyShape(t, 0.35, 0.12, 0.6, 0.4, 0.95); return { w: 0.36 * s, hT: 0.21 * s, hB: 0.17 * s, n: 3 }; },
    paint: (p, nx, ny, nz, o) => { o.L[1] = 0.8 + 0.2 * F(-ny, 0.5); o.L[3] = 1; },
  });
  for (const sx of [-1, 1]) { nozzle(b, d, sx * 0.17, -0.02, 2.62, 0.45, 0.15); nozzleMeta(nozzles, sx * 0.17, -0.02, 2.62, 0.15); }
  // delta tailplanes
  for (const sx of [-1, 1]) {
    foilLoft(b, d, {
      ns: 7, half: 10, lin: true,
      spec: s => {
        const x = sx * (0.22 + s * 0.85), tr = tipRound(s, 0.7);
        const zLE = 0.55 + 1.0 * s, zTE = 1.95 - 0.05 * s, zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [x, -0.03 + 0.04 * s, zc - hc], ch: [0, 0, 2 * hc], n: [0, 1, 0], T: 0.075 * (1 - 0.5 * s) * (0.4 + 0.6 * tr) };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3], a = (ab(p[0]) - 0.22) / 0.85;
        o.L[0] = mx(F(0.2 - c, 0.8), F(a - 0.7, 0.6)); o.L[1] = p[4] < 0 ? 0.9 : 0; o.L[3] = 1;
        o.E[0] = mx(F(a - 0.88, 0.08) * (p[4] > 0 ? 1 : 0), (p[4] > 0 ? 1 : 0) * F(c - 0.94, 0.04) * F(0.8 - a, 0.2));
        o.J[0] = sx > 0 ? 1 : 2; o.J[1] = 1;
      },
    });
  }
  // dorsal fin (rudder)
  foilLoft(b, d, {
    ns: 8, half: 10, lin: true,
    spec: s => {
      const h = s * 0.62, tr = tipRound(s, 0.75);
      const zLE = 1.0 + 0.85 * h, zTE = 2.2, zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
      return { o: [0, 0.22 + h, zc - hc], ch: [0, 0, 2 * hc], n: [1, 0, 0], T: 0.065 * (0.5 + 0.5 * tr) };
    },
    paint: (p, nx, ny, nz, o) => {
      const c = p[3];
      o.L[0] = F(c - 0.58, 0.8); o.L[1] = F(0.1 - c, 0.5); o.L[3] = 1; o.E[0] = F(p[1] - 0.76, 0.08) * F(0.9 - c, 0.5);
      const w = sstep(0.5, 0.68, c); if (w > 0) { o.J[0] = 3; o.J[1] = w; }
    },
  });
  // canards
  for (const sx of [-1, 1]) {
    foilLoft(b, d, {
      ns: 4, half: 8, lin: true,
      spec: s => {
        const x = sx * (0.2 + s * 0.4), tr = tipRound(s, 0.6);
        const zLE = -1.75 + 0.4 * s, zTE = -1.1 + 0.05 * s, zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [x, -0.01, zc - hc], ch: [0, 0, 2 * hc], n: [0, 1, 0], T: 0.05 * (0.4 + 0.6 * tr) };
      },
      paint: (p, nx, ny, nz, o) => { o.L[0] = 0.7; o.L[1] = p[4] < 0 ? 0.9 : 0; o.L[3] = 1; o.J[0] = sx > 0 ? 4 : 5; o.J[1] = 1; },
    });
  }
  // canopy: slim teardrop
  fuselage(g, d, {
    z0: -0.9, z1: 0.95, ns: 12, K: 14,
    prof: t => { const s = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 0.85); return { w: 0.17 * s, hT: 0.26 * s, hB: 0.2 * s, cy: 0.17, n: 2 }; },
  });
  fuselage(b, d, {
    z0: -0.6, z1: 0.65, ns: 8, K: 12,
    prof: t => { const s = Math.sin(Math.PI * t); return { w: 0.13 * s, hT: 0.17 * s, hB: 0.12 * s, cy: 0.18, n: 2 }; },
    paint: (p, nx, ny, nz, o) => { o.L[1] = 1; o.E[0] = F(p[1] - 0.28, 0.08); },
  });
  return { b, g, nozzles, joints, panel: [0.7, 0.1, 0.19, 0.01], size: [2.1, 1.2, 5.4] };
}

// ===============================================================================================================
// 2  HAMMER
// ===============================================================================================================
function hammer(d) {
  const b = new Builder(), g = new Builder(), nozzles = [], joints = [];
  // joints: 1/2 pylon flaps, 3/4 rudders
  joints.push({ pivot: [0.7, 0, 1.15], axis: [1, 0, 0], kx: -0.3, ky: -0.38, idle: 0.02 });
  joints.push({ pivot: [-0.7, 0, 1.15], axis: [1, 0, 0], kx: 0.3, ky: -0.38, idle: 0.02 });
  joints.push({ pivot: [1.2, 0.8, 1.8], axis: [0, 1, 0], kx: 0.5, ky: 0, idle: 0.02 });
  joints.push({ pivot: [-1.2, 0.8, 1.8], axis: [0, 1, 0], kx: 0.5, ky: 0, idle: 0.02 });
  const X = 1.62;
  // the hammer head
  foilLoft(b, d, {
    ns: 24, half: 14,
    spec: s => {
      const sx = 2 * s - 1, a = ab(sx), x = sx * X, tr = tipRound(a, 0.86);
      const zLE = -2.62 + 0.45 * a * a - 0.0, ch = (1.2 - 0.25 * a * a) * tr, zc = zLE + 0.6 * (1.2 - 0.25 * a * a);
      return { o: [x, 0.0, zc - ch / 2], ch: [0, 0, ch], n: [0, 1, 0], T: (0.58 - 0.18 * a * a) * (0.3 + 0.7 * tr) };
    },
    paint: (p, nx, ny, nz, o) => {
      const [x, y, z, c, side] = p, a = ab(x) / X;
      o.L[0] = mx(F(0.2 - c, 0.8) * F(0.5 + 0.4 * (side > 0 ? 1 : 0) - 0.0, 1), F(ab(x) - 1.2, 0.5) * (side > 0 ? 1 : 0)) * 1;
      o.L[0] = mx(o.L[0], F(0.1 - ab(x), 0.8) * (side > 0 ? 1 : 0));
      o.L[1] = mx(side < 0 ? 0.95 : 0, F(c - 0.9, 0.25));
      o.L[3] = 1;
      o.E[1] = F(0.1 - c, 0.35) * F(0.78 - ab(x), 0.5) * F(ab(x) - 0.22, 0.4);            // glowing intake lip
      o.E[0] = mx(F(a - 0.9, 0.1) * (side > 0 ? 1 : 0), (side > 0 ? 1 : 0) * F(c - 0.955, 0.025) * F(0.88 - a, 0.15));   // eye lights + trailing-edge line
    },
  });
  // central fuselage + spine
  fuselage(b, d, {
    z0: -2.0, z1: 2.3, ns: 16, K: 20,
    prof: t => { const s = bodyShape(t, 0.22, 0.18, 0.55, 0.5, 0.55); return { w: 0.42 * s, hT: 0.38 * s, hB: 0.28 * s, cy: 0.04, n: 2.5 }; },
    paint: (p, nx, ny, nz, o) => {
      o.L[0] = F(0.12 - ab(p[0]), 0.8) * (ny > 0.3 ? 1 : 0) * F(p[2] + 0.1, 1);
      o.L[1] = trimBelly(ny, 0.3); o.L[3] = 1;
      o.E[3] = F(-ny - 0.6, 0.25) * F(p[2] + 0.5, 0.8) * F(1.7 - p[2], 0.8);
    },
  });
  // rear pods on pylons
  for (const sx of [-1, 1]) {
    fuselage(b, d, {
      z0: -0.2, z1: 2.4, ns: 12, K: 16,
      prof: t => { const s = bodyShape(t, 0.2, 0.08, 0.55, 0.5, 0.92); return { w: 0.42 * s, hT: 0.4 * s, hB: 0.38 * s, cx: sx * 1.18, cy: -0.02, n: 2 }; },
      paint: (p, nx, ny, nz, o) => {
        o.L[0] = F(0.1 - ab(ny - 0.2), 0.45) * F(p[2] + 0.1, 1.3);
        o.L[1] = mx(trimBelly(ny, 0.3), F(p[2] - 2.0, 0.5)); o.L[3] = 1;
        o.E[1] = F(0.18 - (p[2] + 0.2), 0.2) * F(0.35 - ab(nx), 0.4);
        o.E[3] = F(-ny - 0.55, 0.3) * F(p[2] - 0.3, 1) * F(1.9 - p[2], 1);
      },
    });
    nozzle(b, d, sx * 1.18, -0.02, 2.78, 0.55, 0.34);
    nozzleMeta(nozzles, sx * 1.18, -0.02, 2.78, 0.34);
    // pylon wing
    foilLoft(b, d, {
      ns: 6, half: 10, lin: true,
      spec: s => {
        const x = sx * (0.3 + s * 0.85);
        const zLE = -0.25 + 0.7 * s, zTE = 1.75 - 0.0 * s;
        return { o: [x, -0.03, zLE], ch: [0, 0, zTE - zLE], n: [0, 1, 0], T: 0.15 - 0.05 * s };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3];
        o.L[0] = F(0.14 - c, 0.8); o.L[1] = p[4] < 0 ? 0.95 : F(c - 0.72, 0.3); o.L[3] = 1;
        const w = sstep(0.62, 0.74, c); if (w > 0) { o.J[0] = sx > 0 ? 1 : 2; o.J[1] = w; }
      },
    });
    // vertical stabiliser
    foilLoft(b, d, {
      ns: 8, half: 10, lin: true,
      spec: s => {
        const h = s * 0.85, tr = tipRound(s, 0.78);
        const zLE = 0.95 + 0.85 * h, zTE = 2.45, zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [sx * (1.18 + 0.18 * h), 0.28 + h, zc - hc], ch: [0, 0, 2 * hc], n: [1, 0, 0], T: 0.08 * (0.5 + 0.5 * tr) };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3]; o.L[0] = mx(F(0.12 - c, 0.7), F(c - 0.6, 0.8)); o.L[1] = 0; o.L[3] = 1;
        o.E[0] = F(p[1] - 1.0, 0.1) * F(0.85 - c, 0.5);
        const w = sstep(0.5, 0.68, c); if (w > 0) { o.J[0] = sx > 0 ? 3 : 4; o.J[1] = w; }
      },
    });
  }
  // dorsal spine fin
  fuselage(b, d, {
    z0: -0.1, z1: 2.0, ns: 8, K: 12,
    prof: t => { const s = bodyShape(t, 0.5, 0.3, 0.8, 0.8); return { w: 0.06 * s, hT: 0.34 * s, hB: 0.05, cy: 0.38, n: 2 }; },
    paint: (p, nx, ny, nz, o) => { o.L[0] = 1; o.L[3] = 0; },
  });
  // canopy
  ellipsoid(g, d, [0, 0.34, -0.8], 0.3, 0.3, 0.8, { K: 16, ns: 10 });
  ellipsoid(b, d, [0, 0.3, -0.8], 0.25, 0.24, 0.68, { K: 12, ns: 8, paint: (p, nx, ny, nz, o) => { o.L[1] = 1; o.E[0] = F(p[1] - 0.42, 0.1) * F(0.2 - ab(p[0]), 0.3); } });
  return { b, g, nozzles, joints, panel: [0.95, 0.3, 0.6, 0.012], size: [3.3, 1.2, 5.4] };
}

// ===============================================================================================================
// 3  SHELL
// ===============================================================================================================
function shell(d) {
  const b = new Builder(), g = new Builder(), nozzles = [], joints = [];
  // joints: 1/2 crescent fins (pitch / flap), 3 rudder-ish tail flap
  joints.push({ pivot: [0.6, -0.1, 0.4], axis: [1, 0, 0.35], kx: -0.3, ky: -0.4, idle: 0.04 });
  joints.push({ pivot: [-0.6, -0.1, 0.4], axis: [1, 0, -0.35], kx: 0.3, ky: -0.4, idle: 0.04 });
  // hull: rounded egg
  fuselage(b, d, {
    z0: -2.5, z1: 2.25, ns: 18, K: 24,
    prof: t => { const s = bodyShape(t, 0.34, 0.32, 0.6, 0.55, 0.52); return { w: 0.86 * s, hT: 0.62 * s, hB: 0.46 * s, cy: -0.06, n: 2.3 }; },
    paint: (p, nx, ny, nz, o) => {
      const z = p[2];
      o.L[0] = F(0.16 - ab(ny - 0.0), 0.55) * F(z + 1.7, 1.3);
      o.L[1] = mx(trimBelly(ny, 0.45), F(z - 1.8, 0.35));
      o.L[2] = F(0.25 - ab(z - 0.1), 0.3) * F(ab(nx) - 0.82, 0.12);
      o.L[3] = 1;
      o.E[3] = F(-ny - 0.78, 0.15) * F(z + 1.5, 1) * F(1.4 - z, 1);
      o.E[0] = F(0.05 - ab(ny - 0.45), 0.12) * F(z + 0.6, 0.4) * F(1.4 - z, 0.4) * 0;
    },
  });
  // nautilus shell: log spiral tube behind the dome
  const cz = 0.95, cy = 0.52, th0 = 0.0, thMax = 7.0, R0 = 0.17, kb = 0.21;
  const R = th => R0 * Math.exp(kb * th);
  const rho = th => 0.56 * R(th);
  tube(b, d, {
    ns: 44, K: 20, lin: true,
    path: t => {
      const th = lerp(th0, thMax, t), r = R(th), al = Math.PI - (thMax - th);
      const px = 0, py = cy + r * Math.sin(al), pz = cz + r * Math.cos(al);
      // tangent in the yz plane
      const dr = kb * r, dy = dr * Math.sin(al) + r * Math.cos(al), dz = dr * Math.cos(al) - r * Math.sin(al);
      const l = Math.hypot(dy, dz) || 1;
      const ey = [0, -dz / l, dy / l];
      const rr = rho(th);
      return { c: [px, py, pz], ex: [1, 0, 0], ey, rx: rr * 0.78, ry: rr, n: 2 };
    },
    capStart: true,
    paint: (p, nx, ny, nz, o) => {
      const t = p[3];
      const rib = Math.sin(t * TAU * 6.5 + 0.7);
      o.L[0] = F(rib * 0.5 + 0.12 * 0, 1.0) * F(t - 0.12, 0.3);       // whorl ribs (accent)
      o.L[1] = F(0.2 - t, 0.2);
      o.L[3] = 0;
      o.E[0] = F(Math.sin(t * TAU * 6.5 + 0.7 + Math.PI) - 0.8, 0.2) * F(t - 0.2, 0.4) * 0;
    },
  });
  // canopy dome
  ellipsoid(g, d, [0, 0.34, -0.98], 0.64, 0.52, 1.05, { K: 20, ns: 12 });
  ellipsoid(b, d, [0, 0.3, -0.98], 0.52, 0.4, 0.9, { K: 14, ns: 8, paint: (p, nx, ny, nz, o) => { o.L[1] = 1; o.E[0] = F(p[1] - 0.52, 0.1) * F(0.3 - ab(p[0]), 0.4) * F(p[2] + 1.5, 0.3); } });
  // nozzles: one big, two small jets
  nozzle(b, d, 0, -0.1, 2.6, 0.5, 0.34); nozzleMeta(nozzles, 0, -0.1, 2.6, 0.34);
  for (const sx of [-1, 1]) { nozzle(b, d, sx * 0.62, -0.2, 2.35, 0.4, 0.13); nozzleMeta(nozzles, sx * 0.62, -0.2, 2.35, 0.13); }
  // crescent fins
  for (const sx of [-1, 1]) {
    foilLoft(b, d, {
      ns: 12, half: 10, lin: true,
      spec: s => {
        const x = sx * (0.62 + 1.5 * s), y = -0.12 - 0.8 * s * s;
        const zLE = -0.25 + 1.25 * Math.pow(s, 1.2), chord = (1.6 - 1.1 * s) * tipRound(s, 0.8);
        const dx = sx * 1.5, dy = -1.6 * s;
        const l = Math.hypot(dx, dy);
        return { o: [x, y, zLE], ch: [0, 0, chord], n: [-dy / l * sx, dx / l * sx, 0].map(v => v) , T: 0.13 * (1 - 0.7 * s) * (0.4 + 0.6 * tipRound(s, 0.8)) };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3], a = (ab(p[0]) - 0.62) / 1.5;
        o.L[0] = mx(F(0.14 - c, 0.7), F(a - 0.6, 0.8)); o.L[1] = p[4] < 0 ? 0.9 : 0; o.L[3] = 1;
        o.E[0] = mx(F(a - 0.88, 0.08) * (p[4] > 0 ? 1 : 0), (p[4] > 0 ? 1 : 0) * F(c - 0.955, 0.03) * F(0.8 - a, 0.15) * F(a - 0.1, 0.1));
        o.J[0] = sx > 0 ? 1 : 2; o.J[1] = sstep(0.05, 0.4, a);
      },
    });
  }
  return { b, g, nozzles, joints, panel: [0.8, 0.0, 0.5, 0.011], size: [4.2, 2.2, 5.1] };
}

// ===============================================================================================================
// 4  TWIN
// ===============================================================================================================
function twin(d) {
  const b = new Builder(), g = new Builder(), nozzles = [], joints = [];
  // joints: 1 canard, 2 elevator, 3/4 rudders
  joints.push({ pivot: [0, 0.1, -1.95], axis: [1, 0, 0], kx: 0, ky: 0.4, idle: 0.02 });
  joints.push({ pivot: [0, 0.95, 1.7], axis: [1, 0, 0], kx: 0, ky: -0.4, idle: 0.02 });
  joints.push({ pivot: [1.45, 0.6, 1.8], axis: [0.2, 1, 0], kx: 0.5, ky: 0, idle: 0.02 });
  joints.push({ pivot: [-1.45, 0.6, 1.8], axis: [-0.2, 1, 0], kx: 0.5, ky: 0, idle: 0.02 });
  const HX = 1.2;
  for (const sx of [-1, 1]) {
    fuselage(b, d, {
      z0: -2.65, z1: 2.4, ns: 18, K: 20,
      prof: t => { const s = bodyShape(t, 0.4, 0.14, 0.85, 0.5, 0.85); return { w: 0.4 * s, hT: 0.4 * s, hB: 0.38 * s, cx: sx * HX, cy: 0, n: 2 }; },
      paint: (p, nx, ny, nz, o) => {
        const z = p[2];
        o.L[0] = mx(F(0.12 - ab(ny - 0.1), 0.45) * F(z + 1.9, 1), F(0.12 - ab(z - 1.6), 0.3));
        o.L[1] = mx(trimBelly(ny, 0.35), F(z - 2.0, 0.4));
        o.L[2] = F(0.22 - ab(z - 0.5), 0.3) * F(ab(nx) - 0.8, 0.15) * (sx * nx > 0 ? 1 : 0);
        o.L[3] = 1;
        o.E[1] = F(0.15 - ab(z + 1.15), 0.12) * F(0.25 - ab(nx), 0.4);
        o.E[3] = F(-ny - 0.6, 0.25) * F(z + 0.4, 1) * F(1.7 - z, 1);
        o.E[0] = F(0.04 - ab(z + 2.2), 0.1) * 0;
      },
    });
    nozzle(b, d, sx * HX, 0, 2.78, 0.5, 0.31); nozzleMeta(nozzles, sx * HX, 0, 2.78, 0.31);
    // vertical tail on the outboard side
    foilLoft(b, d, {
      ns: 8, half: 10, lin: true,
      spec: s => {
        const h = s * 0.9, tr = tipRound(s, 0.78);
        const zLE = 1.1 + 0.8 * h, zTE = 2.45, zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [sx * (HX + 0.3 + 0.28 * h), 0.12 + h, zc - hc], ch: [0, 0, 2 * hc], n: [1, 0, 0], T: 0.08 * (0.5 + 0.5 * tr) };
      },
      paint: (p, nx, ny, nz, o) => {
        const c = p[3]; o.L[0] = mx(F(0.12 - c, 0.6), F(c - 0.6, 0.8)); o.L[3] = 1;
        o.E[0] = F(p[1] - 0.95, 0.1) * F(0.85 - c, 0.5);
        const w = sstep(0.5, 0.68, c); if (w > 0) { o.J[0] = sx > 0 ? 3 : 4; o.J[1] = w; }
      },
    });
  }
  // bridge wing
  foilLoft(b, d, {
    ns: 16, half: 14,
    spec: s => {
      const sx = 2 * s - 1, a = ab(sx), x = sx * (HX + 0.05);
      const zLE = -1.55 + 0.9 * a * a, zTE = 1.25 + 0.1 * a;
      return { o: [x, 0.0, zLE], ch: [0, 0, zTE - zLE], n: [0, 1, 0], T: 0.4 - 0.14 * a };
    },
    paint: (p, nx, ny, nz, o) => {
      const [x, y, z, c, side] = p, a = ab(x) / HX;
      o.L[0] = mx(F(0.1 - c, 0.7), F(0.5 - a, 1) * (side > 0 ? 1 : 0) * F(0.3 - ab(x), 1.2));
      o.L[1] = mx(side < 0 ? 0.95 : 0, F(c - 0.9, 0.2)); o.L[3] = 1;
      o.E[1] = F(0.07 - c, 0.2) * F(0.9 - ab(x), 0.4) * F(ab(x) - 0.3, 0.3) * (side > 0 ? 1 : 0);
      o.E[0] = (side > 0 ? 1 : 0) * F(c - 0.965, 0.022) * F(1.0 - ab(x), 0.15);
    },
  });
  // cockpit pod on the bridge
  fuselage(b, d, {
    z0: -2.1, z1: 1.2, ns: 12, K: 18,
    prof: t => { const s = bodyShape(t, 0.45, 0.4, 0.7, 0.7, 0.2); return { w: 0.4 * s, hT: 0.52 * s, hB: 0.2 * s, cy: 0.12, n: 2.2 }; },
    paint: (p, nx, ny, nz, o) => { o.L[0] = F(0.1 - ab(p[0]), 0.8) * (ny > 0.3 ? 1 : 0) * F(p[2] + 0.2, 1); o.L[1] = trimBelly(ny, 0.1); o.L[3] = 1; },
  });
  ellipsoid(g, d, [0, 0.36, -0.9], 0.29, 0.3, 0.8, { K: 16, ns: 10 });
  ellipsoid(b, d, [0, 0.32, -0.9], 0.24, 0.24, 0.68, { K: 12, ns: 8, paint: (p, nx, ny, nz, o) => { o.L[1] = 1; o.E[0] = F(p[1] - 0.44, 0.1) * F(0.2 - ab(p[0]), 0.3); } });
  // canard bar between the noses
  foilLoft(b, d, {
    ns: 10, half: 8,
    spec: s => { const x = (2 * s - 1) * (HX - 0.2); return { o: [x, 0.0, -2.15], ch: [0, 0, 0.6 - 0.12 * ab(2 * s - 1)], n: [0, 1, 0], T: 0.06 }; },
    paint: (p, nx, ny, nz, o) => { o.L[0] = 0.9; o.L[1] = p[4] < 0 ? 0.9 : 0; o.L[3] = 1; o.J[0] = 1; o.J[1] = 1; },
  });
  // elevator bar tying the two tails
  foilLoft(b, d, {
    ns: 10, half: 8,
    spec: s => { const x = (2 * s - 1) * (HX + 0.35); return { o: [x, 0.95, 1.42], ch: [0, 0, 0.7], n: [0, 1, 0], T: 0.07 }; },
    paint: (p, nx, ny, nz, o) => { o.L[0] = F(0.1 - p[3], 0.5); o.L[1] = p[4] < 0 ? 0.9 : 0; o.L[3] = 1; o.E[0] = F(ab(p[0]) - 1.35, 0.1) * 0; o.J[0] = 2; o.J[1] = 1; },
  });
  return { b, g, nozzles, joints, panel: [0.9, 0.2, 0.42, 0.011], size: [3.4, 1.3, 5.3] };
}

// ===============================================================================================================
// 5  RAY
// ===============================================================================================================
function ray(d) {
  const b = new Builder(), g = new Builder(), nozzles = [], joints = [];
  // joints: 1/2 wing tip flex
  joints.push({ pivot: [0.8, 0, 0.1], axis: [1, 0, 0], kx: -0.25, ky: -0.35, idle: 0.03 });
  joints.push({ pivot: [-0.8, 0, 0.1], axis: [1, 0, 0], kx: 0.25, ky: -0.35, idle: 0.03 });
  const X = 2.35;
  foilLoft(b, d, {
    ns: 28, half: 14,
    spec: s => {
      const sx = 2 * s - 1, a = ab(sx), x = sx * X, tr = tipRound(a, 0.84);
      const zLE = -2.45 + 2.5 * Math.pow(a, 1.4), zTE = 1.45 - 0.85 * Math.pow(a, 1.3);
      const zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
      return { o: [x, -0.28 * a * a, zc - hc], ch: [0, 0, 2 * hc], n: [0, 1, 0], T: (0.14 + 0.5 * Math.pow(1 - a, 1.5)) * (0.3 + 0.7 * tr) };
    },
    paint: (p, nx, ny, nz, o) => {
      const [x, y, z, c, side] = p, a = ab(x) / X;
      o.L[0] = mx(F(0.12 - c, 0.9), F((a - 0.74) * 3, 1.2) * (side > 0 ? 1 : 0), side > 0 ? F(0.09 - ab(x), 0.8) * F(0.8 - c, 1) : 0);
      o.L[1] = mx(side < 0 ? 0.95 : 0, F(c - 0.92, 0.2));
      o.L[3] = 1;
      o.E[1] = F(0.18 - Math.hypot(ab(x) - 0.55, z + 2.05), 0.55) * (side > 0 ? 1 : 0);   // eye-like intakes
      o.E[0] = mx(mx(F((a - 0.9) * 4, 1.2) * (side > 0 ? 1 : 0), F(0.028 - c, 0.025) * F(0.92 - a, 0.3)), (side > 0 ? 1 : 0) * F(c - 0.972, 0.02) * F(a - 0.12, 0.15) * F(0.84 - a, 0.15));
      const w = sstep(0.42, 0.75, a); if (w > 0) { o.J[0] = x > 0 ? 1 : 2; o.J[1] = w; }
    },
  });
  // dorsal spine
  fuselage(b, d, {
    z0: -0.5, z1: 1.75, ns: 12, K: 16,
    prof: t => { const s = bodyShape(t, 0.4, 0.14, 0.8, 0.5, 0.7); return { w: 0.2 * s, hT: 0.34 * s, hB: 0.08 * s, cy: 0.12, n: 2.2 }; },
    paint: (p, nx, ny, nz, o) => { o.L[0] = F(0.09 - ab(p[0]), 0.8) * (ny > 0.3 ? 1 : 0); o.L[1] = trimBelly(ny, 0.1); o.L[3] = 1; o.E[0] = 0; },
  });
  // engine nacelles
  for (const sx of [-1, 1]) {
    fuselage(b, d, {
      z0: 0.5, z1: 1.9, ns: 8, K: 16,
      prof: t => { const s = bodyShape(t, 0.3, 0.1, 0.6, 0.4, 0.92); return { w: 0.28 * s, hT: 0.26 * s, hB: 0.22 * s, cx: sx * 0.62, cy: 0.04, n: 2 }; },
      paint: (p, nx, ny, nz, o) => { o.L[1] = mx(F(-ny - 0.3, 0.6), F(p[2] - 1.5, 0.4)); o.L[0] = F(0.12 - ab(ny - 0.15), 0.5); o.L[3] = 1; o.E[3] = F(-ny - 0.55, 0.3) * F(p[2] - 0.8, 0.5); },
    });
    nozzle(b, d, sx * 0.62, 0.04, 2.0, 0.45, 0.24); nozzleMeta(nozzles, sx * 0.62, 0.04, 2.0, 0.24);
    // wingtip barbs
    foilLoft(b, d, {
      ns: 5, half: 8, lin: true,
      spec: s => {
        const h = s * 0.42, tr = tipRound(s, 0.6);
        const zLE = 0.15 + 0.2 * h, zTE = 0.8, zc = (zLE + zTE) / 2, hc = (zTE - zLE) / 2 * tr;
        return { o: [sx * (2.18 + 0.05 * h), -0.2 + h, zc - hc], ch: [0, 0, 2 * hc], n: [1, 0, 0], T: 0.04 };
      },
      paint: (p, nx, ny, nz, o) => { o.L[0] = 0.9; o.L[3] = 0; o.E[0] = F(p[1] - 0.12, 0.05); o.J[0] = sx > 0 ? 1 : 2; o.J[1] = 1; },
    });
  }
  // whip tail
  tube(b, d, {
    ns: 20, K: 10, lin: true, capEnd: true,
    path: t => {
      const r = 0.1 * Math.pow(1 - t, 0.9) + 0.012, z = 1.4 + t * 2.3, y = -0.02 - 0.12 * t * t;
      return { c: [0, y, z], ex: [1, 0, 0], ey: [0, 1, 0], rx: r, ry: r, n: 2 };
    },
    paint: (p, nx, ny, nz, o) => {
      const t = p[3];
      o.L[0] = F(Math.sin(t * TAU * 5) , 1) * 1; o.L[1] = 0.2; o.L[3] = 0;
      o.E[0] = F(t - 0.9, 0.06);
      o.J[0] = 7; o.J[1] = clamp((t * 1.0), 0, 1);
    },
  });
  // canopy (low blister)
  ellipsoid(g, d, [0, 0.2, -0.75], 0.32, 0.3, 0.95, { K: 16, ns: 10 });
  ellipsoid(b, d, [0, 0.16, -0.75], 0.27, 0.22, 0.8, { K: 12, ns: 8, paint: (p, nx, ny, nz, o) => { o.L[1] = 1; o.E[0] = F(p[1] - 0.3, 0.08) * F(0.2 - ab(p[0]), 0.3); } });
  return { b, g, nozzles, joints, panel: [0.9, 0.1, 0.5, 0.011], size: [4.8, 1.0, 6.0] };
}

const BUILDERS = [manta, dart, hammer, shell, twin, ray];
const CACHE = new Map();   // "variant:q" -> { geo..., refs }

/** Build (or fetch from the shared cache) the geometry pack for a variant at a quality tier. */
export function acquireVariant(variant, q) {
  const v = ((variant | 0) % 6 + 6) % 6, qi = q === 0 || q === 1 ? q : 2;
  const key = v + ':' + qi;
  let ent = CACHE.get(key);
  if (!ent) {
    const m = BUILDERS[v](makeDetail(qi));
    const hull = m.b.build(), glass = m.g.build();
    ent = { hull, glass, nozzles: m.nozzles, joints: m.joints, panel: m.panel, size: m.size, tris: m.b.triCount + m.g.triCount, refs: 0, variant: v, q: qi };
    CACHE.set(key, ent);
  }
  ent.refs++;
  let released = false;
  return {
    ...ent,
    release() {
      if (released) return; released = true;
      ent.refs--;
      if (ent.refs <= 0) { ent.hull.dispose(); ent.glass.dispose(); CACHE.delete(key); }
    },
  };
}
