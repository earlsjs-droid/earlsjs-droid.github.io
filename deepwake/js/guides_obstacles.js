// guides_obstacles.js — the seven hazard kinds (rock, mine, coral, spire, beam, urchin, kelpknot) as instanced lit models
// (one draw call per kind that exists on the track) + one instanced billboard "danger halo / beacon" for far readability.
// Per-instance iData = (phase, hitTime, seed, 0).
import * as THREE from 'three';
import { InstanceWindow, premulBlend, makeQuadGeometry, makeLitMaterial, TAU, fin, clamp } from './guides_util.js';
import { buildObstacleModels } from './guides_models.js';

const HALO_VS = /* glsl */`
attribute vec4 iData;
attribute vec4 iSize;      // x radius, y kind weight, z, w
uniform float uTime;
varying vec2 vUv;
varying vec4 vData;
varying float vDist;
varying float vHit;
void main() {
	mat4 M = modelMatrix * instanceMatrix;
	vec3 c = M[3].xyz;
	float d = length(c - cameraPosition);
	float hitAge = uTime - iData.y;
	float hit = (iData.y > -500.0 && hitAge >= 0.0 && hitAge < 1.0) ? exp(-hitAge * 5.0) : 0.0;
	float sz = iSize.x * (3.6 + 1.6 * hit) * max(1.0, d * 0.0058);
	vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
	vec3 u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
	vec3 wp = c + (r * position.x + u * position.y) * sz;
	vUv = position.xy; vData = iData; vDist = d; vHit = hit;
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
const HALO_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform float uFar;
uniform float uFogK;
uniform float uReduce;
uniform vec3 uDanger;
uniform float uDark;
varying vec2 vUv;
varying vec4 vData;
varying float vDist;
varying float vHit;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	float ph = vData.x * 6.2831853;
	float pulse = 0.72 + 0.28 * sin(uTime * 6.6 + ph) * (1.0 - 0.7 * uReduce);
	float glow = exp(-r2 * 7.0) * 0.55;
	float core = exp(-r2 * 70.0) * 1.25;
	// thin warning ring that "rings out" slowly: reads as a hazard marker, not a light
	float rr = sqrt(r2);
	float wring = exp(-pow((rr - 0.52 - 0.06 * sin(uTime * 2.0 + ph)) * 11.0, 2.0)) * 0.32;
	vec3 col = uDanger * (glow + core + wring) * pulse;
	col = mix(col, vec3(3.0, 2.2, 1.8) * (glow + core), vHit * 0.8);
	float att = exp(-uDensity * vDist * uFogK) * (1.0 - smoothstep(uFar * 0.8, uFar, vDist)) * smoothstep(14.0, 75.0, vDist);
	// bright biomes: the glow also darkens the water behind it, so the beacon pops against turquoise
	float a = clamp(uDark * (glow * 0.9 + core * 0.45 + wring * 0.9) * pulse * att, 0.0, 0.68);
	gl_FragColor = vec4(col * 1.6 * att, a);
}
`;

export const OBSTACLE_KINDS = ['rock', 'mine', 'coral', 'spire', 'beam', 'urchin', 'kelpknot'];

export function createObstacles(env) {
  const { ctx, shared, track, course, L, uw, biome } = env;
  const obs = course.obstacles || [];
  const N = obs.length;
  const tf = track.frameAt(0);
  const q = new THREE.Quaternion(), qa = new THREE.Quaternion(), m4 = new THREE.Matrix4(), bas = new THREE.Matrix4();
  const px = new THREE.Vector3(), sc = new THREE.Vector3(), ax = new THREE.Vector3();
  const models = buildObstacleModels(biome, env.quality);

  // per-obstacle world matrix (orientation: frame basis, roll by `rot` about the tangent, small deterministic tilt)
  const worldMats = new Float32Array(Math.max(N, 1) * 16);
  const hData = new Float32Array(Math.max(N, 1) * 4);       // (phase, hitT, seed, 0) master per obstacle
  const hSize = new Float32Array(Math.max(N, 1) * 4);
  for (let i = 0; i < N; i++) {
    const o = obs[i];
    track.frameAt(o.s, tf);
    px.set(tf.pos.x + tf.right.x * o.u + tf.up.x * o.v, tf.pos.y + tf.right.y * o.u + tf.up.y * o.v, tf.pos.z + tf.right.z * o.u + tf.up.z * o.v);
    bas.makeBasis(tf.right, tf.up, ax.copy(tf.tangent).negate());
    q.setFromRotationMatrix(bas);
    qa.setFromAxisAngle(ax.set(0, 0, 1), fin(o.rot, 0));                     // roll in the cross-section (local Z = -tangent)
    q.multiply(qa);
    qa.setFromAxisAngle(ax.set(1, 0, 0), (Math.sin(i * 12.9898) * 0.5) * 0.9);   // deterministic tilt
    q.multiply(qa);
    const mdl = models[o.kind] || models.rock;
    const k = fin(o.r, 2) * (mdl.scale || 1);
    m4.compose(px, q, sc.set(k, k, k));
    m4.toArray(worldMats, i * 16);
    hData[i * 4] = ((i * 0.7548776662) % 1); hData[i * 4 + 1] = -1000; hData[i * 4 + 2] = ((i * 0.569840296) % 1); hData[i * 4 + 3] = 0;
    hSize[i * 4] = fin(o.r, 2);
  }

  // ---- per-kind windows ----
  const kindWins = {};
  const idInKind = new Int32Array(Math.max(N, 1)).fill(-1);
  const group = env.group;
  for (const kind of OBSTACLE_KINDS) {
    const ids = [];
    for (let i = 0; i < N; i++) if (obs[i].kind === kind) ids.push(i);
    if (!ids.length) continue;
    const mdl = models[kind];
    const n = ids.length;
    const mats = new Float32Array(n * 16), data = new Float32Array(n * 4);
    const items = ids.map((id, j) => {
      mats.set(worldMats.subarray(id * 16, id * 16 + 16), j * 16);
      data.set(hData.subarray(id * 4, id * 4 + 4), j * 4);
      idInKind[id] = j;
      return { s: obs[id].s, id };
    });
    const mat = makeLitMaterial(shared, uw, biome, { instanced: true, flat: mdl.flat, anim: mdl.anim, cracks: mdl.cracks, blinklights: mdl.blinklights, fogK: 0.5, lift: clamp(0.4 - 0.4 * fin(biome.light && biome.light.ambientIntensity, 0.9), 0.0, 0.25) });
    const win = new InstanceWindow({ items, mats, attrs: { iData: { size: 4, array: data } }, L, geometry: mdl.geo, material: mat, name: 'guides:obs:' + kind, renderOrder: 4 });
    win.setExtent(env.ahead, 50);
    group.add(win.mesh);
    kindWins[kind] = { win, data, ids, mat };
  }

  // ---- halos ----
  const quad = makeQuadGeometry();
  const haloMat = premulBlend(new THREE.ShaderMaterial({
    vertexShader: HALO_VS, fragmentShader: HALO_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFar: shared.uFar, uReduce: shared.uReduce, uFogK: { value: 0.3 },
      uDanger: { value: new THREE.Color((biome.palette && biome.palette.accent2) || '#ff4d6d') },
      uDark: { value: clamp((fin(biome.light && biome.light.sunIntensity, 1.5) - 0.9) / 1.7, 0, 1) },
    },
  }));
  const haloWin = new InstanceWindow({ items: obs, mats: worldMats, attrs: { iData: { size: 4, array: hData }, iSize: { size: 4, array: hSize } }, L, geometry: quad, material: haloMat, name: 'guides:obsHalos', renderOrder: 22 });
  haloWin.setExtent(env.ahead, 50);
  group.add(haloWin.mesh);

  return {
    kindWins, haloWin,
    update(playerS) {
      for (const k in kindWins) kindWins[k].win.update(playerS);
      haloWin.update(playerS);
    },
    hit(id, time) {
      if (!(id >= 0 && id < N)) return;
      hData[id * 4 + 1] = time;
      haloWin.touch(id);
      const kw = kindWins[obs[id].kind];
      if (kw) { const j = idInKind[id]; kw.data[j * 4 + 1] = time; kw.win.touch(j); }
    },
    reset() {
      for (let i = 0; i < N; i++) hData[i * 4 + 1] = -1000;
      for (const k in kindWins) { const kw = kindWins[k]; for (let j = 0; j < kw.ids.length; j++) kw.data[j * 4 + 1] = -1000; kw.win.touchAll(); }
      haloWin.touchAll();
    },
    setQuality(q) {
      const m2 = buildObstacleModels(biome, q);
      for (const k in kindWins) kindWins[k].win.swapGeometry(m2[k].geo);
      const doLow = q === 0;
      for (const k in kindWins) kindWins[k].mat.uniforms.uFogK.value = 0.5;
      haloMat.uniforms.uFogK.value = doLow ? 0.34 : 0.3;
    },
    dispose() {
      for (const k in kindWins) { kindWins[k].win.dispose(); kindWins[k].mat.dispose(); }
      haloWin.dispose(); haloMat.dispose();
    },
  };
}
