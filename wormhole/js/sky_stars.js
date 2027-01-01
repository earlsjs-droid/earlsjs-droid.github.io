// Real stars (NASA SVS Deep Star Maps 2020) as points, over the map's diffuse Milky Way. Both are held far below
// what the eye sees: the camera is exposed for sunlit surfaces.
import * as THREE from 'three';
import { SKY_RADIUS } from './config.js';
import { celestial } from './sky_shell.js';

// Peak radiance of the band and of a magnitude 0 star, and how much of their colour is kept. In C there is no sunlit surface to
// expose for, so the camera has opened up: three times as many stars, a sharper Milky Way, and their real colours.
const LOOK = { A: { band: [0.05, 0.05, 0.05], star: 1.3, slope: 0.32, tint: 0.5, hue: 0.7, deep: 1 }, B: { band: [0.05, 0.05, 0.05], star: 1.3, slope: 0.32, tint: 0.5, hue: 0.7, deep: 1 }, C: { band: [0.046, 0.049, 0.060], star: 8.5, slope: 0.27, tint: 0.85, hue: 1, deep: 1.7, rich: true } };
// Where the galaxy's centre and north pole lie in each place's own axes
const FRAME = { A: { centre: [0.62, 0.42, -0.66], pole: [-0.62, 0.75, 0.1] }, B: { centre: [-0.45, 0.55, -0.70], pole: [0.75, 0.62, 0.2] }, C: { centre: [0.45, 0.35, -0.82], pole: [-0.55, 0.83, 0.05] } };

const j2000 = (ra, dec) => { ra *= Math.PI / 180; dec *= Math.PI / 180; return new THREE.Vector3(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)); };
const basis = (a, b) => { const x = a.clone().normalize(), z = new THREE.Vector3().crossVectors(x, b).normalize(); return new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z); };

export async function createStars(id, { assets }) {
  const F = FRAME[id], toPlace = basis(new THREE.Vector3(...F.centre), new THREE.Vector3(...F.pole)).multiply(basis(j2000(266.405, -28.936), j2000(192.859, 27.128)).transpose());
  const look = LOOK[id], [buf, more, map] = await Promise.all([assets.buffer('assets/sky/stars.bin'), look.rich ? assets.buffer('assets/sky/stars_faint.bin') : null,
    assets.texture(`assets/sky/milkyway${look.rich ? '_2k' : ''}.ktx2`, { srgb: true, repeat: true, mips: false })]);
  const rot = new THREE.Matrix3().setFromMatrix4(toPlace), inv = rot.clone().transpose();

  const band = celestial(-100, new THREE.IcosahedronGeometry(SKY_RADIUS, 2), {
    uniforms: { tMap: { value: map }, uInv: { value: inv } },
    fragmentShader: /* glsl */`
      in highp vec3 vDir; out vec4 o; uniform sampler2D tMap; uniform mat3 uInv;
      void main() {
        vec3 d = normalize(uInv * vDir);
        vec3 c = textureLod(tMap, vec2(0.5 - atan(d.y, d.x) * 0.15915494, 0.5 - asin(clamp(d.z, -1.0, 1.0)) * 0.31830989), 0.0).rgb;
        float l = dot(c, vec3(0.3, 0.5, 0.2)); o = vec4(mix(vec3(l), c, ${look.tint.toFixed(2)}) * smoothstep(0.0, 0.10, l) * vec3(${look.band}), 0.0);
      }`,
  });

  // 10 bytes a star: unit vector, colour, brightness step. The two lists count magnitudes from different zeros.
  const files = [[buf, -2], [more, 0]].filter(([b]) => b), n = files.reduce((k, [b]) => k + b.byteLength / 10, 0), pos = new Float32Array(n * 3), col = new Float32Array(n * 3), p = new THREE.Vector3();
  let i = 0;
  for (const [b, zero] of files) for (let at = 0, v = new DataView(b); at < b.byteLength; at += 10, i++) {
    p.set(v.getInt16(at, true), v.getInt16(at + 2, true), v.getInt16(at + 4, true)).normalize().applyMatrix3(rot).multiplyScalar(SKY_RADIUS).toArray(pos, i * 3);
    const f = look.star * 10 ** (-look.slope * (v.getUint8(at + 9) / 28 + zero));      // flatter than the true 0.4, so faint stars survive 8 bits
    for (let k = 0; k < 3; k++) col[i * 3 + k] = f * (1 - look.hue + look.hue * (v.getUint8(at + 6 + k) / 255) ** look.deep);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  const px = { value: 2.4 }, gain = { value: 1 }, view = new THREE.Vector4();
  const points = celestial(-90, g, {
    uniforms: { uPx: px, uGain: gain },
    vertexShader: 'in vec3 aColor; out vec3 vColor; uniform float uPx;\nvoid main() { vColor = aColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uPx; }',
    fragmentShader: 'in vec3 vColor; out vec4 o; uniform float uGain;\nvoid main() { vec2 q = gl_PointCoord * 2.0 - 1.0; o = vec4(vColor * uGain * max(0.0, exp(-4.2 * dot(q, q)) - 0.015), 0.0); }',
  }, THREE.Points);
  // same angular size at every resolution, never under three pixels (then dimmer instead)
  points.onBeforeRender = (r) => { r.getCurrentViewport(view); const want = view.w * 0.0036; px.value = Math.max(3, want); gain.value = Math.min(1, (want / px.value) ** 1.2); };
  return [band, points];
}
