// audio.js — DEEPWAKE procedural audio: adaptive generative music, layered craft engine, juicy SFX. Pure WebAudio
// synthesis, zero assets. Public API per SPEC §4.10 (plus an optional { context } so everything can be rendered
// offline with an OfflineAudioContext for testing).
//
//   const audio = createAudio();            // safe everywhere: becomes a silent no-op when WebAudio is missing
//   audio.unlock();                          // on the first user gesture (also auto-armed on first pointer/key/touch)
//   audio.startMusic(trackDef); audio.setIntensity(0..1);
//   audio.startEngine(); audio.updateEngine({ speed01, boosting, scrape, depth01 }); // per frame
//   audio.sfx('ring', { pan, gain, pitch, streak });
//
// Signal flow:  layers/voices -> buses -> master gain -> muffle low-pass -> compressor -> soft clip -> destination
//               music/sfx wet sends -> shared FDN reverb -> master
import { mulberry32 } from './config.js';
import { clamp, makeNoiseBuffers, makeSoftClipCurve, createReverb, VoiceManager, hasFinite } from './audio_dsp.js';
import { createSfx } from './audio_sfx.js';
import { createEngine } from './audio_engine.js';
import { createMusic } from './audio_music.js';

const DEFAULT_REVERB = { rt60: 2.4, damp: 4200, tone: 5400 };
// events that count as a user activation in Chrome/Safari/Firefox (touch: touchend/pointerup, mouse: pointerdown/mousedown, keys)
const GESTURES = ['pointerdown', 'pointerup', 'mousedown', 'touchend', 'keydown', 'click'];
const perceptual = (v) => v * v;
/** Call a promise-returning AudioContext method (suspend/close) and swallow BOTH sync throws and async rejections
 *  (e.g. "Cannot suspend a closed AudioContext"), so nothing ever surfaces as an unhandled rejection. */
function swallow(ctx, method) {
  try { const p = ctx[method](); if (p && typeof p.catch === 'function') p.catch(() => {}); return p; } catch (e) { return null; }
}               // slider (0..1) -> amplitude; quadratic ~ natural loudness feel

export function createAudio(options = {}) {
  const win = typeof window !== 'undefined' ? window : null;
  const AC = win ? (win.AudioContext || win.webkitAudioContext) : null;
  const S = {
    ctx: null, ownCtx: false, offline: false, rig: null, sfx: null, music: null, engine: null, timer: 0,
    disposed: false, muted: false, userSuspended: false, hiddenSuspended: false, gesturesArmed: false, unlockedOnce: false,
    vol: { master: 1, music: 0.7, sfx: 0.9 }, muffle: 0, intensity: 0,
    wantMusic: null, wantEngine: false, engParams: { speed01: 0, boosting: false, scrape: 0, depth01: 0 },
    nodes: null, duckUntil: -1, listeners: [],
  };

  // ------------------------------------------------------------------------------------------------------------
  // graph construction (once per context)
  // ------------------------------------------------------------------------------------------------------------
  function build(ctx) {
    const offline = typeof ctx.startRendering === 'function';
    S.offline = offline;
    const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const n = {};
    n.master = gain(perceptual(S.vol.master) * (S.muted ? 0 : 1));
    n.muffle = ctx.createBiquadFilter(); n.muffle.type = 'lowpass'; n.muffle.frequency.value = 20000; n.muffle.Q.value = 0.6;
    n.muffleTrim = gain(1);
    n.comp = ctx.createDynamicsCompressor();
    n.comp.threshold.value = -12; n.comp.knee.value = 10; n.comp.ratio.value = 3; n.comp.attack.value = 0.006; n.comp.release.value = 0.22;
    n.clip = ctx.createWaveShaper(); n.clip.curve = makeSoftClipCurve();
    try { n.clip.oversample = '2x'; } catch (e) { /* optional */ }
    n.master.connect(n.muffle); n.muffle.connect(n.muffleTrim); n.muffleTrim.connect(n.comp); n.comp.connect(n.clip); n.clip.connect(ctx.destination);

    n.reverb = createReverb(ctx);
    n.reverbReturn = gain(0.8); n.reverb.output.connect(n.reverbReturn); n.reverbReturn.connect(n.master);
    n.reverb.set(DEFAULT_REVERB, 0, 0.001);

    n.duck = gain(1);                                              // music ducking (dry path only; reverb tails ring on)
    n.musicVolDry = gain(perceptual(S.vol.music)); n.musicVolWet = gain(perceptual(S.vol.music));
    n.sfxVolDry = gain(perceptual(S.vol.sfx)); n.sfxVolWet = gain(perceptual(S.vol.sfx));
    const musicWet = gain(1);
    n.duck.connect(n.musicVolDry); n.musicVolDry.connect(n.master);
    musicWet.connect(n.musicVolWet); n.musicVolWet.connect(n.reverb.input);
    n.sfxVolDry.connect(n.master); n.sfxVolWet.connect(n.reverb.input);

    const noise = makeNoiseBuffers(ctx, 1337);
    const voices = new VoiceManager(ctx, { sfx: 24, music: hasFinite(options.musicVoiceLimit) ? options.musicVoiceLimit : offline ? 4000 : 64 });   // offline bulk renders schedule far ahead, so the cap is lifted there
    voices.noise = noise;
    voices.rand = offline ? mulberry32(20240607) : Math.random;
    const rig = {
      ctx, offline, noise, voices, reverb: n.reverb, rand: voices.rand,
      buses: { sfx: n.sfxVolDry, sfxWet: n.sfxVolWet, musicDry: n.duck, musicWet },
      duck(amt, hold, rel, t) {
        if (t < S.duckUntil) return;
        const p = n.duck.gain; p.setTargetAtTime(1 - clamp(amt, 0, 0.8), t, 0.02); p.setTargetAtTime(1, t + hold, Math.max(0.05, rel / 3));
        S.duckUntil = t + hold + 0.15;
      },
    };
    S.nodes = n; S.rig = rig; S.sfx = createSfx(rig);
    applyMuffle(true);
  }

  function applyVolumes(immediate) {
    const n = S.nodes; if (!n) return;
    const now = S.ctx.currentTime, set = (p, v) => { if (immediate || S.offline) p.value = v; else p.setTargetAtTime(v, now, 0.04); };
    set(n.master.gain, S.muted ? 0 : perceptual(S.vol.master));
    set(n.musicVolDry.gain, perceptual(S.vol.music)); set(n.musicVolWet.gain, perceptual(S.vol.music));
    set(n.sfxVolDry.gain, perceptual(S.vol.sfx)); set(n.sfxVolWet.gain, perceptual(S.vol.sfx));
  }
  function applyMuffle(immediate) {
    const n = S.nodes; if (!n) return;
    const m = clamp(S.muffle, 0, 1), f = 20000 * Math.pow(600 / 20000, m), trim = 1 - 0.25 * m, now = S.ctx.currentTime;
    if (immediate || S.offline) { n.muffle.frequency.value = f; n.muffleTrim.gain.value = trim; }
    else { n.muffle.frequency.setTargetAtTime(f, now, 0.07); n.muffleTrim.gain.setTargetAtTime(trim, now, 0.07); }
  }

  // ------------------------------------------------------------------------------------------------------------
  // context lifecycle
  // ------------------------------------------------------------------------------------------------------------
  const listen = (target, type, fn, opts) => {
    if (!target || !target.addEventListener) return;
    target.addEventListener(type, fn, opts); S.listeners.push([target, type, fn, opts]);
  };
  function onVisibility() {
    const ctx = S.ctx; if (!ctx || S.offline || typeof document === 'undefined') return;
    if (document.hidden) { S.hiddenSuspended = true; swallow(ctx, 'suspend'); }
    else if (S.hiddenSuspended) { S.hiddenSuspended = false; if (!S.userSuspended) tryResume(); }
  }
  function tryResume() {
    const ctx = S.ctx; if (!ctx || S.offline || S.disposed || ctx.state === 'closed') return Promise.resolve(false);
    if (ctx.state === 'running') return Promise.resolve(true);
    try { return ctx.resume().then(() => ctx.state === 'running', () => false); } catch (e) { return Promise.resolve(false); }
  }
  function armGestureResume() {                       // iOS 'interrupted' / Safari auto-suspend: retry on the next touch
    if (S.gesturesArmed || !win) return; S.gesturesArmed = true;
    const handler = () => {
      if (S.disposed || !S.ctx) return;
      if (S.userSuspended || S.hiddenSuspended || S.ctx.state === 'running') return;
      tryResume().then((ok) => { if (ok) disarm(); });
    };
    const evs = GESTURES;
    const disarm = () => { for (const e of evs) win.removeEventListener(e, handler, true); S.gesturesArmed = false; };
    for (const e of evs) win.addEventListener(e, handler, true);
    S.disarm = disarm;
  }
  function setupContext(ctx, own) {
    S.ctx = ctx; S.ownCtx = own;
    build(ctx);
    if (!S.offline) {
      try { ctx.addEventListener('statechange', () => { if (!S.disposed && ctx.state !== 'running' && ctx.state !== 'closed' && !S.userSuspended && !S.hiddenSuspended) armGestureResume(); }); } catch (e) { /* ignore */ }
      if (typeof document !== 'undefined') listen(document, 'visibilitychange', onVisibility);
    }
    // anything requested before the context existed starts now
    if (S.wantMusic) { const w = S.wantMusic; S.wantMusic = null; startMusicNow(w.def, w.opts); }
    if (S.wantEngine) { S.wantEngine = false; startEngineNow(); }
  }
  function createContext() {
    if (options.context) { setupContext(options.context, false); return; }
    if (!AC) return;
    let ctx = null;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { try { ctx = new AC(); } catch (e2) { ctx = null; } }
    if (!ctx) return;
    setupContext(ctx, true);
  }

  /** Create/resume the AudioContext. Call from a user gesture. Idempotent. Returns a promise<boolean running>. */
  function unlock() {
    if (S.disposed) return Promise.resolve(false);
    try {
      if (!S.ctx) createContext();
      if (!S.ctx) return Promise.resolve(false);
      if (!S.unlockedOnce && !S.offline) {
        S.unlockedOnce = true;
        try { if (win && win.navigator && win.navigator.audioSession) win.navigator.audioSession.type = 'playback'; } catch (e) { /* iOS 17+ only */ }
        try {                                         // classic iOS unlock: play a one-sample silent buffer inside the gesture
          const b = S.ctx.createBuffer(1, 1, 22050), s = S.ctx.createBufferSource(); s.buffer = b; s.connect(S.ctx.destination); s.start(0);
        } catch (e) { /* ignore */ }
      }
      if (S.offline) return Promise.resolve(true);
      if (!S.userSuspended) { const p = tryResume(); if (S.ctx.state !== 'running') armGestureResume(); return p; }
      return Promise.resolve(false);
    } catch (e) { return Promise.resolve(false); }
  }
  if (options.autoUnlock !== false && win && !options.context) {          // convenience: first real gesture unlocks audio
    const once = () => { for (const e of evs) win.removeEventListener(e, once, true); unlock(); };
    const evs = GESTURES;
    for (const e of evs) win.addEventListener(e, once, true);
    S.listeners.push(...evs.map((e) => [win, e, once, true]));
  }

  // ------------------------------------------------------------------------------------------------------------
  // music
  // ------------------------------------------------------------------------------------------------------------
  function tickMusic() {
    const m = S.music, ctx = S.ctx;
    if (!m || !ctx || S.muted || ctx.state === 'closed') return;
    try { m.tick(); } catch (e) { /* never let a scheduling error kill the loop */ }
  }
  const musicId = (def) => `${def.id || ''}|${(def.music && (def.music.root + def.music.mode + def.music.bpm)) || ''}`;
  function startMusicNow(def, o = {}) {
    if (!S.ctx || !S.rig) return;
    if (S.music) { const old = S.music; old.onDispose = null; old.stop(o.crossfade ?? 1.2); S.music = null; }
    const m = createMusic(S.rig, def, { intensity: S.intensity });
    m.fadeIn(o.fade ?? 1.8);
    m.defId = musicId(def);
    S.music = m;
    const M = { bright: { rt60: 2.3, damp: 5600, tone: 7800 }, mystic: { rt60: 5.4, damp: 3600, tone: 5200 }, dark: { rt60: 4.2, damp: 2600, tone: 4200 } }[m.mood];
    if (M) S.nodes.reverb.set(M, S.ctx.currentTime, 1.0);
    m.onDispose = (x) => {
      if (S.music === x) { S.music = null; if (S.nodes && S.ctx && S.ctx.state !== 'closed') S.nodes.reverb.set(DEFAULT_REVERB, S.ctx.currentTime, 1.5); }
    };
    if (!S.offline) {
      if (!S.timer) S.timer = setInterval(tickMusic, 40);
      m.tick();
    }
  }
  function stopTimerIfIdle() { if (!S.music && S.timer) { clearInterval(S.timer); S.timer = 0; } }

  // ------------------------------------------------------------------------------------------------------------
  // engine
  // ------------------------------------------------------------------------------------------------------------
  function startEngineNow() {
    if (!S.ctx || !S.rig) return;
    if (S.engine && !S.engine.stopped) return;
    S.engine = createEngine(S.rig, S.ctx.currentTime + 0.01);
    S.engine.update(S.engParams, S.ctx.currentTime + 0.05);
  }

  // ------------------------------------------------------------------------------------------------------------
  // public API
  // ------------------------------------------------------------------------------------------------------------
  const api = {
    unlock,
    setVolumes(v = {}) {
      if (!v || typeof v !== 'object') return;
      for (const k of ['master', 'music', 'sfx']) if (hasFinite(v[k])) S.vol[k] = clamp(v[k], 0, 1);
      if (!S.disposed) applyVolumes(false);
    },
    setMuted(b) { S.muted = !!b; if (S.disposed) return; applyVolumes(false); if (!S.muted && S.music) tickMusic(); },
    get muted() { return S.muted; },

    startMusic(trackDef, opts) {
      if (S.disposed) return;
      opts = opts || {};
      if (!S.ctx) { S.wantMusic = { def: trackDef || {}, opts }; return; }
      const cur = S.music;
      if (cur && !cur.ended && !opts.restart && trackDef && cur.defId === musicId(trackDef)) return;   // already playing this circuit: keep going
      startMusicNow(trackDef || {}, opts);
    },
    stopMusic(fade = 1.2, at) {
      S.wantMusic = null;
      if (S.music) { const m = S.music; S.music = null; m.stop(fade, hasFinite(at) ? at : S.ctx.currentTime); }
      stopTimerIfIdle();
    },
    setIntensity(v) { if (hasFinite(v)) { S.intensity = clamp(v, 0, 1); if (S.music) S.music.setIntensity(S.intensity); } },

    startEngine() { if (S.disposed) return; if (!S.ctx) { S.wantEngine = true; return; } startEngineNow(); },
    stopEngine(fade = 0.4) { S.wantEngine = false; if (S.engine) { const e = S.engine; S.engine = null; e.stop(fade, S.ctx.currentTime); } },
    /** per frame; `at` (optional) = explicit context time, used by offline tests */
    updateEngine(p, at) {
      if (!p || typeof p !== 'object') p = {};
      const q = S.engParams;
      q.speed01 = hasFinite(p.speed01) ? p.speed01 : q.speed01; q.boosting = !!p.boosting;
      q.scrape = hasFinite(p.scrape) ? p.scrape : 0; q.depth01 = hasFinite(p.depth01) ? p.depth01 : q.depth01;
      if (S.engine && S.ctx) S.engine.update(q, hasFinite(at) ? at : S.ctx.currentTime);
    },

    sfx(name, opts = {}) {
      if (S.disposed || !S.ctx || !S.sfx || S.muted || S.userSuspended || S.ctx.state === 'closed') return;
      try { S.sfx.play(name, opts || {}); } catch (e) { /* ignore */ }
    },

    setMuffle(v) { S.muffle = hasFinite(v) ? clamp(v, 0, 1) : 0; if (!S.disposed) applyMuffle(false); },

    suspend() { S.userSuspended = true; if (S.ctx && !S.offline) swallow(S.ctx, 'suspend'); },
    resume() { S.userSuspended = false; if (S.ctx && !S.offline && !S.hiddenSuspended) tryResume(); },

    dispose() {
      if (S.disposed) return;
      S.disposed = true;
      if (S.timer) { clearInterval(S.timer); S.timer = 0; }
      for (const [t, type, fn, o] of S.listeners) { try { t.removeEventListener(type, fn, o); } catch (e) { /* ignore */ } }
      S.listeners.length = 0; if (S.disarm) S.disarm();
      try { if (S.music) { S.music.onDispose = null; S.music.dispose(); } } catch (e) { /* ignore */ }
      try { if (S.engine) S.engine.kill(); } catch (e) { /* ignore */ }
      try { if (S.rig) S.rig.voices.killAll(); } catch (e) { /* ignore */ }
      try { if (S.nodes) S.nodes.reverb.dispose(); } catch (e) { /* ignore */ }
      S.music = null; S.engine = null;
      if (S.ctx && S.ownCtx && S.ctx.state !== 'closed') swallow(S.ctx, 'close');
    },

    // ---- extras (not part of the SPEC; handy for tests / UIs) ----
    get context() { return S.ctx; },
    get unlocked() { return !!S.ctx; },
    get state() { return S.ctx ? S.ctx.state : 'none'; },
    get available() { return !!(AC || options.context); },
    get sfxNames() { return S.sfx ? S.sfx.names : []; },
    get intensity() { return S.intensity; },
    stats() { return S.rig ? { voices: S.rig.voices.size(), sfx: S.rig.voices.count('sfx'), music: S.rig.voices.count('music'), stolen: S.rig.voices.stolen, skipped: S.rig.voices.skipped, ctxTime: S.ctx.currentTime } : null; },
    /** Offline rendering helper: run the music scheduler up to context time `until` (seconds). */
    pump(until) { if (S.music) S.music.tick(until); },
    /** Test hooks */
    _internals: S,
  };
  if (options.context) createContext();
  return api;
}
