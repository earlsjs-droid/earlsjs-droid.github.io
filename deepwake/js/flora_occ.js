// flora_occ.js — occupancy queries against the (shared) flora placement plan: "does a sphere at (x,y,z) radius r touch any flora instance?"
//
//   const occ = getOccupancy(plan)          // memoised on the plan; build ~3 ms
//   occ.penetration(x, y, z, r) -> number   // > 0 when the sphere overlaps flora (metres of penetration, vs the instances' 4x4x4 local AABB cells)
//   occ.free(x, y, z, r, margin = 0) -> bool
//
// Conservative on purpose (the cells are bounding boxes of the vertices in each 1/4 of a variant's bounds): used by fauna / env placement.
import * as THREE from 'three';

const CELL = 24;
const hk = (i, j, k) => ((i + 2048) * 4096 + (j + 2048)) * 4096 + (k + 2048);

export function getOccupancy(plan) {
  if (plan.occ) return plan.occ;
  const { variants, lists } = plan;
  const m = new THREE.Matrix4(), inv = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
  const recs = [];                              // {c0,c1,c2,rad, inv:Float32Array(16)->Float64, sx,sy,sz, cells}
  const hash = new Map();
  for (let vi = 0; vi < variants.length; vi++) {
    const V = variants[vi], Ls = lists[vi];
    if (!V.bound || !Ls) continue;
    const b = V.bound;
    for (let k = 0; k < Ls.s.length; k++) {
      m.fromArray(Ls.m, k * 16);
      m.decompose(p, q, sc);
      v.set(b[0], b[1], b[2]).applyMatrix4(m);
      const rad = Math.hypot(b[3] * sc.x, b[4] * sc.y, b[5] * sc.z);
      if (!(rad > 0) || !Number.isFinite(rad)) continue;
      inv.copy(m).invert();
      const rec = { cx: v.x, cy: v.y, cz: v.z, rad, inv: Float64Array.from(inv.elements), sx: sc.x, sy: sc.y, sz: sc.z, cells: V.cells };
      recs.push(rec);
      const i0 = Math.floor((v.x - rad) / CELL), i1 = Math.floor((v.x + rad) / CELL), j0 = Math.floor((v.y - rad) / CELL), j1 = Math.floor((v.y + rad) / CELL), k0 = Math.floor((v.z - rad) / CELL), k1 = Math.floor((v.z + rad) / CELL);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let kk = k0; kk <= k1; kk++) {
        const key = hk(i, j, kk); let a = hash.get(key); if (!a) { a = []; hash.set(key, a); } a.push(rec);
      }
    }
  }
  function penetration(x, y, z, r) {
    const a = hash.get(hk(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL)));
    if (!a) return -1;
    let best = -1;
    for (let n = 0; n < a.length; n++) {
      const rec = a[n];
      const dx = x - rec.cx, dy = y - rec.cy, dz = z - rec.cz, rs = rec.rad + r;
      if (dx * dx + dy * dy + dz * dz > rs * rs) continue;
      const e = rec.inv;
      const lx = e[0] * x + e[4] * y + e[8] * z + e[12], ly = e[1] * x + e[5] * y + e[9] * z + e[13], lz = e[2] * x + e[6] * y + e[10] * z + e[14];
      const cells = rec.cells, sx = rec.sx, sy = rec.sy, sz = rec.sz;
      let dmin = 1e9;
      for (let c = 0; c < cells.length; c += 6) {
        const ex = Math.max(0, Math.abs(lx - cells[c]) - cells[c + 3]) * sx, ey = Math.max(0, Math.abs(ly - cells[c + 1]) - cells[c + 4]) * sy, ez = Math.max(0, Math.abs(lz - cells[c + 2]) - cells[c + 5]) * sz;
        const d = ex * ex + ey * ey + ez * ez;
        if (d < dmin) dmin = d;
      }
      const pen = r - Math.sqrt(dmin);
      if (pen > best) best = pen;
    }
    return best;
  }
  plan.occ = { penetration, free: (x, y, z, r, margin = 0) => penetration(x, y, z, r + margin) <= 0, count: recs.length };
  return plan.occ;
}
