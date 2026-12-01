// env_rays.js — god rays: soft additive light shafts running from the surface down to the seabed along the sun
// direction. Each shaft is one instance of a camera-facing (axis-aligned) ribbon; ALL instances are one draw call.
// Shafts live in a world-space lattice that wraps toroidally around the player (positions are recomputed on the
// CPU each frame for a few dozen instances), fading out towards the wrap edge so nothing ever pops.
import { clamp, smoothstep } from './config.js';

const COUNTS = [9, 18, 30];

const VERT = /* glsl */`
attribute vec2 aCorner;      // x in [-1,1] across, y in [0,1] along
attribute vec3 aBase;        // beam top (world)
attribute vec4 aShape;       // length, width, seed, fade
uniform vec3 uDir;           // unit axis, pointing down (direction light travels)
varying vec2 vUv;
varying vec4 vShape;
varying float vDepth;
varying float vDist;
varying float vAlign;
void main() {
	vec3 axisPt = aBase + uDir * (aCorner.y * aShape.x);
	vec3 toCam = cameraPosition - axisPt;
	vec3 c = cross(uDir, toCam);
	float cl = length(c);
	float dc = length(toCam);
	vec3 side = cl > 1e-3 ? c / cl : vec3(1.0, 0.0, 0.0);
	vAlign = cl / max(dc, 1e-3);     // sin of the angle between view ray and the beam axis
	float w = aShape.y * (0.55 + 0.55 * aCorner.y);   // beams widen a little towards the depths
	vec3 wp = axisPt + side * (aCorner.x * w * 0.5);
	vUv = aCorner;
	vShape = aShape;
	vDepth = max(-wp.y, 0.0);
	vDist = length(wp - cameraPosition);
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const FRAG = /* glsl */`
uniform sampler2D uNoise;
uniform float uTime;
uniform vec3 uColor;
uniform float uStrength;
uniform float uDensity;
uniform float uDepthK;
varying vec2 vUv;
varying vec4 vShape;
varying float vDepth;
varying float vDist;
varying float vAlign;
void main() {
	float a = abs(vUv.x);
	float t = vUv.y;
	float prof = exp(-a * a * 3.4) * (1.0 - smoothstep(0.62, 1.0, a));
	float seed = vShape.z;
	// fibrous streaks running along the beam, drifting slowly
	float n1 = texture2D(uNoise, vec2(vUv.x * 0.22 + seed, t * vShape.x * 0.0045 - uTime * 0.012)).r;
	float n2 = texture2D(uNoise, vec2(vUv.x * 0.9 + seed * 3.1, t * vShape.x * 0.011 + uTime * 0.021)).g;
	float n3 = texture2D(uNoise, vec2(vUv.x * 0.05 + seed * 7.0, uTime * 0.01 + seed)).b;     // slow breathing of the whole shaft
	float mod1 = mix(0.35, 1.25, n1) * mix(0.55, 1.15, n2) * mix(0.55, 1.2, n3);
	float along = smoothstep(0.0, 0.10, t) * (1.0 - smoothstep(0.78, 1.0, t));
	float depthF = exp(-vDepth * uDepthK);
	float near = smoothstep(2.0, 16.0, vDist);
	float haze = exp(-uDensity * vDist * 0.9);
	float angle = smoothstep(0.04, 0.4, vAlign);
	float alpha = prof * mod1 * along * depthF * near * haze * angle * vShape.w * uStrength;
	// sparkle of dust in the beam
	alpha *= 1.0 + 0.35 * n2 * n2;
	if (alpha < 0.0008) discard;
	gl_FragColor = vec4(uColor * alpha, 1.0);
}`;

function halton(i, b) { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }

export function createGodRays(ctx, shared) {
  const { THREE, scene, track, terrain, biome, uw } = ctx;
  const rng = ctx.rng || Math.random;
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const L = biome.light || {};
  const sunI = clamp((Number.isFinite(L.sunIntensity) ? L.sunIntensity : 2) / 2.2, 0, 1.3);
  const strength = clamp((biome.godRays || 0) * (0.35 + 0.65 * sunI), 0, 1.2);

  const maxN = COUNTS[2];
  // static per-shaft parameters
  const sh = [];
  for (let i = 0; i < maxN; i++) {
    const big = rng() < 0.22;
    sh.push({
      ox: halton(i + 1, 2), oz: halton(i + 1, 3),            // [0,1) lattice position
      w: big ? 14 + rng() * 14 : 3.5 + rng() * 8,
      k: big ? 0.35 + rng() * 0.25 : 0.7 + rng() * 0.6,        // intensity
      seed: rng(), drift: (rng() - 0.5) * 0.5, floorY: -60, floorStamp: 1e9,
    });
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));          // dummy (3 verts count)
  geo.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), 2));
  geo.setIndex([0, 1, 2, 2, 1, 3]);
  const baseArr = new Float32Array(maxN * 3), shapeArr = new Float32Array(maxN * 4);
  const baseAttr = new THREE.InstancedBufferAttribute(baseArr, 3); baseAttr.setUsage(THREE.DynamicDrawUsage);
  const shapeAttr = new THREE.InstancedBufferAttribute(shapeArr, 4); shapeAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aBase', baseAttr); geo.setAttribute('aShape', shapeAttr);
  geo.instanceCount = COUNTS[quality];
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const sunCol = new THREE.Color(L.sunColor || '#fff4d6');
  const dens = () => uw.state.density;
  const uniforms = {
    uNoise: { value: shared.noiseTex },
    uTime: uw.state.uniforms.uUwTime,
    uColor: { value: new THREE.Color() },
    uStrength: { value: 0.5 },
    uDensity: { value: uw.state.density },
    uDepthK: { value: 0.018 },
    uDir: { value: new THREE.Vector3(0, -1, 0) },
  };
  const mat = new THREE.ShaderMaterial({
    name: 'DeepwakeGodRays', uniforms, vertexShader: VERT, fragmentShader: FRAG,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'god-rays'; mesh.frustumCulled = false; mesh.renderOrder = 20;
  scene.add(mesh);
  const group = mesh;

  const dir = new THREE.Vector3();
  let epoch = -1;
  function applyBiome() {
    epoch = uw.state.biomeEpoch;
    dir.copy(uw.state.sunLightDir).normalize();
    // keep shafts a little steeper than the raw sun slant: under water light is refracted towards the vertical
    dir.x /= 1.2; dir.z /= 1.2; dir.normalize();
    uniforms.uDir.value.copy(dir);
    uniforms.uColor.value.copy(sunCol).lerp(uw.state.nearColor, 0.35).multiplyScalar(1.5 * (0.75 + 0.25 * sunI));
    uniforms.uStrength.value = strength * 0.55;
    uniforms.uDensity.value = uw.state.density;
    uniforms.uDepthK.value = 0.010 + 0.3 * Math.max(uw.state.density - 0.008, 0);
  }
  applyBiome();

  const fwd = new THREE.Vector3();
  function update(frame, dt, camPos, tf) {
    if (epoch !== uw.state.biomeEpoch) applyBiome();
    const n = COUNTS[quality];
    geo.instanceCount = strength < 0.01 ? 0 : n;
    if (geo.instanceCount === 0) return;
    const H = clamp((uw.VIS_DISTANCE || 390) * 0.85, 90, 230), W = 2 * H;
    // box is centred slightly ahead of the camera
    fwd.copy(tf ? tf.tangent : dir); fwd.y = 0;
    const fl = Math.hypot(fwd.x, fwd.z); if (fl > 1e-3) fwd.multiplyScalar(1 / fl);
    const cx = camPos.x + fwd.x * H * 0.3, cz = camPos.z + fwd.z * H * 0.3;
    const t = frame.time || 0;
    const refY = -45;
    for (let i = 0; i < n; i++) {
      const s = sh[i];
      // reference point at depth refY, wrapped around the camera
      const gx = s.ox * W + s.drift * t, gz = s.oz * W;
      let rx = ((gx - cx + H) % W + W) % W - H, rz = ((gz - cz + H) % W + W) % W - H;
      const edge = Math.max(Math.abs(rx), Math.abs(rz)) / H;
      const fade = 1 - smoothstep(0.62, 0.98, edge);
      rx += cx; rz += cz;
      // axis passes through (rx, refY, rz); P(s) = B + dir*s starts at the surface point B (y = 0)
      const t0 = -refY / dir.y;                   // dir.y < 0 => t0 < 0: the surface lies above the reference point
      const bx = rx + dir.x * t0, bz = rz + dir.z * t0;
      const s1 = terrain.floorY(rx, rz) / dir.y;  // distance from B to the floor (first guess, under the reference point)
      const fy2 = terrain.floorY(bx + dir.x * s1, bz + dir.z * s1);
      const len = clamp(fy2 / dir.y, 8, 420);
      baseArr[i * 3] = bx; baseArr[i * 3 + 1] = 0; baseArr[i * 3 + 2] = bz;
      shapeArr[i * 4] = len; shapeArr[i * 4 + 1] = s.w; shapeArr[i * 4 + 2] = s.seed * 17.0;
      shapeArr[i * 4 + 3] = fade * s.k;
    }
    baseAttr.needsUpdate = true; shapeAttr.needsUpdate = true;
  }

  return {
    group, update,
    setQuality(q) { quality = q === 0 || q === 1 || q === 2 ? q : 2; geo.instanceCount = COUNTS[quality]; },
    dispose() { scene.remove(mesh); geo.dispose(); mat.dispose(); },
  };
}
