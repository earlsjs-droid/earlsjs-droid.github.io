// env_vents.js — hydrothermal vents: black-smoker chimneys on the seabed near the corridor, glowing orange/red
// plumes rising from them (GPU-animated additive billboards, no real lights), and warm light pools on the floor.
// Placed along 'vents' sections of the track (plus a scatter elsewhere, scaled by biome.features.vents).
import { clamp, lerp } from './config.js';
import { TrackFrame } from './track.js';
import { getFloraPlan } from './flora_plan.js';
import { getOccupancy } from './flora_occ.js';

const PLUME_COUNT = [14, 26, 40];     // particles per vent by quality
const MAX_VENTS = 56;

const PLUME_VERT = /* glsl */`
attribute vec2 aCorner;
attribute vec4 aV;        // base xyz, plume height
attribute vec4 aS;        // seed1, seed2, particle index (0 = core glow), vent scale
uniform float uTime;
uniform float uVis;
uniform vec3 uWind;
varying vec2 vUv;
varying vec4 vCol;
varying vec2 vSeed;
void main() {
	vSeed = aS.xy;
	float core = step(aS.z, 0.0001);
	float rate = 0.05 + 0.025 * aS.x;
	float a = fract(uTime * rate + aS.x * 7.13 + aS.z);
	float Hp = aV.w;
	float h = pow(a, 0.82) * Hp;
	float sp = (0.35 + a * Hp * 0.11) * aS.w;
	float ang = aS.y * 6.2831 + a * 2.2 + sin(uTime * 0.4 + aS.x * 20.0);
	vec3 off = vec3(cos(ang), 0.0, sin(ang)) * sp * (0.25 + 0.75 * fract(aS.y * 13.7));
	off += uWind * (a * a * Hp * 0.22);
	off.x += sin(h * 0.17 + uTime * 0.9 + aS.y * 30.0) * 0.9 * a;
	off.z += cos(h * 0.15 + uTime * 0.7 + aS.x * 30.0) * 0.9 * a;
	vec3 wp = aV.xyz + vec3(0.0, 0.6 + h, 0.0) + off;
	float size = mix(2.4, 9.0, pow(a, 0.6)) * aS.w;
	float fl = 0.88 + 0.12 * sin(uTime * 9.0 + aS.x * 50.0) * sin(uTime * 5.3 + aS.y * 40.0);
	// colour ramp: white-hot -> orange -> red -> dim mineral smoke
	vec3 hot = vec3(1.0, 0.78, 0.42), org = vec3(1.0, 0.36, 0.07), red = vec3(0.78, 0.09, 0.05), dark = vec3(0.07, 0.10, 0.17);
	vec3 col = mix(hot, org, smoothstep(0.0, 0.14, a));
	col = mix(col, red, smoothstep(0.10, 0.45, a));
	col = mix(col, dark, smoothstep(0.35, 0.92, a));
	float inten = mix(2.4, 0.5, smoothstep(0.0, 0.4, a));
	float alpha = smoothstep(0.0, 0.03, a) * pow(1.0 - a, 1.7) * 0.2;
	if (core > 0.5) {
		wp = aV.xyz + vec3(0.0, 1.1 * aS.w, 0.0);
		size = (5.5 + 1.2 * sin(uTime * 3.1 + aS.x * 30.0)) * aS.w;
		col = vec3(1.0, 0.42, 0.10); inten = 2.6; alpha = 0.85 * fl;
	}
	vec4 vp = viewMatrix * vec4(wp, 1.0);
	float d = length(vp.xyz);
	float vis = 1.0 - smoothstep(uVis * 0.6, uVis * 1.05, d);
	float nearF = smoothstep(1.5, 6.0, d);
	vCol = vec4(col * inten, alpha * vis * nearF * fl);
	vp.xy += aCorner * size * 0.5;
	vUv = aCorner;
	gl_Position = projectionMatrix * vp;
	if (vCol.a <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const PLUME_FRAG = /* glsl */`
uniform sampler2D uNoise;
uniform float uTime;
varying vec2 vUv;
varying vec4 vCol;
varying vec2 vSeed;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	// billowy smoke: noise-modulated disc
	vec2 q = vUv * 0.35 + vSeed * 7.0 + vec2(uTime * 0.02, -uTime * 0.035);
	float n = texture2D(uNoise, q).r * 0.65 + texture2D(uNoise, q * 2.3 + 0.37).g * 0.35;
	float f = exp(-r2 * 2.4) * (1.0 - r2) * mix(0.35, 1.5, smoothstep(0.25, 0.75, n));
	gl_FragColor = vec4(vCol.rgb * (f * vCol.a), 1.0);
}`;

const POOL_VERT = /* glsl */`
attribute vec2 aCorner;
attribute vec4 aV;        // xyz = floor position, w = radius
uniform float uTime;
varying vec2 vUv;
varying float vK;
void main() {
	float fl = 0.85 + 0.15 * sin(uTime * 2.3 + aV.x * 0.37) * sin(uTime * 1.7 + aV.z * 0.29);
	vec3 wp = aV.xyz + vec3(aCorner.x * aV.w, 0.7, aCorner.y * aV.w);
	vUv = aCorner; vK = fl;
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
const POOL_FRAG = /* glsl */`
uniform float uDensity;
varying vec2 vUv;
varying float vK;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	float f = exp(-r2 * 3.4) * (1.0 - r2);
	float dist = 1.0 / gl_FragCoord.w;
	float haze = exp(-uDensity * dist);
	gl_FragColor = vec4(vec3(1.0, 0.30, 0.06) * (f * f * vK * 0.55 * haze), 1.0);
}`;

export function createVents(ctx, shared) {
  const { THREE, scene, track, terrain, biome, uw } = ctx;
  const rng = ctx.rng || Math.random;
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const feat = biome.features || {};
  const ventAmt = clamp(feat.vents || 0, 0, 1);
  const group = new THREE.Group();
  group.name = 'env-vents';
  const L = track.length;

  // ---- placement -----------------------------------------------------------------------------------------------
  const sList = [];
  const spacing = 38 / Math.max(ventAmt, 0.35);
  for (const sec of track.sections) {
    if (sec.type !== 'vents') continue;
    for (let s = sec.s0 + 14 + rng() * spacing * 0.5; s < sec.s1 - 8; s += spacing * (0.65 + 0.7 * rng())) sList.push(s);
  }
  const scatter = Math.round(ventAmt * L / 230);
  for (let i = 0; i < scatter; i++) sList.push(rng() * L);
  const vents = [];
  const fr = new TrackFrame();
  // Chimney collision spheres (relative to the vent foot, in units of `scale`): broad mound, main stack, tip. A vent must keep clear of the
  // corridor (it is a solid prop) and of flora (the placement plan is shared with flora.js, so rock towers / ship hulls / coral never overlap it).
  const CH = [[1.2, 5.6], [4.0, 3.0], [6.4, 1.2]];
  let occ = null;
  try { if (terrain && ctx.trackDef) occ = getOccupancy(getFloraPlan(ctx)); } catch (e) { occ = null; }
  const _pt = new THREE.Vector3(), _pr = { s: 0, u: 0, v: 0, dist: 0 };
  function ventOk(x, y, z, scale, s) {
    for (const [hy, rr] of CH) {
      const r = rr * scale;
      _pt.set(x, y + hy * scale, z);
      const pr = track.project(_pt, s, _pr);
      if (pr.dist - track.radiusAt(pr.s) < r + 1.2) return false;
      if (occ && occ.penetration(x, y + hy * scale, z, r + 0.5) > 0) return false;
    }
    return true;
  }
  for (const s0 of sList) {
    if (vents.length >= MAX_VENTS) break;
    let placed = null;
    for (let tr = 0; tr < 18 && !placed; tr++) {
      const s = tr === 0 ? s0 : s0 + (rng() - 0.5) * (tr < 8 ? 18 : 40);
      track.frameAt(s, fr);
      const r = track.radiusAt(s);
      const side = rng() < 0.5 ? -1 : 1;
      const off = side * r * (0.2 + 1.5 * rng()) * (tr < 4 ? 1 : 1.1 + 0.05 * tr);   // later tries drift outwards
      const x = fr.pos.x + fr.right.x * off + (rng() - 0.5) * 6, z = fr.pos.z + fr.right.z * off + (rng() - 0.5) * 6;
      const y = terrain.floorY(x, z);
      const scale = (0.75 + 0.75 * rng()) * (tr < 10 ? 1 : 0.8);
      if (!ventOk(x, y - 0.6, z, scale, s)) continue;
      const H = clamp(fr.pos.y - y + 18 + rng() * 22, 34, 120);
      placed = { s, x, y, z, scale, H, rot: rng() * 6.283 };
    }
    if (placed) vents.push(placed);
  }
  const nV = vents.length;
  if (nV === 0) {
    scene.add(group);
    return { group, spots: [], update() {}, setQuality() {}, dispose() { scene.remove(group); } };
  }

  // ---- chimney geometry (merged: broad mound + main stack + two satellites), vertex-coloured ----------------------
  const rockCols = ((biome.palette && biome.palette.rock) || ['#222833']).map(c => new THREE.Color(c));
  function chimneyGeometry() {
    const pos = [], col = [], idx = [];
    const seg = 9;
    const addCone = (cx, cz, rb, rt, h, rings, tilt, seedK) => {
      const base = pos.length / 3;
      for (let r = 0; r <= rings; r++) {
        const t = r / rings;
        const rad = lerp(rb, rt, Math.pow(t, 0.8));
        for (let i = 0; i < seg; i++) {
          const a = (i / seg) * Math.PI * 2;
          const wob = 1 + 0.22 * Math.sin(a * 3 + seedK + t * 5) * (1 - t * 0.4) + 0.1 * Math.sin(a * 5 + seedK * 2);
          pos.push(cx + Math.cos(a) * rad * wob + tilt * t * h * 0.25, t * h, cz + Math.sin(a) * rad * wob);
          const c = rockCols[(i + r) % rockCols.length].clone().multiplyScalar(0.55 + 0.3 * (1 - t));
          // mineral crust: sulphur/rust tint towards the top
          c.lerp(new THREE.Color(0.55, 0.32, 0.12), Math.pow(t, 3) * 0.55);
          col.push(c.r, c.g, c.b);
        }
      }
      for (let r = 0; r < rings; r++) for (let i = 0; i < seg; i++) {
        const a = base + r * seg + i, b = base + r * seg + (i + 1) % seg, c = base + (r + 1) * seg + i, d = base + (r + 1) * seg + (i + 1) % seg;
        idx.push(a, c, b, b, c, d);
      }
      // cap
      const top = pos.length / 3;
      pos.push(cx + tilt * h * 0.25, h * 1.0, cz);
      col.push(0.9, 0.38, 0.12);
      for (let i = 0; i < seg; i++) { const a = base + rings * seg + i, b = base + rings * seg + (i + 1) % seg; idx.push(a, top, b); }
    };
    addCone(0, 0, 5.5, 2.2, 2.4, 3, 0, 1.0);
    addCone(0.3, 0, 2.2, 0.85, 6.2, 5, 0.3, 2.0);
    addCone(2.6, 1.2, 1.3, 0.55, 3.6, 4, -0.4, 3.0);
    addCone(-2.2, -1.6, 1.1, 0.45, 2.8, 3, 0.2, 4.0);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }
  const chGeo = chimneyGeometry();
  const chMat = uw.patchMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), { caustics: false, absorb: true });
  const chim = new THREE.InstancedMesh(chGeo, chMat, nV);
  chim.name = 'vent-chimneys';
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler();
  const mats = new Float32Array(nV * 16);          // all chimney matrices; only the ones near the camera are copied into the instance buffer
  for (let i = 0; i < nV; i++) {
    const v = vents[i];
    _e.set(0, v.rot, 0); _q.setFromEuler(_e);
    _p.set(v.x, v.y - 0.6, v.z); _s.setScalar(v.scale);
    _m.compose(_p, _q, _s).toArray(mats, i * 16);
  }
  chim.count = 0;
  chim.frustumCulled = false;
  group.add(chim);
  let visSig = '';
  function cullChimneys(camPos) {
    const r2 = Math.pow(Math.min((uw.VIS_DISTANCE || 390) * 1.05, 420) + 12, 2);
    let k = 0, sig = '';
    const arr = chim.instanceMatrix.array;
    for (let i = 0; i < nV; i++) {
      const v = vents[i], dx = v.x - camPos.x, dy = v.y - camPos.y, dz = v.z - camPos.z;
      if (dx * dx + dy * dy + dz * dz > r2) continue;
      sig += i + ',';
      arr.set(mats.subarray(i * 16, i * 16 + 16), k * 16); k++;
    }
    if (sig !== visSig) { visSig = sig; chim.count = k; chim.instanceMatrix.needsUpdate = true; }
  }

  // ---- plumes (additive billboards) -------------------------------------------------------------------------------
  const nPmax = PLUME_COUNT[2];
  const total = nV * nPmax;
  const aV = new Float32Array(total * 4), aS = new Float32Array(total * 4);
  for (let k = 0; k < nPmax; k++) for (let v = 0; v < nV; v++) {
    const i = k * nV + v, vt = vents[v];
    aV[i * 4] = vt.x; aV[i * 4 + 1] = vt.y; aV[i * 4 + 2] = vt.z; aV[i * 4 + 3] = vt.H;
    aS[i * 4] = (v * 0.7548 + k * 0.1234) % 1; aS[i * 4 + 1] = rng();
    aS[i * 4 + 2] = k === 0 ? 0 : k / nPmax; aS[i * 4 + 3] = vt.scale;
  }
  const quad = (g, corners) => {
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    g.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array(corners), 2));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  };
  const pGeo = new THREE.InstancedBufferGeometry();
  quad(pGeo, [-1, -1, 1, -1, -1, 1, 1, 1]);
  pGeo.setAttribute('aV', new THREE.InstancedBufferAttribute(aV, 4));
  pGeo.setAttribute('aS', new THREE.InstancedBufferAttribute(aS, 4));
  const wind = new THREE.Vector3(0.7, 0.0, 0.35).normalize().multiplyScalar(0.9);
  const pU = { uTime: uw.state.uniforms.uUwTime, uVis: { value: 300 }, uWind: { value: wind }, uNoise: { value: shared.noiseTex } };
  const pMat = new THREE.ShaderMaterial({
    name: 'DeepwakePlumes', uniforms: pU, vertexShader: PLUME_VERT, fragmentShader: PLUME_FRAG,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
  });
  const plumes = new THREE.Mesh(pGeo, pMat);
  plumes.name = 'vent-plumes'; plumes.frustumCulled = false; plumes.renderOrder = 28;
  group.add(plumes);

  // ---- warm light pools on the floor ---------------------------------------------------------------------------------
  const poolV = new Float32Array(nV * 4);
  for (let i = 0; i < nV; i++) { const v = vents[i]; poolV[i * 4] = v.x; poolV[i * 4 + 1] = v.y; poolV[i * 4 + 2] = v.z; poolV[i * 4 + 3] = 10 * v.scale; }
  const lGeo = new THREE.InstancedBufferGeometry();
  quad(lGeo, [-1, -1, 1, -1, -1, 1, 1, 1]);
  lGeo.setAttribute('aV', new THREE.InstancedBufferAttribute(poolV, 4));
  lGeo.instanceCount = nV;
  const lMat = new THREE.ShaderMaterial({
    name: 'DeepwakeVentPools', uniforms: { uTime: pU.uTime, uDensity: { value: uw.state.density } }, vertexShader: POOL_VERT, fragmentShader: POOL_FRAG,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  // the pool quad lies in the XZ plane: aCorner.xy -> (x, z)
  const pools = new THREE.Mesh(lGeo, lMat);
  pools.name = 'vent-pools'; pools.frustumCulled = false; pools.renderOrder = 27;
  group.add(pools);
  scene.add(group);

  function applyQuality() { pGeo.instanceCount = nV * PLUME_COUNT[quality]; }
  applyQuality();

  const spots = vents.map(v => ({ x: v.x, y: v.y, z: v.z, H: Math.min(v.H, 60), scale: v.scale }));

  return {
    group, spots, count: nV,
    update(frame, dt, camPos) {
      if (camPos) cullChimneys(camPos);
      pU.uVis.value = Math.min((uw.VIS_DISTANCE || 390) * 1.1, 380);
      lMat.uniforms.uDensity.value = uw.state.density;
    },
    setQuality(q) { quality = q === 0 || q === 1 || q === 2 ? q : 2; applyQuality(); },
    dispose() {
      scene.remove(group);
      chGeo.dispose(); chMat.dispose(); chim.dispose(); pGeo.dispose(); pMat.dispose(); lGeo.dispose(); lMat.dispose();
    },
  };
}
