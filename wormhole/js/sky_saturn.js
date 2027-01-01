// Saturn and its rings, ray traced in one quad: an oblate globe, one plane, and the shadows each throws on the other.
// Ring opacity is the optical depth Cassini measured through them, so thin places let sunlight and stars through.
import * as THREE from 'three';
import { SUN_LUX } from './config.js';
import { celestial, patch } from './sky_shell.js';

const DIR = [0.3206, 0.1736, -0.9312], DIST = 6.0;      // distance to the centre in equatorial radii
const POLE = [-0.3322, 0.9183, 0.2156], OBLATE = 0.902;      // the camera stands 8.5 degrees above the ring plane, the sun 15
const RING_PHASE = 0.62;                                      // ice grains throw less light sideways than straight back
const RS = 60268, R0 = 74000 / RS, R1 = 140600 / RS, TEXELS = 2048;

export async function createSaturn({ assets, tier, sunDir, sunColor }) {
  const [globe, buf] = await Promise.all([assets.texture(`assets/sky/saturn_${tier.tex === '4k' ? '2k' : '1k'}.ktx2`, { srgb: true, repeat: true }), assets.buffer('assets/sky/rings.bin')]);
  const ring = new THREE.DataTexture(new Uint8Array(buf), TEXELS, 1); ring.magFilter = THREE.LinearFilter; ring.minFilter = THREE.LinearMipmapLinearFilter; ring.generateMipmaps = true; ring.needsUpdate = true;
  const dir = new THREE.Vector3(...DIR).normalize(), pole = new THREE.Vector3(...POLE).normalize(), along = new THREE.Vector3().crossVectors(pole, dir).normalize();
  const tilt = Math.abs(pole.dot(dir)), half = Math.asin(R1 / DIST) * 1.02, f = (x) => x.toFixed(6);

  const mesh = celestial(-70, patch(dir, along, half, Math.max(Math.asin(1 / DIST) * 1.06, Math.atan(R1 * tilt / (DIST - R1)) * 1.02)), {
    uniforms: { tGlobe: { value: globe }, tRing: { value: ring }, uC: { value: dir.clone().multiplyScalar(DIST) }, uN: { value: pole }, uX: { value: along }, uS: { value: sunDir }, uSun: { value: new THREE.Vector3(...sunColor.toArray()).multiplyScalar(SUN_LUX / Math.PI) } },
    fragmentShader: /* glsl */`
      in highp vec3 vDir; out vec4 o; uniform sampler2D tGlobe, tRing; uniform vec3 uC, uN, uX, uS, uSun;
      const float Q = ${f(1 / OBLATE)}, R0 = ${f(R0)}, R1 = ${f(R1)}, AEND = ${f(136775 / RS)}, PI = 3.14159265;
      vec3 squash(vec3 v) { return v + uN * dot(v, uN) * (Q - 1.0); }                          // space in which the globe is a unit sphere
      float depth(float a) { return -1.2 * log(max(1.0 - a * a, 0.0015)); }                    // stored opacity -> normal optical depth
      // Seen nearly edge-on, one pixel spans thousands of km of ring: the ends of the profile are faded by that same footprint
      vec4 rings(float r) {
        float w = max(fwidth(r), 1e-5), end = mix(R1, AEND, clamp(w * 20.0, 0.0, 1.0));
        vec4 t = texture(tRing, vec2((r - R0) / (R1 - R0), 0.5), 0.5); t.a = r < 3.0 ? t.a * clamp(0.5 + (end - r) / w, 0.0, 1.0) * clamp(0.5 + (r - R0) / w, 0.0, 1.0) : 0.0; return t;
      }
      void main() {
        vec3 d = normalize(vDir); float muS = dot(uN, uS), muV = dot(uN, d);

        // globe
        vec3 oc = -squash(uC), e = squash(d); float ee = dot(e, e), miss = length(cross(oc, e)) / sqrt(ee) - 1.0, aa = max(fwidth(miss) * 1.4, 1e-5);
        float globe = clamp(0.5 - miss / aa, 0.0, 1.0), tG = (-dot(oc, e) - sqrt(max(0.0, ee * (1.0 - (miss + 1.0) * (miss + 1.0))))) / ee;
        vec3 P = d * tG - uC, n = normalize(squash(squash(P))), body = vec3(0.0);
        // sunlight through the rings onto the globe: where the ray to the sun crosses the ring plane
        float up = -dot(P, uN) / muS; vec4 over = rings(length(P + uS * up));
        vec2 uv = vec2(atan(dot(cross(uN, uX), P), dot(uX, P)) * 0.15915494, acos(clamp(dot(squash(P), uN), -1.0, 1.0)) / PI);
        vec3 tint = textureGrad(tGlobe, uv, vec2(dFdx(uv.y)), vec2(dFdy(uv.y))).rgb;
        if (globe > 0.0) {
          float mu0 = dot(n, uS), mu = max(-dot(n, d), 0.04), lit = smoothstep(-0.02, 0.06, mu0) * max(mu0, 0.0);
          float through = up > 0.0 ? exp(-depth(over.a) / abs(muS)) : 1.0;
          vec3 kd = vec3(0.90, 0.86, 0.80), law = pow(vec3(max(lit, 1e-4)), kd) * pow(vec3(mu), kd - 1.0) * mu / (mu + vec3(0.07, 0.10, 0.14));     // Minnaert with a hazy limb
          body = pow(tint, vec3(1.25)) * vec3(0.74, 0.69, 0.60) * (law * (0.035 + 0.965 * through) + 0.010 * smoothstep(-0.2, 0.5, dot(n, uN) * sign(muS))) * uSun;
        }

        // rings
        float tR = dot(uC, uN) / muV; vec3 H = d * tR - uC; float r = length(H); vec4 tex = rings(r); float tau = depth(tex.a), m = abs(muV), m0 = abs(muS);
        float a = tR > 0.0 ? 1.0 - exp(-tau / m) : 0.0; vec3 icy = vec3(0.0);
        if (a > 0.0) {
          vec3 s = squash(H), l = squash(uS); float sl = dot(s, l), pass = length(cross(s, l)) / length(l) - 1.0;
          float sun = sl < 0.0 ? smoothstep(-1.0, 1.0, pass / max(fwidth(pass), 0.004)) : 1.0;
          float facing = muV * muS < 0.0 ? m0 / (m0 + m) * (1.0 - exp(-tau * (1.0 / m + 1.0 / m0)))
                                         : m0 * (abs(m - m0) < 2e-3 ? tau / (m * m0) * exp(-tau / m) : (exp(-tau / m) - exp(-tau / m0)) / (m - m0)) * 0.8;   // seen from the dark side: light that leaked through
          icy = tex.rgb * tex.rgb * (facing * sun + 0.004 * a) * uSun * ${f(RING_PHASE)};
        }
        float front = tR < tG || globe <= 0.0 ? 1.0 : 0.0;
        vec3 back = body * globe; float cover = globe;
        if (front > 0.5) { o = vec4(icy + back * (1.0 - a), a + cover * (1.0 - a)); }
        else { o = vec4(back + icy * (1.0 - cover), cover + a * (1.0 - cover)); }
      }`,
  });
  // Measured from this image, as in sky_earth.js
  return { mesh, dir: new THREE.Vector3(0.418, 0.206, -0.885), color: new THREE.Color(1, 0.756, 0.491), intensity: 0.074 * 0.65 };
}
