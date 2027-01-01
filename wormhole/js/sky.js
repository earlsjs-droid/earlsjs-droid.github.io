// Everything at infinite distance: planet, stars, Milky Way and the sun's disc, on shells centred on the camera.
// Colours are scene-linear radiance under SUN_LUX. Nothing here writes depth, so the pipeline still sees "sky".
import * as THREE from 'three';
import { PLACES } from './config.js';
import { celestial, patch } from './sky_shell.js';
import { createSaturn } from './sky_saturn.js';
import { createEarth } from './sky_earth.js';
import { createJupiter } from './sky_jupiter.js';
import { createStars } from './sky_stars.js';

const SUN_RADIANCE = 520, SUN_RADIUS = THREE.MathUtils.degToRad(0.25), AHEAD = new THREE.Vector3(0, 0, -1);

// Drawn straight ahead and turned to where the sun is, because the sun may move.
const createSun = () => celestial(-80, patch(AHEAD, new THREE.Vector3(0, 1, 0), SUN_RADIUS * 3, SUN_RADIUS * 3), {
  uniforms: { uColor: { value: new THREE.Color() } },
  fragmentShader: /* glsl */`
    in highp vec3 vDir; out vec4 o; uniform vec3 uColor;
    void main() {
      float r = length(normalize(vDir).xy) / ${SUN_RADIUS.toFixed(7)}, a = clamp(0.5 + (1.0 - r) / fwidth(r), 0.0, 1.0);
      o = vec4(uColor * (1.0 - vec3(0.45, 0.58, 0.72) * (1.0 - sqrt(max(0.0, 1.0 - r * r)))) * a, a);      // darker and redder towards its edge
    }`,
});

// update(dt, t, camPos, progress): progress is how far along the section the camera is, 0..1. A sky whose light changes on the way
// moves ctx.sunDir (shared with the place) and sets sunLevel, sunColor, planetDir, planetColor and planetIntensity on the returned object.
export async function createSky(id, ctx) {
  const group = new THREE.Group(), make = { A: createSaturn, B: createEarth, C: createJupiter }[id];
  const [stars, planet] = await Promise.all([createStars(id, ctx), make(ctx)]), sun = createSun(), shine = PLACES[id].shine;
  group.add(...stars, sun, planet.mesh);
  return {
    group, planetDir: shine ? new THREE.Vector3(...shine.dir).normalize() : planet.dir, planetColor: shine ? new THREE.Color(...shine.color) : planet.color, planetIntensity: shine?.intensity ?? planet.intensity,
    sunColor: ctx.sunColor.clone(), sunLevel: 1,
    update(dt, t, camPos, progress) {
      planet.update?.(this, dt, t, progress);
      sun.quaternion.setFromUnitVectors(AHEAD, ctx.sunDir); sun.material.uniforms.uColor.value.copy(this.sunColor).multiplyScalar(SUN_RADIANCE * Math.max(0.25, this.sunLevel));
    },
  };
}
