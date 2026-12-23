// guides_util.js — shared helpers for the GUIDES modules (rings / pearls / obstacles / corridor lights / gate).
//
//  * wrapDelta / lowerBound         signed wrapped distance along the lap, binary search over s-sorted items
//  * InstanceWindow                 an InstancedMesh that only holds the items inside [playerS - behind, playerS + ahead]
//                                   (wrapped); the instance buffers are rewritten ONLY when that window changes, so the
//                                   per-frame cost is two binary searches. Per-item attribute arrays are the master copy.
//  * GeoBuilder                     tiny merge-with-transform builder (position/normal/aCol/aEm) for low-poly hazard models
//  * LIT_VS / LIT_FS + makeLitMaterial   self-lit stylised "underwater" material (hemisphere + sun + caustics + absorption +
//                                   danger rim/emissive + reduced-fog readability) that does NOT depend on scene lights
//  * shared uniform plumbing (time, fog) re-using the underwater.js uniforms
import * as THREE from 'three';

export const TAU = Math.PI * 2;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const fin = (x, d = 0) => (Number.isFinite(x) ? x : d);

/** Signed wrapped distance (m) from `playerS` to `s` along a closed lap of length L, in [-L/2, L/2). */
export function wrapDelta(s, playerS, L) {
  let d = (s - playerS) % L;
  if (d >= L * 0.5) d -= L; else if (d < -L * 0.5) d += L;
  return d;
}
export const wrapS = (s, L) => ((s % L) + L) % L;

/** index of first element with s[i] >= x in an ascending Float32Array/Array */
export function lowerBound(arr, x, n = arr.length) {
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared uniforms: the underwater.js ones are re-used by reference (so fog colour/density follow the camera depth)
// ---------------------------------------------------------------------------------------------------------------
export function makeShared(uw) {
  const U = uw.state.uniforms;
  return {
    uTime: { value: 0 },
    uDensity: U.uUwDensity,         // exp fog density (live)
    uFog: U.uUwFog,                 // current fog colour (live)
    uFar: { value: 380 },           // distance at which guide visuals fade out completely
    uQ: { value: 2 },
    uReduce: { value: 0 },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// InstanceWindow
// ---------------------------------------------------------------------------------------------------------------
/**
 * opts: { items:[{s}] (sorted by s), mats: Float32Array(16*N) (precomputed instance matrices), attrs: { name: { size, array } } (per-item master arrays),
 *         lod?: Uint8Array(N) (item shows when lod <= quality-1... see setMaxLod), L, geometry, material, name }
 */
export class InstanceWindow {
  constructor({ items, mats, attrs = {}, lod = null, L, geometry, material, name = 'win', renderOrder = 0 }) {
    this.N = items.length;
    this.L = L;
    this.sArr = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.sArr[i] = items[i].s;
    this.mats = mats;
    this.attrs = attrs;
    this.lod = lod;
    this.maxLod = 99;
    this.ahead = 300; this.behind = 40;
    this.cap = 1;
    this.slotOf = new Int32Array(this.N).fill(-1);
    this.ids = new Int32Array(1);
    this._k = [-1, -1, -1, -1, -1];
    this.geometry = geometry;
    this.mesh = null;
    this.material = material;
    this.name = name;
    this.renderOrder = renderOrder;
  }
  /** (re)allocate the instanced buffers for a given window size; call after the max window extent is known. */
  _alloc(ahead, behind) {
    // worst-case number of items inside any window of length ahead+behind
    const L = this.L, W = Math.min(ahead + behind, L), N = this.N;
    let cap = 1;
    if (N > 0) {
      let j = 0;
      for (let i = 0; i < N; i++) {
        const s0 = this.sArr[i];
        if (j < i) j = i;
        while (j < i + N && (j < N ? this.sArr[j] : this.sArr[j - N] + L) < s0 + W) j++;
        cap = Math.max(cap, j - i);
      }
    }
    cap = Math.min(N, cap + 2);
    cap = Math.max(cap, 1);
    if (this.mesh && cap <= this.cap && ahead === this.ahead && behind === this.behind) return;
    this.ahead = ahead; this.behind = behind;
    const oldMesh = this.mesh;
    this.cap = cap;
    this.ids = new Int32Array(cap);
    const geo = this.geometry;
    for (const k in this.attrs) {
      const a = this.attrs[k];
      geo.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(cap * a.size), a.size).setUsage(THREE.DynamicDrawUsage));
    }
    const mesh = new THREE.InstancedMesh(geo, this.material, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.name = this.name;
    mesh.renderOrder = this.renderOrder;
    this.mesh = mesh;
    this._k = [-1, -1, -1, -1, -1];
    this.slotOf.fill(-1);
    this.oldMesh = oldMesh;
  }
  /** Set window extents (m ahead / behind the player) — allocates on first call or when the extents grow. */
  setExtent(ahead, behind) { this._alloc(ahead, behind); }
  /** replace the base geometry (e.g. on a quality change) keeping the instanced per-item attributes */
  swapGeometry(g) {
    const old = this.geometry;
    for (const k in this.attrs) { g.setAttribute(k, old.getAttribute(k)); old.deleteAttribute(k); }
    this.geometry = g;
    if (this.mesh) this.mesh.geometry = g;
    old.dispose();
  }
  setMaxLod(m) { if (m !== this.maxLod) { this.maxLod = m; this._k[4] = -1; } }
  forceRebuild() { this._k[4] = -1; }

  update(playerS) {
    if (!this.mesh) return false;
    const L = this.L, N = this.N;
    const a = wrapS(playerS - this.behind, L), b = a + this.ahead + this.behind;
    const i0 = lowerBound(this.sArr, a, N);
    const r1s = i0; let r1e, r2s = 0, r2e = 0;
    if (b <= L) r1e = lowerBound(this.sArr, b, N);
    else { r1e = N; r2e = lowerBound(this.sArr, b - L, N); }
    const k = this._k;
    if (k[0] === r1s && k[1] === r1e && k[2] === r2s && k[3] === r2e && k[4] === this.maxLod) return false;
    k[0] = r1s; k[1] = r1e; k[2] = r2s; k[3] = r2e; k[4] = this.maxLod;
    this._rebuild(r1s, r1e, r2s, r2e);
    return true;
  }
  _rebuild(r1s, r1e, r2s, r2e) {
    const mesh = this.mesh, cap = this.cap, lod = this.lod, ml = this.maxLod;
    // clear previous mapping
    for (let k = 0; k < mesh.count; k++) this.slotOf[this.ids[k]] = -1;
    const im = mesh.instanceMatrix.array;
    let k = 0;
    for (let pass = 0; pass < 2; pass++) {
      const s = pass ? r2s : r1s, e = pass ? r2e : r1e;
      for (let i = s; i < e && k < cap; i++) {
        if (lod && lod[i] > ml) continue;
        im.set(this.mats.subarray(i * 16, i * 16 + 16), k * 16);
        for (const n in this.attrs) {
          const at = this.attrs[n], sz = at.size, dst = this.geometry.attributes[n].array;
          for (let c = 0; c < sz; c++) dst[k * sz + c] = at.array[i * sz + c];
        }
        this.ids[k] = i; this.slotOf[i] = k; k++;
      }
    }
    mesh.count = k;
    mesh.visible = k > 0;
    mesh.instanceMatrix.needsUpdate = true;
    for (const n in this.attrs) this.geometry.attributes[n].needsUpdate = true;
  }
  /** push the master per-item attributes of item `id` into its slot (if it is currently in the window). */
  touch(id) {
    const k = this.slotOf[id];
    if (k < 0 || !this.mesh) return;
    for (const n in this.attrs) {
      const at = this.attrs[n], sz = at.size, ga = this.geometry.attributes[n];
      for (let c = 0; c < sz; c++) ga.array[k * sz + c] = at.array[id * sz + c];
      ga.needsUpdate = true;
    }
  }
  touchAll() {
    const mesh = this.mesh; if (!mesh) return;
    for (let k = 0; k < mesh.count; k++) {
      const id = this.ids[k];
      for (const n in this.attrs) {
        const at = this.attrs[n], sz = at.size, dst = this.geometry.attributes[n].array;
        for (let c = 0; c < sz; c++) dst[k * sz + c] = at.array[id * sz + c];
      }
    }
    for (const n in this.attrs) this.geometry.attributes[n].needsUpdate = true;
  }
  dispose() {
    if (this.mesh) { this.mesh.dispose && this.mesh.dispose(); }
    this.geometry.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Geometry builder (low-poly hazard models): merge primitives with a transform, per-vertex colour + emissive amount
// ---------------------------------------------------------------------------------------------------------------
const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _nm = new THREE.Matrix3();
export class GeoBuilder {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.em = []; this.uv = []; }
  /**
   * add a three BufferGeometry. opts: { m: Matrix4, color: Color|fn(x,y,z)->Color, emit: number|fn(x,y,z)->number (local coords before m), flat: bool }
   */
  add(geo, { m = null, color = null, emit = 0, flat = false } = {}) {
    let g = geo;
    if (flat) { g = geo.index ? geo.toNonIndexed() : geo.clone(); g.computeVertexNormals(); }
    else if (geo.index) g = geo.toNonIndexed();
    const P = g.attributes.position, N = g.attributes.normal, UV = g.attributes.uv;
    if (m) _nm.getNormalMatrix(m);
    const col = new THREE.Color(1, 1, 1);
    for (let i = 0; i < P.count; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
      const c = typeof color === 'function' ? color(x, y, z) : (color || col);
      const e = typeof emit === 'function' ? emit(x, y, z) : emit;
      _v.set(x, y, z); if (m) _v.applyMatrix4(m);
      _n.set(N.getX(i), N.getY(i), N.getZ(i)); if (m) _n.applyMatrix3(_nm); _n.normalize();
      this.pos.push(_v.x, _v.y, _v.z); this.nor.push(_n.x, _n.y, _n.z);
      this.col.push(c.r, c.g, c.b); this.em.push(e);
      this.uv.push(UV ? UV.getX(i) : 0, UV ? UV.getY(i) : 0);
    }
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aEm', new THREE.Float32BufferAttribute(this.em, 1));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return g;
  }
}

/** Colour helper: hex or Color -> new THREE.Color (linear working space) */
export const col = (c) => (c && c.isColor ? c.clone() : new THREE.Color(c));

// ---------------------------------------------------------------------------------------------------------------
// Lit material (stylised, scene-light independent). Used by obstacles and the gate structure.
//   attributes: position, normal, aCol (vec3), aEm (float emissive amount), [instanced: iData vec4 = phase, hitT, seed, anim]
//   defines:  INSTANCED, FLAT (derivative normals), ANIM (kind of vertex animation: 1 mine 2 urchin 3 kelp 4 coral 5 rock 6 spire 7 beam)
// ---------------------------------------------------------------------------------------------------------------
export const LIT_VS = /* glsl */`
attribute vec3 aCol;
attribute float aEm;
#ifdef INSTANCED
attribute vec4 iData;
#endif
uniform float uTime;
varying vec3 vCol;
varying float vEm;
varying vec3 vW;
varying vec3 vN;
varying vec3 vO;
varying vec4 vData;
varying float vHit;
float h11(float n) { return fract(sin(n * 127.1) * 43758.5453); }
mat3 rotAxis(vec3 a, float t) {
	float c = cos(t), s = sin(t), k = 1.0 - c;
	return mat3(a.x*a.x*k + c, a.x*a.y*k + a.z*s, a.x*a.z*k - a.y*s,
	            a.x*a.y*k - a.z*s, a.y*a.y*k + c, a.y*a.z*k + a.x*s,
	            a.x*a.z*k + a.y*s, a.y*a.z*k - a.x*s, a.z*a.z*k + c);
}
void main() {
	vec3 p = position;
	vec3 nrm = normal;
	vec4 d = vec4(0.0, -1000.0, 0.0, 0.0);
	#ifdef INSTANCED
	d = iData;
	#endif
	float ph = d.x * 6.2831853;
	float hitAge = uTime - d.y;
	float hit = (d.y > -500.0 && hitAge >= 0.0 && hitAge < 1.2) ? exp(-hitAge * 4.2) : 0.0;
	vHit = hit;
	#ifdef ANIM
	{
		#if ANIM == 1       // mine: slow tumble + bob
			mat3 R = rotAxis(normalize(vec3(0.2, 1.0, 0.1)), uTime * 0.35 + ph);
			p = R * p; nrm = R * nrm;
			p.y += sin(uTime * 1.3 + ph) * 0.07;
		#elif ANIM == 2     // urchin: slow spin
			mat3 R = rotAxis(normalize(vec3(0.3, 1.0, 0.2)), uTime * 0.25 + ph);
			p = R * p; nrm = R * nrm;
			p *= 1.0 + 0.025 * sin(uTime * 2.1 + ph);
		#elif ANIM == 3     // kelpknot: writhe
			float w = sin(uTime * 0.9 + ph + position.y * 2.3) * 0.045;
			p.x += w; p.z += cos(uTime * 0.8 + ph + position.x * 2.0) * 0.045;
			mat3 R = rotAxis(normalize(vec3(0.0, 1.0, 0.3)), sin(uTime * 0.3 + ph) * 0.25);
			p = R * p; nrm = R * nrm;
		#elif ANIM == 4     // coral: gentle shiver
			p += vec3(sin(uTime * 1.7 + ph + position.y * 3.0), 0.0, cos(uTime * 1.5 + ph + position.x * 3.0)) * 0.012 * (0.4 + max(position.y, 0.0));
		#elif ANIM == 5     // rock: slow drift tumble
			mat3 R = rotAxis(normalize(vec3(0.5, 0.3, 0.8)), sin(uTime * 0.25 + ph) * 0.12);
			p = R * p; nrm = R * nrm;
			p.y += sin(uTime * 0.8 + ph) * 0.035;
		#elif ANIM == 6     // spire: slow swing + bob
			mat3 R = rotAxis(normalize(vec3(0.0, 1.0, 0.0)), uTime * 0.18 + ph);
			p = R * p; nrm = R * nrm;
			p.y += sin(uTime * 0.9 + ph) * 0.045;
		#elif ANIM == 7     // beam: slow sway about its centre
			mat3 R = rotAxis(normalize(vec3(0.0, 0.0, 1.0)), sin(uTime * 0.45 + ph) * 0.07);
			p = R * p; nrm = R * nrm;
		#endif
	}
	#endif
	// hit shake (object space, decays in ~0.3 s)
	p += (vec3(h11(floor(uTime * 40.0) + d.z), h11(floor(uTime * 40.0) + d.z + 7.0), h11(floor(uTime * 40.0) + d.z + 13.0)) - 0.5) * 0.16 * hit * hit;
	#ifdef INSTANCED
		mat4 M = modelMatrix * instanceMatrix;
	#else
		mat4 M = modelMatrix;
	#endif
	vec4 wp = M * vec4(p, 1.0);
	vW = wp.xyz;
	vN = normalize(mat3(M) * nrm);
	vO = p;
	vCol = aCol;
	vEm = aEm;
	vData = d;
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const LIT_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform vec3  uFog;
uniform float uFar;
uniform float uFogK;           // fog density multiplier for readability (<1)
uniform vec3  uSky, uGround, uSunCol, uSunDir;   // uSunDir = direction TOWARDS the sun
uniform float uAmb, uSunI;
uniform vec3  uDanger, uRimCol;
uniform float uRim;
uniform float uBlink;          // 0..1 how strongly emissive pulses
uniform float uBlinkRate;
uniform float uEmK;
uniform float uLift;
uniform sampler2D uUwCausTex;
uniform float uUwCaus, uUwCausK, uUwDepthDim;
uniform vec3  uUwSunCol, uUwAbsDist, uUwAbsDepth;
uniform vec2  uUwSlant;
uniform float uReduce;
varying vec3 vCol;
varying float vEm;
varying vec3 vW;
varying vec3 vN;
varying vec3 vO;
varying vec4 vData;
varying float vHit;

float hash13(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x) {
	vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
	           mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// glowing cracks: distance to the nearest edge of a jittered cell pattern (cheap 3D worley-ish via two noise bands)
float crackMask(vec3 p, float seed) {
	float a = vnoise(p * 2.1 + seed) - 0.5;
	float b = vnoise(p * 4.3 + seed * 1.7 + 11.0) - 0.5;
	float c = abs(a) * 1.0 + abs(b) * 0.55;
	return 1.0 - smoothstep(0.008, 0.06, c);
}

void main() {
	vec3 V = cameraPosition - vW;
	float dist = length(V); V /= max(dist, 1e-4);
	#ifdef FLAT
		vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
	#else
		vec3 n = normalize(vN);
	#endif
	if (dot(n, V) < 0.0) n = -n;
	vec3 base = vCol;
	float seed = vData.z * 13.1 + vData.x * 7.0;
	float ph = vData.x * 6.2831853;
	float blink = 1.0;
	#ifdef CRACKS
		float ck = crackMask(vO * 1.15, seed);
		base = mix(base, base * 0.55, 0.35 * ck);
	#endif
	// ---- light: hemisphere + sun + sun-dapples ----
	float hemi = n.y * 0.5 + 0.5;
	vec3 amb = mix(uGround, uSky, hemi) * uAmb;
	float ndl = max(dot(n, uSunDir), 0.0);
	vec3 lit = base * (amb + uSunCol * (uSunI * ndl) + uLift);
	// cheap fill from the camera side so silhouettes never go fully black
	lit += base * uSky * 0.12 * max(dot(n, V), 0.0);
	float depth = max(-vW.y, 0.0);
	{
		float fade = exp(-depth * uUwCausK);
		float facing = clamp(n.y * 0.9 + 0.12, 0.0, 1.0);
		if (uUwCaus * facing * fade > 0.004) {
			vec2 xz = vW.xz + vW.y * uUwSlant;
			vec2 p1 = xz * 0.075 + vec2(uTime * 0.019, uTime * 0.011);
			vec2 p2 = mat2(0.8, -0.6, 0.6, 0.8) * xz * 0.118 + vec2(-uTime * 0.015, uTime * 0.021);
			vec3 c = sqrt(texture2D(uUwCausTex, p1).rgb * texture2D(uUwCausTex, p2).rgb);
			lit += base * uUwSunCol * pow(c, vec3(1.35)) * (2.2 * uUwCaus * facing * fade);
		}
	}
	// ---- absorption (reds die first) ----
	lit *= exp(-uUwAbsDepth * depth) * max(exp(-depth * uUwDepthDim), 0.35);
	lit *= exp(-uUwAbsDist * dist * 0.6);
	// ---- danger emissive (pulsing), rim, hit flash ----
	float ndv = clamp(dot(n, V), 0.0, 1.0);
	float pulseT = uTime * uBlinkRate + ph;
	float pulse = mix(1.0, 0.55 + 0.45 * sin(pulseT), uBlink * (1.0 - uReduce * 0.7));
	float em = vEm;
	#ifdef CRACKS
		em = max(em, ck * 1.35);
	#endif
	vec3 emis = uDanger * em * uEmK * pulse;
	#ifdef CRACKS
		emis += vec3(1.0, 0.72, 0.38) * pow(ck, 3.0) * 1.6 * pulse;   // white-hot crack cores
	#endif
	#ifdef BLINKLIGHTS
		// vEm > 1.5 marks blinking beacon lights: hard on/off strobe (<= 2 Hz), phase per instance
		float strobe = step(0.5, fract(uTime * 1.25 + vData.x * 3.0)) * (1.0 - uReduce) + uReduce * 0.7;
		emis = mix(emis, uDanger * 3.2 * mix(0.25, 1.0, strobe) * uEmK + vec3(0.6, 0.15, 0.1) * strobe, step(1.5, vEm));
	#endif
	float rimF = pow(1.0 - ndv, 3.4);
	vec3 rim = uRimCol * rimF * uRim * (0.65 + 0.35 * pulse);
	vec3 col = lit + emis + rim;
	col += vec3(2.4, 1.7, 1.2) * (vHit * vHit);
	col = mix(col, vec3(1.0, 0.9, 0.8) * (0.6 + length(col)), clamp(vHit * 0.5, 0.0, 1.0));
	// ---- fog (reduced density for readability) + far fade into fog ----
	float f = 1.0 - exp(-uDensity * uFogK * dist);
	col = mix(col, uFog, f * 0.9);
	float edge = smoothstep(uFar * 0.82, uFar, dist);
	col = mix(col, uFog, edge);
	gl_FragColor = vec4(col, 1.0);
}
`;

/** Build a lit ShaderMaterial. opts: { instanced, flat, anim, cracks, blinklights, dangerColor, rim, blink, blinkRate, fogK, emK, side } */
export function makeLitMaterial(shared, uw, biome, opts = {}) {
  const L = biome.light || {};
  const pal = biome.palette || {};
  const sunDir = new THREE.Vector3().copy(uw.state.sunLightDir).negate().normalize();   // towards the sun
  const Uw = uw.state.uniforms;
  const defines = {};
  if (opts.instanced) defines.INSTANCED = 1;
  if (opts.flat) defines.FLAT = 1;
  if (opts.anim) defines.ANIM = opts.anim | 0;
  if (opts.cracks) defines.CRACKS = 1;
  if (opts.blinklights) defines.BLINKLIGHTS = 1;
  const amb = fin(L.ambientIntensity, 0.9);
  const mat = new THREE.ShaderMaterial({
    defines,
    vertexShader: LIT_VS,
    fragmentShader: LIT_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFog: shared.uFog, uFar: shared.uFar, uReduce: shared.uReduce,
      uFogK: { value: opts.fogK ?? 0.55 },
      uSky: { value: new THREE.Color(L.skyAmbient || '#7fd8ff') },
      uGround: { value: new THREE.Color(L.groundAmbient || '#1b5a6a') },
      uSunCol: { value: new THREE.Color(L.sunColor || '#fff4d6') },
      uSunDir: { value: sunDir },
      uAmb: { value: opts.amb ?? 0.9 * amb },
      uSunI: { value: opts.sun ?? 0.55 * fin(L.sunIntensity, 2) },
      uDanger: { value: new THREE.Color(opts.dangerColor || pal.accent2 || '#ff4d6d') },
      uRimCol: { value: new THREE.Color(opts.rimColor || opts.dangerColor || pal.accent2 || '#ff4d6d') },
      uRim: { value: opts.rim ?? 0.5 },
      uBlink: { value: opts.blink ?? 0.8 },
      uBlinkRate: { value: opts.blinkRate ?? 3.2 },
      uEmK: { value: opts.emK ?? 2.4 },
      uLift: { value: opts.lift ?? 0.0 },
      uUwCausTex: Uw.uUwCausTex, uUwCaus: Uw.uUwCaus, uUwCausK: Uw.uUwCausK, uUwDepthDim: Uw.uUwDepthDim,
      uUwSunCol: Uw.uUwSunCol, uUwAbsDist: Uw.uUwAbsDist, uUwAbsDepth: Uw.uUwAbsDepth, uUwSlant: Uw.uUwSlant,
    },
    side: opts.side ?? THREE.FrontSide,
    transparent: false,
    depthWrite: true,
  });
  mat.extensions = { derivatives: true };
  return mat;
}

/** Premultiplied-alpha blending (src ONE, dst ONE_MINUS_SRC_ALPHA): additive glow with alpha=0, occluding with alpha>0 */
export function premulBlend(mat) {
  mat.transparent = true;
  mat.blending = THREE.CustomBlending;
  mat.blendEquation = THREE.AddEquation;
  mat.blendSrc = THREE.OneFactor;
  mat.blendDst = THREE.OneMinusSrcAlphaFactor;
  mat.blendSrcAlpha = THREE.OneFactor;
  mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  mat.depthWrite = false;
  return mat;
}

/** unit quad for billboards: positions in [-1,1]^2 */
export function makeQuadGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** compose a 4x4 matrix array slot from position + basis columns (right, up, back) + uniform scale */
export function writeMatrix(arr, i, px, py, pz, ex, ey, ez, fx, fy, fz, gx, gy, gz, sc) {
  const o = i * 16;
  arr[o] = ex * sc; arr[o + 1] = ey * sc; arr[o + 2] = ez * sc; arr[o + 3] = 0;
  arr[o + 4] = fx * sc; arr[o + 5] = fy * sc; arr[o + 6] = fz * sc; arr[o + 7] = 0;
  arr[o + 8] = gx * sc; arr[o + 9] = gy * sc; arr[o + 10] = gz * sc; arr[o + 11] = 0;
  arr[o + 12] = px; arr[o + 13] = py; arr[o + 14] = pz; arr[o + 15] = 1;
}

/** pick the guide-light colour for a biome: cool, distinct from the warm ring accent and the red danger accent. */
export function guideColorFor(biome) {
  const pal = biome.palette || {};
  const table = { shallows: '#8f6bff', fleet: '#a58bff', trench: '#27e8ff' };
  return new THREE.Color(table[biome.id] || pal.glowA || '#9fe8ff');
}
