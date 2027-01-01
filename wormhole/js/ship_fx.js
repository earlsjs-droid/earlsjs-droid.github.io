// What the racer needs to be drawn besides its surfaces: one mesh out of many moving parts, exhaust and thruster gas, lamps and their beams.
import * as THREE from 'three';

// Things that glow, in the order the model numbers them.
export const GLOW = ['bell', 'skirt', 'radiator', 'head', 'work', 'beacon', 'strobe', 'nav', 'panel', 'retro', 'spill'];

// Joins parts that share a material into one geometry; every vertex remembers the joint it hangs on (soft parts: two, with a weight).
export function merge(parts, index, blends) {
  let count = 0, faces = 0; for (const [o] of parts) { count += o.geometry.attributes.position.count; faces += o.geometry.index.count; }
  const pos = new Float32Array(count * 3), nor = new Int16Array(count * 4), uv = new Float32Array(count * 2), color = new Uint8Array(count * 4), joint = new Uint8Array(count * 4), weight = new Uint8Array(count * 4), tri = new Uint32Array(faces);
  const p = new THREE.Vector3(), n = new THREE.Vector3(), m3 = new THREE.Matrix3(); let v = 0, f = 0;
  for (const [o, node] of parts) {
    const g = o.geometry.attributes, [a, b] = blends[node] ?? [node, node], ia = index[a], ib = index[b], first = v; m3.getNormalMatrix(o.matrixWorld);
    for (let i = 0; i < g.position.count; i++, v++) {
      p.fromBufferAttribute(g.position, i).applyMatrix4(o.matrixWorld).toArray(pos, v * 3); n.fromBufferAttribute(g.normal, i).applyMatrix3(m3).normalize(); for (let c = 0; c < 3; c++) nor[v * 4 + c] = Math.round(n.getComponent(c) * 32767);
      uv[v * 2] = g.uv.getX(i); uv[v * 2 + 1] = g.uv.getY(i); let w = 0;
      if (g.color) { color[v * 4] = Math.round(g.color.getX(i) * 255); color[v * 4 + 1] = Math.round(g.color.getY(i) * 255); w = a === b ? 0 : Math.round(g.color.getZ(i) * 255); } color[v * 4 + 3] = 255;
      joint[v * 4] = ia; joint[v * 4 + 1] = ib; weight[v * 4] = 255 - w; weight[v * 4 + 1] = w;
    }
    for (const i of o.geometry.index.array) tri[f++] = i + first;
  }
  const out = new THREE.BufferGeometry(), set = (name, array, size, norm, stride = size) => out.setAttribute(name, stride === size ? new THREE.BufferAttribute(array, size, norm) : new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(array, stride), size, 0, norm));
  set('position', pos, 3); set('normal', nor, 3, true, 4); set('uv', uv, 2); set('color', color, 4, true); set('skinIndex', joint, 4); set('skinWeight', weight, 4, true); out.setIndex(new THREE.BufferAttribute(tri, 1));
  return out;
}

// Exhaust in vacuum: no shock diamonds, just a thin glowing gas that spreads the moment it leaves the bell.
// A short ray march through an analytic density, inside a flared hull. Local z = flow direction, z = 0 at the exit.
const VERT = /* glsl */`
  attribute vec2 aPower; varying vec3 vPos, vEye; varying vec2 vPower; flat varying float vWithin;
  void main() {
    mat4 m = modelMatrix * instanceMatrix; vPower = aPower; vPos = position; vEye = (inverse(m) * vec4(cameraPosition, 1.0)).xyz;
    float room = 0.8 / length(m[0].xyz); vWithin = float(vEye.z > -room && vEye.z < PL + room && length(vEye.xy) < PR0 + PK * vEye.z + room * 1.2);      // camera in the gas, or so close that the near plane would cut it open
    gl_Position = vPower.x < 0.002 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * m * vec4(position, 1.0);
  }`;
const COMMON = /* glsl */`
  varying vec3 vPos, vEye; varying vec2 vPower; flat varying float vWithin; uniform float uTime; uniform vec3 uTint;
  float dither(float k) { return fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * floor(mod(uTime * 60.0, 64.0)) + k, vec2(0.06711056, 0.00583715)))); }   // interleaved gradient noise
  // Entry and exit of the ray inside the cone r = PR0 + z * PK, 0 < z < PL. From outside its front is drawn, so that the hull hides only what
  // lies behind it, and the exit worked out here; from within its back is drawn.
  vec2 span(vec3 ro, vec3 rd, float hit) {
    if (gl_FrontFacing == (vWithin > 0.5)) return vec2(0.0);
    float r0 = PR0 + ro.z * PK, rk = rd.z * PK, a = dot(rd.xy, rd.xy) - rk * rk, b = dot(ro.xy, rd.xy) - r0 * rk, c = dot(ro.xy, ro.xy) - r0 * r0, h = b * b - a * c, t0 = -1.0, t1 = -1.0;
    if (h > 0.0 && abs(a) > 1e-5) { float s = sqrt(h); t0 = (-b - s) / a; t1 = (-b + s) / a; }
    float ta = -ro.z / rd.z, tb = (PL - ro.z) / rd.z, near = 0.0, far = hit;
    if (vWithin > 0.5) { if (!(c < 0.0 && r0 > 0.0)) { float lo = min(t0, t1), hi = max(t0, t1); near = lo > 0.0 && lo < hit - 1e-3 ? lo : (hi > 0.0 && hi < hit - 1e-3 ? hi : 0.0); } return vec2(max(near, max(min(ta, tb), 0.0)), min(far, max(ta, tb))); }
    near = hit; far = 1e4; float past = hit + 2e-3; if (t0 > past) far = min(far, t0); if (t1 > past) far = min(far, t1); if (ta > past) far = min(far, ta); if (tb > past) far = min(far, tb);
    return far > 9e3 ? vec2(0.0) : vec2(near, far);
  }
  // Steps spaced by equal angles as seen from a point of the axis just behind the nozzle, where the gas is dense; x = distance, y = length of the step.
  vec2 spot(vec3 ro, vec3 rd, vec2 s, float at, float k, float n) {
    float mid = dot(vec3(0.0, 0.0, at) - ro, rd), D = max(length(ro + rd * mid - vec3(0.0, 0.0, at)), 0.25), a = atan((s.x - mid) / D), b = atan((s.y - mid) / D), t = D * tan(mix(a, b, k));
    return vec2(mid + t, (D + t * t / D) * (b - a) / n);
  }`;
const PLUME = COMMON + /* glsl */`
  void main() {
    vec3 rd = vPos - vEye; float tFar = length(rd); rd /= tFar;
    vec2 s = span(vEye, rd, tFar); float len = s.y - s.x, hard = vPower.y; if (len <= 0.0) discard;
    float j = dither(0.0); vec3 sum = vec3(0.0);
    float flick = 0.94 + 0.06 * sin(uTime * 61.0) * sin(uTime * 23.7 + 1.3);
    for (int i = 0; i < STEPS; i++) {
      vec2 at = spot(vEye, rd, s, 0.3, (float(i) + j) / float(STEPS), float(STEPS)); vec3 p = vEye + rd * at.x; float z = max(p.z + 0.25, 0.0), dt = at.y, sway = z * 2.3 - uTime * 21.0;
      p.xy += (vec2(sin(sway), cos(sway * 0.83 + 1.0)) * 0.013 + vec2(sin(sway * 2.7 + 2.0), cos(sway * 3.1)) * 0.010) * max(z - 0.6, 0.0); float r = length(p.xy);      // the jet wavers more the further it is from the bell
      // Torn gas racing aft: the pattern travels with the flow, runs in long threads and grows coarser as the plume opens.
      float a = atan(p.y, p.x), run = uTime * (16.0 + 14.0 * hard), q = log(1.0 + z);
      float torn = sin(a * 5.0 + q * 5.0 - run * 0.31) * sin(a * 3.0 - q * 9.0 + run * 0.57) + 0.6 * sin(a * 13.0 + q * 3.0 + run * 0.23) * sin(q * 21.0 - run + a * 2.0);
      float thread = exp(0.75 * torn * smoothstep(0.05, 0.6, r / (0.3 + 0.3 * z)));
      float wide = 0.50 + 0.36 * z, x = r / wide, thin = 1.0 / (1.0 + 1.3 * z + 0.45 * z * z);
      float fan = exp(-x * x * 2.3) * thin;                                        // the whole spreading plume
      float reach = mix(0.55, 0.44, hard), y = r / (0.24 + mix(0.17, 0.085, hard) * z), core = exp(-y * y * 1.6) * (exp(-z * reach) + 0.05 * exp(-z * 0.3));   // dense gas still leaving the bell: a spear under boost
      float w = r / (0.11 + 0.035 * z), heart = exp(-w * w * 1.5) * exp(-z * mix(0.95, 0.52, hard)) * (1.0 + 0.45 * hard * sin(z * 5.2 - 0.6) * exp(-z * 0.25));   // white heart, pinched here and there by the magnetic nozzle
      float sheet = exp(-pow((r - (0.57 + 0.34 * z)) / (0.04 + 0.11 * z), 2.0)) * exp(-z * 1.2);   // flow turned hard round the lip
      float end = 1.0 - smoothstep(PL * 0.40, PL * 0.96, p.z);
      vec3 cool = mix(vec3(0.36, 0.58, 1.0), vec3(0.52, 0.36, 1.0), smoothstep(0.35, 1.1, x));       // blue inside, violet where the gas thins out
      sum += (cool * fan * (0.085 + 0.015 * hard) * thread + vec3(0.50, 0.74, 1.0) * core * (1.5 - 0.28 * hard) * mix(1.0, thread * (0.80 + 0.35 * sin(q * 17.0 - run * 1.3 + 2.0 * sin(a * 2.0 + run * 0.4))), 0.45 + 0.45 * smoothstep(0.5, 4.0, z)) + vec3(1.0, 0.95, 0.90) * heart * (4.6 - 0.5 * hard) + vec3(0.48, 0.60, 1.0) * sheet * (0.10 + 0.22 * hard) * thread) * end * dt;
    }
    gl_FragColor = vec4(sum * vPower.x * flick, 1.0);
  }`;
const PUFF = COMMON + /* glsl */`
  void main() {
    vec3 rd = vPos - vEye; float tFar = length(rd); rd /= tFar;
    vec2 s = span(vEye, rd, tFar); float len = s.y - s.x; if (len <= 0.0) discard;
    float j = dither(17.0), sum = 0.0;
    for (int i = 0; i < 6; i++) { vec2 at = spot(vEye, rd, s, 0.12, (float(i) + j) / 6.0, 6.0); vec3 p = vEye + rd * at.x; float dt = at.y, z = max(p.z, 0.0), x = length(p.xy) / (0.045 + 0.30 * z); sum += exp(-x * x * 1.9) * (1.0 - exp(-z * 16.0)) * (1.0 - smoothstep(0.1, PL, z)) / (0.06 + z * (0.5 + 2.4 * z)) * dt; }
    gl_FragColor = vec4(uTint * sum * vPower.x, 1.0);
  }`;
const BEAM = COMMON + /* glsl */`
  void main() {
    vec3 rd = vPos - vEye; float tFar = length(rd); rd /= tFar;
    vec2 s = span(vEye, rd, tFar); float len = s.y - s.x; if (len <= 0.0) discard;
    float j = dither(31.0), dt = len / 7.0, sum = 0.0;
    for (int i = 0; i < 7; i++) { vec3 p = vEye + rd * (s.x + (float(i) + j) * dt); float z = max(p.z, 0.0), w = PR0 + PK * z, x = length(p.xy) / w; sum += exp(-x * x * 2.6) / (w * w) * (1.0 - smoothstep(0.2, PL, z)) * dt; }
    gl_FragColor = vec4(uTint * sum * vPower.x, 1.0);
  }`;

// Flared tube closed at both ends.
function hull(r0, k, len, seg) { const p = [[0.001, 0], [r0, 0], [r0 + k * len, len], [0.001, len]].map(([r, z]) => new THREE.Vector2(r, z)); return new THREE.LatheGeometry(p, seg).rotateX(Math.PI / 2); }
const ADD = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, toneMapped: false };

// A number of equal cones of gas or light in one draw call.
class Cones {
  constructor(n, [r0, k, len, seg], frag, order, defines) {
    const geo = hull(r0, k, len, seg); this.power = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage); geo.setAttribute('aPower', this.power);
    this.uniforms = { uTime: { value: 0 }, uTint: { value: new THREE.Color(1, 1, 1) } };
    this.mesh = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms: this.uniforms, side: THREE.DoubleSide, defines: { PR0: r0.toFixed(3), PK: k.toFixed(3), PL: len.toFixed(2), ...defines }, ...ADD }), n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.mesh.frustumCulled = false; this.mesh.renderOrder = order; this.mesh.visible = false; this.any = false;
  }
  set(i, matrix, power, hard = 0) { this.power.setXY(i, power, hard); if (power >= 0.002) { this.any = true; this.mesh.setMatrixAt(i, matrix); } }
  flush(t) { this.uniforms.uTime.value = t % 50; if ((this.mesh.visible = this.any)) { this.power.needsUpdate = true; this.mesh.instanceMatrix.needsUpdate = true; } this.any = false; }
}

const Z = new THREE.Vector3(0, 0, 1), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3();
const along = (at, dir, size) => M.compose(at, Q.setFromUnitVectors(Z, dir), S.setScalar(size));

// Six jets of flame (main, small and retro engines, both sides) and any number of cold gas puffs.
export function createGas(tier, puffs) {
  const fire = new Cones(6, [0.62, 0.62, 10, 20], PLUME, 5, { STEPS: { low: 8, med: 12 }[tier.name] ?? 18 }), cold = new Cones(puffs, [0.05, 0.6, 2.2, 12], PUFF, 6);
  return {
    meshes: [fire.mesh, cold.mesh],
    plume(i, joint, at, dir, size, power, hard) { along(at, dir, size); if (joint) M.premultiply(joint); fire.set(i, M, power, hard); },
    puff(i, at, dir, size, power) { if (power >= 0.002) along(at, dir, size); cold.set(i, M, power); },
    flush(t, tint) { cold.uniforms.uTint.value.copy(tint); fire.flush(t); cold.flush(t); },
  };
}

// Lamps: the glass itself glows through the ship's own material; here are the glare round it, which keeps a distant lamp from
// flickering between pixels, and the beam, which needs dust to be seen.
const LOOK = {
  head: { color: [1, 0.90, 0.74], glass: 60, glare: 9, size: 0.34, tight: 3, beam: 1 }, work: { color: [1, 0.93, 0.80], glass: 40, glare: 6, size: 0.24, tight: 3, beam: 0.55 },
  beacon: { color: [1, 0.05, 0.02], glass: 26, glare: 7, size: 0.26, tight: 0.15 }, strobe: { color: [0.92, 0.96, 1], glass: 110, glare: 42, size: 0.34, tight: 0.15 }, nav: { color: [1, 0.06, 0.03], glass: 5, glare: 1.6, size: 0.16, tight: 0.3 },
};
const GLARE_VERT = /* glsl */`
  attribute vec3 aAt, aDir, aColor; attribute vec2 aLook; varying vec2 vQ; varying vec3 vColor;
  void main() {
    vec3 at = (modelMatrix * vec4(aAt, 1.0)).xyz, eye = cameraPosition - at; float far = length(eye); eye /= far; vQ = position.xy;
    float face = max(dot(normalize(mat3(modelMatrix) * aDir), eye) + 0.25, 0.0) / 1.25; vColor = aColor * pow(face, aLook.y);
    vec4 v = viewMatrix * vec4(at + eye * 0.10, 1.0); v.xy += position.xy * max(aLook.x, far * 0.004); gl_Position = projectionMatrix * v;
    if (dot(vColor, vec3(1.0)) < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }`;
const GLARE_FRAG = /* glsl */`varying vec2 vQ; varying vec3 vColor; void main() { float r = length(vQ); if (r > 1.0) discard; float e = 1.0 - r; gl_FragColor = vec4(vColor * e * e * e * (0.02 + 0.98 * exp(-r * r * 60.0)), 1.0); }`;

export function createLamps(list, rig) {
  const lamps = list.flatMap(([kind, node, p, d]) => (node.endsWith('R') || Math.abs(p[0]) > 0.5 ? [[kind, node, p, d], [kind, node.replace(/R$/, 'L'), [-p[0], p[1], p[2]], [-d[0], d[1], d[2]]]] : [[kind, node, p, d]])).map(([kind, node, p, d]) => ({ kind, node, pos: new THREE.Vector3(...p), dir: new THREE.Vector3(...d).normalize(), look: LOOK[kind] }));
  const n = lamps.length, lit = lamps.filter((l) => l.look.beam), cones = new Cones(lit.length, [0.06, 0.17, 7, 14], BEAM, 7); cones.uniforms.uTint.value.setRGB(1, 0.90, 0.74);
  const geo = new THREE.InstancedBufferGeometry(); geo.instanceCount = n; geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); geo.setIndex([0, 1, 2, 0, 2, 3]);
  const buf = (size) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage), at = buf(3), to = buf(3), color = buf(3), look = buf(2); geo.setAttribute('aAt', at); geo.setAttribute('aDir', to); geo.setAttribute('aColor', color); geo.setAttribute('aLook', look);
  lamps.forEach((l, i) => look.setXY(i, l.look.size, l.look.tight));
  const glare = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: GLARE_VERT, fragmentShader: GLARE_FRAG, ...ADD })); glare.frustumCulled = false; glare.renderOrder = 8;
  const p = new THREE.Vector3(), d = new THREE.Vector3(), level = {};
  return {
    meshes: [glare, cones.mesh],
    // r: the rig's state; glow(kind) gives the colour the glass of that kind of lamp burns with; haze: how much dust there is to light up
    update(r, t, glow, haze) {
      const beat = t % 1.3, flash = (x, a, tau) => (x < a ? 0 : Math.exp(-(x - a) / tau)), red = t % 1.15;      // white: two quick flashes; red: a slow swell, as from a turning lamp
      level.head = level.work = r.lights; level.nav = 1; level.beacon = Math.exp(-(((red - 0.3) / 0.11) ** 2)); level.strobe = Math.min(1, flash(beat, 0.05, 0.030) + flash(beat, 0.20, 0.030));
      for (const k in LOOK) glow(k).setRGB(...LOOK[k].color).multiplyScalar(LOOK[k].glass * level[k]);
      lamps.forEach((l, i) => {
        const m = rig.matrix(l.node), k = l.look.glare * level[l.kind]; p.copy(l.pos).applyMatrix4(m).toArray(at.array, i * 3); d.copy(l.dir).transformDirection(m).toArray(to.array, i * 3); color.setXYZ(i, l.look.color[0] * k, l.look.color[1] * k, l.look.color[2] * k);
        const c = lit.indexOf(l); if (c >= 0) cones.set(c, along(p, d, 1), level[l.kind] * l.look.beam * haze * 0.006);
      });
      at.needsUpdate = to.needsUpdate = color.needsUpdate = true; cones.flush(t);
    },
  };
}
