// Hexagonal gates of old metal, three to a place: plain ones, a torn one, the portal bolted to the small moon and the one inside the derelict dock.
import * as THREE from 'three';
import { GATES, GATE } from './track.js';
import { loadKit, PartPool, createFineShadow } from './gates_kit.js';
import { metalMaterial, glowMaterial, LAMPS, NODE_LAMP, BEACON } from './gates_metal.js';
import { layoutDock } from './gates_dock.js';

const AMBER = [1, 0.50, 0.14], WARM = [1, 0.84, 0.62], FLARE = 2.7, STEADY = { A: 6, B: 6, C: 15 }, FLASH = { A: 34, B: 34, C: 9 };      // in the dark the lamps are what marks a gate; a camera opened up that far needs less of a flash
// Cladding colours, as paint albedo: mostly worn off-white, some ochre, primer and replacements.
const COATS = [[0.60, 0.565, 0.49], [0.60, 0.565, 0.49], [0.57, 0.52, 0.43], [0.52, 0.50, 0.46], [0.40, 0.245, 0.06], [0.33, 0.34, 0.33], [0.27, 0.10, 0.055]];
// The next gate calls from far off: every few seconds a soft amber run round its lamps, like a runway's approach lights, so it can be found among the rocks.
const CALL = { A: 18, B: 18, C: 8 }, EVERY = 2.8, HEARD = 300;
const TORN = { A: 2, B: 0, C: 1 };                    // which side of the broken gate is ripped open: where the light shows it best
const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const smooth = THREE.MathUtils.smoothstep, rad = THREE.MathUtils.degToRad;
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), one = new THREE.Vector3(1, 1, 1);
const at = (x, y, z, axis = Z, a = 0, s = one) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(axis, a), s);
const spin = (deg) => at(0, 0, 0, Z, rad(deg)), by = (...m) => m.reduce((a, b) => a.multiply(b), new THREE.Matrix4()), SAME = at(0, 0, 0), FLIP = at(0, 0, 0, Y, Math.PI);

export async function createGates(id, { renderer, tier, assets, sunDir }) {
  const kit = await loadKit(assets), group = new THREE.Group(), rnd = mulberry(id.charCodeAt(0) * 977), low = tier.name === 'low', v = new THREE.Vector3(), c = new THREE.Vector3();

  // ------------------------------------------------ the layout: every gate and the dock as lists of parts
  const list = {}, colliders = [], bars = [], proxies = [], cells = [], moving = [];
  const gates = GATES[id].map((spec, k) => {
    const pos = new THREE.Vector3(...spec.pos), m = new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), new THREE.Vector3(...spec.dir), Y).setPosition(pos);      // local -z is the way the ship flies
    const g = { k, spec, m, inv: m.clone().invert(), pos, casters: [], lamps: [], long: X.clone().transformDirection(m), flare: -99, sun: new THREE.Vector3(0, 1, 0) }; cells[k] = pos;
    g.put = (name, M, o = {}) => { const w = by(m, M), it = { m: w, inst: o.inst ?? [rnd(), 0, 0, 0], tint: o.tint ?? [1, 1, 1], gate: k, cell: o.cell ?? k, coarse: o.coarse, glow: 0 }; (list[name] ??= []).push(it); if (o.cast !== false) g.casters.push({ part: kit.parts[name], m: w }); return it; };
    g.clad = (M, wear = 0.16, o) => { const coat = COATS[Math.floor(rnd() * COATS.length)], f = 0.82 + 0.3 * rnd(), loose = rnd() < 0.14 ? (rnd() < 0.5 ? -1 : 1) * (0.25 + 1.5 * rnd() ** 2) : 0; return g.put(o?.name ?? 'panel', M, { ...o, inst: [rnd(), wear + 0.55 * rnd() ** 1.7, Math.floor(rnd() * 4) * 4.4 / 20.48, loose], tint: coat.map((c) => c * f) }); };
    const ball = (M, x, y, z, r) => { v.set(x, y, z).applyMatrix4(M).applyMatrix4(m); colliders.push({ x: v.x, y: v.y, z: v.z, r }); };
    const world = (M, x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(M).applyMatrix4(m), torn = spec.kind === 'broken' ? TORN[id] : -1, alive = id === 'C' ? 0.72 : 0.22, rock = spec.kind === 'portal';
    const box = (M, x, y, z, sx, sy, sz) => proxies.push(by(m, M, at(x, y, z, Z, 0, new THREE.Vector3(sx, sy, sz))));
    for (let i = 0; i < 6; i++) {
      const kind = (i + k) % 2 ? 'B' : 'A', turned = rnd() < 0.4 && i !== 1 && i !== torn, S = by(spin(60 * i - 60), turned ? FLIP : SAME); g.put(i === torn ? 'torn' : 'side' + kind, S);
      for (const s of kit.slots[i === torn ? 'T' : kind]) if (rnd() > 0.035 && !(rock && v.setFromMatrixPosition(by(S, s)).z < -7)) g.clad(by(S, s, at(0, 0, 0, Z, rnd() < 0.5 ? Math.PI : 0)));      // none where the moon's rock is
      const N = spin(60 * i); g.put('node' + 'AB'[i % 2], N); box(N, 43, 0, 0, 8, 13, 17);
      // one big lamp on each face of every corner, a smaller one on the lip half way along to the next
      const lamp = (M, node, phase, big) => g.lamps.push({ it: g.put('lamp', M, { cast: false, coarse: node < 0 || node > 5 ? 1 : 0 }), node, phase, on: rnd() < alive, big, hurt: rnd() });
      for (const face of rock ? [1] : [1, -1]) lamp(by(N, at(NODE_LAMP[0], 0, 8.7 * face, X, face > 0 ? 0 : Math.PI)), i + (face > 0 ? 0 : 6), i / 6, 1);
      if (i !== torn) { lamp(by(spin(60 * i - 60), at(0, 34.95, 7.95, Z, 0, new THREE.Vector3(0.62, 0.62, 0.62))), -1, (i + 0.5) / 6, 0.5); box(S, 0, 38.1, 0, 31, 7.4, 15.6); bars.push({ a: world(S, -20, 38.2, 0), b: world(S, 20, 38.2, 0), r: 5.5, o: 0.92 }); } else for (const [a, b] of [[-15, -3], [9, 15]]) box(S, (a + b) / 2, 38.1, 0, b - a, 7, 15);
      for (let t = -22; t <= 22; t += 5.5) if (i !== torn || t < -3 || t > 9) for (const z of [-4.5, 4.5]) ball(S, t, 38.25, z, 4);
    }
    const sure = g.lamps.find((l) => l.node === 1); sure.on = true; sure.hurt = Math.min(sure.hurt, 0.8);
    g.beacon = g.put('beacon', at(BEACON[0], BEACON[1] - 2.3, BEACON[2], X, -Math.PI / 2), { cast: false });
    if (torn >= 0) {                                   // what came off it: three bays still on their cables, and loose plates drifting past the gap
      const S = spin(60 * torn - 60), home = by(S, at(...kit.head.pivot)), d = g.put('dangle', home, { cast: false }), axis = new THREE.Vector3(0.4, 0.5, 0.77).normalize(), cross = new THREE.Vector3(0.8, -0.5, -0.1).normalize();
      moving.push({ g, pool: 'dangle', it: d, pose: (t) => by(m, home, at(0, 0, 0, axis, 0.13 * Math.sin(t * 0.17 + k)), at(0, 0, 0, cross, 0.10 * Math.sin(t * 0.113 + 1.7 * k))) });
      for (let n = 0; n < 16; n++) {
        const p = new THREE.Vector3(-2 + (rnd() - 0.5) * 34, 46 + rnd() ** 1.5 * 34, (rnd() - 0.5) * 34), ax = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), w = (0.05 + 0.22 * rnd()) * (rnd() < 0.5 ? -1 : 1), a0 = rnd() * 6, drift = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(5), s = 0.35 + 0.65 * rnd(), size = new THREE.Vector3(s, s * (0.5 + 0.5 * rnd()), 1);
        const pose = (t) => by(m, S, at(p.x + drift.x * Math.sin(t * 0.05 + a0), p.y + drift.y * Math.sin(t * 0.04 + a0 * 2), p.z + drift.z * Math.sin(t * 0.045 + a0 * 3), ax, a0 + w * t, size)), it = g.clad(SAME, 0.3, { name: 'loose', cast: false }); it.m = pose(0); it.inst[3] = (rnd() - 0.5) * 2.4; moving.push({ g, pool: 'loose', it, pose });
      }
    }
    if (rock) for (let i = 0; i < 6; i++) { const N = spin(60 * i); g.put('leg', N, { coarse: 1 }); for (const s of [1, -1]) { box(N, 53, 5.5 * s, -0.5, 9, 3, 11); ball(N, 52, 5 * s, 1, 2.2); ball(N, 57, 7.5 * s, -4.5, 2.5); } }
    return g;
  });
  kit.parts.loose ??= { ...kit.parts.panel };
  const docked = gates.find((g) => g.spec.kind === 'dock'); if (docked) layoutDock(id, docked, { rnd, cells, bars, colliders, proxies, at, by, spin });
  for (const b of bars) b.half = b.a.distanceTo(b.b) / 2;

  // ------------------------------------------------ drawing
  const fine = createFineShadow(renderer, low ? 1024 : 2048), pool = Array.from({ length: LAMPS * 3 }, () => new THREE.Vector3());
  const u = { uFine: { value: fine.matrix }, uCell: { value: fine.cell }, tFine: { value: fine.texture }, uFineTexel: { value: 1 / fine.size }, uGrain: { value: fine.grain }, uSunDir: { value: sunDir }, uGate: { value: gates.map((g) => g.inv) }, uGateWorld: { value: gates.map((g) => g.m) }, uPool: { value: pool }, uBeacon: { value: gates.map(() => new THREE.Vector4()) } };
  const metal = metalMaterial(kit.tex, u), LEVELS = { lamp: [0, 1, 1], beacon: [0, 0, 0], loose: [0, 0, 0], dangle: [0, 1, 1], solar: [0, 1, 1] }, parts = Object.fromEntries(Object.entries(list).map(([n, l]) => [n, new PartPool(kit.parts[n], l, metal, group, LEVELS[n])]));
  const NEAR = low ? 120 : 180, MIDDLE = low ? 400 : 620;

  // Plain blocks standing in for the gates in the host's coarse sun shadow map; never seen themselves.
  const block = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.ShaderMaterial({ vertexShader: 'void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }', fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }' }), proxies.length); proxies.forEach((m, i) => block.setMatrixAt(i, m)); block.castShadow = true; block.frustumCulled = false; group.add(block);

  // A point of light for every burning lamp, never thinner than a pixel, so that they still show from the far end of the section.
  const shining = gates.flatMap((g) => [...g.lamps.map((l) => l.it), g.beacon]), quad = new THREE.InstancedBufferGeometry(), where = new Float32Array(shining.length * 4), what = new THREE.InstancedBufferAttribute(new Float32Array(shining.length * 4), 4); what.setUsage(THREE.DynamicDrawUsage);
  shining.forEach((it, i) => { v.set(0, 0, it === gates[it.gate].beacon ? 1.75 : 1.0).applyMatrix4(it.m); where.set([v.x, v.y, v.z, it === gates[it.gate].beacon ? 0.6 : 0.42 * it.m.getMaxScaleOnAxis()], i * 4); });
  quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)); quad.setIndex([0, 1, 2, 0, 2, 3]); quad.setAttribute('aAt', new THREE.InstancedBufferAttribute(where, 4)); quad.setAttribute('aLight', what); quad.instanceCount = shining.length;
  const glow = new THREE.Mesh(quad, glowMaterial()); glow.frustumCulled = false; glow.renderOrder = 4; group.add(glow);

  function lamplight(t, camPos) {
    for (const g of gates) {
      const age = t - g.flare, call = g === next ? t % EVERY : 99;
      for (const l of g.lamps) {
        let base = l.on ? l.big * STEADY[id] : 0; if (l.on && l.hurt > 0.86) base *= Math.sin(t * 13 + l.hurt * 90) * Math.sin(t * 2.3 + l.hurt * 40) > -0.35 ? 1 : 0.1;     // some have a bad contact
        const a = age - l.phase * 0.5, f = l.on || l.hurt > 0.4 ? smooth(a, 0, 0.08) * (1 - smooth(a, 0.3, FLARE - 0.5)) : 0, run = l.on || l.hurt > 0.4 ? smooth(call - l.phase * 0.6, 0, 0.05) * (1 - smooth(call - l.phase * 0.6, 0.1, 0.6)) : 0, e = base + (f * FLASH[id] + run * CALL[id]) * l.big; for (let i = 0; i < 3; i++) l.it.tint[i] = e > 0 ? AMBER[i] + (WARM[i] - AMBER[i]) * f : 0; l.it.glow = e; parts.lamp.refresh(l.it);
        if (l.node >= 0) pool[g.k * LAMPS + l.node].fromArray(l.it.tint).multiplyScalar(e * 4);
      }
      const a = t * 1.9 + g.k * 2.1, far = c.copy(camPos).applyMatrix4(g.inv).sub(v.set(...BEACON)), face = Math.max(0, (Math.cos(a) * far.z + Math.sin(a) * far.x) / Math.max(1, far.length())); u.uBeacon.value[g.k].set(Math.cos(a), Math.sin(a), 0, 70);
      g.beacon.glow = 0.3 + 40 * face ** 70; parts.beacon.refresh(g.beacon);
    }
    shining.forEach((it, i) => { const k = it.glow; if (it === gates[it.gate].beacon) what.setXYZW(i, 1, 0.24, 0.04, k); else what.setXYZW(i, ...it.tint, k); }); what.needsUpdate = true;
  }

  // The lamps run round the ring as the ship comes through: started a moment ahead, or the camera would be past it before there was anything to see.
  let clock = 0, sorted = '', next = null, wanted = -1, still = false; const last = new THREE.Vector3(), flare = (g) => { if (clock - g.flare > 4) g.flare = clock; };
  function approach(g, dt, camPos) {
    v.copy(camPos).applyMatrix4(g.inv); const r = Math.hypot(v.x, v.y), z = v.z, closing = (c.copy(last).applyMatrix4(g.inv).z - z) / dt; last.copy(camPos);
    if (z > 0 && z < 600 && r < GATE.inner && closing > 20 && closing < 900 && z / closing < 1.6) flare(g);
  }
  return {
    group, colliders, gates,
    passed(index) { if (gates[index]) flare(gates[index]); },
    // Which gate the flight goes for next (none past the last), and whether the player asked for less movement: then no gate calls.
    calling(index, calm) { wanted = index; still = !!calm; },
    update(dt, t, camPos, camera, place) {
      clock = t; const ahead = gates[wanted]; next = ahead && !still && ahead.pos.distanceTo(camPos) > HEARD ? ahead : null;
      const near = gates.reduce((a, b) => (a.pos.distanceToSquared(camPos) < b.pos.distanceToSquared(camPos) ? a : b));
      const redo = fine.lost(); for (const g of gates) if (redo || (g === near && g.sun.angleTo(sunDir) > 0.005 && (place?.sunLevel ?? 1) > 0)) { fine.draw(g.k, g.casters, sunDir, g === docked ? Z.clone().transformDirection(g.m) : g.long); g.sun.copy(sunDir); }
      const level = cells.map((p, i) => { const d = p.distanceTo(camPos), f = camera ? 1 : 0; return d < f * (i < 3 ? NEAR : NEAR * 0.4) ? 0 : d < (i < 3 ? MIDDLE : MIDDLE * 0.5) ? 1 : 2; }), key = level.join(''); if (key !== sorted) { sorted = key; for (const p of Object.values(parts)) p.sort(level); }
      for (const q of moving) if (level[q.g.k] < 2) { q.it.m = q.pose(t); parts[q.pool].move(q.it); }
      if (camera) { renderer.getDrawingBufferSize(v); glow.material.uniforms.uPixel.value = 2 / (camera.projectionMatrix.elements[5] * v.y); }
      if (dt > 0) approach(near, dt, camPos); lamplight(t, camPos);
    },
    // How much of the sun gets past the gates' and the dock's metalwork to something about ten metres long at p.
    sunVisible(p) {
      const S = 3.5; let s = 1;
      for (const b of bars) {
        const mx = (b.a.x + b.b.x) / 2 - p.x, my = (b.a.y + b.b.y) / 2 - p.y, mz = (b.a.z + b.b.z) / 2 - p.z, mm = mx * mx + my * my + mz * mz, ms = mx * sunDir.x + my * sunDir.y + mz * sunDir.z, reach = b.half + b.r + S; if (mm > 160000 || ms < -reach || mm - ms * ms > reach * reach) continue;
        const ex = b.b.x - b.a.x, ey = b.b.y - b.a.y, ez = b.b.z - b.a.z, wx = b.a.x - p.x, wy = b.a.y - p.y, wz = b.a.z - p.z;
        const ee = ex * ex + ey * ey + ez * ez, es = ex * sunDir.x + ey * sunDir.y + ez * sunDir.z, ew = ex * wx + ey * wy + ez * wz, sw = sunDir.x * wx + sunDir.y * wy + sunDir.z * wz, den = ee - es * es;
        const q = Math.min(1, Math.max(0, den > 1e-6 ? (es * sw - ew) / den : 0)), along = (wx + ex * q) * sunDir.x + (wy + ey * q) * sunDir.y + (wz + ez * q) * sunDir.z; if (along < 2) continue;
        const d = Math.hypot(wx + ex * q - sunDir.x * along, wy + ey * q - sunDir.y * along, wz + ez * q - sunDir.z * along), cover = (Math.min(d + b.r, S) - Math.max(d - b.r, -S)) / (2 * S); if (cover > 0) s *= 1 - b.o * Math.min(1, cover);
      }
      return s;
    },
    // Floodlight from the corner lamps, as it would fall on something at p.
    lampLight(p, out) {
      const sum = c.set(0, 0, 0); let all = 0;
      for (const g of gates) {
        if (g.pos.distanceToSquared(p) > 22500) continue;
        for (const l of g.lamps) { if (l.node < 0 || l.it.glow <= 0) continue; v.set(0, 0, 1.2).applyMatrix4(l.it.m).sub(p); const d2 = v.lengthSq() + 9, e = (l.it.glow * 12) / d2; out.color.r += l.it.tint[0] * e; out.color.g += l.it.tint[1] * e; out.color.b += l.it.tint[2] * e; sum.addScaledVector(v, e / Math.sqrt(d2)); all += e; }
      }
      if (all > 1e-4 && sum.lengthSq() > 1e-8) out.dir.copy(sum).normalize(); return out;
    },
  };
}
