// Old painted steel: one material for all the gate hardware. Baked sheet (plates, rivets, stencils) plus scanned rust and a scanned
// order in which paint flakes off, so every instance wears differently. Lamp light is worked out in the shader, not by scene lights.
import * as THREE from 'three';

export const SHEET = 20.48, LAMPS = 12;               // metres across the sheet; node lamps per gate, six on the front and six on the back
const TILES = 7;                                      // repeats of the scans across the sheet: one is 2.93 m
// Where a node block's two lamps burn, in that node's frame (x away from the centre, z towards the arriving ship).
export const NODE_LAMP = [39.95, 0, 9.9], BEACON = [0, 46.2, 6.6];

const VERT_HEAD = /* glsl */`
attribute vec2 aSheet; attribute vec4 aPaint, aInfo, aInst, aTint;
uniform mat4 uFine[3], uGate[3]; uniform vec3 uGrain, uSunDir;
out vec2 vSheet; out vec4 vPaint; out vec3 vInfo, vFine, vGate; flat out vec2 vSeed; flat out int vG; flat out float vGlow;`;
const VERT_BEGIN = /* glsl */`
vec3 transformed = position;
{ // cladding that has sprung loose at a corner: aInst.w > 0 lifts one corner, < 0 the opposite one
  float s = sign(aInst.w), c = max(0.0, s * (position.x / 4.38 + position.y / 5.2)); transformed.z += abs(aInst.w) * c * c;
}
vG = int(aTint.w); vSeed = vec2(aInst.x, aInst.y); vGlow = fract(aTint.w) * 64.0;
vSheet = aSheet + vec2(aInst.z, 0.0); vPaint = vec4(aPaint.rgb * aPaint.rgb * aTint.rgb, aPaint.a); vInfo = vec3(aInfo.xy, 0.0);`;
const VERT_END = /* glsl */`
vec4 wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0); vec3 wn = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
float facing = dot(wn, uSunDir); vFine = (uFine[vG] * vec4(wp.xyz + wn * (0.03 + uGrain[vG] * 2.6 * sqrt(max(0.0, 1.0 - facing * facing))), 1.0)).xyz; vInfo.z = facing; vGate = (uGate[vG] * wp).xyz;`;
const NORMAL_BEND = /* glsl */`
{ float s = sign(aInst.w), c = max(0.0, s * (position.x / 4.38 + position.y / 5.2)); objectNormal.xy -= objectNormal.z * abs(aInst.w) * 2.0 * c * s / vec2(4.38, 5.2); objectNormal = normalize(objectNormal); }`;

const FRAG_HEAD = /* glsl */`
uniform sampler2D tSheetC, tSheetN, tRust, tWear; uniform highp sampler2DShadow tFine; uniform vec4 uCell[3]; uniform float uFineTexel;
uniform mat4 uGateWorld[3]; uniform vec3 uPool[${LAMPS * 3}]; uniform vec4 uBeacon[3];
in vec2 vSheet; in vec4 vPaint; in vec3 vInfo, vFine, vGate; flat in vec2 vSeed; flat in int vG; flat in float vGlow;
float gAo, gPaint, gPolish, gRough; vec3 gN;
// The gate's own shadow map: fixed, fine enough for rails and pipes.
float fineSun() {
  vec4 c = uCell[vG]; vec2 q = vFine.xy; if (c.z <= 0.0 || q.x < c.x || q.y < c.y || q.x > c.x + c.z || q.y > c.y + c.w) return 1.0;
  float t = uFineTexel, edge = smoothstep(0.0, 0.07, vInfo.z); if (edge <= 0.0) return 0.0;                                  // no light leaks onto faces turned away
  return edge * 0.25 * (texture(tFine, vec3(q + vec2(0.38, 0.92) * t, vFine.z)) + texture(tFine, vec3(q + vec2(-0.92, 0.38) * t, vFine.z)) + texture(tFine, vec3(q - vec2(0.38, 0.92) * t, vFine.z)) + texture(tFine, vec3(q + vec2(0.92, -0.38) * t, vFine.z)));
}`;
const SURFACE = /* glsl */`
{
  vec2 tv = vSheet * ${TILES}.0 + vSeed.x * vec2(7.13, 3.71), dx = dFdx(tv), dy = dFdy(tv); float foot = log2(max(length(dx), length(dy)) * 1024.0);
  vec4 sc = texture(tSheetC, vSheet), sn = texture(tSheetN, vSheet), ru = texture(tRust, tv), we = vec4(texture(tWear, tv).rgb, ru.a).xywz; float low = texture(tRust, tv * 0.137 + vSeed.x * 3.3).a, mid = texture(tRust, tv * 0.41 + 0.31).a;
  vec3 rust = ru.rgb; gAo = vInfo.x * mix(1.0, sn.b, 0.9);
  // how much of the paint has gone here, against the scanned order in which it goes: whole stretches bare, others nearly sound
  float hold = sc.a * 2.0 - 1.0, gone = vPaint.a + vSeed.y - hold * 0.85 + (low - 0.5) * 1.25 + (mid - 0.5) * 0.35 + (1.0 - vInfo.x) * 0.15, soft = mix(0.035, 0.30, smoothstep(-0.5, 4.0, foot));
  float k = smoothstep(gone - soft, gone + soft, we.b); gPaint = k;
  float stain = smoothstep(0.20, 0.0, we.b - gone) * k;
  vec3 coat = vPaint.rgb * sc.rgb * (0.80 + 0.42 * we.a); coat = mix(coat, coat * vec3(0.66, 0.48, 0.35), stain * 0.75);
  float scale = smoothstep(0.35, 0.75, 0.65 * mid + 0.35 * we.a + 0.25 * (low - 0.5));                                    // dark mill scale still sitting on the steel
  vec3 iron = mix(rust * mix(vec3(0.70, 0.66, 0.66), vec3(1.12, 1.05, 0.95), low), vec3(0.082, 0.070, 0.061) * (0.6 + 0.8 * we.a), scale * 0.72);
  gPolish = sn.a * (1.0 - k) * smoothstep(0.25, 0.7, we.a) * 0.85; iron = mix(iron, vec3(0.44, 0.40, 0.355), gPolish);
  vec3 c = mix(iron, coat, k); c = mix(c, vec3(0.16, 0.135, 0.11), (1.0 - sn.b) * 0.35 + (1.0 - vInfo.x) * 0.20);   // dust lies in the corners
  diffuseColor.rgb = c; gRough = mix(mix(0.94, 0.34, gPolish), 0.52 + 0.36 * we.a, k); if (vInfo.y > 0.01) diffuseColor.rgb = vPaint.rgb;
  vec2 n2 = (sn.xy * 2.0 - 1.0) + (we.xy * 2.0 - 1.0) * mix(0.85, 0.10, k); gN = vec3(n2, sqrt(max(0.05, 1.0 - dot(sn.xy * 2.0 - 1.0, sn.xy * 2.0 - 1.0))));
}`;
const NORMAL = /* glsl */`
{
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition); vec2 s0 = dFdx(vSheet), s1 = dFdy(vSheet); vec3 a = cross(q1, normal), b = cross(normal, q0);
  vec3 T = a * s0.x + b * s1.x, B = a * s0.y + b * s1.y; float d = max(dot(T, T), dot(B, B)); if (d > 0.0) { float s = inversesqrt(d); normal = normalize(mat3(T * s, B * s, normal) * gN); }
}`;
const LAMPLIGHT = /* glsl */`
{
  vec3 sum = vec3(0.0), at = -vViewPosition;
  // the nearest corner's lamp on this face of the gate
  float turn = atan(vGate.y, vGate.x) / 1.0471976, n = floor(turn + 0.5), a = n * 1.0471976; bool front = vGate.z > 0.0; int i = int(mod(n + 6.0, 6.0)) + (front ? 0 : 6) + vG * ${LAMPS};
  if (dot(uPool[i], uPool[i]) > 0.0) {
    vec3 l = (viewMatrix * uGateWorld[vG] * vec4(cos(a) * ${NODE_LAMP[0].toFixed(2)}, sin(a) * ${NODE_LAMP[0].toFixed(2)}, front ? ${NODE_LAMP[2].toFixed(2)} : -${NODE_LAMP[2].toFixed(2)}, 1.0)).xyz - at; float d2 = dot(l, l); l *= inversesqrt(d2);
    sum += uPool[i] * max(dot(normal, l), 0.0) * smoothstep(-0.05, 0.15, dot(normalize(vNormal), l)) / (d2 + 0.6) * smoothstep(900.0, 100.0, d2);
  }
  vec4 bc = uBeacon[vG];                                         // the beacon's turning beam: angle, strength
  if (bc.w > 0.0) {
    vec3 g = vGate - vec3(${BEACON.map((x) => x.toFixed(2))}); float d2 = dot(g, g); if (d2 < 900.0) { vec2 f = g.zx / max(length(g.zx), 0.01); float beam = pow(max(dot(f, bc.xy), 0.0), 24.0); vec3 l = (viewMatrix * uGateWorld[vG] * vec4(${BEACON.map((x) => x.toFixed(2))}, 1.0)).xyz - at; sum += vec3(1.0, 0.30, 0.05) * bc.w * beam * max(dot(normal, normalize(l)), 0.0) / (d2 + 1.0) * smoothstep(900.0, 200.0, d2); }
  }
  reflectedLight.directDiffuse += sum * gAo * BRDF_Lambert(diffuseColor.rgb);
}`;

// The sun is the only light with a shadow map. The host's map is coarse, so here it only answers for things 25 m or more nearer the sun.
const LIGHTS = THREE.ShaderChunk.lights_fragment_begin
  .replace('getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias,', 'fineSun() * mix(1.0, gAo, 0.35) * getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias - 0.0078,')
  .replace(/(vDirectionalShadowCoord\[ i \] \) : 1\.0;\s*)#endif/, '$1#else\n\t\tdirectLight.color *= gAo;\n\t\t#endif');

export function metalMaterial(T, shared) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 1 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, { tSheetC: { value: T.sheetC }, tSheetN: { value: T.sheetN }, tRust: { value: T.rust }, tWear: { value: T.wear } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + VERT_HEAD).replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + NORMAL_BEND)
      .replace('#include <begin_vertex>', VERT_BEGIN).replace('#include <fog_vertex>', VERT_END);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + FRAG_HEAD).replace('#include <map_fragment>', SURFACE)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = gPolish * 0.9;')
      .replace('#include <normal_fragment_maps>', NORMAL).replace('#include <emissivemap_fragment>', 'if (vInfo.y > 0.01) totalEmissiveRadiance += vPaint.rgb * vGlow;')
      .replace('#include <lights_fragment_begin>', LIGHTS).replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= gAo; reflectedLight.indirectSpecular *= gAo * gAo;\n' + LAMPLIGHT);
  };
  m.customProgramCacheKey = () => 'gate-metal'; return m;
}

export function glowMaterial() {
  return new THREE.ShaderMaterial({ uniforms: { uPixel: { value: 0.002 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    vertexShader: /* glsl */`
      attribute vec4 aAt, aLight; uniform float uPixel; varying vec2 vQ; varying vec3 vL;
      void main() {
        vec4 c = viewMatrix * vec4(aAt.xyz, 1.0); float d = -c.z, px = d * uPixel, wide = aAt.w * 4.5, r = max(wide, px * 1.7); vQ = position.xy;
        vL = aLight.rgb * aLight.w * (0.045 * smoothstep(10.0, 40.0, d) + 1.6 * aAt.w * aAt.w / (r * r) * smoothstep(0.5, 2.0, px * 1.7 / wide + 0.35)); c.xyz += normalize(-c.xyz) * 1.2;
        gl_Position = aLight.w > 0.01 && d > 2.0 ? projectionMatrix * (c + vec4(position.xy * r, 0.0, 0.0)) : vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vQ; varying vec3 vL;
      void main() { float r = dot(vQ, vQ); if (r > 1.0) discard; gl_FragColor = vec4(vL * (exp(-r * 9.0) + 0.18 * (1.0 - r) * (1.0 - r)), 1.0); }` });
}
