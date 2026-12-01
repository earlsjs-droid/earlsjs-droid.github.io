// craft.js — the DEEPWAKE racers (SPEC 4.7).
//   createCraft(ctx, { variant 0..5, color, accent, name, isPlayer }) -> { object3D, update(dt, state), setQuality(q), dispose(), ... }
//   createCraftFX(ctx) -> { group, update(frame), emit(type, worldPos, opts), setQuality(q), dispose() }   (see craft_fx.js)
//
// Draw calls per craft: hull (livery PBR, articulated fins, emissives) + canopy glass + exhaust/wake (one instanced mesh) = 3.
// The pose of `object3D` is the integrator's / race.writePose's job; everything here is local secondary motion (fin deflection,
// speed shiver, stun wobble, scrape glow, draft shimmer) plus the world-space wake. Nose = local -Z, up = +Y, thrusters at +Z.
import * as THREE from 'three';
import { acquireEnvMap, createHullMaterial, createGlassMaterial } from './craft_mat.js';
import { acquireVariant, VARIANT_NAMES } from './craft_models.js';
import { createExhaust } from './craft_exhaust.js';

export { createCraftFX } from './craft_fx.js';
export { VARIANT_NAMES };

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const fin = (x, d = 0) => (Number.isFinite(x) ? x : d);
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

export function createCraft(ctx, opts = {}) {
  const variant = ((opts.variant | 0) % 6 + 6) % 6;
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const reduceMotion = !!(ctx.settings && ctx.settings.reduceMotion);

  const color = new THREE.Color(opts.color || '#38f2ff');
  const accent = new THREE.Color(opts.accent || '#ffffff');
  const env = acquireEnvMap(ctx.renderer, ctx.biome);
  let pack = acquireVariant(variant, quality);
  const hull = createHullMaterial(ctx, { color, accent, envMap: env.texture, joints: pack.joints, panel: pack.panel, quality });
  const rimCol = accent.clone().lerp(new THREE.Color('#ffffff'), 0.55);
  const glass = createGlassMaterial(ctx, { envMap: env.texture, rim: rimCol, hud: hull.U.uGlowCol.value });

  const object3D = new THREE.Group();
  object3D.name = 'craft:' + (opts.name || VARIANT_NAMES[variant]);
  if (ctx.scene) ctx.scene.add(object3D);   // (re-parenting by the caller is fine)
  const rig = new THREE.Group();                      // local secondary motion lives here
  object3D.add(rig);
  const hullMesh = new THREE.Mesh(pack.hull, hull.material);
  const glassMesh = new THREE.Mesh(pack.glass, glass.material);
  hullMesh.frustumCulled = false; glassMesh.frustumCulled = false;
  glassMesh.renderOrder = 6;
  rig.add(hullMesh, glassMesh);

  const exhaust = createExhaust(ctx, { nozzles: pack.nozzles, accent: hull.U.uGlowCol.value, object3D, quality, isPlayer: !!opts.isPlayer });
  object3D.add(exhaust.mesh);

  // smoothed state
  const S = { bp: 0, sx: 0, sy: 0, stun: 0, scrape: 0, draft: 0, speed: 0 };
  let clock = Math.random() * 10;
  const U = hull.U;

  function update(dt, state) {
    dt = clamp(fin(dt), 0, 0.1);
    const st = state || {};
    clock += dt;
    const bpT = Number.isFinite(st.boostPower) ? clamp(st.boostPower, 0, 1) : (st.boosting ? 1 : 0);
    S.bp = damp(S.bp, bpT, bpT > S.bp ? 12 : 5, dt);
    S.sx = damp(S.sx, clamp(fin(st.steerX), -1, 1), 14, dt);
    S.sy = damp(S.sy, clamp(fin(st.steerY), -1, 1), 14, dt);
    S.stun = damp(S.stun, clamp(fin(st.stun), 0, 1), 18, dt);
    const scT = clamp(fin(st.scrape), 0, 1);
    S.scrape = damp(S.scrape, scT, scT > S.scrape ? 40 : 7, dt);
    S.draft = damp(S.draft, clamp(fin(st.draft), 0, 1), 6, dt);
    S.speed = damp(S.speed, Math.max(0, fin(st.speed, 80)), 8, dt);
    const spd01 = clamp(S.speed / 110, 0, 1.25);
    const calm = reduceMotion ? 0.35 : 1;

    // hull uniforms
    U.uCTime.value = clock; glass.U.uCTime.value = clock;
    U.uBoost.value = S.bp; glass.U.uBoost.value = S.bp;
    U.uStun.value = S.stun * calm; U.uScrape.value = S.scrape; U.uDraft.value = S.draft;
    U.uMot.value.set((0.003 + 0.006 * spd01 + 0.012 * S.bp + 0.02 * S.stun) * calm, 0.32 + 0.1 * spd01, 0.09 + 0.05 * S.bp, 0);
    // articulated fins
    const J = pack.joints, JP = U.uJP.value;
    for (let i = 0; i < J.length && i < 6; i++) {
      const j = J[i];
      JP[i].w = j.kx * S.sx + j.ky * S.sy + j.idle * Math.sin(clock * 2.1 + i * 1.7) + j.idle * 0.6 * S.bp * Math.sin(clock * 38 + i * 2.3) + 0.35 * S.stun * calm * Math.sin(clock * 21 + i * 1.9) * (j.idle > 0 ? 1 : 0);
    }
    // rig: gentle hover bob, stun wobble
    const bob = Math.sin(clock * 1.6) * 0.012;
    rig.position.set(S.stun * calm * Math.sin(clock * 29) * 0.04, bob + S.stun * calm * Math.sin(clock * 33 + 1) * 0.05, 0);
    rig.rotation.set(S.stun * calm * Math.sin(clock * 17 + 1) * 0.09, S.stun * calm * Math.sin(clock * 13) * 0.05, S.stun * calm * Math.sin(clock * 23) * 0.16 + Math.sin(clock * 1.3) * 0.006);

    exhaust.update(dt, { speed: S.speed, bp: S.bp, stun: S.stun * calm });
  }

  function setQuality(q) {
    const qi = q === 0 || q === 1 ? q : 2;
    if (qi === quality) return;
    quality = qi;
    const old = pack;
    pack = acquireVariant(variant, quality);
    hullMesh.geometry = pack.hull; glassMesh.geometry = pack.glass;
    old.release();
    const cc = quality === 0 ? 0 : 0.8;
    if (hull.material.clearcoat !== cc) { hull.material.clearcoat = cc; hull.material.needsUpdate = true; }
    exhaust.setQuality(quality);
  }

  function dispose() {
    if (object3D.parent) object3D.parent.remove(object3D);
    exhaust.dispose();
    hull.material.dispose(); glass.material.dispose();
    pack.release(); env.release();
  }

  const craft = {
    object3D, update, setQuality, dispose,
    variant, name: opts.name || VARIANT_NAMES[variant], isPlayer: !!opts.isPlayer,
    /** clear the wake (call on race restart / teleport) */
    reset() { exhaust.reset(); },
    /** world position of nozzle i (for external effects) */
    nozzleWorld(i, out = new THREE.Vector3()) {
      const n = pack.nozzles[i % pack.nozzles.length];
      object3D.updateWorldMatrix(true, false);
      return out.set(n.x, n.y, n.z).applyMatrix4(object3D.matrixWorld);
    },
    get nozzleCount() { return pack.nozzles.length; },
    get triangles() { return pack.tris; },
    stats() { return { variant, quality, tris: pack.tris, nozzles: pack.nozzles.length }; },
  };
  object3D.userData.craft = craft;
  return craft;
}
