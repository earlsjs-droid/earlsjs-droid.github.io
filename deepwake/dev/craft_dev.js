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

// ---------------------------------------------------------------------------------------------------------------
// ?turntable=1  — interactive turntable: all 6 variants side by side (row), single-craft orbit close-up, or the game's chase view.
//   keys: 1-6 focus variant · R row · O orbit close-up · H chase · Space boost · S stun · X scrape · D draft · C cruise · F emit FX burst · Q cycle quality
//   URL: &mode=row|orbit|chase &variant=0..5 &state=cruise|boost|... &speed=80 &live=0 (paused, step via __dev.tt.step)
// ---------------------------------------------------------------------------------------------------------------
const QS = new URLSearchParams(location.search);
const tt = window.__tt = {
  crafts: [], fx: null, mode: QS.get('mode') || 'row', focus: +(QS.get('variant') || 0), state: QS.get('state') || 'cruise',
  speed: QS.has('speed') ? +QS.get('speed') : 80, ang: 0.6, time: 0, z: 0, q: ctx.quality, steerPhase: 0,
  build() {
    clear();
    this.crafts = [0, 1, 2, 3, 4, 5].map(v => {
      const c = createCraft({ ...ctx, quality: this.q, rng: mulberry32(hashString('tt' + v)) }, { variant: v, color: PALETTE[v][0], accent: PALETTE[v][1], name: 'T' + v, isPlayer: v === 0 });
      scene.add(c.object3D); return c;
    });
    this.fx = createCraftFX({ ...ctx, quality: this.q, rng: mulberry32(9) });
    H.fx = this.fx; crafts = this.crafts; fx = this.fx;
    this.z = base.z; this.layout();
  },
  layout() { this.crafts.forEach((c, i) => c.object3D.position.set(base.x + (i - 2.5) * 6.4, base.y, this.z)); },
  step(dt, draw = true) {
    this.time += dt; this.z -= this.speed * dt; this.ang += dt * 0.55;
    const st = STATES[this.state] || STATES.cruise;
    this.steerPhase += dt;
    this.crafts.forEach((c, i) => {
      c.object3D.position.set(base.x + (i - 2.5) * 6.4, base.y + Math.sin(this.time * 0.9 + i) * 0.15, this.z);
      const sx = (st.steerX || 0) + (this.state === 'cruise' ? Math.sin(this.steerPhase * 1.1 + i * 0.9) * 0.6 : 0);
      c.object3D.rotation.set(0, 0, -sx * 0.35 * 0.5);
      c.update(dt, { speed: this.speed, boosting: !!st.boosting, boostPower: st.boostPower || 0, steerX: sx, steerY: st.steerY || 0, scrape: st.scrape || 0, stun: st.stun || 0, draft: st.draft || 0 });
    });
    const f = H.frame; f.time += dt; f.dt = dt; f.playerPos.set(base.x, base.y, this.z); f.camera = camera; f.quality = this.q;
    this.fx.update(f);
    uw.updateUnderwater(f); backdrop.update(f);
    // camera
    const fo = this.crafts[this.focus].object3D.position;
    if (this.mode === 'row') {
      const R = 21, a = Math.sin(this.ang * 0.35) * 0.9;     // swing around the rear of the row
      camera.position.set(base.x + Math.sin(a) * R, fo.y + 4 + Math.sin(this.ang * 0.2), this.z + Math.cos(a) * R);
      camera.up.set(0, 1, 0); camera.lookAt(base.x, fo.y, this.z - 3);
    } else if (this.mode === 'orbit') {
      const R = 8.5; camera.position.set(fo.x + Math.sin(this.ang) * R, fo.y + 2.2 + Math.sin(this.ang * 0.5) * 1.6, fo.z + Math.cos(this.ang) * R);
      camera.up.set(0, 1, 0); camera.lookAt(fo.x, fo.y, fo.z);
    } else {   // chase: like the game's camera
      camera.position.set(fo.x, fo.y + 2.6, fo.z + 9.5); camera.up.set(0, 1, 0); camera.lookAt(fo.x, fo.y + 0.5, fo.z - 28);
    }
    if (draw) { post.setBoost(st.boostPower || 0); post.render(dt, f); }
  },
  sim(n, dt = 1 / 60) { for (let i = 0; i < n; i++) this.step(dt, i === n - 1); },
};
window.__dev.tt = tt;
if (QS.get('turntable') === '1') {
  tt.build(); tt.step(1 / 60);
  const hud = document.createElement('div');
  hud.style.cssText = 'position:fixed;left:8px;top:8px;font:12px/1.4 monospace;color:#fff;background:#0007;padding:6px 8px;border-radius:6px;pointer-events:none';
  document.body.appendChild(hud);
  const names = ['Manta', 'Dart', 'Hammer', 'Shell', 'Twin', 'Ray'];
  const keys = { r: () => tt.mode = 'row', o: () => tt.mode = 'orbit', h: () => tt.mode = 'chase', ' ': () => tt.state = tt.state === 'boost' ? 'cruise' : 'boost', s: () => tt.state = 'stun', x: () => tt.state = 'scrape', d: () => tt.state = 'draft', c: () => tt.state = 'cruise',
    f: () => { const p = tt.crafts[tt.focus].object3D.position; tt.fx.emit('ringBurst', new THREE.Vector3(p.x, p.y, p.z - 9), { color: '#ffd166', dir: new THREE.Vector3(0, 0, -1) }); tt.fx.emit('sparks', new THREE.Vector3(p.x + 1.5, p.y, p.z + 1), { dir: new THREE.Vector3(0, 0, 1) }); },
    q: () => { tt.q = (tt.q + 1) % 3; uw.setQuality(tt.q); post.setQuality(tt.q); tt.crafts.forEach(c => c.setQuality(tt.q)); tt.fx.setQuality(tt.q); } };
  addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (k >= '1' && k <= '6') tt.focus = +k - 1; else if (keys[k]) { keys[k](); e.preventDefault(); } });
  if (QS.get('live') !== '0') {
    let last = performance.now();
    const loop = now => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now; tt.step(dt);
      hud.textContent = `${names[tt.focus]} [1-6]  mode ${tt.mode} [R/O/H]  state ${tt.state} [C/Space/S/X/D]  q${tt.q} [Q]  [F] fx  calls ${H.info().calls} tris ${H.info().tris}`;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
}
window.__ready = true;
