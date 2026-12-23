// craft_fx.js — pooled one-shot effects for the race (SPEC 4.7 createCraftFX). A single instanced mesh = ONE draw call for
// everything: sparks, boost-ring shock rings, pearl sparkles, impact flash + debris + bubbles, boost pop, bubble bursts, finish
// confetti. Particles are simulated entirely in the vertex shader from their spawn state (position, velocity, birth time, life),
// so emit() just writes a few floats into preallocated typed arrays: no per-emit allocation, no per-frame CPU simulation.
// Additive, depthWrite false, HDR intensities (bloom picks them up), fogged by distance.
// Instance layout (4 x vec4):  aP0=(x,y,z,t0)  aV=(vx,vy,vz,life | ring normal)  aA=(size0,size1,kind,seed)  aC=(r,g,b,intensity)
// kinds: 0 spark streak · 1 glint (4-point star) · 2 bubble · 3 flash glow · 4 ring (oriented) · 5 shard · 6 confetti
import * as THREE from 'three';

const VS = /* glsl */`
attribute vec4 aP0;
attribute vec4 aV;
attribute vec4 aA;
attribute vec4 aC;
uniform float uTime;
uniform float uUwDensity;
varying vec2 vUv;
varying vec4 vK;      // x kind, y phase, z seed, w fade
varying vec4 vC;
float h11(float n) { return fract(sin(n * 127.1 + 3.7) * 43758.5453); }
mat3 basisFromN(vec3 n) {
	vec3 up = abs(n.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
	vec3 t1 = normalize(cross(n, up));
	return mat3(t1, cross(n, t1), n);
}
void main() {
	float age = uTime - aP0.w;
	float life = aV.w;
	float ph = age / max(life, 1e-3);
	if (age < 0.0 || ph >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	float kind = aA.z, seed = aA.w;
	vec2 corner = position.xy;
	vec3 wc = aP0.xyz;
	float sz = aA.x;
	vec3 col = aC.rgb;
	float inten = aC.a;
	vec3 vel = vec3(0.0);
	bool oriented = false;
	mat3 B = mat3(1.0);
	vec2 sc = vec2(1.0);
	float stretch = 1.0;
	if (kind < 0.5) {                                   // ---- spark: drag-decelerated streak, gravity-ish drift
		float k = 3.2;
		float e = exp(-k * age);
		wc += aV.xyz * ((1.0 - e) / k) + vec3(0.0, -0.9 * age * age, 0.0);
		vel = aV.xyz * e + vec3(0.0, -1.8 * age, 0.0);
		sz = aA.y;                                      // streak half-width
		float spd = length(vel);
		stretch = max(1.0, (aA.x + spd * 0.032) / max(sz, 1e-3));
		vec3 hot = mix(vec3(1.0, 0.95, 0.75), vec3(1.0, 0.42, 0.1), smoothstep(0.0, 0.55, ph));
		col = (aC.r + aC.g + aC.b) > 2.99 ? hot : mix(col, col * vec3(1.0, 0.6, 0.3), smoothstep(0.3, 1.0, ph));
		inten *= (1.0 - ph) * (1.0 - ph) * (0.8 + 0.4 * h11(floor(age * 40.0) + seed));
	} else if (kind < 1.5) {                            // ---- glint: radial twinkle star
		float k = 3.0;
		wc += aV.xyz * ((1.0 - exp(-k * age)) / k);
		sz = mix(aA.x, aA.y, ph) * sin(ph * 3.14159) ;
		inten *= (0.55 + 0.45 * sin(age * 38.0 + seed * 20.0));
	} else if (kind < 2.5) {                            // ---- bubble
		float k = 1.6;
		vec3 j = vec3(h11(seed) - 0.5, h11(seed + 1.7) - 0.5, h11(seed + 3.1) - 0.5);
		wc += aV.xyz * ((1.0 - exp(-k * age)) / k) + vec3(sin(age * 3.1 + seed * 9.0) * 0.12, 0.55 * age + 0.3 * age * age, cos(age * 2.7 + seed * 7.0) * 0.12) + j * 0.2 * age;
		sz = mix(aA.x, aA.y, ph);
		inten *= (1.0 - ph * ph) * smoothstep(0.0, 0.06, ph);
	} else if (kind < 3.5) {                            // ---- flash: soft expanding glow
		float e = 1.0 - (1.0 - ph) * (1.0 - ph);
		sz = mix(aA.x, aA.y, e);
		inten *= (1.0 - ph) * (1.0 - ph);
	} else if (kind < 4.5) {                            // ---- ring: oriented shock ring, ease-out growth, thinning
		float e = 1.0 - pow(1.0 - ph, 3.0);
		sz = mix(aA.x, aA.y, e) * 1.2;
		B = basisFromN(normalize(aV.xyz));
		oriented = true;
		inten *= pow(1.0 - ph, 1.3);
	} else if (kind < 5.5) {                            // ---- shard: tumbling debris
		float k = 2.2;
		wc += aV.xyz * ((1.0 - exp(-k * age)) / k) + vec3(0.0, -0.5 * age * age, 0.0);
		vec3 n = normalize(vec3(sin(age * (7.0 + 6.0 * h11(seed)) + seed * 11.0), cos(age * (6.0 + 5.0 * h11(seed + 2.0)) + seed * 5.0), sin(age * 9.0 + seed * 3.0) + 0.3));
		B = basisFromN(n); oriented = true;
		sz = aA.x * (1.0 - 0.5 * ph);
		inten *= (1.0 - ph) * (0.6 + 0.8 * abs(n.z));
	} else {                                            // ---- confetti: fluttering glowing flakes
		float k = 1.3;
		wc += aV.xyz * ((1.0 - exp(-k * age)) / k) + vec3(sin(age * 2.3 + seed * 6.0) * 0.4, -0.25 * age, cos(age * 1.9 + seed * 4.0) * 0.4);
		vec3 n = normalize(vec3(sin(age * (3.0 + 4.0 * h11(seed)) + seed * 9.0), cos(age * (2.5 + 3.0 * h11(seed + 1.0)) + seed * 7.0), 0.6 + 0.4 * sin(age * 5.0 + seed)));
		B = basisFromN(n); oriented = true;
		sz = aA.x; sc = vec2(1.7, 1.0);
		inten *= (1.0 - smoothstep(0.7, 1.0, ph)) * (0.35 + 1.0 * abs(n.z));
	}
	vec4 vp = viewMatrix * vec4(wc, 1.0);
	float dist = length(vp.xyz);
	if (oriented) {
		vec3 off = B * vec3(corner * sc * sz, 0.0);
		vp = viewMatrix * vec4(wc + off, 1.0);
	} else if (kind < 0.5) {                            // streak: stretch along the screen-projected velocity
		vec3 dv = mat3(viewMatrix) * vel;
		float l2 = length(dv.xy);
		vec2 ax = l2 > 1e-4 ? dv.xy / l2 : vec2(1.0, 0.0);
		float vis = l2 / max(length(dv), 1e-4);
		float along = sz + (sz * stretch - sz) * max(vis, 0.35);
		vp.xy += ax * corner.x * along + vec2(-ax.y, ax.x) * corner.y * sz;
		stretch = along / max(sz, 1e-4);
	} else {
		vp.xy += corner * sz;
	}
	float fogF = 1.0 - exp(-uUwDensity * dist);
	float nearF = smoothstep(0.9, 3.8, dist);          // (bursts at a rival / ring that the camera is about to fly through must not flood the screen)
	vUv = corner;
	vK = vec4(kind, ph, seed, (1.0 - fogF) * nearF);
	vC = vec4(col * inten, stretch);
	gl_Position = projectionMatrix * vp;
}`;

const FS = /* glsl */`
varying vec2 vUv;
varying vec4 vK;
varying vec4 vC;
void main() {
	float kind = vK.x;
	vec2 p = vUv;
	float a;
	if (kind < 0.5) {                                   // spark streak: bright head (+x), fading tail
		float s = vC.w;
		float dx = max(abs(p.x * s) - (s - 1.0), 0.0);
		float tail = smoothstep(-1.0, 1.0, p.x);
		a = pow(max(1.0 - length(vec2(dx, p.y)), 0.0), 1.8) * (0.25 + 0.75 * tail * tail) + 0.8 * exp(-18.0 * dot(p - vec2(1.0 - 1.0 / s, 0.0), p - vec2(1.0 - 1.0 / s, 0.0)) * s);
	} else if (kind < 1.5) {                            // glint star
		float ang = vK.z * 6.2831;
		vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * p;
		float d2 = dot(q, q);
		float cross = exp(-70.0 * q.x * q.x) * exp(-2.6 * abs(q.y)) + exp(-70.0 * q.y * q.y) * exp(-2.6 * abs(q.x));
		a = exp(-9.0 * d2) * 0.9 + cross * 0.85;
	} else if (kind < 2.5) {                            // bubble
		float d = length(p);
		if (d >= 1.0) discard;
		float rim = smoothstep(0.55, 0.9, d) * (1.0 - smoothstep(0.9, 1.0, d));
		float hl = exp(-pow(length(p - vec2(-0.36, 0.36)) / 0.2, 2.0));
		a = rim * 0.85 + hl * 1.2 + (1.0 - d) * 0.06;
	} else if (kind < 3.5) {                            // flash
		float c = clamp(1.0 - length(p), 0.0, 1.0);
		a = c * c * c + 0.5 * pow(c, 10.0);
	} else if (kind < 4.5) {                            // shock ring
		float d = length(p);
		float d0 = 0.833, th = mix(0.17, 0.035, vK.y);
		float ring = 1.0 - smoothstep(0.0, th, abs(d - d0));
		a = ring * ring + 0.06 * (1.0 - smoothstep(0.0, d0, d)) * (1.0 - vK.y);
		a *= 1.0 - smoothstep(0.95, 1.0, d);
	} else if (kind < 5.5) {                            // shard
		a = 1.0 - smoothstep(0.55, 1.0, abs(p.x) * 0.8 + abs(p.y) * 1.15);
	} else {                                            // confetti
		a = (1.0 - smoothstep(0.78, 1.0, abs(p.x))) * (1.0 - smoothstep(0.78, 1.0, abs(p.y)));
	}
	float k = a * vK.w;
	if (k < 0.002) discard;
	gl_FragColor = vec4(vC.rgb * k, k);
}`;

const TMP_COLOR = new THREE.Color();
const RGB = [1, 1, 1];
function parseColor(c, fallback) {
  if (c === undefined || c === null) c = fallback;
  if (c && c.isColor) { RGB[0] = c.r; RGB[1] = c.g; RGB[2] = c.b; return RGB; }
  // accept '#rgb', '#rrggbb', 0xrrggbb or CSS names; anything unparsable falls back (no console warnings)
  const ok = typeof c === 'number' ? Number.isFinite(c) : (typeof c === 'string' && (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c.trim()) || (THREE.Color.NAMES && THREE.Color.NAMES[c.trim().toLowerCase()] !== undefined)));
  if (!ok) c = fallback;
  TMP_COLOR.set(c); RGB[0] = TMP_COLOR.r; RGB[1] = TMP_COLOR.g; RGB[2] = TMP_COLOR.b;
  return RGB;
}
const CONFETTI = ['#ffd166', '#38f2ff', '#ff4fd8', '#ffffff', '#7cff6b', '#ff7a3d'].map(c => new THREE.Color(c));

export function createCraftFX(ctx) {
  const uw = ctx.uw;
  const POOL = 960;
  const aP0 = new Float32Array(POOL * 4), aV = new Float32Array(POOL * 4), aA = new Float32Array(POOL * 4), aC = new Float32Array(POOL * 4);
  for (let i = 0; i < POOL; i++) aV[i * 4 + 3] = 0;   // life 0 = dead
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const attrs = [['aP0', aP0], ['aV', aV], ['aA', aA], ['aC', aC]].map(([n, arr]) => {
    const at = new THREE.InstancedBufferAttribute(arr, 4); at.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(n, at); return at;
  });
  geo.instanceCount = POOL;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const U = {
    uTime: { value: 0 },
    uUwDensity: uw && uw.state ? uw.state.uniforms.uUwDensity : { value: 0.01 },
  };
  const mat = new THREE.ShaderMaterial({
    name: 'DeepwakeFX', vertexShader: VS, fragmentShader: FS, uniforms: U,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'craft-fx';
  mesh.frustumCulled = false;
  mesh.renderOrder = 40;
  const group = new THREE.Group();
  group.name = 'craft-fx-group';
  group.add(mesh);
  if (ctx.scene) ctx.scene.add(group);

  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  let cap = POOL, head = 0, clock = 0, seedCtr = 7;
  let lo = POOL, hi = -1;
  const reduce = () => !!(ctx.settings && ctx.settings.reduceMotion);
  const qk = () => [0.45, 0.7, 1][quality];
  const rnd = Math.random;

  function setQuality(q) {
    quality = q === 0 || q === 1 ? q : 2;
    cap = [360, 620, POOL][quality];
    geo.instanceCount = cap;
    if (head >= cap) head = 0;
  }

  function put(kind, px, py, pz, t0, vx, vy, vz, life, s0, s1, r, g, b, inten) {
    const i = head; head = (head + 1) % cap;
    const o = i * 4;
    aP0[o] = px; aP0[o + 1] = py; aP0[o + 2] = pz; aP0[o + 3] = t0;
    aV[o] = vx; aV[o + 1] = vy; aV[o + 2] = vz; aV[o + 3] = life;
    seedCtr = (seedCtr * 16807 + 13) % 2147483647;
    aA[o] = s0; aA[o + 1] = s1; aA[o + 2] = kind; aA[o + 3] = seedCtr / 2147483647 * 50;
    aC[o] = r; aC[o + 1] = g; aC[o + 2] = b; aC[o + 3] = inten;
    if (i < lo) lo = i; if (i > hi) hi = i;
  }

  // scratch vectors (no per-emit allocation)
  const T = new THREE.Vector3(), T1 = new THREE.Vector3(), T2 = new THREE.Vector3(), D = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  function basis(n) {
    T1.crossVectors(n, Math.abs(n.y) < 0.92 ? UP : T.set(1, 0, 0)).normalize();
    T2.crossVectors(n, T1);
  }
  function randUnit(out) {
    const z = rnd() * 2 - 1, a = rnd() * 6.2831853, r = Math.sqrt(Math.max(0, 1 - z * z));
    return out.set(r * Math.cos(a), z, r * Math.sin(a));
  }

  function emit(type, pos, opts) {
    if (!pos) return;
    const px = pos.x, py = pos.y, pz = pos.z;
    if (!(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz))) return;
    opts = opts || {};
    const I = Number.isFinite(opts.intensity) ? Math.max(0, opts.intensity) : 1;
    const k = qk();
    const calm = reduce() ? 0.5 : 1;
    const t0 = clock;
    if (opts.dir && opts.dir.isVector3 && opts.dir.lengthSq() > 1e-8) D.copy(opts.dir).normalize(); else D.set(0, 0, -1);
    const dx = D.x, dy = D.y, dz = D.z;

    switch (type) {
      case 'sparks': {
        const c = parseColor(opts.color, '#ffffff');
        const white = opts.color === undefined || opts.color === null;
        const n = Math.max(1, Math.round((2 + 8 * Math.min(1.5, I)) * k));
        for (let i = 0; i < n; i++) {
          randUnit(T);
          const sp = 14 + rnd() * 22, spread = 7 + rnd() * 9;
          // colour channels all ~1 (white) selects the built-in hot spark ramp in the shader
          put(0, px, py, pz, t0, dx * sp + T.x * spread, dy * sp + T.y * spread, dz * sp + T.z * spread, 0.3 + rnd() * 0.4,
            0.24 + rnd() * 0.3, 0.05 + rnd() * 0.05, white ? 1 : c[0], white ? 1 : c[1], white ? 1 : c[2], 3.4 * Math.min(1.5, 0.6 + I * 0.5));
        }
        put(3, px, py, pz, t0, 0, 0, 0, 0.16, 0.5, 1.4, 1.0, 0.55, 0.18, 1.5 * calm * Math.min(1.2, I));
        break;
      }
      case 'ringBurst': {
        const c = parseColor(opts.color, '#ffd166');
        const r0 = c[0], g0 = c[1], b0 = c[2];
        const R = Number.isFinite(opts.radius) ? opts.radius : 4.0;
        put(4, px, py, pz, t0, dx, dy, dz, 0.62, R * 0.3, R * 1.6, r0, g0, b0, 2.6 * I);
        put(4, px, py, pz, t0 + 0.05, dx, dy, dz, 0.5, R * 0.25, R * 1.1, 0.6 + r0 * 0.4, 0.6 + g0 * 0.4, 0.6 + b0 * 0.4, 2.0 * I);
        put(3, px, py, pz, t0, 0, 0, 0, 0.3, R * 0.5, R * 1.5, r0, g0, b0, 1.4 * calm * I);
        basis(D);
        const n = Math.round(16 * k);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * 6.2831853 + rnd() * 0.3, sp = R * (1.8 + rnd() * 1.2);
          const cx = Math.cos(a), sx = Math.sin(a);
          put(1, px, py, pz, t0, (T1.x * cx + T2.x * sx) * sp + dx * rnd() * 6, (T1.y * cx + T2.y * sx) * sp + dy * rnd() * 6, (T1.z * cx + T2.z * sx) * sp + dz * rnd() * 6,
            0.55 + rnd() * 0.3, 0.45, 0.7, 0.5 + r0 * 0.5, 0.5 + g0 * 0.5, 0.5 + b0 * 0.5, 2.4 * I);
        }
        break;
      }
      case 'pearl': {
        const c = parseColor(opts.color, '#fff2fb');
        put(3, px, py, pz, t0, 0, 0, 0, 0.28, 0.3, 1.5, c[0], c[1], c[2], 1.8 * calm * I);
        put(4, px, py, pz, t0, dx, dy, dz, 0.4, 0.2, 1.0, c[0], c[1], c[2], 1.6 * I);
        const n = Math.max(3, Math.round(8 * k));
        for (let i = 0; i < n; i++) {
          randUnit(T); const sp = 2.5 + rnd() * 4.5;
          put(1, px, py, pz, t0, T.x * sp, T.y * sp, T.z * sp, 0.4 + rnd() * 0.3, 0.3, 0.55, 0.6 + c[0] * 0.4, 0.6 + c[1] * 0.4, 0.6 + c[2] * 0.4, 2.2 * I);
        }
        break;
      }
      case 'hit': {
        const c = parseColor(opts.color, '#ff8a3d');
        put(3, px, py, pz, t0, 0, 0, 0, 0.26, 2.0, 7.0, c[0], 0.7 * c[1] + 0.3, 0.5 * c[2] + 0.3, 3.0 * calm * Math.min(1.5, I));
        put(4, px, py, pz, t0, -dx, -dy, -dz, 0.45, 0.8, 4.2, c[0], c[1], c[2], 2.6 * I);
        const ns = Math.max(4, Math.round(16 * k));
        for (let i = 0; i < ns; i++) {
          randUnit(T); const sp = 7 + rnd() * 16;
          put(5, px, py, pz, t0, T.x * sp - dx * 6, T.y * sp - dy * 6, T.z * sp - dz * 6, 0.5 + rnd() * 0.5, 0.12 + rnd() * 0.16, 0, 1.0, 0.45 + rnd() * 0.4, 0.15 + rnd() * 0.3, 2.6);
        }
        const nb = Math.round(18 * k);
        for (let i = 0; i < nb; i++) {
          randUnit(T); const sp = 1.5 + rnd() * 5;
          put(2, px + T.x * 0.4, py + T.y * 0.4, pz + T.z * 0.4, t0, T.x * sp - dx * 2, T.y * sp - dy * 2, T.z * sp - dz * 2, 1.1 + rnd() * 1.0, 0.1 + rnd() * 0.2, 0.18 + rnd() * 0.3, 0.8, 0.95, 1.0, 1.1);
        }
        const nk = Math.round(8 * k);
        for (let i = 0; i < nk; i++) {
          randUnit(T); const sp = 12 + rnd() * 18;
          put(0, px, py, pz, t0, T.x * sp, T.y * sp, T.z * sp, 0.3 + rnd() * 0.3, 0.14 + rnd() * 0.14, 0.03, 1, 1, 1, 3.0);
        }
        break;
      }
      case 'boostPop': {
        const c = parseColor(opts.color, '#7fe9ff');
        const r0 = c[0], g0 = c[1], b0 = c[2];
        for (let i = 0; i < 5; i++) {
          put(4, px - dx * i * 0.9, py - dy * i * 0.9, pz - dz * i * 0.9, t0 + i * 0.035, dx, dy, dz, 0.5 + i * 0.04, 0.7 + i * 0.15, 3.0 + i * 0.9, 0.5 + r0 * 0.5, 0.5 + g0 * 0.5, 0.5 + b0 * 0.5, (2.4 - i * 0.28) * I);
        }
        put(3, px - dx * 1.2, py - dy * 1.2, pz - dz * 1.2, t0, 0, 0, 0, 0.3, 1.5, 7.0, r0, g0, b0, 1.8 * calm * I);
        basis(D);
        const n = Math.round(12 * k);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * 6.2831853 + rnd() * 0.4, rr = 0.6 + rnd() * 0.8;
          const cx = Math.cos(a), sx = Math.sin(a), sp = 26 + rnd() * 20;
          put(0, px + (T1.x * cx + T2.x * sx) * rr, py + (T1.y * cx + T2.y * sx) * rr, pz + (T1.z * cx + T2.z * sx) * rr, t0,
            -dx * sp + (T1.x * cx + T2.x * sx) * 3, -dy * sp + (T1.y * cx + T2.y * sx) * 3, -dz * sp + (T1.z * cx + T2.z * sx) * 3, 0.3 + rnd() * 0.2,
            0.9 + rnd() * 0.7, 0.045, 0.55 + r0 * 0.45, 0.8 + g0 * 0.2, 0.9 + b0 * 0.1, 2.0);
        }
        break;
      }
      case 'bubbles': {
        const n = Math.max(4, Math.round(18 * k * Math.min(1.5, I)));
        for (let i = 0; i < n; i++) {
          randUnit(T); const sp = 0.8 + rnd() * 2.6, rr = rnd() * 0.5;
          put(2, px + T.x * rr, py + T.y * rr, pz + T.z * rr, t0, T.x * sp, T.y * sp, T.z * sp, 1.2 + rnd() * 1.2, 0.06 + rnd() * 0.16, 0.1 + rnd() * 0.2, 0.8, 0.95, 1.0, 1.1);
        }
        break;
      }
      case 'finish': {
        const base = parseColor(opts.color, '#ffd166');
        const n = Math.round(72 * k), nb = base;
        for (let i = 0; i < n; i++) {
          const a = rnd() * 6.2831853, rr = Math.sqrt(rnd()) * 7, up = 6 + rnd() * 10;
          const col = i % 3 === 0 ? TMP_COLOR.setRGB(nb[0], nb[1], nb[2]) : CONFETTI[(rnd() * CONFETTI.length) | 0];
          put(6, px + (rnd() - 0.5) * 3, py + (rnd() - 0.5) * 1.5, pz + (rnd() - 0.5) * 3, t0 + rnd() * 0.25, Math.cos(a) * rr, up, Math.sin(a) * rr, 2.0 + rnd() * 1.6,
            0.17 + rnd() * 0.16, 0, col.r, col.g, col.b, 2.4 * I);
        }
        const ng = Math.round(24 * k);
        for (let i = 0; i < ng; i++) {
          randUnit(T); const sp = 5 + rnd() * 9;
          put(1, px, py, pz, t0 + rnd() * 0.3, T.x * sp, T.y * sp * 0.8 + 3, T.z * sp, 0.8 + rnd() * 0.8, 0.5, 0.9, 1.0, 0.9, 0.6, 2.4 * I);
        }
        put(4, px, py, pz, t0, 0, 1, 0, 0.9, 1.5, 9.0, nb[0], nb[1], nb[2], 2.2 * I);
        put(3, px, py, pz, t0, 0, 0, 0, 0.4, 2.0, 8.0, nb[0], nb[1], nb[2], 1.2 * calm * I);
        break;
      }
      default: break;
    }
  }

  function update(frame) {
    let dt = frame && Number.isFinite(frame.dt) ? frame.dt : 0;
    dt = Math.min(Math.max(dt, 0), 0.1);
    clock += dt;
    U.uTime.value = clock;
    if (hi >= lo) {
      for (const a of attrs) {
        a.clearUpdateRanges();
        a.addUpdateRange(lo * 4, (hi - lo + 1) * 4);
        a.needsUpdate = true;
      }
      lo = POOL; hi = -1;
    }
  }

  setQuality(quality);
  return {
    group, mesh, update, emit, setQuality,
    /** number of live particles (diagnostic) */
    liveCount() { let n = 0; for (let i = 0; i < cap; i++) { const age = clock - aP0[i * 4 + 3]; if (age >= 0 && age < aV[i * 4 + 3]) n++; } return n; },
    dispose() { if (group.parent) group.parent.remove(group); geo.dispose(); mat.dispose(); },
  };
}
