// dev/craft_dev.js — throw-away test harness for js/craft.js (delete before ship). Uses the shared _harness.js foundation.
// URL: ?track=0|1|2 &q=0|1|2 &w= &h= &live=1
// window.__dev.scene({ variants:[0..5]|'all', cam:'rear|side|top|front|three|close|low|chase', state:'cruise|boost|stun|scrape|draft|turnR|climb',
//                      steps, speed, ang, dist }) -> renders; window.__dev.fxTest(type, opts) etc.
import * as THREE from 'three';
import { boot } from './_harness.js';
import { createCraft, createCraftFX } from '../js/craft.js';
import { mulberry32, hashString } from '../js/config.js';

const H = await boot({ mods: [] });
const { scene, camera, post, uw, backdrop, ctx, biome, renderer, track } = H;

// ---- lights (what env.js will provide) ----
const L = biome.light;
const hemi = new THREE.HemisphereLight(L.skyAmbient, L.groundAmbient, L.ambientIntensity);
const sun = new THREE.DirectionalLight(L.sunColor, L.sunIntensity);
sun.position.set(-L.sunDir[0], -L.sunDir[1], -L.sunDir[2]).multiplyScalar(100);
scene.add(hemi, sun, sun.target);

const PALETTE = [
  ['#2ee6ff', '#ffffff'], ['#ff5d8f', '#ffd166'], ['#ffb02e', '#222a38'], ['#7cff6b', '#16324a'], ['#9a6bff', '#ffe14d'], ['#ff6f3c', '#38f2ff'],
];
const STATES = {
  cruise: { speed: 80, boostPower: 0, boosting: false },
  boost: { speed: 120, boostPower: 1, boosting: true },
  stun: { speed: 40, stun: 1 },
  scrape: { speed: 70, scrape: 1 },
  draft: { speed: 95, draft: 1 },
  turnR: { speed: 80, steerX: 1 },
  turnL: { speed: 80, steerX: -1 },
  climb: { speed: 80, steerY: 1 },
  dive: { speed: 80, steerY: -1 },
  idle: { speed: 0 },
};

const base = new THREE.Vector3();
track.worldPos(180, 0, 0, base);
let crafts = [], fx = null;
function clear() { for (const c of crafts) c.dispose(); crafts = []; if (fx) { fx.dispose(); fx = null; } }

const _la = new THREE.Vector3();
function frameCam(target, cam, dist) {
  const d = dist || 1;
  const P = {
    rear: [0, 2.6, 9.5], side: [9, 0.8, 0], top: [0, 11, 3], front: [0, 1.4, -9], three: [6.2, 2.8, -7.5], close: [3.4, 1.6, 5.2],
    low: [0, -2.4, 7.5], chase: [0, 2.6, 9.5], rear3q: [4.5, 2.2, 7.5], under: [0, -7, -2],
  }[cam] || [0, 2.6, 9.5];
  camera.position.set(target.x + P[0] * d, target.y + P[1] * d, target.z + P[2] * d);
  camera.up.set(0, 1, 0);
  const look = cam === 'rear' || cam === 'chase' ? [0, 0, -28] : [0, 0, 0];
  _la.set(target.x + look[0], target.y + look[1], target.z + look[2]);
  camera.lookAt(_la);
}

H.timeNow = 0;
function frame(dt) {
  H.timeNow += dt;
  const f = H.frame;
  f.time = H.timeNow; f.dt = dt; f.camera = camera; f.playerPos.copy(base); f.quality = ctx.quality;
  uw.updateUnderwater(f); backdrop.update(f);
}

window.__dev = {
  H, crafts: () => crafts,
  async scene(o = {}) {
    clear();
    const q = o.q !== undefined ? o.q : ctx.quality;
    ctx.quality = q; uw.setQuality(q); post.setQuality(q);
    const variants = o.variants === 'all' || !o.variants ? [0, 1, 2, 3, 4, 5] : o.variants;
    const st = { ...(STATES[o.state || 'cruise'] || STATES.cruise), ...(o.st || {}) };
    const speed = o.speed !== undefined ? o.speed : st.speed;
    const spread = o.spread || 6.5;
    variants.forEach((v, i) => {
      const c = createCraft({ ...ctx, quality: q, rng: mulberry32(hashString('c' + i)) }, { variant: v, color: (o.colors || PALETTE)[v % 6][0], accent: (o.colors || PALETTE)[v % 6][1], name: 'T' + v, isPlayer: v === 0 });
      scene.add(c.object3D);
      c.object3D.position.set(base.x + (i - (variants.length - 1) / 2) * spread, base.y, base.z);
      c.object3D.rotation.y = (o.ang || 0) * Math.PI / 180;
      crafts.push(c);
    });
    fx = createCraftFX({ ...ctx, quality: q, rng: mulberry32(5) });
    H.fx = fx;
    if (o.tune) { for (const c of crafts) { c.object3D.traverse(m => { if (m.isMesh && m.material && m.material.envMap !== undefined && o.tune.envI !== undefined && m.material.name === 'DeepwakeHull') m.material.envMapIntensity = o.tune.envI; }); }
      if (o.tune.hemi !== undefined) hemi.intensity = o.tune.hemi * L.ambientIntensity; if (o.tune.sun !== undefined) sun.intensity = o.tune.sun * L.sunIntensity; }
    else { hemi.intensity = L.ambientIntensity; sun.intensity = L.sunIntensity; }
    const steps = o.steps === undefined ? 40 : o.steps, dt = 1 / 60;
    const target = new THREE.Vector3();
    const tgt = o.target || 0;
    for (let s = 0; s < steps; s++) {
      for (const c of crafts) {
        c.object3D.position.z -= speed * dt;
        c.update(dt, { speed, boosting: !!st.boosting, boostPower: st.boostPower || 0, steerX: st.steerX || 0, steerY: st.steerY || 0, scrape: st.scrape || 0, stun: st.stun || 0, draft: st.draft || 0 });
      }
      if (fx) fx.update({ time: H.timeNow + dt, dt, camera, playerS: 0, playerPos: base, playerSpeed: speed, boosting: !!st.boosting, quality: q });
      frame(dt);
    }
    target.copy(crafts[Math.min(tgt, crafts.length - 1)].object3D.position);
    if (o.cam === 'all' || (!o.cam && variants.length > 1)) {
      const mid = new THREE.Vector3((crafts[0].object3D.position.x + crafts[crafts.length - 1].object3D.position.x) / 2, target.y, target.z);
      camera.position.set(mid.x, mid.y + (o.camY !== undefined ? o.camY : 3.5), mid.z + (o.dist || 16));
      camera.up.set(0, 1, 0); camera.lookAt(mid.x, mid.y - 0.3, mid.z);
    } else frameCam(target, o.cam || 'three', o.dist || 1);
    if (o.emit) for (const e of o.emit) fx.emit(e.type, e.pos ? new THREE.Vector3(...e.pos).add(target) : target.clone().add(new THREE.Vector3(0, 0, -6)), e.opts || {});
    if (o.fxSteps) for (let s = 0; s < o.fxSteps; s++) { fx.update({ time: H.timeNow + 1 / 60, dt: 1 / 60, camera, playerS: 0, playerPos: base, playerSpeed: speed, boosting: false, quality: q }); frame(1 / 60); }
    this.render();
    return { tris: crafts.map(c => c.triangles), info: H.info() };
  },
  render() { post.setBoost(this._boost || 0); post.render(0.016, H.frame); },
  setBoostFx(v) { this._boost = v; },
};
window.__ready = true;
