// Shared throw-away test harness (delete before ship). Boots the REAL foundation modules (track, course, terrain,
// underwater, backdrop, post) and then any of the optional visual modules that exist, so a module owner can test
// their work inside the real look.
//
//   <script type="importmap">{"imports":{"three":"../vendor/three/three.module.min.js","three/addons/":"../vendor/three/addons/"}}</script>
//   <canvas id="c"></canvas>
//   <script type="module"> import { boot } from './_harness.js'; const h = await boot({ mods:['env'] }); </script>
//
// URL params (override boot options): ?track=0|1|2 &q=0|1|2 &s=<meters> &u= &v= &mods=env,flora,fauna,guides,craft &speed=<m/s>
//   &seed=N (re-roll all seeded layouts) &rivals=1 (5 AI craft around the player) &fov= &back= &up= (chase camera) &w=&h= (canvas size, default window) &boost=0..1 &post=0 (render without post) &t=<seconds already elapsed> &live=1 (auto run rAF)
//
// Returned handle `h`: { THREE, renderer, scene, camera, post, uw, track, course, terrain, trackDef, biome, ctx, mods:{name:handle},
//   frame, s,u,v, setS(s,u,v), step(dt, n=1), render(), info() , craft, fx }
// Also exposed as window.__h and sets window.__ready = true once the first frame is rendered.
import * as THREE from 'three';
import * as uw from '../js/underwater.js';
import { createPost } from '../js/post.js';
import { Track, TrackFrame } from '../js/track.js';
import { TRACKS } from '../js/tracks.js';
import { createTerrainField } from '../js/terrain.js';
import { generateCourse } from '../js/course.js';
import { mulberry32, hashString } from '../js/config.js';

const Q = new URLSearchParams(location.search);
const num = (k, d) => (Q.has(k) ? +Q.get(k) : d);

const FACTORY = { env: 'createEnvironment', flora: 'createFlora', fauna: 'createFauna', guides: 'createGuides' };

export async function boot(opts = {}) {
  const trackIndex = num('track', opts.trackIndex ?? 0);
  const quality = num('q', opts.quality ?? 2);
  const names = (Q.get('mods') ? Q.get('mods').split(',').filter(Boolean) : (opts.mods ?? []));
  const w = num('w', opts.w ?? innerWidth), hgt = num('h', opts.h ?? innerHeight);
  const settings = { reduceMotion: false, ...(opts.settings || {}) };

  const trackDef = Q.has('seed') ? { ...TRACKS[trackIndex], seed: +Q.get('seed') } : TRACKS[trackIndex];   // ?seed=N re-rolls every seeded layout (course, terrain, flora, fauna...)
  const biome = trackDef.biome;
  const canvas = opts.canvas || document.getElementById('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(w, hgt, false);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(72, w / hgt, 0.15, 1500);

  const track = new Track(trackDef);
  const course = generateCourse(track, trackDef.seed);
  const terrain = createTerrainField(track, biome, trackDef.seed);
  uw.initUnderwater({ THREE, scene, renderer, biome, quality });
  const backdrop = uw.createBackdrop({ THREE, scene, renderer, camera, biome, quality });
  const post = createPost({ THREE, renderer, scene, camera, biome, quality, settings });
  post.setSize(w, hgt, 1);

  const ctx = { THREE, scene, renderer, camera, track, course, trackDef, biome, terrain, quality, settings, uw };
  const mods = {};
  const H = {
    THREE, renderer, scene, camera, post, uw, track, course, terrain, trackDef, biome, ctx, mods, backdrop,
    time: num('t', 0), s: num('s', 120), u: num('u', 0), v: num('v', 0), speed: num('speed', opts.speed ?? 80),
    boost: num('boost', 0), frame: null, craft: null, fx: null, errors: [],
  };
  H.frame = { time: 0, dt: 0, camera, playerS: H.s, playerPos: new THREE.Vector3(), playerSpeed: H.speed, boosting: H.boost > 0.5, quality };

  for (const name of names) {
    try {
      const mod = await import(`../js/${name}.js`);
      if (FACTORY[name]) {
        const c = { ...ctx, rng: mulberry32((trackDef.seed ^ hashString(name)) >>> 0) };
        mods[name] = mod[FACTORY[name]](c);
      } else if (name === 'craft') {
        const c = { ...ctx, rng: mulberry32((trackDef.seed ^ hashString('craft')) >>> 0) };
        H.craft = mod.createCraft(c, { variant: num('variant', 0), color: Q.get('color') ? '#' + Q.get('color') : '#38f2ff', accent: '#ffffff', name: 'YOU', isPlayer: true });
        scene.add(H.craft.object3D);
        H.fx = mod.createCraftFX(c);
        mods.craft = H.craft; mods.fx = H.fx;
        if (Q.get('rivals') === '1') {   // 5 AI colours (same as race_ai.js) at fixed offsets around the player: ds (m ahead), u, v
          const RIV = [['#ff3df0', '#ffd0fb', 1, 17, -5.5, 1.2], ['#ffb020', '#fff0c2', 2, 34, 4.5, -1.5], ['#9dff3a', '#efffc9', 3, 9, 6.5, 2.0], ['#9b6bff', '#e0d3ff', 4, 52, -3, 2.5], ['#ff6a55', '#ffd5ce', 5, -5, -7, -1.2]];
          H.rivals = RIV.map((r) => ({ ds: r[3], u: r[4], v: r[5], craft: mod.createCraft({ ...c, rng: mulberry32(7 + r[2]) }, { variant: r[2], color: r[0], accent: r[1], name: 'R' + r[2], isPlayer: false }) }));
        }
      }
    } catch (e) { H.errors.push(name + ': ' + (e && e.stack || e)); console.error('[harness] failed to load module', name, e); }
  }

  const _f = new TrackFrame(), _p = new THREE.Vector3(), _t = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
  function place() {
    track.frameAt(H.s, _f);
    track.worldPos(H.s, H.u, H.v, H.frame.playerPos);
    // chase camera
    track.worldPos(H.s - num('back', 9.5), H.u * 0.6, H.v * 0.6 + num('up', 2.6), camera.position);
    track.worldPos(H.s + 28, H.u, H.v + 0.5, _t);
    camera.up.copy(_f.up);
    camera.lookAt(_t);
    const fk = num('fov', 72) + (4 * Math.min(1, H.speed / 122) + 14 * H.boost);   // approximate the real camera.js FOV kick
    if (Math.abs(camera.fov - fk) > 1e-3) { camera.fov = fk; camera.updateProjectionMatrix(); }
    if (H.craft) {
      _m.makeBasis(_f.right, _f.up, _p.copy(_f.tangent).negate());   // craft faces -Z locally = forward
      H.craft.object3D.quaternion.setFromRotationMatrix(_m);
      H.craft.object3D.position.copy(H.frame.playerPos);
    }
    if (H.rivals) for (const r of H.rivals) {
      const o = r.craft.object3D;
      track.frameAt(H.s + r.ds, _f);
      track.worldPos(H.s + r.ds, H.u + r.u, H.v + r.v, o.position);
      _m.makeBasis(_f.right, _f.up, _p.copy(_f.tangent).negate());
      o.quaternion.setFromRotationMatrix(_m);
    }
  }
  H.setS = (s, u = H.u, v = H.v) => { H.s = s; H.u = u; H.v = v; place(); };
  H.render = (dt = 0) => {
    place();
    const f = H.frame;
    f.time = H.time; f.dt = dt; f.playerS = H.s; f.playerSpeed = H.speed; f.boosting = H.boost > 0.5; f.quality = quality;
    uw.updateUnderwater(f); backdrop.update(f);
    for (const k in mods) { try { mods[k].update && mods[k].update(f, dt); } catch (e) { if (!H.errors.includes(k)) { H.errors.push(k + ' update: ' + (e && e.stack || e)); console.error('[harness] update error', k, e); } } }
    if (H.craft) H.craft.update(dt, { speed: H.speed, boosting: H.boost > 0.5, boostPower: H.boost, steerX: 0, steerY: 0, scrape: 0, stun: 0, draft: 0 });
    if (H.rivals) for (const r of H.rivals) r.craft.update(dt, { speed: H.speed, boosting: H.boost > 0.5, boostPower: H.boost, steerX: 0, steerY: 0, scrape: 0, stun: 0, draft: 0 });
    if (H.fx) H.fx.update(f);
    post.setBoost(H.boost);
    if (Q.get('post') === '0') renderer.render(scene, camera); else post.render(dt, f);
  };
  // advance simulated time with the player flying forward along the corridor centre at H.speed
  H.step = (dt, n = 1) => { for (let i = 0; i < n; i++) { H.time += dt; H.s += H.speed * dt; H.render(dt); } };
  H.info = () => ({ calls: post.stats ? post.stats.calls : renderer.info.render.calls, tris: post.stats ? post.stats.triangles : renderer.info.render.triangles, geoms: renderer.info.memory.geometries, tex: renderer.info.memory.textures, programs: renderer.info.programs ? renderer.info.programs.length : 0, errors: H.errors });
  H.setQuality = (q) => { uw.setQuality(q); post.setQuality(q); for (const k in mods) mods[k].setQuality && mods[k].setQuality(q); H.frame.quality = q; };

  H.render(0); H.render(0.016);
  window.__h = H;
  window.__ready = true;
  if (Q.get('live') === '1') {
    let last = performance.now();
    const loop = (now) => { const dt = Math.min(0.1, (now - last) / 1000); last = now; H.step(dt); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  return H;
}
