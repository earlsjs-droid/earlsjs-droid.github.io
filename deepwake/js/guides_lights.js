// guides_lights.js — corridor guide lights: rings of small glowing nodes around the corridor wall every ~40 m (instanced billboards,
// a brightness wave runs down the tunnel in the travel direction) + a few continuous "current line" streaks along the wall.
// Colour is a cool, dim hue that is deliberately NOT the warm ring accent nor the red danger accent.
import * as THREE from 'three';
import { InstanceWindow, premulBlend, makeQuadGeometry, writeMatrix, TAU, clamp, fin, guideColorFor } from './guides_util.js';
import { buildRibbonGeometry, makeRibbonMaterial } from './guides_rings.js';

const NODE_VS = /* glsl */`
attribute vec4 iData;       // x phase, y size (m), z brightness, w row index
uniform float uTime;
uniform float uReduce;
varying vec2 vUv;
varying vec4 vData;
varying float vDist;
varying float vWave;
void main() {
	mat4 M = modelMatrix * instanceMatrix;
	vec3 c = M[3].xyz;
	float d = length(c - cameraPosition);
	float sz = iData.y * max(1.0, d * 0.011);
	vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
	vec3 u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
	vec3 wp = c + (r * position.x + u * position.y) * sz;
	vUv = position.xy; vData = iData; vDist = d;
	// brightness wave travelling along +s (rows are ~40 m apart), disabled with reduce-motion
	vWave = mix(0.58 + 0.42 * sin(iData.w * 0.78 - uTime * 3.4), 0.85, uReduce);
	gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
const NODE_FS = /* glsl */`
precision highp float;
uniform float uTime;
uniform float uDensity;
uniform float uFar;
uniform float uFogK;
uniform vec3 uColor;
uniform float uBright;
uniform float uDark;
varying vec2 vUv;
varying vec4 vData;
varying float vDist;
varying float vWave;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	float core = exp(-r2 * 24.0);
	float glow = exp(-r2 * 5.0) * 0.38;
	float tw = 0.9 + 0.1 * sin(uTime * 2.7 + vData.x * 6.2831853);
	vec3 col = uColor * (core * 3.4 + glow * 1.2) + vec3(1.0) * core * core * 1.0;
	col *= vData.z * vWave * tw * uBright;
	float att = exp(-uDensity * vDist * uFogK) * (1.0 - smoothstep(uFar * 0.8, uFar, vDist)) * smoothstep(8.0, 40.0, vDist);
	// bright biomes: a soft dark bead around the light so it reads against turquoise water
	float a = clamp(uDark * (core * 0.55 + glow * 0.5) * vData.z * (0.6 + 0.4 * vWave) * att, 0.0, 0.6);
	gl_FragColor = vec4(col * att, a);
}
`;

export function createLights(env) {
  const { ctx, shared, track, course, L, biome } = env;
  const color = guideColorFor(biome);
  const SPACING_TARGET = 40;
  const rows = Math.max(8, Math.round(L / SPACING_TARGET));
  const spacing = L / rows;
  const tf = track.frameAt(0);

  // ---- nodes ----
  const items = [], lodList = [];
  const dataList = [];
  const NPER = { open: 8, tube: 14 };
  const matsList = [];
  for (let k = 0; k < rows; k++) {
    const s = k * spacing;
    const sec = track.sectionAt(s);
    const open = sec.type === 'open';
    const n = open ? NPER.open : NPER.tube;
    const R = track.radiusAt(s) * 0.955;
    track.frameAt(s, tf);
    const stag = (k & 1) ? 0.5 : 0;
    for (let j = 0; j < n; j++) {
      const th = ((j + stag) / n) * TAU - Math.PI / 2;     // j = 0 -> bottom
      const u = Math.cos(th) * R, v = Math.sin(th) * R;
      const px = tf.pos.x + tf.right.x * u + tf.up.x * v, py = tf.pos.y + tf.right.y * u + tf.up.y * v, pz = tf.pos.z + tf.right.z * u + tf.up.z * v;
      const isBottom = j === 0 && stag === 0 ? 1.0 : 0.0;
      const bright = (open ? 0.7 : 1.0) * (1 + 0.35 * isBottom) * (k % 5 === 0 ? 1.3 : 1.0);
      const size = (open ? 0.8 : 0.66) * (k % 5 === 0 ? 1.25 : 1.0);
      items.push({ s });
      // lod: odd rows only at HIGH, odd nodes only at MED+
      lodList.push(Math.max((k & 1) ? 2 : 0, (j & 1) ? 1 : 0));
      matsList.push(px, py, pz);
      dataList.push(((k * 7 + j * 13) % 17) / 17, size, bright, k);
    }
  }
  const N = items.length;
  const mats = new Float32Array(Math.max(N, 1) * 16);
  for (let i = 0; i < N; i++) writeMatrix(mats, i, matsList[i * 3], matsList[i * 3 + 1], matsList[i * 3 + 2], 1, 0, 0, 0, 1, 0, 0, 0, 1, 1);
  const data = Float32Array.from(dataList);
  const lod = Uint8Array.from(lodList);

  const nodeMat = premulBlend(new THREE.ShaderMaterial({
    vertexShader: NODE_VS, fragmentShader: NODE_FS,
    uniforms: {
      uTime: shared.uTime, uDensity: shared.uDensity, uFar: shared.uFar, uReduce: shared.uReduce,
      uFogK: { value: 0.28 }, uColor: { value: color.clone() }, uBright: { value: env.gain },
      uDark: { value: clamp((fin(biome.light && biome.light.sunIntensity, 1.5) - 0.9) / 1.7, 0, 1) },
    },
  }));
  const win = new InstanceWindow({ items, mats, attrs: { iData: { size: 4, array: data } }, lod, L, geometry: makeQuadGeometry(), material: nodeMat, name: 'guides:nodes', renderOrder: 18 });
  win.setExtent(env.ahead, 70);
  win.setMaxLod(env.quality === 0 ? 0 : env.quality === 1 ? 1 : 2);
  env.group.add(win.mesh);

  // ---- wall streaks ("current lines"): slices of 6 m laid out in s order, 4 lines per slice, plus a repeated tail so a window
  //      that crosses the seam is still ONE contiguous draw range ----
  const SL = 6;
  const nSlicesLap = Math.ceil(L / SL);
  const tailSlices = Math.ceil((env.ahead + 80) / SL) + 2;
  const totalSlices = nSlicesLap + tailSlices;
  let streakMesh = null, streakGeo = null, streakMat = null, linesN = 0;
  const wv = new THREE.Vector3();
  const sliceIdxCount = (n) => n * 6;
  function buildStreaks(nLines) {
    if (streakGeo) streakGeo.dispose();
    linesN = nLines;
    // vertex layout per slice: for each line, 4 verts (quad). We build one big geometry manually.
    const nq = totalSlices * nLines;
    const pos = new Float32Array(nq * 4 * 3), dir = new Float32Array(nq * 4 * 3), rib = new Float32Array(nq * 4 * 4), idx = new Uint32Array(nq * 6);
    const pts = new Float32Array((totalSlices + 1) * nLines * 3), dirs = new Float32Array((totalSlices + 1) * nLines * 3), fac = new Float32Array(totalSlices + 1);
    const thetas = nLines === 4 ? [0.785, 2.356, 3.927, 5.498] : [1.2, 4.34];
    const wvv = new THREE.Vector3(), t0 = new THREE.Vector3();
    for (let i = 0; i <= totalSlices; i++) {
      const s = i * SL;
      const R = track.radiusAt(s) * 0.975;
      const open = track.sectionAt(s).type === 'open';
      fac[i] = open ? 0.55 : 1.0;
      for (let l = 0; l < nLines; l++) {
        const th = thetas[l] + 0.9 * Math.sin(s * 0.0016 + l * 1.7) * 0;   // straight along the frame (parallel-transport = no twist)
        track.worldPos(s, Math.cos(th) * R, Math.sin(th) * R, wvv);
        const o = (i * nLines + l) * 3;
        pts[o] = wvv.x; pts[o + 1] = wvv.y; pts[o + 2] = wvv.z;
      }
    }
    for (let i = 0; i <= totalSlices; i++) for (let l = 0; l < nLines; l++) {
      const a = Math.max(0, i - 1), b = Math.min(totalSlices, i + 1);
      const oa = (a * nLines + l) * 3, ob = (b * nLines + l) * 3, o = (i * nLines + l) * 3;
      let dx = pts[ob] - pts[oa], dy = pts[ob + 1] - pts[oa + 1], dz = pts[ob + 2] - pts[oa + 2];
      const len = Math.hypot(dx, dy, dz) || 1;
      dirs[o] = dx / len; dirs[o + 1] = dy / len; dirs[o + 2] = dz / len;
    }
    let vo = 0, io = 0;
    for (let i = 0; i < totalSlices; i++) {
      for (let l = 0; l < nLines; l++) {
        const oa = (i * nLines + l) * 3, ob = ((i + 1) * nLines + l) * 3;
        for (let e = 0; e < 2; e++) {
          const src = e ? ob : oa, si = e ? i + 1 : i;
          // envelope: fade the very first/last slice of the lap-copy so the tail copy is seamless (same brightness) -> constant 1
          for (let sd = 0; sd < 2; sd++) {
            const v = vo++;
            pos[v * 3] = pts[src]; pos[v * 3 + 1] = pts[src + 1]; pos[v * 3 + 2] = pts[src + 2];
            dir[v * 3] = dirs[src]; dir[v * 3 + 1] = dirs[src + 1]; dir[v * 3 + 2] = dirs[src + 2];
            rib[v * 4] = sd ? 1 : -1; rib[v * 4 + 1] = si * SL; rib[v * 4 + 2] = 1; rib[v * 4 + 3] = 0.5 * (fac[Math.min(si, totalSlices)]) + 0.5 * fac[Math.min(si, totalSlices)];
          }
        }
        const a = (vo - 4);
        idx[io++] = a; idx[io++] = a + 1; idx[io++] = a + 2; idx[io++] = a + 1; idx[io++] = a + 3; idx[io++] = a + 2;
      }
    }
    streakGeo = new THREE.BufferGeometry();
    streakGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    streakGeo.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
    streakGeo.setAttribute('aRib', new THREE.BufferAttribute(rib, 4));
    streakGeo.setIndex(new THREE.BufferAttribute(idx, 1));
    if (streakMesh) streakMesh.geometry = streakGeo;
  }
  buildStreaks(env.quality === 0 ? 2 : 4);
  streakMat = makeRibbonMaterial(shared, { color: color.clone().multiplyScalar(0.8), bright: 0.8 * env.gain, width: 0.22, pix: 0.0022, dashLen: 26, speed: 30, base: 0.2, fogK: 0.22 });
  streakMesh = new THREE.Mesh(streakGeo, streakMat);
  streakMesh.frustumCulled = false; streakMesh.renderOrder = 17; streakMesh.name = 'guides:streaks';
  env.group.add(streakMesh);

  let lastStart = -1, lastCount = -1;
  function updateStreaks(playerS) {
    const a = ((playerS - env.behindStreak) % L + L) % L;
    const s0 = Math.floor(a / SL);
    const n = Math.min(totalSlices - s0, Math.ceil((env.ahead + env.behindStreak) / SL) + 1);
    if (s0 === lastStart && n === lastCount) return;
    lastStart = s0; lastCount = n;
    streakGeo.setDrawRange(s0 * linesN * 6, n * linesN * 6);
  }

  return {
    win,
    update(playerS) { win.update(playerS); updateStreaks(playerS); },
    setQuality(q) {
      win.setMaxLod(q === 0 ? 0 : q === 1 ? 1 : 2);
      const want = q === 0 ? 2 : 4;
      if (want !== linesN) { buildStreaks(want); lastStart = -1; }
      streakMat.uniforms.uBright.value = (q === 0 ? 0.7 : 0.8) * env.gain;
    },
    color,
    dispose() { win.dispose(); nodeMat.dispose(); streakGeo.dispose(); streakMat.dispose(); },
  };
}
