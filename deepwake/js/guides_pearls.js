// guides_pearls.js — collectable pearls: pearlescent iridescent spheres with a soft glow halo, gentle bob, and a sparkle
// burst when the player collects one. Two instanced draw calls (spheres + halos) + one for the sparkle pool.
// Per-instance iData = (phase, collectTime (-1 = not collected), respawnTime, tint)
import * as THREE from 'three';
import { InstanceWindow, premulBlend, makeQuadGeometry, writeMatrix, TAU, clamp, fin } from './guides_util.js';

const PEARL_R = 0.5;

const PEARL_VS = /* glsl */`
attribute vec4 iData;
uniform float uTime;
uniform float uRad;
varying vec3 vN;
varying vec3 vW;
varying vec4 vData;
varying float vPop;
void main() {
	mat4 M = modelMatrix * instanceMatrix;
	vec3 c = M[3].xyz;
	float ph = iData.x * 6.2831853;
	float age = uTime - iData.y;
	float scale = 1.0;
	float pop = 0.0;
	if (iData.y > -500.0 && age >= 0.0) {
		// collect: quick swell + brightening, then gone (the sparkle burst takes over)
		float t = clamp(age / 0.2, 0.0, 1.0);
		scale = (1.0 + 0.8 * t) * (1.0 - t * t);
		pop = 1.0 - t;
		if (age > 0.2) scale = 0.0;
	}
	float rs = uTime - iData.z;                         // respawn pop-in
	if (rs < 0.5) scale *= smoothstep(0.0, 0.5, max(rs, 0.0)) * (1.0 + 0.25 * sin(clamp(rs, 0.0, 0.5) * 6.2831853));
	// near-camera guard: a pearl the camera flies past would otherwise fill the screen with a bloomed white ball, so it shrinks away
	// between ~7.5 m and ~2 m (the pearls the player is about to collect are 8+ m from the chase camera: untouched)
	scale *= smoothstep(2.0, 7.5, length(c - cameraPosition));
	if (scale <= 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	c.y += sin(uTime * 1.7 + ph) * 0.16;                // bob
	vec3 n = normalize(position);
	vec3 wp = c + n * (uRad * scale * (1.0 + 0.04 * sin(uTime * 3.0 + ph)));
	vW = wp; vN = n; vData = iData; vPop = pop;
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
const PEARL_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform vec3 uFog;
uniform float uFar;
uniform float uFogK;
uniform vec3 uSun;
uniform vec3 uTint;
uniform float uGain;
varying vec3 vN;
varying vec3 vW;
varying vec4 vData;
varying float vPop;
void main() {
	vec3 V = cameraPosition - vW;
	float dist = length(V); V /= max(dist, 1e-4);
	vec3 n = normalize(vN);
	float ndv = clamp(dot(n, V), 0.0, 1.0);
	float fres = pow(1.0 - ndv, 2.0);
	float ndl = max(dot(n, uSun), 0.0);
	// thin-film hue: shifts with view angle, normal and slow drift
	float h = fres * 1.25 + vData.x + uTime * 0.12 + dot(n, vec3(0.31, 0.52, 0.2)) * 0.6;
	vec3 irid = 0.55 + 0.45 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + h));
	vec3 base = mix(vec3(0.82, 0.9, 1.0), irid, 0.5 + 0.45 * fres);
	vec3 col = base * (0.8 + 0.5 * ndl) + irid * fres * 0.9;
	vec3 hv = normalize(uSun + V);
	col += vec3(1.0) * pow(max(dot(n, hv), 0.0), 40.0) * 2.0;
	// soft inner glow so pearls read as little lights
	col += uTint * (0.3 + 0.3 * pow(ndv, 3.0));
	col = col * (0.62 + 0.45 * uGain + vPop * 1.2) * mix(0.55, 1.0, smoothstep(2.5, 9.0, dist));   // dimmer when close (bloom guard)
	float f = 1.0 - exp(-uDensity * uFogK * dist);
	col = mix(col, uFog, f * 0.85);
	col = mix(col, uFog, smoothstep(uFar * 0.8, uFar, dist));
	gl_FragColor = vec4(col, 1.0);
}
`;

const HALO_VS = /* glsl */`
attribute vec4 iData;
uniform float uTime;
uniform float uSize;
varying vec2 vUv;
varying vec4 vData;
varying float vDist;
varying float vAmp;
void main() {
	mat4 M = modelMatrix * instanceMatrix;
	vec3 c = M[3].xyz;
	float ph = iData.x * 6.2831853;
	float age = uTime - iData.y;
	float amp = 1.0;
	if (iData.y > -500.0 && age >= 0.0) amp = max(0.0, 1.0 - age / 0.2);
	float rs = uTime - iData.z;
	amp *= smoothstep(0.0, 0.5, max(rs, 0.0));
	if (amp <= 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	c.y += sin(uTime * 1.7 + ph) * 0.16;
	float d = length(c - cameraPosition);
	float sz = uSize * (1.0 + 0.1 * sin(uTime * 2.3 + ph)) * max(1.0, d * 0.011);
	vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
	vec3 u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
	vec3 wp = c + (r * position.x + u * position.y) * sz;
	vUv = position.xy; vData = iData; vDist = d; vAmp = amp;
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
const HALO_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform float uFar;
uniform float uFogK;
uniform vec3 uTint;
varying vec2 vUv;
varying vec4 vData;
varying float vDist;
varying float vAmp;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	float g = exp(-r2 * 5.5);
	float core = exp(-r2 * 38.0);
	float tw = 0.85 + 0.15 * sin(uTime * 3.4 + vData.x * 6.2831853);
	vec3 col = uTint * (g * 0.55 + core * 0.55) * tw * vAmp;
	float att = exp(-uDensity * vDist * uFogK) * (1.0 - smoothstep(uFar * 0.78, uFar, vDist)) * smoothstep(2.0, 16.0, vDist);
	gl_FragColor = vec4(col * att, 0.0);
}
`;

// sparkle pool: expanding ring + 4-point star + flying glints; additive
const SPARK_VS = /* glsl */`
attribute vec4 iBurst;      // xyz centre, w start time
attribute vec4 iBurst2;     // x size, y seed, z kind (0 pearl, 1 big), w unused
uniform float uTime;
varying vec2 vUv;
varying float vAge;
varying float vSeed;
varying float vKind;
varying float vDist;
void main() {
	float age = uTime - iBurst.w;
	float life = iBurst2.z > 0.5 ? 0.9 : 0.55;
	if (iBurst.w < -500.0 || age < 0.0 || age > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	vec3 c = iBurst.xyz;
	float d = length(c - cameraPosition);
	float sz = iBurst2.x * max(1.0, d * 0.004);
	vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
	vec3 u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
	vec3 wp = c + (r * position.x + u * position.y) * sz;
	vUv = position.xy; vAge = age / life; vSeed = iBurst2.y; vKind = iBurst2.z; vDist = d;
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
const SPARK_FS = /* glsl */`
precision highp float;
uniform vec3 uTint;
uniform vec3 uHot;
varying vec2 vUv;
varying float vAge;
varying float vSeed;
varying float vKind;
varying float vDist;
float h11(float n) { return fract(sin(n * 127.1) * 43758.5453); }
void main() {
	float r = length(vUv);
	if (r > 1.0) discard;
	float t = vAge;
	float fade = (1.0 - t) * (1.0 - t);
	// expanding ring
	float rr = 0.18 + 0.78 * (1.0 - (1.0 - t) * (1.0 - t));
	float ring = exp(-pow((r - rr) * 9.0, 2.0)) * fade;
	// star flare (4 rays), fast
	float ang = atan(vUv.y, vUv.x) + vSeed * 6.28;
	float rays = pow(abs(cos(ang * 2.0)), 24.0) + 0.5 * pow(abs(cos(ang * 2.0 + 0.785)), 40.0);
	float star = rays * exp(-r * 4.2) * (1.0 - smoothstep(0.0, 0.55, t)) * 0.85;
	float core = exp(-r * r * 40.0) * (1.0 - smoothstep(0.0, 0.35, t)) * 1.0;
	// glints flying outward
	float gl = 0.0;
	for (int i = 0; i < 7; i++) {
		float fi = float(i);
		float a = h11(vSeed * 13.0 + fi) * 6.2831853;
		float sp = 0.45 + 0.5 * h11(vSeed * 7.0 + fi * 3.1);
		vec2 q = vec2(cos(a), sin(a)) * sp * (1.0 - (1.0 - t) * (1.0 - t));
		q.y -= 0.12 * t * t;
		float d = length(vUv - q);
		gl += exp(-d * d * 520.0) * (1.0 - t);
	}
	vec3 col = uTint * (ring * 1.6 + star * 1.4) + uHot * (core + gl * 2.4);
	col *= vKind > 0.5 ? 1.35 : 1.0;
	float att = smoothstep(2.0, 8.0, vDist);
	gl_FragColor = vec4(col * att, 0.0);
}
`;

export function createPearls(env) {
  const { ctx, shared, track, course, L } = env;
  const pearls = course.pearls || [];
  const N = pearls.length;
  const mats = new Float32Array(Math.max(N, 1) * 16);
  const data = new Float32Array(Math.max(N, 1) * 4);
  const tf = track.frameAt(0);
  const tint = new THREE.Color('#bfeaff');
  for (let i = 0; i < N; i++) {
    const p = pearls[i];
    track.frameAt(p.s, tf);
    const px = tf.pos.x + tf.right.x * p.u + tf.up.x * p.v;
    const py = tf.pos.y + tf.right.y * p.u + tf.up.y * p.v;
    const pz = tf.pos.z + tf.right.z * p.u + tf.up.z * p.v;
    writeMatrix(mats, i, px, py, pz, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1);
    data[i * 4] = (i * 0.6180339887) % 1; data[i * 4 + 1] = -1000; data[i * 4 + 2] = -1000; data[i * 4 + 3] = 0;
  }
  const collected = new Uint8Array(Math.max(N, 1));

  const sunTo = new THREE.Vector3().copy(env.uw.state.sunLightDir).negate().normalize();
  const sphereGeo = (q) => { const g = new THREE.IcosahedronGeometry(1, q >= 2 ? 2 : 1); g.deleteAttribute('uv'); g.deleteAttribute('normal'); return g; };
  const pearlMat = new THREE.ShaderMaterial({
    vertexShader: PEARL_VS, fragmentShader: PEARL_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFog: shared.uFog, uFar: shared.uFar,
      uRad: { value: PEARL_R }, uGain: { value: env.gain }, uFogK: { value: 0.42 }, uSun: { value: sunTo }, uTint: { value: tint.clone().multiplyScalar(0.45) },
    },
  });
  const haloMat = premulBlend(new THREE.ShaderMaterial({
    vertexShader: HALO_VS, fragmentShader: HALO_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFar: shared.uFar, uFogK: { value: 0.34 },
      uSize: { value: 1.3 }, uTint: { value: new THREE.Color('#9fe2ff').multiplyScalar(0.75 * env.gain) },
    },
  }));
  const common = { items: pearls, mats, L };
  let sphereGeoCur = sphereGeo(env.quality);
  const sphereWin = new InstanceWindow({ ...common, attrs: { iData: { size: 4, array: data } }, geometry: sphereGeoCur, material: pearlMat, name: 'guides:pearls', renderOrder: 5 });
  const haloWin = new InstanceWindow({ ...common, attrs: { iData: { size: 4, array: data } }, geometry: makeQuadGeometry(), material: haloMat, name: 'guides:pearlHalos', renderOrder: 21 });
  sphereWin.setExtent(env.pearlAhead, 40);
  haloWin.setExtent(env.pearlAhead, 40);
  env.group.add(sphereWin.mesh, haloWin.mesh);

  // ---- sparkle pool ----
  const POOL = 20;
  const sg = makeQuadGeometry();
  const bArr = new Float32Array(POOL * 4), b2Arr = new Float32Array(POOL * 4);
  for (let i = 0; i < POOL; i++) bArr[i * 4 + 3] = -1000;
  sg.setAttribute('iBurst', new THREE.InstancedBufferAttribute(bArr, 4).setUsage(THREE.DynamicDrawUsage));
  sg.setAttribute('iBurst2', new THREE.InstancedBufferAttribute(b2Arr, 4).setUsage(THREE.DynamicDrawUsage));
  const sparkMat = premulBlend(new THREE.ShaderMaterial({
    vertexShader: SPARK_VS, fragmentShader: SPARK_FS,
    uniforms: { uTime: shared.uTime, uTint: { value: new THREE.Color('#a8ecff') }, uHot: { value: new THREE.Color('#ffffff').multiplyScalar(1.7) } },
  }));
  const sparks = new THREE.InstancedMesh(sg, sparkMat, POOL);
  sparks.frustumCulled = false; sparks.renderOrder = 23; sparks.name = 'guides:sparkles';
  env.group.add(sparks);
  let sparkHead = 0, sparkSeed = 1;
  const eye = new THREE.Vector3();
  const burstAt = (x, y, z, size, kind, time) => {
    const k = sparkHead; sparkHead = (sparkHead + 1) % POOL;
    bArr[k * 4] = x; bArr[k * 4 + 1] = y; bArr[k * 4 + 2] = z; bArr[k * 4 + 3] = time;
    b2Arr[k * 4] = size; b2Arr[k * 4 + 1] = (sparkSeed = (sparkSeed * 16807) % 2147483647) / 2147483647; b2Arr[k * 4 + 2] = kind; b2Arr[k * 4 + 3] = 0;
    sg.attributes.iBurst.needsUpdate = true; sg.attributes.iBurst2.needsUpdate = true;
  };

  return {
    sphereWin, haloWin,
    update(playerS) { sphereWin.update(playerS); haloWin.update(playerS); },
    collect(id, time) {
      if (!(id >= 0 && id < N) || collected[id]) return false;
      collected[id] = 1;
      data[id * 4 + 1] = time;
      sphereWin.touch(id); haloWin.touch(id);
      // burst at the (bobbing) pearl position
      const o = id * 16;
      const x = mats[o + 12], y = mats[o + 13] + Math.sin(time * 1.7 + data[id * 4] * TAU) * 0.16, z = mats[o + 14];
      burstAt(x, y, z, 1.8, 0, time);
      return true;
    },
    burstAt,
    reset(time) {
      for (let i = 0; i < N; i++) if (collected[i]) { collected[i] = 0; data[i * 4 + 1] = -1000; data[i * 4 + 2] = time; }
      sphereWin.touchAll(); haloWin.touchAll();
    },
    setQuality(q) {
      sphereWin.swapGeometry(sphereGeo(q));
      haloMat.uniforms.uSize.value = q === 0 ? 1.1 : 1.3;
    },
    isCollected: (id) => !!collected[id],
    dispose() { sphereWin.dispose(); haloWin.dispose(); sg.dispose(); pearlMat.dispose(); haloMat.dispose(); sparkMat.dispose(); },
  };
}
