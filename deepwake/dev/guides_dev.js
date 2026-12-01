// dev/guides_dev.js — throw-away harness for js/guides.js (delete before ship). URL: ?track=0|1|2 &q=0|1|2 &w= &h= &mods=env,flora,guides
// window.__g.view({s,u,v,back,up,ahead})  chase-style camera at track position s (player s)
// window.__g.free({pos:[x,y,z], look:[x,y,z], s})  free camera (s = playerS used for culling)
// window.__g.step(dt, n) advance game time; .info(); .api (guides handle)
import { boot } from './_harness.js';
const H = await boot({ mods: [] });
const { createGuides } = await import('../js/guides.js');
const { mulberry32 } = await import('../js/config.js');
const Qp = new URLSearchParams(location.search);
const guidesRange = Qp.has('range') ? +Qp.get('range') : undefined;
const wantMods = (Qp.get('m') || 'guides').split(',').filter(Boolean);
if (wantMods.includes('guides')) H.mods.guides = createGuides({ ...H.ctx, rng: mulberry32(7), guidesRange });
for (const n of wantMods) { if (n === 'guides') continue; try { const m = await import(`../js/${n}.js`); const F = { env: 'createEnvironment', flora: 'createFlora', fauna: 'createFauna' }[n]; if (F) H.mods[n] = m[F]({ ...H.ctx, rng: mulberry32(11) }); } catch (e) { console.error('mod', n, e.message); } }
const { THREE, camera, post, uw, backdrop, track, course, mods, frame: f, scene } = H;
const G = mods.guides;
let time = H.time || 0, ps = H.s, boostAmt = 0;
const _f = new (await import('../js/track.js')).TrackFrame(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
function render(dt = 0.016) {
  time += dt;
  f.time = time; f.dt = dt; f.playerS = ps; f.camera = camera; f.quality = H.frame.quality;
  track.worldPos(ps, H.u, H.v, f.playerPos);
  uw.updateUnderwater(f); backdrop.update(f);
  for (const k in mods) { if (k === 'craft' || k === 'fx') continue; try { mods[k].update && mods[k].update(f, dt); } catch (e) { console.error('update', k, e); } }
  post.setBoost(boostAmt);
  if (new URLSearchParams(location.search).get('post') === '0') H.renderer.render(scene, camera); else post.render(dt, f);
}
const api = {
  H, G, track, course,
  view({ s = ps, u = 0, v = 0, back = 9.5, up = 2.6, ahead = 28, lookU, lookV, fov } = {}) {
    ps = s; H.u = u; H.v = v;
    track.frameAt(s, _f);
    track.worldPos(s - back, u * 0.6, v * 0.6 + up, camera.position);
    track.worldPos(s + ahead, lookU ?? u, (lookV ?? v) + 0.5, _b);
    camera.up.copy(_f.up); camera.lookAt(_b);
    if (fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    render(0);
  },
  free({ pos, look, s = ps, fov } = {}) {
    ps = s; camera.position.set(...pos); camera.up.set(0, 1, 0); camera.lookAt(new THREE.Vector3(...look));
    if (fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    render(0);
  },
  // look at a track point from a given offset in the frame (right, up, back)
  lookAtTrack({ s, u = 0, v = 0, dx = 0, dy = 3, dz = 20, ps: psOverride } = {}) {
    track.frameAt(s, _f);
    track.worldPos(s, u, v, _a);
    camera.position.copy(_a).addScaledVector(_f.right, dx).addScaledVector(_f.up, dy).addScaledVector(_f.tangent, -dz);
    camera.up.copy(_f.up); camera.lookAt(_a);
    ps = psOverride ?? (s - dz);
    render(0);
  },
  step(dt = 0.016, n = 1) { for (let i = 0; i < n; i++) render(dt); },
  boost(b) { boostAmt = b; },
  overview({ h = 1100, fov = 55, density = 0.0002 } = {}) {
    const b = track.bounds, c = new THREE.Vector3(); b.getCenter(c);
    scene.fog.density = density; uw.state.uniforms.uUwDensity.value = density;
    camera.far = 4000; camera.fov = fov; camera.updateProjectionMatrix();
    camera.position.set(c.x, c.y + h, c.z + 0.001); camera.up.set(0, 0, -1); camera.lookAt(c);
    ps = 0; render(0);
  },
  time: () => time,
  info() { return H.info(); },
  quality(q) { H.setQuality(q); },
  set ps(v) { ps = v; },
};
window.__g = api;
render(0);
window.__ready = true;
