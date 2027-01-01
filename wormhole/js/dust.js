// Space dust: grains streaming past the camera, thin haze that shows only where light falls through it, and the ship's wake.
// Everything is placed and lit in the shaders; the sun's shadow map decides what is in the light, grain by grain.
import * as THREE from 'three';
import { SUN_LUX } from './config.js';
import { MOUTHS, GATES, MOON } from './track.js';

const SHUTTER = 1 / 50;
const BOX = [66, 170, 420];                // the grains fill boxes of these sizes round the camera, fine ones in the small box
const WAKE = 34;                           // metres of disturbed dust behind the engines
const ENGINE = 5;                          // from the middle of the ship back to its nozzles, and forward to its headlights

// Per place: grains in each box, the share of them that are flat ice crystals, the light thrown back towards the sun by grains and by haze,
// the grains' colour and brightness, how much haze there is and its colour
const LOOK = {
  A: { count: [3400, 5200, 2400], ice: 0.12, floor: [0.42, 0.42], tint: [1, 0.94, 0.85], gain: 170, haze: 0.85, veil: [1, 0.84, 0.58] },
  B: { count: [1500, 2200, 1000], ice: 0.6, floor: [0.34, 0.34], tint: [0.96, 0.98, 1], gain: 150, haze: 1.1, veil: [1, 1, 1] },
  C: { count: [3400, 5200, 2400], ice: 0.2, floor: [0.34, 0.05], tint: [1, 0.95, 0.9], gain: 140, haze: 0.65, veil: [1, 0.84, 0.62] },
};

function mulberry(a) {
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Tiling cloud noise, three octaves in one 32 KB volume
let clouds = null;
function cloudTexture() {
  if (clouds) return clouds;
  const N = 32, out = new Float32Array(N ** 3), r = mulberry(5), ease = (t) => t * t * (3 - 2 * t);
  for (const [cells, gain] of [[4, 0.55], [8, 0.3], [16, 0.15]]) {
    const v = Float32Array.from({ length: cells ** 3 }, r), at = (x, y, z) => v[((z % cells) * cells + (y % cells)) * cells + (x % cells)], step = N / cells;
    for (let z = 0, i = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, i++) {
      const X = Math.floor(x / step), Y = Math.floor(y / step), Z = Math.floor(z / step), a = ease(x / step - X), b = ease(y / step - Y), c = ease(z / step - Z), m = (p, q, t) => p + (q - p) * t;
      out[i] += gain * m(m(m(at(X, Y, Z), at(X + 1, Y, Z), a), m(at(X, Y + 1, Z), at(X + 1, Y + 1, Z), a), b), m(m(at(X, Y, Z + 1), at(X + 1, Y, Z + 1), a), m(at(X, Y + 1, Z + 1), at(X + 1, Y + 1, Z + 1), a), b), c);
    }
  }
  const t = new THREE.Data3DTexture(Uint8Array.from(out, (v) => v * 255), N, N, N);
  t.format = THREE.RedFormat; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.unpackAlignment = 1;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return (clouds = t);
}

// Blue noise: every next value goes where the ones before it have left the largest gap
let grain = null;
function grainTexture() {
  if (grain) return grain;
  const N = 64, near = new Float32Array(N * N), out = new Uint8Array(N * N), r = mulberry(9), full = 1e6;
  for (let i = 0; i < N * N; i++) near[i] = r() * 1e-3;
  for (let n = 0; n < N * N; n++) {
    let at = 0; for (let i = 1; i < N * N; i++) if (near[i] < near[at]) at = i;
    const x = at % N, y = (at / N) | 0; out[at] = (n * 256) / (N * N); near[at] = full;
    for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) near[((y + j) & 63) * N + ((x + i) & 63)] += Math.exp(-(i * i + j * j) / 4.5);
  }
  grain = new THREE.DataTexture(out, N, N, THREE.RedFormat); grain.unpackAlignment = 1; grain.needsUpdate = true;
  return grain;
}

// Shared by both shaders. r is relative to the camera, dir its direction; the result is what a grain of albedo 1 there sends to the eye.
const LIGHT = /* glsl */`
  uniform highp sampler3D tCloud; uniform highp sampler2DShadow tShadow; uniform mat4 uShadow;
  uniform vec3 uCam, uSunDir, uSun, uShineDir, uShine, uLamp, uHeadPos, uHeadDir, uTail, uTint; uniform float uHead, uGlow, uInside;
  float phase(float c) { return FLOOR + 0.055 / pow(1.64 - 1.6 * c, 1.5); }              // fine dust throws most light onwards
  float sunlit(vec3 p) {
    vec3 s = (uShadow * vec4(p, 1.0)).xyz; if (any(greaterThan(abs(s - 0.5), vec3(0.499)))) return 1.0;
    return textureLod(tShadow, vec3(s.xy, s.z - 0.0005), 0.0);
  }
  vec3 beam(vec3 r, vec3 dir) {                // the headlights
    if (uHead <= 0.0) return vec3(0.0);
    vec3 h = r - uHeadPos; float q = dot(h, h); h *= inversesqrt(q);
    return vec3(1.6, 1.5, 1.36) * uHead * smoothstep(0.9427, 0.9964, dot(h, uHeadDir)) * phase(-dot(h, dir)) / (q + 1400.0);
  }
  vec3 lit(vec3 r, vec3 dir, float sun) {
    vec3 h = r - uTail;
    return uSun * sun * phase(dot(dir, uSunDir)) + uShine * phase(dot(dir, uShineDir)) + uLamp * 0.4 + vec3(0.62, 0.78, 1.0) * uGlow / (dot(h, h) + 5.0);
  }
  // How dusty it is round p, 0..1: long sheets lying the way the rings do, broken up by finer billows
  float sheets(vec3 p, float lod) {
    vec3 k = vec3(p.x + p.y * 0.36, p.y - p.x * 0.36 + p.z * 0.16, p.z - p.y * 0.23);
    float b = textureLod(tCloud, k.zyx * vec3(0.0012, 0.0050, 0.0010) + 0.37, lod).r, a = textureLod(tCloud, k * vec3(0.00027, 0.0016, 0.00024) + (b - 0.5) * vec3(0.06, 0.22, 0.05), 0.0).r;
    return smoothstep(0.53, 0.78, a) * (0.2 + 2.6 * b * b);
  }`;

const GRAIN_VERT = /* glsl */`
  in vec4 aSeed, aKind;                     // place in its box, radius; box number (3 = wake), rank, tumble, how much it is a crystal
  uniform vec3 uWrap[3], uVel, uSpin, uMouth[2], uAxis, uAhead; uniform float uTime, uWake, uTravel, uDense, uGain; uniform vec2 uView;
  out vec2 vQ; flat out vec3 vLight; flat out vec3 vShape;
  ${LIGHT}
  const float BOX[3] = float[3](${BOX.map((b) => b.toFixed(1)).join(', ')});
  void main() {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vQ = vec2(0.0); vLight = vec3(0.0); vShape = vec3(0.0);
    vec3 r; float keep; int k = int(aKind.x);
    if (k < 3) {
      vec3 b = fract(aSeed.xyz - uWrap[k] + (aSeed.yzx - 0.5) * uTime * 0.5 / BOX[k]) - 0.5, e = 1.0 - smoothstep(0.4, 0.5, abs(b)); r = b * BOX[k] + uAhead * BOX[k]; keep = e.x * e.y * e.z;
      vec3 p = r + uCam; float here = mix(0.45 + 0.55 * sheets(p, 0.0), 1.0, uInside);
      keep *= smoothstep(aKind.y - 0.1, aKind.y + 0.1, here * uDense) * smoothstep(70.0, 190.0, min(length(r - uMouth[0]), length(r - uMouth[1])));
    } else {                                // blown out of the way by the exhaust: a widening tube of grains hanging where the ship has just been
      if (uWake < 0.01) return;
      float a = fract(aSeed.z + uTravel) * ${WAKE.toFixed(1)}, q = sqrt(-log(1.0 - aSeed.x * 0.98)) * (0.7 + 0.15 * a), w = aSeed.y * 6.2832 + a * 0.12;
      vec3 side = normalize(cross(uAxis, vec3(0.0, 1.0, 0.0))); r = uTail - uAxis * a + (side * cos(w) * 1.5 + cross(side, uAxis) * sin(w)) * q;
      keep = uWake * smoothstep(0.0, 3.0, a) * (1.0 - smoothstep(${(WAKE * 0.3).toFixed(1)}, ${WAKE.toFixed(1)}, a));
    }
    if (keep < 0.004) return;

    // the streak it leaves while the shutter is open, from the camera's own movement and turning
    vec3 q = mat3(viewMatrix) * r, m = (uVel + cross(uSpin, q)) * ${(SHUTTER / 2).toFixed(4)}, q0 = q + m, q1 = q - m; float z = -max(q0.z, q1.z);
    keep *= k < 3 ? smoothstep(2.0, 15.0, z) : 0.6 * smoothstep(3.0, 13.0, z); if (z < 1.5 || keep < 0.004) return;
    vec4 c0 = projectionMatrix * vec4(q0, 1.0), c1 = projectionMatrix * vec4(q1, 1.0);
    vec2 a = c0.xy / c0.w * uView, b = c1.xy / c1.w * uView, t = b - a; float len = length(t); t = len > 1e-3 ? t / len : vec2(1.0, 0.0);
    // in pixels: its true radius, and the one it is drawn with (never under a pixel or so, and a little out of focus close by); what is spread out gets fainter
    float real = aSeed.w * projectionMatrix[1][1] * uView.y / -q.z, wide = max(real, max(0.72, uView.y * 0.0017)) + uView.y * 0.018 / -q.z;
    float area = real * real / (wide * (wide + 0.64 * pow(len, 0.86))) * uGain; area /= 1.0 + 0.6 * area;
    vec3 dir = normalize(r); float sun = sunlit(r + uCam);

    // crystals turn over and flash when a face lines up with the sun
    float w = uTime * aKind.z + aSeed.x * 40.0;
    vec3 n = normalize(vec3(sin(w), cos(w * 0.73 + aSeed.y * 9.0), sin(w * 0.41 + aSeed.z * 20.0)));
    float face = abs(dot(n, normalize(uSunDir - dir)));
    vec3 e = (lit(r, dir, sun) + beam(r, dir)) * mix(1.0, 0.35 + 0.9 * abs(dot(n, dir)), aKind.w) + uSun * sun * aKind.w * 16.0 * pow(face, 60.0);
    vLight = e * uTint * ${(0.5 / 12.566).toFixed(5)} * area * keep;

    vec2 s = mix(a - t * wide, b + t * wide, position.x) + vec2(-t.y, t.x) * wide * position.y;
    vQ = vec2(position.x < 0.5 ? -1.0 : 1.0 + len / wide, position.y); vShape = vec3(len / wide, smoothstep(1.3, 3.0, real) * step(len, real * 3.0), aSeed.x * 40.0 + w * 0.4);
    vec4 c = mix(c0, c1, position.x); gl_Position = vec4(s / uView * c.w, c.zw);
  }`;
const GRAIN_FRAG = /* glsl */`
  in vec2 vQ; flat in vec3 vLight; flat in vec3 vShape; out vec4 o;
  void main() {
    vec2 q = vec2(vQ.x - clamp(vQ.x, 0.0, vShape.x), vQ.y); float r = length(q), a = atan(q.y, q.x) + vShape.z;
    r *= 1.0 + vShape.y * (0.22 * sin(a * 2.0) + 0.16 * sin(a * 3.0 + 1.0) + 0.08 * sin(a * 5.0));           // the few big enough to have a shape are chips, not discs
    float e = 1.0 - smoothstep(mix(0.1, 0.62, vShape.y), 1.0, r), u = 2.0 * vQ.x / max(vShape.x, 1.0) - 1.0;
    e *= mix(1.0, 1.25 * max(1.0 - u * u, 0.0) + 0.1, clamp(vShape.x * 0.3 - 0.6, 0.0, 1.0)); o = vec4(vLight * e, 0.0);          // streaks taper off
  }`;

const HAZE_VERT = /* glsl */`
  in vec2 aSlab; uniform vec2 uTan; uniform mat3 uRay; out highp vec3 vRay; flat out vec3 vSlab;
  void main() {
    vRay = uRay * vec3(position.xy * uTan, -1.0); vSlab = vec3(aSlab, position.z); float z = sqrt(aSlab.x * aSlab.y);
    gl_Position = projectionMatrix * vec4(position.xy * uTan * z, -z, 1.0);
  }`;
const HAZE_FRAG = /* glsl */`
  in highp vec3 vRay; flat in vec3 vSlab; out vec4 o; uniform float uHaze; uniform sampler2D tGrain; uniform vec3 uShift;
  ${LIGHT}
  #if PLACE == 1
    uniform vec3 uDockPos, uDockDir; uniform vec2 uDock;      // middle and direction of the dock, half its length, its clear radius
  #endif
  void main() {
    // the samples' depths differ from pixel to pixel: fine grain, like the film's, instead of layers
    float j = fract(texelFetch(tGrain, (ivec2(gl_FragCoord.xy) + ivec2(uShift.xy) + int(vSlab.z) * ivec2(23, 41)) & 63, 0).r + uShift.z);
    float thick = (vSlab.y - vSlab.x) * length(vRay) / float(SAMPLES); vec3 dir = normalize(vRay), sum = vec3(0.0);
    for (int i = 0; i < SAMPLES; i++) {
      vec3 r = vRay * mix(vSlab.x, vSlab.y, (float(i) + 0.5 + (j - 0.5) * JITTER) / float(SAMPLES)), p = r + uCam; float n;
      #if PLACE == 1
        vec3 k = p - uDockPos; float a = dot(k, uDockDir);                 // wisps caught in the dock, cut into shafts by its frames
        n = 15.0 * (1.0 - smoothstep(uDock.y * 0.8, uDock.y, length(k - a * uDockDir))) * (1.0 - smoothstep(uDock.x - 20.0, uDock.x, abs(a))) * smoothstep(0.4, 0.75, textureLod(tCloud, p * vec3(0.006, 0.014, 0.008) + 0.21, 0.0).r);
      #else
        float deep = uInside;
        #if PLACE == 0
          deep *= smoothstep(${MOON.radius.toFixed(1)}, ${(MOON.radius - 50).toFixed(1)}, distance(p, vec3(${MOON.centre.map((v) => v.toFixed(1))})));      // the dust of the tunnel ends at its mouth: the sky beyond stays black
        #endif
        n = mix(sheets(p, clamp(log2(thick * 0.012), 0.0, 3.0)), 3.0 * textureLod(tCloud, p * 0.013, 1.0).r, deep);
      #endif
      if (n > 0.0) sum += lit(r, dir, sunlit(vRay * mix(vSlab.x, vSlab.y, (float(i) + j) / float(SAMPLES)) + uCam)) * n;
      sum += beam(r, dir) * (n + 0.16);
    }
    o = vec4(sum * uTint * uHaze * thick * ${(0.5 / 12.566).toFixed(5)}, 0.0);
  }`;

// How the camera is moving, in its own axes, and where the ship is in them. One for all places: on the far side of a wormhole the motion goes on.
const eye = { place: '', t: -1, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), vel: new THREE.Vector3(0, 0, -120), spin: new THREE.Vector3(), ship: new THREE.Vector3(0, -4, -16), nose: new THREE.Vector3(0, 0, -1), lights: 0, travel: 0 };
const v = new THREE.Vector3(), q = new THREE.Quaternion(), back = new THREE.Quaternion();
function follow(t, pos, camera, place) {
  const h = t - eye.t, same = eye.place === place.id, gone = v.copy(pos).sub(eye.pos).length();
  if (same) {                              // the host sets the headlights after the places are updated, so they belong with the camera of the last frame
    v.copy(place.head.position).sub(eye.pos); back.copy(eye.quat).invert();
    eye.lights = place.head.intensity;
    if (v.length() < 120) { eye.nose.copy(place.head.target.position).sub(place.head.position).normalize().applyQuaternion(back); eye.ship.copy(v.applyQuaternion(back)).addScaledVector(eye.nose, -ENGINE); }
  }
  if (same && h > 1e-4 && h < 0.5 && gone < 500 * h + 2) {
    const k = 1 - Math.exp(-h / 0.06); back.copy(camera.quaternion).invert(); v.copy(pos).sub(eye.pos).divideScalar(h).applyQuaternion(back); eye.vel.lerp(v, k);
    q.copy(eye.quat).invert().multiply(camera.quaternion); const s = (q.w < 0 ? -2 : 2) / h; eye.spin.lerp(v.set(q.x * s, q.y * s, q.z * s).clampLength(0, 4), k);
  }
  if (h > 0) eye.travel = (eye.travel + (eye.vel.length() * Math.min(h, 0.1)) / WAKE) % 1;
  eye.place = place.id; eye.t = t; eye.pos.copy(pos); eye.quat.copy(camera.quaternion);
}

// The stretch of the dock, measured from the gate's own metalwork
function dockOf(id, gates) {
  const g = GATES[id].find((k) => k.kind === 'dock'), at = new THREE.Vector3(...g.pos), dir = new THREE.Vector3(...g.dir); let lo = -40, hi = 40;
  for (const c of gates.colliders ?? []) { v.set(c.x, c.y, c.z).sub(at); const a = v.dot(dir); if (Math.abs(a) < 400 && v.addScaledVector(dir, -a).length() < 90) { lo = Math.min(lo, a); hi = Math.max(hi, a); } }
  return { pos: at.addScaledVector(dir, (lo + hi) / 2), dir, size: new THREE.Vector2((hi - lo) / 2, 40) };
}

export async function createDust(id, { tier, sunDir }) {
  const look = LOOK[id], R = mulberry(17 + id.charCodeAt(0)), group = new THREE.Group(), index = { A: 0, B: 1, C: 2 }[id];
  const shared = {
    tCloud: { value: cloudTexture() }, tShadow: { value: null }, uShadow: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() }, uSunDir: { value: sunDir }, uSun: { value: new THREE.Color() },
    uShineDir: { value: new THREE.Vector3(0, 1, 0) }, uShine: { value: new THREE.Color() }, uLamp: { value: new THREE.Color() }, uHeadPos: { value: new THREE.Vector3() }, uHeadDir: { value: new THREE.Vector3(0, 0, -1) },
    uTail: { value: new THREE.Vector3() }, uHead: { value: 0 }, uGlow: { value: 0 }, uInside: { value: 0 }, uTint: { value: new THREE.Color(...look.tint) }, uTime: { value: 0 },
  };
  const grains = {
    ...shared, uWrap: { value: BOX.map(() => new THREE.Vector3()) }, uVel: { value: eye.vel }, uSpin: { value: eye.spin }, uMouth: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    uAxis: { value: new THREE.Vector3(0, 0, -1) }, uAhead: { value: new THREE.Vector3() }, uWake: { value: 0 }, uTravel: { value: 0 }, uDense: { value: 1 }, uGain: { value: look.gain }, uView: { value: new THREE.Vector2(1, 1) },
  };
  const haze = {
    ...shared, uTint: { value: new THREE.Color(...look.veil) }, uTan: { value: new THREE.Vector2() }, uRay: { value: new THREE.Matrix3() }, uHaze: { value: 0 },
    tGrain: { value: grainTexture() }, uShift: { value: new THREE.Vector3() }, uDockPos: { value: new THREE.Vector3() }, uDockDir: { value: new THREE.Vector3(0, 0, 1) }, uDock: { value: new THREE.Vector2(1, 1) },
  };
  const defines = { PLACE: index, SAMPLES: (tier.name === 'low' ? 1 : 2) * (index === 1 ? 2 : 1), JITTER: tier.name === 'low' ? '0.14' : '0.3' };
  const additive = { glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
  const add = (geometry, uniforms, vertexShader, fragmentShader, order, floor) => {
    const m = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ ...additive, defines: { ...defines, FLOOR: floor.toFixed(3) }, uniforms, vertexShader, fragmentShader }));
    m.frustumCulled = false; m.matrixAutoUpdate = false; m.renderOrder = order; group.add(m); return m;
  };

  // --- grains
  const counts = [...look.count, 420].map((n) => Math.round(n * tier.debris)), total = counts.reduce((a, b) => a + b), seed = new Float32Array(total * 4), kind = new Float32Array(total * 4);
  const SIZE = [[0.0035, 2.1, 0.022], [0.0075, 2.1, 0.06], [0.02, 2.2, 0.16], [0.003, 2.4, 0.012]];       // least radius in metres, how steeply numbers fall with size, greatest
  counts.forEach((n, k) => {
    const from = counts.slice(0, k).reduce((a, b) => a + b, 0), [least, steep, most] = SIZE[k];
    for (let i = from; i < from + n; i++) {
      seed.set([R(), R(), R(), Math.min(most, least * (1 - R()) ** (-1 / steep))], i * 4);
      kind.set([k, R(), (R() < 0.5 ? -1 : 1) * (0.6 + 3.4 * R()), k < 3 && R() < look.ice ? 1 : 0], i * 4);
    }
  });
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]); g.instanceCount = total;
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4)); g.setAttribute('aKind', new THREE.InstancedBufferAttribute(kind, 4));
  const motes = add(g, grains, GRAIN_VERT, GRAIN_FRAG, 9, look.floor[0]);

  // --- haze: a few slabs of depth across the picture, each tested against the scene's depth
  const edges = (index === 1 ? { low: [6, 50, 130, 330], med: [6, 34, 85, 180, 360], high: [6, 20, 42, 75, 125, 200, 300, 430] }
    : { low: [8, 90, 420, 1600], med: [8, 60, 210, 620, 1700], high: [8, 28, 70, 150, 300, 560, 1000, 1800] })[tier.name];
  const quad = [], slab = [], tri = [];
  for (let i = 0; i < edges.length - 1; i++) {
    quad.push(-1, -1, i, 1, -1, i, 1, 1, i, -1, 1, i); for (let k = 0; k < 4; k++) slab.push(edges[i], edges[i + 1]);
    tri.push(...[0, 1, 2, 0, 2, 3].map((k) => k + i * 4));
  }
  const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3)); hg.setAttribute('aSlab', new THREE.Float32BufferAttribute(slab, 2)); hg.setIndex(tri);
  const veil = add(hg, haze, HAZE_VERT, HAZE_FRAG, 8, look.floor[1]);

  const mouths = [new THREE.Vector3(...MOUTHS[id].in), new THREE.Vector3(...MOUTHS[id].out)], lamp = { color: new THREE.Color(), dir: new THREE.Vector3() }, nose = new THREE.Vector3(); let dock = null, open = 1;
  function update(dt, t, camPos, camera, place) {
    group.visible = !!camera; if (!camera) return;
    const fresh = eye.place !== id; follow(t, camPos, camera, place);
    const inside = place.enclosed(camPos), seen = place.moon?.sunVisible?.(camPos) ?? 1; open = fresh || dt === 0 ? seen : open + (seen - open) * (1 - Math.exp(-dt / 0.25));
    const shadow = place.sun.shadow, map = shadow.map?.depthTexture; shared.tShadow.value = map?.compareFunction ? map : null; shared.uShadow.value = shadow.matrix;
    shared.uTime.value = t % 1000; shared.uCam.value.copy(camPos); shared.uInside.value = inside;
    shared.uSun.value.copy(place.sunColor).multiplyScalar(SUN_LUX * place.sunLevel * open);
    shared.uShineDir.value.copy(place.sky.planetDir).normalize(); shared.uShine.value.copy(place.sky.planetColor).multiplyScalar(place.sky.planetIntensity * (1 - inside));
    shared.uLamp.value.copy(place.lampLight(camPos, lamp).color);

    let near = 1, docked = 0;
    if (index === 1) {
      dock ??= dockOf(id, place.gates); haze.uDockPos.value.copy(dock.pos); haze.uDockDir.value.copy(dock.dir); haze.uDock.value.copy(dock.size);
      const d = camPos.distanceTo(dock.pos); near = 1 - THREE.MathUtils.smoothstep(d, dock.size.x + 120, dock.size.x + 420); docked = 1 - THREE.MathUtils.smoothstep(d, dock.size.x, dock.size.x + 60);
    }
    const clear = THREE.MathUtils.smoothstep(Math.min(camPos.distanceTo(mouths[0]), camPos.distanceTo(mouths[1])), 120, 520);
    const boost = clear * THREE.MathUtils.smoothstep(eye.vel.length(), 140, 225);      // close to a mouth, distances stretch and the speed means nothing
    nose.copy(eye.nose).applyQuaternion(camera.quaternion); v.copy(eye.ship).applyQuaternion(camera.quaternion);
    shared.uHead.value = eye.lights; shared.uHeadDir.value.copy(nose); shared.uHeadPos.value.copy(v).addScaledVector(nose, ENGINE);
    shared.uTail.value.copy(v).addScaledVector(nose, -ENGINE); shared.uGlow.value = 8 + 130 * boost;
    grains.uAxis.value.copy(nose); grains.uWake.value = 0.06 + 0.94 * boost; grains.uTravel.value = eye.travel;
    grains.uDense.value = 0.72 + 0.6 * Math.max(inside, docked); grains.uGain.value = look.gain * (1 + 2.2 * inside) * (index === 2 ? 1 - 0.5 * place.sunLevel : 1);       // thick with dust inside the moon
    const ahead = camera.getWorldDirection(grains.uAhead.value).multiplyScalar(0.38);        // the boxes lie mostly in front of the camera, where they are seen
    for (let i = 0; i < 3; i++) { const b = BOX[i]; grains.uWrap.value[i].set((camPos.x / b + ahead.x) % 1, (camPos.y / b + ahead.y) % 1, (camPos.z / b + ahead.z) % 1); }
    for (let i = 0; i < 2; i++) grains.uMouth.value[i].copy(mouths[i]).sub(camPos);

    const amount = look.haze * clear * near * (tier.name === 'low' ? 0.00016 : 0.00022) * (index === 2 ? 1 - 0.45 * place.sunLevel : 1);       // in C the lens flares enough by itself once the sun is out
    haze.uHaze.value = amount; veil.visible = amount > 1e-6; const f = Math.floor((t * 24) % 1024); haze.uShift.value.set((f * 19) & 63, (f * 45) & 63, (f * 0.618034) % 1);
    const tan = 1 / camera.projectionMatrix.elements[5]; haze.uTan.value.set(tan * camera.aspect, tan); haze.uRay.value.setFromMatrix4(camera.matrixWorld);
  }
  motes.onBeforeRender = (renderer) => {
    const target = renderer.getRenderTarget(); if (target) grains.uView.value.set(target.width / 2, target.height / 2); else renderer.getDrawingBufferSize(grains.uView.value).multiplyScalar(0.5);
  };
  return { group, update };
}
