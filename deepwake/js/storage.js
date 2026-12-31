// storage.js — tiny localStorage wrapper for DEEPWAKE (settings + best times).
// Every storage access is wrapped in try/catch: Safari private mode, blocked site data, quota errors or a missing
// `localStorage` all degrade to an in-memory copy, so the game keeps working (it just forgets on reload).

const KEY = 'deepwake.v1';
const QUALITIES = ['auto', 'low', 'med', 'high'];
const DIFFICULTIES = ['easy', 'normal', 'hard'];
const CAM_MODES = ['chase', 'near', 'cockpit'];

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

function prefersReducedMotion() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
}

function defaultSettings() {
  return {
    quality: 'auto', difficulty: 'normal', music: 0.7, sfx: 0.9, muted: false,
    reduceMotion: prefersReducedMotion(), invertY: false, touchSize: 1, showFps: false,
    lastTrack: 0,                     // UI convenience: last selected circuit index
    camMode: 'chase',                 // camera.js: 'chase' | 'near' | 'cockpit'
    hints: 0,                         // number of races that already showed the first-time control hint
    flowTips: 0,                      // number of races that already showed the "boost to cash in flow" hint
  };
}

/** Coerce arbitrary parsed JSON into a valid settings object (unknown keys are dropped, bad values fall back). */
function sanitizeSettings(src, base) {
  const s = Object.assign({}, base);
  if (!src || typeof src !== 'object') return s;
  if (QUALITIES.includes(src.quality)) s.quality = src.quality;
  if (DIFFICULTIES.includes(src.difficulty)) s.difficulty = src.difficulty;
  if (isNum(src.music)) s.music = clamp(src.music, 0, 1);
  if (isNum(src.sfx)) s.sfx = clamp(src.sfx, 0, 1);
  if (typeof src.muted === 'boolean') s.muted = src.muted;
  if (typeof src.reduceMotion === 'boolean') s.reduceMotion = src.reduceMotion;
  if (typeof src.invertY === 'boolean') s.invertY = src.invertY;
  if (isNum(src.touchSize)) s.touchSize = clamp(src.touchSize, 0.6, 1.6);
  if (typeof src.showFps === 'boolean') s.showFps = src.showFps;
  if (isNum(src.lastTrack)) s.lastTrack = clamp(Math.floor(src.lastTrack), 0, 99);
  if (CAM_MODES.includes(src.camMode)) s.camMode = src.camMode;
  if (isNum(src.hints)) s.hints = clamp(Math.floor(src.hints), 0, 99);
  if (isNum(src.flowTips)) s.flowTips = clamp(Math.floor(src.flowTips), 0, 99);
  return s;
}

function sanitizeBest(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const id of Object.keys(src)) {
    const b = src[id];
    if (!b || typeof b !== 'object') continue;
    const time = isNum(b.time) && b.time > 0 ? b.time : null;
    const lap = isNum(b.lap) && b.lap > 0 ? b.lap : null;
    if (time !== null || lap !== null) out[id] = { time, lap };
  }
  return out;
}

let cache = null;            // in-memory copy, always authoritative after first load

function readRaw() {
  try {
    const txt = window.localStorage.getItem(KEY);
    return txt ? JSON.parse(txt) : null;
  } catch (e) { return null; }
}

function writeRaw(data) {
  try { window.localStorage.setItem(KEY, JSON.stringify(data)); return true; } catch (e) { return false; }
}

export const storage = {
  /** Load (and cache) the full data blob: { v, settings, best }. Never throws. */
  load() {
    if (cache) return cache;
    const raw = readRaw();
    cache = {
      v: 1,
      settings: sanitizeSettings(raw && raw.settings, defaultSettings()),
      best: sanitizeBest(raw && raw.best),
    };
    return cache;
  },

  /** Persist a data blob (also becomes the in-memory copy). Returns true if it reached localStorage. */
  save(data) {
    if (data && typeof data === 'object') {
      cache = {
        v: 1,
        settings: sanitizeSettings(data.settings, defaultSettings()),
        best: sanitizeBest(data.best),
      };
    }
    return writeRaw(this.load());
  },

  /** A copy of the current settings (mutating it does nothing; use setSettings). */
  getSettings() { return Object.assign({}, this.load().settings); },

  /** Merge a patch into settings, persist, and return the new settings copy. */
  setSettings(patch) {
    const d = this.load();
    d.settings = sanitizeSettings(Object.assign({}, d.settings, patch || {}), defaultSettings());
    writeRaw(d);
    return this.getSettings();
  },

  /** Best total race time / best lap for a circuit id -> { time, lap } | null. */
  getBest(trackId) {
    const b = this.load().best[trackId];
    return b ? { time: b.time, lap: b.lap } : null;
  },

  /** Record a result. time = total race time (s), lap = best lap (s); either may be null/NaN. -> { newBest, newLap } */
  submit(trackId, { time, lap } = {}) {
    const d = this.load();
    const cur = d.best[trackId] || { time: null, lap: null };
    let newBest = false, newLap = false;
    if (isNum(time) && time > 0 && (cur.time === null || time < cur.time)) { cur.time = time; newBest = true; }
    if (isNum(lap) && lap > 0 && (cur.lap === null || lap < cur.lap)) { cur.lap = lap; newLap = true; }
    if (newBest || newLap) { d.best[trackId] = cur; writeRaw(d); }
    return { newBest, newLap };
  },

  /** Medal for a total race time against trackDef.lapTimes -> 'gold' | 'silver' | 'bronze' | null. */
  medal(trackId, time, trackDef) {
    const t = trackDef && trackDef.lapTimes;
    if (!t || !isNum(time) || time <= 0) return null;
    if (time <= t.gold) return 'gold';
    if (time <= t.silver) return 'silver';
    if (time <= t.bronze) return 'bronze';
    return null;
  },
};

export default storage;
