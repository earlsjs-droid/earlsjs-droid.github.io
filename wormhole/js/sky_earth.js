// Earth from 1500 km: real surface, a real cloud scene and single-scattered air, all in one draw.
// The maps are baked in this exact view, which puts about one texel on every pixel; moving the camera or turning the globe needs a new bake.
import * as THREE from 'three';
import { SUN_LUX } from './config.js';
import { celestial, cap } from './sky_shell.js';
import { solveAir } from './sky_air.js';

const VIEW = { D: 1.235442, pmax: 0.517052, hc: 0.0010987 };      // camera distance and cloud-top height in Earth radii; must match the bake
const PITCH = -47, BEARING = -6;                                  // direction to the Earth's centre: below the horizon, left of -Z

function dataTexture(rgb, w, h) {
  const a = new Uint16Array(w * h * 4); for (let i = 0; i < w * h; i++) { for (let k = 0; k < 3; k++) a[i * 4 + k] = THREE.DataUtils.toHalfFloat(rgb[i * 3 + k]); a[i * 4 + 3] = 15360; }
  const t = new THREE.DataTexture(a, w, h, THREE.RGBAFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}

export async function createEarth({ assets, tier, sunDir, sunColor }) {
  const big = tier.tex === '4k', [day, mask] = await Promise.all([
    assets.texture(`assets/sky/earth_${big ? '4k' : '2k'}.ktx2`, { srgb: true }), assets.texture(`assets/sky/earthmask_${big ? '2k' : '1k'}.ktx2`)]);
  const p = THREE.MathUtils.degToRad(PITCH), b = THREE.MathUtils.degToRad(BEARING), c = new THREE.Vector3(Math.cos(p) * Math.sin(b), Math.sin(p), -Math.cos(p) * Math.cos(b));
  const e2 = new THREE.Vector3(0, 0, -1).addScaledVector(c, c.z).normalize(), e1 = new THREE.Vector3().crossVectors(c, e2);
  const sunC = sunDir.dot(c), s1 = sunDir.clone().addScaledVector(c, -sunC).normalize(), A = solveAir(VIEW.D, sunC);
  const limb = Math.asin((1 + A.TOP / A.RB) / VIEW.D), f = (x) => x.toFixed(7);

  const mesh = celestial(-70, cap(c, e1, e2, limb * 1.004), {
    uniforms: {
      tDay: { value: day }, tMask: { value: mask }, tAir: { value: dataTexture(A.air, A.W, A.H) }, tRamp: { value: dataTexture(A.ramp, A.L, 4) },
      uC: { value: c }, uE1: { value: e1 }, uE2: { value: e2 }, uS: { value: sunDir }, uS1: { value: s1 }, uSun: { value: new THREE.Vector3(...sunColor.toArray()).multiplyScalar(SUN_LUX) },
    },
    fragmentShader: /* glsl */`
      in highp vec3 vDir; out vec4 o;
      uniform sampler2D tDay, tMask; uniform highp sampler2D tAir, tRamp; uniform vec3 uC, uE1, uE2, uS, uS1, uSun;
      const float D = ${f(VIEW.D)}, PMAX = ${f(VIEW.pmax)}, HC = ${f(VIEW.hc)}, RB = ${f(A.RB)}, TOP = ${f(A.TOP)}, PI = 3.14159265;
      vec2 project(vec3 d) { vec2 q = vec2(dot(d, uE1), -dot(d, uE2)) / (1.0 + dot(d, uC)); return 0.5 + 0.5 * q / PMAX; }
      vec3 ramp(float mu, float row) { return textureLod(tRamp, vec2(((mu + 0.2) / 1.2 * ${f(A.L - 1)} + 0.5) / ${f(A.L)}, (row + 0.5) / 4.0), 0.0).rgb; }
      void main() {
        vec3 d = normalize(vDir), k = cross(d, uC);
        float sinT = length(k), h = (sinT * D - 1.0) * RB, aa = max(fwidth(h), 0.05);                // h: km the sight line passes above (+) or below (-) the limb
        float bearing = acos(clamp(dot(d - uC * dot(d, uC), uS1) / max(sinT, 1e-5), -1.0, 1.0)) / PI;
        float ground = clamp(0.5 - h / aa, 0.0, 1.0), au = (bearing * ${f(A.W - 1)} + 0.5) / ${f(A.W)};
        vec3 sum = vec3(0.0); float cover = 0.0;
        if (ground < 1.0) {
          float y = ${f(A.HG)} + clamp(h / TOP, 0.0, 1.0) * ${f(A.HL - 1)}; vec3 clear = ramp(-0.2 + 1.2 * y / ${f(A.H - 1)}, 3.0);
          float top = 1.0 - smoothstep(0.75, 1.0, h / TOP);
          sum += textureLod(tAir, vec2(au, (y + 0.5) / ${f(A.H)}), 0.0).rgb * uSun * (1.0 - ground) * top; cover += (1.0 - dot(clear, vec3(0.3, 0.5, 0.2))) * (1.0 - ground);
        }
        if (ground > 0.0) {
          float b = dot(d, uC) * D, dist = b - sqrt(max(0.0, 1.0 - sinT * sinT * D * D));
          vec3 P = normalize(d * dist - uC * D); float mu = dot(P, uS), muV = max(-dot(P, d), 0.02);
          vec2 uv = project(d); vec4 tex = texture(tDay, uv), m = texture(tMask, uv);
          float cloud = tex.a * tex.a;
          // the shadow on this ground is cast by the cloud deck where the ray to the sun crosses it
          float climb = -mu + sqrt(mu * mu + 2.0 * HC + HC * HC); vec3 Q = P + uS * min(climb, 0.02) + uC * D;
          float over = texture(tDay, project(normalize(Q))).a; over *= over;
          vec3 sunG = ramp(mu, 0.0) * uSun, sunC = ramp(mu, 1.0) * uSun, sky = ramp(mu, 2.0) * uSun;
          float shade = 1.0 - 0.88 * smoothstep(0.02, 0.75, over), day = max(mu, 0.0);

          vec3 L = tex.rgb / PI * (sunG * day * shade + sky);
          vec3 H = normalize(uS - d); float ch = dot(P, H);
          if (m.r > 0.01 && mu > 0.0 && ch > 0.75) {                // sun glint off a wind-roughened sea (Cox-Munk slopes), calm in patches
            float t2 = 1.0 / (ch * ch) - 1.0, s2 = 0.011 + 0.022 * (textureLod(tDay, uv, 3.0).a + textureLod(tDay, uv.yx, 4.0).a);
            float fr = 0.02 + 0.98 * pow(1.0 - max(dot(H, -d), 0.0), 5.0);
            L += m.r * mix(sunG, sunC, 0.5) * shade * fr * exp(-t2 / s2) / (PI * s2 * 4.0 * max(muV, 0.15) * ch * ch * ch * ch);
          }
          L += m.r * sky / PI * 0.06 * (1.0 + 4.0 * pow(1.0 - muV, 4.0));
          L += m.a * m.a * vec3(1.0, 0.72, 0.42) * 0.14 * (1.0 - smoothstep(-0.12, 0.02, mu));

          // clouds: the map is measured reflectance; thicker cloud towards the sun darkens its lee side
          float lee = 1.0 - 0.45 * clamp(over - cloud, 0.0, 1.0), lift = 0.5 * cloud;
          vec3 C = vec3(0.80, 0.79, 0.77) * (0.70 + 0.32 * cloud) / PI * (sunC * smoothstep(-0.02, 0.10, mu) * max(mu, 0.03) * lee + sky * 1.1);
          float x = sqrt(clamp(-h / RB, 0.0, 1.0)) * ${f(A.HG - 1)}; vec3 clear = ramp(-0.2 + 1.2 * x / ${f(A.H - 1)}, 3.0);
          vec3 air = textureLod(tAir, vec2(au, (x + 0.5) / ${f(A.H)}), 0.0).rgb * uSun;
          cloud = min(cloud, 1.0);
          sum += (L * (1.0 - cloud) * clear + C * cloud * pow(clear, vec3(1.0 - lift)) + air * (1.0 - lift)) * ground; cover += ground;
        }
        o = vec4(sum, cover);
      }`,
  });
  // Light the Earth throws on things near the camera, measured from this image: irradiance 0.92. places.js already gets 0.35 of it from the environment map.
  return { mesh, dir: new THREE.Vector3(-0.197, -0.704, -0.682), color: new THREE.Color(0.686, 0.777, 1), intensity: 0.92 * 0.65 };
}
