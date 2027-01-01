// The derelict dock round gate 2 of place B: lattice frames every 40 m along the route, girders between them, what is left of its plating, three solar wings.
import * as THREE from 'three';
import { routeAt } from './track.js';

const STEP = 40, REACH = 160, CORNER = 46.9, GIRDER = 36.4;      // spacing and half length of the dock, radius of its corner girders, length of the girder part
const Z = new THREE.Vector3(0, 0, 1), Y = new THREE.Vector3(0, 1, 0);

export function layoutDock(id, g, { rnd, cells, bars, colliders, proxies, at, by, spin }) {
  const inv = g.inv, ball = (p, r) => colliders.push({ x: p.x, y: p.y, z: p.z, r }), q = new THREE.Quaternion(), rel = (M) => by(inv, M);
  const stations = []; for (let d = -REACH; d <= REACH; d += STEP) { const r = routeAt(id, g.spec.s + d), pos = new THREE.Vector3(...r.pos); stations.push({ pos, m: d ? new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), new THREE.Vector3(...r.dir), Y).setPosition(pos) : g.m, d, cut: d ? 1.9 : 8.9 }); }
  const P = (st, deg, r, t = 0) => new THREE.Vector3(r, t, 0).applyMatrix4(spin(deg)).applyMatrix4(st.m);
  // a girder from a to b (world), its ends cut back; size scales the section
  const strut = (a, b, ca, cb, size, cell, roll = 0) => {
    const d = b.clone().sub(a), L = d.length(); d.divideScalar(L); const p0 = a.clone().addScaledVector(d, ca), p1 = b.clone().addScaledVector(d, -cb), len = L - ca - cb; q.setFromUnitVectors(Z, d); if (roll) q.multiply(new THREE.Quaternion().setFromAxisAngle(Z, roll));
    g.put('girder', rel(new THREE.Matrix4().compose(p0.clone().add(p1).multiplyScalar(0.5), q, new THREE.Vector3(size, size, len / GIRDER))), { cell, coarse: size < 0.9 ? 1 : 0, inst: [rnd(), 0.12 * rnd(), 0, 0], tint: [0.85, 0.85, 0.85].map((v) => v * (0.8 + 0.4 * rnd())) });
    bars.push({ a: p0, b: p1, r: 0.8 * size, o: 0.95 }); proxies.push(new THREE.Matrix4().compose(p0.clone().add(p1).multiplyScalar(0.5), q, new THREE.Vector3(Math.max(1.7, 1.9 * size), Math.max(1.7, 1.9 * size), len))); return [p0, p1];
  };
  stations.forEach((s, i) => {
    if (s.d) {
      const cell = cells.push(s.pos) - 1; s.cell = cell; g.put('dockframe', rel(by(s.m, spin(i % 2 ? 0 : 180))), { cell, inst: [rnd(), 0.1 * rnd(), 0, 0] });
      for (let k = 0; k < 6; k++) { const a = P(s, 60 * k, CORNER), b = P(s, 60 * k + 60, CORNER), mid = a.clone().add(b).multiplyScalar(0.5); bars.push({ a, b, r: 2.3, o: 0.62 }); for (let t = 0; t < 6; t++) ball(a.clone().lerp(b, (t + 0.5) / 6), 2.9);
        const m = by(s.m, spin(60 * k + 30)); for (const r of [39, 42.2]) proxies.push(by(m, at(r, 0, 0, Z, 0, new THREE.Vector3(1.5, 46, 2.4)))); }
    } else s.cell = g.k;
  });
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = stations[i], b = stations[i + 1], cell = a.d ? a.cell : b.cell, ra = a.d ? CORNER : 46.5, rb = b.d ? CORNER : 46.5;
    for (let k = 0; k < 6; k++) {
      const [p0, p1] = strut(P(a, 60 * k, ra), P(b, 60 * k, rb), a.cut, b.cut, 1, cell, (60 * k * Math.PI) / 180); for (let t = 0; t < 4; t++) ball(p0.clone().lerp(p1, (t + 0.5) / 4), 3.2);
      const side = 60 * k + 30, open = k === 1 || k === 2;                          // the sun comes in from the upper left: leave that side to the bars
      const plated = rnd() < (open ? 0.16 : 0.44), purlin = (t) => { const [s0, s1] = strut(P(a, side, 42.0, t), P(b, side, 42.0, t), a.cut, b.cut, 0.55, cell); for (let n = 0; n < 4; n++) ball(s0.clone().lerp(s1, (n + 0.5) / 4), 2.6); };
      for (const t of plated ? [-10.5, -3.5, 3.5, 10.5] : [-10.5, 10.5]) if (plated || rnd() > 0.2) purlin(t);
      if (rnd() < 0.42) { const s = rnd() < 0.5 ? 1 : -1; strut(P(a, side, 42.6, -19 * s), P(b, side, 42.6, 19 * s), 4, 4, 0.34, cell); }
      if (plated) {                                                                 // big sheets on the purlins, good side in
        const from = Math.floor(rnd() * 3), many = 2 + Math.floor(rnd() * 3), keep = 0.62 + 0.3 * rnd();
        for (let n = from; n < Math.min(5, from + many); n++) for (let r = 0; r < 4; r++) {
          if (rnd() > keep) continue; const f = (r + 0.62) / 4.24, x = (n - 2) * 7, A = P(a, side, 42.75, x), B = P(b, side, 42.75, x), p = A.clone().lerp(B, f), ax = B.clone().sub(A).normalize(), n0 = P(a, side, 0, 0).sub(P(a, side, 1, 0)).normalize(), side0 = new THREE.Vector3().crossVectors(ax, n0).normalize(), nn = new THREE.Vector3().crossVectors(side0, ax);
          const M = new THREE.Matrix4().makeBasis(side0, ax, nn).setPosition(p); g.clad(rel(by(M, at(0, 0, 0, Z, 0, new THREE.Vector3(1.56, 1.56, 1.56)))), 0.24, { cell }); proxies.push(by(M, at(0, 0, 0, Z, 0, new THREE.Vector3(6.8, 8.1, 1.2))));
          bars.push({ a: p.clone().addScaledVector(ax, -3), b: p.clone().addScaledVector(ax, 3), r: 3.4, o: 1 });
        }
      }
    }
  }
  // solar wings on masts from the side corners, turned towards the sun
  for (const [i, deg, tilt] of [[6, 180, 2.35], [3, 0, 0.72], [1, 180, 2.0]]) { const s = stations[i], M = by(s.m, spin(deg), at(49.2, 0, 0, new THREE.Vector3(1, 0, 0), tilt)); g.put('solar', rel(M), { cell: cells.push(new THREE.Vector3(85, 0, 0).applyMatrix4(M)) - 1, cast: true }); for (let t = 0; t < 5; t++) ball(new THREE.Vector3(4 + t * 13, 0, 0).applyMatrix4(M), 2.5); }
}
