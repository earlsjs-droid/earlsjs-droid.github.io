// dev helper for the fauna module: boots the shared harness with env+fauna, replaces H.render so the camera can be
// placed freely (window.__f.view / watch) and exposes the fauna handle.
import { boot } from './_harness.js';
const Q = new URLSearchParams(location.search);
const H = await boot({ mods: Q.get('mods') ? undefined : ['env', 'fauna'] });
const THREE = H.THREE;
const fauna = H.mods.fauna;
import { TrackFrame } from '../js/track.js';
const _tf = new TrackFrame();
const track_f = (s, out) => { H.track.frameAt(s, _tf); out.right = _tf.right; out.up = _tf.up; return out; };
const free = { on: false, pos: new THREE.Vector3(), look: new THREE.Vector3() };
const _v = new THREE.Vector3(), _w = new THREE.Vector3();
function render(dt = 0) {
  H.setS(H.s, H.u, H.v);                      // chase cam + playerPos
  if (free.on) { H.camera.position.copy(free.pos); H.camera.up.set(0, 1, 0); H.camera.lookAt(free.look); }
  const f = H.frame;
  f.time = H.time; f.dt = dt; f.playerS = H.s; f.playerSpeed = H.speed; f.boosting = H.boost > 0.5;
  H.uw.updateUnderwater(f); H.backdrop.update(f);
  for (const k in H.mods) { try { H.mods[k].update && H.mods[k].update(f, dt); } catch (e) { console.error('update', k, e); } }
  H.post.setBoost(H.boost);
  if (Q.get('post') === '0') H.renderer.render(H.scene, H.camera); else H.post.render(dt, f);
}
H.render = render;
function step(dt, n = 1) { for (let i = 0; i < n; i++) { H.time += dt; H.s += H.speed * dt; render(dt); } }
H.step = step;
window.__f = {
  H, fauna,
  list: () => fauna.debugList().map((g, i) => ({ i, kind: g.kind, type: g.type, s: Math.round(g.s), n: g.count, lat: Math.round(g.lat) })),
  // look at group i from `dist` metres, direction (yaw about world up, pitch), optionally freeze the player (speed 0)
  watch(i, { dist = 12, yaw = 0.6, pitch = 0.15, t = H.time, speed = 0, dy = 0, k = -1 } = {}) {
    H.speed = speed; H.time = t;
    const g = fauna.debugList()[i];
    H.s = g.s - 40;                                   // player 40 m before the anchor (all of the group's meshes visible)
    if (k >= 0) fauna.debugInstance(i, k, t, _v); else fauna.debugCenter(i, t, _v);
    free.look.copy(_v); free.look.y += dy;
    free.pos.set(_v.x + Math.sin(yaw) * Math.cos(pitch) * dist, _v.y + Math.sin(pitch) * dist + dy, _v.z + Math.cos(yaw) * Math.cos(pitch) * dist);
    free.on = true;
    render(0);
    return { center: _v.toArray().map((x) => +x.toFixed(1)), s: H.s };
  },
  // static observer beside group i, player flies through it (scatter test). returns the player start s.
  observe(i, { side = 26, up = 3, back = 70, speed = 80, t = 4, du = 0, dv = 0 } = {}) {
    const g = fauna.debugList()[i];
    H.time = t; H.speed = speed;
    fauna.debugCenter(i, t, _v);
    track_f(g.s, _w);
    free.look.copy(_v);
    free.pos.copy(_v).addScaledVector(_w.right, side).addScaledVector(_w.up, up);
    free.on = true;
    H.s = g.s - back; H.u = du; H.v = dv;
    render(0);
    return { s: H.s, center: _v.toArray().map((x) => +x.toFixed(1)) };
  },
  // chase camera, player flying straight at the centre of group i (arrives after back/speed seconds)
  approach(i, { back = 100, speed = 80, t = 4, du = 0, dv = 0 } = {}) {
    free.on = false; H.speed = speed; H.time = t;
    const c = fauna.debugCenterSUV(i, t);
    H.s = c.s - back; H.u = c.u + du; H.v = c.v + dv;
    render(0);
    return { s: H.s, u: H.u, v: H.v };
  },
  chase(s, speed = 80) { free.on = false; H.speed = speed; H.s = s; render(0); },
  step, render,
  info: () => H.info(),
};
render(0.016);
