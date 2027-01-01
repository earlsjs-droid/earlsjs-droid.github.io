// The small moon and the old mine through it. Outside it is lit by the place's own lights, held back by baked sunlight and sky. Inside, everything
// but the ship's headlights comes from baked irradiance: four log-coded strengths (lamps, the lamp that flickers, sunlight that has bounced,
// planet and sky) and a vector m, so that a surface with normal n receives strength * dot(n, m).
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { MOON, routeAt } from './track.js';
import { createSolids } from './solids.js';


const COMMON = /* glsl */`#include <common>
uniform mediump sampler2DArray tDet;
const float INV_PI = 0.31830989;
vec3 toWorld(vec3 v) { return (vec4(v, 0.0) * viewMatrix).xyz; }
vec3 toView(vec3 v) { return mat3(viewMatrix) * v; }
// Dark ground is redder, clean ice nearly white
vec3 tint(float v) { return v * mix(vec3(1.31, 0.97, 0.72), vec3(1.12, 1.01, 0.87), smoothstep(0.05, 0.42, v)); }
// Dusty rock: half Lommel-Seeliger, which keeps its brightness toward the limb, half Lambert
float dusty(vec3 n, vec3 l, vec3 v) { float a = saturate(dot(n, l)), b = max(dot(n, v), 0.16); return a * mix(1.0, min(2.0 / (a + b), 1.9), 0.36); }`;

// Light shared by all kinds. L: surface normal (world) in, outgoing radiance of a white surface out.
const LIGHTS = /* glsl */`
float sunShadow() {
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    vec2 e = abs(vDirectionalShadowCoord[0].xy - 0.5); float edge = smoothstep(0.5, 0.42, max(e.x, e.y));
    if (edge > 0.0 && receiveShadow) { DirectionalLightShadow s = directionalLightShadows[0]; return mix(1.0, getShadow(directionalShadowMap[0], s.shadowMapSize, s.shadowIntensity, s.shadowBias, s.shadowRadius, vDirectionalShadowCoord[0]), edge); }
  #endif
  return 1.0;
}
vec3 headlight(vec3 n, vec3 v) {
  vec3 sum = vec3(0.0);
  #if NUM_SPOT_LIGHTS > 0
    IncidentLight l; getSpotLightInfo(spotLights[0], -vViewPosition, l); if (l.visible) sum = l.color * getSpotAttenuation(spotLights[0].coneCos, spotLights[0].penumbraCos, dot(l.direction, spotLights[0].direction)) * mix(dusty(n, l.direction, v), 0.3, 0.8 * smoothstep(40.0, 320.0, length(vViewPosition)));       // far off the bumps are smaller than a pixel
  #endif
  return sum;
}`;
const INSIDE = /* glsl */`
uniform vec2 uCode; uniform vec3 uLamp; uniform float uFlick;
vec3 inside(vec4 a, vec4 b, vec3 n) {
  a = clamp(a, 0.0, 1.0); b = clamp(b, 0.0, 1.0);        // at the edge of a thin triangle a varying can run past its range
  vec4 e = uCode.x * (exp2(vec4(a.xyz, b.w) * uCode.y) - 1.0); vec3 m = b.xyz * 5.0 - 2.5; float f = mix(max(dot(n, m), 0.0), 1.0, 0.14);
  vec3 c = uLamp * (e.x + e.y * uFlick);
  #if NUM_DIR_LIGHTS > 1
    c += directionalLights[0].color * (e.z * 0.26) + directionalLights[1].color * e.w * 2.0;
  #endif
  return c * f;
}`;

function build(name, { vertexPars = '', vertexMain = '', normal = 'vec3 objectNormal = normal;', pars = '', surface, light, indoors = true }, uniforms) {
  const m = new THREE.MeshLambertMaterial();
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + vertexPars).replace('#include <beginnormal_vertex>', normal).replace('#include <begin_vertex>', vertexMain);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', COMMON + '\n' + pars).replace('#include <clipping_planes_pars_fragment>', LIGHTS + (indoors ? INSIDE : ''))
      .replace('#include <normal_fragment_begin>', '').replace('#include <normal_fragment_maps>', surface)
      .replace('#include <lights_lambert_fragment>', '').replace('#include <lights_fragment_begin>', 'vec3 V = normalize(vViewPosition);' + light).replace('#include <lights_fragment_maps>', '').replace('#include <lights_fragment_end>', '').replace('#include <aomap_fragment>', '').replace('#include <envmap_fragment>', '');
  };
  m.customProgramCacheKey = () => 'moon ' + name; return m;
}

// ---------------------------------------------------------------- outside
// Detail is projected along the two axes the ground faces most; slopes add up in world space.
const BIPLANAR = /* glsl */`
const mat3 AXES = mat3(1.0);
vec2 biplanar(float layer, vec3 p, vec3 dx, vec3 dy, ivec3 ma, ivec3 me, vec2 w, out vec3 slope) {
  vec4 a = textureGrad(tDet, vec3(p[ma.y], p[ma.z], layer), vec2(dx[ma.y], dx[ma.z]), vec2(dy[ma.y], dy[ma.z])), b = textureGrad(tDet, vec3(p[me.y], p[me.z], layer), vec2(dx[me.y], dx[me.z]), vec2(dy[me.y], dy[me.z]));
  vec2 s = a.xy * 3.0 - 1.5, t = b.xy * 3.0 - 1.5; slope = (AXES[ma.y] * s.x + AXES[ma.z] * s.y) * w.x + (AXES[me.y] * t.x + AXES[me.z] * t.y) * w.y; return a.zw * w.x + b.zw * w.y;
}
void axes(vec3 n, out ivec3 ma, out ivec3 me, out vec2 w) {
  n = abs(n); ma = n.x > n.y && n.x > n.z ? ivec3(0, 1, 2) : n.y > n.z ? ivec3(1, 2, 0) : ivec3(2, 0, 1); ivec3 mi = n.x < n.y && n.x < n.z ? ivec3(0, 1, 2) : n.y < n.z ? ivec3(1, 2, 0) : ivec3(2, 0, 1); me = ivec3(3) - mi - ma;
  w = clamp((vec2(n[ma.x], n[me.x]) - 0.5773) / 0.4227, 0.0, 1.0); w = (w + 1e-4) / (w.x + w.y + 2e-4);
}`;
// The side that faces the traveller has pictures of its own, twice as fine; the other five share an array.
const outside = (u, front) => build('outside' + front, { indoors: false, normal: 'vec3 objectNormal = normalize(position);',
  vertexPars: 'uniform mat3 uFace; uniform float uExt, uScale; out vec3 vP; out vec2 vAt;',
  vertexMain: 'vec3 transformed = position; vP = position * uScale; vec3 q = position * uFace; vAt = atan(q.xy, vec2(q.z)) / uExt * 0.5 + 0.5;',
  pars: (front ? '#define AT vAt\nuniform sampler2D' : '#define AT vec3(vAt, uLayer)\nuniform mediump sampler2DArray') + /* glsl */` tNrm, tCol; uniform float uLayer; uniform mat3 uFace; uniform vec3 uGate, uGateDir; in vec3 vP; in vec2 vAt;` + BIPLANAR,
  surface: /* glsl */`
    vec4 baked = texture(tCol, AT); vec3 up = normalize(vP), t = normalize(uFace[0] - up * dot(uFace[0], up)), b = cross(up, t); vec2 xy = texture(tNrm, AT).ra * 2.0 - 1.0;
    vec3 n0 = normalize(t * xy.x + b * xy.y + up * sqrt(max(0.02, 1.0 - dot(xy, xy)))), dx = dFdx(vP), dy = dFdy(vP); ivec3 ma, me; vec2 w; axes(n0, ma, me, w);
    vec3 fromGate = vP - uGate; float cut = length(fromGate - uGateDir * dot(fromGate, uGateDir)), px = length(dx) + length(dy); bool levelled = cut < 74.0 && dot(n0, uGateDir) < -0.93;
    float big = levelled ? 21.0 : 74.0, fine = levelled ? 5.3 : 9.7; vec3 s0, s1 = vec3(0.0);
    vec2 c0 = biplanar(levelled ? 2.0 : 0.0, vP / big, dx / big, dy / big, ma, me, w, s0), c1 = vec2(0.5, 0.92); float near = 1.0 - smoothstep(0.35, 0.9, px / fine * 8.0);
    if (near > 0.0) { vec2 c = biplanar(2.0, vP.zxy / fine, dx.zxy / fine, dy.zxy / fine, ma == ivec3(0, 1, 2) ? ivec3(1, 2, 0) : ma == ivec3(1, 2, 0) ? ivec3(2, 0, 1) : ivec3(0, 1, 2), (me + 1) % 3, w, s1); s1 = s1.yzx * near; c1 = mix(c1, c, near); }
    vec3 g = s0 * 0.7 + s1 * 0.75; vec3 n = normalize(n0 + g - n0 * dot(g, n0));
    float cavity = min(1.0, c0.y * 1.12) * min(1.0, c1.y * 1.08); diffuseColor.rgb = tint(baked.r * clamp(mix(0.72, 1.28, c0.x) * c1.x * 2.0, 0.4, 1.7));
    vec3 normal = toView(n);`,
  light: /* glsl */`
    vec3 sum = headlight(normal, V), ld = directionalLights[0].direction; float open = cavity, nl = dot(normal, ld);
    float sun = baked.w * smoothstep(0.0, 0.06, nl + 0.02) * saturate(nl + 2.0 * cavity * cavity - 0.75); if (sun > 0.0) sum += directionalLights[0].color * (sun * sunShadow() * dusty(normal, ld, V));
    sum += directionalLights[0].color * 0.028 * smoothstep(-0.1, 0.6, dot(toView(up), ld)) * open;       // light thrown about inside the pits
    #if NUM_DIR_LIGHTS > 1
      sum += directionalLights[1].color * (saturate(dot(normal, directionalLights[1].direction)) * open);
    #endif
    sum += ambientLightColor * open;
    #ifdef USE_ENVMAP
      sum += getIBLIrradiance(normal) * open;
    #endif
    reflectedLight.directDiffuse = sum * diffuseColor.rgb * INV_PI;` }, u);

// ---------------------------------------------------------------- tunnel wall
const wall = (u) => build('wall', { normal: 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);',
  vertexPars: 'in vec3 tangent3; out vec3 vT; out vec2 vAt;', vertexMain: 'vec3 transformed = position; vT = tangent3; vAt = uv;',
  pars: /* glsl */`uniform sampler2D tWallN, tWallC, tMapA, tMapB; uniform vec4 uTile; in vec3 vT; in vec2 vAt;`,
  surface: /* glsl */`
    vec4 baked = texture(tWallC, vAt); vec2 xy = texture(tWallN, vAt).ra * 2.0 - 1.0; vec3 T = normalize(vT), N = normalize(vec3(-T.z, 0.0, T.x)), I = -cos(vAt.y * 6.2831853) * N - sin(vAt.y * 6.2831853) * cross(N, T);
    vec3 n0 = normalize(T * xy.x + cross(T, I) * xy.y + I * sqrt(max(0.01, 1.0 - dot(xy, xy)))), t = normalize(T - n0 * dot(T, n0)), b = cross(t, n0);
    vec4 d = texture(tDet, vec3(vAt * uTile.xy, 1.0)), e = texture(tDet, vec3(vAt.yx * uTile.wz, 2.0)); vec2 s = (d.xy * 3.0 - 1.5) * 0.95, q = (e.xy * 3.0 - 1.5) * 0.8;
    vec3 n = normalize(n0 + t * (s.x + q.y) + b * (s.y + q.x)); float cavity = baked.w * min(1.0, d.w * 1.1) * min(1.0, e.w * 1.08);
    diffuseColor.rgb = tint(baked.r * clamp(d.z * 1.5 + e.z * 0.7 - 0.1, 0.45, 1.8) * (0.7 + 0.3 * cavity));
    vec3 normal = toView(n);`,
  light: /* glsl */`
    vec4 ma = texture(tMapA, vAt); vec3 sum = headlight(normal, V) * cavity + inside(ma, texture(tMapB, vAt), n) * mix(cavity, 1.0, 0.25);
    if (ma.w > 0.02) sum += directionalLights[0].color * (smoothstep(0.12, 0.88, ma.w) * saturate(dot(normal, directionalLights[0].direction) + 2.0 * cavity - 1.0) * sunShadow() * dusty(normal, directionalLights[0].direction, V));
    reflectedLight.directDiffuse = sum * diffuseColor.rgb * INV_PI;` }, u);

// ---------------------------------------------------------------- shaft and steel, which carry their light in their vertices
const carried = { normal: 'vec3 objectNormal = normal;', vertexPars: 'in vec4 lightA, lightB; out vec4 vA, vB; out vec2 vAt; out vec3 vN;', vertexMain: 'vec3 transformed = position; vA = lightA; vB = lightB; vAt = uv; vN = normal;' };
const shaft = (u) => build('shaft', { ...carried, pars: 'in vec4 vA, vB; in vec2 vAt; in vec3 vN; uniform vec2 uTileS; uniform vec3 uAxis;',
  surface: /* glsl */`
    vec3 n0 = normalize(vN), wp = cross(dFdx(vViewPosition), dFdy(vViewPosition)); vec4 d = texture(tDet, vec3(vAt * uTileS, 1.0)), e = texture(tDet, vec3(vAt.yx * uTileS.yx * 3.3, 2.0));
    vec3 t = normalize(uAxis - n0 * dot(uAxis, n0)), b = cross(t, n0); vec2 s = (d.xy * 3.0 - 1.5) * 1.05, q = (e.xy * 3.0 - 1.5) * 0.8; vec3 n = normalize(n0 + t * (s.x + q.y) + b * (s.y + q.x)); float cavity = min(1.0, d.w * 1.1) * min(1.0, e.w * 1.1);
    diffuseColor.rgb = tint(0.12 + 0.21 * clamp(d.z * 0.9 + e.z * 0.35 - 0.12, 0.0, 1.0)); vec3 normal = toView(n);`,
  light: /* glsl */`
    vec3 sum = headlight(normal, V) * cavity + inside(vA, vB, n) * cavity + directionalLights[0].color * (saturate(vA.w) * dusty(normal, directionalLights[0].direction, V) * cavity);
    reflectedLight.directDiffuse = sum * diffuseColor.rgb * INV_PI;` }, u);

const steel = (u) => build('steel', { ...carried, pars: 'in vec4 vA, vB; in vec2 vAt; in vec3 vN; uniform sampler2D tSteelC, tSteelN;',
  surface: /* glsl */`
    vec2 st = vAt * vec2(257.1, 6.857); vec4 d = texture(tSteelN, st * 1.7); vec3 n0 = normalize(toView(normalize(vN))), q0 = dFdx(vViewPosition), q1 = dFdy(vViewPosition); vec2 a0 = dFdx(st), a1 = dFdy(st);
    vec3 p0 = cross(q1, n0), p1 = cross(n0, q0), t = p0 * a0.x + p1 * a1.x, b = p0 * a0.y + p1 * a1.y; float k = max(dot(t, t), dot(b, b)); k = k > 1e-12 ? inversesqrt(k) : 0.0; vec2 s = (d.ra * 2.0 - 1.0) * 1.2;
    vec3 normal = normalize(n0 + clamp(-(t * s.x + b * s.y) * k, -1.5, 1.5)); vec3 rust = texture(tSteelC, st).rgb, broad = texture(tSteelC, st * 0.13 + 0.37).rgb;
    vec2 m = vAt * vec2(900.0, 24.0), c = vec2((fract(m.x / 0.6) - 0.5) * 0.6, min(abs(m.y - 0.2), abs(m.y - 1.05))); float r = length(c), near = 1.0 - smoothstep(0.05, 0.14, max(fwidth(m.x), fwidth(m.y)));
    float paint = mix(0.4, 1.0, near) * smoothstep(0.2, 0.33, broad.r * 0.75 + rust.g * 0.7); diffuseColor.rgb = mix(rust * vec3(0.85, 0.78, 0.8) * clamp(broad.r * 3.4, 0.35, 1.3), vec3(0.15, 0.138, 0.112) * (0.4 + 3.2 * rust.g), paint * 0.85); float gloss = mix(8.0, 26.0, paint);
    // two rows of rivets along every flange, gone before they are too small to draw
    diffuseColor.rgb *= 1.0 + near * (0.5 * (1.0 - smoothstep(0.06, 0.09, r)) - 0.6 * smoothstep(0.07, 0.1, r) * (1.0 - smoothstep(0.1, 0.17, r)));`,
  light: /* glsl */`
    vec3 n = toWorld(normal), from = vB.xyz * 5.0 - 2.5, ml = toView(from) / max(length(from), 0.05), e = inside(vA, vB, n), hl = headlight(normal, V), sun = directionalLights[0].color * (saturate(vA.w) * saturate(dot(normal, directionalLights[0].direction)) * sunShadow());
    vec3 glint = e * pow(clamp(dot(normal, ml + V) / max(length(ml + V), 0.2), 0.0, 1.0), gloss) + hl * pow(saturate(dot(normal, V)), gloss) + sun * pow(saturate(dot(normal, normalize(directionalLights[0].direction + V))), gloss);
    reflectedLight.directDiffuse = (e + hl + sun) * diffuseColor.rgb * INV_PI + min(glint, vec3(8.0)) * mix(0.06, 1.0, near) * (gloss + 8.0) * 0.011 * mix(vec3(0.05), diffuseColor.rgb, 0.6);` }, u);

// Boulders on the tunnel floor take their light from the wall map at the spot where they lie.
const boulder = (u) => build('boulder', { normal: 'vec3 objectNormal = normal;', vertexPars: 'in vec4 lightA, lightB; out vec4 vA, vB; out vec3 vN, vP;',
  vertexMain: 'vec3 transformed = position; vA = lightA; vB = lightB; mat3 turn = mat3(instanceMatrix); vN = turn * (normal / vec3(dot(turn[0], turn[0]), dot(turn[1], turn[1]), dot(turn[2], turn[2]))); vP = (instanceMatrix * vec4(position, 1.0)).xyz;',
  pars: 'in vec4 vA, vB; in vec3 vN, vP;' + BIPLANAR,
  surface: /* glsl */`
    vec3 n0 = normalize(vN), p = vP / 6.2, s; ivec3 ma, me; vec2 w; axes(n0, ma, me, w); vec2 c = biplanar(1.0, p, dFdx(p), dFdy(p), ma, me, w, s); vec3 n = normalize(n0 + s - n0 * dot(s, n0)); float cavity = min(1.0, c.y * 1.1);
    diffuseColor.rgb = tint(0.12 + 0.21 * clamp(c.x * 1.2 - 0.12, 0.0, 1.0)); vec3 normal = toView(n);`,
  light: /* glsl */`
    vec3 sum = (headlight(normal, V) + inside(vA, vB, n)) * cavity + directionalLights[0].color * (smoothstep(0.3, 0.8, vA.w) * dusty(normal, directionalLights[0].direction, V) * cavity * sunShadow());
    reflectedLight.directDiffuse = sum * diffuseColor.rgb * INV_PI;` }, u);

// ---------------------------------------------------------------- lamps, their glow, and the beam of sunlight
const plain = (o) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...o }), glow = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };
const glass = (u) => plain({ uniforms: u,
  vertexShader: /* glsl */`in float lamp; uniform vec3 uState[24]; out vec3 vE, vN, vV; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); vE = uState[int(lamp * 32767.0 + 0.5)]; vN = normalMatrix * normal; vV = -p.xyz; gl_Position = projectionMatrix * p; }`,
  fragmentShader: /* glsl */`in vec3 vE, vN, vV; out vec4 o; void main() { float k = max(dot(normalize(vN), normalize(vV)), 0.0); o = vec4(vE * (0.35 + 0.65 * k * k) + vec3(0.010, 0.009, 0.007) * (1.0 - k), 1.0); }` });
// At least a few pixels wide however far the lamp is, so the row of them stays steady down the tunnel.
const halo = (u) => plain({ ...glow, uniforms: u,
  vertexShader: /* glsl */`in vec3 at; in float lamp; uniform vec3 uState[24]; out vec2 vC; out vec3 vE;
    void main() { vec4 p = modelViewMatrix * vec4(at, 1.0); float d = max(-p.z, 0.1), r = max(3.4, d * 0.0075); vC = position.xy; vE = uState[int(lamp + 0.5)] * 0.011 * (3.4 * 3.4) / (r * r) * smoothstep(2.0, 14.0, d); p.xyz *= 1.0 - min(0.9, 2.2 / d); p.xy += position.xy * r * (1.0 - min(0.9, 2.2 / d)); gl_Position = projectionMatrix * p; if (vE.r < 1e-4) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
  fragmentShader: /* glsl */`in vec2 vC; in vec3 vE; out vec4 o; void main() { float r = length(vC), g = max(0.0, 1.0 - r); o = vec4(vE * (g * g * (0.18 + 0.5 * g * g) + 0.9 * exp(-r * r * 90.0)), 0.0); }` });
// Sunlit dust: the length of the sight line inside the beam times how much dust hangs there. p = uBeam + a uX + b uY + t uSun.
const beam = (u) => plain({ ...glow, uniforms: u,
  vertexShader: /* glsl */`out vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`precision highp float; in vec3 vP; out vec4 o; uniform mediump sampler2DArray tDet; uniform vec3 uEye, uSunCol; uniform float uTime, uR, uFade, uTop, uFloor;
    void main() {
      vec3 d = normalize(vP - uEye); float a = dot(d.xy, d.xy), b = dot(uEye.xy, d.xy), c = dot(uEye.xy, uEye.xy), h = b * b - a * (c - uR * uR); if (h <= 0.0) discard;
      float k = sqrt(h), t0 = max((-b - k) / a, 0.0), t1 = (-b + k) / a, mid = 0.5 * (t0 + t1); vec3 m = uEye + d * mid; float near = (c - b * b / a) / (uR * uR);       // 0 through the axis, 1 at the edge
      float turn = atan(m.y, m.x + 34.0), n = texture(tDet, vec3(turn * 1.7 + 0.004 * uTime, m.z * 0.0035 + 0.0011 * uTime, 0.0)).z * 0.9 + texture(tDet, vec3(turn * 0.9 - 0.003 * uTime, m.z * 0.014 + 0.006 * uTime, 2.0)).z * 1.1;
      vec2 side = m.xy / uR; float streak = 0.66 + 0.34 * sin(side.x * 8.0 + 2.0 * side.y + 1.0) * sin(side.y * 6.0 - 3.0 * side.x);        // the ragged rim of the hole draws shafts within the shaft
      // Thinner up in the shaft, or the rock's jagged rim would cut the glow into petals.
      float dust = (1.0 - near) * (0.5 + 0.75 * (n - 1.0)) * streak * smoothstep(uFloor - 8.0, uFloor + 14.0, m.z) * smoothstep(uTop, uTop - 26.0, m.z) * mix(1.0, 0.16, smoothstep(22.0, 58.0, m.z)), g = d.z, phase = 0.55 + 1.6 * pow(max(g, 0.0), 5.0) + 0.25 * g * g;
      o = vec4(uSunCol * max(dust, 0.0) * min(t1 - t0, 70.0) * phase * uFade * 0.0009, 0.0);
    }` });

// ---------------------------------------------------------------- the moon
const DIR = 'assets/moon/', LAMP = new THREE.Vector3(1, 0.6, 0.27), LAMPS = 12;

// [length][json][meshopt blobs]; names in the json's table give offset, size, count and stride
function open(buffer) {
  const n = new DataView(buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n))), types = { i2: Int16Array, u2: Uint16Array, i1: Int8Array, u1: Uint8Array, f4: Float32Array };
  const raw = (name, type) => { const [off, size, count, stride] = head.table[name], out = new Uint8Array(count * stride), index = name.endsWith('.idx'); MeshoptDecoder[index ? 'decodeIndexBuffer' : 'decodeVertexBuffer'](out, count, stride, new Uint8Array(buffer, 4 + n + off, size)); return new types[type](out.buffer); };
  return { head, raw, attr: (name, type, size) => new THREE.BufferAttribute(raw(name, type), size, type !== 'f4') };
}

export async function createMoon({ renderer, tier, assets, sunDir }) {
  const A = assets, [packed, table, frontN, sidesN, frontC, sidesC, tWallN, tWallC, tDet, tSteelC, tSteelN] = await Promise.all([A.buffer(DIR + 'moon.bin'), A.buffer(DIR + 'solid.bin'), ...['front_n', 'sides_n'].map((n) => A.texture(DIR + n + '.ktx2')), ...['front_c', 'sides_c'].map((n) => A.texture(DIR + n + '.ktx2', { srgb: true })),
    A.texture(DIR + 'wall_n.ktx2', { repeat: true }), A.texture(DIR + 'wall_c.ktx2', { srgb: true, repeat: true }), A.texture(DIR + 'detail.ktx2', { repeat: true }), A.texture(DIR + 'steel_c.ktx2', { srgb: true, repeat: true }), A.texture(DIR + 'steel_n.ktx2', { repeat: true }), MeshoptDecoder.ready]);
  const { head: H, raw, attr } = open(packed), solid = createSolids(table), K = solid.head, C = new THREE.Vector3(...H.centre), group = new THREE.Group(); group.position.copy(C);
  const map = (name) => { const t = new THREE.DataTexture(raw(name, 'u1'), ...H[name]); t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t; };
  const v = (x) => ({ value: x }), local = (p) => new THREE.Vector3(...p).sub(C), entry = new THREE.Vector3(...routeAt(MOON.place, K.ends[0]).dir);
  const shared = { tDet: v(tDet), uCode: v(new THREE.Vector2(...H.light)), uLamp: v(LAMP.clone().multiplyScalar(LAMPS)), uFlick: v(1), tMapA: v(map('mapA')), tMapB: v(map('mapB')) }, state = v(Array.from({ length: 24 }, () => new THREE.Vector3()));

  const shell = (attrs, index, ball) => { const g = new THREE.BufferGeometry(); for (const [n, a] of Object.entries(attrs)) g.setAttribute(n, a); g.setIndex(index); if (ball) g.boundingSphere = new THREE.Sphere(new THREE.Vector3(...ball).sub(C).divideScalar(H.scale), ball[3] / H.scale); return g; };
  const add = (g, m, order = 0) => { const o = new THREE.Mesh(g, m); o.scale.setScalar(H.scale); o.renderOrder = order; group.add(o); o.updateMatrix(); o.matrixAutoUpdate = false; if (!g.boundingSphere) o.frustumCulled = false; return o; };

  // outside: six patches on one set of vertices, three levels each
  const oP = attr(H.outside.pos, 'i2', 4), oI = attr(H.outside.index, 'u2', 1), gate = { uGate: v(local(routeAt(MOON.place, K.ends[0]).pos)), uGateDir: v(entry) }, axes = (f) => new THREE.Matrix3().set(f[0][0], f[1][0], f[2][0], f[0][1], f[1][1], f[2][1], f[0][2], f[1][2], f[2][2]);
  oI.normalized = false; const faces = H.faces.map((f, k) => { const o = add(shell({ position: oP }, oI, H.outside.balls[k]), outside({ ...shared, ...gate, tNrm: v(k ? sidesN : frontN), tCol: v(k ? sidesC : frontC), uLayer: v(Math.max(0, k - 1)), uFace: v(axes(f)), uExt: v(H.ext), uScale: v(H.scale) }, k === 0), 1); o.receiveShadow = true; return o; });

  // what the sun's shadow map sees of it: the coarse outside drawn in by ten metres, open at the mouths and over the skylight
  const proxy = (() => {
    const P = oP.array, [from, count] = [H.outside.ranges[2][0][0], H.outside.ranges[2].reduce((s, r) => s + r[1], 0)], keep = [], p = new THREE.Vector3(), q = new THREE.Vector3(), mouths = K.ends.map((s) => local(routeAt(MOON.place, s).pos)), hole = local(K.beam), sun = new THREE.Vector3(...K.sun);
    for (let i = from; i < from + count; i += 3) { p.set(0, 0, 0); for (let k = 0; k < 3; k++) { const j = oI.array[i + k] * 4; p.x += P[j]; p.y += P[j + 1]; p.z += P[j + 2]; } p.multiplyScalar(H.scale / 32767 / 3); q.copy(p).sub(hole); const t = q.dot(sun); if (mouths.every((m) => m.distanceTo(p) > 78) && (t < 0 || q.addScaledVector(sun, -t).length() > 44)) keep.push(oI.array[i], oI.array[i + 1], oI.array[i + 2]); }
    const g = shell({ position: oP }, new THREE.BufferAttribute(new Uint16Array(keep), 1)), o = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ shadowSide: THREE.DoubleSide })); o.scale.setScalar(H.scale - 13); o.frustumCulled = false; o.castShadow = true; group.add(o); o.updateMatrix(); o.matrixAutoUpdate = false;
    g.setDrawRange(0, 0); o.onBeforeShadow = () => g.setDrawRange(0, keep.length); o.onAfterShadow = () => g.setDrawRange(0, 0); return o;
  })();

  // tunnel, skylight shaft, steel
  const index = (n) => { const a = attr(n, 'u2', 1); a.normalized = false; return a; }, rock = wall({ ...shared, tWallN: v(tWallN), tWallC: v(tWallC), uTile: v(new THREE.Vector4(66, 15, 180, 41)) });
  // All of the tunnel is one set of vertices whose triangles lie level by level, chunk by chunk, so neighbours at the same level go in one draw.
  const tP = attr(H.tunnel.pos, 'i2', 4), tU = attr(H.tunnel.uv, 'u2', 2), tT = attr(H.tunnel.tan, 'i1', 4), tI = index(H.tunnel.index), runs = Array.from({ length: 7 }, () => { const o = add(shell({ position: tP, uv: tU, tangent3: tT }, tI), rock); o.receiveShadow = true; return o; });
  const lit = (c) => shell({ position: attr(c.pos, 'i2', 4), normal: attr(c.nrm, 'i1', 4), uv: attr(c.uv, 'u2', 2), lightA: attr(c.la, 'u1', 4), lightB: attr(c.lb, 'u1', 4) }, index(c.index), c.ball);
  const sky = add(lit(H.shaft), shaft({ ...shared, uTileS: v(new THREE.Vector2(34, 7)), uAxis: v(new THREE.Vector3(...K.sun)) })), iron = steel({ ...shared, tSteelC: v(tSteelC), tSteelN: v(tSteelN) }), frames = add(lit(H.steel), iron); frames.receiveShadow = true;

  // lamps
  const gp = new THREE.InterleavedBuffer(raw(H.glass.pos, 'i2'), 4), bulbs = add(shell({ position: new THREE.InterleavedBufferAttribute(gp, 3, 0, true), lamp: new THREE.InterleavedBufferAttribute(gp, 1, 3, true), normal: attr(H.glass.nrm, 'i1', 4) }, index(H.glass.index)), glass({ uState: state }));
  const quads = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(2, 2); quads.setAttribute('position', plane.getAttribute('position')); quads.setIndex(plane.index); quads.setAttribute('at', new THREE.InstancedBufferAttribute(new Float32Array(H.lamps.flatMap((l) => local(l).toArray())), 3)); quads.setAttribute('lamp', new THREE.InstancedBufferAttribute(new Float32Array(H.lamps.map((_, i) => i)), 1)); quads.instanceCount = H.lamps.length;
  const halos = new THREE.Mesh(quads, halo({ uState: state })); halos.frustumCulled = false; halos.renderOrder = 41; group.add(halos);

  // boulders
  const bp = attr(H.boulder.pos, 'i2', 4), bn = attr(H.boulder.nrm, 'i1', 4), bi = index(H.boulder.index), at = raw(H.boulder.at, 'f4'), stones = boulder(shared), M = new THREE.Matrix4(), N = H.boulder.count;
  // the map is dark under the stones themselves, so each takes the light of the ground beside it, and the sun if any of that is sunlit
  const sample = ({ image: { data, width: w, height: h } }, s, a) => {
    const x = Math.floor(((s - H.s[0]) / (H.s[1] - H.s[0])) * w), y = Math.floor((a / (2 * Math.PI)) * h), o = [0, 0, 0, 0], reach = w > 512 ? 3 : 2;
    for (let k = 0; k < 8; k++) { const i = Math.min(w - 1, Math.max(0, x + Math.round(reach * Math.cos(k * 0.785)))), j = (((y + Math.round(reach * Math.sin(k * 0.785))) % h) + h) % h, q = (j * w + i) * 4; for (let c = 0; c < 4; c++) o[c] = c === 3 ? Math.max(o[c], data[q + c]) : o[c] + data[q + c] / 8; }
    return o;
  };
  const lightAt = Array.from({ length: N }, (_, i) => [shared.tMapA, shared.tMapB].map((m) => sample(m.value, at[i * 12 + 10], at[i * 12 + 11])));
  const where = Array.from({ length: N }, (_, i) => new THREE.Vector3(at[i * 12], at[i * 12 + 1], at[i * 12 + 2]).sub(C));
  const heaps = H.boulder.lods.map(([from, count]) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', bp); g.setAttribute('normal', bn); g.setIndex(bi); g.setDrawRange(from, count); for (const n of ['lightA', 'lightB']) g.setAttribute(n, new THREE.InstancedBufferAttribute(new Uint8Array(N * 4), 4, true)); const o = new THREE.InstancedMesh(g, stones, N); o.frustumCulled = false; o.receiveShadow = true; o.count = 0; group.add(o); return o; });
  function strew(eye) {
    for (const h of heaps) h.count = 0;
    for (let i = 0; i < N; i++) {
      const j = i * 12, size = Math.max(at[j + 3], at[j + 4], at[j + 5]), d = where[i].distanceTo(eye); if (d > 90 + 260 * size) continue;
      const h = heaps[d < 60 + 20 * size ? 0 : 1], k = h.count++; M.compose(where[i], QT.set(at[j + 6], at[j + 7], at[j + 8], at[j + 9]), SC.set(at[j + 3], at[j + 4], at[j + 5])); M.toArray(h.instanceMatrix.array, k * 16); h.geometry.attributes.lightA.array.set(lightAt[i][0], k * 4); h.geometry.attributes.lightB.array.set(lightAt[i][1], k * 4);
    }
    for (const h of heaps) for (const a of [h.instanceMatrix, h.geometry.attributes.lightA, h.geometry.attributes.lightB]) a.needsUpdate = true;
  }
  const QT = new THREE.Quaternion(), SC = new THREE.Vector3(), strewn = new THREE.Vector3(Infinity, 0, 0);

  // the beam, a tube in its own axes: x and y across it, z toward the sun
  const R = K.rho + 1.6, TOP = 96, FLOOR = -50, tube = new THREE.CylinderGeometry(R, R, TOP - FLOOR + 20, 40, 1, true).rotateX(Math.PI / 2).translate(0, 0, (TOP + FLOOR - 20) / 2), air = { tDet: v(tDet), uEye: v(new THREE.Vector3()), uSunCol: v(new THREE.Color()), uTime: v(0), uR: v(R), uFade: v(1), uTop: v(TOP), uFloor: v(FLOOR) };
  const ray = new THREE.Mesh(tube, beam(air)), frame = new THREE.Matrix4().makeBasis(new THREE.Vector3(...K.sx), new THREE.Vector3(...K.sy), new THREE.Vector3(...K.sun)); frame.setPosition(local(K.beam)); ray.applyMatrix4(frame); ray.renderOrder = 40; ray.updateMatrix(); ray.matrixAutoUpdate = false; const back = frame.clone().invert(); group.add(ray);

  const eye = new THREE.Vector3(), fwd = new THREE.Vector3(), low = tier.rocks < 0.5 ? 1 : 0, near = tier.rocks < 0.5 ? 0.6 : 1;
  function flicker(t) { const k = Math.floor(t * 17), n = (x) => { const s = Math.sin(x * 127.1) * 43758.5453; return s - Math.floor(s); }, fit = n(Math.floor(t * 0.9)) < 0.45; return fit ? (n(k) < 0.5 ? 0.06 : 0.5 + 0.5 * n(k + 9)) : 0.92 + 0.08 * n(k); }
  function update(dt, t, camPos, camera, place) {
    eye.copy(camPos).sub(C); const l = solid.locate(camPos), S = H.seen, on = l.off < 48, mask = S && on && camera && l.s > S.first && l.s < S.first + S.step * S.mask.length ? S.mask[Math.floor((l.s - S.first) / S.step)] : -1;
    const up = eye.length() - 430, level = Math.min(2, (up < 760 ? 0 : up < 1700 ? 1 : 2) + low);
    faces.forEach((o, k) => { const r = H.outside.ranges[level][k]; o.visible = r[1] > 0 && (mask >> (12 + k) & 1) > 0; o.geometry.setDrawRange(...r); });
    if (camera) camera.getWorldDirection(fwd); let used = 0, last = -1, first = 12, end = -1;
    for (const o of runs) o.visible = false;
    H.tunnel.balls.forEach((b, k) => {
      SC.set(b[0] - camPos.x, b[1] - camPos.y, b[2] - camPos.z); const d = SC.length() - b[3]; if (!(mask >> k & 1) || (camera && SC.dot(fwd) < -b[3])) { last = -1; return; }
      const level = Math.min(2, (d < 60 * near ? 0 : d < 260 * near ? 1 : 2) + low), [from, n] = H.tunnel.lods[level][k]; first = Math.min(first, k); end = k;
      if (level === last) runs[used - 1].geometry.drawRange.count += n; else if (used < runs.length) { const o = runs[used++]; o.visible = true; o.geometry.setDrawRange(from, n); last = level; }
    });
    const some = end >= 0 && eye.length() < 2000; frames.visible = bulbs.visible = some; halos.visible = end >= 0 && eye.length() < 3200; sky.visible = (mask >> 18 & 1) > 0;
    if (some) { const r = H.steel.ranges; frames.geometry.setDrawRange(r[first][0], r[end][0] + r[end][1] - r[first][0]); }
    if (strewn.distanceToSquared(eye) > 144) { strewn.copy(eye); strew(eye); }
    const f = flicker(t); shared.uFlick.value = solid.state.flicker = f; H.lamps.forEach((l, i) => state.value[i].copy(LAMP).multiplyScalar(l[3] ? 0 : 70 * (l[4] ? f : 1)));
    const sun = place.sun; solid.state.sun = [sun.color.r, sun.color.g, sun.color.b].map((c) => c * sun.intensity); air.uSunCol.value.copy(sun.color).multiplyScalar(sun.intensity); air.uTime.value = t; air.uEye.value.copy(eye).applyMatrix4(back);
    const e = air.uEye.value, gap = Math.hypot(e.x, e.y) - R; ray.visible = some && (mask >> 3 & 63) > 0 && gap > 0.5; air.uFade.value = THREE.MathUtils.smoothstep(gap, 0.5, 15) * 0.85 + 0.15 * THREE.MathUtils.smoothstep(gap, 0.5, 4);
  }
  return { group, colliders: [], solid: { free: solid.free, push: solid.push }, enclosed: solid.enclosed, sunVisible: solid.sunVisible, lampLight: solid.lampLight, update };
}
