// Sound as the pilot hears it: through the hull, in the cabin and over the headset. What the page holds on to is this small part; the
// rest (audio_live.js) is fetched by load(), once the picture is up. Until then, and if it never comes, everything here simply stays
// silent: nothing about the sound can keep the game from starting. No function here ever throws.
//   const audio = createAudio(); audio.load();        audio.unlock() inside a tap or key press;        audio.update(dt, S) every frame
// Music: audio.onready(() => player.connect(audio.music)). It bypasses the cockpit, is ducked here, and obeys mute and pause.
// Words that write themselves on a display: audio.letter() for each letter, audio.letter('end') for each finished line.
// The player's own levels: audio.setLevel('music' or 'effects', 0 to 100); audio.levels. Kept on the device like the mute.
export const WAITS = [2, 5, 15, 30];                     // seconds until a failed download is asked for again; the last one goes on for ever
const KEY = 'wormhole.mute', LEVELS = 'wormhole.levels', FULL = { music: 100, effects: 100 };
const level = (v, or = 100) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(100, Math.max(0, v))) : or);
export const memory = {
  get muted() { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }, set muted(v) { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* private window */ } },
  get levels() { try { const v = JSON.parse(localStorage.getItem(LEVELS)); return { music: level(v?.music), effects: level(v?.effects) }; } catch { return { ...FULL }; } },
  set levels(v) { try { localStorage.setItem(LEVELS, JSON.stringify(v)); } catch { /* private window */ } },
};
// A level as a gain. Loudness grows with about the 0.6th power of the sound pressure, so this makes the slider even in loudness: 50 is
// 10 dB down, which sounds about half as loud; 100 is the mix exactly as it was made, and 0 is silence.
export const taper = (v) => (v > 0 ? Math.min(1, v / 100) ** (1 / 0.6) : 0);

export function createAudio(options = {}) {
  const offline = typeof options.context?.startRendering === 'function', waiting = [];
  let live = null, coming = null, touched = false, paused = false, muted = !offline && memory.muted, gone = false, misses = 0, retry = 0;
  const levels = offline ? { ...FULL } : memory.levels;
  const soon = () => { clearTimeout(retry); if (!gone) retry = setTimeout(load, 1000 * WAITS[Math.min(misses++, WAITS.length - 1)]); };
  function load() {
    if (gone) return Promise.resolve(false);
    return (coming ??= import(misses ? `./audio_live.js?${misses}` : './audio_live.js').then(({ createLive }) => {      // some browsers never ask twice for the same address
      if (gone) return null; const a = createLive({ ...options, levels }); a.pause(paused); if (a.muted !== muted) a.mute(muted);
      for (const fn of waiting.splice(0)) a.onready(fn); if (touched) a.unlock(); return (live = a);
    }, () => { coming = null; if (!offline) soon(); return null; })).then((a) => a?.load() ?? false).catch(() => false);
  }
  return {
    load,
    unlock() { touched = true; live?.unlock(); },
    update(dt, S, at) { live?.update(dt, S, at); },
    letter(kind, at) { live?.letter(kind, at); },
    pause(on = true) { paused = !!on; live?.pause(paused); },
    mute(on = true) { muted = !!on; if (!offline) memory.muted = muted; live?.mute(muted); },
    setLevel(which, v, at) { if (!Object.hasOwn(levels, which)) return; levels[which] = level(v, levels[which]); if (!offline) memory.levels = levels; live?.setLevel(which, levels[which], at); },
    get levels() { return { ...levels }; },
    get muted() { return muted; }, get context() { return live?.context ?? options.context ?? null; }, get music() { return live?.music ?? null; },
    onready(fn) { if (live) live.onready(fn); else if (!gone && typeof fn === 'function') waiting.push(fn); },
    stats: () => live?.stats() ?? { state: 'none', place: null, muted, paused, nodes: 0, loops: [], shots: 0, played: 0, megabytes: 0, files: [] },
    dispose() { gone = true; clearTimeout(retry); live?.dispose(); live = null; },
  };
}
