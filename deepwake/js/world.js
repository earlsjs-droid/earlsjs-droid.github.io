// world.js — builds and disposes the complete 3D world of ONE circuit (track, course, terrain, underwater look, env, flora, fauna,
// guides, six crafts + FX, race simulation) on top of the engine's persistent renderer / scene / camera / post pipeline.
//
//   const world = await buildWorld({ stage, trackIndex, quality, settings, onProgress, onEvent });
//   world.startRace({ demo, difficulty, laps, seed })      // (re)creates the race simulation, keeps all visuals
//   world.simulate(dt, input)                               // race.update + craft poses + craft.update
//   world.visuals(dt)                                       // underwater / env / flora / fauna / guides / backdrop / fx updates
//   world.dispose()
//
// Call order per frame (engine.js): simulate -> camera rig -> visuals -> post.render.
import * as THREE from 'three';
import * as uw from './underwater.js';
import { Track, TrackFrame } from './track.js';
import { TRACKS } from './tracks.js';
import { createTerrainField } from './terrain.js';
import { generateCourse } from './course.js';
import { createRace } from './race.js';
import { createEnvironment } from './env.js';
import { createFlora } from './flora.js';
import { createFauna } from './fauna.js';
import { createGuides } from './guides.js';
import { createCraft, createCraftFX } from './craft.js';
import { setHazards } from './camera.js';
import { mulberry32, hashString, clamp, GAME } from './config.js';

/** Resolve after the browser had a chance to paint (rAF + timeout fallback for hidden tabs). */
export function yieldFrame() {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(fin, 0));
    setTimeout(fin, 80);
  });
}

function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry && o.geometry.dispose) o.geometry.dispose();
    const m = o.material;
    if (m) for (const mm of Array.isArray(m) ? m : [m]) {
      for (const k in mm) { const v = mm[k]; if (v && v.isTexture) v.dispose(); }
      mm.dispose && mm.dispose();
    }
    if (o.dispose && (o.isLight)) o.dispose();
    if (o.isInstancedMesh && o.dispose) o.dispose();
  });
}

/** Free everything a failed build already put into the scene (modules in creation order in `made`), so no half-built circuit lingers. */
function abortBuild(scene, camera, made) {
  for (let i = made.length - 1; i >= 0; i--) { try { made[i].dispose && made[i].dispose(); } catch (e) { /* best effort */ } }
  for (let i = scene.children.length - 1; i >= 0; i--) { const o = scene.children[i]; if (o === camera || o.isCamera) continue; scene.remove(o); try { disposeObject(o); } catch (e) { /* best effort */ } }
}

export async function buildWorld(opts) {
  const made = [];
  try { return await buildWorldInner(opts, made); }
  catch (e) { abortBuild(opts.stage.scene, opts.stage.camera, made); throw e; }
}

async function buildWorldInner({ stage, trackIndex, quality = 2, settings, onProgress, onEvent, warm = true }, made) {
  const { renderer, scene, camera } = stage;
  const trackDef = TRACKS[trackIndex];
  if (!trackDef) throw new Error('buildWorld: bad track index ' + trackIndex);
  const biome = trackDef.biome;
  const step = async (text, p) => { if (onProgress) { try { onProgress(text, p); } catch (e) { console.error(e); } } await yieldFrame(); };

  await step('Charting the circuit', 0.02);
  const track = new Track(trackDef);
  const course = generateCourse(track, trackDef.seed);
  await step('Charting the circuit', 0.10);
  const terrain = createTerrainField(track, biome, trackDef.seed);
  setHazards(course, track.length);                 // the camera rigs keep out of obstacle spheres

  await step('Flooding the course', 0.16);
  uw.initUnderwater({ THREE, scene, renderer, biome, quality });
  const base = { THREE, scene, renderer, camera, track, course, trackDef, biome, terrain, quality, settings, uw };
  const mk = (name) => Object.assign({}, base, { rng: mulberry32((trackDef.seed ^ hashString(name)) >>> 0) });
  const backdrop = uw.createBackdrop(mk('backdrop')); made.push(backdrop);
  stage.setBiome(biome, quality);

  await step('Growing the seabed', 0.24);
  const env = createEnvironment(mk('env')); made.push(env);
  await step('Planting the reef', 0.36);
  const flora = createFlora(mk('flora')); made.push(flora);
  await step('Releasing the wildlife', 0.48);
  const fauna = createFauna(mk('fauna')); made.push(fauna);
  await step('Setting the rings', 0.58);
  const guides = createGuides(mk('guides')); made.push(guides);

  await step('Fuelling the racers', 0.66);
  const crafts = [];
  const fx = createCraftFX(mk('fx')); made.push(fx);
  const cctx = mk('craft');

  // ---------------------------------------------------------------------------------------------------------------
  // the world object
  // ---------------------------------------------------------------------------------------------------------------
  const _pos = new THREE.Vector3(), _quat = new THREE.Quaternion(), _fr = new TrackFrame();
  const cs = { speed: 0, boosting: false, boostPower: 0, steerX: 0, steerY: 0, scrape: 0, stun: 0, draft: 0 };
  const frame = { time: 0, dt: 0, camera, playerS: 0, playerPos: new THREE.Vector3(), playerSpeed: 0, boosting: false, quality };
  const mm = { pts: null, bounds: null, dots: [] };
  { const p2 = track.points2D(256); mm.pts = p2.pts; mm.bounds = p2; }
  let depthMax = 1; for (let i = 1; i < track.P.length; i += 3 * 30) depthMax = Math.max(depthMax, -track.P[i]);
  const modUpdates = [
    ['env', (f) => env.update(f)], ['flora', (f) => flora.update(f)], ['fauna', (f) => fauna.update(f)], ['guides', (f) => guides.update(f)],
  ];
  const reported = new Set();
  const report = (name, e) => { if (!reported.has(name)) { reported.add(name); console.error('[deepwake] ' + name + ' failed (further errors suppressed):', e); } };

  const world = {
    trackIndex, trackDef, biome, track, course, terrain, ctx: base, mk,
    race: null, demo: true, crafts, fx, env, flora, fauna, guides, backdrop, frame, minimap: mm,
    clock: 0, quality, depthMax, playerPos: frame.playerPos, disposed: false,
    onEvent,

    /** Create (or replace) the race simulation. Visuals are kept; crafts/guides are reset. */
    startRace({ demo = false, difficulty = 'normal', laps = GAME.laps, seed, playerSlot = 4 } = {}) {
      const s = seed !== undefined ? seed : ((Math.random() * 0x7fffffff) | 0) || 1;
      const race = createRace({ track, course, trackDef, difficulty, laps, seed: s, playerSlot, demo, onEvent: (e) => { if (world.onEvent) world.onEvent(e); } });
      world.race = race; world.demo = demo; world.seed = s;
      if (fauna.setDisturbers) fauna.setDisturbers(race.racers);
      if (!crafts.length) {
        for (const r of race.racers) {
          crafts.push(createCraft(cctx, { variant: r.variant, color: r.color, accent: r.accent, name: r.name, isPlayer: r.isPlayer }));
        }
      }
      world.resetVisuals();
      world.syncPoses(0.016, true);
      if (demo) race.start();                         // attract mode: the AI field races (and loops) by itself behind the title
      return race;
    },

    resetVisuals() {
      for (const c of crafts) { try { c.reset && c.reset(); } catch (e) { report('craft.reset', e); } }
      try { guides.resetLap(); } catch (e) { report('guides.reset', e); }
    },

    /** write the racers' poses into the craft meshes and run craft.update */
    syncPoses(dt, snapshot = false) {
      const race = world.race; if (!race) return;
      const racers = race.racers;
      for (let i = 0; i < racers.length; i++) {
        const r = racers[i], c = crafts[i];
        if (!c) continue;
        race.writePose(r, _pos, _quat);
        c.object3D.position.copy(_pos); c.object3D.quaternion.copy(_quat);
        cs.speed = r.speed; cs.boosting = r.boosting; cs.boostPower = r.boosting ? 1 : 0;
        cs.steerX = r.steerX; cs.steerY = r.steerY; cs.scrape = r.scrape; cs.stun = r.stun; cs.draft = r.draft;
        c.update(dt, cs);
        if (i === 0) frame.playerPos.copy(_pos);
      }
    },

    simulate(dt, input) {
      const race = world.race; if (!race) return;
      race.update(dt, input);
      world.syncPoses(dt);
    },

    /** underwater + environment + guides + fx updates (the camera must already be positioned) */
    visuals(dt) {
      const race = world.race; if (!race) return;
      const p = race.racers[0], f = frame;
      world.clock += dt;
      f.time = world.clock; f.dt = dt; f.playerS = p.s; f.playerSpeed = p.speed; f.boosting = p.boosting; f.quality = world.quality;
      uw.updateUnderwater(f);
      for (let i = 0; i < modUpdates.length; i++) { try { modUpdates[i][1](f); } catch (e) { report(modUpdates[i][0], e); } }
      try { backdrop.update(f); } catch (e) { report('backdrop', e); }
      try { fx.update(f); } catch (e) { report('fx', e); }
    },

    /** minimap payload for ui.updateHUD (stable pts/bounds references, dots refreshed in place) */
    minimapData() { world.race.snapshotMinimap(mm.dots); return mm; },

    playerDir(out) { const p = world.race.racers[0]; track.frameAt(p.s, _fr); return out.copy(_fr.tangent); },

    setQuality(q) {
      world.quality = q; base.quality = q; frame.quality = q;
      const mods = [['uw', uw], ['env', env], ['flora', flora], ['fauna', fauna], ['guides', guides], ['fx', fx]];
      for (const [n, m] of mods) { try { m.setQuality(q); } catch (e) { report(n + '.setQuality', e); } }
      for (const c of crafts) { try { c.setQuality(q); } catch (e) { report('craft.setQuality', e); } }
      if (stage.post) { try { stage.post.setQuality(q); } catch (e) { report('post.setQuality', e); } }
    },

    dispose() {
      if (world.disposed) return;
      world.disposed = true;
      world.onEvent = null;
      const kill = (n, m) => { try { m && m.dispose && m.dispose(); } catch (e) { console.warn('[deepwake] dispose ' + n + ':', e); } };
      for (const c of crafts) kill('craft', c);
      crafts.length = 0;
      kill('fx', fx); kill('guides', guides); kill('fauna', fauna); kill('flora', flora); kill('env', env); kill('backdrop', backdrop);
      // safety net: anything a module left in the scene is freed here
      for (let i = scene.children.length - 1; i >= 0; i--) { const o = scene.children[i]; if (o === camera || o.isCamera) continue; scene.remove(o); disposeObject(o); }
      world.race = null;
    },
  };

  // ---- the first race is the attract-mode demo (also creates the craft meshes) -------------------------------------------------
  made.length = 0; made.push(world);                 // from here world.dispose() frees the crafts + every module and sweeps the scene
  world.startRace({ demo: true, difficulty: 'normal', seed: trackDef.seed });
  world.setQuality(quality);

  // ---- warm-up: compile shaders / build chunks along the lap so nothing hitches during the race ----------------------------------
  if (warm) {
    await step('Warming up the engines', 0.74);
    try { flora.warmup && flora.warmup(renderer, camera); } catch (e) { report('flora.warmup', e); }
    try { fauna.prewarm && fauna.prewarm(); } catch (e) { report('fauna.prewarm', e); }
    const L = track.length, stops = [-22, L * 0.34, L * 0.67, -22];
    for (let k = 0; k < stops.length; k++) {
      const s = stops[k];
      track.worldPos(s - 9, 0, 2.4, camera.position);
      track.worldPos(s + 30, 0, 0, _pos);
      track.frameAt(s, _fr); camera.up.copy(_fr.up); camera.lookAt(_pos);
      camera.updateMatrixWorld();
      try { env.prewarm && env.prewarm(s, 90); } catch (e) { report('env.prewarm', e); }
      try { flora.prewarm && flora.prewarm(s); } catch (e) { report('flora.prewarm', e); }
      // pretend the player is here for one frame
      const p = world.race.racers[0], keepS = p.s;
      p.s = s;
      world.visuals(0.016);
      p.s = keepS;
      // post.js renders into a linear HalfFloat target: compile against such a target (not the canvas), or three builds the wrong sRGB variants
      let rt = null;
      try {
        rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
        const prevRT = renderer.getRenderTarget();
        renderer.setRenderTarget(rt);
        try { renderer.compile(scene, camera); } finally { renderer.setRenderTarget(prevRT); }
      } catch (e) { /* ignore */ }
      if (rt) rt.dispose();
      try { stage.post.render(0.016, frame); } catch (e) { report('warm render', e); }
      await step('Warming up the engines', 0.74 + 0.24 * ((k + 1) / stops.length));
    }
  }
  await step('Ready', 1);
  return world;
}
