// guides.js — DEEPWAKE gameplay guides (SPEC 4.7): boost rings, pearls, obstacles, corridor guide lights, start/finish gate + countdown lamps.
//
//   const guides = createGuides(ctx);          // adds `guides.group` to ctx.scene
//   guides.update(frame)                       // per render frame (uses frame.time, frame.playerS, frame.dt)
//   guides.collectPearl(id)                    // player picked up a pearl: sparkle + vanish (respawns on resetLap)
//   guides.ringPassed(id, byPlayer)            // shock flash + ripple (player: white-gold burst, rival: soft pulse)
//   guides.obstacleHit(id)                     // flash + shake pulse on that hazard
//   guides.resetLap()                          // pearls respawn (with a pop-in), ring/obstacle flashes cleared
//   guides.setCountdownLights(n)               // 3,2,1 -> 1,2,3 red lamps; 0 -> green burst (auto-fades after ~4 s); -1 -> off
//   guides.flashFinish()                       // celebratory pulse on the gate
//   guides.setQuality(q) / guides.dispose()
//
// Files: guides_util.js (InstanceWindow, lit material, shared plumbing) · guides_rings.js · guides_pearls.js · guides_obstacles.js (+ guides_models.js)
//        · guides_lights.js · guides_gate.js.  Everything is distance-windowed along the lap with wrap handling and instanced.
import * as THREE from 'three';
import { makeShared, clamp, fin } from './guides_util.js';
import { createRings } from './guides_rings.js';
import { createPearls } from './guides_pearls.js';
import { createObstacles } from './guides_obstacles.js';
import { createLights } from './guides_lights.js';
import { createGate } from './guides_gate.js';

export function createGuides(ctx) {
  const { scene, track, course, biome, uw } = ctx;
  const L = track.length;
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;

  const group = new THREE.Group();
  group.name = 'guides';
  if (scene) scene.add(group);

  const shared = makeShared(uw);
  const vis = Number.isFinite(uw.VIS_DISTANCE) ? uw.VIS_DISTANCE : 390;
  const far = Number.isFinite(ctx.guidesRange) ? ctx.guidesRange : clamp(vis * 1.1, 260, 520);   // guides fade out completely at this distance (ctx.guidesRange = debug override)
  shared.uFar.value = far;
  shared.uQ.value = quality;
  const accent = (biome.palette && biome.palette.accent) || '#ffd166';
  // brighter bloom biomes (trench) need dimmer HDR emissives so glows stay crisp instead of blowing out
  const bloomS = fin(biome.bloom && biome.bloom.strength, 0.8);
  const gain = clamp(1 - 0.8 * (bloomS - 0.75), 0.5, 1.1);
  const env = {
    gain, ctx, shared, track, course, L, biome, uw, group, quality, accent,
    far, ahead: Math.min(far + 25, L - 130), pearlAhead: Math.min(Math.min(far, 340) + 20, L - 130), behindStreak: 60,
  };

  const rings = createRings(env);
  const pearls = createPearls(env);
  const obstacles = createObstacles(env);
  const lights = createLights(env);
  const gate = createGate(env);

  let time = 0;
  const handle = {
    group,
    rings, pearls, obstacles, lights, gate,        // sub-handles (debug / integrator convenience)
    update(frame) {
      if (!frame) return;
      const t = fin(frame.time, time), dt = clamp(fin(frame.dt, 0), 0, 0.1);
      if (t < time - 1.0) {                       // game clock rewound (race restart): drop all transient state
        pearls.reset(t); rings.reset(); obstacles.reset(); gate.reset();
      }
      time = t;
      shared.uTime.value = t;
      const reduce = !!(ctx.settings && ctx.settings.reduceMotion);
      shared.uReduce.value = reduce ? 1 : 0;
      const ps = fin(frame.playerS, 0);
      rings.update(ps);
      pearls.update(ps);
      obstacles.update(ps);
      lights.update(ps);
      gate.update(ps, t, dt, reduce);
    },
    collectPearl(id) { pearls.collect(id | 0, time); },
    ringPassed(id, byPlayer) { rings.passed(id | 0, !!byPlayer, time); },
    obstacleHit(id) { obstacles.hit(id | 0, time); },
    resetLap() { pearls.reset(time); rings.reset(); obstacles.reset(); },
    setCountdownLights(n) { gate.setCountdownLights(n); },
    flashFinish() { gate.flashFinish(time); },
    setQuality(q) {
      quality = q === 0 || q === 1 ? q : 2;
      env.quality = quality; shared.uQ.value = quality;
      rings.setQuality(quality); pearls.setQuality(quality); obstacles.setQuality(quality); lights.setQuality(quality);
    },
    dispose() {
      rings.dispose(); pearls.dispose(); obstacles.dispose(); lights.dispose(); gate.dispose();
      if (group.parent) group.parent.remove(group);
    },
  };
  return handle;
}
