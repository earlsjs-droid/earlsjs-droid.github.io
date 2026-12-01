// guides_models.js — low-poly hazard models for the 7 obstacle kinds. Every model lives in a unit sphere (extent ≈ 1.0) so
// that `scale = obstacle.r` makes the visual radius ≈ the hit radius. Vertex attributes: position, normal, aCol, aEm
//   aEm: 0..1 = pulsing danger emissive (cracks / glowing tips), > 1.5 = blinking strobe light (mines, beams).
import * as THREE from 'three';
import { GeoBuilder, clamp } from './guides_util.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0);

// deterministic lattice value noise (so duplicated vertices of non-indexed geometry move together)
function h3(x, y, z) { const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return n - Math.floor(n); }
function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(l(l(h3(ix, iy, iz), h3(ix + 1, iy, iz), u), l(h3(ix, iy + 1, iz), h3(ix + 1, iy + 1, iz), u), v),
           l(l(h3(ix, iy, iz + 1), h3(ix + 1, iy, iz + 1), u), l(h3(ix, iy + 1, iz + 1), h3(ix + 1, iy + 1, iz + 1), u), v), w);
}
function displace(geo, amp, freq, seed, scale = [1, 1, 1]) {
  const P = geo.attributes.position;
  for (let i = 0; i < P.count; i++) {
    let x = P.getX(i), y = P.getY(i), z = P.getZ(i);
    const l = Math.hypot(x, y, z) || 1;
    const n = noise3(x / l * freq + seed, y / l * freq + seed * 1.7, z / l * freq + seed * 2.3) - 0.5;
    const k = 1 + n * 2 * amp;
    P.setXYZ(i, x * k * scale[0], y * k * scale[1], z * k * scale[2]);
  }
  geo.computeVertexNormals();
  return geo;
}
function fib(n, i) { // fibonacci sphere direction
  const y = 1 - (i + 0.5) * 2 / n, r = Math.sqrt(Math.max(0, 1 - y * y)), th = i * 2.399963;
  return new THREE.Vector3(Math.cos(th) * r, y, Math.sin(th) * r);
}
/** spike pointing along dir from `off` (distance from origin), cone with base radius br, length len. emit/color gradient by local y/len */
function spike(b, dir, off, br, len, segs, colFn, emFn, flat = true) {
  const g = new THREE.ConeGeometry(br, len, segs, 1, true);
  g.translate(0, len / 2, 0);
  _q.setFromUnitVectors(_y, dir);
  _m.compose(_p.copy(dir).multiplyScalar(off), _q, _s.set(1, 1, 1));
  b.add(g, { m: _m.clone(), color: (x, y, z) => colFn(clamp(y / len, 0, 1)), emit: (x, y, z) => emFn(clamp(y / len, 0, 1)), flat });
}
const mix = (a, b, t) => a.clone().lerp(b, t);

// ---------------------------------------------------------------------------------------------------------------
export function buildObstacleModels(biome, quality = 2) {
  const pal = biome.palette || {};
  const danger = new THREE.Color(pal.accent2 || '#ff4d6d');
  const hot = new THREE.Color('#ffd9a0');
  const rockC = (pal.rock || ['#6f7f92']).map(c => new THREE.Color(c));
  const metalC = (pal.metal || ['#7e8b96']).map(c => new THREE.Color(c));
  const kelpC = (pal.kelp || ['#2ecc71']).map(c => new THREE.Color(c));
  const coralC = (pal.coral || ['#ff6f91']).map(c => new THREE.Color(c));
  const dark = new THREE.Color('#0b0f1a');
  const hi = quality >= 1, top = quality >= 2;      // tiers: 0 LOW, 1 MED, 2 HIGH
  const models = {};

  // ---------------- rock: faceted boulder with glowing cracks (CRACKS shader flag) ----------------
  {
    const b = new GeoBuilder();
    const base = mix(rockC[0], dark, 0.28);
    const g = displace(new THREE.IcosahedronGeometry(1, top ? 2 : 1), 0.2, 1.7, 3.0, [1.0, 0.8, 0.94]);
    b.add(g, { color: (x, y, z) => mix(base, rockC[1 % rockC.length], clamp(noise3(x * 2.6, y * 2.6, z * 2.6), 0, 1) * 0.8).multiplyScalar(0.8 + 0.4 * noise3(x * 5, y * 5, z * 5)), emit: 0, flat: true });
    // a couple of satellite chunks so the silhouette is not a plain blob
    for (let i = 0; i < 3; i++) {
      const d = fib(3, i).multiplyScalar(0.8);
      const c = displace(new THREE.IcosahedronGeometry(0.3 + 0.08 * i, 1), 0.28, 2.5, 7 + i);
      _m.makeTranslation(d.x, d.y * 0.7, d.z);
      b.add(c, { m: _m.clone(), color: mix(base, rockC[(i + 1) % rockC.length], 0.5), emit: 0, flat: true });
    }
    models.rock = { geo: b.build(), flat: true, cracks: true, anim: 5 };
  }

  // ---------------- mine: dark spiked sphere with blinking tip lights ----------------
  {
    const b = new GeoBuilder();
    const steel = mix(metalC[metalC.length > 4 ? 4 : 0], dark, 0.55);
    const rust = mix(new THREE.Color('#7a3b22'), danger, 0.15);
    b.add(new THREE.SphereGeometry(0.62, top ? 18 : hi ? 14 : 10, top ? 12 : hi ? 10 : 7), { color: (x, y, z) => mix(steel, rust, clamp(noise3(x * 4, y * 4, z * 4) * 1.3 - 0.35, 0, 0.8)), emit: 0 });
    // equatorial + meridian bands
    const bandC = mix(steel, new THREE.Color('#c9a35a'), 0.45);
    for (let i = 0; i < (hi ? 3 : 2); i++) {
      const t = new THREE.TorusGeometry(0.625, 0.045, 5, top ? 24 : hi ? 16 : 12);
      _m.makeRotationFromEuler(new THREE.Euler(i === 0 ? Math.PI / 2 : 0, i === 1 ? Math.PI / 2 : 0, 0));
      b.add(t, { m: _m.clone(), color: bandC, emit: 0 });
    }
    // horns with blinking beacons
    const nH = top ? 12 : hi ? 10 : 7;
    for (let i = 0; i < nH; i++) {
      const d = fib(nH, i);
      spike(b, d, 0.58, 0.1, 0.34, 6, (t) => mix(rust, steel, 0.4), () => 0, false);
      const tip = new THREE.SphereGeometry(0.075, top ? 6 : 5, top ? 5 : 4);
      _m.makeTranslation(d.x * 0.97, d.y * 0.97, d.z * 0.97);
      b.add(tip, { m: _m.clone(), color: hot, emit: 2 });
    }
    // top beacon cap (larger light)
    b.add(new THREE.CylinderGeometry(0.1, 0.13, 0.1, 8), { m: new THREE.Matrix4().makeTranslation(0, 0.66, 0), color: steel, emit: 0 });
    b.add(new THREE.SphereGeometry(0.14, 8, 6), { m: new THREE.Matrix4().makeTranslation(0, 0.75, 0), color: hot, emit: 2 });
    models.mine = { geo: b.build(), flat: false, blinklights: true, anim: 1, scale: 1.02 };
  }

  // ---------------- coral: spiky fire-coral cluster with glowing tips ----------------
  {
    const b = new GeoBuilder();
    const c0 = mix(coralC[0], danger, 0.55), c1 = mix(coralC[Math.min(1, coralC.length - 1)], new THREE.Color('#ff8a3d'), 0.5);
    const trunk = displace(new THREE.IcosahedronGeometry(0.34, 1), 0.2, 2.2, 5);
    b.add(trunk, { color: mix(c0, dark, 0.35), emit: 0.12, flat: true });
    const nB = top ? 11 : hi ? 9 : 7;
    for (let i = 0; i < nB; i++) {
      const d = fib(nB, i);
      d.x += (h3(i, 1, 2) - 0.5) * 0.25; d.z += (h3(i, 3, 4) - 0.5) * 0.25; d.normalize();
      const len = 0.62 + 0.3 * h3(i, 5, 6);
      const colFn = (t) => mix(mix(c0, dark, 0.3), mix(c1, hot, 0.4), t);
      spike(b, d, 0.22, 0.17 - 0.03 * h3(i, 7, 8), len, 5, colFn, (t) => Math.pow(t, 2.2) * 1.0 + 0.04, true);
      // forked twigs
      for (let k = 0; k < 2; k++) {
        const side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(h3(i, k, 9) - 0.5, 1, h3(i, k, 10) - 0.5)).normalize();
        const td = d.clone().multiplyScalar(0.8).addScaledVector(side, k ? 0.6 : -0.6).normalize();
        const off = 0.22 + len * (0.4 + 0.1 * k);
        spike(b, td, off, 0.07, 0.38, 4, (t) => mix(c1, hot, t * 0.7), (t) => Math.pow(t, 1.6) * 1.0, true);
      }
    }
    models.coral = { geo: b.build(), flat: true, anim: 4, scale: 0.98 };
  }

  // ---------------- spire: obsidian crystal cluster with glowing veins and tips ----------------
  {
    const b = new GeoBuilder();
    const ob = mix(rockC[0], new THREE.Color('#14081e'), 0.7);
    const ob2 = mix(rockC[rockC.length > 2 ? 2 : 0], danger, 0.2);
    const bip = (len, rad, tilt, yaw, off) => {
      const up = new THREE.ConeGeometry(rad, len, 6, 1, true); up.translate(0, len / 2, 0);
      const dn = new THREE.ConeGeometry(rad, len * 0.55, 6, 1, true); dn.rotateX(Math.PI); dn.translate(0, -len * 0.55 / 2, 0);
      const e = new THREE.Euler(tilt, yaw, 0, 'YXZ');
      _m.compose(off.clone(), new THREE.Quaternion().setFromEuler(e), new THREE.Vector3(1, 1, 1));
      const m = _m.clone();
      const cf = (x, y, z) => mix(mix(ob, ob2, clamp(noise3(x * 5, y * 4, z * 5), 0, 1) * 0.7), danger, 0.0);
      const ef = (x, y, z) => Math.pow(clamp(Math.abs(y) / len, 0, 1), 2.4) * 1.1;
      b.add(up, { m, color: cf, emit: ef, flat: true });
      b.add(dn, { m, color: cf, emit: ef, flat: true });
    };
    bip(1.25, 0.46, 0, 0.3, new THREE.Vector3(0, -0.1, 0));
    bip(0.95, 0.3, 0.6, 1.2, new THREE.Vector3(0.3, -0.12, 0.05));
    bip(0.9, 0.28, -0.55, 2.6, new THREE.Vector3(-0.32, -0.14, 0.1));
    bip(0.8, 0.26, 0.5, 4.1, new THREE.Vector3(0.05, -0.12, -0.34));
    bip(0.7, 0.24, -0.4, 5.3, new THREE.Vector3(-0.15, -0.2, -0.3));
    models.spire = { geo: b.build(), flat: true, cracks: true, anim: 6, scale: 1.0 };
  }

  // ---------------- beam: three crossed hazard-striped girders (a "tank trap") with red end lights ----------------
  {
    const b = new GeoBuilder();
    const rust = mix(metalC[0], new THREE.Color('#7b3a1c'), 0.5).multiplyScalar(0.8);
    const stripeY = new THREE.Color('#e8a320'), stripeK = new THREE.Color('#171212');
    const girder = (axis) => {
      const L = 1.88;
      const flangeW = 0.34, flangeT = 0.07, web = 0.42, webT = 0.07;
      const parts = [];
      const cf = (x, y, z) => rust;
      const mk = (g, tx, ty, tz) => { g.translate(tx, ty, tz); parts.push(g); };
      mk(new THREE.BoxGeometry(L, flangeT, flangeW), 0, web / 2, 0);
      mk(new THREE.BoxGeometry(L, flangeT, flangeW), 0, -web / 2, 0);
      mk(new THREE.BoxGeometry(L, web, webT), 0, 0, 0);
      const rot = axis === 0 ? new THREE.Matrix4() : axis === 1 ? new THREE.Matrix4().makeRotationZ(Math.PI / 2) : new THREE.Matrix4().makeRotationY(Math.PI / 2);
      for (const p of parts) b.add(p, { m: rot, color: (x, y, z) => mix(rust, dark, clamp(noise3(x * 4, y * 4, z * 4) - 0.35, 0, 0.5)), emit: 0, flat: true });
      // hazard stripes: alternating plates on the web (both sides)
      const nS = 7, sl = L / nS;
      for (let i = 0; i < nS; i++) {
        const x0 = -L / 2 + sl * (i + 0.5);
        const pg = new THREE.BoxGeometry(sl * 0.98, web * 0.9, 0.012);
        for (const side of [-1, 1]) {
          const g2 = pg.clone(); g2.translate(x0, 0, side * (webT / 2 + 0.006));
          b.add(g2, { m: rot, color: i % 2 ? stripeK : stripeY, emit: i % 2 ? 0 : 0.0, flat: true });
        }
      }
      // end plates + red lights
      for (const sgn of [-1, 1]) {
        const cap = new THREE.BoxGeometry(0.05, web + flangeT * 2, flangeW * 1.05); cap.translate(sgn * (L / 2 + 0.025), 0, 0);
        b.add(cap, { m: rot, color: rust.clone().multiplyScalar(0.7), emit: 0, flat: true });
        const lamp = new THREE.SphereGeometry(0.1, 8, 6); lamp.translate(sgn * (L / 2 + 0.12), 0, 0);
        b.add(lamp, { m: rot, color: hot, emit: 2 });
      }
    };
    girder(0); girder(1); girder(2);
    // central gusset block
    b.add(new THREE.BoxGeometry(0.34, 0.34, 0.34), { color: rust.clone().multiplyScalar(0.75), emit: 0, flat: true });
    models.beam = { geo: b.build(), flat: true, blinklights: true, anim: 7, scale: 0.98 };
  }

  // ---------------- urchin: dark core with long needle spines, glowing tips ----------------
  {
    const b = new GeoBuilder();
    const core = new THREE.Color('#1a0f2e');
    const sp0 = mix(new THREE.Color('#2a1244'), danger, 0.18), tipC = mix(danger, hot, 0.35);
    b.add(displace(new THREE.IcosahedronGeometry(0.4, top ? 2 : 1), 0.06, 3, 11), { color: (x, y, z) => mix(core, danger, clamp(noise3(x * 6, y * 6, z * 6) - 0.5, 0, 1) * 0.4), emit: 0.0, flat: false });
    const n = top ? 30 : hi ? 24 : 16;
    for (let i = 0; i < n; i++) {
      const d = fib(n, i);
      const len = 0.62 + 0.38 * h3(i, 2, 3);
      spike(b, d, 0.32, 0.055, len, 5, (t) => mix(sp0, tipC, Math.pow(t, 1.8)), (t) => Math.pow(t, 3.0) * 1.15, false);
    }
    models.urchin = { geo: b.build(), flat: false, anim: 2, scale: 1.0 };
  }

  // ---------------- kelpknot: snarled knot of dark kelp rope with glowing bladders ----------------
  {
    const b = new GeoBuilder();
    const k0 = mix(mix(kelpC[0], new THREE.Color('#1d4a4a'), 0.5), dark, 0.6), k1 = mix(mix(kelpC[kelpC.length > 1 ? 1 : 0], new THREE.Color('#2a5a46'), 0.5), dark, 0.4);
    const knots = [[0.62, 0.15, 2, 3, 0, 0, 0], [0.55, 0.13, 3, 2, 1.1, 0.7, 0.2], [0.48, 0.12, 2, 5, 0.4, 1.9, 1.3]];
    knots.forEach(([R, tube, p, q, rx, ry, rz], k) => {
      const tk = new THREE.TorusKnotGeometry(R, tube, top ? 56 : hi ? 44 : 32, top ? 7 : hi ? 6 : 5, p, q);
      _m.makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
      b.add(tk, { m: _m.clone(), color: (x, y, z) => mix(k0, k1, clamp(noise3(x * 5, y * 5, z * 5), 0, 1)), emit: 0, flat: false });
      // bladders at a few knot points
      for (let i = 0; i < 5; i++) {
        const t = ((i + 0.25 * k) / 5) * p * Math.PI * 2;      // TorusKnotGeometry parametrisation
        const qp = (q / p) * t, cs = Math.cos(qp);
        const pt = new THREE.Vector3(R * (2 + cs) * 0.5 * Math.cos(t), R * (2 + cs) * 0.5 * Math.sin(t), R * Math.sin(qp) * 0.5).applyMatrix4(_m);
        b.add(new THREE.SphereGeometry(0.19, 8, 6), { m: new THREE.Matrix4().makeTranslation(pt.x, pt.y, pt.z), color: mix(danger, hot, 0.3), emit: 1.25 });
      }
    });
    models.kelpknot = { geo: b.build(), flat: false, anim: 3, scale: 1.0 };
  }
  return models;
}
