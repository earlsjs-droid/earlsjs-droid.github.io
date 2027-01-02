// The camera: HDR scene -> wormhole composite -> ship -> bloom -> lens flare -> shutter, exposure, grain and film response.
import * as THREE from 'three';
import { CAM } from './config.js';
import { trace, mouthAngle, REACH } from './wormhole_math.js';

const VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const fs = (uniforms, fragmentShader, extra = {}) => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, uniforms, vertexShader: VERT, fragmentShader: 'out vec4 o;\nin vec2 vUv;\n' + fragmentShader,
  depthTest: false, depthWrite: false, toneMapped: false, ...extra,
});
const ADD = { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, transparent: true };
const KEEP_ALPHA = { blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };
const num = (v) => v.toFixed(5);

export class FullscreenPass {
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(g); this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = false; this.scene.add(this.mesh);
    this.cam = new THREE.Camera();
  }
  render(renderer, material, target) {
    this.mesh.material = material; renderer.setRenderTarget(target); renderer.render(this.scene, this.cam);
  }
}

const SHUTTER = 1 / 60;                   // seconds of movement in one frame: a 180 degree shutter at 30 frames a second, whatever rate the page runs at
const LONGEST = 0.045;                    // longest smear, as a fraction of the frame height
const BLOOM = 0.028, SPREAD = [0.8, 0.72, 0.66, 0.6, 0.55];   // how much light the glass scatters, and how fast that falls off with each doubling of the distance
const RING = 0.07, STREAK = 0.006;        // width of the crossing's ripple, frame heights; brightness of its streak against the light that feeds it
const SUN_ANGLE = THREE.MathUtils.degToRad(0.27), ZOOM = Math.tan(THREE.MathUtils.degToRad(CAM.fov) / 2);      // the lens adds its light by angle: sizes below are for the normal field of view

// Reflections between lens elements: where each falls on the line from the sun through the frame's centre (1 = mirrored, negative = the sun's
// side), its size, edge softness, how hollow it is, and the colour its coating leaves.
const GHOSTS = [
  [1.62, 0.030, 0.10, 0.0, 0.30, 0.95, 0.80, 0.034], [0.55, 0.052, 0.07, 0.6, 0.42, 1.00, 0.50, 0.017],
  [-0.38, 0.024, 0.14, 0.0, 1.00, 0.62, 0.22, 0.028], [0.98, 0.100, 0.05, 0.85, 0.92, 0.42, 0.95, 0.0085],
  [1.28, 0.064, 0.08, 0.2, 1.00, 0.72, 0.36, 0.010], [0.24, 0.017, 0.22, 0.0, 0.55, 0.60, 1.00, 0.026], [2.20, 0.230, 0.04, 0.9, 0.40, 0.90, 0.62, 0.006],
];

// Noise without clumps: each value as unlike its neighbours as it can be, so that whatever it dithers averages out within a few pixels
// and shows no pattern. Repeats every N pixels.
function scatter(random, N) {
  const v = Float32Array.from({ length: N * N }, random), order = Uint16Array.from(v.keys()), d = new Float32Array(N * N), K = [];
  for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) K.push([i, j, Math.exp(-(i * i + j * j) / 3.4) / 10.58]);
  for (let pass = 0; pass < 8; pass++) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let a = 0; for (const [i, j, k] of K) a += k * v[((y + j) & (N - 1)) * N + ((x + i) & (N - 1))]; d[y * N + x] = v[y * N + x] - a; }
    order.sort((a, b) => d[a] - d[b]); order.forEach((at, i) => { v[at] = i / (N * N); });
  }
  return v;
}
function grainTexture() {                 // soft-edged Gaussian speckle in rgb, even noise in alpha for dithering
  const N = 256, a = new Float32Array(N * N * 3), px = new Uint8Array(N * N * 4); let s = 1;
  const r = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < a.length; i++) a[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(6.28318531 * r());
  const even = scatter(r, 64);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4, at = (u, v, c) => a[(((y + v) & 255) * N + ((x + u) & 255)) * 3 + c];
    for (let c = 0; c < 3; c++) px[i + c] = Math.max(0, Math.min(255, 127.5 + 42 * (at(0, 0, c) * 0.82 + (at(1, 0, c) + at(-1, 0, c) + at(0, 1, c) + at(0, -1, c)) * 0.28)));
    px[i + 3] = even[(y & 63) * 64 + (x & 63)] * 256;
  }
  const t = new THREE.DataTexture(px, N, N); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}
const pixel = (...rgba) => { const t = new THREE.DataTexture(new Uint8Array(rgba), 1, 1); t.needsUpdate = true; return t; };

export function createPipeline({ renderer, tier, assets }) {
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = false;
  const fsq = new FullscreenPass(), low = tier.name === 'low';
  const hdr = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
  const size = new THREE.Vector2(2, 2);

  const rtScene = new THREE.WebGLRenderTarget(2, 2, { ...hdr, samples: tier.msaa, depthBuffer: true });
  rtScene.depthTexture = new THREE.DepthTexture(2, 2, THREE.FloatType);
  const rtFinal = new THREE.WebGLRenderTarget(2, 2, { ...hdr, samples: tier.msaa, depthBuffer: true, resolveDepthBuffer: false });      // alpha = how much of the pixel the ship covers
  const rtSun = new THREE.WebGLRenderTarget(1, 1, { ...hdr, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  const bloom = [];
  for (let i = 0; i < tier.bloomLevels; i++) bloom.push(new THREE.WebGLRenderTarget(2, 2, { ...hdr, depthBuffer: false }));
  const streaks = [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, { ...hdr, depthBuffer: false }));      // a sixteenth of the width, half the height

  const copy = fs({ tColor: { value: null } }, 'uniform sampler2D tColor; void main() { o = texture(tColor, vUv); }');
  // 13-tap downsample (first level also tames fireflies), 9-tap tent upsample
  const down = fs({ tColor: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 } }, /* glsl */`
    uniform sampler2D tColor; uniform vec2 uTexel; uniform float uFirst;
    vec3 s(vec2 d) { return min(texture(tColor, vUv + d * uTexel).rgb, vec3(600.0)); }
    vec3 k(vec3 c) { return uFirst > 0.5 ? c / (1.0 + 0.06 * max(c.r, max(c.g, c.b))) : c; }
    void main() {
      vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2)), d = s(vec2(-2, 0)), e = s(vec2(0)), f = s(vec2(2, 0)),
           g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2)), j = s(vec2(-1, 1)), l = s(vec2(1, 1)), m = s(vec2(-1, -1)), n = s(vec2(1, -1));
      o = vec4(k((j + l + m + n) * 0.25) * 0.5 + (k((a + b + d + e) * 0.25) + k((b + c + e + f) * 0.25) + k((d + e + g + h) * 0.25) + k((e + f + h + i) * 0.25)) * 0.125, 1.0);
    }`);
  const up = fs({ tColor: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 } }, /* glsl */`
    uniform sampler2D tColor; uniform vec2 uTexel; uniform float uGain;
    vec3 s(float x, float y) { return texture(tColor, vUv + vec2(x, y) * uTexel).rgb; }
    void main() {
      vec3 c = s(0., 0.) * 4.0 + (s(-1., 0.) + s(1., 0.) + s(0., 1.) + s(0., -1.)) * 2.0 + s(-1., 1.) + s(1., 1.) + s(-1., -1.) + s(1., -1.);
      o = vec4(c * uGain / 16.0, 1.0);
    }`, ADD);

  // ------------------------------------------------------------ the anamorphic streak of a crossing
  // Only what is far brighter than white, gathered into short wide cells, then smeared sideways in three widening passes: thin lines that
  // run across the frame from the brightest lights, as a squeezed lens draws them.
  const gather = fs({ tColor: { value: null }, uTexel: { value: new THREE.Vector2() }, uKnee: { value: 4 } }, /* glsl */`
    uniform sampler2D tColor; uniform vec2 uTexel; uniform float uKnee;
    void main() {
      vec3 c = vec3(0.0);
      for (int i = 0; i < 8; i++) {
        vec3 s = min(texture(tColor, vUv + vec2(float(i) * 2.0 - 7.0, 0.0) * uTexel).rgb, vec3(uKnee * 25.0));      // the sun no brighter than the rest of the highlights
        c += s * smoothstep(uKnee, uKnee * 4.0, max(s.r, max(s.g, s.b)));
      }
      o = vec4(c / 8.0, 1.0);
    }`);
  const smear = fs({ tColor: { value: null }, uStep: { value: 0 }, uFall: { value: 0.4 } }, /* glsl */`
    uniform sampler2D tColor; uniform float uStep, uFall;
    void main() {
      vec3 c = vec3(0.0);
      for (int i = -5; i <= 5; i++) c += texture(tColor, vUv + vec2(float(i) * uStep, 0.0)).rgb * exp(-abs(float(i)) * uFall);
      o = vec4(c, 1.0);
    }`);

  // ------------------------------------------------------------ the sun in the lens
  // One pixel: how much of the sun's disc is in the clear. Scenery hides it by depth, the ship by its coverage. Blended over the last value, so
  // that flares flicker but never snap. Outside the frame there is nothing to look at: uOut stands in. uSun is where the sun really is, which is
  // what the scenery hides, uSeen where a wormhole's bending puts it, which is what the ship hides.
  const sunGate = fs({ tDepth: { value: rtScene.depthTexture }, tShip: { value: rtFinal.texture }, uSun: { value: new THREE.Vector2() }, uSeen: { value: new THREE.Vector2() }, uDisc: { value: new THREE.Vector2() }, uShip: { value: 0 }, uOut: { value: 1 }, uBlend: { value: 1 } }, /* glsl */`
    uniform highp sampler2D tDepth; uniform sampler2D tShip; uniform vec2 uSun, uSeen, uDisc; uniform float uShip, uOut, uBlend;
    void main() {
      vec2 inside = clamp(uSun, 0.004, 0.996), off = abs(uSun - inside); float disc = 0.0;
      for (int i = 0; i < 20; i++) {
        float a = float(i) * 2.39996; vec2 d = vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 20.0) * uDisc;
        disc += step(0.99999, textureLod(tDepth, clamp(inside + d, 0.001, 0.999), 0.0).r) * (1.0 - uShip * clamp(textureLod(tShip, uSeen + d, 0.0).a, 0.0, 1.0)) / 20.0;
      }
      o = vec4(vec3(mix(disc, uOut, smoothstep(0.0, 0.10, max(off.x, off.y)))), uBlend);
    }`, { blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, transparent: true });

  // Everything the lens adds round the sun, as a handful of quads drawn into the half-size bloom picture: veil and dirt, starburst, streak, ghosts.
  const kinds = low ? 2 + 3 : 3 + GHOSTS.length, corners = new Float32Array(kinds * 12), index = [];
  const order = low ? [0, 1, 3, 5, 6] : Array.from({ length: kinds }, (_, i) => i);
  order.forEach((kind, i) => { [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y], j) => corners.set([x, y, kind], (i * 4 + j) * 3)); index.push(...[0, 1, 2, 0, 2, 3].map((j) => i * 4 + j)); });
  const quads = new THREE.BufferGeometry(); quads.setAttribute('position', new THREE.BufferAttribute(corners, 3)); quads.setIndex(index);
  const flare = fs({
    tSun: { value: rtSun.texture }, tBurst: { value: pixel(0, 0, 0, 255) }, tDirt: { value: pixel(128, 128, 0, 255) }, tBright: { value: bloom[Math.min(3, bloom.length - 1)].texture },
    uSun: { value: new THREE.Vector2() }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uLevel: { value: 0 }, uAspect: { value: 1 }, uThin: { value: 0.002 }, uZoom: { value: 1 },
  }, /* glsl */`
    flat in int vKind; flat in float vClear; flat in vec4 vTint, vShape; in vec2 vAt;
    uniform sampler2D tBurst, tDirt, tBright; uniform vec2 uSun; uniform vec3 uSunColor; uniform float uAspect, uThin, uZoom;
    void main() {
      vec2 d = (vAt - uSun) / uZoom; float r2 = dot(d, d), r = sqrt(r2); vec3 c = vec3(0.0);
      if (vKind == 0) {                                          // glow round the sun, a thin veil over the whole frame, and the dirt both light up
        float glow = pow(0.00011 / (r2 + 0.00011), 1.32) * 18.0, veil = 0.026 * exp(-r * 2.5) + 0.0022;
        c = uSunColor * vClear * (glow + veil * vec3(1.0, 0.90, 0.78));
        #ifdef DIRT
        vec4 t = texture(tDirt, 0.5 + vAt * vec2(0.5, 1.0)); vec2 s = t.rg * 2.0 - 1.0;
        float scratch = max(0.0, -(s.x * (d.x * d.x - d.y * d.y) + s.y * 2.0 * d.x * d.y) / max(r2, 1e-6));       // a scratch glints where it runs across the light
        c += uSunColor * vClear * (t.b * (0.10 * exp(-r * 3.4) + 0.010) + scratch * scratch * (0.20 * exp(-r * 5.0) + 0.006));
        vec3 bright = textureLod(tBright, vUv, 0.0).rgb; c += bright * t.b * 0.030 * smoothstep(3.0, 12.0, max(bright.r, max(bright.g, bright.b)));
        #endif
      } else if (vKind == 1) {
        vec3 b = texture(tBurst, d / vShape.x * 0.5 + 0.5).rgb; c = uSunColor * b * b * b * vTint.rgb * vTint.a * vClear;
      } else if (vKind == 2) {
        float y = d.y * uZoom / uThin; c = uSunColor * vTint.rgb * vTint.a * exp(-y * y) * (exp(-abs(d.x) * 9.0) + 0.3 * exp(-abs(d.x - 0.06) * 3.2)) * vClear;
      } else {                                                   // the iris, out of focus, trimmed by the lens barrel when it is far off the axis
        vec2 p = (vAt - vShape.xy) / vShape.z; const float A = 0.192;
        vec3 h = abs(vec3(dot(p, vec2(cos(A), sin(A))), dot(p, vec2(cos(A + 1.0472), sin(A + 1.0472))), dot(p, vec2(cos(A + 2.0944), sin(A + 2.0944))))); h *= h; h *= h; h *= h;
        float e = pow(h.x + h.y + h.z, 0.125); vec3 rim = 1.0 - smoothstep(vec3(1.0 - vShape.w), vec3(1.0), e * vec3(0.965, 1.0, 1.04));
        float trim = 1.0 - smoothstep(1.0, 1.22, length(p - uSun * 0.9));
        c = uSunColor * vTint.rgb * rim * trim * mix(0.75 + 0.25 * p.y, 0.16 + 0.84 * e * e * e * e, vTint.a) * vClear;
      }
      o = vec4(c * ${num(1 / BLOOM)}, 1.0);
    }`, {
    ...ADD, defines: low ? {} : { DIRT: 1 }, vertexShader: /* glsl */`
    uniform sampler2D tSun; uniform vec2 uSun; uniform float uAspect, uLevel, uThin, uZoom;
    out vec2 vUv, vAt; flat out int vKind; flat out float vClear; flat out vec4 vTint, vShape;
    const vec4 PLACE[${GHOSTS.length}] = vec4[](${GHOSTS.map((g) => `vec4(${g.slice(0, 4).map(num)})`)}), COAT[${GHOSTS.length}] = vec4[](${GHOSTS.map((g) => `vec4(${g.slice(4).map(num)})`)});
    void main() {
      vKind = int(position.z + 0.5); vClear = texelFetch(tSun, ivec2(0), 0).r * uLevel; vec2 at = vec2(0.0), span = vec2(0.5 * uAspect, 0.5); vTint = vec4(1.0); vShape = vec4(0.0);
      if (vKind == 1) { at = uSun; span = vec2(0.30 * uZoom); vShape.x = 0.30; vTint = vec4(1.0, 0.97, 0.93, 15.0); }
      else if (vKind == 2) { at = uSun; span = vec2(0.9 * uZoom, 3.0 * uThin); vTint = vec4(0.72, 0.84, 1.0, 0.055); }
      else if (vKind > 2) {
        vec4 g = PLACE[vKind - 3], k = COAT[vKind - 3]; float far = length(uSun), s = g.y * (1.0 + 0.35 * far) * uZoom;
        at = -uSun * g.x; span = vec2(s * 1.16); vShape = vec4(at, s, g.z); vTint = vec4(k.rgb * k.a * smoothstep(0.03, 0.25, far), g.w);
      }
      vAt = at + position.xy * span; vec2 ndc = vAt * 2.0 / vec2(uAspect, 1.0); vUv = ndc * 0.5 + 0.5; gl_Position = vec4(ndc, 0.0, 1.0);
      if (vKind > 0 && vClear < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    }` });
  const flareMesh = new THREE.Mesh(quads, flare), flareScene = new THREE.Scene(); flareMesh.frustumCulled = false; flareScene.matrixWorldAutoUpdate = false; flareScene.add(flareMesh);
  const ready = Promise.all([['tBurst', 'burst'], ...(low ? [] : [['tDirt', 'dirt']])].map(([u, file]) => assets.texture(`assets/lens/${file}.webp`, { mips: false, repeat: file === 'dirt' }).then((t) => { flare.uniforms[u].value = t; })));

  // ------------------------------------------------------------ shutter, exposure, grain, film
  const final = fs({
    tColor: { value: rtFinal.texture }, tBloom: { value: bloom[0].texture }, tDepth: { value: rtScene.depthTexture }, tGrain: { value: grainTexture() },
    uRes: { value: new THREE.Vector2() }, uExposure: { value: 1 }, uShake: { value: new THREE.Vector2() },
    uBalance: { value: new THREE.Vector3(1, 1, 1) }, uRush: { value: 0 }, uFlash: { value: 0 }, uFade: { value: 0 },
    uTurn: { value: new THREE.Matrix3() }, uMove: { value: new THREE.Vector3() }, uTan: { value: new THREE.Vector4(1, 1, 1, 1) }, uInv: { value: new THREE.Vector2() }, uOpen: { value: 0 }, uShip: { value: 0 },
    tStreak: { value: streaks[1].texture }, uWarpAt: { value: new THREE.Vector2(0.5, 0.5) }, uWarp: { value: new THREE.Vector4(50, 0, 0, 0) }, uRipple: { value: new THREE.Vector2() },
  }, /* glsl */`
    uniform sampler2D tColor, tBloom, tGrain, tStreak; uniform highp sampler2D tDepth; uniform vec2 uRes, uShake, uInv, uWarpAt, uRipple; uniform float uExposure, uRush, uFlash, uFade, uOpen, uShip;
    uniform vec3 uBalance, uMove; uniform vec4 uTan, uWarp; uniform mat3 uTurn;
    // uWarp: the bubble's rim, in frame heights from uWarpAt; how far apart red and blue fall there, and over the whole frame; the streak.
    // uRipple: how far the crossing's ring has gone from the middle of the frame, and how much it bends.
    // AgX (Troy Sobotka), minimal fit by Benjamin Wrensch; input linear sRGB, output display-linear
    vec3 agx(vec3 c) {
      const mat3 inM = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
      const mat3 outM = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
      c = inM * max(c, 0.0);
      c = clamp((log2(max(c, 1e-10)) + 12.47393) / (4.026069 + 12.47393), 0.0, 1.0);
      vec3 x2 = c * c, x4 = x2 * x2;
      c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));          // "punchy" look
      c = pow(max(c, 0.0), vec3(1.22)); l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = l + (c - l) * 1.22;
      return pow(max(outM * c, 0.0), vec3(2.2));
    }
    float hull(vec4 s) { return uShip * smoothstep(0.0, 0.05, s.a); }      // a sample that touches the hull at all: a soft edge half mixed in would leave a ghost outline
    vec3 enc(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
    #ifdef SHUTTER
    float nearness(vec2 uv) { return max(uInv.x - uInv.y * textureLod(tDepth, uv, 0.0).r, 0.0); }      // 1 / distance, 0 for the sky
    // How far a point seen here at 1/distance w travels across the picture while the shutter is open.
    vec2 smear(vec2 q, float w) {
      vec3 p = uTurn * vec3(q * 2.0 * uTan.xy, -1.0) + uMove * w; vec2 was = p.xy / (max(-p.z, 0.05) * 2.0 * uTan.zw), v = (q - was) * uOpen;
      float l = length(v * vec2(uRes.x / uRes.y, 1.0)); return v * min(1.0, ${num(LONGEST)} / max(l, 1e-6));
    }
    #endif
    void main() {
      vec2 q = vUv - 0.5, A = vec2(uRes.x / uRes.y, 1.0), at = vUv; float edge = dot(q * A, q * A) / dot(0.5 * A, 0.5 * A);      // 0 in the centre, 1 in the corners
      vec4 m = texture(tColor, vUv); float ship = uShip * clamp(m.a, 0.0, 1.0);
      if (uRipple.y > 0.0) {                                     // coming out of a throat: a ring of refraction sweeps out across the frame
        vec2 p = q * A; float r = length(p), d = (r - uRipple.x) / ${num(RING)};
        if (abs(d) < 3.0 && ship < 0.99) {                        // the hull in front is not bent, as the colour below leaves it alone, and nothing is bent onto it
          vec2 bent = vUv - p / max(r, 1e-4) * uRipple.y * d * exp(-d * d) / A; vec4 b = texture(tColor, bent); float keep = max(ship, hull(b));
          at = mix(bent, vUv, keep); m = mix(b, m, keep);
        }
      }
      vec3 c = m.rgb;
      if (ship < 0.99) {
        float noise = texelFetch(tGrain, (ivec2(gl_FragCoord.xy) + ivec2(uShake * 256.0)) & 255, 0).a;
        vec2 v = vec2(0.0); float grow = edge * edge, soft = 0.0011 * grow;                                            // the lens is a little softer towards the corners
        #ifdef SHUTTER
        if (uOpen > 0.0) {
          vec2 qa = at - 0.5, most = smear(qa, 0.1); v = smear(qa, nearness(at)); float best = length(v);
          if (length(most * uRes) > 1.5) for (int i = 0; i < LOOK; i++) {              // a near thing moving fast also covers pixels beside it; most often one just beside
            float t = (float(i) + noise) * 2.0 / float(LOOK) - 1.0; vec2 off = most * t * abs(t) * 0.5, w = smear(qa + off, nearness(at + off)); float l = length(w);
            if (l > best && l * 0.5 > length(off)) { best = l; v = w; }
          }
        }
        v += q * dot(q, q) * uRush * 0.05;
        #endif
        float len = length(v * uRes), wide = soft * uRes.y; int n = int(clamp(max(min(len, 6.0) * 0.9 + len * 0.25, wide * 4.0) + 1.0, 1.0, float(TAPS)));
        if (n > 1) {
          float k = 0.7 * (1.0 - smoothstep(0.5, 3.0, len));
          vec3 sum = vec3(0.0), wt = vec3(1e-5);
          for (int i = 0; i < n; i++) {
            float f = float(i) + 0.5, side = (i & 1) == 0 ? 1.0 : -1.0, a = f * 2.39996;
            vec4 s = texture(tColor, at + v * ((float(i) + noise) / float(n) - 0.5) + vec2(cos(a), sin(a)) / A * soft * sqrt(f / float(n)) + q * grow * 0.0011 * side);
            vec3 w = vec3(1.0 + k * side, 1.0, 1.0 - k * side) * (1.0 - uShip * clamp(s.a, 0.0, 1.0)); sum += s.rgb * w; wt += w;
          }
          c = mix(sum / wt, c, smoothstep(0.0, 0.5, ship));
        }
        // Gravity bends every colour alike; the glass does not. Where the lens bends hardest, at the rim and all over in the throat, the light
        // fans out into a short spectrum about the bubble's centre, red outermost and blue innermost. Each pixel reads FRINGE points along
        // it, moved on by the grain's noise, so that the band is continuous, as a spectrum is, and not three copies in three colours. Under
        // a third of a pixel there is nothing to see, and most of the frame stops there. The ship in front is left out of it.
        if (uWarp.y + uWarp.z > 0.0) {
          vec2 d = (at - uWarpAt) * A; float r = length(d), e = (r - uWarp.x) / (0.14 * uWarp.x + 0.02), spread = uWarp.y * exp(-e * e) + uWarp.z * min(r, 1.0);
          if (spread * uRes.y > 0.35) {
            vec2 off = d / max(r, 1e-4) * spread / A; vec3 sum = vec3(0.0), wt = vec3(1e-5);
            for (int i = 0; i < FRINGE; i++) {
              float t = (float(i) + noise) / float(FRINGE); vec4 s = texture(tColor, at + off * (2.0 * t - 1.0));          // t: 0 red .. 1 blue
              vec3 w = clamp(vec3(1.0 - 1.5 * t, 1.0 - 3.0 * abs(t - 0.5), 1.5 * t - 0.5), 0.0, 1.0); sum += mix(s.rgb, m.rgb, hull(s)) * w; wt += w;
            }
            c += (sum / wt - m.rgb) * (1.0 - ship);
          }
        }
      }
      vec3 glow = texture(tBloom, at).rgb;
      c += glow * ${num(BLOOM)} * vec3(1.10, 0.98, 0.90) * (1.0 + 8.0 * uFlash);                                       // light that bounces back off the film base is redder
      if (uWarp.w > 0.0) c += texture(tStreak, at).rgb * uWarp.w * vec3(0.50, 0.72, 1.0);                             // the streak's coating leaves it blue
      float dim = 1.0 + 0.28 * edge; c *= uBalance * uExposure * (1.0 + 4.0 * uFlash) / (dim * dim);
      // Photon noise grows with the root of the signal, read noise is what is left in the blacks; opening up amplifies both.
      vec4 g = texture(tGrain, gl_FragCoord.xy / 320.0 + uShake); vec3 n3 = (g.rgb - 0.5) * 6.07; n3 = mix(vec3(dot(n3, vec3(0.45, 0.45, 0.1)) * 1.4), n3, 0.45);
      c += n3 * sqrt(c * 0.00055 * uExposure + 5e-7 * uExposure * uExposure);
      vec3 d = enc(agx(c)) + (g.a - 0.5) / 255.0;
      o = vec4(d * (1.0 - uFade), 1.0);
    }`, { defines: low ? { TAPS: 4, FRINGE: 3 } : { TAPS: tier.name === 'high' ? 14 : 8, LOOK: tier.name === 'high' ? 9 : 6, SHUTTER: 1, FRINGE: tier.name === 'high' ? 5 : 4 } });

  // ------------------------------------------------------------ how the camera moved since the last picture
  const last = { time: NaN, place: null, world: new THREE.Matrix4(), tan: new THREE.Vector2(1, 1) }, rel = new THREE.Matrix4(), tan = new THREE.Vector2();
  // pace: flight seconds to a real second. The shutter stays open for the same real time when the flight is slowed, as a real camera's does.
  function shutter(camera, view, time, pace) {
    const u = final.uniforms, dt = time - last.time, same = last.place === view?.place, e = camera.matrixWorld.elements, p = last.world.elements;
    tan.y = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom; tan.x = tan.y * camera.aspect;
    const gap = Math.hypot(e[12] - p[12], e[13] - p[13], e[14] - p[14]);
    if (dt > 0 && dt < 0.25 && same && gap < 5 + 500 * dt) {
      rel.copy(last.world).invert().multiply(camera.matrixWorld); u.uTurn.value.setFromMatrix4(rel); u.uMove.value.setFromMatrixPosition(rel);
      u.uTan.value.set(tan.x, tan.y, last.tan.x, last.tan.y); u.uOpen.value = (SHUTTER * pace) / dt;
    } else if (!(dt > 0 && dt < 0.25 && !same) && !(dt === 0 && last.world.equals(camera.matrixWorld))) u.uOpen.value = 0;      // through a throat, and on a still, the last movement holds good
    u.uInv.value.set(1 / camera.near, (camera.far - camera.near) / (camera.near * camera.far));
    const jump = !(dt > 0 && dt < 0.25); last.time = time; last.place = view?.place; last.world.copy(camera.matrixWorld); last.tan.copy(tan); return jump ? 0 : dt;
  }

  // Glowing gas must not count as hull in the ship's coverage.
  const seen = new WeakSet();
  function coverage(scene) {
    if (seen.has(scene)) return; seen.add(scene);
    scene.traverse((o) => { for (const m of [o.material ?? []].flat()) if (m.blending === THREE.CustomBlending || m.blending === THREE.AdditiveBlending) {
      if (m.blending === THREE.AdditiveBlending) Object.assign(m, { blending: THREE.CustomBlending, blendSrc: m.premultipliedAlpha ? THREE.OneFactor : THREE.SrcAlphaFactor, blendDst: THREE.OneFactor });
      Object.assign(m, KEEP_ALPHA);
    } });
  }
  const background = (m) => (m.blendDstAlpha === THREE.OneFactor ? m : Object.assign(m, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor, ...KEEP_ALPHA }));

  // Near a mouth the sun is seen where its bent light comes from. Turns dir into that direction; view.n points from the mouth to the camera.
  const away = new THREE.Vector3();
  function bent(dir, view) {
    away.set(...view.n).normalize(); const c = THREE.MathUtils.clamp(dir.dot(away), -1, 1), phi = Math.acos(c), rim = mouthAngle(view.l), across = (a) => Math.tan((Math.PI - a) / 2) / Math.tan(rim / 2);
    if (phi < 1e-3 || across(phi) > REACH) return dir;
    let lo = 0, hi = Math.min(phi, Math.PI - rim - 1e-5);
    for (let i = 0; i < 24; i++) { const a = (lo + hi) / 2, turn = (trace(view.l, a).phi - a) * (1 - THREE.MathUtils.smoothstep(across(a), REACH / 2, REACH)); if (a + turn < phi) lo = a; else hi = a; }
    return dir.addScaledVector(away, -c).multiplyScalar(Math.sin(hi) / Math.sin(phi)).addScaledVector(away, Math.cos(hi));
  }

  const v = new THREE.Vector3(), inv = new THREE.Quaternion(), at = new THREE.Vector2(), seenSun = new THREE.Vector3();
  const project = (dir) => { v.copy(dir).applyQuaternion(inv); return v.z < -0.05 ? at.set(v.x / -v.z / tan.x, v.y / -v.z / tan.y) : null; };      // to -1..1 across the frame
  let sunWas = false;
  return {
    fsq, rtScene, rtFinal, rtSun, streaks, final, flare, ready,
    setSize(w, h) {
      w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
      if (w === size.x && h === size.y) return; size.set(w, h);
      rtScene.setSize(w, h); rtFinal.setSize(w, h);
      let bw = w, bh = h; for (const t of bloom) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); t.setSize(bw, bh); }
      for (const t of streaks) t.setSize(Math.max(2, Math.ceil(w / 16)), Math.max(2, Math.ceil(h / 2)));
      final.uniforms.uRes.value.set(w, h);
    },
    // wormhole.composite(renderer, rtScene.texture, rtScene.depthTexture, rtFinal, camera, view) must write the
    // whole image (scene plus lens) into rtFinal and leave it bound-able for the ship to be drawn on top.
    // fx: exposure, balance, rush, flash, fade; pace and clock (warp.js: flight seconds to a real second, and real seconds); warp; sunGlare = how much of the sun reaches the lens when nothing is in the way;
    // sunOut = the same for what stands in its way outside the frame (1 = clear).
    render({ scene, shipScene, camera, wormhole, view, sunDir, sunColor, time, fx = {} }) {
      const dt = shutter(camera, view, time, fx.pace ?? 1), u = final.uniforms, f = flare.uniforms, s = sunGate.uniforms;
      renderer.setRenderTarget(rtScene); renderer.setClearColor(0x000000, 1); renderer.clear(true, true, false);
      if (scene) renderer.render(scene, camera);
      renderer.setRenderTarget(rtFinal); renderer.setClearColor(0x000000, 0); renderer.clear(true, true, false);
      if (wormhole) background(wormhole.material);
      if (!(wormhole && wormhole.composite(renderer, rtScene.texture, rtScene.depthTexture, rtFinal, camera, view))) {
        copy.uniforms.tColor.value = rtScene.texture; fsq.render(renderer, background(copy), rtFinal);
      }
      if (shipScene) { coverage(shipScene); renderer.setRenderTarget(rtFinal); renderer.render(shipScene, camera); }
      u.uShip.value = s.uShip.value = shipScene ? 1 : 0;

      let src = rtFinal;
      for (let i = 0; i < bloom.length; i++) {
        down.uniforms.tColor.value = src.texture; down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height); down.uniforms.uFirst.value = i ? 0 : 1;
        fsq.render(renderer, down, bloom[i]); src = bloom[i];
      }
      for (let i = bloom.length - 1; i > 0; i--) {
        up.uniforms.tColor.value = bloom[i].texture; up.uniforms.uTexel.value.set(1 / bloom[i].width, 1 / bloom[i].height); up.uniforms.uGain.value = SPREAD[i - 1];
        fsq.render(renderer, up, bloom[i - 1]);
      }

      // Where the sun falls in the picture, in frame heights from its centre. A hood keeps it out once it is well outside.
      const aspect = size.x / size.y; f.uLevel.value = 0;
      if (sunDir) {
        camera.getWorldQuaternion(inv).invert(); s.uSun.value.set(-9, -9); if (project(sunDir)) s.uSun.value.copy(at).multiplyScalar(0.5).addScalar(0.5);
        seenSun.copy(sunDir); if (wormhole && view.l > 20) bent(seenSun, view);
        if (project(seenSun)) {
          f.uSun.value.set(at.x * 0.5 * aspect, at.y * 0.5); s.uSeen.value.copy(at).multiplyScalar(0.5).addScalar(0.5);
          f.uLevel.value = (fx.sunGlare ?? 1) * (1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(at.x), Math.abs(at.y)), 1, 1.8));
          const disc = Math.tan(SUN_ANGLE) / (2 * tan.y); s.uDisc.value.set(disc / aspect, disc); s.uOut.value = fx.sunOut ?? 1;
        }
      }
      const sun = f.uLevel.value > 0.0005;
      if (sun) { s.uBlend.value = sunWas && dt ? 1 - Math.exp(-dt / 0.03) : 1; fsq.render(renderer, sunGate, rtSun); }
      sunWas = sun;
      if (sun || !low) {
        if (sunColor) f.uSunColor.value.copy(sunColor); f.uAspect.value = aspect; f.uZoom.value = ZOOM / tan.y; f.uThin.value = Math.max(0.0021, 1.1 / bloom[0].height);
        renderer.setRenderTarget(bloom[0]); renderer.render(flareScene, fsq.cam);
      }

      // The crossing's streak, and where the bubble is. fx.warp: { at, rim, fringe, all, ripple, streak } (warp.js).
      const w = fx.warp, streak = (w?.streak ?? 0) > 0.002 ? w.streak : 0;
      if (streak) {
        gather.uniforms.tColor.value = rtFinal.texture; gather.uniforms.uTexel.value.set(1 / rtFinal.width, 1 / rtFinal.height); gather.uniforms.uKnee.value = 4 / Math.max(fx.exposure ?? 1, 0.05);
        fsq.render(renderer, gather, streaks[0]);
        for (const [i, step, fall] of [[0, 1, 0.35], [1, 5.5, 0.8], [0, 30, 2.5]]) {          // bright near the light, a long thin tail
          smear.uniforms.uStep.value = step / streaks[0].width; smear.uniforms.uFall.value = fall; smear.uniforms.tColor.value = streaks[i].texture; fsq.render(renderer, smear, streaks[1 - i]);
        }
      }
      u.uWarpAt.value.fromArray(w?.at ?? [0.5, 0.5]); u.uWarp.value.set(w?.rim ?? 50, w?.fringe ?? 0, w?.all ?? 0, streak * STREAK); u.uRipple.value.fromArray(w?.ripple ?? [0, 0]);

      const frame = Math.floor((fx.clock ?? time) * 60) * 0.61803; u.uShake.value.set(frame % 1, (frame * 1.7549) % 1);      // grain by real time: it does not stick in slow motion
      u.uExposure.value = fx.exposure ?? 1; u.uBalance.value.fromArray(fx.balance ?? [1, 1, 1]); u.uRush.value = fx.rush ?? 0; u.uFlash.value = fx.flash ?? 0; u.uFade.value = fx.fade ?? 0;
      fsq.render(renderer, final, null);
    },
  };
}
