// The racer: baked model, its own sunlight and shadow, moving parts, lamps, exhaust and thruster puffs.
import * as THREE from 'three';
import { SUN_LUX } from './config.js';
import { createRig, NODES, BLENDS } from './ship_rig.js';
import { JETS, LAMPS } from './ship_parts.js';
import { merge, createGas, createLamps, GLOW } from './ship_fx.js';

const DIR = 'assets/ship/', SKIRT = 0.74;      // metres by which the extension skirt lengthens a bell
const BELLS = { main: [1.12, 0.42, 4.94, 1], small: [0.33, -0.08, 3.69, 0.235] };      // exits: x, y, z, size relative to a main bell
// Where boil-off and trapped propellant leave after the engines stop: position, direction, size. Mirrored to port.
const VENTS = [[1.46, 0.98, 3.52, 0.45, 0.80, 0.40, 2.3], [0.62, 0.95, 3.50, -0.25, 0.90, 0.35, 1.9], [1.74, 0.30, 3.55, 0.90, -0.10, 0.42, 2.0], [0.30, 0.62, 3.95, 0.35, 0.55, 0.75, 1.5]];
// Light that is not the sun's, for places that do not pass their own. share: how much of the planet's light to take, where that is set for rock
// so dark that a white hull would glow in it.
const FILL = {
  A: { dir: [0.418, 0.206, -0.885], color: [1, 0.80, 0.56], power: 0.30, dust: 0.20, dustColor: [1, 0.93, 0.84], haze: 0.5 },
  B: { dir: [-0.197, -0.704, -0.682], color: [0.62, 0.76, 1], power: 0.7, dust: 0.06, dustColor: [0.80, 0.90, 1], haze: 0.15 },
  C: { dir: [0.16, 0.10, -0.98], color: [1, 0.46, 0.26], power: 0.04, share: 0.42, dust: 0.012, dustColor: [0.75, 0.85, 1], haze: 0.35 },
};
// Cooling tubes and heat streaks running down the inside of a main bell, 0..1. Fine ones fade out before they shimmer.
const RIBS = /* glsl */`
float ring(float a, float n) { float x = a * n, i = floor(x), f = x - i; vec2 h = fract(sin(vec2(i, mod(i + 1.0, n)) * 127.1 + n) * 43758.5453); return mix(h.x, h.y, f * f * (3.0 - 2.0 * f)); }
float ribs(float gain) {
  float a = atan(vBell.y, vBell.x) / 6.2831853 + 0.5, px = length(fwidth(vBell)) / max(length(vBell), 0.01) / 6.2831853, fine = 1.0 - smoothstep(0.25, 0.7, px * 96.0);
  return clamp(0.10 + 0.55 * ring(a, 23.0) + 0.45 * ring(a, 57.0) * (1.0 - smoothstep(0.3, 0.9, px * 57.0)) + 0.22 * fine * cos(a * 6.2831853 * 96.0), 0.0, 1.0) * gain;
}`;
const lum = (c) => c.r * 0.3 + c.g * 0.6 + c.b * 0.1;

export async function createShip({ tier, assets }) {
  const tex = (n, srgb) => assets.texture(`${DIR}${n}.ktx2`, { srgb });
  const [gltf, hullColor, hullNormal, hullOrm, mechColor, mechNormal, mechOrm, grain] = await Promise.all([assets.glb(`${DIR}ship.glb`),
    tex('hull_color', true), tex('hull_normal'), tex('hull_orm'), tex('mech_color', true), tex('mech_normal'), tex('mech_orm'), assets.texture(`${DIR}detail.ktx2`, { repeat: true })]);

  const std = (map, normalMap, orm) => new THREE.MeshStandardMaterial({ map, normalMap, aoMap: orm, roughnessMap: orm, metalnessMap: orm, roughness: 1, metalness: 1 });
  const mats = { hull: std(hullColor, hullNormal, hullOrm), mech: std(mechColor, mechNormal, mechOrm), hot: std(mechColor, mechNormal, mechOrm),
    glass: new THREE.MeshStandardMaterial({ color: new THREE.Color(0.006, 0.008, 0.010), roughness: 0.06, metalness: 0, transparent: true, opacity: 0.80, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }) };
  mats.hot.color.setScalar(0.6);      // soot and woven carbon scatter less than the smoothest paint the model can describe
  // Whatever glows says how in its colour attribute: r = distance along (or strength), g = which entry of uGlow.
  const glow = { uGlow: { value: GLOW.map(() => new THREE.Color(0, 0, 0)) }, uThroat: { value: 0 } }, kind = (n) => glow.uGlow.value[GLOW.indexOf(n)];
  const addGlow = (s) => {
    Object.assign(s.uniforms, glow);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 color; varying float vAlong; flat varying float vKind; varying vec2 vBell;').replace('#include <begin_vertex>', `#include <begin_vertex>\nvAlong = color.r; vKind = color.g; vBell = vec2(abs(position.x) - ${BELLS.main[0]}, position.y - ${BELLS.main[1]});`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nuniform vec3 uGlow[${GLOW.length}]; uniform float uThroat; varying float vAlong; flat varying float vKind; varying vec2 vBell;${RIBS}`).replace('#include <emissivemap_fragment>', /* glsl */`
      int kind = int(vKind * 16.0 + 0.5) - 1;
      if (kind >= 0) {
        vec3 g = uGlow[kind]; float k = clamp(1.0 - vAlong, 0.0, 1.0), tone = diffuseColor.r;
        if (kind == ${GLOW.indexOf('bell')}) {
          // The throat is a hole: a white-hot core, the dark lip of the nozzle round it, then cooling tubes that glow less and less towards the rim.
          float tubes = ribs(1.0), lip = 1.0 - 0.8 * smoothstep(0.80, 0.88, k) * (1.0 - smoothstep(0.93, 0.965, k)), wall = (0.05 + 0.95 * k * k * k) * (0.72 + 7.5 * tone);
          diffuseColor.rgb *= 0.25 + 0.75 * tubes; totalEmissiveRadiance += (g * wall * wall * (0.3 + 1.1 * tubes) + vec3(0.80, 0.90, 1.0) * uThroat * exp(-vAlong * 9.0) * 0.7 * tubes) * lip + vec3(0.80, 0.90, 1.0) * uThroat * smoothstep(0.93, 0.985, k) * 11.0;
        } else if (kind == ${GLOW.indexOf('retro')}) { float wall = (0.07 + 0.93 * k * k) * (0.72 + 7.5 * tone); totalEmissiveRadiance += g * wall * wall; }
        else if (kind == ${GLOW.indexOf('skirt')}) { float wall = (0.10 + 0.90 * k * k) * (0.25 + 20.0 * tone); totalEmissiveRadiance += g * wall * wall * vec3(1.0, 0.45 + 0.75 * k, 1.0); }
        else if (kind == ${GLOW.indexOf('radiator')} || kind == ${GLOW.indexOf('panel')} || kind == ${GLOW.indexOf('spill')}) totalEmissiveRadiance += g * diffuseColor.rgb * vAlong;
        else totalEmissiveRadiance += g;
      }`);
  };
  mats.mech.onBeforeCompile = mats.hot.onBeforeCompile = addGlow;
  // Fine surface grain that only shows when the camera is close.
  mats.hull.onBeforeCompile = (s) => {
    addGlow(s); s.uniforms.tGrain = { value: grain };
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tGrain;')
      .replace('#include <map_fragment>', '#include <map_fragment>\nvec3 grain = texture2D(tGrain, vMapUv * 15.0).rgb - 0.5; diffuseColor.rgb *= 1.0 + 0.55 * grain.b;')
      .replace('#include <normal_fragment_maps>', 'vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0; mapN.xy += grain.xy * 0.45; normal = normalize(tbn * mapN);');
  };
  // Dark glass: what lies behind it is dimmed, reflections keep their full strength and take over at a grazing angle.
  mats.glass.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', 'float rim = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 4.0); gl_FragColor = vec4(outgoingLight, mix(opacity, 1.0, rim));'); };

  // The body is drawn as it comes; everything that moves goes into one mesh per material, each vertex tied to the matrix of its part.
  const jointed = Object.fromEntries(['hull', 'mech', 'hot'].map((m) => [m, Object.assign(mats[m].clone(), { onBeforeCompile: mats[m].onBeforeCompile })]));      // three would otherwise switch programs back and forth within one material
  const scene = new THREE.Scene(), group = new THREE.Group(), rig = createRig(); scene.add(group);
  const still = [], moving = { hull: [], mech: [], hot: [] }; gltf.scene.updateMatrixWorld();
  gltf.scene.traverse((o) => { if (!o.isMesh) return; const node = o.parent.name.replace(/_\w+$/, ''), m = o.material.name; if (m === 'hot' || (node !== 'body' && node !== 'small')) moving[m].push([o, node]); else still.push([o, node, m]); });
  const body = new THREE.Group(); group.add(body);
  for (const [o, node, m] of still) { const x = new THREE.Mesh(o.geometry, mats[m]); x.matrixAutoUpdate = false; x.matrix.copy(o.matrixWorld); x.receiveShadow = m !== 'glass'; x.castShadow = node === 'body' && m !== 'glass'; if (m === 'glass') x.renderOrder = 2; body.add(x); }
  const skeleton = new THREE.Skeleton(NODES.map(() => new THREE.Bone())); skeleton.boneMatrices.set(rig.data); skeleton.update = () => {};
  const sync = () => { skeleton.boneMatrices.set(rig.data); if (skeleton.boneTexture) skeleton.boneTexture.needsUpdate = true; };
  for (const m of ['hull', 'mech', 'hot']) {
    const x = new THREE.SkinnedMesh(merge(moving[m], rig.index, BLENDS), jointed[m]); x.bindMode = THREE.DetachedBindMode; x.bind(skeleton, new THREE.Matrix4()); x.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 9); x.frustumCulled = false; x.castShadow = x.receiveShadow = true; group.add(x);
  }

  // --- light: the sun with a tight shadow box around the hull, one fill (planet, or the lamps of a tunnel), and light scattered by dust
  const sun = new THREE.DirectionalLight(0xffffff, SUN_LUX); sun.castShadow = true;
  const B = 6.9, c = sun.shadow.camera; c.left = c.bottom = -B; c.right = c.top = B; c.near = 1; c.far = 40;
  sun.shadow.mapSize.setScalar(tier.shadow); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.018; sun.shadow.radius = 1.5;
  const fill = new THREE.DirectionalLight(0xffffff, 0), flame = new THREE.PointLight(0xa8c4ff, 0, 10, 2), dust = new THREE.AmbientLight(0xffffff, 0);
  group.add(flame); scene.add(sun, sun.target, fill, fill.target, dust);

  // --- gas and lamps
  const sides = (list) => list.flatMap(([k, n, p, d, r]) => (n.endsWith('R') || Math.abs(p[0]) > 1e-3 ? [[k, n, p, d, r], [k, n.replace(/R$/, 'L'), [-p[0], p[1], p[2]], [-d[0], d[1], d[2]], r]] : [[k, n, p, d, r]]));
  const jets = sides(JETS.filter((j) => j[0] !== 'retro')).map(([k, n, p, d, r]) => { const pos = new THREE.Vector3(...p), dir = new THREE.Vector3(...d).normalize(); return { kind: k, node: n, pos, dir, size: r / 0.048, at: new THREE.Vector3(), to: new THREE.Vector3(), turn: new THREE.Vector3(), on: 0 }; });
  const vents = VENTS.flatMap(([x, y, z, a, b, d, r]) => [[x, y, z, a, b, d, r], [-x, y, z, -a, b, d, r]]).map(([x, y, z, a, b, d, r], i) => ({ at: new THREE.Vector3(x, y, z), to: new THREE.Vector3(a, b, d).normalize(), size: r, seed: i * 1.7 }));
  const gas = createGas(tier, jets.length + vents.length), lamps = createLamps(LAMPS, rig); group.add(...gas.meshes, ...lamps.meshes);
  const retro = sides(JETS.filter((j) => j[0] === 'retro')).map(([, n, p, d]) => ({ node: n, pos: new THREE.Vector3(...p), dir: new THREE.Vector3(...d) })), CG = new THREE.Vector3(0, 0.2, 0.3);

  const rate = new THREE.Vector3(), prev = new THREE.Vector3(), cmd = new THREE.Vector3(), q = new THREE.Quaternion(), v = new THREE.Vector3(), w = new THREE.Vector3(), want = { aim: new THREE.Vector3(0, 0, -1) };
  const sunTint = new THREE.Color(1, 1, 1), tint = new THREE.Color(), AFT = new THREE.Vector3(0, 0, 1), WHITE = new THREE.Color(1, 1, 1), headlight = { pos: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1) };
  let lit = 1, haze = 0.3, primed = false, lastMain = 0, vent = 0, kick = 0, ownHeat = 0;

  return {
    scene, group, length: 10, materials: mats, rig, headlight,      // headlight: where the lamps point, in the group's parent space, for lighting the scenery
    setLighting(L) {
      const f = FILL[L.place] ?? FILL.A, env = L.envIntensity ?? 1, lamp = L.lamp ? lum(L.lamp.color) : 0;
      sun.target.position.copy(group.position); sun.position.copy(group.position).addScaledVector(L.sunDir, 20); sun.color.copy(L.sunColor); sun.intensity = SUN_LUX * L.sunVisible;
      scene.environment = L.env ?? null; scene.environmentIntensity = env;
      if (L.planetDir) v.copy(L.planetDir); else v.set(...f.dir); if (L.planetColor) fill.color.copy(L.planetColor); else fill.color.setRGB(...f.color);
      fill.color.multiplyScalar((L.planetIntensity ?? f.power) * (f.share ?? 1) * env); const k = lamp / (lamp + lum(fill.color) + 1e-6);      // the stronger of the two decides the direction
      if (lamp) { fill.color.add(L.lamp.color); v.multiplyScalar(1 - k).addScaledVector(L.lamp.dir, k).normalize(); }
      fill.intensity = 1; fill.target.position.copy(group.position); fill.position.copy(group.position).addScaledVector(v, 20);
      dust.color.setRGB(...f.dustColor); dust.intensity = f.dust * env + lamp * 0.12; sunTint.copy(L.sunColor); lit = L.sunVisible; haze = f.haze + (0.9 - f.haze) * (L.enclosed ?? 0);
    },
    update(dt, s, t) {
      for (const n of ['throttle', 'boost', 'brake', 'yaw', 'pitch', 'roll', 'lights']) want[n] = s[n] ?? 0;
      ownHeat = THREE.MathUtils.clamp(ownHeat + dt * (want.boost > 0.3 ? 0.14 : -0.05), 0, 1); want.heat = s.heat ?? ownHeat; want.tuck = s.tuck ?? want.boost;
      if (s.aim) want.aim.fromArray(s.aim).applyQuaternion(q.copy(group.quaternion).invert());
      rig.step(dt, want); sync(); const r = rig.state;

      // glow of hot metal and lamps
      const hot = r.bell * r.bell; kind('bell').setRGB(1.9 * hot, 0.50 * hot, 0.075 * hot); const sk = r.skirt ** 1.5 * 0.62; kind('skirt').setRGB(sk, sk * 0.15, sk * 0.018); const ra = Math.max(0, r.radiator - 0.2) ** 2 * 0.22; kind('radiator').setRGB(ra, ra * 0.16, ra * 0.03);
      const rh = r.retroHeat ** 2 * 2.4; kind('retro').setRGB(rh, rh * 0.27, rh * 0.05); kind('panel').setRGB(0.55, 0.9, 0.85).multiplyScalar(0.7); kind('spill').setRGB(0.26, 0.42, 0.40);
      glow.uThroat.value = r.main * (0.9 + 1.1 * r.boost + 0.8 * kick) * (0.97 + 0.03 * Math.sin(t * 47)); lamps.update(r, t, kind, haze);
      kick = Math.max(kick * Math.exp(-dt / 0.28), Math.min(1, Math.max(0, want.boost - r.boost) * 1.6)); const back = r.main * 1.1 + r.boost * 4.2 + kick * 3, front = r.retro * 2.2; flame.intensity = Math.max(back, front); if (front > back) flame.position.set(0, 0.9, -2.6); else flame.position.set(0, 0.45, 6.4);

      // main and small engines, retro engines
      const p = r.main, main = (0.55 * p + 0.45 * p * p) * (1 - 0.65 * r.boost) + 0.74 * r.boost + 0.5 * kick * r.boost;
      for (const [i, k] of ['R', 'L'].entries()) {
        const sd = i ? -1 : 1, x = rig.sides[k].skirt.x, [ex, ey, ez] = BELLS.main, [sx, sy, sz, ss] = BELLS.small;
        gas.plume(i, rig.matrix('noz' + k), v.set(sd * ex, ey, ez + x * SKIRT), AFT, 1 + 0.30 * x, main, r.boost);
        gas.plume(2 + i, null, v.set(sd * sx, sy, sz), AFT, ss, r.small * 0.75, 0.4);
        const e = retro[i]; gas.plume(4 + i, rig.matrix(e.node), e.pos, e.dir, 0.30, r.retro * 1.15, 1);
      }

      // Thrusters answer changes of the stick hard and a held stick with short pulses. Torque of a jet = direction x arm.
      cmd.set(want.pitch, -want.yaw, want.roll).clampScalar(-1, 1); if (!primed) prev.copy(cmd);
      if (dt > 0) { rate.lerp(v.copy(cmd).sub(prev).multiplyScalar(0.30 / dt), 1 - Math.exp(-dt / 0.05)); prev.copy(cmd); } w.copy(rate).addScaledVector(cmd, 0.55);
      jets.forEach((j, i) => {
        const m = rig.matrix(j.node); j.at.copy(j.pos).applyMatrix4(m); j.to.copy(j.dir).transformDirection(m); j.turn.crossVectors(j.to, v.copy(j.at).sub(CG));
        const go = j.kind === 'vernier' ? 0.35 + j.turn.dot(w) * 0.5 : j.turn.dot(w) / 2.4, pulse = j.kind === 'vernier' || Math.sin(t * 29 + i * 2.4) > -0.55 ? 1 : 0.15, to = THREE.MathUtils.smoothstep(go, j.kind === 'vernier' ? 0.45 : 0.16, j.kind === 'vernier' ? 1.1 : 0.7) * pulse;
        j.on += (to - j.on) * (primed ? 1 - Math.exp(-dt / (to > j.on ? 0.02 : 0.07)) : 1); gas.puff(i, j.at, j.to, j.size, j.on);
      });
      // Engines shutting down blow off what is left in the lines.
      if (lastMain - p > 0 && dt > 0) vent = Math.min(1, vent + (lastMain - p) * 1.5); lastMain = p; vent *= Math.exp(-dt / 0.75);
      vents.forEach((e, i) => gas.puff(jets.length + i, e.at, e.to, e.size, Math.max(0, vent - 0.06) * (0.55 + 0.45 * Math.sin(t * (9 + i) + e.seed) * Math.sin(t * 5.3 + e.seed * 2))));
      gas.flush(t, tint.copy(sunTint).lerp(WHITE, 0.4).multiplyScalar(0.05 + 0.36 * lit));
      v.set(0, 0.34, -4.3); headlight.pos.copy(v).applyQuaternion(group.quaternion).add(group.position); headlight.dir.set(0, 0, -1).transformDirection(rig.matrix('hlR')).applyQuaternion(group.quaternion);
      if (dt > 0) primed = true;
    },
  };
}
