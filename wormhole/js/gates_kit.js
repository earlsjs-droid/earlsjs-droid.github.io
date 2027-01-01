// The gate hardware's parts: loading, instancing by level of detail, and the fixed sun shadow map the metal is drawn with.
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const shared = new WeakMap();
// Geometry and textures, shared by the three places.
export function loadKit(assets) {
  if (!shared.has(assets)) shared.set(assets, (async () => {
    const dir = 'assets/gates/', [bin, sheetC, sheetN, rust, wear] = await Promise.all([assets.buffer(dir + 'gates.bin'), assets.texture(dir + 'sheet_color.ktx2', { srgb: true }), assets.texture(dir + 'sheet_normal.ktx2'),
      assets.texture(dir + 'rust_color.ktx2', { srgb: true, repeat: true }), assets.texture(dir + 'wear.ktx2', { repeat: true }), MeshoptDecoder.ready]);
    const n = new DataView(bin).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(bin, 4, n))), base = 4 + n, src = (at) => new Uint8Array(bin, base + at[0], at[1]);
    const vertex = (at, count, stride) => { const o = new Uint8Array(count * stride); MeshoptDecoder.decodeVertexBuffer(o, count, stride, src(at)); return o.buffer; };
    const parts = {};
    for (const p of head.parts) parts[p.name] = { half: p.half, lods: p.lods.map((l) => {
      const o = new Uint8Array(l.count * l.size); MeshoptDecoder.decodeIndexBuffer(o, l.count, l.size, src(l.f));
      const raw = new Int16Array(vertex(l.p, l.verts, 8)), pos = new Float32Array(l.verts * 3); for (let i = 0; i < l.verts; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = (raw[i * 4 + k] / 32767) * p.half;
      const g = { index: new THREE.BufferAttribute(l.size === 2 ? new Uint16Array(o.buffer) : new Uint32Array(o.buffer), 1), tris: l.count / 3, attributes: {
        position: new THREE.BufferAttribute(pos, 3), normal: new THREE.BufferAttribute(new Int8Array(vertex(l.n, l.verts, 4)), 4, true), aSheet: new THREE.BufferAttribute(new Uint16Array(vertex(l.u, l.verts, 4)), 2, true),
        aPaint: new THREE.BufferAttribute(new Uint8Array(vertex(l.c, l.verts, 4)), 4, true), aInfo: new THREE.BufferAttribute(new Uint8Array(vertex(l.i, l.verts, 4)), 4, true) } };
      return g;
    }) };
    return { parts, slots: Object.fromEntries(Object.entries(head.slots).map(([k, v]) => [k, v.map((a) => new THREE.Matrix4().set(...a, 0, 0, 0, 1))])), tex: { sheetC, sheetN, rust, wear }, head };
  })());
  return shared.get(assets);
}

const geometry = (src) => { const g = new THREE.BufferGeometry(); g.setIndex(src.index); for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a); return g; };

// All copies of one part in a place. An item is { m: Matrix4, inst: [seed, wear, sheet shift, bend], tint: [r, g, b], gate, cell }: items of a cell change level together.
export class PartPool {
  constructor(part, items, material, group, levels = [0, 1, 2]) {
    this.items = items; this.levels = levels; this.part = part; this.key = '';
    this.meshes = part.lods.map((l) => {
      const g = geometry(l), mesh = new THREE.InstancedMesh(g, material, items.length);
      g.setAttribute('aInst', new THREE.InstancedBufferAttribute(new Float32Array(items.length * 4), 4)); g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(items.length * 4), 4));
      mesh.receiveShadow = true; mesh.count = 0; mesh.visible = false; mesh.boundingSphere = new THREE.Sphere(); group.add(mesh); return mesh;
    });
  }
  // level[cell] is how finely that cell is wanted, 0..2
  sort(level) {
    const want = this.items.map((it) => Math.max(it.coarse ?? 0, this.levels[level[it.cell]])), key = want.join(); if (key === this.key) return; this.key = key;
    const box = this.meshes.map(() => new THREE.Box3()), v = new THREE.Vector3(); for (const m of this.meshes) m.count = 0;
    this.items.forEach((it, i) => {
      const m = this.meshes[want[i]], k = m.count++; m.setMatrixAt(k, it.m); write(m.geometry, k, it); it.at = [m, k]; box[want[i]].expandByPoint(v.setFromMatrixPosition(it.m));
    });
    this.meshes.forEach((m, i) => { m.visible = m.count > 0; if (!m.visible) return; box[i].getBoundingSphere(m.boundingSphere); m.boundingSphere.radius += this.part.half * 1.8; m.instanceMatrix.needsUpdate = m.geometry.attributes.aInst.needsUpdate = m.geometry.attributes.aTint.needsUpdate = true; });
  }
  refresh(it) { if (it.at) { const [m, k] = it.at; write(m.geometry, k, it); m.geometry.attributes.aTint.needsUpdate = true; } }
  move(it) { if (it.at) { const [m, k] = it.at; m.setMatrixAt(k, it.m); m.instanceMatrix.needsUpdate = true; } }
}
function write(g, k, it) { g.attributes.aInst.array.set(it.inst, k * 4); const a = g.attributes.aTint.array; a.set(it.tint, k * 4); a[k * 4 + 3] = it.gate + Math.min(60, it.glow ?? 0) / 64; }

// Depth of the gates as the sun sees them, one rectangle of a shared map per gate. Drawn once, and again only if the sun has moved.
// The map is shared by the three places and redrawn on arrival: owner says whose gates are in it.
const CELLS = [[0, 0, 0.5, 0.5], [0, 0.5, 1, 0.5], [0.5, 0, 0.5, 0.5]];
let common = null;
function sharedMap(size) {
  const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType); depth.compareFunction = THREE.LessEqualCompare; depth.minFilter = depth.magFilter = THREE.LinearFilter;
  return { owner: null, depth, rt: new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, depthTexture: depth, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }) };
}
export function createFineShadow(renderer, size) {
  const map = (common ??= sharedMap(size)), { depth, rt } = map;
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), mat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 });
  const R = new THREE.Vector3(), U = new THREE.Vector3(), v = new THREE.Vector3(), fit = new THREE.Matrix4(), stand = [];
  return {
    texture: depth, size, matrix: [0, 1, 2].map(() => new THREE.Matrix4()), grain: new THREE.Vector3(), cell: [0, 1, 2].map(() => new THREE.Vector4()),
    // True once whenever another place has drawn into the map since this one did.
    lost() { const was = map.owner !== this; map.owner = this; return was; },
    // casters: [{ part, m }] in world space; long: the direction to lay along the cell
    draw(k, casters, sunDir, long) {
      const c = CELLS[k]; R.copy(long).addScaledVector(sunDir, -long.dot(sunDir)).normalize(); U.crossVectors(sunDir, R);
      const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], groups = new Map();
      for (const { part, m } of casters) {
        const r = part.reach ??= reach(part); for (let i = 0; i < 8; i++) { v.set(i & 1 ? r.max.x : r.min.x, i & 2 ? r.max.y : r.min.y, i & 4 ? r.max.z : r.min.z).applyMatrix4(m); [v.dot(R), v.dot(U), v.dot(sunDir)].forEach((d, e) => { lo[e] = Math.min(lo[e], d); hi[e] = Math.max(hi[e], d); }); }
        if (!groups.has(part)) groups.set(part, []); groups.get(part).push(m);
      }
      cam.left = lo[0] - 1; cam.right = hi[0] + 1; cam.bottom = lo[1] - 1; cam.top = hi[1] + 1; cam.near = 0; cam.far = hi[2] - lo[2] + 4; cam.updateProjectionMatrix();
      cam.matrixAutoUpdate = false; cam.matrixWorldAutoUpdate = false; cam.matrixWorld.makeBasis(R, U, sunDir).setPosition(v.set(0, 0, 0).addScaledVector(sunDir, hi[2] + 2)); cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      if (!stand[k]) {
        stand[k] = new THREE.Scene(); stand[k].matrixWorldAutoUpdate = false;
        for (const [part, ms] of groups) { const l = part.lods[1], g = new THREE.BufferGeometry(); g.setIndex(l.index); g.setAttribute('position', l.attributes.position); const im = new THREE.InstancedMesh(g, mat, ms.length); ms.forEach((m, i) => im.setMatrixAt(i, m)); im.frustumCulled = false; stand[k].add(im); }
      }
      const was = renderer.getRenderTarget(), auto = renderer.autoClear, x = c[0] * size, y = c[1] * size, w = c[2] * size, h = c[3] * size; renderer.autoClear = false;
      rt.viewport.set(x, y, w, h); rt.scissor.set(x, y, w, h); rt.scissorTest = true; renderer.setRenderTarget(rt); renderer.clear(true, true, false); renderer.render(stand[k], cam); renderer.setRenderTarget(was); renderer.autoClear = auto;
      fit.set(c[2] / 2, 0, 0, c[0] + c[2] / 2, 0, c[3] / 2, 0, c[1] + c[3] / 2, 0, 0, 0.5, 0.5, 0, 0, 0, 1); this.matrix[k].multiplyMatrices(fit, cam.projectionMatrix).multiply(cam.matrixWorldInverse); this.cell[k].set(...c); this.grain.setComponent(k, Math.max((cam.right - cam.left) / w, (cam.top - cam.bottom) / h));
    },
  };
}
function reach(part) { const g = new THREE.BufferGeometry(); g.setAttribute('position', part.lods[1].attributes.position); g.computeBoundingBox(); return g.boundingBox; }
