// Jupiter from inside its own shadow: cloud bands by starlight, aurora, lightning, the burning edge of its air, and the thin dusty ring.
// On the way through the section the sun climbs out from behind the edge; everything follows from how far along the camera is.
import * as THREE from 'three';
import { SUN_LUX } from './config.js';
import { celestial, cap } from './sky_shell.js';

// Must match the bake (build/jupiter/jupiter.py): the map is drawn in this exact view, one texel to a pixel.
const RADIUS = 30.5, AZ = -31, EL = -11, TILT = 28, LAT = 0.8, FLAT = 0.935;
const KM = 71492, RING = [1.72, 1.806];                        // equatorial radius; the main ring's edges in radii
const rad = THREE.MathUtils.degToRad, smooth = THREE.MathUtils.smoothstep, f = (x) => x.toFixed(6);
const D = 1 / Math.sin(rad(RADIUS)), PMAX = Math.tan(rad(RADIUS + 0.4) / 2);

const SUNRISE = 1.3;                                           // degrees between the equator and where the sun comes up
// Degrees the sun's centre stands clear of the edge
const climb = (p) => -8 + 6 * smooth(p, 0, 0.58) + 6 * smooth(p, 0.5, 0.8) + 9 * smooth(p, 0.7, 1);
// Sunlight that has grazed the air, by the sun's height in degrees. Real air would hand over within a fifth of a degree.
const DAWN = [[-0.25, [1, 0.13, 0.02], 0], [0.15, [1, 0.22, 0.05], 0.16], [0.7, [1, 0.42, 0.15], 0.42], [1.5, [1, 0.64, 0.34], 0.72], [3, [1, 0.82, 0.60], 0.94], [5.5, [1, 0.91, 0.77], 1]];

const NOISE = /* glsl */`
  float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
  float noise(vec3 p) {
    vec3 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u);
    return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), u.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), u.x), u.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), u.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), u.x), u.y), u.z);
  }`;

const STORMS = [[0.10, 0.37], [-0.24, 0.16], [0.43, 0.13], [0.22, -0.26], [-0.10, -0.44], [0.62, -0.24]];      // where thunderstorms stand on the disc: across, up
const roll = (a, b) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };

export async function createJupiter({ assets, sunDir, sunColor }) {
  const map = await assets.texture('assets/sky/jupiter_night.ktx2', { srgb: true });
  const el = rad(EL), az = rad(AZ), c = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
  const right = new THREE.Vector3().crossVectors(c, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3().crossVectors(right, c);
  const turned = (deg) => right.clone().multiplyScalar(Math.cos(rad(deg))).addScaledVector(up, Math.sin(rad(deg)));
  const e1 = turned(TILT), e2 = new THREE.Vector3().crossVectors(e1, c), pole = e2.clone().multiplyScalar(Math.cos(rad(LAT))).addScaledVector(c, -Math.sin(rad(LAT)));
  const squash = (v) => v.clone().addScaledVector(pole, v.dot(pole) * (1 / FLAT - 1)), eye = squash(c).multiplyScalar(-D);
  const onGlobe = (x, y) => new THREE.Vector3().addScaledVector(e1, x).addScaledVector(e2, y).addScaledVector(c, -Math.sqrt(1 - x * x - y * y));
  const magnetic = onGlobe(0.42, 0.60), m1 = new THREE.Vector3().crossVectors(magnetic, c).normalize(), m2 = new THREE.Vector3().crossVectors(magnetic, m1);
  const flashes = Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 1, 0)), wide = [0.01, 0.01, 0.01, 0.01];

  const globe = celestial(-70, cap(c, e1, e2, rad(RADIUS + 1.1), 6, 96), {
    uniforms: {
      tMap: { value: map }, uC: { value: c }, uE1: { value: e1 }, uE2: { value: e2 }, uN: { value: pole }, uEye: { value: eye }, uS: { value: sunDir }, uT: { value: 0 },
      uArc: { value: new THREE.Vector3() }, uDay: { value: 0 }, uM: { value: magnetic }, uM1: { value: m1 }, uM2: { value: m2 }, uPolar: { value: c.clone().multiplyScalar(D).add(magnetic).normalize() }, uFlash: { value: flashes }, uWide: { value: wide },
    },
    fragmentShader: /* glsl */`
      in highp vec3 vDir; out vec4 o; uniform sampler2D tMap; uniform vec3 uC, uE1, uE2, uN, uEye, uS, uArc, uM, uM1, uM2, uPolar; uniform float uT, uDay; uniform vec4 uFlash[4]; uniform float uWide[4];
      const float KM = ${f(KM)}, PMAX = ${f(PMAX)}, SUN = ${f(SUN_LUX / Math.PI)};
      ${NOISE}
      vec3 squash(vec3 v) { return v + uN * dot(v, uN) * ${f(1 / FLAT - 1)}; }                  // space in which the globe is a unit sphere

      // Auroral oval at a point a (radii) above the clouds: a ragged curtain that comes and goes along its length, torn arcs and a dim glow inside it,
      // and the spot with a tail where Io's field line comes down
      vec3 aurora(vec3 P, float a) {
        float ang = acos(clamp(dot(normalize(P), uM), -1.0, 1.0)); if (ang > 0.34) return vec3(0.0);
        float az = atan(dot(P, uM1), dot(P, uM2)); vec2 w = vec2(cos(az), sin(az));
        float slow = noise(vec3(w * 1.5, uT * 0.05)), mid = noise(vec3(w * 6.0, uT * 0.10 + 7.0)), fold = noise(vec3(w * 21.0, uT * 0.16 + 23.0));
        float x = ang - (0.200 + 0.050 * (slow - 0.5) + 0.016 * (mid - 0.5) + 0.004 * (fold - 0.5));
        float strong = smoothstep(0.34, 0.80, 0.6 * noise(vec3(w * 1.3, uT * 0.03 + 11.0)) + 0.5 * mid), rays = 0.35 + 1.3 * noise(vec3(w * 90.0, uT * 0.6)) * (0.3 + fold);
        float sum = (exp(-x * x / (x > 0.0 ? 0.000007 : 0.00003)) + 0.22 * exp(-abs(x + 0.004) / 0.013)) * rays * (0.13 + 2.4 * strong * strong);
        float y = x + 0.046 + 0.05 * (noise(vec3(w * 2.2, uT * 0.07 + 31.0)) - 0.5); sum += exp(-abs(y) / 0.005) * 0.5 * smoothstep(0.5, 0.8, noise(vec3(w * 3.1, uT * 0.09 + 5.0))) * (0.4 + fold);
        sum += 0.05 * (1.0 - smoothstep(-0.06, 0.0, x)) * smoothstep(0.3, 0.8, noise(P * 15.0 + uT * 0.04));
        float away = mod(az - 0.9 - uT * 0.004, 6.2831853); sum += exp(-pow((ang - 0.258) / 0.003, 2.0)) * exp(-away / 0.11) * 0.7;
        float high = a / 0.012; return sum * mix(vec3(0.74, 0.58, 1.0), vec3(1.0, 0.50, 0.76), clamp(high * 1.6, 0.0, 1.0)) * exp(-high * 1.2);
      }

      void main() {
        vec3 d = normalize(vDir), e = squash(d); float ee = dot(e, e), b = dot(uEye, e);
        vec3 low = uEye - e * (b / ee);                                                          // where the sight line passes lowest
        float h = (length(low) - 1.0) * KM, fw = max(fwidth(h), 1.0), ground = clamp(0.5 - h / fw, 0.0, 1.0), gone = ground;
        float gamma = degrees(acos(clamp(dot(d, uS), -1.0, 1.0))); vec3 sum = vec3(0.0);

        // The edge: haze lit from behind. Low air only passes red, thinner air above it more and more; the whole stack is a few hundred km, a few pixels.
        if (h > -700.0 - fw) {
          vec3 around = normalize(low); float lump = noise(around * 17.0) + 0.7 * noise(around * 60.0) + 0.5 * noise(around * 210.0) - 1.1;
          float arc = uArc.x * exp(-gamma / 16.0) + uArc.y * exp(-gamma / 6.5) + uArc.z * exp(-gamma * gamma / 2.2), risen = smoothstep(0.0, 0.10, dot(around, uS)), slant = (0.8 + 2.4 * smoothstep(4.0, 45.0, gamma)) * (1.0 - 0.85 * risen);
          vec3 glow = vec3(0.0); float veil = 0.0;
          for (int i = 0; i < 6; i++) {
            float y = h + ((float(i) + 0.5) / 6.0 - 0.5) * fw * 1.25, z = max(y, 0.0) - 90.0 * lump;
            vec3 clear = exp(-slant * exp(-(z - vec3(28.0, 92.0, 150.0)) / 46.0));
            glow += (clear * exp(-z / 92.0) + vec3(0.9, 0.8, 0.75) * 0.05 * exp(-pow((z - 330.0) / 40.0, 2.0))) * (y < 0.0 ? 0.55 * exp(y / 170.0) : 1.0);
            veil += y > 0.0 ? 1.0 - exp(-exp(-(z - 95.0) / 46.0)) : 1.0;
          }
          sum += glow / 6.0 * arc * (1.0 + 0.8 * lump) * vec3(1.0, 0.77, 0.50); gone = max(ground, veil / 6.0);
        }

        vec3 glows = vec3(0.0);
        float grain = hash(vec3(gl_FragCoord.xy, 3.7));
        if (dot(d, uPolar) > 0.9744) for (int i = 0; i < 7; i++) {
          float a = 0.0020 * (float(i) + grain), R = 1.0 + a, q = b * b - ee * (dot(uEye, uEye) - R * R);
          if (q > 0.0) glows += aurora(uEye + e * ((-b - sqrt(q)) / ee), a) / (0.30 + sqrt(q) * 1.1);
        }
        sum += glows * 0.021 * (0.3 + 0.7 * ground);

        if (ground > 0.0) {
          float q = sqrt(max(b * b - ee * (dot(uEye, uEye) - 1.0), 0.0)); vec3 P = uEye + e * ((-b - q) / ee), n = normalize(squash(P));
          float mu = dot(n, uS), mv = max(-dot(n, d), 0.0);
          vec3 tint = texture(tMap, 0.5 + 0.5 * vec2(dot(d, uE1), -dot(d, uE2)) / ((1.0 + dot(d, uC)) * PMAX)).rgb; float grey = dot(tint, vec3(0.3, 0.5, 0.2));
          vec3 L = mix(vec3(grey), tint, 0.45) * (0.25 + grey) * vec3(0.0072, 0.0075, 0.0092) * (0.2 + 0.8 * sqrt(mv));         // starlight
          L += tint * vec3(1.0, 0.30, 0.09) * 0.055 * uArc.y * exp(min(mu, 0.0) / 0.030) * exp(-gamma / 14.0);    // dusk reaching round the edge
          L += pow(tint, vec3(1.25)) * SUN * uDay * max(mu, 0.0) * exp(-vec3(0.012, 0.028, 0.062) / (max(mu, 0.0) + 0.035));

          for (int i = 0; i < 4; i++) if (uFlash[i].w > 0.0) {                                    // lightning below the cloud tops: thick cloud keeps its light in
            vec3 v = P - uFlash[i].xyz; float far = length(v) / uWide[i];
            if (far < 7.0) { float lumps = noise(P * 170.0) * 0.65 + noise(P * 420.0) * 0.35;
              L += uFlash[i].w * mix(vec3(0.40, 0.56, 1.0), vec3(0.80, 0.88, 1.0), exp(-far * far * 1.5)) * (exp(-far * far) * mix(0.30, 1.7, smoothstep(0.2, 0.8, lumps)) + 0.085 * exp(-far * 0.85) * (0.3 + grey * grey * 1.4)); }
          }
          sum += L * ground;
        }
        o = vec4(sum, gone);
      }`,
  });

  // The ring, seen from just above its plane: thinner than a pixel over most of its length, so each pixel gets the share of ring it holds.
  const strips = [], across = new THREE.Vector3().addScaledVector(c, 1).addScaledVector(pole, -c.dot(pole)).normalize(), index = [];
  for (const side of [-1, 1]) for (let i = 0; i <= 24; i++) {
    const a = side * rad(28 + 48 * i / 24), base = across.clone().multiplyScalar(Math.cos(a)).addScaledVector(e1, Math.sin(a)), n = strips.length / 3;
    for (const t of [6, -9]) strips.push(...base.clone().multiplyScalar(Math.cos(rad(t))).addScaledVector(pole, Math.sin(rad(t))).multiplyScalar(9000));
    if (i) index.push(n - 2, n - 1, n, n, n - 1, n + 1);
  }
  const strip = new THREE.BufferGeometry(); strip.setAttribute('position', new THREE.Float32BufferAttribute(strips, 3)); strip.setIndex(index);
  const io = across.clone().multiplyScalar(Math.cos(rad(51))).addScaledVector(e1, Math.sin(rad(51))).addScaledVector(pole, Math.sin(rad(0.9))).normalize();
  const ring = celestial(-72, strip, {
    uniforms: { uC: { value: c.clone().multiplyScalar(D) }, uN: { value: pole }, uS: { value: sunDir }, uIo: { value: io } },
    fragmentShader: /* glsl */`
      in highp vec3 vDir; out vec4 o; uniform vec3 uC, uN, uS, uIo;
      void main() {
        vec3 d = normalize(vDir); float m = dot(d, uN), gamma = degrees(acos(clamp(dot(d, uS), -1.0, 1.0)));
        float ahead = 0.05 + 1.5 * exp(-gamma / 7.0) + 0.6 * exp(-gamma / 17.0), sum = 0.0;      // fine dust throws light forward
        float far = dot(uC, uN) / min(m, -1e-4); vec3 H = d * far - uC; float r = length(H), w = max(fwidth(r), 1e-4);
        if (m < -1e-4 && (dot(H, uS) > 0.0 || length(cross(H, uS)) > 1.0))
          sum = (clamp(r + 0.5 * w, ${f(RING[0])}, ${f(RING[1])}) - clamp(r - 0.5 * w, ${f(RING[0])}, ${f(RING[1])})) / w * min(0.0011 / -m, 0.3) * (0.7 + 0.5 * smoothstep(${f(RING[0])}, ${f(RING[1])}, r)) * smoothstep(0.5, 1.5, far);
        float off = degrees(asin(m)) + 0.4; sum += (0.0011 * exp(-off * off) + 0.0005 * exp(-off * off / 4.5)) * (1.0 - smoothstep(0.66, 0.87, length(cross(d, uC)) / ${f(D)}));      // finer dust in a thicker cloud, out to the ring
        vec3 p = (d - uIo) / ${f(rad(0.30))}; float q = length(p), moon = clamp(0.5 + (1.0 - q) / max(fwidth(q), 1e-4), 0.0, 1.0);      // Io: a dark ball with a thread of sun on one side
        vec3 n = p - uIo * sqrt(max(0.0, 1.0 - q * q));
        o = vec4(mix(vec3(1.0, 0.80, 0.62) * sum * ahead, vec3(1.0, 0.86, 0.58) * ${f(0.55 * SUN_LUX / Math.PI)} * max(dot(n, uS), 0.0) + 0.0006, moon), moon);
      }`,
  });

  const mesh = new THREE.Group(); mesh.add(ring, globe);
  const outward = turned(TILT + SUNRISE), edge = c.clone().multiplyScalar(Math.cos(rad(RADIUS))).addScaledVector(outward, Math.sin(rad(RADIUS)));
  const dir = edge.clone().addScaledVector(up, 0.20).addScaledVector(right, -0.20).normalize();     // the middle of the lit arc as a whole, which reaches up over the top of the disc
  const dark = new THREE.Color(1, 0.30, 0.10), late = new THREE.Color(1, 0.62, 0.36), ember = new THREE.Color(), full = sunColor.clone(), tone = new THREE.Color(), next = new THREE.Color();

  // Thunderstorms: each has its own rhythm of short salvos, two to five strokes close together, then quiet.
  function lightning(t) {
    flashes.forEach((v) => { v.w = 0; }); if (t <= 0) return;
    let used = 0;
    STORMS.forEach(([x, y], s) => {
      const beat = 3.1 + 1.3 * s % 2.7, turn = Math.floor(t / beat + s * 0.37), into = (t / beat + s * 0.37 - turn) * beat; if (roll(turn, s) > 0.62) return;
      const strokes = 2 + Math.floor(roll(turn, s + 9) * 4); let at = 0.2 + roll(turn, s + 17) * 1.2;
      for (let k = 0; k < strokes && used < flashes.length; k++) {
        const age = into - at; at += 0.07 + 0.34 * roll(turn * 7 + k, s + 31); if (age < 0 || age > 0.5) continue;
        const spread = 0.022, a = x + (roll(turn * 5 + k, s + 3) - 0.5) * spread * 2, b = y + (roll(turn * 5 + k, s + 5) - 0.5) * spread, p = onGlobe(a, b), v = flashes[used]; wide[used++] = 0.0055 + 0.0085 * roll(turn * 11 + k, s + 53) ** 2;
        v.set(p.x, p.y, p.z, (0.25 + 0.75 * roll(turn * 3 + k, s + 41)) * 0.62 * Math.min(1, age / 0.012) * (Math.exp(-age / 0.05) + 0.18 * Math.exp(-age / 0.16)));
      }
    });
  }

  return {
    mesh, dir, color: ember, intensity: 0,
    update(sky, dt, t, progress) {
      const high = climb(progress), a = rad(RADIUS + high), behind = Math.min(0, high + 0.3), U = globe.material.uniforms;
      sunDir.copy(c).multiplyScalar(Math.cos(a)).addScaledVector(outward, Math.sin(a));
      let i = 0; while (i < DAWN.length - 2 && high > DAWN[i + 1][0]) i++;
      const [h0, c0, l0] = DAWN[i], [h1, c1, l1] = DAWN[i + 1], k = THREE.MathUtils.clamp((high - h0) / (h1 - h0), 0, 1);
      sky.sunColor.copy(tone.setRGB(...c0).lerp(next.setRGB(...c1), k)).multiply(full); sky.sunLevel = l0 + (l1 - l0) * k;

      const out = sky.sunLevel; U.uDay.value = out; U.uT.value = t;
      U.uArc.value.set(3.8, 9 + 4 * Math.exp(behind / 1.1), 60 * Math.exp(behind / 0.55));
      sky.planetColor.copy(dark).lerp(late, 0.55 * Math.exp(behind / 1.4)); sky.planetIntensity = (0.75 + 1.1 * Math.exp(behind / 2.2)) * (1 - 0.9 * out);
      lightning(t);
    },
  };
}
