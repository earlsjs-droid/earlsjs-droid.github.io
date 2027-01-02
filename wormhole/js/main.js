import * as THREE from 'three';
import { CAM, TIERS, PLACES, WH } from './config.js';
import * as track from './track.js';
import { createAssets } from './assets.js';
import { createPipeline } from './pipeline.js';
import { createPlace } from './places.js';
import { createShip } from './ship.js';
import { createWormhole } from './wormhole.js';
import { eyeShift, lFromDistance } from './wormhole_math.js';
import { createEye } from './eye.js';
import { createFlight } from './flight.js';
import { mouthInView } from './throat.js';
import { createUI } from './ui.js';
import { createAudio } from './audio.js';
import { createMusic } from './music.js';
import { createHaptics } from './haptics.js';
import { createWarp } from './warp.js';

const P = new URLSearchParams(location.search), MANUAL = P.has('manual');
const phone = matchMedia('(pointer: coarse)').matches;
const tier = TIERS[P.has('q') ? Math.min(2, Math.max(0, +P.get('q') || 0)) : phone ? 1 : 2];
const canvas = document.getElementById('view');
const haptics = createHaptics({ phone });
const audio = createAudio(), music = createMusic(), ui = createUI({ canvas, phone, audio, haptics }); music.attach(audio);
const wh = window.__wh = { isReady: false, tier, MANUAL, haptics };

// Lets the page paint before the next long stretch of work; a timer, because frames stand still in a hidden tab.
const breathe = (part) => { ui.progress(part); return new Promise((go) => setTimeout(go, 30)); };

async function boot() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: MANUAL });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.info.autoReset = false;
  const assets = createAssets(renderer, (d, n) => ui.progress(0.86 * d / n));
  const ctx = { renderer, tier, assets };
  const pipeline = createPipeline(ctx);
  const camera = new THREE.PerspectiveCamera(CAM.fov, 1, CAM.near, CAM.far); camera.rotation.order = 'YXZ';
  const only = P.get('only'), ids = track.ORDER;                                     // ?only=A builds one place, for quick looks without the lens
  const [ship, ...made] = await Promise.all([createShip(ctx), ...ids.filter((id) => !only || id === only).map((id) => createPlace(id, ctx))]);
  const places = Object.fromEntries(made.map((p) => [p.id, p])), wormhole = only ? null : createWormhole(ctx), eye = createEye();

  // Each mouth shows the next place from a picture taken at that place's own mouth. Taken twice: the second time the
  // places have the soft light that the first set of pictures gave them.
  const env = {}, pmrem = new THREE.PMREMGenerator(renderer);
  if (wormhole) {
    await breathe(0.92); const small = wormhole.capture(renderer, places);
    for (const id of ids) { env[id] = pmrem.fromCubemap(small[id]).texture; places[id].scene.environment = env[id]; places[id].scene.environmentIntensity = 0.35; }
    pmrem.dispose(); await breathe(0.97); wormhole.capture(renderer, places, true);
  }

  const flight = createFlight({ places }), warp = createWarp(); ui.connect(flight);
  let scale = +P.get('scale') || 1, time = 0, showShip = true, gloom = 0;
  const fwd = new THREE.Vector3(), L = { sunDir: new THREE.Vector3(), sunColor: new THREE.Color(), sunVisible: 1, env: null, envIntensity: 1, place: 'A', enclosed: 0, lamp: { color: new THREE.Color(), dir: new THREE.Vector3() } };
  const fx = { exposure: 1, balance: [1, 1, 1], rush: 0, flash: 0, fade: 0, sunGlare: 1 };

  function resize() {
    const w = innerWidth, h = innerHeight, dpr = Math.min(devicePixelRatio || 1, tier.dpr);
    renderer.setPixelRatio(1); renderer.setSize(Math.round(w * dpr), Math.round(h * dpr), false);
    pipeline.setSize(w * dpr * scale, h * dpr * scale); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize); resize();

  const shift = new THREE.Vector3(), HEADLIGHT = 30000, nod = new THREE.Quaternion(), RIGHT = new THREE.Vector3(1, 0, 0), LIFT = 0.03; let lift = LIFT;
  function apply() {
    const s = flight.state, c = s.camera;
    camera.position.set(...c.pos); camera.quaternion.set(...c.quat);
    const fov = warp.widen(camera.aspect < 1 ? Math.min(86, c.fov * (1 + (1 - camera.aspect) * 0.62)) : c.fov, c.l);
    if (Math.abs(fov - camera.fov) > 1e-3) { camera.fov = fov; camera.updateProjectionMatrix(); }
    shift.set(...eyeShift(c.l, c.pos.map((v, i) => v - track.MOUTHS[c.place][c.mouth][i]))); camera.position.add(shift); camera.updateMatrixWorld();
    ship.group.position.set(...s.ship.pos).add(shift); ship.group.quaternion.set(...s.ship.quat); ship.group.updateMatrixWorld();
  }
  function draw(dt) {
    renderer.info.reset();
    const s = flight.state, place = places[s.camera.place] ?? made[0];
    camera.getWorldDirection(fwd); place.update(dt, time, camera, fwd);
    // The ship keeps the camera's frame; its light fades out and back in as it passes through the throat.
    const t = s.transit ?? 0, p = ship.group.position;
    L.place = place.id; L.sunDir.copy(place.sunDir); L.sunColor.copy(place.sunColor); L.env = env[place.id] ?? null;
    L.enclosed = place.enclosed(p); place.lampLight(p, L.lamp); L.sunVisible = place.sunVisible(p) * (1 - t); L.envIntensity = 1 - 0.9 * L.enclosed;
    L.planetDir = place.sky.planetDir; L.planetColor = place.sky.planetColor; L.planetIntensity = place.sky.planetIntensity;
    ship.setLighting(L); ship.update(dt, s.ship, time);
    const h = place.head, lamp = ship.headlight; h.position.copy(lamp.pos).addScaledVector(lamp.dir, 2); h.target.position.copy(lamp.pos).addScaledVector(lamp.dir, 60); h.intensity = HEADLIGHT * (s.ship.lights ?? 0);
    const seen = eye.step(dt, { def: place.def, enclosed: place.enclosed(camera.position), sunLevel: place.sunLevel, progress: place.progress, state: s });
    fx.exposure = seen.exposure * (s.exposure ?? 1); fx.balance = seen.balance; fx.rush = s.rush ?? 0; fx.flash = s.flash ?? 0;
    fx.sunGlare = place.sunLevel * (wormhole ? wormhole.sunSeen(s.camera, place.sunDir) : 1);
    fx.sunOut = place.sunLevel > 0.001 ? place.sunVisible(camera.position) / place.sunLevel : 0;                      // can the camera itself see the sun
    warp.look(fx, s, camera);                                       // where the bubble is on the frame, and what the glass makes of it
    const inThroat = wormhole && s.camera.l <= WH.a;                // the lens covers the whole picture there and reads none of the scene
    pipeline.render({ scene: inThroat ? null : place.scene, shipScene: showShip ? ship.scene : null, camera, wormhole, view: { place: place.id, mouth: s.camera.mouth, l: s.camera.l, n: s.camera.n, t: time }, sunDir: place.sunDir, sunColor: place.sunColor, time, fx });
  }
  // The headlights come on when it has been dark round the ship for a good second, in the tunnel at once, and go off in daylight.
  function headlights(dt, place) {
    const p = ship.group.position, inside = place.enclosed(p) > 0.5, dark = inside || place.sunVisible(p) < 0.25;
    gloom = inside ? 1 : THREE.MathUtils.clamp(gloom + (dark ? dt / 1.6 : -dt / 2.2), 0, 1);
    const s = flight.state.ship; s.lights += ((gloom > 0.7 ? 1 : 0) - s.lights) * (1 - Math.exp(-dt / 0.3));
  }
  // Over the title the camera looks a little lower, which lifts the ship and its engines clear of the button.
  function raise(dt, c) {
    lift += ((ui.titled ? LIFT : 0) - lift) * (1 - Math.exp(-dt / 0.35)); if (lift < 1e-4) { lift = 0; return; }
    c.quat = camera.quaternion.set(...c.quat).multiply(nod.setFromAxisAngle(RIGHT, -lift)).toArray();
  }
  function step(dt, input) {
    time += dt; const s = flight.step(dt, input ?? {}); raise(dt, s.camera); apply(); headlights(dt, places[s.camera.place] ?? made[0]);
    for (const e of s.events) if (e.type === 'gate') places[e.place]?.gates.passed?.(e.index);
    places[s.shipPlace]?.gates.calling?.(s.gate, input?.calm);                          // the gate the guide points to is the one that calls
  }

  // What the sound system needs to know of the flight. While the camera is still on the other side of a throat, the light stays as it was.
  const heard = {};
  function listen(dt) {
    const s = flight.state, g = s.ship, id = s.shipPlace, place = places[id], p = ship.group.position, next = track.GATES[id][s.gate];
    if (place && id === s.camera.place) { heard.progress = place.progress; heard.enclosed = place.enclosed(p); heard.sunLevel = id === 'B' ? place.sunVisible(p) : place.sunLevel; }
    for (const k of ['throttle', 'boost', 'brake', 'yaw', 'pitch', 'roll', 'heat', 'tuck', 'lights']) heard[k] = g[k];
    const ear = warp.hearing(s);                                    // slow motion: metres of flight a real second, and real seconds to the crossing
    audio.update(dt, Object.assign(heard, { place: id, speed: s.speed * ear.rate, away: ear.away, slow: warp.scale, transit: s.transit, distance: s.distance, gate: s.gate, gateDistance: next ? Math.hypot(...next.pos.map((v, i) => v - g.pos[i])) : null, auto: s.auto, events: s.events, music: music.level })); music.update(dt, heard);
  }

  // One frame of real time. Near a throat the flight and the picture are given less of it (warp.js); the lettering and the sound keep real time.
  function frame(run, input) {
    const film = run * warp.pace(run, flight.state, input.calm);
    step(film, input); draw(film); ui.update(Object.assign(flight.state, { sunLevel: places[flight.state.camera.place].sunLevel, enclosed: heard.enclosed }), run, camera.fov); listen(run);
  }

  // Debug hook used by the tests. setPose puts the camera (and optionally the ship) anywhere in a place.
  Object.assign(wh, {
    THREE, renderer, camera, places, ship, wormhole, flight, pipeline, fx, WH, PLACES, track, eye, ui, audio, music, heard, warp,
    step(n = 1, dt = 1 / 60, input) { for (let i = 0; i < n; i++) step(dt, input); },
    draw: (dt = 0) => draw(dt), frame: (dt = 1 / 60, input = { auto: true }) => frame(dt, input),
    setPose({ place = 'A', pos = [0, 0, 600], look = [0, 0, 0], up = [0, 1, 0], fov = CAM.fov, ship: sh = null, shipLook, state }) {
      const s = flight.state, c = s.camera, m = new THREE.Matrix4(), q = new THREE.Quaternion(), ahead = new THREE.Vector3(...look).sub(fwd.set(...pos)).normalize().toArray(), mouth = mouthInView({ place, x: pos }, ahead), rel = pos.map((v, i) => v - track.MOUTHS[place][mouth][i]), d = Math.hypot(...rel);
      m.lookAt(new THREE.Vector3(...pos), new THREE.Vector3(...look), new THREE.Vector3(...up)); q.setFromRotationMatrix(m);
      c.place = s.place = place; c.pos = [...pos]; c.quat = q.toArray(); c.fov = fov; c.mouth = mouth; c.n = rel.map((v) => v / d); c.l = lFromDistance(d); s.transit = 0;
      if (state) Object.assign(s.ship, state);
      showShip = !!sh; if (sh) { s.ship.pos = [...sh]; if (shipLook) { m.lookAt(new THREE.Vector3(...sh), new THREE.Vector3(...shipLook), new THREE.Vector3(0, 1, 0)); s.ship.quat = q.setFromRotationMatrix(m).toArray(); } else s.ship.quat = [...c.quat]; }
      apply();
    },
    // The chase view from a point of the route: s metres along it, turned by yaw and raised by up if asked.
    chase({ place = 'A', s = 1000, back = 16, high = 4, yaw = 0, state }) {
      const a = track.routeAt(place, s), d = new THREE.Vector3(...a.dir), p = new THREE.Vector3(...a.pos), e = d.clone().applyAxisAngle(camera.up, yaw);
      wh.setPose({ place, pos: p.clone().addScaledVector(e, -back).add(new THREE.Vector3(0, high, 0)).toArray(), look: p.clone().addScaledVector(e, 40).toArray(), ship: a.pos, shipLook: p.clone().add(d).toArray(), state });
    },
    showShip(v) { showShip = v; }, setScale(v) { scale = v; resize(); },
    stats: () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, tex: renderer.info.memory.textures, geo: renderer.info.memory.geometries, size: [pipeline.rtScene.width, pipeline.rtScene.height] }),
  });

  if (only) flight.place({ place: only });
  await pipeline.ready; apply(); draw(0); ui.ready(); wh.isReady = true;
  if (MANUAL) return;
  audio.load(); music.load();
  let last = performance.now(), slow = 0, fast = 0, still = false; addEventListener('resize', () => { still = false; });
  renderer.setAnimationLoop((now) => {
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)), input = ui.input(dt); last = now;
    if (ui.paused && still) { if (ui.hearing) listen(0); return; }                    // nothing moves: leave the picture standing, but let the sound play on under the sound panel
    still = ui.paused; const run = still ? 0 : dt;
    frame(run, input); haptics.update(run, flight.state, input);
    // dynamic resolution: back off when frames run long, recover slowly
    if (dt > 1 / 45) { slow++; fast = 0; } else { fast++; slow = Math.max(0, slow - 0.5); }
    if (slow > 30 && scale > 0.55) { scale = Math.max(0.55, scale - 0.1); slow = 0; resize(); } else if (fast > 600 && scale < 1) { scale = Math.min(1, scale + 0.05); fast = 0; resize(); }
  });
}
boot().catch((e) => { wh.error = String(e && e.stack || e); ui.error(e); });
