// Draws the wormhole: every pixel's ray is looked up in a table of geodesics (wormhole_math.js) that says which place it ends in and
// in what direction. Rays that go through read a picture of the other place, taken from its own mouth. Rays that stay, but are bent
// round the rim, read the frame just rendered where they can and a picture of this place where the frame does not reach.
import * as THREE from 'three';
import { WH, Q, CAM, CLEAR_RADIUS } from './config.js';
import { ORDER, MOUTHS, beyond } from './track.js';
import { FullscreenPass } from './pipeline.js';
import { LUT, lensRow, mouthAngle } from './wormhole_math.js';

const ENV = 256;                          // face size of the small pictures used for reflections
const MAX_RADIANCE = 300, ENV_RADIANCE = 30;
const FADE = 26;                          // metres past the mouth over which real geometry takes over from the picture
const DIM = { C: 5 };                     // a dark place is shown this much brighter from afar, as an eye picks out a dark window; the camera's own opening up takes over on the way in

const VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const pass = (uniforms, fragmentShader, defines = {}) => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, uniforms, defines, vertexShader: VERT, fragmentShader: 'precision highp float;\nprecision highp samplerCube;\nin vec2 vUv;\nout vec4 o;\n' + fragmentShader,
  depthTest: false, depthWrite: false, toneMapped: false,
});

const PACKED = { type: THREE.UnsignedInt101111Type, format: THREE.RGBFormat };      // 11:11:10 floats: half the memory of half floats
function canDraw(renderer, format) {
  const gl = renderer.getContext(), was = renderer.getRenderTarget(), rt = new THREE.WebGLRenderTarget(4, 4, { ...format, depthBuffer: false });
  renderer.setRenderTarget(rt); const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  renderer.setRenderTarget(was); rt.dispose(); return ok;
}

export function createWormhole({ renderer, tier }) {
  const fsq = new FullscreenPass(), N = LUT.N;
  const packed = canDraw(renderer, PACKED);
  const mips = { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
  const size = (mouth) => { const n = mouth === 'in' ? tier.cubeIn : tier.cubeOut; return packed ? n : n >> 1; };   // arriving mouths are the ones looked into
  const colour = packed ? PACKED : { type: THREE.HalfFloatType, format: THREE.RGBAFormat };
  const pictures = {};
  for (const id of ORDER) { pictures[id] = {}; for (const mouth of ['in', 'out']) pictures[id][mouth] = {
    face: size(mouth),
    sky: new THREE.WebGLCubeRenderTarget(size(mouth), { ...colour, ...mips, generateMipmaps: true }),
    env: mouth === 'in' ? new THREE.WebGLCubeRenderTarget(ENV, { type: THREE.HalfFloatType, ...mips, generateMipmaps: true }) : null,
  }; }

  // ------------------------------------------------------------ pictures of the two places
  const shrink = pass({ tColor: { value: null }, uStep: { value: 0 }, uMax: { value: MAX_RADIANCE }, uDither: { value: new THREE.Vector3() } }, /* glsl */`
    uniform sampler2D tColor; uniform float uStep, uMax; uniform vec3 uDither;
    vec3 hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yzz) * q.zyx); }
    void main() {
      vec3 c = vec3(0.0);
      for (int i = 0; i < TAPS; i++) for (int j = 0; j < TAPS; j++) {
        vec3 s = max(texture(tColor, vUv + (vec2(i, j) - float(TAPS - 1) * 0.5) * uStep).rgb, 0.0);
        c += s * min(1.0, uMax / max(max(s.r, max(s.g, s.b)), 1e-6));
      }
      c /= float(TAPS * TAPS);
      o = vec4(c * (1.0 + (hash(gl_FragCoord.xy) - 0.5) * uDither), 1.0);      // the packed format has 5 to 6 bits of mantissa: trade bands for grain
    }`, { TAPS: 1 });
  const shrinkEnv = shrink.clone(); shrinkEnv.defines.TAPS = 4; shrinkEnv.uniforms.uMax.value = ENV_RADIANCE; shrinkEnv.uniforms.uStep.value = 1 / (4 * ENV);
  if (packed) shrink.uniforms.uDither.value.set(1 / 64, 1 / 64, 1 / 32);

  const eye = new THREE.CubeCamera(1, CAM.far, pictures.A.in.sky); eye.coordinateSystem = THREE.WebGLCoordinateSystem; eye.updateCoordinateSystem();
  const look = new THREE.Vector3();

  function paint(material, target, side) {
    fsq.mesh.material = material; target.texture.mipmapsAutoUpdate = side === 5;
    renderer.setRenderTarget(target, side); renderer.render(fsq.scene, fsq.cam);
  }
  function photograph(place, mouth, out, shot) {
    eye.position.set(...MOUTHS[place.id][mouth]); eye.updateMatrixWorld();
    eye.children.forEach((cam, side) => {
      place.prepareCapture(mouth, cam.getWorldDirection(look));          // told which way the face looks, in case it can aim the sun's shadow map there
      renderer.setRenderTarget(shot); renderer.setClearColor(0x000000, 1); renderer.clear(true, true, false); renderer.render(place.scene, cam);
      shrink.uniforms.tColor.value = shrinkEnv.uniforms.tColor.value = shot.texture;
      paint(shrink, out.sky, side); if (out.env) paint(shrinkEnv, out.env, side);
    });
  }

  // ------------------------------------------------------------ the lens
  const row = new Float32Array(4 * N), lens = new THREE.DataTexture(row, N, 2, THREE.RGFormat, THREE.FloatType);
  lens.minFilter = lens.magFilter = THREE.NearestFilter;
  const mat = pass({
    tScene: { value: null }, tDepth: { value: null }, tLens: { value: lens }, tHere: { value: null }, tThere: { value: null },
    uRay: { value: new THREE.Matrix3() }, uView: { value: new THREE.Matrix3() }, uTan: { value: new THREE.Vector2() }, uTexel: { value: new THREE.Vector2() }, uN: { value: new THREE.Vector3() },
    uRc: { value: 1 }, uKc: { value: 1 }, uReach: { value: 1 }, uPixel: { value: 1 }, uReal: { value: 1 }, uThere: { value: 1 }, uAhead: { value: 0 }, uFace: { value: new THREE.Vector2() }, uNear: { value: 1 }, uFar: { value: 1 },
  }, /* glsl */`
    uniform highp sampler2D tScene, tDepth, tLens; uniform samplerCube tHere, tThere;
    uniform mat3 uRay, uView; uniform vec2 uTan, uTexel; uniform vec3 uN;
    uniform vec2 uFace; uniform float uThere, uRc, uKc, uReach, uPixel, uReal, uAhead, uNear, uFar;
    float viewZ(float d) { return uNear * uFar / (uFar - d * (uFar - uNear)); }

    struct Ray { bool far; float phi, rate; };         // swept angle, d phi / d theta
    Ray trace(float k) {
      Ray r; float x = k / uKc, g = max(abs(1.0 - x), 1e-7), h = 0.5 * (1.0 + k * k); r.far = x < 1.0;
      float z = log(g), u = r.far ? z * ${(-(N - 1) / LUT.farMax).toFixed(6)} : (z - ${LUT.nearMin.toFixed(4)}) * ${((N - 1) / (LUT.nearMax - LUT.nearMin)).toFixed(6)};
      u = clamp(u, 0.0, ${(N - 1.001).toFixed(3)});
      int i = int(u), y = r.far ? 0 : 1; float f = u - float(i), m = 1.0 - f;
      vec2 p = texelFetch(tLens, ivec2(i, y), 0).rg, q = texelFetch(tLens, ivec2(i + 1, y), 0).rg;
      float v = m * m * (1.0 + 2.0 * f) * p.r + f * f * (1.0 + 2.0 * m) * q.r + f * m * (m * p.g - f * q.g);
      float dv = mix(p.g, q.g, f) * h / (g * uKc);
      if (r.far) { r.phi = v; r.rate = dv * ${((N - 1) / LUT.farMax).toFixed(6)}; }
      else { r.phi = ${Math.PI.toFixed(9)} - 2.0 * atan(k) + v; r.rate = 1.0 - dv * ${((N - 1) / (LUT.nearMax - LUT.nearMin)).toFixed(6)}; }
      return r;
    }

    void main() {
      ivec2 px = ivec2(gl_FragCoord.xy);
      vec3 D = uRay * vec3(vUv * 2.0 - 1.0, 1.0); float len = length(D); vec3 v = D / len;
      float c = dot(v, uN), s = max(length(cross(v, uN)), 1e-7), k = c < 0.0 ? s / (1.0 - c) : (1.0 + c) / s;
      vec3 t = (v - c * uN) / s;
      vec3 seen = texelFetch(tScene, px, 0).rgb;
      if (k > uKc * uReach) { o = vec4(seen, 1.0); return; }

      // things in front of the mouth stay as they are; only outside the cleared space around it can there be any
      float front = 0.0, gate = -c * uRc;
      if (uAhead > 0.0) {
        ivec2 top = textureSize(tDepth, 0) - 1;
        for (int i = 0; i < 5; i++) { ivec2 d = i == 0 ? ivec2(0) : i == 1 ? ivec2(1, 0) : i == 2 ? ivec2(-1, 0) : i == 3 ? ivec2(0, 1) : ivec2(0, -1);
          front += viewZ(texelFetch(tDepth, clamp(px + d, ivec2(0), top), 0).r) * len < gate ? (i == 0 ? 0.5 : 0.125) : 0.0; }
        if (front > 0.99) { o = vec4(seen, 1.0); return; }
      }

      float pixel = uPixel / (len * sqrt(len)), dk = 0.5 * (1.0 + k * k) * pixel;      // the pixel's size as an angle, and in k
      Ray r = trace(k);
      // The rim squeezes a whole sky into a few pixels: take several rays across each pixel there, each with a matching mip level.
      float edge = abs(k - uKc) / dk, squeeze = r.rate / max(abs(sin(r.phi)) / s, 1.0);
      int n = edge < 2.0 ? RIM : clamp(int(ceil(squeeze * THRIFT)), 1, RIM);
      vec3 sum = vec3(0.0);
      for (int i = 0; i < n; i++) {
        float ki = k;
        if (n > 1) { ki = abs(k + ((float(i) + 0.5) / float(n) - 0.5) * dk); r = trace(ki); }
        vec3 dir = cos(r.phi) * uN + sin(r.phi) * t;
        float foot = pixel * max(r.rate / float(n), abs(sin(r.phi)) / s), lod = max(0.0, log2(foot * (r.far ? uFace.y : uFace.x)));
        if (r.far) sum += uThere * textureLod(tThere, dir * vec3(${Q.map((q) => q.toFixed(1)).join(', ')}), lod).rgb;
        else {
          vec3 w = uView * dir; vec2 uv = w.xy / (-w.z * uTan) * 0.5 + 0.5, off = abs(uv - vUv), e = min(uv, 1.0 - uv) + max(0.015 - 3.0 * off, 0.0);
          float real = w.z < 0.0 ? uReal * smoothstep(0.0, 0.015, min(e.x, e.y)) * (1.0 - smoothstep(4.0, 6.0, r.rate)) : 0.0;
          if (real > 0.0 && uAhead > 0.0) {                          // what stands in front of the mouth is not behind it: look past it, edge pixels included
            float stretch = length(w) / -w.z;
            for (int j = 0; j < 4; j++) if (viewZ(textureLod(tDepth, uv + vec2(j & 1, j >> 1) * uTexel * 3.0 - uTexel * 1.5, 0.0).r) * stretch < gate) real = 0.0;
          }
          if (real > 0.0) sum += real * textureLod(tScene, uv, 0.0).rgb;
          if (real < 1.0) sum += (1.0 - real) * textureLod(tHere, dir, lod).rgb;
        }
      }
      o = vec4(mix(sum / float(n), seen, front), 1.0);
    }`, { RIM: tier.msaa ? 6 : 4, THRIFT: tier.name === 'high' ? 0.7 : 0.5 });

  const U = mat.uniforms, n = new THREE.Vector3(), f = new THREE.Vector3();
  const smooth = THREE.MathUtils.smoothstep;
  return {
    pictures, material: mat,                                      // for the tests
    // Small pictures of the arriving mouths are returned, for reflections, unless this is the last call; the full ones stay here.
    capture(_, worlds, last = false) {
      if (last) for (const id of ORDER) { pictures[id].in.env.dispose(); pictures[id].in.env = null; }
      const was = renderer.getRenderTarget(), auto = renderer.autoClear; renderer.autoClear = false;
      for (const mouth of ['in', 'out']) {
        const px = size(mouth) * (tier.msaa ? 1 : 2), shot = new THREE.WebGLRenderTarget(px, px, { type: THREE.HalfFloatType, samples: tier.msaa, depthBuffer: true });
        for (const id of ORDER) photograph(worlds[id], mouth, pictures[id][mouth], shot);
        shot.dispose();
      }
      renderer.setRenderTarget(was); renderer.autoClear = auto;
      return last ? null : Object.fromEntries(ORDER.map((id) => [id, pictures[id].in.env.texture]));
    },
    composite(_, color, depth, target, camera, view) {
      const e = camera.matrixWorld.elements, tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom, tanX = tanY * camera.aspect;
      const l = view.l, far = beyond(view.place, view.mouth), here = pictures[view.place][view.mouth], there = pictures[far.place][far.mouth];
      n.set(...view.n).normalize();
      const look = lensRow(l, row);
      if (look.reach < 50) {                                              // mouth and its surroundings wholly out of the picture
        const aim = Math.acos(THREE.MathUtils.clamp(f.set(e[8], e[9], e[10]).dot(n), -1, 1));
        if (aim > 2 * Math.atan(look.reach * look.kc) + Math.atan(Math.hypot(tanX, tanY)) + 0.02) return false;
      }
      lens.needsUpdate = true;
      U.tScene.value = color; U.tDepth.value = depth; U.tHere.value = here.sky.texture; U.tThere.value = there.sky.texture; U.uFace.value.set((2 * here.face) / Math.PI, (2 * there.face) / Math.PI);
      U.uRay.value.set(e[0] * tanX, e[4] * tanY, -e[8], e[1] * tanX, e[5] * tanY, -e[9], e[2] * tanX, e[6] * tanY, -e[10]);
      U.uView.value.set(e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]);
      U.uTan.value.set(tanX, tanY); U.uTexel.value.set(1 / target.width, 1 / target.height); U.uN.value.copy(n); U.uRc.value = look.rc; U.uKc.value = look.kc; U.uReach.value = look.reach;
      U.uPixel.value = (2 * tanY) / target.height; U.uReal.value = smooth(l, WH.a, WH.a + FADE); U.uAhead.value = look.rc > CLEAR_RADIUS * 0.9 ? 1 : 0;
      U.uThere.value = far.mouth === 'in' ? 1 + ((DIM[far.place] ?? 1) - 1) * smooth(l, 20, 600) : 1; U.uNear.value = camera.near; U.uFar.value = camera.far;
      fsq.render(renderer, mat, target);
      return true;
    },
    // How much of the sun's glare belongs in the picture: none while the sun is right behind the mouth, where its light is spread round the
    // whole rim, or the camera is inside. Otherwise pipeline.js draws it where the bent light comes from.
    sunSeen(view, sunDir) {
      const l = view.l; if (l < WH.a) return 0;
      const rim = mouthAngle(l), gap = Math.acos(THREE.MathUtils.clamp(-(sunDir.x * view.n[0] + sunDir.y * view.n[1] + sunDir.z * view.n[2]), -1, 1));
      return smooth(gap, rim * 0.15, rim * 0.5) * smooth(l, WH.a + 14, WH.a + 40);
    },
  };
}
