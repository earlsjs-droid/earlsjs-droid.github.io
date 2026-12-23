// env.js — DEEPWAKE environment: lights, seabed, god rays, marine snow / plankton / bubbles, hydrothermal vents,
// distant silhouettes. Entry point: createEnvironment(ctx) -> { group, playerLight, update(frame), setQuality(q), dispose(), prewarm(playerS) }.
// The heavy lifting lives in env_*.js (seabed, rays, particles, vents, far).
import { clamp, lerp } from './config.js';
import { TrackFrame } from './track.js';
import { createSeabed } from './env_seabed.js';
import { createGodRays } from './env_rays.js';
import { createParticles } from './env_particles.js';
import { createVents } from './env_vents.js';
import { createFar } from './env_far.js';
import { makeGradientNoiseTexture } from './env_util.js';

export function createEnvironment(ctx) {
  const { THREE, scene, camera, track, biome, uw } = ctx;
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const group = new THREE.Group();
  group.name = 'environment';
  scene.add(group);

  const shared = {
    noiseTex: makeGradientNoiseTexture(THREE, 256, (ctx.trackDef && ctx.trackDef.seed) || 3),
  };

  // ---------------------------------------------------------------------------------------------------------------
  // lights: 1 directional sun, 1 hemisphere, 1 player headlight (3 lights total)
  // ---------------------------------------------------------------------------------------------------------------
  const L = biome.light || {};
  const dk = clamp(1 - (Number.isFinite(L.sunIntensity) ? L.sunIntensity : 2) / 2.6, 0, 1);   // 0 sunlit .. 1 abyss
  // the biome light numbers assume the legacy (x pi) light scale: bring them up, more so in the dark biomes so the seabed stays readable
  const SUN_GAIN = lerp(1.4, 2.1, dk), HEMI_GAIN = lerp(1.2, 1.9, dk);
  const sun = new THREE.DirectionalLight(L.sunColor || '#fff4d6', (Number.isFinite(L.sunIntensity) ? L.sunIntensity : 2) * SUN_GAIN);
  sun.name = 'env-sun';
  const hemi = new THREE.HemisphereLight(L.skyAmbient || '#7fd8ff', L.groundAmbient || '#1b5a6a', (Number.isFinite(L.ambientIntensity) ? L.ambientIntensity : 0.9) * HEMI_GAIN);
  hemi.name = 'env-hemi';
  const setSunDir = () => { sun.position.copy(uw.state.sunLightDir).multiplyScalar(-120); };
  setSunDir();
  const darkness = clamp(1 - (Number.isFinite(L.sunIntensity) ? L.sunIntensity : 2) / 2.6, 0, 1);   // 0 sunlit .. 1 abyss
  const P = biome.palette || {};
  const lightCol = new THREE.Color(biome.id === 'shallows' ? '#fff0d4' : '#e4f3ff').lerp(new THREE.Color(P.glowA || '#38f2ff'), 0.1 + 0.3 * darkness * darkness);
  const baseI = lerp(16, 380, Math.pow(darkness, 1.1));
  const playerLight = new THREE.PointLight(lightCol, baseI, lerp(55, 120, darkness), 2);
  const aheadM = lerp(7, 13, darkness);
  playerLight.name = 'env-headlight';
  group.add(sun, hemi, playerLight);

  // ---------------------------------------------------------------------------------------------------------------
  // sub-modules
  // ---------------------------------------------------------------------------------------------------------------
  const seabed = createSeabed(ctx, shared);
  const rays = createGodRays(ctx, shared);
  const vents = createVents(ctx, shared);
  const particles = createParticles(ctx, shared, vents.spots);
  const far = createFar(ctx, shared);
  const parts = [seabed, rays, particles, vents, far];

  const _f = new TrackFrame();
  const _cam = new THREE.Vector3();
  let prewarmed = false;
  let epoch = uw.state.biomeEpoch;
  let boostSm = 0;

  function update(frame) {
    if (!frame) return;
    const dt = Number.isFinite(frame.dt) ? clamp(frame.dt, 0, 0.1) : 0;
    const cam = frame.camera || camera;
    _cam.copy(cam.position);
    if (epoch !== uw.state.biomeEpoch) { epoch = uw.state.biomeEpoch; setSunDir(); }

    // headlight follows the player a little ahead of the craft, pulsing up with boost
    track.frameAt(Number.isFinite(frame.playerS) ? frame.playerS : 0, _f);
    const pp = frame.playerPos || cam.position;
    boostSm += ((frame.boosting ? 1 : 0) - boostSm) * (1 - Math.exp(-6 * dt));
    playerLight.position.copy(pp).addScaledVector(_f.tangent, aheadM).addScaledVector(_f.up, 1.2);
    playerLight.intensity = baseI * (1 + 0.3 * boostSm);

    if (!prewarmed) { prewarmed = true; seabed.prewarm(_cam, 120); }
    seabed.update(dt, _cam);
    for (let i = 1; i < parts.length; i++) parts[i].update(frame, dt, _cam, _f);
  }

  return {
    group, playerLight, sun, hemi, update, parts: { seabed, rays, particles, vents, far },
    /** optional: synchronously build the seabed around the given track position (call during loading) */
    prewarm(playerS = 0, ms = 150) {
      track.frameAt(playerS, _f);
      seabed.prewarm(_f.pos, ms);
      prewarmed = true;
    },
    setQuality(q) {
      quality = q === 0 || q === 1 || q === 2 ? q : 2;
      for (const p of parts) p.setQuality(quality);
    },
    stats() { return { seabed: seabed.stat }; },
    dispose() {
      for (const p of parts) p.dispose();
      scene.remove(group);
      sun.dispose && sun.dispose(); hemi.dispose && hemi.dispose(); playerLight.dispose && playerLight.dispose();
      shared.noiseTex.dispose();
    },
  };
}
