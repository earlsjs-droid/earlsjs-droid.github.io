// The packed rock meshes: unpacking, and the extra-fine mesh for bodies seen from close by. Pure data, no three.js, runs in node.
//
// A vertex belongs to every level of detail from the finest down to its own last one. `slide` holds the way from the vertex to the surface
// of the next coarser level, and that last level in its fourth component: the shader moves it there as the rock recedes, so levels can be
// exchanged without anything being seen to change. Level 0 is the near mesh, 1 the finest stored one.
export const SLIDE = 0.25, LIFT = 0.05;         // what 1.0 means in `slide`, and in the near mesh's stored heights
const S16 = 32767;

// Every edge of a mesh once, in the order the triangles name them, and the four-for-one triangles they make.
export function splitEdges(index, verts) {
  const pairs = [], first = new Int32Array(verts).fill(-1), next = [], out = new Uint16Array(index.length * 4);      // the meshes are small enough for 16 bits
  function mid(a, b) {
    const lo = Math.min(a, b), hi = Math.max(a, b); for (let m = first[lo]; m >= 0; m = next[m]) if (Math.max(pairs[m * 2], pairs[m * 2 + 1]) === hi) return verts + m;
    const m = next.length; next.push(first[lo]); first[lo] = m; pairs.push(a, b); return verts + m;
  }
  for (let i = 0, o = 0; i < index.length; i += 3, o += 12) {
    const a = index[i], b = index[i + 1], c = index[i + 2], x = mid(a, b), y = mid(b, c), z = mid(c, a);
    out[o] = a; out[o + 1] = x; out[o + 2] = z; out[o + 3] = x; out[o + 4] = b; out[o + 5] = y; out[o + 6] = z; out[o + 7] = y; out[o + 8] = c; out[o + 9] = x; out[o + 10] = y; out[o + 11] = z;
  }
  return { pairs, index: out };
}
// Curved midpoint of an edge (the PN-triangle rule) and its normal. The ends are taken in a fixed order, so both sides of a texture seam agree.
export function midpoint(pos, nrm, a, b, out) {
  let p = a * 4, q = b * 4; const order = pos[p] - pos[q] || pos[p + 1] - pos[q + 1] || pos[p + 2] - pos[q + 2];
  if (order > 0) { p = b * 4; q = a * 4; }
  const ex = pos[q] - pos[p], ey = pos[q + 1] - pos[p + 1], ez = pos[q + 2] - pos[p + 2], ax = nrm[p], ay = nrm[p + 1], az = nrm[p + 2], bx = nrm[q], by = nrm[q + 1], bz = nrm[q + 2];
  const i = (ex * ax + ey * ay + ez * az) / (ax * ax + ay * ay + az * az || 1) / 8, j = (ex * bx + ey * by + ez * bz) / (bx * bx + by * by + bz * bz || 1) / 8, x = ax + bx, y = ay + by, z = az + bz, l = Math.hypot(x, y, z) || 1;
  out[0] = (pos[p] + pos[q]) / 2; out[1] = (pos[p + 1] + pos[q + 1]) / 2; out[2] = (pos[p + 2] + pos[q + 2]) / 2;
  out[3] = out[0] - i * ax + j * bx; out[4] = out[1] - i * ay + j * by; out[5] = out[2] - i * az + j * bz; out[6] = x / l; out[7] = y / l; out[8] = z / l;
  return out;              // flat midpoint, curved midpoint, normal
}

// [{ name, verts, pos, nrm, uv, slide, lods: [null, { index, err }, ...], lift, spheres }]; lods[k].err is the largest distance from level k to the scan.
export function unpack(bin, decoder) {
  const n = new DataView(bin).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(bin, 4, n))), src = (at) => new Uint8Array(bin, 4 + n + at[0], at[1]);
  const vertex = (at, count, stride) => { const o = new Uint8Array(count * stride); decoder.decodeVertexBuffer(o, count, stride, src(at)); return o.buffer; };
  return head.map((h) => ({
    name: h.name, verts: h.verts, spheres: h.spheres, near: h.near, pos: new Int16Array(vertex(h.pos, h.verts, 8)), nrm: new Int8Array(vertex(h.nrm, h.verts, 4)), uv: new Uint16Array(vertex(h.uv, h.verts, 4)),
    slide: h.slide && new Int16Array(vertex(h.slide, h.verts, 8)), lift: h.lift && new Int8Array(src(h.lift)),
    lods: [null, ...h.lods.map((l) => { const o = new Uint8Array(l.count * 2); decoder.decodeIndexBuffer(o, l.count, 2, src(l.at)); return { index: new Uint16Array(o.buffer), err: l.err }; })],
  }));
}

// Level 0: the finest stored mesh with every edge split, the new vertices lifted onto the original sculpt.
export function buildNear(s) {
  const { pairs, index } = splitEdges(s.lods[1].index, s.verts), n = s.verts, N = n + pairs.length / 2, m = new Float64Array(9);
  const grow = (a, k) => { const o = new a.constructor(N * k); o.set(a); return o; }, pos = grow(s.pos, 4), nrm = grow(s.nrm, 4), uv = grow(s.uv, 2), slide = grow(s.slide, 4);
  for (let i = n, k = 0; i < N; i++, k += 2) {
    const a = pairs[k], b = pairs[k + 1], up = (s.lift[i - n] / 127) * LIFT * S16; midpoint(s.pos, s.nrm, a, b, m);
    for (let c = 0; c < 3; c++) { const p = Math.round(m[3 + c] + m[6 + c] * up); pos[i * 4 + c] = p; slide[i * 4 + c] = Math.round((m[c] - p) / SLIDE); nrm[i * 4 + c] = Math.round(m[6 + c] * 127); }
    uv[i * 2] = (s.uv[a * 2] + s.uv[b * 2]) >> 1; uv[i * 2 + 1] = (s.uv[a * 2 + 1] + s.uv[b * 2 + 1]) >> 1;
  }
  s.lods[0] = { index, err: s.near }; return Object.assign(s, { verts: N, pos, nrm, uv, slide });
}
