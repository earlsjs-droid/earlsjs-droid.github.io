// A place = camera-centred sky, rocks, gates, set pieces and dust, with sunlight and shadows, in that place's own coordinates.
import * as THREE from 'three';
import { PLACES, SUN_LUX } from './config.js';
import { MOON, MOUTHS, LENGTH, along } from './track.js';
import { createSky } from './sky.js';
import { createRocks } from './rocks.js';
import { createGates } from './gates.js';
import { createMoon } from './moon.js';
import { createDust } from './dust.js';

const smooth = THREE.MathUtils.smoothstep;

// One sun shadow map serves all three places, because only the one the camera is in gets drawn.
let sunMap = null;
function sharedMap(size) {
  if (sunMap) return sunMap;
  const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType); depthTexture.compareFunction = THREE.LessEqualCompare; depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
  return (sunMap = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, depthTexture, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }));
}

export async function createPlace(id, ctx) {
  const def = PLACES[id], scene = new THREE.Scene(), sunDir = new THREE.Vector3(...def.sunDir).normalize();     // sky may move sunDir as the section goes by
  const c = { ...ctx, sunDir, sunColor: new THREE.Color(...def.sunColor) };
  const [sky, rocks, gates, moon, dust] = await Promise.all([createSky(id, c), createRocks(id, c), createGates(id, c), id === MOON.place ? createMoon(c) : null, createDust(id, c)]);
  const pieces = [rocks, gates, moon, dust].filter(Boolean);
  scene.add(sky.group, ...pieces.map((p) => p.group));

  const sun = new THREE.DirectionalLight(sky.sunColor, SUN_LUX); sun.castShadow = true;
  const S = 420, cam = sun.shadow.camera; cam.left = cam.bottom = -S; cam.right = cam.top = S; cam.near = 1; cam.far = 3200;
  sun.shadow.mapSize.setScalar(ctx.tier.shadow); sun.shadow.normalBias = 1.2; sun.shadow.bias = -0.0006; cam.updateProjectionMatrix(); sun.shadow.map = sharedMap(ctx.tier.shadow);
  const shine = new THREE.DirectionalLight(sky.planetColor, sky.planetIntensity); shine.position.copy(sky.planetDir);   // light bounced off the planet
  const dark = new THREE.AmbientLight(0x8fa4c4, 0.05);
  const head = new THREE.SpotLight(0xfff1dc, 0, 900, 0.66, 1, 2);                                                   // the ship's headlights, as they fall on the scenery
  scene.add(sun, sun.target, shine, dark, head, head.target);

  const f = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), tx = (2 * S) / ctx.tier.shadow;
  function aimShadow(pos, fwd) {             // texel-snapped so shadows do not crawl
    R.crossVectors(up, sunDir).normalize(); U.crossVectors(sunDir, R);
    f.copy(pos); if (fwd) f.addScaledVector(fwd, S * 0.75);
    const a = Math.round(f.dot(R) / tx) * tx, b = Math.round(f.dot(U) / tx) * tx, d = f.dot(sunDir);
    sun.target.position.set(0, 0, 0).addScaledVector(R, a).addScaledVector(U, b).addScaledVector(sunDir, d);
    sun.position.copy(sun.target.position).addScaledVector(sunDir, 1600);
  }
  // The few rocks whose shadow could reach p, looked up again when p or the sun has moved on.
  const was = new THREE.Vector3(Infinity, 0, 0), from = new THREE.Vector3(); let casting = [];
  function shaders(p) {
    if (was.distanceToSquared(p) < 900 && from.distanceToSquared(sunDir) < 1e-6) return casting;
    was.copy(p); from.copy(sunDir); casting = rocks.colliders.filter((k) => {
      const x = k.x - p.x, y = k.y - p.y, z = k.z - p.z, ahead = x * sunDir.x + y * sunDir.y + z * sunDir.z, reach = k.r * 1.05 + 32; return ahead > -30 && ahead < 2500 && x * x + y * y + z * z - ahead * ahead < reach * reach;
    }); return casting;
  }
  let hint = -1; const here = new THREE.Vector3(Infinity, 0, 0);
  const o = new THREE.Vector3(), place = {
    id, def, scene, sky, rocks, gates, moon, dust, sunDir, sunColor: sky.sunColor, sun, head,
    progress: 0, sunLevel: 1,                // how far along the section, 0..1, and how much of the sun is out
    colliders: pieces.flatMap((p) => p.colliders ?? []),
    light(dt, t, pos, progress) {
      place.progress = progress; sky.group.position.copy(pos); sky.update(dt, t, pos, progress);
      place.sunLevel = sky.sunLevel ?? 1; sun.intensity = SUN_LUX * place.sunLevel; sun.color.copy(sky.sunColor);
      shine.position.copy(sky.planetDir); shine.color.copy(sky.planetColor); shine.intensity = sky.planetIntensity;
    },
    prepareCapture(mouth, look) {
      o.set(...MOUTHS[id][mouth]); place.light(0, 0, o, mouth === 'in' ? 0 : 1); aimShadow(o, look); head.intensity = 0;
      for (const p of pieces) p.update?.(0, 0, o, null, place);
      scene.updateMatrixWorld();
    },
    update(dt, t, camera, fwd) {
      if (!(here.distanceTo(camera.position) < 200)) hint = -1;                          // just arrived: look along the whole route
      const at = along(id, camera.position.toArray(), hint); hint = at.off < 900 ? at.s : -1; here.copy(camera.position);
      place.light(dt, t, camera.position, at.s / LENGTH[id]);
      for (const p of pieces) p.update?.(dt, t, camera.position, camera, place);
      aimShadow(camera.position, fwd);
    },
    // 1 = full sun at p, 0 = inside something's shadow (soft edge)
    sunVisible(p) {
      let v = place.sunLevel * (moon?.sunVisible?.(p) ?? 1) * (gates.sunVisible?.(p) ?? 1);
      for (const k of shaders(p)) {
        const x = k.x - p.x, y = k.y - p.y, z = k.z - p.z, ahead = x * sunDir.x + y * sunDir.y + z * sunDir.z; if (ahead <= 0) continue;
        const d = Math.sqrt(Math.max(0, x * x + y * y + z * z - ahead * ahead)); if (d < k.r * 1.05) v = Math.min(v, smooth(d, k.r * 0.8, k.r * 1.05) * place.sunLevel);
      }
      return v;
    },
    // How enclosed p is (0 = open space, 1 = deep in the tunnel), and the light lamps throw on something at p.
    enclosed: (p) => moon?.enclosed?.(p) ?? 0,
    lampLight(p, out) { out.color.setRGB(0, 0, 0); out.dir.set(0, 1, 0); for (const k of [moon, gates]) k?.lampLight?.(p, out); return out; },
  };
  return place;
}
