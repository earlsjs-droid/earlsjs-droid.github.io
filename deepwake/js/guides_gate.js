// guides_gate.js — the start/finish gate at s = 0: a monumental frame spanning the corridor (ring + pylons that reach the seabed + crown banner),
// the three COUNTDOWN LAMPS, a luminous start-line ring + faint plane, and the start-grid slot markers.
//   setCountdownLights(n): 3,2,1 -> 1,2,3 red lamps on; 0 -> all green burst (auto-fades after ~3 s); -1 -> off
//   flashFinish(): celebratory pulse (chasing lights, white flash, shock ring, gold lamps)
// Draw calls: lit structure (1) + emissive gate (1: banner, strips, ring, lamps, halos) + grid markers (1).
// Everything is built in the gate's local frame: +X = right, +Y = up, +Z = back (towards approaching racers), mesh matrix = frame at s = 0.
import * as THREE from 'three';
import { GeoBuilder, makeLitMaterial, premulBlend, TAU, clamp, fin, wrapDelta, guideColorFor } from './guides_util.js';

// ---------------------------------------------------------------------------------------------------------------
// emissive geometry builder
// ---------------------------------------------------------------------------------------------------------------
class EmBuilder {
  constructor() { this.pos = []; this.nor = []; this.uvp = []; this.cen = []; this.idx = []; }
  v(p, n, u, v, part, c = null) {
    this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); this.uvp.push(u, v, part);
    this.cen.push(c ? c[0] : p[0], c ? c[1] : p[1], c ? c[2] : p[2]);
    return this.pos.length / 3 - 1;
  }
  quad(a, b, c, d, n, uvs, part) {
    const i0 = this.v(a, n, uvs[0][0], uvs[0][1], part), i1 = this.v(b, n, uvs[1][0], uvs[1][1], part);
    const i2 = this.v(c, n, uvs[2][0], uvs[2][1], part), i3 = this.v(d, n, uvs[3][0], uvs[3][1], part);
    this.idx.push(i0, i1, i2, i0, i2, i3);
  }
  /** oriented box: centre c, long axis dir (unit), half sizes (hl along dir, hw along side, hh along normal). uv.x = 0..1 across, uv.y = metres along dir. Only the 4 long faces. */
  obox(c, dir, hl, hw, hh, part, side = null) {
    const d = new THREE.Vector3().copy(dir).normalize();
    const sd = side ? new THREE.Vector3().copy(side).normalize() : new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 0, 1)).normalize();
    const nm = new THREE.Vector3().crossVectors(sd, d).normalize();
    const P = (a, b, cc) => [c.x + d.x * a * hl + sd.x * b * hw + nm.x * cc * hh, c.y + d.y * a * hl + sd.y * b * hw + nm.y * cc * hh, c.z + d.z * a * hl + sd.z * b * hw + nm.z * cc * hh];
    const L2 = hl * 2;
    const face = (A, B, C, D, n) => this.quad(P(...A), P(...B), P(...C), P(...D), [n.x, n.y, n.z], [[0, A[0] * hl + hl], [1, B[0] * hl + hl], [1, C[0] * hl + hl], [0, D[0] * hl + hl]], part);
    face([-1, -1, 1], [-1, 1, 1], [1, 1, 1], [1, -1, 1], nm);
    face([-1, 1, -1], [-1, -1, -1], [1, -1, -1], [1, 1, -1], nm.clone().negate());
    face([-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, 1, 1], sd);
    face([-1, -1, -1], [-1, -1, 1], [1, -1, 1], [1, -1, -1], sd.clone().negate());
  }
  torus(R, r, seg, tseg, part, z = 0, uvScale = 1) {
    const base = this.pos.length / 3;
    for (let i = 0; i <= seg; i++) {
      const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
      for (let j = 0; j <= tseg; j++) {
        const ph = (j / tseg) * TAU, cp = Math.cos(ph), sp = Math.sin(ph);
        const nx = c * cp, ny = s * cp, nz = sp;
        this.v([c * (R + r * cp), s * (R + r * cp), z + r * sp], [nx, ny, nz], (i / seg) * uvScale, j / tseg, part);
      }
    }
    for (let i = 0; i < seg; i++) for (let j = 0; j < tseg; j++) {
      const a = base + i * (tseg + 1) + j, b = a + tseg + 1;
      this.idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  disc(R, seg, rings, part, z = 0) {
    const base = this.pos.length / 3;
    for (let i = 0; i <= seg; i++) {
      const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
      for (let k = 0; k <= rings; k++) {
        const r = (k / rings) * R;
        this.v([c * r, s * r, z], [0, 0, 1], c * (k / rings), s * (k / rings), part);
      }
    }
    for (let i = 0; i < seg; i++) for (let k = 0; k < rings; k++) {
      const a = base + i * (rings + 1) + k, b = a + rings + 1;
      this.idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  billboard(c, size, part) {
    const b = this.pos.length / 3;
    const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const q of cs) this.v([q[0], q[1], 0], [0, 0, 1], size, 0, part, c);
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aUvp', new THREE.Float32BufferAttribute(this.uvp, 3));
    g.setAttribute('aCen', new THREE.Float32BufferAttribute(this.cen, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// emissive gate shader
// part: 0 start-line ring · 1 pylon/frame strips · 2 crown banner · 3 faint plane · 4 frame trim ring · 5 shock ring · 6..8 lamps · 9..11 lamp halos · 12 beacon
// ---------------------------------------------------------------------------------------------------------------
const GATE_VS = /* glsl */`
attribute vec3 aUvp;
attribute vec3 aCen;
uniform float uTime;
uniform float uFin;
uniform float uGs;          // gantry extension 0 (folded) .. 1 (down)
uniform float uYTop;
varying vec3 vUvp;
varying vec3 vW;
varying vec3 vNrm;
varying float vDist;
varying vec2 vLocal;
varying float vGs;
void main() {
	float part = aUvp.z;
	vec3 p = position;
	vec3 cc = aCen;
	vGs = 1.0;
	if (part > 5.5 && part < 11.5) { vGs = uGs; p.y = uYTop + (p.y - uYTop) * uGs; cc.y = uYTop + (cc.y - uYTop) * uGs; }
	vLocal = (part > 5.5 && part < 8.5) ? aCen.xy : position.xy;
	if (part > 4.5 && part < 5.5) {
		float age = uTime - uFin;
		if (uFin < -500.0 || age < 0.0 || age > 1.6) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
		p.xy *= 1.0 + age * 1.9;
	}
	vec4 wp;
	if (part > 8.5 && part < 11.5) {
		vec3 c = (modelMatrix * vec4(cc, 1.0)).xyz;
		vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
		vec3 u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
		wp = vec4(c + (r * position.x + u * position.y) * aUvp.x, 1.0);
		vLocal = position.xy;
	} else {
		wp = modelMatrix * vec4(p, 1.0);
	}
	vW = wp.xyz;
	vNrm = normalize(mat3(modelMatrix) * normal);
	vUvp = aUvp;
	vDist = length(wp.xyz - cameraPosition);
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const GATE_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uFin;
uniform float uDensity;
uniform float uFar;
uniform float uReduce;
uniform float uGain;
uniform vec3 uAccent;
uniform vec3 uWhite;
uniform vec3 uRed;
uniform vec3 uGreenCol;
uniform vec3 uLamps;        // red lamp intensities 0..1
uniform float uGreen;       // green burst envelope (0 = none)
uniform float uGreenT;      // seconds since green
uniform sampler2D uBanner;
uniform float uHasBanner;
varying vec3 vUvp;
varying vec3 vW;
varying vec3 vNrm;
varying float vDist;
varying vec2 vLocal;
varying float vGs;

float checker(vec2 p) { return mod(floor(p.x) + floor(p.y), 2.0); }

void main() {
	float part = vUvp.z;
	float finAge = uTime - uFin;
	float fin = (uFin > -500.0 && finAge > 0.0 && finAge < 4.0) ? exp(-finAge * 1.7) : 0.0;
	float lampSel = part - 6.0;
	vec3 col = vec3(0.0);
	float a = 0.0;
	float calm = 1.0 - 0.6 * uReduce;
	vec3 V = normalize(cameraPosition - vW);
	if (part < 0.5) {
		// start-line ring: black/white chequer, chasing gold lights
		float ck = checker(vec2(vUvp.x * 72.0, vUvp.y * 4.0));
		float chase = 0.55 + 0.45 * sin(vUvp.x * 6.2831853 * 6.0 - uTime * 3.0 * calm);
		vec3 c = mix(uWhite * 3.4, uAccent * 2.4, ck);
		col = c * (0.75 + 0.5 * chase);
		a = 0.3;
		col += uWhite * fin * 2.2;
	} else if (part < 1.5) {
		float h = vUvp.y;
		float up = pow(0.5 + 0.5 * sin(h * 0.42 - uTime * 3.4 * calm), 3.0);
		col = uAccent * (1.5 + 3.2 * up) + uWhite * 0.35 * up;
		col = mix(col, uWhite * 3.0, fin * 0.55);
		a = 0.15;
	} else if (part < 2.5) {
		// crown banner: x 0..1, y 0..1. Chequered border bands + text texture in the middle, LED scanlines
		vec2 uv = vUvp.xy;
		float bandH = 0.2;
		vec3 c = vec3(0.01, 0.012, 0.02);
		float inTop = step(1.0 - bandH, uv.y), inBot = step(uv.y, bandH);
		float ckA = checker(vec2(uv.x * 36.0 - uTime * 0.8 * calm, uv.y * 10.0));
		vec3 ckC = mix(vec3(0.02), uWhite * 2.4, ckA);
		float text = 0.0;
		if (uHasBanner > 0.5) text = texture2D(uBanner, vec2(uv.x, (uv.y - bandH) / (1.0 - 2.0 * bandH))).r;
		vec3 mid = uAccent * 0.22 + uAccent * 2.6 * text + uWhite * 1.6 * text * text;
		c = mix(mid, ckC, clamp(inTop + inBot, 0.0, 1.0));
		float scan = 0.9 + 0.1 * sin(uv.y * 160.0);
		float sweep = pow(0.5 + 0.5 * sin(uv.x * 6.2831853 * 1.0 - uTime * 1.6 * calm), 8.0) * 0.5;
		col = c * scan + uAccent * sweep * 0.5;
		col = mix(col, uWhite * 2.6, fin * (0.25 + 0.3 * step(0.5, fract(finAge * 2.5)) * (1.0 - uReduce)));
		a = 0.95;
	} else if (part < 3.5) {
		float r = length(vUvp.xy);
		float rim = smoothstep(0.7, 1.0, r);
		col = uAccent * (0.025 + 0.12 * rim * rim) * (0.8 + 0.2 * sin(r * 20.0 - uTime * 2.0 * calm));
		col += uWhite * fin * 0.08;
	} else if (part < 4.5) {
		float chase = pow(0.5 + 0.5 * sin(vUvp.x * 6.2831853 * 4.0 - uTime * 2.4 * calm), 4.0);
		col = uAccent * (1.2 + 3.0 * chase);
		col = mix(col, uWhite * 3.0, fin * 0.6);
		a = 0.1;
	} else if (part < 5.5) {
		float age = uTime - uFin;
		float k = clamp(1.0 - age / 1.6, 0.0, 1.0);
		float band = 1.0 - abs(vUvp.y - 0.5) * 2.0;
		col = mix(uAccent, uWhite, 0.6) * 2.6 * band * k * k;
	} else if (part < 8.5) {
		// lamps: dark glass when off, hot disc when lit
		float idx = lampSel;
		float lit = idx < 0.5 ? uLamps.x : idx < 1.5 ? uLamps.y : uLamps.z;
		float r = length(vLocal) ;
		float disc = 1.0 - smoothstep(0.86, 1.0, r);
		float dome = 0.55 + 0.45 * (1.0 - r * r);
		float ring = smoothstep(0.78, 0.86, r) * (1.0 - smoothstep(0.9, 0.98, r));
		vec3 redOn = uRed * (5.2 * dome + 1.2 * pow(max(0.0, 1.0 - r * 2.2), 2.0));
		vec3 greenOn = uGreenCol * (4.6 * dome + 1.6 * pow(max(0.0, 1.0 - r * 2.0), 2.0)) * (1.0 + 1.0 * exp(-uGreenT * 3.2));
		vec3 off = uRed * 0.07 * (0.4 + dome) + vec3(0.01);
		vec3 on = mix(redOn * lit, greenOn, clamp(uGreen, 0.0, 1.0));
		float anyOn = max(lit, uGreen);
		col = mix(off, on, anyOn) + uWhite * ring * 0.5 * (0.3 + anyOn);
		col += uWhite * fin * 0.8;
		col = mix(col, uAccent * 3.5, fin * 0.4);
		a = disc * 0.96;
		col *= disc;
	} else if (part < 11.5) {
		float idx = part - 9.0;
		float lit = idx < 0.5 ? uLamps.x : idx < 1.5 ? uLamps.y : uLamps.z;
		float r2 = dot(vLocal, vLocal);
		if (r2 > 1.0) discard;
		float g = exp(-r2 * 4.5) * 0.9 + exp(-r2 * 30.0) * 0.9;
		vec3 redC = uRed * lit;
		vec3 greenC = uGreenCol * uGreen * (1.0 + 1.2 * exp(-uGreenT * 3.0));
		col = (redC * 0.7 + greenC * 0.9) * g;
		col += uAccent * fin * g * 0.8;
		a = 0.0;
	} else {
		col = uAccent * 3.0; a = 0.5;
	}
	// the gate is a landmark: weak fog attenuation, fade at the culling edge
	float att = exp(-uDensity * vDist * 0.26) * (1.0 - smoothstep(uFar * 0.85, uFar, vDist));
	float gsF = smoothstep(0.05, 0.6, vGs);
	col *= att * uGain * gsF; a *= att * gsF;
	gl_FragColor = vec4(col, a);
}
`;

// grid slot markers
const GRID_VS = /* glsl */`
attribute vec2 aSlot;      // x slot index, y (unused)
uniform float uTime;
varying vec2 vUv;
varying float vSlot;
varying float vDist;
varying vec3 vW;
void main() {
	vUv = uv; vSlot = aSlot.x;
	vec4 wp = modelMatrix * vec4(position, 1.0);
	vW = wp.xyz; vDist = length(wp.xyz - cameraPosition);
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const GRID_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform float uFar;
uniform float uAlpha;
uniform float uReduce;
uniform vec3 uAccent;
uniform vec3 uWhite;
uniform sampler2D uDigits;
uniform float uHasDigits;
varying vec2 vUv;
varying float vSlot;
varying float vDist;
varying vec3 vW;
void main() {
	vec2 q = vUv - 0.5;                           // x across (width), y along (length)
	vec2 aq = abs(q);
	// corner brackets
	float bx = smoothstep(0.50, 0.485, aq.x) * smoothstep(0.405, 0.42, aq.x);
	float by = smoothstep(0.50, 0.485, aq.y) * smoothstep(0.43, 0.445, aq.y);
	float cornerX = bx * step(aq.y, 0.5) * step(0.30, aq.y);
	float cornerY = by * step(aq.x, 0.5) * step(0.26, aq.x);
	float edgeV = bx * step(aq.y, 0.5);
	float edgeH = by * step(aq.x, 0.5);
	float brackets = max(edgeV * step(0.28, aq.y), edgeH * step(0.22, aq.x));
	// forward chevrons in the middle
	float cy = fract(q.y * 3.2 - uTime * 0.7 * (1.0 - 0.5 * uReduce) + aq.x * 1.4);
	float chev = smoothstep(0.0, 0.1, cy) * (1.0 - smoothstep(0.2, 0.3, cy)) * (1.0 - smoothstep(0.18, 0.3, aq.x)) * smoothstep(0.38, 0.2, abs(q.y));
	float digit = 0.0;
	if (uHasDigits > 0.5) {
		vec2 duv = vec2((vSlot + 0.5 + q.x * 0.0) / 6.0, 0.5);
		// digits atlas: 6 cells across; sample the cell centred on the pad, scaled
		vec2 cell = vec2((vSlot + (vUv.x - 0.5) * 1.15 + 0.5) / 6.0, vUv.y * 0.9 + 0.05);
		if (abs(vUv.x - 0.5) < 0.43) digit = texture2D(uDigits, cell).r * smoothstep(0.34, 0.2, abs(q.y - 0.08));
	}
	float pole = step(vSlot, 0.5);
	vec3 c = mix(uWhite * 0.9, uAccent * 1.4, pole);
	float glow = 0.18 * exp(-dot(q * vec2(2.6, 1.4), q * vec2(2.6, 1.4)) * 4.0);
	vec3 col = c * (brackets * 2.4 + chev * 0.55 + digit * 1.6 + glow * 0.5);
	float att = exp(-uDensity * vDist * 0.3) * (1.0 - smoothstep(uFar * 0.6, uFar * 0.8, vDist)) * uAlpha * smoothstep(1.0, 4.0, vDist);
	gl_FragColor = vec4(col * att, 0.0);
}
`;

function makeBannerTexture() {
  try {
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256;
    const g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'italic 900 128px "Saira Condensed","Rajdhani","Arial Narrow",system-ui,sans-serif';
    g.save(); g.transform(1, 0, -0.12, 1, 0, 0);
    g.fillText('START / FINISH', 512 + 40, 138);
    g.restore();
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    return tex;
  } catch (e) { return null; }
}
function makeDigitsTexture() {
  try {
    const cv = document.createElement('canvas'); cv.width = 768; cv.height = 128;
    const g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, 768, 128);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'italic 900 104px "Saira Condensed","Rajdhani","Arial Narrow",system-ui,sans-serif';
    for (let i = 0; i < 6; i++) g.fillText(String(i + 1), 64 + i * 128, 70);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    return tex;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------------------------------------------------------
export function createGate(env) {
  const { ctx, shared, track, course, L, biome, uw, accent } = env;
  const R0 = track.radiusAt(0);
  const Rg = R0 + 1.5;                                  // frame ring radius
  const tf = track.frameAt(0);
  const M = new THREE.Matrix4().makeBasis(tf.right, tf.up, new THREE.Vector3().copy(tf.tangent).negate()).setPosition(tf.pos);
  const Minv = M.clone().invert();
  const pal = biome.palette || {};
  const graphite = new THREE.Color('#2a3440').lerp(new THREE.Color((pal.metal && pal.metal[0]) || '#7e8b96'), 0.3);
  const graphite2 = graphite.clone().multiplyScalar(0.62);
  const trim = new THREE.Color(accent);
  const accentC = new THREE.Color(accent);

  // seabed under the pylons (world -> local)
  const worldDown = new THREE.Vector3(0, -1, 0);
  const baseOf = (lx, ly, lz) => {
    const w = new THREE.Vector3(lx, ly, lz).applyMatrix4(M);
    let fy = -1e9;
    if (ctx.terrain && ctx.terrain.floorY) { try { fy = ctx.terrain.floorY(w.x, w.z); } catch (e) { fy = -1e9; } }
    // keep pylons sane: at most 55 m tall, at least 8 m
    fy = clamp(Number.isFinite(fy) ? fy + 0.8 : w.y - 30, w.y - 55, w.y - 8);
    return new THREE.Vector3(w.x, fy, w.z).applyMatrix4(Minv);
  };

  // ================= lit structure =================
  const sb = new GeoBuilder();
  const mI = new THREE.Matrix4(), qq = new THREE.Quaternion(), vY = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(1, 1, 1);
  const gb = new GeoBuilder();                        // lamp gantry (separate so it can fold away after the start)
  const addBox = (geo, c, dir, color, emit = 0, builder = sb) => {
    qq.setFromUnitVectors(vY, new THREE.Vector3().copy(dir).normalize());
    mI.compose(c, qq, sc);
    builder.add(geo, { m: mI.clone(), color, emit, flat: true });
  };
  // main frame ring: a chunky faceted torus with plated segments
  {
    const t = new THREE.TorusGeometry(Rg, 0.95, 8, 40);
    sb.add(t, { color: (x, y, z) => { const a = Math.atan2(y, x); const k = Math.floor(((a + Math.PI) / TAU) * 40); return (k & 1) ? graphite : graphite2; }, emit: 0, flat: true });
    // armour plates around the ring
    const nP = 16;
    for (let i = 0; i < nP; i++) {
      const a = (i / nP) * TAU + 0.1;
      const plate = new THREE.BoxGeometry(3.4, 2.9, 3.0);
      const m = new THREE.Matrix4().makeRotationZ(a).setPosition(Math.cos(a) * Rg, Math.sin(a) * Rg, 0);
      m.multiply(new THREE.Matrix4().makeRotationZ(-Math.PI / 2));
      sb.add(plate, { m, color: (i & 1) ? graphite : graphite2, emit: 0, flat: true });
      // glowing accent clip on the inner face is in the emissive pass
    }
  }
  // pylons + braces
  const pylons = [];
  const pylonTopY = Rg * 0.35;
  for (const sx of [-1, 1]) {
    const topL = new THREE.Vector3(sx * (Rg + 2.6), pylonTopY, 0);
    const baseL = baseOf(topL.x, topL.y, 0);
    const axis = new THREE.Vector3().subVectors(topL, baseL);
    const len = axis.length();
    const dir = axis.clone().divideScalar(len);
    const c = topL.clone().addScaledVector(dir, -len / 2);
    // shaft (slightly tapered by stacking two boxes: wide foot, narrow shaft)
    addBox(new THREE.BoxGeometry(4.0, len, 4.0), c, dir, graphite);
    addBox(new THREE.BoxGeometry(6.2, Math.min(7, len * 0.25), 6.2), baseL.clone().addScaledVector(dir, Math.min(7, len * 0.25) / 2), dir, graphite2);
    // capital
    addBox(new THREE.BoxGeometry(5.0, 2.2, 5.0), topL.clone().addScaledVector(dir, 0.6), dir, graphite2);
    pylons.push({ topL, baseL, dir, len, sx });
    // braces: bars from pylon to ring
    const ringPt = new THREE.Vector3(sx * Rg * 0.97, pylonTopY * 0.55, 0);
    const bar = new THREE.Vector3().subVectors(ringPt, topL), bl = bar.length();
    addBox(new THREE.BoxGeometry(1.5, bl, 1.9), topL.clone().addScaledVector(bar, 0.5), bar, graphite2);
    const ringPt2 = new THREE.Vector3(sx * Rg * 0.80, -Rg * 0.52, 0);
    const base2 = new THREE.Vector3(sx * (Rg + 2.6), -Rg * 0.22, 0);
    const bar2 = new THREE.Vector3().subVectors(ringPt2, base2), bl2 = bar2.length();
    addBox(new THREE.BoxGeometry(1.2, bl2, 1.6), base2.clone().addScaledVector(bar2, 0.5), bar2, graphite2);
  }
  // crown housing (above the ring): wide plated box + side wings, banner glows in front of it
  const crownY = Rg + 4.2, crownW = Math.min(30, Rg * 1.45), crownH = 6.0;
  addBox(new THREE.BoxGeometry(crownW + 3.0, crownH + 1.4, 1.8), new THREE.Vector3(0, crownY, -0.1), new THREE.Vector3(0, 1, 0), graphite);
  addBox(new THREE.BoxGeometry(crownW + 5.2, 1.0, 2.6), new THREE.Vector3(0, crownY + crownH / 2 + 1.0, -0.1), new THREE.Vector3(0, 1, 0), graphite2);
  addBox(new THREE.BoxGeometry(crownW + 5.2, 0.9, 2.6), new THREE.Vector3(0, crownY - crownH / 2 - 0.9, -0.1), new THREE.Vector3(0, 1, 0), graphite2);
  // lamp gantry: two stems from the ring top + a dark housing carrying the three lamps
  const lampY = Rg * 0.52, lampDX = 6.4;
  const housingW = lampDX * 2 + 6.4, housingH = 5.8;
  addBox(new THREE.BoxGeometry(housingW, housingH, 2.4), new THREE.Vector3(0, lampY, -0.3), new THREE.Vector3(0, 1, 0), graphite2, 0, gb);
  addBox(new THREE.BoxGeometry(housingW + 1.0, 0.7, 3.0), new THREE.Vector3(0, lampY + housingH / 2 + 0.2, -0.3), new THREE.Vector3(0, 1, 0), graphite, 0, gb);
  // visor over each lamp
  for (const lx of [-lampDX, 0, lampDX]) {
    addBox(new THREE.BoxGeometry(5.0, 0.5, 2.0), new THREE.Vector3(lx, lampY + 2.55, 0.9), new THREE.Vector3(0, 1, 0), graphite, 0, gb);
  }
  for (const sx of [-1, 1]) {
    const top = new THREE.Vector3(sx * (housingW / 2 - 1.6), Math.sqrt(Math.max(Rg * Rg - Math.pow(housingW / 2 - 1.6, 2), 1)) - 0.4, 0);
    const bot = new THREE.Vector3(top.x, lampY + housingH / 2, -0.3);
    const stem = new THREE.Vector3().subVectors(top, bot);
    addBox(new THREE.BoxGeometry(0.8, stem.length(), 0.8), bot.clone().addScaledVector(stem, 0.5), stem, graphite2, 0, gb);
  }
  const yTop = Rg - 0.5;                                // the gantry folds up towards the ring top
  const litGeo = sb.build();
  const gantryGeo = gb.build();
  const litMat = makeLitMaterial(shared, uw, biome, { instanced: false, flat: true, fogK: 0.45, rim: 1.1, rimColor: guideColorFor(biome), blink: 0, emK: 0, amb: 1.25, sun: 0.7, lift: clamp(0.55 - 0.5 * fin(biome.light && biome.light.ambientIntensity, 0.9), 0.04, 0.3) });
  const litMesh = new THREE.Mesh(litGeo, litMat);
  litMesh.matrixAutoUpdate = false; litMesh.matrix.copy(M); litMesh.matrixWorldNeedsUpdate = true;
  litMesh.frustumCulled = false; litMesh.name = 'guides:gate:structure'; litMesh.renderOrder = 3;
  const gantryMesh = new THREE.Mesh(gantryGeo, litMat);
  gantryMesh.matrixAutoUpdate = false; gantryMesh.matrix.copy(M); gantryMesh.matrixWorldNeedsUpdate = true;
  gantryMesh.frustumCulled = false; gantryMesh.name = 'guides:gate:gantry'; gantryMesh.renderOrder = 3;
  const _gm = new THREE.Matrix4(), _gt = new THREE.Matrix4(), _gs = new THREE.Matrix4(), _gt2 = new THREE.Matrix4();

  // ================= emissive pass =================
  const eb = new EmBuilder();
  // start-line ring (chequered) just inside the frame, and the faint plane
  eb.torus(R0 + 0.1, 0.42, 72, 6, 0, 0, 1);
  eb.disc(R0, 48, 3, 3, 0);
  // frame trim: thin rings on the +Z face of the frame, front and back, plus the inner face
  eb.torus(Rg - 0.9, 0.16, 64, 5, 4, 1.05, 1);
  eb.torus(Rg + 0.9, 0.16, 64, 5, 4, 1.05, 1);
  eb.torus(Rg - 0.95, 0.12, 64, 5, 4, -1.05, 1);
  // shock ring (flashFinish)
  {
    const seg = 64, base = eb.pos.length / 3;
    for (let i = 0; i <= seg; i++) {
      const th = (i / seg) * TAU, c = Math.cos(th), s = Math.sin(th);
      for (let k = 0; k <= 1; k++) { const r = R0 * (0.94 + k * 0.12); eb.v([c * r, s * r, 0.2], [0, 0, 1], i / seg, k, 5); }
    }
    for (let i = 0; i < seg; i++) { const a = base + i * 2, b = a + 2; eb.idx.push(a, b, a + 1, b, b + 1, a + 1); }
  }
  // pylon glow strips (front face and inner face), world-vertical
  for (const p of pylons) {
    const sx = p.sx;
    const inner = new THREE.Vector3(1, 0, 0).multiplyScalar(-sx);
    const dir = p.dir;
    for (const off of [[0, 0, 2.06], [-sx * 2.06, 0, 0]]) {
      const c = p.topL.clone().addScaledVector(dir, -p.len / 2 + 0.8).add(new THREE.Vector3(off[0], off[1], off[2]));
      const sd = off[2] ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      eb.obox(c, dir, Math.max(1, p.len / 2 - 1.8), 0.28, 0.12, 1, sd);
    }
  }
  // crown banner (x 0..1 across, y 0..1 up), on the front (+Z) face and the back (-Z) face
  {
    const w = crownW, h = crownH;
    const zf = 0.88;
    eb.quad([-w / 2, crownY - h / 2, zf], [w / 2, crownY - h / 2, zf], [w / 2, crownY + h / 2, zf], [-w / 2, crownY + h / 2, zf], [0, 0, 1], [[0, 0], [1, 0], [1, 1], [0, 1]], 2);
    const zb = -1.08;
    eb.quad([w / 2, crownY - h / 2, zb], [-w / 2, crownY - h / 2, zb], [-w / 2, crownY + h / 2, zb], [w / 2, crownY + h / 2, zb], [0, 0, -1], [[0, 0], [1, 0], [1, 1], [0, 1]], 2);
    // thin accent trims around the banner
    eb.obox(new THREE.Vector3(0, crownY + h / 2 + 0.25, 0.95), new THREE.Vector3(1, 0, 0), w / 2 + 1.2, 0.2, 0.1, 4, new THREE.Vector3(0, 1, 0));
    eb.obox(new THREE.Vector3(0, crownY - h / 2 - 0.25, 0.95), new THREE.Vector3(1, 0, 0), w / 2 + 1.2, 0.2, 0.1, 4, new THREE.Vector3(0, 1, 0));
  }
  // lamps (3 discs, radius 2.1) + halos
  const lampZ = 0.95, lampR = 2.1;
  [-lampDX, 0, lampDX].forEach((lx, i) => {
    const seg = 32, base = eb.pos.length / 3;
    eb.v([lx, lampY, lampZ], [0, 0, 1], 0, 0, 6 + i);
    for (let k = 0; k < seg; k++) {
      const th = (k / seg) * TAU;
      eb.v([lx + Math.cos(th) * lampR, lampY + Math.sin(th) * lampR, lampZ], [0, 0, 1], 0, 0, 6 + i);
    }
    // vLocal for lamps = position.xy relative to the lamp centre: encode via aCen trick not available -> use separate attribute below
    for (let k = 0; k < seg; k++) eb.idx.push(base, base + 1 + k, base + 1 + ((k + 1) % seg));
    eb.billboard([lx, lampY, lampZ + 0.4], 6.2, 9 + i);
  });
  const emGeo = eb.build();
  // lamp-local coordinates for the disc (vLocal): store (dx/R, dy/R) in `uv`-like attribute: reuse aCen.xy for lamps
  {
    const pos = emGeo.attributes.position.array, cen = emGeo.attributes.aCen.array, uvp = emGeo.attributes.aUvp.array;
    const lampCentres = [-lampDX, 0, lampDX];
    for (let i = 0; i < uvp.length / 3; i++) {
      const part = uvp[i * 3 + 2];
      if (part >= 6 && part < 9) {
        const lx = lampCentres[part - 6];
        cen[i * 3] = (pos[i * 3] - lx) / lampR; cen[i * 3 + 1] = (pos[i * 3 + 1] - lampY) / lampR; cen[i * 3 + 2] = 0;
      }
    }
  }
  const bannerTex = makeBannerTexture();
  const gateMat = premulBlend(new THREE.ShaderMaterial({
    vertexShader: GATE_VS,
    fragmentShader: GATE_FS,
    uniforms: {
      uTime: shared.uTime, uFin: { value: -1000 }, uDensity: shared.uDensity, uFar: shared.uFar, uReduce: shared.uReduce, uGain: { value: env.gain }, uGs: { value: 1 }, uYTop: { value: yTop },
      uAccent: { value: accentC.clone() }, uWhite: { value: new THREE.Color('#ffffff') },
      uRed: { value: new THREE.Color('#ff2a1c') }, uGreenCol: { value: new THREE.Color('#2dff6a') },
      uLamps: { value: new THREE.Vector3(0, 0, 0) }, uGreen: { value: 0 }, uGreenT: { value: 99 },
      uBanner: { value: bannerTex }, uHasBanner: { value: bannerTex ? 1 : 0 },
    },
    side: THREE.DoubleSide,
  }));
  gateMat.depthWrite = false;
  const emMesh = new THREE.Mesh(emGeo, gateMat);
  emMesh.matrixAutoUpdate = false; emMesh.matrix.copy(M); emMesh.matrixWorldNeedsUpdate = true;
  emMesh.frustumCulled = false; emMesh.name = 'guides:gate:emissive'; emMesh.renderOrder = 24;

  // ================= grid markers (world space) =================
  const grid = course.grid || [];
  const gridGeo = new THREE.BufferGeometry();
  {
    const pos = [], uv = [], slot = [], idx = [];
    const f = track.frameAt(0), wv = new THREE.Vector3();
    grid.forEach((g, i) => {
      track.frameAt(g.s, f);
      const cx = f.pos.x + f.right.x * g.u + f.up.x * (g.v - 2.1), cy = f.pos.y + f.right.y * g.u + f.up.y * (g.v - 2.1), cz = f.pos.z + f.right.z * g.u + f.up.z * (g.v - 2.1);
      const hw = 1.9, hl = 3.6;
      const corners = [[-hw, -hl, 0, 0], [hw, -hl, 1, 0], [hw, hl, 1, 1], [-hw, hl, 0, 1]];
      const b = pos.length / 3;
      for (const [a, l, uu, vv] of corners) {
        pos.push(cx + f.right.x * a + f.tangent.x * l, cy + f.right.y * a + f.tangent.y * l, cz + f.right.z * a + f.tangent.z * l);
        uv.push(uu, vv); slot.push(i, 0);
      }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    });
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    gridGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    gridGeo.setAttribute('aSlot', new THREE.Float32BufferAttribute(slot, 2));
    gridGeo.setIndex(idx);
  }
  const digitsTex = makeDigitsTexture();
  const gridMat = premulBlend(new THREE.ShaderMaterial({
    vertexShader: GRID_VS, fragmentShader: GRID_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFar: shared.uFar, uReduce: shared.uReduce, uAlpha: { value: 1 },
      uAccent: { value: accentC.clone() }, uWhite: { value: new THREE.Color('#bfeaff') },
      uDigits: { value: digitsTex }, uHasDigits: { value: digitsTex ? 1 : 0 },
    },
    side: THREE.DoubleSide,
  }));
  const gridMesh = new THREE.Mesh(gridGeo, gridMat);
  gridMesh.frustumCulled = false; gridMesh.renderOrder = 16; gridMesh.name = 'guides:gate:grid';

  const group = new THREE.Group();
  group.name = 'guides:gate';
  group.add(litMesh, gantryMesh, emMesh, gridMesh);
  env.group.add(group);

  // ---------------- state ----------------
  let lampTarget = 0, lampShown = [0, 0, 0], greenT0 = -1000, greenActive = false, gridA = 1, gridTarget = 1;
  let gs = 1, gsTarget = 1, retractAt = Infinity;
  let time = 0;
  const U = gateMat.uniforms;
  const act = (n) => {
    if (n >= 1 && n <= 3) { lampTarget = 4 - n; greenActive = false; gridTarget = 1; gridA = 1; gsTarget = 1; retractAt = Infinity; }
    else if (n === 0) { lampTarget = 0; greenActive = true; greenT0 = time; gridTarget = 0; gsTarget = 1; retractAt = time + 5.2; }
    else { lampTarget = 0; greenActive = false; if (retractAt === Infinity) retractAt = time + 1.5; }
  };
  const gateCenterDist = (playerS) => Math.abs(wrapDelta(0, playerS, L));

  return {
    group,
    setCountdownLights(n) { act(Number.isFinite(n) ? Math.round(n) : -1); },
    flashFinish(t) { U.uFin.value = t; },
    reset() { gs = gsTarget = 1; retractAt = Infinity; greenActive = false; lampTarget = 0; U.uFin.value = -1000; U.uGreen.value = 0; for (let i = 0; i < 3; i++) lampShown[i] = 0; gridTarget = 1; gridA = 1; },
    update(playerS, t, dt, reduce) {
      time = t;
      const d = gateCenterDist(playerS);
      const vis = d < env.far + 80;
      group.visible = vis;
      if (!vis) return;
      // lamps ease towards their targets (a short fade-in so they never "pop")
      const k = 1 - Math.exp(-dt * 40);
      for (let i = 0; i < 3; i++) lampShown[i] += ((i < lampTarget ? 1 : 0) - lampShown[i]) * (dt > 0 ? k : 1);
      U.uLamps.value.set(lampShown[0], lampShown[1], lampShown[2]);
      let g = 0;
      if (greenActive) {
        const age = t - greenT0;
        g = age < 3.0 ? 1 : Math.max(0, 1 - (age - 3.0) / 1.2);
        if (age > 4.5) { greenActive = false; }
        U.uGreenT.value = Math.max(0, age);
      }
      U.uGreen.value = g;
      // lamp gantry folds up into the ring top once the race is under way (so racers never fly through it), drops again for the next countdown
      if (t >= retractAt) { gsTarget = 0; }
      gs += (gsTarget - gs) * (dt > 0 ? 1 - Math.exp(-dt * 5) : 0);
      if (Math.abs(gs - gsTarget) < 0.002) gs = gsTarget;
      U.uGs.value = gs;
      gantryMesh.visible = gs > 0.01;
      if (gantryMesh.visible) {
        _gt.makeTranslation(0, yTop, 0); _gs.makeScale(1, Math.max(gs, 0.001), 1); _gt2.makeTranslation(0, -yTop, 0);
        gantryMesh.matrix.copy(M).multiply(_gt).multiply(_gs).multiply(_gt2);
        gantryMesh.matrixWorldNeedsUpdate = true;
      }
      // grid markers fade once the race has started
      gridA += (gridTarget - gridA) * (1 - Math.exp(-dt * 1.6));
      gridMat.uniforms.uAlpha.value = gridA;
      gridMesh.visible = gridA > 0.01;
    },
    dispose() {
      litGeo.dispose(); gantryGeo.dispose(); litMat.dispose(); emGeo.dispose(); gateMat.dispose(); gridGeo.dispose(); gridMat.dispose();
      if (bannerTex) bannerTex.dispose(); if (digitsTex) digitsTex.dispose();
    },
  };
}
