// craft_exhaust.js — everything luminous behind a racer, in ONE draw call (instanced camera-facing quads, additive, HDR):
//   · flame: a stack of soft discs along each nozzle axis (volumetric look head-on) + an axis-aligned plume streak + a glow sprite
//     (instances in craft-LOCAL space; the craft's matrixWorld is fed through a uniform in onBeforeRender, so pose order never matters)
//   · wake: a ring buffer of puffs + bubbles emitted at the nozzles in WORLD space (stretched along the direction of travel,
//     they read as a tapered ribbon from the side and as a bubble column from behind). No per-frame allocation.
// Instance layout (4 x vec4):  aA = (x,y,z,t0|t)  aB = (dx,dy,dz,kind)  aC = (size0,size1,intensity,seed)  aD = (life,stretch,tint,0)
// kinds: 0 puff · 1 flame disc · 2 flame plume streak · 3 nozzle glow · 4 bubble · -1 dead
import * as THREE from 'three';

const VS = /* glsl */`
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
attribute vec4 aD;
uniform float uTime;
uniform mat4 uCraftM;
uniform vec4 uFlame;       // x plume length (m), y brightness, z whiteness 0..1, w turbulence
uniform vec3 uAccent;
uniform vec3 uHot;
uniform float uUwDensity;
uniform float uStun;
uniform vec3 uNearG;       // near-camera guard of the flame / glow sprites: x = fully off (m), y = fully on (m), z = max sprite radius / distance
varying vec2 vUv;
varying vec4 vP;           // x kind, y plume coordinate, z stretch ratio, w fade
varying vec3 vCol;
float h11(float n) { return fract(sin(n * 127.1) * 43758.5453); }
void main() {
	float kind = aB.w;
	vec2 corner = position.xy;
	if (kind < -0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	vec3 wc; vec3 wd; float rad; float halfLen; float inten; vec3 col; float tt = 0.0;
	float seed = aC.w;
	if (kind < 0.5 || kind > 3.5) {
		// ---------------- wake puff / bubble (world space) ----------------
		float age = uTime - aA.w;
		float ph = age / max(aD.x, 0.001);
		if (age < 0.0 || ph >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
		vec3 jit = vec3(h11(seed) - 0.5, h11(seed + 1.7) - 0.5, h11(seed + 3.1) - 0.5);
		if (kind < 0.5) {
			wc = aA.xyz + jit * age * 0.9 + vec3(0.0, 0.18 * age * age, 0.0);
			rad = mix(aC.x, aC.y, 1.0 - (1.0 - ph) * (1.0 - ph));
			halfLen = max(rad, aD.y * (1.0 - 0.45 * ph));
			inten = aC.z * pow(1.0 - ph, 1.7) * smoothstep(0.0, 0.05, ph);
			vec3 hot = mix(uHot, uAccent, smoothstep(0.0, 0.28, ph));
			col = mix(hot, vec3(0.55, 0.88, 1.0), smoothstep(0.2, 1.0, ph) * 0.75);
		} else {
			wc = aA.xyz + jit * age * 1.6 + vec3(sin(age * 3.0 + seed * 9.0) * 0.1, 0.35 * age + 0.35 * age * age, cos(age * 2.6 + seed * 7.0) * 0.1);
			rad = aC.x; halfLen = rad;
			inten = aC.z * (1.0 - ph * ph) * smoothstep(0.0, 0.08, ph);
			col = mix(vec3(0.7, 0.95, 1.0), uAccent * 0.6 + 0.5, 0.3);
		}
		wd = aB.xyz;
		tt = ph;
	} else {
		// ---------------- flame (craft-local space) ----------------
		float len = uFlame.x;
		float fl = 0.86 + 0.14 * sin(uTime * 38.0 + seed * 31.0) + 0.08 * sin(uTime * 71.0 + seed * 17.0);
		fl *= 1.0 - uStun * (0.25 + 0.5 * step(0.5, fract(sin(floor(uTime * 16.0) + seed * 13.0) * 437.5)));
		vec3 ld = aB.xyz;
		float whit = uFlame.z;
		if (kind < 1.5) {
			float t = aA.w;
			vec3 lp = aA.xyz + ld * (t * len * fl);
			wc = (uCraftM * vec4(lp, 1.0)).xyz;
			rad = aC.x * mix(0.52, 1.05, sqrt(t)) * (0.92 + 0.16 * fl) * (1.0 + 0.25 * uFlame.w);   // diverging plume: tight white core, wide coloured halo
			halfLen = rad;
			inten = aD.y * pow(1.0 - t, 1.25) * uFlame.y * fl;
			float tw = t / mix(0.9, 1.8, whit);
			col = mix(mix(vec3(1.0, 0.98, 0.94), uAccent * 1.3, 0.3), uAccent * 1.3, smoothstep(0.0, 0.75, tw));   // hot core stays tinted by the craft's accent (a pure white core clips the whole plume to white under bloom)
			wd = mat3(uCraftM) * ld; tt = t;
		} else if (kind < 2.5) {
			vec3 lp = aA.xyz + ld * (len * fl * 0.5);
			wc = (uCraftM * vec4(lp, 1.0)).xyz;
			rad = aC.x * 0.62 * (1.0 + 0.3 * uFlame.w);
			halfLen = len * fl * 0.5;
			inten = aD.y * uFlame.y;
			col = mix(uAccent * 1.1, vec3(1.0, 0.95, 0.9), 0.3 + 0.35 * whit);
			wd = mat3(uCraftM) * ld;
		} else {
			wc = (uCraftM * vec4(aA.xyz, 1.0)).xyz;
			rad = aC.x * (1.0 + 0.2 * whit) * (0.94 + 0.12 * fl);      // (was 1+0.45*whit: the boosted glow read as a big white blob from the chase camera)
			halfLen = rad;
			inten = aD.y * uFlame.y * fl;
			col = mix(uAccent * 1.2, vec3(1.0, 0.95, 0.9), 0.22 + 0.25 * whit);
			wd = mat3(uCraftM) * ld;
		}
	}
	vec3 cv = (viewMatrix * vec4(wc, 1.0)).xyz;
	float dist = length(cv);
	// near-camera guard for the HDR flame / nozzle glow: a rival passing a few metres from the lens must not flood the frame with
	// two white suns. The sprite radius is capped to a fraction of its distance (the own craft, 7-9 m away in the chase view, sits
	// below the cap: untouched) and the intensity fades out inside ~4.5 m.
	float nearGlow = 1.0;
	if (kind > 0.5 && kind < 3.5) {
		float cap = dist * uNearG.z;
		rad = min(rad, max(cap, 0.04));
		halfLen = min(halfLen, max(cap * 6.0, rad));
		nearGlow = smoothstep(uNearG.x, uNearG.y, dist);
	}
	vec3 dv = mat3(viewMatrix) * wd;
	// stretched capsule with PERSPECTIVE-correct screen extent: project the two ends of the axis segment (centre +- axis*(halfLen-rad))
	// onto the image plane, so a wake seen from behind stays one continuous ribbon running towards the vanishing point
	float segH = max(halfLen - rad, 0.0);
	vec2 ax = vec2(1.0, 0.0);
	float along = rad;
	vec2 mid = cv.xy;
	if (segH > 1e-4) {
		vec3 A = cv - dv * segH, B = cv + dv * segH;
		const float nz = -0.12;
		if (A.z > nz && B.z > nz) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
		if (A.z > nz) A = mix(A, B, (nz - A.z) / (B.z - A.z));
		if (B.z > nz) B = mix(A, B, (nz - A.z) / (B.z - A.z)) ;
		vec2 pA = A.xy / -A.z, pB = B.xy / -B.z;
		vec2 dp = pB - pA;
		float dl = length(dp);
		float zc = -cv.z;
		if (dl > 1e-6) ax = dp / dl;
		along = rad + 0.5 * dl * zc;
		mid = 0.5 * (pA + pB) * zc;
	}
	if (kind > 1.5 && kind < 2.5) inten *= smoothstep(0.1, 1.5, (along - rad) / max(rad, 1e-4));   // axis streak vanishes head-on (discs take over)
	vec2 perp = vec2(-ax.y, ax.x);
	cv.xy = mid + ax * corner.x * along + perp * corner.y * rad;
	float fogF = 1.0 - exp(-uUwDensity * dist);
	// wake puffs fade out close to the camera (a rival's boost wake must not blind the player streaming through it)
	float nearF = (kind < 0.5 || kind > 3.5) ? smoothstep(1.2, 9.0, dist) : nearGlow;
	vUv = corner;
	vP = vec4(kind, tt, along / max(rad, 1e-4), (1.0 - fogF) * nearF);
	vCol = col * inten;
	gl_Position = projectionMatrix * vec4(cv, 1.0);
}`;

const FS = /* glsl */`
varying vec2 vUv;
varying vec4 vP;
varying vec3 vCol;
void main() {
	float kind = vP.x;
	vec2 p = vec2(vUv.x * vP.z, vUv.y);
	float dx = max(abs(p.x) - (vP.z - 1.0), 0.0);
	float d = length(vec2(dx, p.y));
	if (d >= 1.0) discard;
	float a;
	if (kind > 3.5) {
		float rim = smoothstep(0.55, 0.9, d) * (1.0 - smoothstep(0.9, 1.0, d));
		float hl = exp(-pow(length(p - vec2(-0.36, 0.36)) / 0.2, 2.0));
		a = rim * 0.85 + hl * 1.3 + (1.0 - d) * 0.1;
	} else if (kind > 1.5 && kind < 2.5) {
		float tt = vUv.x * 0.5 + 0.5;
		a = pow(1.0 - d, 1.5) * (1.0 - tt) * smoothstep(0.0, 0.05, tt);
	} else if (kind > 2.5) {
		float c = 1.0 - d;
		a = c * c * c + 0.35 * pow(c, 8.0);
	} else {
		a = pow(1.0 - d, kind > 0.5 ? 2.2 : 2.0);
	}
	float k = a * vP.w;
	gl_FragColor = vec4(vCol * k, k);
}`;

/**
 * Create the exhaust renderer for one craft.
 * o: { nozzles:[{x,y,z,r}], accent:Color, hot?:Color, object3D, quality, reduceMotion, isPlayer }
 */
export function createExhaust(ctx, o) {
  const uw = ctx.uw;
  const nz = o.nozzles;
  const DISCS = 7;
  const flameCount = nz.length * (DISCS + 2);
  const trailMax = nz.length * 100 + 8;
  const total = flameCount + trailMax;
  const aA = new Float32Array(total * 4), aB = new Float32Array(total * 4), aC = new Float32Array(total * 4), aD = new Float32Array(total * 4);
  for (let i = 0; i < total; i++) aB[i * 4 + 3] = -1;

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const attrs = [['aA', aA], ['aB', aB], ['aC', aC], ['aD', aD]].map(([n, arr]) => {
    const at = new THREE.InstancedBufferAttribute(arr, 4); at.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(n, at); return at;
  });
  geo.instanceCount = total;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const U = {
    uTime: { value: 0 }, uCraftM: { value: new THREE.Matrix4() }, uFlame: { value: new THREE.Vector4(1.6, 1, 0, 0) },
    uAccent: { value: o.accent.clone() }, uHot: { value: o.hot ? o.hot.clone() : new THREE.Color(1.0, 0.92, 0.8) },
    uUwDensity: uw && uw.state ? uw.state.uniforms.uUwDensity : { value: 0.01 }, uStun: { value: 0 },
    uNearG: { value: o.isPlayer ? new THREE.Vector3(1.2, 4.5, 0.22) : new THREE.Vector3(2.0, 7.5, 0.14) },   // rivals fade earlier: they pass close to the lens
  };
  const mat = new THREE.ShaderMaterial({
    name: 'DeepwakeExhaust', vertexShader: VS, fragmentShader: FS, uniforms: U,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'craft-exhaust';
  mesh.frustumCulled = false;
  mesh.renderOrder = 30;
  // world-space mesh living under the craft: never inherit the craft transform
  mesh.matrixAutoUpdate = false; mesh.matrixWorldAutoUpdate = false;
  const obj = o.object3D;
  mesh.onBeforeRender = () => { U.uCraftM.value.copy(obj.matrixWorld); };

  // ---- flame instances (static, local space) ----
  let discs = DISCS;
  function writeFlames() {
    let i = 0;
    for (let n = 0; n < nz.length; n++) {
      const N = nz[n], seed0 = n * 7.31 + 1.3;
      for (let k = 0; k < DISCS + 2; k++, i++) {
        const b = i * 4;
        aA[b] = N.x; aA[b + 1] = N.y; aA[b + 2] = N.z + 0.02;
        aB[b] = 0; aB[b + 1] = 0; aB[b + 2] = 1;
        aC[b] = N.r; aC[b + 3] = seed0 + k * 0.37;
        aD[b] = 1; aD[b + 2] = 0;
        if (k < DISCS) {
          const t = k / (DISCS - 1);
          const used = k % Math.max(1, Math.round(DISCS / discs)) === 0 || discs >= DISCS;
          aA[b + 3] = t * 0.96; aB[b + 3] = used ? 1 : -1;
          aD[b + 1] = 0.32 * (0.6 + 0.4 * N.r / 0.3);
        } else if (k === DISCS) { aA[b + 3] = 0; aB[b + 3] = 2; aD[b + 1] = 0.55; }
        else { aA[b + 3] = 0; aB[b + 3] = 3; aC[b] = N.r * 3.3; aD[b + 1] = 0.5; }
      }
    }
    attrs.forEach(a => { a.needsUpdate = true; });
  }

  // ---- wake ring buffer ----
  let trailCap = trailMax, head = 0, rate = 45, bubbleRate = 14, quality = 2, vaporOn = true, vapCtr = 0;
  let acc = 0, bubbleAcc = 0, clock = 0, seedCtr = 1;
  const prev = nz.map(() => new THREE.Vector3()), cur = nz.map(() => new THREE.Vector3()), tmp = new THREE.Vector3(), dirV = new THREE.Vector3();
  let havePrev = false, dirty = true;

  function setQuality(q) {
    quality = q === 0 || q === 1 ? q : 2;
    discs = [3, 5, 7][quality];
    rate = [20, 32, 46][quality]; bubbleRate = [0, 9, 15][quality]; vaporOn = quality > 0;
    trailCap = Math.min(trailMax, Math.ceil(nz.length * (rate * 1.05 + (vaporOn ? rate / 3 * 1.4 : 0) + bubbleRate * 1.8) + 4));
    geo.instanceCount = flameCount + trailCap;
    // kill everything in the trail region (cheap, avoids stale slots beyond the new capacity)
    for (let i = flameCount; i < total; i++) aB[i * 4 + 3] = -1;
    head = 0;
    writeFlames();
  }

  function put(px, py, pz, t0, dx, dy, dz, kind, s0, s1, inten, life, stretch) {
    const i = flameCount + head; head = (head + 1) % trailCap;
    const b = i * 4;
    aA[b] = px; aA[b + 1] = py; aA[b + 2] = pz; aA[b + 3] = t0;
    aB[b] = dx; aB[b + 1] = dy; aB[b + 2] = dz; aB[b + 3] = kind;
    aC[b] = s0; aC[b + 1] = s1; aC[b + 2] = inten; aC[b + 3] = (seedCtr = (seedCtr * 16807 + 11) % 2147483647) / 2147483647 * 40;
    aD[b] = life; aD[b + 1] = stretch;
    dirty = true;
  }

  /** st: { dt, speed, bp (0..1 boost), stun }. Call after the craft's transform is set for this frame. */
  function update(dt, st) {
    if (!(dt >= 0)) dt = 0;
    clock += dt;
    U.uTime.value = clock;
    const bp = st.bp;
    // flame shape
    const spd = Math.min(1.25, Math.max(0, st.speed / 110));
    const len = (0.95 + 0.9 * spd + 2.6 * bp) * (1 - 0.45 * st.stun);
    U.uFlame.value.set(len, (0.8 + 0.5 * spd + 1.0 * bp) * (1 - 0.3 * st.stun), Math.min(1, 0.15 + bp), bp);
    U.uStun.value = st.stun;
    // wake emission
    obj.updateWorldMatrix(true, false);
    const M = obj.matrixWorld;
    for (let n = 0; n < nz.length; n++) { tmp.set(nz[n].x, nz[n].y, nz[n].z + 0.12).applyMatrix4(M); cur[n].copy(tmp); }
    if (!havePrev) { for (let n = 0; n < nz.length; n++) prev[n].copy(cur[n]); havePrev = true; }
    if (dt > 0) {
      let moved = cur[0].distanceTo(prev[0]);
      if (!(moved < 60)) { for (let n = 0; n < nz.length; n++) prev[n].copy(cur[n]); moved = 0; acc = 0; bubbleAcc = 0; }   // teleport: do not bridge
      const emitDt = 1 / rate;
      const speedNow = moved / dt;
      acc += dt;
      let guard = 8;
      while (acc >= emitDt && guard-- > 0) {
        acc -= emitDt;
        const f = Math.max(0, Math.min(1, 1 - acc / dt));
        const life = 0.5 + 0.5 * bp + 0.12 * spd;
        const stretch = Math.max(0.25, speedNow * emitDt * 0.85);
        for (let n = 0; n < nz.length; n++) {
          tmp.copy(prev[n]).lerp(cur[n], f);
          dirV.copy(cur[n]).sub(prev[n]);
          if (dirV.lengthSq() < 1e-6) dirV.set(0, 0, 1).transformDirection(M); else dirV.normalize();
          const r = nz[n].r;
          put(tmp.x, tmp.y, tmp.z, clock - acc, dirV.x, dirV.y, dirV.z, 0, r * 1.0, r * (3.0 + 2.0 * bp), 0.5 + 0.8 * bp, life, stretch);
          if (vaporOn && (vapCtr + n) % 3 === 0) put(tmp.x, tmp.y, tmp.z, clock - acc, dirV.x, dirV.y, dirV.z, 0, r * 2.2, r * (5.5 + 2.6 * bp), 0.09 + 0.12 * bp, life * 1.7, stretch * 1.6);
        }
        vapCtr++;
      }
      if (bubbleRate > 0) {
        bubbleAcc += dt;
        const bDt = 1 / bubbleRate;
        let g2 = 6;
        while (bubbleAcc >= bDt && g2-- > 0) {
          bubbleAcc -= bDt;
          const f = Math.max(0, Math.min(1, 1 - bubbleAcc / dt));
          for (let n = 0; n < nz.length; n++) {
            tmp.copy(prev[n]).lerp(cur[n], f);
            const r = nz[n].r;
            const ox = (Math.random() - 0.5) * r * 1.4, oy = (Math.random() - 0.5) * r * 1.4;
            put(tmp.x + ox, tmp.y + oy, tmp.z, clock - bubbleAcc, 0, 0, 1, 4, 0.05 + Math.random() * 0.09, 0, 0.9 + 0.6 * bp, 1.0 + Math.random() * 0.8, 0);
          }
        }
      }
      for (let n = 0; n < nz.length; n++) prev[n].copy(cur[n]);
    }
    if (dirty) { attrs.forEach(a => { a.needsUpdate = true; }); dirty = false; }
  }

  function reset() { for (let i = flameCount; i < total; i++) aB[i * 4 + 3] = -1; head = 0; havePrev = false; acc = 0; bubbleAcc = 0; attrs.forEach(a => { a.needsUpdate = true; }); }

  setQuality(o.quality === undefined ? 2 : o.quality);
  return {
    mesh, uniforms: U, update, setQuality, reset,
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
