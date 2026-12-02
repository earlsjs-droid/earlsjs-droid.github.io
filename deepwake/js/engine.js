// engine.js — the heavy half of DEEPWAKE (three.js + every world module). Loaded lazily by main.js while the title screen is already up.
//
//   const engine = await createEngine({ canvas, settings, ui, audio, flow, qualityMode, preserve });
//   await engine.build(trackIndex, { onProgress })     // dispose the old world, build + warm the new one (attract demo race running)
//   engine.startRace({ demo, difficulty, laps, seed })  // new race simulation on the current world
//   engine.frame(dt, sim, input)                        // simulate -> camera -> visuals -> render
//   engine.stats()                                      // draw calls, triangles, GPU memory counters, quality
//
// One WebGLRenderer + one Scene + one PerspectiveCamera + one post pipeline live for the whole session; each circuit adds and removes its own
// world on top (world.js), which keeps GPU memory flat across circuit switches.
import * as THREE from 'three';
import { createPost } from './post.js';
import { buildWorld } from './world.js';
import { createCameraRig, CamPose } from './camera.js';
import { createDirector } from './director.js';
import { createEvents } from './events.js';
import { createQuality, DPR_CAP } from './quality.js';
import { clamp } from './config.js';

const MAX_PIXELS = [1.4e6, 2.5e6, 4.2e6];     // drawing-buffer budget per tier (before the dynamic render scale)

export async function createEngine({ canvas, settings, ui, audio, flow, qualityMode = 'auto', preserve = false, hooks = {} }) {
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!preserve,
  });
  renderer.setClearColor(0x02111f, 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(72, 16 / 9, 0.15, 1000);
  scene.add(camera);
  let post = null, rig = null, director = null, world = null;
  let cssW = 0, cssH = 0, curDpr = 0, lost = false, building = false;
  const blend = new CamPose();
  let frameMs = 16.7;
  const lens = { want: 0, cur: 0, applied: 0, x: 0, y: 0 };      // title-screen lens shift: slides the scene into the free part of the layout

  // ------------------------------------------------------------------------------------------------ quality
  const qm = createQuality({
    mode: qualityMode, settings,
    apply: (tier) => { if (world) world.setQuality(tier); resize(true); },
    setScale: (s) => { if (post) post.setRenderScale(s); },
  });

  // ------------------------------------------------------------------------------------------------ resize
  function resize(force) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || window.innerWidth || 960));
    const h = Math.max(1, Math.round(rect.height || window.innerHeight || 540));
    const tier = qm.tier;
    let dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP[tier]);
    if (w * h * dpr * dpr > MAX_PIXELS[tier]) dpr = Math.sqrt(MAX_PIXELS[tier] / (w * h));
    dpr = Math.max(0.5, Math.round(dpr * 100) / 100);
    if (!force && w === cssW && h === cssH && Math.abs(dpr - curDpr) < 0.005) return;
    cssW = w; cssH = h; curDpr = dpr;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (post) post.setSize(w, h, dpr);
  }
  let resizeRaf = 0;
  const onResize = () => { if (resizeRaf) return; resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; resize(false); }); };
  const onOrient = () => { resize(false); setTimeout(() => resize(false), 150); setTimeout(() => resize(false), 450); };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onOrient);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
  resize(true);

  // ------------------------------------------------------------------------------------------------ context loss
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; if (hooks.onContextLost) hooks.onContextLost(); });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; if (hooks.onContextRestored) hooks.onContextRestored(); });

  // ------------------------------------------------------------------------------------------------ events
  const evDeps = { world: () => world, ui, audio, post: () => post, get rig() { return rig; }, flow };
  const events = createEvents(evDeps);

  // the post pipeline is created with the first world's biome and re-targeted for later circuits
  const stage = {
    renderer, scene, camera,
    get post() { return post; },
    setBiome(biome, tier) {
      if (!post) post = createPost({ THREE, renderer, scene, camera, biome, quality: tier, settings });
      else { post.setBiome(biome); post.setQuality(tier); }
      post.setRenderScale(qm.scale);
      resize(true);
    },
  };

  function softCut() {
    if (post) post.flash(world && world.biome.water ? world.biome.water.near : '#9ff', 0.3, 0.3);
  }

  /** Lens shift (camera.setViewOffset): content slides left (landscape) or up (portrait) by `cur` of the viewport so the attract scene
   *  sits in the part of the title layout that the menu does not cover. Only touches the projection when the value actually changes. */
  function stepLens(dt) {
    const k = 1 - Math.exp(-3.2 * Math.min(Math.max(dt, 0), 0.1));
    lens.cur += (lens.want - lens.cur) * (dt > 0 ? k : 1);
    if (Math.abs(lens.cur - lens.want) < 0.0008) lens.cur = lens.want;
  }
  function applyLens() {
    const a = camera.aspect;
    const x = a > 1.25 ? lens.cur * 0.16 : 0, y = a <= 1.25 ? lens.cur * 0.12 : 0;
    if (Math.abs(x - lens.x) < 1e-4 && Math.abs(y - lens.y) < 1e-4 && lens.applied === (cssW + cssH * 4096)) return;
    lens.x = x; lens.y = y; lens.applied = cssW + cssH * 4096;
    if (x === 0 && y === 0) { if (camera.view) camera.clearViewOffset(); }
    else camera.setViewOffset(cssW, cssH, x * cssW, y * cssH, cssW, cssH);
  }

  // ------------------------------------------------------------------------------------------------ engine API
  const engine = {
    renderer, scene, camera, stage, events, qm,
    get post() { return post; },
    get rig() { return rig; },
    get director() { return director; },
    get world() { return world; },
    get lost() { return lost; },
    get building() { return building; },
    get frameMs() { return frameMs; },
    get quality() { return qm.tier; },
    resize,

    /** dispose the current world (if any) and build + warm the circuit `trackIndex` */
    async build(trackIndex, { onProgress, warm = true } = {}) {
      if (building) throw new Error('engine.build: already building');
      building = true;
      try {
        if (world) { const old = world; world = null; old.dispose(); }
        const w = await buildWorld({ stage, trackIndex, quality: qm.tier, settings, onProgress, onEvent: events.handle, warm });
        const camMode = rig ? rig.mode : (settings.camMode || 'chase');
        rig = createCameraRig({ camera, track: w.track, settings });
        rig.setMode(camMode);
        director = createDirector({ track: w.track, settings, seed: w.trackDef.seed });
        director.onCut = softCut;
        world = w;
        // the tier may have changed while the world was building (Settings is open on the title during the boot build): qm.apply found no world to update
        if (w.quality !== qm.tier) { w.setQuality(qm.tier); resize(true); }
        const p = w.race.racers[0];
        rig.snap(p);
        director.start('attract', w.race.racers, p);
        return w;
      } finally { building = false; }
    },

    /** new race simulation on the current world (keeps visuals); the camera snaps to the player */
    startRace(opts) {
      const race = world.startRace(opts);
      rig.snap(race.racers[0]);
      return race;
    },

    directorStart(mode, opts) { if (director && world) director.start(mode, world.race.racers, world.race.racers[0], opts); },
    directorStop() { if (director) director.stop(); },

    setPaused(on) { if (post) post.setPaused(!!on); },
    /** 0..1: slide the scene towards the free part of the title layout (0 = centred) */
    setLensShift(v) { lens.want = Math.max(0, Math.min(1, v || 0)); },

    setQualityMode(mode) {
      const t = qm.setMode(mode);
      if (world) world.setQuality(t);
      if (post) { post.setQuality(t); post.setRenderScale(1); }
      resize(true);
      return t;
    },

    /**
     * One engine frame. dt = simulated seconds (0 when paused), sim = advance the race, input = {x,y,boost,brake}.
     * Order: race + poses -> camera rig / director -> visuals -> post.render.
     */
    frame(dt, sim, input, rawMs, render = true) {
      if (!world || lost) return;
      if (rawMs > 0) frameMs += (Math.min(rawMs, 1000) - frameMs) * 0.08;
      const race = world.race, racers = race.racers, player = racers[0];
      if (sim && dt > 0) world.simulate(dt, input);
      // camera
      rig.update(dt, player);
      let wgt = 0;
      if (director.mode !== 'off') wgt = director.update(dt, racers, player, rig.pose, camera.aspect);
      stepLens(dt);
      if (!render) return;                          // fast-forward (tests): simulation + camera smoothing only
      let pose = rig.pose;
      if (wgt >= 0.999) pose = director.pose;
      else if (wgt > 0.001) { blend.blend(rig.pose, director.pose, wgt); pose = blend; }
      rig.apply(camera, pose);
      applyLens();
      const pc = world.crafts[0];
      if (pc) pc.object3D.visible = !(rig.hidesCraft && wgt < 0.5 && !world.demo);
      camera.updateMatrixWorld();
      if (dt > 0) world.visuals(dt);
      post.setBoost(!world.demo && player.boosting ? 1 : 0);
      post.render(dt, world.frame);
    },

    stats() {
      const info = renderer.info;
      return {
        fps: frameMs > 0 ? Math.round(10000 / frameMs) / 10 : 0, frameMs: Math.round(frameMs * 10) / 10,
        calls: post ? post.stats.calls : info.render.calls, triangles: post ? post.stats.triangles : info.render.triangles,
        geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs ? info.programs.length : 0,
        quality: qm.tier, renderScale: post ? post.renderScale : 1, dpr: curDpr, size: [cssW, cssH], mode: qm.mode,
      };
    },

    dispose() {
      if (world) { world.dispose(); world = null; }
      if (post) { post.dispose(); post = null; }
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onOrient);
      renderer.dispose();
    },
  };
  return engine;
}
