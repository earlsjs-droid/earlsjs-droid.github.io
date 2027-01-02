// The sound system itself, with the same functions as audio.js, which fetches it. createLive() never throws; without WebAudio, without files
// or before the first touch it stays silent.
import { chance, dB, prepare } from './audio_dsp.js';
import { createBank } from './audio_bank.js';
import { createChain } from './audio_chain.js';
import { createVoices } from './audio_voices.js';
import { createScene } from './audio_scene.js';
import { PLACES, belonging, everything, shared } from './audio_mix.js';
import { WAITS, memory, taper } from './audio.js';

const TOUCHES = ['pointerup', 'touchend', 'keydown', 'click'], AHEAD = 0.012, FADE = 0.05, TURN = 0.035;     // TURN: time constant of a change of the player's levels, quick but without a click
const call = (ctx, what) => { try { return Promise.resolve(ctx[what]()).catch(() => {}); } catch { return Promise.resolve(); } };

export function createLive({ base = new URL('../assets/audio/', import.meta.url).href, context = null, levels = {} } = {}) {
  const offline = typeof context?.startRendering === 'function', Context = globalThis.AudioContext ?? globalThis.webkitAudioContext, page = globalThis.document;
  const rnd = chance(offline ? 20271 : Math.random() * 2 ** 32), bank = createBank(base), seed = offline ? 11 : Math.floor(rnd.next() * 1e6);
  const waiting = [], own = { music: taper(levels.music ?? 100), effects: taper(levels.effects ?? 100) };       // the player's levels as gains, kept for a chain not built yet
  let ctx = null, chain = null, voices = null, scene = null, timer = 0, retry = 0, misses = 0, armed = false, clock = 0, ready = null, asleep = false, failed = false, written = -1;
  let touched = offline, asked = false, paused = false, hidden = !offline && !!page?.hidden, muted = !offline && memory.muted, gone = false;

  const wanted = () => touched && !paused && !hidden && !muted && !gone;
  const level = (at) => { chain.set.master.to(wanted() ? 1 : 0, at, wanted() ? 0.09 : FADE); };

  // ---------------------------------------------------------------- files
  function wantPlace() {
    if (!asked || offline || !scene) return;
    const here = scene.places(), keep = [...shared(), ...here.flatMap(belonging)]; for (const p of Object.keys(PLACES)) if (!here.includes(p)) bank.drop(belonging(p), keep);
    bank.load(everything(here)).catch(() => {});
  }
  function load() {
    if (!asked && !offline && !ctx) setTimeout(() => prepare(seed + 2, seed + 1), 200);
    asked = true; if (gone || (muted && !offline)) return Promise.resolve(false);
    clearTimeout(retry);
    return (ready ??= bank.open().then(async (ok) => {
      if (!ok) { ready = null; if (!offline) retry = setTimeout(load, 1000 * WAITS[Math.min(misses++, WAITS.length - 1)]); return false; }
      misses = 0; const all = await bank.load(everything(offline ? Object.keys(PLACES) : [scene?.place ?? 'A'])); wantPlace(); if (!all) ready = null; return all;
    }).catch(() => { ready = null; return false; }));
  }
  const onLine = () => { if (!asked || gone || muted) return; misses = 0; bank.again(); load(); };

  // ---------------------------------------------------------------- the context and its moods
  function build(c) {
    ctx = c;
    chain = createChain(ctx, seed); voices = createVoices(ctx, bank, chain, rnd); scene = createScene({ chain, voices, rnd, wantPlace });
    for (const k in own) chain.own[k].value = own[k];
    for (const fn of waiting.splice(0)) tell(fn);
  }
  const tell = (fn) => { try { fn(); } catch (e) { console.error(e); } };
  function begin() {
    if (ctx || gone || failed || !(context ?? Context)) return;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* only newer iPhones have it */ }
    let c = null; try { c = context ?? new Context({ latencyHint: 'interactive' }); build(c); } catch { failed = true; ctx = chain = voices = scene = null; if (c && !context) call(c, 'close'); return; }       // no second try: phones allow only a few contexts
    ctx.addEventListener?.('statechange', () => { if (wanted() && ctx.state !== 'closed' && ctx.state !== 'running') sync(); });
    const s = ctx.createBufferSource(); s.buffer = ctx.createBuffer(1, 1, 22050); s.connect(ctx.destination); s.start(0);       // iPhones open up at the first sound started by a finger
  }
  function arm(yes) {                                    // after a phone call or a locked screen only a new touch may start the sound again
    if (yes === armed || !page) return; armed = yes;
    for (const t of TOUCHES) globalThis[yes ? 'addEventListener' : 'removeEventListener'](t, sync, true);
  }
  function sync() {
    clearTimeout(timer); if (!ctx || offline || gone) return;
    level(ctx.currentTime);
    if (!wanted()) { arm(false); timer = setTimeout(() => { if (!wanted() && ctx.state === 'running') { asleep = true; call(ctx, 'suspend'); } }, FADE * 4600); return; }
    if (ctx.state === 'running' && !asleep) { arm(false); return; }                                            // while it is falling asleep it still says "running"
    asleep = false; arm(true); call(ctx, 'resume').then(() => { if (ctx.state === 'running') arm(false); });
  }
  const onHide = () => { hidden = page.hidden; sync(); };
  if (!offline) { page?.addEventListener('visibilitychange', onHide); globalThis.addEventListener?.('online', onLine); }
  if (offline) { try { build(context); } catch { ctx = null; } }
  const playing = () => ctx && !gone && (offline || (ctx.state === 'running' && wanted()));

  return {
    unlock() { touched = true; if (!muted) begin(); sync(); },
    load,
    update(dt, S, at) {
      if (!playing()) return;
      const step = Number.isFinite(dt) ? Math.min(0.25, Math.max(0, dt)) : 0, when = Number.isFinite(at) ? at : offline ? clock + step : ctx.currentTime + AHEAD;
      clock = Math.max(clock, when, 0); scene.step(step, S, clock); level(clock);
    },
    letter(kind = 'letter', at) {
      if (!playing()) return; const when = Number.isFinite(at) ? Math.max(0, at) : offline ? clock : ctx.currentTime + AHEAD, end = kind === 'end'; if (when < written + 0.04) return;
      if (voices.shot(end ? 'cabin.return' : 'cabin.key', when, { gain: dB(rnd.between(-2, 2)), rate: rnd.between(0.96, 1.04), pan: 0.12, most: 3, rank: 0 })) written = when;
    },
    pause(on = true) { paused = !!on; sync(); },
    mute(on = true) { muted = !!on; if (!muted) { if (touched) begin(); if (asked) load(); } sync(); },
    // A new level glides there from wherever the old one is, so that a slider dragged to and fro never clicks.
    setLevel(which, v, at) {
      if (!Object.hasOwn(own, which) || !Number.isFinite(v) || taper(v) === own[which]) return; own[which] = taper(v); if (!chain || gone) return;
      chain.own[which].setTargetAtTime(own[which], Number.isFinite(at) ? Math.max(0, at) : offline ? clock : ctx.currentTime, TURN);
    },
    get muted() { return muted; }, get context() { return ctx; }, get music() { return chain?.music ?? null; },
    onready(fn) { if (gone || typeof fn !== 'function') return; if (chain) tell(fn); else waiting.push(fn); },
    stats() {
      const v = voices?.stats(clock) ?? { loops: [], loopNodes: 0, shots: 0, played: 0 }, b = bank.stats();
      return { state: ctx?.state ?? 'none', place: scene?.place ?? null, muted, paused, nodes: (chain?.count ?? 0) + v.loopNodes, loops: v.loops, shots: v.shots, played: v.played, megabytes: +(b.bytes / 1048576).toFixed(1), files: b.files };
    },
    dispose() {
      if (gone) return; gone = true; clearTimeout(timer); clearTimeout(retry); arm(false); page?.removeEventListener('visibilitychange', onHide); globalThis.removeEventListener?.('online', onLine);
      voices?.stop(clock); chain?.dispose(); bank.dispose(); if (ctx && !context) call(ctx, 'close');
    },
  };
}
