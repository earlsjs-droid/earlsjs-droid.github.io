// env_particles.js — marine snow / plankton / sparkle motes and bubble streams.
//
// SNOW: one instanced draw call of camera-facing quads. Every particle is a static random point in a camera-centred
// box that wraps toroidally (all in the vertex shader: zero CPU work per particle). The quad is stretched in screen
// space along the direction of travel (relative velocity of the water past the camera): the faster the player, the
// longer the streak — hyperspace-style radial streaks that make speed *felt*. Three kinds share the buffer: marine
// snow (soft white flecks), plankton (glowing motes in the biome glow colours) and twinkling sparkle motes.
//
// BUBBLES: slow rising bubble streams anchored on the seabed near the corridor (fully GPU-animated billboards).
import { clamp, lerp, smoothstep } from './config.js';
import { TrackFrame } from './track.js';

const SNOW_COUNT = [700, 1300, 2000];
const STREAM_COUNT = [9, 16, 26];

// ---------------------------------------------------------------------------------------------------------------
const SNOW_VERT = /* glsl */`
attribute vec2 aCorner;       // x across [-1,1], y along [0 head .. 1 tail]
attribute vec4 aSeed;
uniform vec3 uCenter;         // box centre (world)
uniform vec3 uBox;            // box size
uniform vec3 uVel;            // camera velocity through the water (m/s)
uniform float uStreak;        // streak time (s)
uniform float uTime;
uniform vec2 uView;           // viewport height in px, aspect
uniform vec3 uKind;           // x: snow fraction, y: snow+plankton fraction, z: unused
uniform vec3 uColSnow;
uniform vec3 uColPlA;
uniform vec3 uColPlB;
uniform vec3 uColSpark;
uniform vec3 uLightPos;
uniform float uLightK;
uniform float uBright;
uniform float uMaxLen;
varying vec2 vUv;
varying vec4 vCol;
varying float vTw;
varying float vLenH;

void main() {
	float kindR = aSeed.w;
	float isSnow = step(kindR, uKind.x);
	float isPl = (1.0 - isSnow) * step(kindR, uKind.y);
	float isSp = 1.0 - isSnow - isPl;
	// slow drift: marine snow sinks, plankton wanders, sparkles hang
	vec3 drift = vec3(sin(uTime * 0.13 + aSeed.x * 40.0) * 0.45, -0.18 - 0.22 * aSeed.y, cos(uTime * 0.11 + aSeed.z * 40.0) * 0.45);
	drift *= mix(1.0, 0.6, isSp);
	vec3 p0 = aSeed.xyz * uBox + drift * uTime;
	vec3 rel = mod(p0 - uCenter + uBox * 0.5, uBox) - uBox * 0.5;
	vec3 wp = uCenter + rel;
	vec3 edge3 = abs(rel) / (uBox * 0.5);
	float edge = max(edge3.x, max(edge3.y, edge3.z));
	float fade = 1.0 - smoothstep(0.72, 1.0, edge);

	// size (metres): mostly tiny, a few big soft ones near the camera
	float big = step(0.985, fract(aSeed.x * 91.7 + aSeed.z * 13.3));
	float sizeM = (0.012 + 0.04 * aSeed.y * aSeed.y) * mix(1.0, 2.6, big);
	sizeM *= mix(1.0, 0.8, isPl) * mix(1.0, 0.7, isSp);

	vec3 relVel = drift - uVel;
	vec4 v0 = viewMatrix * vec4(wp, 1.0);
	vec4 v1 = viewMatrix * vec4(wp - relVel * uStreak, 1.0);
	float nz = 0.35;
	if (v0.z > -nz && v1.z > -nz) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vUv = vec2(0.0); vCol = vec4(0.0); vTw = 0.0; vLenH = 0.0; return; }
	if (v1.z > -nz) v1 = mix(v0, v1, (-nz - v0.z) / (v1.z - v0.z));
	else if (v0.z > -nz) v0 = mix(v1, v0, (-nz - v1.z) / (v0.z - v1.z));
	vec4 c0 = projectionMatrix * v0;
	vec4 c1 = projectionMatrix * v1;
	vec2 asp = vec2(uView.y, 1.0);
	vec2 n0 = c0.xy / c0.w * asp, n1 = c1.xy / c1.w * asp;
	vec2 dv = n1 - n0;
	float len = length(dv);
	vec2 dirS = len > 1e-5 ? dv / len : vec2(1.0, 0.0);
	float lenClamped = min(len, uMaxLen);
	n1 = n0 + dirS * lenClamped;
	// half width in "aspect space" (1 unit == half the screen height): world radius projected, with a 0.55 px floor
	float depth = max(-v0.z, nz);
	float rawR = sizeM * projectionMatrix[1][1] / depth;
	float minR = 0.55 * 2.0 / uView.x;
	float halfW = max(rawR, minR);
	float covered = rawR / halfW;                      // < 1 when sub-pixel: dim instead of aliasing
	vec2 perp = vec2(-dirS.y, dirS.x);
	float along = aCorner.y;
	vec2 base = mix(n0, n1, along);
	// the quad overhangs head and tail by one half-width so a zero-length streak is still a round dot
	vec2 ndc = base + perp * (aCorner.x * halfW) + dirS * (halfW * (2.0 * along - 1.0));
	float w = mix(c0.w, c1.w, along);
	gl_Position = vec4(ndc / asp * w, mix(c0.z, c1.z, along), w);
	vUv = vec2(aCorner.x, along);
	vLenH = lenClamped / halfW;

	// colour & brightness
	float dToCam = length(wp - cameraPosition);
	float nearFade = smoothstep(0.6, 3.0, dToCam);
	float tw = 0.5 + 0.5 * sin(uTime * (1.5 + 3.0 * aSeed.z) + aSeed.x * 60.0);
	vec3 col = uColSnow * (0.7 + 0.5 * aSeed.z);
	col = mix(col, mix(uColPlA, uColPlB, step(0.5, fract(aSeed.x * 7.31))) * (0.55 + 0.45 * tw), isPl);
	col = mix(col, uColSpark * (0.3 + 2.2 * pow(tw, 6.0)), isSp);
	float lit = 1.0 + uLightK * exp(-length(wp - uLightPos) / 24.0);
	float a = fade * nearFade * covered * mix(0.8, 1.0, isPl) * uBright * lit;
	// long streaks spread their energy: dim a little as they stretch
	a *= 1.0 / (1.0 + 2.2 * lenClamped);
	vCol = vec4(col, a);
	vTw = tw;
}`;

const SNOW_FRAG = /* glsl */`
varying vec2 vUv;
varying vec4 vCol;
varying float vTw;
varying float vLenH;
void main() {
	// capsule distance in half-width units: the quad spans [-1, vLenH + 1] along the streak
	float py = vUv.y * (vLenH + 2.0) - 1.0;
	float seg = clamp(py, 0.0, vLenH);
	float tailT = vLenH > 1e-3 ? seg / vLenH : 0.0;
	float wd = mix(1.0, 0.5, tailT);
	vec2 q = vec2(vUv.x / wd, py - seg);
	float d2 = dot(q, q);
	float a = exp(-d2 * 2.4) * mix(1.0, 0.1, tailT * tailT) * vCol.a;
	if (a < 0.002) discard;
	gl_FragColor = vec4(vCol.rgb * a, 1.0);
}`;

// ---------------------------------------------------------------------------------------------------------------
const BUB_VERT = /* glsl */`
attribute vec2 aCorner;
attribute vec4 aA;      // x, y0, z, height
attribute vec4 aB;      // phase, riseSpeed, size, seed
attribute float aRank;  // stream rank in [0,1): hidden when >= uRank (quality)
uniform float uRank;
uniform float uTime;
uniform float uVis;
uniform float uBright;
varying vec2 vUv;
varying float vAlpha;
void main() {
	float h = aA.w;
	float rise = mod(aB.x * h + uTime * aB.y, h);
	float hn = rise / h;
	vec3 wp = vec3(aA.x, aA.y + rise, aA.z);
	float wob = 0.35 + 1.2 * hn;
	wp.x += sin(rise * 0.9 + aB.w * 20.0 + uTime * 0.7) * 0.28 * wob;
	wp.z += cos(rise * 0.8 + aB.w * 31.0 + uTime * 0.6) * 0.28 * wob;
	float size = aB.z * (0.8 + 0.7 * hn);
	vec4 vp = viewMatrix * vec4(wp, 1.0);
	float d = length(vp.xyz);
	float vis = 1.0 - smoothstep(uVis * 0.55, uVis * 0.95, d);
	float nearF = smoothstep(0.8, 3.0, d);
	float life = smoothstep(0.0, 0.04, hn) * (1.0 - smoothstep(0.88, 1.0, hn));
	vAlpha = vis * nearF * life * uBright * step(aRank, uRank);
	vp.xy += aCorner * size * 0.5;
	vUv = aCorner;
	gl_Position = projectionMatrix * vp;
	if (vAlpha <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const BUB_FRAG = /* glsl */`
uniform vec3 uTint;
varying vec2 vUv;
varying float vAlpha;
void main() {
	float r = length(vUv);
	if (r > 1.0) discard;
	float rim = smoothstep(0.62, 0.93, r) * (1.0 - smoothstep(0.93, 1.0, r));
	vec2 hp = vUv - vec2(-0.36, 0.38);
	float hi = exp(-dot(hp, hp) * 22.0);
	vec2 hp2 = vUv - vec2(0.42, -0.4);
	float hi2 = exp(-dot(hp2, hp2) * 30.0) * 0.5;
	float body = (1.0 - r) * 0.06;
	float a = (rim * 0.75 + body + hi * 1.6 + hi2) * vAlpha;
	gl_FragColor = vec4(uTint * a, 1.0);
}`;

// ---------------------------------------------------------------------------------------------------------------
export function createParticles(ctx, shared, spots = []) {
  const { THREE, scene, camera, track, terrain, biome, uw } = ctx;
  const rng = ctx.rng || Math.random;
  const settings = ctx.settings || {};
  let quality = ctx.quality === 0 || ctx.quality === 1 ? ctx.quality : 2;
  const P = biome.palette || {};
  const L = biome.light || {};
  const sunI = clamp((Number.isFinite(L.sunIntensity) ? L.sunIntensity : 2) / 2.2, 0, 1.3);
  const glow = clamp(biome.glow || 0, 0, 1);
  const snowAmt = clamp(biome.snow === undefined ? 0.5 : biome.snow, 0, 1);
  const darkness = clamp(1 - sunI, 0, 1);

  const group = new THREE.Group();
  group.name = 'env-particles';
  scene.add(group);

  // ===========================================================================================================
  // snow
  // ===========================================================================================================
  const maxS = SNOW_COUNT[2];
  const sGeo = new THREE.InstancedBufferGeometry();
  sGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
  sGeo.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), 2));
  sGeo.setIndex([0, 1, 2, 2, 1, 3]);
  const seeds = new Float32Array(maxS * 4);
  for (let i = 0; i < maxS; i++) { seeds[i * 4] = rng(); seeds[i * 4 + 1] = rng(); seeds[i * 4 + 2] = rng(); seeds[i * 4 + 3] = rng(); }
  sGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  sGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const plFrac = 0.04 + 0.4 * glow, spFrac = 0.12 - 0.08 * glow;
  const kindSnow = 1 - plFrac - spFrac, kindPl = 1 - spFrac;   // thresholds on seed.w: snow < k0 <= plankton < k1 <= sparkle
  const colNear = uw.state.nearColor;
  const snowCol = new THREE.Color('#ffffff').lerp(colNear, 0.28);
  const warm = new THREE.Color(P.accent || '#ffd166').lerp(new THREE.Color('#ffffff'), 0.55);
  const sU = {
    uCenter: { value: new THREE.Vector3() },
    uBox: { value: new THREE.Vector3(64, 36, 64) },
    uVel: { value: new THREE.Vector3() },
    uStreak: { value: 0.02 },
    uTime: { value: 0 },
    uView: { value: new THREE.Vector2(540, 16 / 9) },
    uKind: { value: new THREE.Vector3(kindSnow, kindPl, 0) },
    uColSnow: { value: snowCol.clone().multiplyScalar(lerp(1.15, 0.8, glow)) },
    uColPlA: { value: new THREE.Color(P.glowA || '#38f2ff').multiplyScalar(1.15) },
    uColPlB: { value: new THREE.Color(P.glowB || '#ff3df0').multiplyScalar(0.95) },
    uColSpark: { value: warm.clone().multiplyScalar(1.4) },
    uLightPos: { value: new THREE.Vector3() },
    uLightK: { value: 0.4 + 1.6 * darkness },
    uBright: { value: 0.3 + 0.2 * (1 - darkness * 0.5) },
    uMaxLen: { value: 0.42 },
  };
  const sMat = new THREE.ShaderMaterial({
    name: 'DeepwakeSnow', uniforms: sU, vertexShader: SNOW_VERT, fragmentShader: SNOW_FRAG,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
  });
  const snow = new THREE.Mesh(sGeo, sMat);
  snow.name = 'marine-snow'; snow.frustumCulled = false; snow.renderOrder = 30;
  group.add(snow);
  const snowFactor = 0.45 + 0.8 * snowAmt;

  // ===========================================================================================================
  // bubble streams
  // ===========================================================================================================
  const nStreamsMax = STREAM_COUNT[2], nbMax = 20;
  const L0 = track.length;
  // vent bubble streams: at most 24, evenly picked from the vent list
  const ventPick = [];
  { const stepV = Math.max(1, spots.length / 24); for (let i = 0; i < spots.length && ventPick.length < 24; i += stepV) ventPick.push(spots[Math.floor(i)]); }
  const nStreams = nStreamsMax + ventPick.length;
  const bubTotal = nStreams * nbMax;
  const aA = new Float32Array(bubTotal * 4), aB = new Float32Array(bubTotal * 4), aRank = new Float32Array(bubTotal);
  const fr = new TrackFrame();
  {
    for (let si = 0; si < nStreams; si++) {
      const isVent = si >= nStreamsMax;
      let x, y0, z, H, speedLo, sizeBase;
      if (!isVent) {
        const s = ((si * 0.6180339887) % 1) * L0;
        track.frameAt(s, fr);
        const r = track.radiusAt(s);
        const inCorridor = rng() < 0.3;
        const off = inCorridor ? (rng() - 0.5) * 1.4 * r : (rng() < 0.5 ? -1 : 1) * (r * 0.9 + rng() * 40);
        x = fr.pos.x + fr.right.x * off + (rng() - 0.5) * 8; z = fr.pos.z + fr.right.z * off + (rng() - 0.5) * 8;
        y0 = terrain.floorY(x, z);
        H = clamp(fr.pos.y - y0 + 10 + rng() * 25, 20, 130);
        speedLo = 1.7; sizeBase = 0.14;
      } else {
        const sp = ventPick[si - nStreamsMax];
        x = sp.x + (rng() - 0.5) * 2; z = sp.z + (rng() - 0.5) * 2; y0 = sp.y + 0.5; H = sp.H * (0.8 + 0.4 * rng());
        speedLo = 2.4; sizeBase = 0.1;
      }
      const rank = isVent ? (((si - nStreamsMax) * 0.6180339887 + 0.13) % 1) : ((si * 0.6180339887) % 1);
      for (let k = 0; k < nbMax; k++) {
        const i = si * nbMax + k;
        aA[i * 4] = x; aA[i * 4 + 1] = y0 + 0.3; aA[i * 4 + 2] = z; aA[i * 4 + 3] = H;
        aB[i * 4] = (k + rng() * 0.8) / nbMax; aB[i * 4 + 1] = speedLo + rng() * 1.6;
        aB[i * 4 + 2] = sizeBase + 0.4 * Math.pow(rng(), 2.2); aB[i * 4 + 3] = rng();
        aRank[i] = rank;
      }
    }
  }
  const bGeo = new THREE.InstancedBufferGeometry();
  bGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
  bGeo.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2));
  bGeo.setIndex([0, 1, 2, 2, 1, 3]);
  bGeo.setAttribute('aA', new THREE.InstancedBufferAttribute(aA, 4));
  bGeo.setAttribute('aB', new THREE.InstancedBufferAttribute(aB, 4));
  bGeo.setAttribute('aRank', new THREE.InstancedBufferAttribute(aRank, 1));
  bGeo.instanceCount = bubTotal;
  bGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const bU = {
    uTime: sU.uTime, uVis: { value: 300 }, uRank: { value: 1.01 }, uBright: { value: 0.5 + 0.5 * (1 - darkness * 0.5) },
    uTint: { value: new THREE.Color('#d8f6ff').lerp(colNear, 0.2).multiplyScalar(1.2) },
  };
  const bMat = new THREE.ShaderMaterial({
    name: 'DeepwakeBubbles', uniforms: bU, vertexShader: BUB_VERT, fragmentShader: BUB_FRAG,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
  });
  const bubbles = new THREE.Mesh(bGeo, bMat);
  bubbles.name = 'bubble-streams'; bubbles.frustumCulled = false; bubbles.renderOrder = 31;
  group.add(bubbles);

  // ---------------------------------------------------------------------------------------------------------------
  const vel = new THREE.Vector3(), velSm = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const size2 = new THREE.Vector2();
  let streakSm = 0.02;
  let lastSpeed = 0;

  function applyQuality() {
    sGeo.instanceCount = Math.round(SNOW_COUNT[quality] * snowFactor);
    bU.uRank.value = quality === 0 ? 0.36 : quality === 1 ? 0.68 : 1.01;
  }
  applyQuality();

  function update(frame, dt, camPos, tf) {
    const cam = frame.camera || camera;
    const t = frame.time || 0;
    sU.uTime.value = t;
    // velocity of the camera through the water: along the track tangent at the player's speed
    const speed = Number.isFinite(frame.playerSpeed) ? Math.max(frame.playerSpeed, 0) : 0;
    if (tf) vel.copy(tf.tangent).multiplyScalar(speed); else vel.set(0, 0, 0);
    const k = 1 - Math.exp(-10 * Math.min(dt || 0.016, 0.1));
    velSm.lerp(vel, dt > 0 ? k : 1);
    sU.uVel.value.copy(velSm);
    // streak time: short at cruise, longer on boost; calmer for reduceMotion
    const target = (0.011 + (frame.boosting ? 0.014 : 0)) * (settings.reduceMotion ? 0.4 : 1);
    streakSm += (target - streakSm) * (dt > 0 ? 1 - Math.exp(-5 * Math.min(dt, 0.1)) : 1);
    sU.uStreak.value = streakSm;
    sU.uMaxLen.value = settings.reduceMotion ? 0.12 : 0.42;
    // viewport
    const r = ctx.renderer;
    if (r) { r.getDrawingBufferSize(size2); if (size2.y > 0) sU.uView.value.set(size2.y, size2.x / size2.y); }
    // wrapped box, centred slightly ahead of the camera
    cam.getWorldDirection(fwd);
    sU.uCenter.value.set(camPos.x + fwd.x * 12, camPos.y + fwd.y * 6, camPos.z + fwd.z * 12);
    if (tf && frame.playerPos) sU.uLightPos.value.copy(frame.playerPos).addScaledVector(tf.tangent, 7);
    bU.uVis.value = Math.min(uw.VIS_DISTANCE || 390, 330);
  }

  return {
    group, update,
    setQuality(q) { quality = q === 0 || q === 1 || q === 2 ? q : 2; applyQuality(); },
    dispose() {
      scene.remove(group);
      sGeo.dispose(); sMat.dispose(); bGeo.dispose(); bMat.dispose();
    },
  };
}
