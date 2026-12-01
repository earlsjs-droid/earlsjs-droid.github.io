// guides_rings.js — boost rings (luminous gates with flowing chevrons) + the faint "line" that links the rings of a chain.
//
// One ring = ONE instanced draw call for all visible rings. The geometry is built for a unit-radius ring facing -Z (travel
// direction), instance scale = ring radius:
//   part 0  torus (bright core, tube thickens with distance so it never disappears)       part 3  faint inner disc
//   part 1  chevron shell: a short cylinder with > > > chevrons flowing along the travel direction
//   part 2  soft outer halo annulus                                                        part 4  expanding ripple band (on pass)
// Per-instance `iInfo` = (passTime, byPlayer, phase, dim). Blending is premultiplied (additive glow + darkening core).
import * as THREE from 'three';
import { InstanceWindow, premulBlend, writeMatrix, TAU, clamp, fin } from './guides_util.js';

const RING_PAD = 0.8;          // visible ring radius = ring.r + RING_PAD (the pass-through zone sits visibly inside)
const TUBE = 0.082;            // torus tube radius in unit-ring units (≈ 0.45 m)

// ---------------------------------------------------------------------------------------------------------------
function buildRingGeometry(seg, tubeSeg) {
  const pos = [], cen = [], nor = [], uvp = [], idx = [];
  let base = 0;
  const push = (px, py, pz, cx, cy, cz, nx, ny, nz, u, v, part) => {
    pos.push(px, py, pz); cen.push(cx, cy, cz); nor.push(nx, ny, nz); uvp.push(u, v, part);
  };
  // part 0: torus
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
    for (let j = 0; j <= tubeSeg; j++) {
      const ph = (j / tubeSeg) * TAU, cp = Math.cos(ph), sp = Math.sin(ph);
      const nx = c * cp, ny = s * cp, nz = sp;
      push(c + nx * TUBE, s + ny * TUBE, nz * TUBE, c, s, 0, nx, ny, nz, i / seg, j / tubeSeg, 0);
    }
  }
  for (let i = 0; i < seg; i++) for (let j = 0; j < tubeSeg; j++) {
    const a = base + i * (tubeSeg + 1) + j, b = a + tubeSeg + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  base = pos.length / 3;
  // part 1: chevron shell (cylinder, radius 0.965, z from +0.34 (behind) to -0.34 (ahead); v = 0 behind .. 1 ahead)
  const SH = 0.62, SZ = 4;
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k <= SZ; k++) {
      const w = k / SZ;                       // 0 behind .. 1 ahead
      const z = SH - w * 2 * SH;
      push(c * 0.965, s * 0.965, z, c * 0.965, s * 0.965, z, c, s, 0, i / seg, w, 1);
    }
  }
  for (let i = 0; i < seg; i++) for (let k = 0; k < SZ; k++) {
    const a = base + i * (SZ + 1) + k, b = a + SZ + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  base = pos.length / 3;
  // part 2: halo annulus (r 0.90 .. 1.75)   uv.y = 0 inner .. 1 outer
  const HR = 2;
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k <= HR; k++) {
      const r = 0.9 + (k / HR) * 0.85;
      push(c * r, s * r, 0, c * r, s * r, 0, 0, 0, 1, i / seg, k / HR, 2);
    }
  }
  for (let i = 0; i < seg; i++) for (let k = 0; k < HR; k++) {
    const a = base + i * (HR + 1) + k, b = a + HR + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  base = pos.length / 3;
  // part 3: inner disc (fan with 2 rings), uv = position.xy
  const DR = 2;
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k <= DR; k++) {
      const r = (k / DR) * 0.9;
      push(c * r, s * r, 0, c * r, s * r, 0, 0, 0, 1, c * (k / DR), s * (k / DR), 3);
    }
  }
  for (let i = 0; i < seg; i++) for (let k = 0; k < DR; k++) {
    const a = base + i * (DR + 1) + k, b = a + DR + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  base = pos.length / 3;
  // part 4: ripple band (r 0.94 .. 1.06), scaled up in the vertex shader after a pass
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k <= 1; k++) {
      const r = 0.94 + k * 0.12;
      push(c * r, s * r, 0, c * r, s * r, 0, 0, 0, 1, i / seg, k, 4);
    }
  }
  for (let i = 0; i < seg; i++) {
    const a = base + i * 2, b = a + 2;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aCen', new THREE.Float32BufferAttribute(cen, 3));
  g.setAttribute('aNor', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aUvp', new THREE.Float32BufferAttribute(uvp, 3));
  g.setIndex(idx);
  return g;
}

const RING_VS = /* glsl */`
attribute vec3 aCen;
attribute vec3 aNor;
attribute vec3 aUvp;
attribute vec4 iInfo;      // x passTime, y byPlayer, z phase, w dim
uniform float uTime;
uniform float uTube;
varying vec3 vUvp;
varying vec4 vInfo;
varying vec3 vW;
varying vec3 vNrm;
varying float vDist;
void main() {
	float part = aUvp.z;
	mat4 M = modelMatrix * instanceMatrix;
	float R = length(M[0].xyz);
	vec3 centre = M[3].xyz;
	float d = length(centre - cameraPosition);
	vec3 p = position;
	float age = uTime - iInfo.x;
	if (part < 0.5) {
		// torus: keep a minimum on-screen thickness (tube radius in metres grows with distance)
		float tubeM = max(uTube * R, d * 0.0034);
		tubeM = min(tubeM, uTube * R * 3.6);
		p = aCen + aNor * (tubeM / R);
	} else if (part > 3.5) {
		// ripple band: expands after a pass, collapsed otherwise
		float k = 1.0 + max(age, 0.0) * 2.6;
		if (iInfo.x < -500.0 || age < 0.0 || age > 0.85) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
		p.xy *= k;
	} else if (part > 1.5 && part < 2.5) {
		// halo breathes a little
		float k = 1.0 + 0.03 * sin(uTime * 2.2 + iInfo.z * 6.28);
		p.xy *= k;
	}
	vec4 wp = M * vec4(p, 1.0);
	vW = wp.xyz;
	vNrm = normalize(mat3(M) * aNor);
	vUvp = aUvp;
	vInfo = iInfo;
	vDist = length(wp.xyz - cameraPosition);
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const RING_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform float uFar;
uniform float uReduce;
uniform float uFogK;
uniform vec3 uAccent;
uniform vec3 uFlash;
uniform float uBright;
varying vec3 vUvp;
varying vec4 vInfo;
varying vec3 vW;
varying vec3 vNrm;
varying float vDist;
void main() {
	float part = vUvp.z;
	float age = uTime - vInfo.x;
	float live = (vInfo.x > -500.0 && age > 0.0 && age < 2.0) ? 1.0 : 0.0;
	float fl = live * exp(-age * 3.3);                      // flash decay
	float flK = fl * mix(0.26, 0.9, vInfo.y);               // player pass = strong, rival pass = soft
	float dipK = (live > 0.5 && vInfo.y < 0.5) ? mix(0.62, 1.0, smoothstep(0.0, 1.3, age)) : 1.0;   // rival pass: the ring dips a little
	float pulse = 1.0 - uReduce * 0.0;
	pulse = 0.93 + 0.07 * sin(uTime * 3.1 + vInfo.z * 6.2831853) * (1.0 - 0.7 * uReduce);
	vec3 col = vec3(0.0);
	float a = 0.0;
	vec3 hot = vec3(1.0, 0.95, 0.82);
	if (part < 0.5) {
		vec3 V = normalize(cameraPosition - vW);
		float ndv = abs(dot(normalize(vNrm), V));
		float core = pow(ndv, 2.2);
		col = mix(uAccent * 1.7, mix(uAccent, hot, 0.62) * 3.4, smoothstep(0.45, 1.0, core));
		float th = vUvp.x * 6.2831853;
		float bead = pow(max(0.0, cos((th - uTime * 1.7 * (1.0 - 0.6 * uReduce) - vInfo.z * 6.0) * 2.0)), 14.0);
		col += uAccent * bead * 2.2 + hot * bead * 0.7;
		col *= pulse;
		a = 0.5 * (0.35 + 0.65 * core);
	} else if (part < 1.5) {
		// chevrons > > > flowing in the travel direction (vUvp.y: 0 behind .. 1 ahead)
		float w = vUvp.y;
		float x = abs(fract(vUvp.x * 12.0) - 0.5);                 // 0 at the chevron apex lines
		float p = w * 2.2 - uTime * 1.5 * (1.0 - 0.55 * uReduce) + (0.5 - x) * 0.85 + vInfo.z;
		float f = fract(p);
		float m = smoothstep(0.0, 0.14, f) * (1.0 - smoothstep(0.30, 0.46, f));
		float env = smoothstep(0.0, 0.3, w) * (1.0 - smoothstep(0.55, 1.0, w));
		col = uAccent * (1.7 * m * env + 0.05 * env) + hot * m * env * 0.4;
		col *= pulse;
	} else if (part < 2.5) {
		float h = 1.0 - vUvp.y;
		h = h * h * h;
		col = uAccent * (0.85 * h) * pulse;
	} else if (part < 3.5) {
		float r = length(vUvp.xy);
		float rim = smoothstep(0.55, 1.0, r);
		float rings = pow(0.5 + 0.5 * sin(r * 15.0 + uTime * 2.6 * (1.0 - 0.6 * uReduce)), 2.0);   // rings flow inward = forward
		col = uAccent * (0.07 + 0.12 * rim + 0.16 * rings * (0.4 + r)) * pulse;
	} else {
		float band = 1.0 - abs(vUvp.y - 0.5) * 2.0;
		float k = clamp(1.0 - age / 0.85, 0.0, 1.0);
		col = mix(uAccent * 1.6, uFlash * 3.2, vInfo.y) * band * k * k * mix(0.4, 1.0, vInfo.y);
	}
	// pass flash: whites the whole thing out and floods the interior
	float hotFlash = clamp(flK * 1.15, 0.0, 1.0);
	if (part < 0.5) col = mix(col, uFlash * 4.4, hotFlash * 0.85);
	else if (part < 1.5) col = mix(col, uFlash * 2.6, hotFlash * 0.7);
	else if (part < 2.5) col = mix(col, uFlash * 1.6, hotFlash * 0.6);
	else if (part < 3.5) col += uFlash * flK * 0.28;
	col *= vInfo.w * uBright * dipK;
	// reduced fog attenuation so rings read from far away, then fade out at the culling edge
	float att = exp(-uDensity * vDist * uFogK) * (1.0 - smoothstep(uFar * 0.74, uFar, vDist));
	// soften when the camera is right at / inside the torus
	float nearFade = smoothstep(1.2, 5.0, vDist) * mix(0.3, 1.0, smoothstep(5.0, 60.0, vDist));
	col *= att * nearFade; a *= att * nearFade;
	gl_FragColor = vec4(col, a);
}
`;

// ---------------------------------------------------------------------------------------------------------------
// Chain links: camera-facing ribbons with flowing dashes. Shared with the corridor "current lines" (guides_lights.js)
// ---------------------------------------------------------------------------------------------------------------
export const RIBBON_VS = /* glsl */`
attribute vec3 aDir;       // tangent of the polyline at this vertex
attribute vec4 aRib;       // x side (-1/+1), y arc length (m), z width scale, w extra (envelope 0..1)
uniform float uWidth;      // base half width (m)
uniform float uPix;        // min half width per metre of distance
varying vec4 vRib;
varying float vDist;
void main() {
	vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
	vec3 toCam = cameraPosition - wp;
	float d = length(toCam);
	vec3 side = normalize(cross(aDir, toCam / max(d, 1e-3)));
	float w = max(uWidth * aRib.z, d * uPix) ;
	wp += side * aRib.x * w;
	vRib = aRib;
	vDist = d;
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
export const RIBBON_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform float uFar;
uniform float uFogK;
uniform float uReduce;
uniform vec3 uColor;
uniform float uBright;
uniform float uDashLen;
uniform float uSpeed;
uniform float uBase;
varying vec4 vRib;
varying float vDist;
void main() {
	float across = 1.0 - abs(vRib.x);
	float prof = across * across * (3.0 - 2.0 * across);
	float ph = fract((vRib.y - uTime * uSpeed * (1.0 - 0.5 * uReduce)) / uDashLen);
	float dash = smoothstep(0.0, 0.18, ph) * (1.0 - smoothstep(0.30, 0.62, ph));
	float inten = (uBase + (1.0 - uBase) * dash) * vRib.w;
	float att = exp(-uDensity * vDist * uFogK) * (1.0 - smoothstep(uFar * 0.78, uFar, vDist)) * smoothstep(10.0, 55.0, vDist);
	vec3 col = uColor * (uBright * prof * inten * att);
	gl_FragColor = vec4(col, 0.0);
}
`;

/** Build a camera-facing ribbon geometry from polylines. lines: [{ pts: Float32Array(3n) world, s: Float32Array(n) arc length, env: Float32Array(n)|null, wScale }] */
export function buildRibbonGeometry(lines) {
  let nv = 0, ni = 0;
  for (const l of lines) { const n = l.pts.length / 3; nv += n * 2; ni += (n - 1) * 6; }
  const pos = new Float32Array(nv * 3), dir = new Float32Array(nv * 3), rib = new Float32Array(nv * 4), idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const l of lines) {
    const n = l.pts.length / 3;
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let dx = l.pts[i1 * 3] - l.pts[i0 * 3], dy = l.pts[i1 * 3 + 1] - l.pts[i0 * 3 + 1], dz = l.pts[i1 * 3 + 2] - l.pts[i0 * 3 + 2];
      const len = Math.hypot(dx, dy, dz) || 1; dx /= len; dy /= len; dz /= len;
      for (let sd = 0; sd < 2; sd++) {
        const v = vo + i * 2 + sd;
        pos[v * 3] = l.pts[i * 3]; pos[v * 3 + 1] = l.pts[i * 3 + 1]; pos[v * 3 + 2] = l.pts[i * 3 + 2];
        dir[v * 3] = dx; dir[v * 3 + 1] = dy; dir[v * 3 + 2] = dz;
        rib[v * 4] = sd ? 1 : -1; rib[v * 4 + 1] = l.s[i]; rib[v * 4 + 2] = l.wScale || 1; rib[v * 4 + 3] = l.env ? l.env[i] : 1;
      }
    }
    for (let i = 0; i < n - 1; i++) {
      const a = vo + i * 2;
      idx[io++] = a; idx[io++] = a + 1; idx[io++] = a + 2; idx[io++] = a + 1; idx[io++] = a + 3; idx[io++] = a + 2;
    }
    vo += n * 2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
  g.setAttribute('aRib', new THREE.BufferAttribute(rib, 4));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

export function makeRibbonMaterial(shared, { color, bright = 1, width = 0.12, pix = 0.0016, dashLen = 14, speed = 22, base = 0.35, fogK = 0.3 }) {
  const m = new THREE.ShaderMaterial({
    vertexShader: RIBBON_VS, fragmentShader: RIBBON_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFar: shared.uFar, uReduce: shared.uReduce,
      uFogK: { value: fogK }, uColor: { value: new THREE.Color(color) }, uBright: { value: bright },
      uWidth: { value: width }, uPix: { value: pix }, uDashLen: { value: dashLen }, uSpeed: { value: speed }, uBase: { value: base },
    },
    side: THREE.DoubleSide,
  });
  premulBlend(m);
  m.depthTest = true;
  return m;
}

// ---------------------------------------------------------------------------------------------------------------
export function createRings(env) {
  const { ctx, shared, track, course, L, accent } = env;
  const rings = course.rings || [];
  const N = rings.length;
  const tf = track.frameAt(0);   // a TrackFrame to reuse
  const mats = new Float32Array(Math.max(N, 1) * 16);
  const info = new Float32Array(Math.max(N, 1) * 4);
  for (let i = 0; i < N; i++) {
    const r = rings[i];
    track.frameAt(r.s, tf);
    const px = tf.pos.x + tf.right.x * r.u + tf.up.x * r.v;
    const py = tf.pos.y + tf.right.y * r.u + tf.up.y * r.v;
    const pz = tf.pos.z + tf.right.z * r.u + tf.up.z * r.v;
    const R = fin(r.r, 4.4) + RING_PAD;
    // local +X = right, +Y = up, +Z = -tangent (so -Z = travel)
    writeMatrix(mats, i, px, py, pz, tf.right.x, tf.right.y, tf.right.z, tf.up.x, tf.up.y, tf.up.z, -tf.tangent.x, -tf.tangent.y, -tf.tangent.z, R);
    info[i * 4] = -1000; info[i * 4 + 1] = 0; info[i * 4 + 2] = ((i * 0.61803) % 1); info[i * 4 + 3] = 1;
  }
  const ringGeo = (q) => (q === 0 ? buildRingGeometry(28, 5) : q === 1 ? buildRingGeometry(40, 6) : buildRingGeometry(48, 7));
  const geo = ringGeo(env.quality);
  const mat = new THREE.ShaderMaterial({
    vertexShader: RING_VS, fragmentShader: RING_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFar: shared.uFar, uReduce: shared.uReduce,
      uFogK: { value: 0.3 }, uTube: { value: TUBE },
      uAccent: { value: new THREE.Color(accent) },
      uFlash: { value: new THREE.Color('#fff2c4') },
      uBright: { value: env.gain },
    },
    side: THREE.DoubleSide,
  });
  premulBlend(mat);
  const win = new InstanceWindow({
    items: rings, mats, attrs: { iInfo: { size: 4, array: info } }, L, geometry: geo, material: mat, name: 'guides:rings', renderOrder: 20,
  });
  win.setExtent(env.ahead, 60);
  env.group.add(win.mesh);

  // ---- chain links (static ribbon per consecutive ring pair in a chain) ----
  const lines = [];
  const lp = { u: 0, v: 0 }, la = { u: 0, v: 0 }, lb = { u: 0, v: 0 };
  const wv = new THREE.Vector3();
  for (let i = 0; i + 1 < N; i++) {
    const A = rings[i], B = rings[i + 1];
    if (A.chain !== B.chain) continue;
    const sA = A.s, sB = B.s;
    if (!(sB > sA)) continue;
    course.lineAt(sA, la); course.lineAt(sB, lb);
    const dAu = A.u - la.u, dAv = A.v - la.v, dBu = B.u - lb.u, dBv = B.v - lb.v;
    const span = sB - sA, n = Math.max(4, Math.ceil(span / 5));
    const pts = new Float32Array((n + 1) * 3), ss = new Float32Array(n + 1), envv = new Float32Array(n + 1);
    for (let k = 0; k <= n; k++) {
      const t = k / n, s = sA + span * t;
      course.lineAt(s, lp);
      const h = t * t * (3 - 2 * t);
      const u = lp.u + dAu + (dBu - dAu) * h, v = lp.v + dAv + (dBv - dAv) * h;
      track.worldPos(s, u, v, wv);
      pts[k * 3] = wv.x; pts[k * 3 + 1] = wv.y; pts[k * 3 + 2] = wv.z;
      ss[k] = s;
      // fade near the ring torus (so the link does not clutter the gate) but never fully off
      const e = Math.min(t, 1 - t) * span / 7;
      envv[k] = 0.08 + 0.92 * clamp(e, 0, 1);
    }
    lines.push({ pts, s: ss, env: envv, wScale: 1 });
  }
  let linkMesh = null, linkGeo = null, linkMat = null;
  if (lines.length) {
    linkGeo = buildRibbonGeometry(lines);
    linkMat = makeRibbonMaterial(shared, { color: accent, bright: 0.9 * env.gain, width: 0.16, pix: 0.0019, dashLen: 12, speed: 26, base: 0.2, fogK: 0.26 });
    linkMesh = new THREE.Mesh(linkGeo, linkMat);
    linkMesh.frustumCulled = false;
    linkMesh.renderOrder = 19;
    linkMesh.name = 'guides:ringLinks';
    env.group.add(linkMesh);
  }

  const handle = {
    win,
    mesh: win.mesh,
    linkMesh,
    update(playerS) {
      win.update(playerS);
      if (linkMesh) linkMesh.visible = true;
    },
    passed(id, byPlayer, time) {
      if (!(id >= 0 && id < N)) return;
      info[id * 4] = time; info[id * 4 + 1] = byPlayer ? 1 : 0;
      win.touch(id);
    },
    reset() {
      for (let i = 0; i < N; i++) { info[i * 4] = -1000; info[i * 4 + 1] = 0; }
      win.touchAll();
    },
    setQuality(q) {
      win.swapGeometry(ringGeo(q));
      linkMat && (linkMat.uniforms.uBright.value = (q === 0 ? 0.7 : 0.9) * env.gain);
    },
    dispose() {
      win.dispose(); mat.dispose();
      if (linkGeo) linkGeo.dispose(); if (linkMat) linkMat.dispose();
    },
  };
  return handle;
}
