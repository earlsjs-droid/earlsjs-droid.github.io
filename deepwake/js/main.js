// main.js — DEEPWAKE bootstrap and game flow.
//
// Statically imports only the LIGHT modules (ui, storage, input, audio, tracks, config) so the title screen is interactive almost
// immediately. three.js and the whole world graph (engine.js -> world.js -> track, terrain, env, flora, fauna, craft, guides, race, post ...)
// are loaded with dynamic import() while the title is already showing, then the live attract-mode scene fades in behind the menu.
//
// States: boot -> title -> loading -> grid -> countdown -> racing <-> paused -> finished -> results -> (again | next | title)
//
// Debug / test hook: window.__deepwake (see bottom of this file) and URL params
//   ?track=0|1|2 &q=0|1|2 &diff=easy|normal|hard &auto=1 (skip the menus) &laps=N &seed=N &dbg=1 (stats overlay) &bot=1 (autopilot) &manual=1 (no rAF sim)
import { createUI } from './ui.js';
import { storage } from './storage.js';
import { createInput } from './input.js';
import { createAudio } from './audio.js';
import { TRACKS } from './tracks.js';
import { clamp, damp } from './config.js';

const DOC = document.documentElement;
const Q = new URLSearchParams(location.search);
const qnum = (k, d) => { if (!Q.has(k)) return d; const v = +Q.get(k); return Number.isFinite(v) ? v : d; };
const URLP = {
  track: Q.has('track') ? clamp(Math.floor(qnum('track', 0)), 0, TRACKS.length - 1) : null,
  q: Q.has('q') ? clamp(Math.floor(qnum('q', 2)), 0, 2) : null,
  diff: ['easy', 'normal', 'hard'].includes(Q.get('diff')) ? Q.get('diff') : null,
  auto: Q.get('auto') === '1', laps: Q.has('laps') ? clamp(Math.floor(qnum('laps', 3)), 1, 9) : null,
  seed: Q.has('seed') ? Math.floor(qnum('seed', 1)) : undefined,
  dbg: Q.get('dbg') === '1', bot: Q.get('bot') === '1', manual: Q.get('manual') === '1', preserve: Q.get('pdb') === '1',
};

// ---------------------------------------------------------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------------------------------------------------------
// URL params pre-select the circuit / difficulty in the menus too (so ?track=2 and a click on Race agree)
if (URLP.track !== null || URLP.diff) { const patch = {}; if (URLP.track !== null) patch.lastTrack = URLP.track; if (URLP.diff) patch.difficulty = URLP.diff; try { storage.setSettings(patch); } catch (e) { /* ignore */ } }
const S = storage.getSettings();                    // LIVE settings object shared with every module (reduceMotion, camMode, ...)
const G = {
  state: 'boot', prev: 'title', stateT: 0, stateR: 0, engine: null, enginePromise: null, buildPromise: null,
  trackIndex: URLP.track !== null ? URLP.track : clamp(S.lastTrack | 0, 0, TRACKS.length - 1),
  difficulty: URLP.diff || S.difficulty, laps: URLP.laps || 3, seed: URLP.seed,
  gridT: 0, finishT: 0, busy: false, manual: URLP.manual, botOn: URLP.bot, bot: null, usedBot: URLP.bot,
  qualityPref: URLP.q !== null ? URLP.q : S.quality, intensityT: 0, fpsT: 0, hudFrame: 0, hudBoost: 0, ready: false,
  titleTrack: -1, resultPending: null, errorsLogged: new Set(), lastNow: 0,
};
const canvas = document.getElementById('dw-canvas');
let resolveReady; const readyPromise = new Promise((r) => { resolveReady = r; });

function setState(s) {
  if (G.state === s) return;
  G.prev = G.state; G.state = s; G.stateT = 0; G.stateR = 0;
  DOC.setAttribute('data-dw-state', s);
}

// ---------------------------------------------------------------------------------------------------------------------------
// light modules
// ---------------------------------------------------------------------------------------------------------------------------
let audio;
try { audio = createAudio(); } catch (e) { console.warn('[deepwake] audio unavailable:', e); }
if (!audio || typeof audio.sfx !== 'function') {
  const noop = () => {};
  audio = { unlock: noop, setVolumes: noop, setMuted: noop, muted: false, startMusic: noop, stopMusic: noop, setIntensity: noop, startEngine: noop, stopEngine: noop, updateEngine: noop, sfx: noop, setMuffle: noop, suspend: noop, resume: noop, dispose: noop };
}
const safeAudio = (fn) => { try { fn(); } catch (e) { /* audio must never break the game */ } };

const input = createInput(canvas, { touchRoot: document.getElementById('dw-touch') });
input.setEnabled(false);

const flow = {
  onGo() { onGo(); },
  onPlayerFinish(e) { onPlayerFinish(e); },
  onRaceRestart() { /* demo loops and our own restarts are handled where they are triggered */ },
  cashHint() {                                    // "boost to cash in flow": the first three races that build a chain
    if ((S.flowTips | 0) >= 3) return false;
    Object.assign(S, storage.setSettings({ flowTips: (S.flowTips | 0) + 1 }));
    return true;
  },
};

const handlers = {
  onPlay: (p) => { safeAudio(() => audio.unlock()); play(p); },
  onResume: () => resumeGame(),
  onRestart: () => restartRace(),
  onQuit: () => quitToTitle(),
  onPause: () => pauseGame(),
  onSettingsChanged: (s) => { Object.assign(S, s); applySettings(); },
  onMenuSound: (name) => { safeAudio(() => audio.sfx(name)); },
};

let ui;
try {
  ui = createUI({ root: document.getElementById('dw-ui'), tracks: TRACKS, storage, handlers });
} catch (e) {
  console.error(e);
  if (window.__dwFail) window.__dwFail('DEEPWAKE could not start its menus. Please reload the page.', 'Something went wrong');
  throw e;
}

function applySettings() {
  safeAudio(() => audio.setVolumes({ master: 1, music: S.music, sfx: S.sfx }));
  safeAudio(() => audio.setMuted(!!S.muted));
  input.setInvertY(!!S.invertY);
  if (input.setTouchScale) input.setTouchScale(S.touchSize);
  if (G.engine && URLP.q === null) {
    const pref = S.quality;
    if (pref !== G.qualityPref) { G.qualityPref = pref; G.engine.setQualityMode(pref); }
  }
}
applySettings();

// ---------------------------------------------------------------------------------------------------------------------------
// boot: title first, heavy world in the background
// ---------------------------------------------------------------------------------------------------------------------------
function trackDef() { return TRACKS[G.trackIndex]; }

function startTitleMusic(idx) {
  safeAudio(() => { audio.startMusic(TRACKS[idx]); audio.setIntensity(0.25); });
}

function showTitleScreen() {
  setState('title');
  if (G.engine) G.engine.setLensShift(1);
  ui.showHUD(false);
  ui.showTitle();
  startTitleMusic(G.trackIndex);
}

function fadeWorld(on) {
  if (G.manual) canvas.style.transition = 'none';
  if (on) DOC.setAttribute('data-world', '1'); else DOC.removeAttribute('data-world');
}

function loadEngine() {
  if (!G.enginePromise) {
    G.enginePromise = import('./engine.js').then((m) => m.createEngine({
      canvas, settings: S, ui, audio, flow, qualityMode: URLP.q !== null ? URLP.q : S.quality, preserve: URLP.preserve,
      hooks: { onContextLost, onContextRestored },
    })).then((e) => { G.engine = e; return e; });
    G.enginePromise.catch((e) => fatal(e, 'engine'));
  }
  return G.enginePromise;
}

function fatal(e, where) {
  console.error('[deepwake] fatal (' + where + '):', e);
  if (G.failed) return;                                   // the first report wins (a failed engine import is reported again by every caller waiting on it)
  G.failed = true;
  // hint '' hides the generic "try a current browser" advice: the browser is fine, a file or the GPU failed (the Try again button reloads)
  if (window.__dwFail) {
    if (where === 'engine') window.__dwFail('DEEPWAKE could not load its 3D engine. Check your connection and try again.', 'Couldn\u2019t load DEEPWAKE', '');
    else window.__dwFail('DEEPWAKE hit a problem while building the world. Please reload the page.', 'Something went wrong', '');
  }
}

/**
 * make sure the engine has the world for `trackIndex` (builds it). Safe to call from several places at once: the engine builds one world at a
 * time, so every caller first waits for the build in flight (e.g. the title's boot build) and then re-checks what is on the engine.
 * `G.progressCb` is the loading-screen callback of the player's Race press; builds already running report to it too.
 */
async function ensureWorld(trackIndex, onProgress) {
  if (onProgress) G.progressCb = onProgress;
  const engine = await loadEngine();
  while (G.buildPromise) { try { await G.buildPromise; } catch (e) { /* reported by its owner */ } }
  if (engine.world && engine.world.trackIndex === trackIndex) return engine.world;
  fadeWorld(false);
  const p = engine.build(trackIndex, { onProgress: (text, v) => { if (G.progressCb) G.progressCb(text, v); } });
  G.buildPromise = p;
  try { await p; } finally { if (G.buildPromise === p) G.buildPromise = null; }
  return engine.world;
}

async function bootWorld() {
  try {
    await ensureWorld(G.trackIndex, null);
    if (G.state === 'title') { G.engine.directorStart('attract'); G.engine.setLensShift(1); fadeWorld(true); }
    G.titleTrack = G.trackIndex;
    await finishReady();
  } catch (e) { fatal(e, 'world'); }
}

async function finishReady() {
  G.ready = true;
  resolveReady(true);
}

// ---------------------------------------------------------------------------------------------------------------------------
// race flow
// ---------------------------------------------------------------------------------------------------------------------------
async function play({ trackIndex, difficulty, quality }) {
  if (G.busy) return;
  G.busy = true;
  try {
    await beginRace(clamp(trackIndex | 0, 0, TRACKS.length - 1), { difficulty, quality });
  } catch (e) { fatal(e, 'world'); }
  G.busy = false;
}

async function beginRace(trackIndex, { difficulty, quality, laps, seed, hookQuality = false } = {}) {
  setState('loading');
  safeAudio(() => audio.unlock());
  input.setEnabled(false);
  ui.showHUD(false);
  const eng0 = G.engine;
  if (!eng0 || !eng0.world || eng0.building || eng0.world.trackIndex !== trackIndex) ui.showLoading('Loading', 0.02);   // no loading flash when the world is already built
  G.trackIndex = trackIndex;
  if (difficulty) G.difficulty = difficulty;
  if (laps) G.laps = laps;
  if (seed !== undefined) G.seed = seed;
  const engine = await loadEngine();
  if (quality !== undefined && quality !== null && (URLP.q === null || hookQuality) && (hookQuality || (quality !== G.qualityPref && quality !== S.quality))) engine.setQualityMode(quality);
  try { await ensureWorld(trackIndex, (text, p) => ui.showLoading(text, 0.04 + 0.96 * p)); } finally { G.progressCb = null; }   // never reopen the loading screen from a later build
  const mk =URLP.bot || G.botOn ? await import('./bot.js') : null;
  launchRace(mk);
}

function launchRace(botMod) {
  const engine = G.engine, world = engine.world;
  engine.setLensShift(0);
  const race = engine.startRace({ demo: false, difficulty: G.difficulty, laps: G.laps, seed: G.seed });
  G.bot = botMod && G.botOn ? botMod.createBot(race) : null;
  prepareHints();
  engine.directorStart('grid', { duration: G.gridHold + 2.4 });
  G.gridT = 0; G.finishT = 0; G.hudBoost = race.racers[0].boost; G.resultPending = null;
  ui.showHUD(true);
  setState('grid');
  fadeWorld(true);
  input.setEnabled(true); input.setTouchVisible(true);
  safeAudio(() => { audio.setMuffle(0); audio.startMusic(trackDef()); audio.setIntensity(0.4); audio.startEngine(); });
  storage.setSettings({ lastTrack: G.trackIndex });
}

/** first-time control hints (first two races only); shown from the tick on game time so they never fire late or out of order */
function prepareHints() {
  G.hintA = G.hintB = G.hintC = G.hintD = null; G.gridHold = 1.0;
  if ((S.hints | 0) >= 2) return;
  G.gridHold = 1.9;
  Object.assign(S, storage.setSettings({ hints: (S.hints | 0) + 1 }));
  if (input.usingTouch) { G.hintA = 'DRAG THE LEFT SIDE TO STEER'; G.hintB = 'HOLD BOOST FOR A SPEED BURST'; }
  else if (input.usingGamepad) { G.hintA = 'LEFT STICK STEERS'; G.hintB = 'A BOOST  \u00b7  B BRAKE'; }
  else { G.hintA = 'ARROWS / WASD TO STEER'; G.hintB = 'SPACE BOOST  \u00b7  SHIFT BRAKE'; }
  G.hintC = 'RINGS GIVE A SPEED SURGE'; G.hintD = 'PEARLS FILL THE BOOST METER';   // the goal, shown just after GO (the loading tips are skipped when the world is already built)
}

function onGo() {
  if (G.state !== 'countdown' && G.state !== 'grid') return;
  setState('racing');
  if (G.engine) G.engine.directorStop();
  safeAudio(() => audio.setIntensity(0.55));
}

function onPlayerFinish(e) {
  if (G.state !== 'racing' && G.state !== 'countdown') return;
  const engine = G.engine, world = engine.world;
  setState('finished');
  G.finishT = 0;
  engine.directorStart('finish');
  input.setEnabled(false);
  safeAudio(() => { audio.sfx('finish'); audio.setIntensity(0.5); });
  world.guides.flashFinish();
  world.fx.emit('finish', world.playerPos, { color: world.biome.palette.accent, intensity: 1 });
  if (engine.post) engine.post.flash('#ffffff', 0.3, 0.4);
  ui.flash(e.position === 1 ? 'VICTORY' : 'FINISH', 'gold');
}

function showResults() {
  const engine = G.engine, world = engine.world, race = world.race, p = race.racers[0];
  const def = world.trackDef;
  const rows = race.results().map((r) => ({ name: r.name, isPlayer: r.isPlayer, position: r.position, time: r.time, bestLap: r.bestLap, color: r.color }));
  const pos = p.finishOrder || p.position || 1;
  const time = p.finished ? p.finishTime : null;
  const eligible = race.laps === 3 && !G.usedBot && time > 0;
  const prev = eligible ? storage.getBest(def.id) : null;          // read BEFORE submit: the results screen compares against it
  const sub = eligible ? storage.submit(def.id, { time, lap: p.bestLap }) : { newBest: false, newLap: false };
  const medal = eligible ? storage.medal(def.id, time, def) : null;
  ui.showHUD(false);
  ui.showResults({ trackDef: def, rows, playerPosition: pos, playerTime: time, bestLap: p.bestLap, newBest: !!sub.newBest, medal, laps: race.laps, medalEligible: !!eligible, prevBest: prev && prev.time > 0 ? prev.time : null });
  G.lastResult = { position: pos, time, bestLap: p.bestLap, newBest: !!sub.newBest, medal, rows };
  setState('results');
  engine.directorStart('results');
  safeAudio(() => { audio.stopEngine(); audio.sfx(pos <= 3 ? 'win' : 'lose'); audio.setIntensity(0.3); });
}

function canPause() { return G.state === 'grid' || G.state === 'countdown' || G.state === 'racing'; }

function pauseGame() {
  if (!canPause()) return;
  G.pausedFrom = G.state;
  setState('paused');
  if (G.engine) G.engine.setPaused(true);
  input.setEnabled(false);
  safeAudio(() => audio.setMuffle(1));
  ui.showPause();
}

function resumeGame() {
  if (G.state !== 'paused') return;
  if (G.engine) G.engine.setPaused(false);
  safeAudio(() => audio.setMuffle(0));
  G.lastNow = 0;                                 // no time jump: the next frame measures from now
  setState(G.pausedFrom || 'racing');
  ui.showHUD(true);                              // closes the pause / settings menu however resume was triggered (menu button, P key, hook)
  input.setEnabled(true);
}

function restartRace() {
  const engine = G.engine;
  if (!engine || !engine.world || engine.world.demo) return;
  engine.setPaused(false);
  safeAudio(() => { audio.setMuffle(0); });
  const race = engine.world.race;
  race.restart();                                // emits 'restart' -> visuals reset
  engine.rig.snap(race.racers[0]);
  G.hintA = G.hintB = G.hintC = G.hintD = null; G.gridHold = 1.0;
  engine.directorStart('grid', { duration: G.gridHold + 2.4 });
  G.gridT = 0; G.finishT = 0; G.hudBoost = race.racers[0].boost; G.lastNow = 0;
  if (G.botOn && G.bot) G.bot = null;
  ui.showHUD(true);
  setState('grid');
  input.setEnabled(true);
  safeAudio(() => { audio.startMusic(trackDef()); audio.setIntensity(0.4); audio.startEngine(); });
  if (G.botOn) import('./bot.js').then((m) => { if (engine.world && !engine.world.demo) G.bot = m.createBot(engine.world.race); });
}

function quitToTitle() {
  const engine = G.engine;
  input.setEnabled(false);
  safeAudio(() => { audio.setMuffle(0); audio.stopEngine(); });
  if (engine && engine.world && !engine.building) {          // (no world yet / one is being built: nothing to restart, just show the title)
    engine.setPaused(false);
    engine.startRace({ demo: true, seed: engine.world.trackDef.seed });
    engine.directorStart('attract');
  }
  G.bot = null;
  showTitleScreen();
}

// ---------------------------------------------------------------------------------------------------------------------------
// per-frame
// ---------------------------------------------------------------------------------------------------------------------------
const NEUTRAL = { x: 0, y: 0, boost: false, brake: false };
const hudData = {
  speed: 0, boost: 0, boosting: false, lap: 1, laps: 3, position: 1, racers: 6, time: 0, lapTime: 0, bestLap: null,
  gapAhead: null, gapBehind: null, minimap: null, wrongWay: false, flow: 0, flowBank: 0, flowBurn: 0,
};

function updateHUD(dt, world) {
  const race = world.race, p = race.racers[0], pp = race.playerProgress;
  G.hudBoost = damp(G.hudBoost, p.boost, 18, dt);
  const h = hudData;
  h.speed = p.speed; h.boost = G.hudBoost; h.boosting = p.boosting;
  h.lap = Math.min(race.laps, (p.lap | 0) + 1); h.laps = race.laps; h.position = p.finished ? (p.finishOrder || p.position) : p.position; h.racers = race.racers.length;
  h.time = p.finished ? p.finishTime : race.time; h.lapTime = pp.lapTime; h.bestLap = p.bestLap;
  h.gapAhead = pp.gapAhead; h.gapBehind = pp.gapBehind;
  h.flow = p.flow; h.flowBank = p.flowBank; h.flowBurn = p.flowBurn;
  h.minimap = (G.hudFrame++ & 1) === 0 ? world.minimapData() : null;
  ui.updateHUD(h);
  if (input.setBoostLevel) input.setBoostLevel(G.hudBoost / 100);
}

function driveAudio(dt, world) {
  const p = world.race.racers[0];
  safeAudio(() => audio.updateEngine({ speed01: p.speed / 120, boosting: p.boosting, scrape: p.scrape, depth01: clamp(-world.playerPos.y / world.depthMax, 0, 1) }));
  G.intensityT -= dt;
  if (G.intensityT <= 0) {
    G.intensityT = 0.25;
    const finalLap = (p.lap | 0) >= world.race.laps - 1;
    safeAudio(() => audio.setIntensity(clamp(0.35 + 0.4 * (p.speed / 120) + (p.boosting ? 0.15 : 0) + (finalLap ? 0.1 : 0) + (p.flow >= 4 ? 0.08 : 0), 0, 1)));
  }
}

function handleFlags(f) {
  if (f.mute) {
    const m = !audio.muted;
    safeAudio(() => audio.setMuted(m));
    Object.assign(S, storage.setSettings({ muted: m }));          // remembered, and the settings switch shows it
    if (G.state !== 'title' && G.state !== 'results') ui.flash(m ? 'SOUND OFF' : 'SOUND ON', 'info');
  }
  const engine = G.engine;
  if (f.camera && engine && engine.rig && (G.state === 'racing' || G.state === 'countdown' || G.state === 'grid' || G.state === 'finished')) {
    const m = engine.rig.cycleMode();
    Object.assign(S, storage.setSettings({ camMode: m }));
    ui.flash(m === 'chase' ? 'CHASE CAM' : m === 'near' ? 'CLOSE CAM' : 'COCKPIT CAM', 'info');
  }
  if (f.pause && canPause()) pauseGame();
  if (f.restart && (G.state === 'racing' || G.state === 'countdown' || G.state === 'grid')) restartRace();
}

function tick(dt, rawMs, inputOverride, fast) {
  const flags = input.poll();
  handleFlags(flags);
  const engine = G.engine;
  G.stateT += dt; G.stateR += Math.min(rawMs, 1000) / 1000;      // game time / wall time in the current state
  if (!engine || !engine.world || engine.building || engine.lost) return;
  const world = engine.world;
  const st = G.state;

  let inp = NEUTRAL;
  if (st === 'grid' || st === 'countdown' || st === 'racing') {
    inp = inputOverride || (G.bot ? G.bot.step(dt) : input.state);
  }

  switch (st) {
    case 'title': case 'results':
      engine.frame(dt, true, NEUTRAL, rawMs, !fast);
      break;
    case 'grid':
      G.gridT += dt;
      if (G.hintA && G.gridT > 0.35) { ui.flash(G.hintA, 'info', 'hint'); G.hintA = null; }
      if (G.gridT >= G.gridHold && world.race.state === 'grid') { world.race.start(); setState('countdown'); }
      engine.frame(dt, true, inp, rawMs, !fast);
      updateHUD(dt, world);
      break;
    case 'countdown':
      if (G.hintB && G.stateT > 0.5) { ui.flash(G.hintB, 'info', 'hint'); G.hintB = null; }
      engine.frame(dt, true, inp, rawMs, !fast);
      updateHUD(dt, world);
      break;
    case 'racing':
      if (G.hintC && G.stateT > 1.6) { ui.flash(G.hintC, 'info', 'hint'); G.hintC = null; }
      else if (G.hintD && !G.hintC && G.stateT > 4.0) { ui.flash(G.hintD, 'info', 'hint'); G.hintD = null; }
      engine.frame(dt, true, inp, rawMs, !fast);
      updateHUD(dt, world); driveAudio(dt, world);
      break;
    case 'finished':
      G.finishT += dt;
      engine.frame(dt, true, NEUTRAL, rawMs, !fast);
      updateHUD(dt, world); driveAudio(dt, world);
      if (G.finishT >= 3.4) showResults();
      break;
    case 'paused':
      engine.frame(0, false, NEUTRAL, 0, !fast);
      break;
    default: break;                              // boot / loading: nothing to draw
  }

  // adaptive quality + overlays (never while counting down / paused)
  if (!G.manual && rawMs > 0) {
    const active = ((st === 'racing' || st === 'title' || st === 'finished' || st === 'results') && G.stateR > 2 || (st === 'grid' && G.stateR > 0.8)) && !document.hidden;
    engine.qm.update(rawMs, active);
  }
  G.fpsT -= dt;
  if (G.fpsT <= 0) {
    G.fpsT = 0.5;
    if (S.showFps && engine.frameMs > 0) ui.setFps(1000 / engine.frameMs);
    if (dbgEl) updateDbg(engine);
  }
}

function loop(now) {
  requestAnimationFrame(loop);
  const rawMs = G.lastNow ? now - G.lastNow : 16.7;
  G.lastNow = now;
  if (G.manual) return;
  const dt = clamp(rawMs / 1000, 0, (G.state === 'grid' || G.state === 'countdown') ? 0.1 : 0.05);   // the start sequence may run up to 2x slow-mo on very slow devices
  try { tick(dt, rawMs, undefined, false); } catch (e) { logOnce('tick', e); }
}

function logOnce(key, e) {
  if (G.errorsLogged.has(key)) return;
  G.errorsLogged.add(key);
  console.error('[deepwake] error in ' + key + ' (further errors of this kind are suppressed):', e);
}

// ---------------------------------------------------------------------------------------------------------------------------
// pause on hide / blur, context loss, debug overlay
// ---------------------------------------------------------------------------------------------------------------------------
// P toggles pause (Esc resumes through the menu itself; input is disabled while paused so P is handled here)
window.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyP' || e.repeat || G.state !== 'paused') return;
  const b = document.querySelector('.dw-pause [data-act="resume"]');
  if (b) b.click();
}, true);                                          // capture: the menu layer stops propagation of its own key presses
document.addEventListener('visibilitychange', () => { if (document.hidden) { pauseGame(); } else { G.lastNow = 0; } });
window.addEventListener('blur', () => { if (!G.manual) pauseGame(); });

function onContextLost() {
  // the engine stops rendering while the context is gone; three.js re-uploads everything lazily if the browser restores it.
  // Pause a running race so the player lands in the pause menu after the restore instead of in the middle of a corner.
  if (canPause()) pauseGame();
  if (window.__dwFail) window.__dwFail('The graphics context was lost (the browser or GPU reset it). If it does not come back by itself, reloading fixes it.', 'Graphics reset', '');
}
function onContextRestored() {
  const box = document.getElementById('dw-unsupported'); if (box) box.hidden = true;
  const sm = box && box.querySelector('.dw-unsupported-small'); if (sm) sm.hidden = false;
  G.lastNow = 0;
  if (G.engine) G.engine.resize(true);
}

let dbgEl = null;
if (URLP.dbg) {
  dbgEl = document.createElement('pre');
  dbgEl.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:60;margin:0;padding:4px 6px;font:11px/1.25 ui-monospace,monospace;color:#9ff;background:rgba(0,10,20,.55);pointer-events:none;white-space:pre';
  document.body.appendChild(dbgEl);
}
function updateDbg(engine) {
  const s = engine.stats();
  dbgEl.textContent = `${s.fps.toFixed(0)} fps  ${s.frameMs.toFixed(1)} ms  q${s.quality}${s.mode === 'auto' ? 'a' : ''}  scale ${s.renderScale.toFixed(2)}  dpr ${s.dpr}\ncalls ${s.calls}  tris ${(s.triangles / 1000).toFixed(0)}k  geo ${s.geometries}  tex ${s.textures}  prg ${s.programs}\n${G.state}`;
}

// ---------------------------------------------------------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------------------------------------------------------
function start() {
  requestAnimationFrame(loop);
  if (URLP.auto) {
    DOC.setAttribute('data-booted', '');
    (async () => {
      try {
        await beginRace(G.trackIndex, { difficulty: G.difficulty, laps: G.laps, seed: G.seed, quality: undefined });
        await finishReady();
      } catch (e) { fatal(e, 'world'); }
    })();
  } else {
    showTitleScreen();
    DOC.setAttribute('data-booted', '');
    // let the title paint first, then pull in three.js + the world while the player reads the menu
    requestAnimationFrame(() => setTimeout(bootWorld, 30));
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// test / debug hook
// ---------------------------------------------------------------------------------------------------------------------------
// window.__deepwake = {
//   ready        Promise<true>   resolves once the first world is built and drawing (title attract scene, or the grid with ?auto=1)
//   isReady      boolean         same, synchronous (use with shot.mjs --waitFor "window.__deepwake&&window.__deepwake.isReady")
//   step(dt, input?, fast?)      advance sim + camera + render deterministically (dt <= 0.1); input defaults to neutral (or the bot with ?bot=1);
//                                fast=true skips visuals+render. The first call switches off the rAF-driven simulation (call live() to resume).
//   runFor(seconds, {dt, renderEvery, bot})  Promise: many fast steps (rendering every Nth), optionally with the bot driving
//   state()      'boot'|'title'|'loading'|'grid'|'countdown'|'racing'|'paused'|'finished'|'results'
//   startRace({trackIndex, difficulty, quality, laps, seed}) -> Promise (resolves when the grid is up)
//   race, ctx, world, engine, ui, audio, input, G   (getters)
//   stats()      { fps, frameMs, calls, triangles, geometries, textures, programs, quality, renderScale, dpr, size, mode }
// }
const hook = {
  ready: readyPromise,
  get isReady() { return G.ready; },
  step(dt = 1 / 60, inp, fast = false) {
    G.manual = true; canvas.style.transition = 'none';
    dt = clamp(Number.isFinite(+dt) ? +dt : 1 / 60, 0, 0.1);
    tick(dt, dt * 1000, inp, !!fast);
    return G.state;
  },
  async runFor(seconds, { dt = 1 / 60, renderEvery = 0, bot = false, stopOn = null } = {}) {
    G.manual = true; canvas.style.transition = 'none';
    const hadBot = G.botOn;
    if (bot) {
      G.botOn = true;
      if (!G.bot && G.engine && G.engine.world && !G.engine.world.demo) { const m = await import('./bot.js'); G.bot = m.createBot(G.engine.world.race); }
    }
    const n = Math.round(seconds / dt);
    let i = 0, rendered = false;
    for (; i < n; i++) {
      const last = i === n - 1 || (renderEvery > 0 && i % renderEvery === 0);
      tick(dt, dt * 1000, undefined, !last);
      rendered = last;
      if (stopOn && (G.state === stopOn || (Array.isArray(stopOn) && stopOn.includes(G.state)))) break;
      if ((i & 255) === 255) await new Promise((r) => setTimeout(r, 0));
    }
    if (!rendered) tick(dt, dt * 1000, undefined, false);       // leave a fresh frame on screen after an early stop
    if (!hadBot && bot) { /* keep the bot on: the caller may want to continue */ }
    return { steps: i, state: G.state };
  },
  live() { G.manual = false; G.lastNow = 0; },
  setBot(on) {
    G.botOn = !!on; G.usedBot = G.usedBot || !!on;
    if (!on) G.bot = null;
    else if (G.engine && G.engine.world && !G.engine.world.demo) import('./bot.js').then((m) => { G.bot = m.createBot(G.engine.world.race); });
  },
  state() { return G.state; },
  async startRace(o = {}) {
    G.busy = true;
    try {
      await beginRace(clamp((o.trackIndex === undefined ? G.trackIndex : o.trackIndex) | 0, 0, TRACKS.length - 1),
        { difficulty: o.difficulty, quality: o.quality, laps: o.laps, seed: o.seed, hookQuality: o.quality !== undefined });
    } finally { G.busy = false; }
    return G.state;
  },
  async toTitle() { quitToTitle(); },
  pause() { pauseGame(); }, resume() { resumeGame(); }, restart() { restartRace(); },
  async build(trackIndex) { const w = await ensureWorld(trackIndex); return w.trackIndex; },
  get race() { return G.engine && G.engine.world ? G.engine.world.race : null; },
  get ctx() { return G.engine && G.engine.world ? G.engine.world.ctx : null; },
  get world() { return G.engine ? G.engine.world : null; },
  get engine() { return G.engine; },
  get rig() { return G.engine ? G.engine.rig : null; },
  get director() { return G.engine ? G.engine.director : null; },
  get quality() { return G.engine ? G.engine.qm : null; },
  ui, audio, input, G, storage, URLP,
  stats() { return G.engine ? G.engine.stats() : {}; },
};
window.__deepwake = hook;

start();
