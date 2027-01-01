// Asteroid fields: real scanned bodies, instanced per shape and level of detail, plus chips tumbling round the camera.
// What never changes about a rock sits in a texture; each frame only says which rocks are drawn and at which level.
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { CLEAR_RADIUS } from './config.js';
import { MOUTHS } from './track.js';
import { layoutField, collidersFor, rotate } from './rocks_field.js';
import { unpack, buildNear, SLIDE } from './rocks_mesh.js';

const SHADOW_HALF = 420, SHADOW_AHEAD = 0.75, SHADOW_DEPTH = 1600;      // the sun's shadow box in places.js
const ERR = [0, 0.0075, 0.0042, 0.0042, 0.0045, 0.0045];                // largest silhouette error a level may show, as a fraction of half the view height
const RUBBLE = ['bennu', 'itokawa', 'eros', 'knuckle', 'block'];        // these wear boulder-strewn regolith at the coarse detail scale, the rest fractured rock
const NEAR_SIZE = 60, ROW = 256, TEXELS = 5;                            // bodies this large get the near mesh; rocks per row and texels per rock in the data texture

// ---------------------------------------------------------------- loading (shared by all places)
const shared = new WeakMap();
function loadRocks(assets) {
  if (!shared.has(assets)) shared.set(assets, (async () => {
    const [bin, nrm, alb, det] = await Promise.all([assets.buffer('assets/rocks/rocks.bin'), assets.texture('assets/rocks/normal_ao.ktx2'),
      assets.texture('assets/rocks/albedo.ktx2', { srgb: true }), assets.texture('assets/rocks/detail.ktx2', { repeat: true }), MeshoptDecoder.ready]);
    return { shapes: unpack(bin, MeshoptDecoder), nrm, alb, det, uTime: { value: 0 }, uEye: { value: new THREE.Vector3() } };
  })());
  return shared.get(assets);
}
// GPU buffers of a shape, made once for all places; the near mesh replaces the stored vertices and keeps their numbering.
function dress(shape, near) {
  if (near && !shape.lods[0]) { buildNear(shape); shape.attributes = null; }
  shape.attributes ??= { position: new THREE.BufferAttribute(shape.pos, 4, true), normal: new THREE.BufferAttribute(shape.nrm, 4, true), uv: new THREE.BufferAttribute(shape.uv, 2, true), ...(shape.slide && { slide: new THREE.BufferAttribute(shape.slide, 4, true) }) };
  for (const l of shape.lods) if (l) l.attribute ??= new THREE.BufferAttribute(l.index, 1);
}

// ---------------------------------------------------------------- shading
// Airless regolith: half Lommel-Seeliger, half Lambert (no limb darkening, a hard terminator), with the baked and tiled
// cavity maps also closing off grazing sunlight so pits stay black.
const LIGHT = /* glsl */`
float rockCavity = 1.0; vec3 rockSmooth = vec3(0.0, 0.0, 1.0);
float lunar(vec3 n, vec3 l, vec3 v) {
  float nl = saturate(dot(n, l)), nv = max(dot(n, v), 0.16), open = 2.0 * rockCavity * rockCavity;
  float f = nl * mix(1.0, min(2.0 / (nl + nv), 1.9), 0.42);
  return f * saturate(nl + open - 1.0) * smoothstep(-0.10, 0.10, dot(rockSmooth, l));
}
void RE_Direct_Rock(const in IncidentLight directLight, const in vec3 p, const in vec3 n, const in vec3 v, const in vec3 cn, const in LambertMaterial material, inout ReflectedLight r) {
  r.directDiffuse += lunar(n, directLight.direction, v) * directLight.color * BRDF_Lambert(material.diffuseColor);
}
#undef RE_Direct
#define RE_Direct RE_Direct_Rock
`;
// The shadow box is small next to the field: fade its edge so shadows do not switch on at a line.
const lightsBegin = THREE.ShaderChunk.lights_fragment_begin.replace(/directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap.*?: 1\.0;/s, (m) => `
  if (receiveShadow) {
    vec2 e = abs(vDirectionalShadowCoord[ i ].xy - 0.5); float edge = smoothstep(0.5, 0.42, max(e.x, e.y));
    if (edge > 0.0) { ${m.replace('directLight.color *= ( directLight.visible && receiveShadow ) ?', 'float sh =').replace(/: 1\.0;$/, ';')} directLight.color *= mix(1.0, sh, edge); }
  }`);

// aInst: which rock, which level, the distance at which that level gives way to the next, the distance at which the rock is too small to draw.
const PLACE = /* glsl */`#include <common>
  in vec4 aInst, slide; uniform highp sampler2D tRock; uniform vec3 uEye; uniform float uTime;
  vec3 spun(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  vec4 rockData[5];
  vec4 rockTurn;
  void findRock() {
    int id = int(aInst.x); for (int k = 0; k < 5; k++) rockData[k] = texelFetch(tRock, ivec2((id % ${ROW}) * ${TEXELS} + k, id / ${ROW}), 0);
    vec4 b = rockData[1]; float a = 0.5 * mod(rockData[2].w * uTime, 6.2831853); vec4 s = vec4(rockData[2].xyz * sin(a), cos(a));
    rockTurn = vec4(b.w * s.xyz + s.w * b.xyz + cross(b.xyz, s.xyz), b.w * s.w - dot(b.xyz, s.xyz));
  }
  vec3 rockLocal() {
    float d = distance(uEye, rockData[0].xyz), r = max(rockData[3].x, max(rockData[3].y, rockData[3].z));
    float level = abs(slide.w * 32767.0 - aInst.y) < 0.5 ? smoothstep(0.74, 1.0, d / aInst.z) : 0.0;
    return (position + slide.xyz * (${SLIDE} * level)) * rockData[3].xyz * clamp((aInst.w / max(d - 0.6 * r, 1.0) - 1.0) * 1.5, 0.0, 1.0);
  }`;

function rockMaterial(R, tRock) {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { tNrm: { value: R.nrm }, tAlb: { value: R.alb }, tDet: { value: R.det }, tRock: { value: tRock }, uTime: R.uTime, uEye: R.uEye });
    s.vertexShader = s.vertexShader.replace('#include <common>', PLACE + `
      out vec3 vAt, vObj, vInv, vR0, vR1, vR2; out vec4 vTint, vInfo;`)
      .replace('#include <beginnormal_vertex>', 'findRock(); vec3 rs = rockData[3].xyz; vec3 objectNormal = spun(rockTurn, normalize(normal / rs));')
      .replace('#include <begin_vertex>', `vec3 local = rockLocal(), transformed = rockData[0].xyz + spun(rockTurn, local);
      vAt = vec3(uv, floor(rockData[0].w)); vObj = local; vInv = (rs.x + rs.y + rs.z) / (3.0 * rs); vTint = vec4(rockData[4].rgb, fract(rockData[4].w)); vInfo = vec4(floor(rockData[4].w), fract(rockData[0].w), rockData[2].w, rs.x * 0.42);
      vInfo.w = clamp(vInfo.w, 1.6, 52.0); mat3 rv = mat3(viewMatrix); vR0 = rv * spun(rockTurn, vec3(1, 0, 0)); vR1 = rv * spun(rockTurn, vec3(0, 1, 0)); vR2 = rv * spun(rockTurn, vec3(0, 0, 1));`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      uniform highp sampler2DArray tNrm, tAlb, tDet;
      #define DET ${R.det.image.width.toFixed(1)}
      in vec3 vAt, vObj, vInv, vR0, vR1, vR2; in vec4 vTint, vInfo;`)
      .replace('#include <lights_lambert_pars_fragment>', '#include <lights_lambert_pars_fragment>\n' + LIGHT)
      .replace('#include <lights_fragment_begin>', lightsBegin)
      .replace('#include <normal_fragment_maps>', /* glsl */`
      float layer = floor(vAt.z + 0.5); mat3 rot = mat3(vR0, vR1, vR2); vec3 ns = normalize(normal * rot);
      // Tiled detail in metres at two scales. The surface normal picks the nearest of 26 fixed projection directions (faces,
      // edges and corners of a cube) and the two best are blended, which keeps stretching under 20%. The level of
      // detail comes from the position, which is continuous where the chosen direction is not.
      vec3 a = abs(ns), sg = vec3(ns.x < 0.0 ? -1.0 : 1.0, ns.y < 0.0 ? -1.0 : 1.0, ns.z < 0.0 ? -1.0 : 1.0);
      vec3 mx = a.x >= a.y && a.x >= a.z ? vec3(1, 0, 0) : a.y >= a.z ? vec3(0, 1, 0) : vec3(0, 0, 1), mn = a.x < a.y && a.x < a.z ? vec3(1, 0, 0) : a.y < a.z ? vec3(0, 1, 0) : vec3(0, 0, 1);
      float hi = dot(a, mx), lo = dot(a, mn), mid = a.x + a.y + a.z - hi - lo; vec3 w3 = vec3(hi - mid, (mid - lo) * 1.4142, lo * 1.7320); w3 -= min(w3.x, min(w3.y, w3.z));
      vec3 face = sg * mx, edge = sg * (1.0 - mn) * 0.70711, corner = sg * 0.57735, D0, D1; vec2 w;
      if (w3.x <= w3.y && w3.x <= w3.z) { D0 = edge; D1 = corner; w = w3.yz; } else if (w3.y <= w3.z) { D0 = face; D1 = corner; w = w3.xz; } else { D0 = face; D1 = edge; w = w3.xy; }
      w *= w * w; w = (w + 1e-5) / (w.x + w.y + 2e-5);
      const vec3 H = vec3(0.36, 0.48, 0.80); vec3 U0 = normalize(cross(D0, H)), V0 = cross(D0, U0), U1 = normalize(cross(D1, H)), V1 = cross(D1, U1);
      vec3 dx = dFdx(vObj), dy = dFdy(vObj); float px = sqrt(max(length(dx) * length(dy), 1e-12)), tile = vInfo.w, lodA = log2(px * DET / tile) - 0.4, lodB = lodA + 3.0;
      vec3 q = vObj / tile; vec2 q0 = vec2(dot(q, U0), dot(q, V0)) + vTint.w * 7.31, q1 = vec2(dot(q, U1), dot(q, V1)) + vTint.w * 3.17;
      vec4 d0 = textureLod(tDet, vec3(q0, vInfo.x), lodA), d1 = textureLod(tDet, vec3(q1, vInfo.x), lodA);
      // broad patches of ponded dust where the relief dies away
      float pond = sin(dot(q, vec3(2.9, 1.3, -1.9)) + 2.4 * sin(dot(q, vec3(-1.1, 2.3, 1.7)) + vTint.w * 40.0)), rough = 0.55 + 0.75 * smoothstep(-0.7, 0.5, pond);
      vec2 s0 = d0.xy * 3.0 - 1.5, s1 = d1.xy * 3.0 - 1.5, tc = w.x * d0.zw + w.y * d1.zw; float near = 1.0 - smoothstep(4.5, 6.5, lodB);
      if (near > 0.0) {
        vec4 e0 = textureLod(tDet, vec3(q0 * 8.0 + 0.37, 2.0), lodB), e1 = textureLod(tDet, vec3(q1 * 8.0 + 0.37, 2.0), lodB);
        s0 += (e0.xy * 3.0 - 1.5) * near; s1 += (e1.xy * 3.0 - 1.5) * near; tc *= mix(vec2(1.0), (w.x * e0.zw + w.y * e1.zw) * vec2(2.0, 1.15), near);
      }
      vec3 g = ((U0 * s0.x + V0 * s0.y) * w.x + (U1 * s1.x + V1 * s1.y) * w.y) * rough;
      // the baked maps are looked up through the fine relief, which gives their soft texels a ragged edge up close
      vec2 at = vAt.xy + (w.x * s0 + w.y * s1) * (0.0011 * smoothstep(2.5, 0.0, lodA));
      vec4 baked = texture(tNrm, vec3(at, layer), mix(1.0, -0.6, smoothstep(-0.4, 2.5, lodA))); vec3 tone = texture(tAlb, vec3(at, layer)).rgb * 2.0, nb = normalize((baked.xyz * 2.0 - 1.0) * vInv); nb = normalize(ns + (nb - ns) * mix(1.05, 1.5, smoothstep(0.0, 5.0, lodA)));
      vec3 no = normalize(nb - (g - nb * dot(nb, g)));
      float cav = min(1.0, tc.y * 1.1); diffuseColor.rgb = vTint.rgb * tone * clamp(tc.x * 2.0, 0.45, 1.6);
      // water frost lies in the hollows and on the side that stays cold, in patches whose edges follow the relief
      if (vInfo.y > 0.004) {
        float cold = 0.55 * sin(dot(q, vec3(1.7, -1.2, 0.9)) + 1.9 * sin(dot(q, vec3(0.8, 1.6, -1.3)) + vTint.w * 23.0)) + 0.5 * dot(nb, vec3(0.48, 0.60, -0.64)) + 0.9 * (0.75 - baked.a) + 0.5 * (0.8 - cav) + 0.35 * (tone.g - 1.0);
        float ice = smoothstep(-0.07, 0.11, cold + vInfo.y * 2.2 - 1.3); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.38, 0.41, 0.44) * mix(0.72, 1.28, tc.x) * mix(0.7, 1.0, cav), ice); no = normalize(mix(no, nb, ice * 0.25));
      }
      rockSmooth = normalize(rot * mix(ns, nb, 0.5)); normal = normalize(rot * no);
      rockCavity = saturate(baked.a + (cav - 0.85) * 0.8 * smoothstep(1.0, 0.7, baked.a) + 0.04) * mix(0.6, 1.0, cav);`)
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= rockCavity * baked.a;');
  };
  m.customProgramCacheKey = () => 'rock';
  return m;
}
function shadowMaterial(R, tRock) {
  const m = new THREE.MeshDepthMaterial();
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { tRock: { value: tRock }, uTime: R.uTime, uEye: R.uEye });
    s.vertexShader = s.vertexShader.replace('#include <common>', PLACE).replace('#include <begin_vertex>', 'findRock(); vec3 transformed = rockData[0].xyz + spun(rockTurn, rockLocal());');
  };
  m.customProgramCacheKey = () => 'rockShadow';
  return m;
}

// Chips tumble and drift in a box that wraps round the camera, so a fixed number always fills the view.
const mulberry = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function createChips(s, { count, albedo, tint }, box, out) {
  const g = new THREE.InstancedBufferGeometry(), r = mulberry(91), at = new Float32Array(count * 4), sp = new Float32Array(count * 4), c = new Float32Array(count);
  g.setAttribute('position', s.attributes.position); g.setAttribute('normal', s.attributes.normal); g.setIndex(s.lods.at(-1).attribute); g.instanceCount = count;
  for (let i = 0; i < count; i++) {
    at.set([r(), r(), r(), 0.035 * (1 - r() * (1 - 18 ** -1.5)) ** (-1 / 1.5)], i * 4);
    const z = r() * 2 - 1, a = r() * 6.2832, q = Math.sqrt(1 - z * z); sp.set([q * Math.cos(a), q * Math.sin(a), z, (r() - 0.5) * 3], i * 4);
    c[i] = albedo[0] + (albedo[1] - albedo[0]) * r();
  }
  g.setAttribute('aAt', new THREE.InstancedBufferAttribute(at, 4)); g.setAttribute('aSpin', new THREE.InstancedBufferAttribute(sp, 4)); g.setAttribute('aTone', new THREE.InstancedBufferAttribute(c, 1));
  const u = { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uBox: { value: box }, uOut: { value: new THREE.Vector3(...out) } }, m = new THREE.MeshLambertMaterial({ color: tint, flatShading: true });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
      in vec4 aAt, aSpin; in float aTone; uniform vec3 uCam, uOut; uniform float uTime, uBox; out float vTone;
      vec3 turn(vec3 p, vec3 k, float a) { float c = cos(a), s = sin(a); return p * c + cross(k, p) * s + k * dot(k, p) * (1.0 - c); }`)
      .replace('#include <beginnormal_vertex>', 'float ang = aAt.x * 40.0 + uTime * aSpin.w; vec3 objectNormal = turn(normal, aSpin.xyz, ang); vTone = aTone;')
      .replace('#include <begin_vertex>', `vec3 home = (fract(aAt.xyz - uCam / uBox + aSpin.zxy * uTime * 0.0016) - 0.5) * uBox + uCam;
      float far = distance(home, uCam), size = aAt.w * smoothstep(0.5, 0.36, far / uBox) * smoothstep(3.0, 9.0, far) * smoothstep(${CLEAR_RADIUS}.0, ${CLEAR_RADIUS + 60}.0, min(length(home), distance(home, uOut)));
      vec3 transformed = home + turn(position, aSpin.xyz, ang) * size;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nin float vTone;').replace('#include <lights_lambert_pars_fragment>', '#include <lights_lambert_pars_fragment>\n' + LIGHT)
      .replace('#include <normal_fragment_maps>', 'rockSmooth = normal; diffuseColor.rgb *= vTone;');
  };
  m.customProgramCacheKey = () => 'chip';
  const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.renderOrder = 7; mesh.matrixAutoUpdate = false;
  return { mesh, u };
}

// ---------------------------------------------------------------- the field
// The rocks of one shape at one level, drawn in one call.
class Batch {
  constructor(shape, level, material, caster) {
    const g = this.geometry = new THREE.InstancedBufferGeometry(); for (const k in shape.attributes) g.setAttribute(k, shape.attributes[k]);
    g.setIndex(shape.lods[level].attribute); this.n = 0; this.room(16);
    const m = this.mesh = new THREE.Mesh(g, caster ? new THREE.MeshBasicMaterial() : material); m.frustumCulled = false; m.matrixAutoUpdate = false; m.renderOrder = 1 + level; m.visible = false;
    if (caster) { m.customDepthMaterial = material; m.castShadow = true; m.onBeforeShadow = () => { g.instanceCount = this.n; }; m.onAfterShadow = () => { g.instanceCount = 0; }; g.instanceCount = 0; }      // drawn in the shadow pass only
    else m.receiveShadow = true;
    this.caster = caster;
  }
  room(cap) {
    const old = this.inst; if (old) this.geometry.dispose();
    this.inst = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage); if (old) this.inst.array.set(old.array); this.geometry.setAttribute('aInst', this.inst); this.cap = cap;
  }
  push(id, level, until, gone) { if (this.n === this.cap) this.room(this.cap * 2); const a = this.inst.array, o = this.n++ * 4; a[o] = id; a[o + 1] = level; a[o + 2] = until; a[o + 3] = gone; }
  flush() {
    this.mesh.visible = this.n > 0; if (!this.caster) this.geometry.instanceCount = this.n; if (!this.n) return;
    this.inst.clearUpdateRanges(); this.inst.addUpdateRange(0, this.n * 4); this.inst.needsUpdate = true;
  }
}

const CHIPS = { A: { count: 2200, albedo: [0.05, 0.17], tint: 0xffe9d2 }, B: { count: 260, albedo: [0.2, 0.4], tint: 0xffffff }, C: { count: 1500, albedo: [0.04, 0.3], tint: 0xf4f7ff } };

export async function createRocks(id, { tier, assets, sunDir }) {
  const R = await loadRocks(assets), shapes = R.shapes.filter((s) => s.name !== 'chip'), chip = R.shapes.at(-1), group = new THREE.Group();
  const rocks = layoutField(id, shapes, tier.rocks), colliders = collidersFor(id, rocks, shapes);
  const data = new Float32Array(ROW * TEXELS * Math.ceil(rocks.length / ROW) * 4), tRock = new THREE.DataTexture(data, ROW * TEXELS, Math.ceil(rocks.length / ROW), THREE.RGBAFormat, THREE.FloatType); tRock.needsUpdate = true;
  const free = [];
  rocks.forEach((r, i) => {
    r.id = i; [r.x, r.y, r.z] = r.pos; r.minPx = r.parent ? 0.006 : 0.0011; r.near = r.r > NEAR_SIZE && !r.far; r.loose = null; r.level = -1;
    const macro = RUBBLE.includes(shapes[r.shape].name) && r.r > 12 ? 0 : 1; data.set([...r.pos, r.shape + r.frost * 0.99, ...r.quat, ...r.axis, r.spin, ...r.scale, 0, ...r.color, macro + r.seed * 0.99], i * TEXELS * 4);
    if (r.parent) (r.parent.loose ??= []).push(r); else free.push(r);
  });
  shapes.forEach((s, i) => dress(s, rocks.some((r) => r.near && r.shape === i))); dress(chip, false);
  const surface = rockMaterial(R, tRock), shade = shadowMaterial(R, tRock), make = (caster) => shapes.map((s, i) => s.lods.map((l, k) => (l && rocks.some((r) => r.shape === i && (k || r.near)) ? new Batch(s, k, caster ? shade : surface, caster) : null)));
  const batches = make(false), casters = make(true), all = [...batches, ...casters].flat().filter(Boolean); for (const b of all) group.add(b.mesh);
  const chips = createChips(chip, { ...CHIPS[id], count: Math.round(CHIPS[id].count * tier.debris) }, 240, MOUTHS[id].out); group.add(chips.mesh);

  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), ball = new THREE.Sphere(), last = new THREE.Vector3(Infinity, 0, 0), fwd = new THREE.Vector3(), lastFwd = new THREE.Vector3(), lastSun = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), box = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
  let age = 0, zoom = 1, culls = false, sunny = true, time = 0; const q = [0, 0, 0, 1], v = [0, 0, 0];

  // Distance at which a rock's level k is handed over to the next coarser one.
  const reach = (r, L, k) => (k < L.length - 1 ? r.r * (0.6 + (zoom * L[k + 1].err) / (ERR[k + 1] * (r.parent ? 1.25 : 1))) : 1e9);
  function visit(r, cam) {
    const dx = r.x - cam.x, dy = r.y - cam.y, dz = r.z - cam.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz), gone = (zoom * r.r) / r.minPx;
    if (r.loose) {
      const gap = Math.max(1, d - r.r * 1.05);
      for (let i = 0; i < r.loose.length; i++) { const b = r.loose[i]; if (zoom * b.r < b.minPx * gap) break; if ((b.x - r.x) * dx + (b.y - r.y) * dy + (b.z - r.z) * dz < 0.35 * d * r.r) visit(b, cam); }      // not those round the back
    }
    if (d - r.r * 0.6 > gone) return;
    const L = shapes[r.shape].lods; let k = r.near ? 0 : 1, until; while ((until = reach(r, L, k)) + 10 < d) k++;      // a little early on the way in, when both look the same
    if (sunny && !r.far && (r.r > 10 || (r.r > 1.8 && d < 200 + 25 * r.r))) {
      const x = r.x - box.x, y = r.y - box.y, z = r.z - box.z, e = SHADOW_HALF + r.r + 12, deep = x * sunDir.x + y * sunDir.y + z * sunDir.z;
      if (deep > -800 && deep < SHADOW_DEPTH + r.r && Math.abs(x * right.x + y * right.y + z * right.z) < e && Math.abs(x * up.x + y * up.y + z * up.z) < e)
        casters[r.shape][r.r < 10 ? 5 : r.r < 38 ? 4 : r.r < 75 ? 3 : Math.min(2, Math.max(1, k))].push(r.id, 9, 1e9, gone);
    }
    if (culls) { ball.center.set(r.x, r.y, r.z); ball.radius = r.r + 8 + d * 0.05; if (!frustum.intersectsSphere(ball)) return; }
    batches[r.shape][k].push(r.id, k, until, gone);
  }
  // colliders of a spinning rock turn with it
  function turn(r) {
    const a = (r.spin * time) % 6.2831853, s = Math.sin(a / 2), c = Math.cos(a / 2), [x, y, z, w] = r.quat, [i, j, k] = r.axis;
    q[0] = w * i * s + c * x + (y * k - z * j) * s; q[1] = w * j * s + c * y + (z * i - x * k) * s; q[2] = w * k * s + c * z + (x * j - y * i) * s; q[3] = w * c - (x * i + y * j + z * k) * s;
    for (const b of r.balls) { rotate(q, b.at, v); b.ball.x = r.x + v[0]; b.ball.y = r.y + v[1]; b.ball.z = r.z + v[2]; }
  }
  const turning = free.filter((r) => r.balls && r.spin);

  function update(dt, t, camPos, camera, place) {
    R.uTime.value = time = t; R.uEye.value.copy(camPos); age += dt; sunny = (place?.sunLevel ?? 1) > 0.002;
    chips.mesh.visible = !!camera; chips.u.uCam.value.copy(camPos); chips.u.uTime.value = t;
    if (camera) camera.getWorldDirection(fwd); else fwd.set(0, 0, 0);
    const z = camera ? camera.projectionMatrix.elements[5] : 1;
    // the lists are made with some room to spare, and again once the camera has used it up
    if (camera && culls && age < 0.25 && last.distanceToSquared(camPos) < 16 && fwd.dot(lastFwd) > 0.9997 && Math.abs(z / zoom - 1) < 0.01 && lastSun.distanceToSquared(sunDir) < 1e-5) return;
    age = 0; zoom = z; culls = !!camera; last.copy(camPos); lastFwd.copy(fwd); lastSun.copy(sunDir);
    if (camera) frustum.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    right.crossVectors(Y, sunDir).normalize(); up.crossVectors(sunDir, right); box.copy(camPos).addScaledVector(fwd, SHADOW_HALF * SHADOW_AHEAD);
    for (let i = 0; i < all.length; i++) all[i].n = 0;
    for (let i = 0; i < free.length; i++) visit(free[i], camPos);
    for (let i = 0; i < all.length; i++) all[i].flush();
    for (let i = 0; i < turning.length; i++) { const r = turning[i]; if (Math.abs(r.z - camPos.z) < 500 + r.r) turn(r); }
  }
  return { group, colliders, update };
}
