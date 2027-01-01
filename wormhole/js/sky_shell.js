// Shared by the sky modules: how anything at infinite distance is drawn.
import * as THREE from 'three';
import { SKY_RADIUS } from './config.js';

// The blending is "src + dst * (1 - a)", but the material stays in three's opaque list: transparent objects are
// drawn last, and with no depth test the sky would land on top of the rocks.
const over = {
  depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
};
const DIRECTION = 'out highp vec3 vDir;\nvoid main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

export function celestial(order, geometry, opts, Kind = THREE.Mesh) {
  const m = new Kind(geometry, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.DoubleSide, vertexShader: DIRECTION, ...over, ...opts }));
  m.renderOrder = order; m.frustumCulled = false; return m;
}

// A flat patch of the shell facing dir; halfU and halfV are angles, u is roughly the patch's x axis
export function patch(dir, u, halfU, halfV) {
  const v = new THREE.Vector3().crossVectors(dir, u).normalize(), U = new THREE.Vector3().crossVectors(v, dir).normalize(), g = new THREE.PlaneGeometry(2, 2), p = g.attributes.position, q = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { q.copy(dir).addScaledVector(U, p.getX(i) * Math.tan(halfU)).addScaledVector(v, p.getY(i) * Math.tan(halfV)).multiplyScalar(SKY_RADIUS); p.setXYZ(i, q.x, q.y, q.z); }
  return g;
}

// A spherical cap of half-angle t about c
export function cap(c, e1, e2, t, rings = 8, sides = 72) {
  const pos = [], idx = [], p = new THREE.Vector3();
  for (let i = 0; i <= rings; i++) for (let j = 0; j < sides; j++) {
    const a = t * i / rings, b = j / sides * 2 * Math.PI;
    p.copy(c).multiplyScalar(Math.cos(a)).addScaledVector(e1, Math.sin(a) * Math.cos(b)).addScaledVector(e2, Math.sin(a) * Math.sin(b)).multiplyScalar(SKY_RADIUS); pos.push(p.x, p.y, p.z);
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) { const a = i * sides + j, b = i * sides + (j + 1) % sides; idx.push(a, a + sides, b, b, a + sides, b + sides); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); return g;
}
