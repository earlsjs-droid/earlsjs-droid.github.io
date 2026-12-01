// dev/race_dev.js — throw-away harness for js/race*.js (delete before ship): runs a real race and renders the 6 craft at their
// race.writePose() transforms. URL: ?track=0|1|2 &q= &w= &h= &diff=easy|normal|hard &seed=N
// window.__rd.run(seconds, {bot:true}) simulates; window.__rd.cam('chase'|'side'|'top'|'front', index) renders.
import * as THREE from 'three';
import { boot } from './_harness.js';
import { createCraft } from '../js/craft.js';
import { createRace } from '../js/race.js';
import { mulberry32, hashString } from '../js/config.js';

const Q = new URLSearchParams(location.search);
const H = await boot({ mods: [] });
const { scene, camera, post, uw, backdrop, ctx, biome, track, course, trackDef } = H;
const Lg = biome.light;
scene.add(new THREE.HemisphereLight(Lg.skyAmbient, Lg.groundAmbient, Lg.ambientIntensity));
const sun = new THREE.DirectionalLight(Lg.sunColor, Lg.sunIntensity);
sun.position.set(-Lg.sunDir[0], -Lg.sunDir[1], -Lg.sunDir[2]).multiplyScalar(100);
scene.add(sun, sun.target);

const race = createRace({ track, course, trackDef, difficulty: Q.get('diff') || 'normal', seed: +(Q.get('seed') || 1), demo: true, onEvent: (e) => { if (e.type === 'raceEnd') console.log('raceEnd'); } });
const crafts = race.racers.map((r) => createCraft({ ...ctx, rng: mulberry32(hashString('c' + r.id)) }, { variant: r.variant, color: r.color, accent: r.accent, name: r.name, isPlayer: r.isPlayer }));
for (const c of crafts) scene.add(c.object3D);
H.craft = null;

const P = new THREE.Vector3(), Qn = new THREE.Quaternion(), tmp = new THREE.Vector3(), la = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
let clock = 0;
function poseAll(dt) {
  for (let i = 0; i < 6; i++) {
    const r = race.racers[i];
    race.writePose(r, P, Qn);
    crafts[i].object3D.position.copy(P); crafts[i].object3D.quaternion.copy(Qn);
    crafts[i].update(dt, { speed: r.speed, boosting: r.boosting, boostPower: r.boosting ? 1 : 0, steerX: r.steerX, steerY: r.steerY, scrape: r.scrape, stun: r.stun, draft: r.draft });
  }
}
function render(camMode = 'chase', idx = 0, dt = 0.016) {
  const r = race.racers[idx];
  poseAll(dt);
  clock += dt;
  const f = H.frame;
  f.time = clock; f.dt = dt; f.camera = camera; f.playerS = r.s; f.playerSpeed = r.speed; f.boosting = r.boosting; f.quality = ctx.quality;
  race.writePose(r, P, Qn);
  f.playerPos.copy(P);
  if (camMode === 'chase') {
    track.worldPos(r.s - 9.5, r.u * 0.6, r.v * 0.6 + 2.6, camera.position);
    track.worldPos(r.s + 28, r.u, r.v + 0.5, la);
    const fr = H.track.frameAt(r.s, new (H.track.frameAt(0).constructor)());
    camera.up.copy(fr.up);
  } else if (camMode === 'front') {
    tmp.set(0, 2.2, -12).applyQuaternion(Qn).add(P); camera.position.copy(tmp);
    tmp.set(0, 0, 8).applyQuaternion(Qn).add(P); la.copy(P); camera.up.copy(up);
  } else if (camMode === 'side') {
    tmp.set(11, 1.2, 4).applyQuaternion(Qn).add(P); camera.position.copy(tmp); la.copy(P); camera.up.copy(up);
  } else if (camMode === 'top') {
    camera.position.set(P.x, P.y + 60, P.z + 1); la.copy(P); camera.up.set(0, 0, -1);
  }
  camera.lookAt(la);
  uw.updateUnderwater(f); backdrop.update(f);
  post.setBoost(r.boosting ? 0.6 : 0);
  post.render(dt, f);
}
function run(seconds, opts = {}) {
  const dt = 1 / 60, n = Math.round(seconds / dt);
  if (race.state === 'grid') race.start();
  for (let i = 0; i < n; i++) { race.update(dt, null); }
  return { t: race.time, state: race.state, s: race.racers.map(r => Math.round(r.s)), pos: race.racers.map(r => r.position) };
}
window.__rd = { race, H, crafts, run, render, cam: render };
render('chase', 0, 0.016); render('chase', 0, 0.016);
window.__ready = true;
