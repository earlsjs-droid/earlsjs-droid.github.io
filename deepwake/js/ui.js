// ui.js — DEEPWAKE DOM interface: title / circuit select / settings / loading / HUD / pause / results.
//
//   const ui = createUI({ root, tracks: TRACKS, storage, handlers });
//
// Handlers the UI calls (all optional, provided by main.js):
//   onPlay({ trackIndex, difficulty, quality /* 'auto'|0|1|2 */ })   onResume()   onRestart()   onQuit()
//   onSettingsChanged(settings)   onMenuSound(name)   onPause()  <- NEW: HUD pause button (also fires window event 'deepwake:pause')
//
// Design rules: HUD is dark-glass without backdrop-filter (cheap on phones); menus may blur.  updateHUD() is called every
// frame, so it only touches the DOM when a displayed value actually changes (cached refs, text-node writes, transforms).

import { soClose, fmtGap, ordinal, MEDAL_NAME } from './so_close.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  star: '<svg class="dw-star" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1.8l3 6.6 7.2.8-5.4 4.8 1.5 7.1L12 17.6 5.7 21.1l1.5-7.1L1.8 9.2 9 8.4z"/></svg>',
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8zm8.2 4.4-.1-2 2-1.5-2-3.5-2.3.9-1.7-1-.4-2.5h-4l-.4 2.5-1.7 1-2.3-.9-2 3.5 2 1.5-.1 2 .1 0-2 1.5 2 3.5 2.3-.9 1.7 1 .4 2.5h4l.4-2.5 1.7-1 2.3.9 2-3.5-2-1.5z" fill-rule="evenodd" opacity=".95"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="4.5" width="4" height="15" rx="1.2"/><rect x="14" y="4.5" width="4" height="15" rx="1.2"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 4.5v15l12-7.5z"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>',
  restart: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4v4.5H9" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>',
  menu: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 5l8 7-8 7zM13 5l8 7-8 7z"/></svg>',
  up: '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 1.5 11 10H1z"/></svg>',
  down: '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 10.5 1 2h10z"/></svg>',
  medal: (kind) => '<svg class="dw-medal-svg" viewBox="0 0 32 40" aria-hidden="true" focusable="false">' +
    '<path d="M8 1h6l3.2 11-6.4 2.2z" fill="#ff5d8f"/><path d="M24 1h-6l-3.2 11 6.4 2.2z" fill="#38b6ff"/>' +
    '<circle cx="16" cy="25" r="12.5" fill="url(#dwg-' + kind + ')" stroke="rgba(255,255,255,.55)" stroke-width="1"/>' +
    '<circle cx="16" cy="25" r="8.6" fill="none" stroke="rgba(0,0,0,.22)" stroke-width="1.4"/>' +
    '<path d="M16 18.4l2 4.3 4.6.5-3.4 3.1 1 4.6-4.2-2.4-4.2 2.4 1-4.6-3.4-3.1 4.6-.5z" fill="rgba(255,255,255,.92)"/></svg>',
};

const DEFS_SVG =
  '<svg class="dw-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>' +
  '<linearGradient id="dwg-gold" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#fff2b0"/><stop offset=".5" stop-color="#ffc83a"/><stop offset="1" stop-color="#d4801a"/></linearGradient>' +
  '<linearGradient id="dwg-silver" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#c8dae6"/><stop offset="1" stop-color="#84a0b2"/></linearGradient>' +
  '<linearGradient id="dwg-bronze" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#ffd7b0"/><stop offset=".5" stop-color="#e48f55"/><stop offset="1" stop-color="#9c5226"/></linearGradient>' +
  '</defs></svg>';

// Loading tips. Control-specific ones depend on the active input device, so every tip is accurate for what the player holds.
const TIPS_COMMON = [
  'Fly through boost rings for an instant surge of speed.',
  'Pearls fill your boost meter. Weave through the arcs to collect them.',
  'Tuck in behind a rival to draft, then slingshot past.',
  'Skim past an obstacle without touching it for a NEAR MISS. Passing a rival close does it too.',
  'Rings and near misses build FLOW. Boost to cash it in, but a hit or a missed ring loses it all.',
  'Scraping the corridor wall bleeds speed. Hold a clean line.',
  'Boost drains fast. Save it for the long straights.',
  'Obstacles stall your craft. Look ahead and pick a lane early.',
  'Medals are awarded on 3-lap races.',
];
const TIPS_BY_INPUT = {
  kb: ['Hold Shift to brake into tight chicanes, then boost out of the exit.', 'Hold R for a moment to restart the race.', 'Press C to switch between chase, close and cockpit cameras.'],
  touch: ['Hold BRAKE into tight chicanes, then boost out of the exit.', 'To start over, pause and choose Restart.'],
  pad: ['Hold B or the left trigger to brake into tight chicanes, then boost out of the exit.', 'Hold the Back button for a moment to restart the race.', 'Press Y to switch between chase, close and cockpit cameras.'],
};

// Controls legend (one list per input device; CSS shows the one matching the active device). Used by the pause menu and the settings screen.
const LEGEND_HTML =
  '<div class="dw-legend" role="group" aria-label="Controls">' +
    '<ul class="lg lg--kb">' +
      '<li><span class="lg-k"><kbd>&larr;</kbd><kbd>&rarr;</kbd><kbd>&uarr;</kbd><kbd>&darr;</kbd><i>or</i><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span><span class="lg-v">Steer</span></li>' +
      '<li><span class="lg-k"><kbd>Space</kbd></span><span class="lg-v">Boost</span></li>' +
      '<li><span class="lg-k"><kbd>Shift</kbd></span><span class="lg-v">Brake</span></li>' +
      '<li><span class="lg-k"><kbd>C</kbd></span><span class="lg-v">Camera</span></li>' +
      '<li><span class="lg-k"><kbd>R</kbd> hold</span><span class="lg-v">Restart</span></li>' +
      '<li><span class="lg-k"><kbd>P</kbd><i>or</i><kbd>Esc</kbd></span><span class="lg-v">Pause</span></li>' +
      '<li><span class="lg-k"><kbd>M</kbd></span><span class="lg-v">Mute</span></li>' +
    '</ul>' +
    '<ul class="lg lg--touch">' +
      '<li><span class="lg-v">Drag the left side to steer</span></li>' +
      '<li><span class="lg-v">Hold BOOST to speed up</span></li>' +
      '<li><span class="lg-v">Hold BRAKE to slow down</span></li>' +
    '</ul>' +
    '<ul class="lg lg--pad">' +
      '<li><span class="lg-k"><kbd>L-stick</kbd></span><span class="lg-v">Steer</span></li>' +
      '<li><span class="lg-k"><kbd>A</kbd><i>or</i><kbd>RT</kbd></span><span class="lg-v">Boost</span></li>' +
      '<li><span class="lg-k"><kbd>B</kbd><i>or</i><kbd>LT</kbd></span><span class="lg-v">Brake</span></li>' +
      '<li><span class="lg-k"><kbd>Y</kbd></span><span class="lg-v">Camera</span></li>' +
      '<li><span class="lg-k"><kbd>Start</kbd></span><span class="lg-v">Pause</span></li>' +
      '<li><span class="lg-k"><kbd>Back</kbd> hold</span><span class="lg-v">Restart</span></li>' +
    '</ul>' +
  '</div>';

const FALLBACK_BIOME = {
  shallows: { near: '#43dbe0', far: '#0a5f86', accent: '#ffd166', glow: '#38f2ff' },
  fleet: { near: '#2e8fb0', far: '#06223a', accent: '#ffb347', glow: '#5fe3c8' },
  trench: { near: '#0b3b63', far: '#010813', accent: '#ff8a3d', glow: '#ff3df0' },
};

const QUALITY_TO_PLAY = { auto: 'auto', low: 0, med: 1, high: 2 };

// ---------------------------------------------------------------------------------------------------- helpers
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ordParts(n) {
  const k = n % 100;
  const suf = k >= 11 && k <= 13 ? 'TH' : (['TH', 'ST', 'ND', 'RD'][n % 10] || 'TH');
  return { n, suf };
}

/** Race time -> "m:ss.cc" (fixed 7 chars, minutes clamped to 9). Non-finite -> "-:--.--". */
function fmtTime(t) {
  if (!(t >= 0) || !Number.isFinite(t)) return '-:--.--';
  const cs = Math.min(Math.floor(t * 100), 9 * 6000 + 5999);
  const m = Math.floor(cs / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return m + ':' + (s < 10 ? '0' : '') + s + '.' + (c < 10 ? '0' : '') + c;
}
/** Same but without the fixed-width clamp, for static text (menus/results). */
// medal ladder on the results screen: slow (left) to fast (right), medal ticks, your previous best, and this run
function ladderHTML(L) {
  const pct = (x) => (Math.round(x * 1000) / 10) + '%';
  const short = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + (Math.abs(s - Math.round(s)) < 1e-6 ? Math.round(s) : s.toFixed(1)); };
  let h = '<span class="res-ladder' + (L.you.off < 0 ? ' is-off' : '') + '" aria-hidden="true"><span class="lad-rail"><i class="lad-gold" style="left:' + pct(L.marks[2].x) + '"></i>' +
    '<i class="lad-fill" style="width:' + pct(L.you.x) + '"></i></span>';
  // the PB label shares the row under the rail with the medal times: a medal time right under it gives way
  for (const m of L.marks) h += '<i class="lad-tick k-' + m.key + '" style="left:' + pct(m.x) + '">' + (L.pb && Math.abs(L.pb.x - m.x) < 0.12 ? '' : '<span>' + short(m.t) + '</span>') + '</i>';
  if (L.pb) h += '<i class="lad-pb" style="left:' + pct(L.pb.x) + '"><span>PB</span></i>';
  return h + '<i class="lad-you" style="left:' + pct(L.you.x) + '"></i></span>';
}

function closeSpeech(sc) {
  const sec = (g) => g.toFixed(2) + ' seconds';
  let t = '';
  if (sc.place && sc.place.kind === 'behind') t += '. ' + sec(sc.place.gap) + ' from ' + (sc.place.target === 1 ? 'the win' : ordinal(sc.place.target));
  if (sc.place && sc.place.kind === 'won') t += '. Won by ' + sec(sc.place.gap);
  if (sc.medal && sc.medal.next) t += '. ' + sec(sc.medal.gap) + ' from ' + MEDAL_NAME[sc.medal.next];
  if (sc.best && sc.best.kind === 'off') t += '. ' + sec(sc.best.gap) + ' off your best';
  return t;
}

function fmtTimeLong(t) {
  if (!(t >= 0) || !Number.isFinite(t)) return '--:--.--';
  const cs = Math.floor(t * 100);
  const m = Math.floor(cs / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return m + ':' + (s < 10 ? '0' : '') + s + '.' + (c < 10 ? '0' : '') + c;
}

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

function starsHtml(n, total = 3) {
  let h = '';
  for (let i = 0; i < total; i++) h += '<span class="dw-starw' + (i < n ? ' on' : '') + '">' + ICONS.star + '</span>';
  return h;
}

/** Fixed-cell digit readout: each glyph sits in a constant-width slot so numerals never jitter as values change. */
function makeDigits(pattern) {
  const wrap = el('span', 'dg-wrap');
  const cells = [];
  for (const ch of pattern) {
    const s = el('span', /[0-9]/.test(ch) ? 'dg' : 'dg-sep');
    const t = document.createTextNode(ch);
    s.appendChild(t);
    wrap.appendChild(s);
    cells.push({ s, t, v: ch, ghost: false });
  }
  return {
    el: wrap,
    cells,
    /** str must have the same length as the pattern */
    set(str) {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i], ch = str.charCodeAt(i) ? str[i] : ' ';
        if (c.v !== ch) { c.v = ch; c.t.nodeValue = ch; }
      }
    },
    /** zero-padded integer; leading zeros are drawn as dim "ghost" digits like a dashboard */
    setInt(n) {
      let v = Math.max(0, Math.round(n));
      for (let i = cells.length - 1; i >= 0; i--) {
        const d = v % 10; v = (v - d) / 10;
        const c = cells[i], ch = String.fromCharCode(48 + d);
        if (c.v !== ch) { c.v = ch; c.t.nodeValue = ch; }
        const ghost = v === 0 && d === 0 && i < cells.length - 1;
        if (c.ghost !== ghost) { c.ghost = ghost; c.s.classList.toggle('is-ghost', ghost); }
      }
    },
  };
}

function setText(node, state, key, value) {
  if (state[key] !== value) { state[key] = value; node.nodeValue = value; }
}

// ---------------------------------------------------------------------------------------------------- createUI
export function createUI({ root, tracks = [], storage, handlers = {} }) {
  const doc = document;
  const docEl = doc.documentElement;
  const hnd = handlers || {};
  let destroyed = false;
  const cleanups = [];
  const listen = (t, type, fn, opts) => { t.addEventListener(type, fn, opts); cleanups.push(() => t.removeEventListener(type, fn, opts)); };

  docEl.setAttribute('data-booted', '1');
  root.classList.add('dw-ui');
  root.innerHTML = '';
  root.insertAdjacentHTML('beforeend', DEFS_SVG);

  // ------------------------------------------------------------------ settings state
  let settings = storage.getSettings();
  const touchRootEl = doc.getElementById('dw-touch');

  function applySettingsToDom() {
    docEl.setAttribute('data-rm', settings.reduceMotion ? '1' : '0');
    docEl.style.setProperty('--dw-touch-scale', String(clamp(Number(settings.touchSize) || 1, 0.6, 1.6)));
    fpsEl.hidden = !settings.showFps;
  }

  function patchSettings(patch, notify = true) {
    settings = storage.setSettings(patch);
    applySettingsToDom();
    if (notify && hnd.onSettingsChanged) { try { hnd.onSettingsChanged(Object.assign({}, settings)); } catch (e) { console.error(e); } }
    return settings;
  }

  // ------------------------------------------------------------------ sound hooks
  let lastHoverAt = 0;
  function sfx(name) {
    if (!hnd.onMenuSound) return;
    if (name === 'uiHover') { const t = performance.now(); if (t - lastHoverAt < 70) return; lastHoverAt = t; }
    try { hnd.onMenuSound(name); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ screens (DOM)
  const screens = {};
  const hudRoot = el('div', 'dw-hud');
  const layerCenter = el('div', 'dw-center');
  const fpsEl = el('div', 'dw-fps');
  fpsEl.hidden = true;
  fpsEl.setAttribute('aria-hidden', 'true');

  // ---- title -------------------------------------------------------
  const sTitle = el('section', 'dw-screen dw-title');
  sTitle.setAttribute('aria-label', 'DEEPWAKE main menu');
  sTitle.innerHTML =
    '<div class="dw-scrim"></div>' +
    '<div class="dw-title-grid">' +
      '<header class="dw-brand">' +
        '<h1 class="dw-logo" aria-label="Deepwake"><span class="dw-logo-a">DEEP</span><span class="dw-logo-b">WAKE</span></h1>' +
        '<svg class="dw-wake" viewBox="0 0 400 26" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
          '<defs><linearGradient id="dw-wk" x1="0" x2="1"><stop offset="0" stop-color="#ff5d8f"/><stop offset=".35" stop-color="#ffc23d"/><stop offset=".7" stop-color="#38f2ff"/><stop offset="1" stop-color="#38f2ff" stop-opacity="0"/></linearGradient></defs>' +
          '<path d="M0 5 L330 5 L318 9 L0 9z" fill="url(#dw-wk)"/><path d="M40 14 L300 14 L292 18 L40 18z" fill="url(#dw-wk)" opacity=".75"/><path d="M96 23 L250 23 L244 26 L96 26z" fill="url(#dw-wk)" opacity=".5"/>' +
        '</svg>' +
        '<p class="dw-sub"><i></i><span>ABYSS CIRCUIT</span><i></i></p>' +
      '</header>' +
      '<div class="dw-menu">' +
        '<button type="button" class="dw-btn dw-btn--primary dw-btn--race" data-act="race"><span class="dw-btn-in"><span class="dw-btn-main"><span class="dw-btn-label">RACE</span><span class="dw-btn-sub" data-ref="raceSub"></span></span><span class="dw-btn-ico">' + ICONS.play + '</span></span></button>' +
        '<button type="button" class="dw-btn dw-btn--ghost" data-act="settings"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.gear + '</span><span class="dw-btn-label">SETTINGS</span></span></button>' +
      '</div>' +
      '<div class="dw-picker">' +
        '<div class="dw-sect"><span>SELECT CIRCUIT</span></div>' +
        '<div class="dw-cards" role="radiogroup" aria-label="Circuit" data-ref="cards"></div>' +
        '<div class="dw-sect"><span>DIFFICULTY</span></div>' +
        '<div class="dw-chips" role="radiogroup" aria-label="Difficulty" data-ref="chips"></div>' +
      '</div>' +
    '</div>' +
    '<footer class="dw-fine">' +
      '<span class="dw-credit">A game by J.S. Earls</span>' +
      '<span class="dw-keys dw-keys--kb" aria-hidden="true"><kbd>&uarr;</kbd><kbd>&darr;</kbd><kbd>&larr;</kbd><kbd>&rarr;</kbd> Navigate <kbd>Enter</kbd> Select</span>' +
      '<span class="dw-keys dw-keys--pad" aria-hidden="true"><kbd>D-pad</kbd> Navigate <kbd>A</kbd> Select</span>' +
      '<span class="dw-made">Made with three.js</span>' +
    '</footer>';
  screens.title = sTitle;

  // ---- settings ----------------------------------------------------
  const sSettings = el('section', 'dw-screen dw-settings');
  sSettings.setAttribute('role', 'dialog');
  sSettings.setAttribute('aria-modal', 'true');
  sSettings.setAttribute('aria-labelledby', 'dw-set-h');
  sSettings.innerHTML =
    '<div class="dw-scrim dw-scrim--full"></div>' +
    '<div class="dw-panel dw-glass dw-panel--settings">' +
      '<header class="dw-panel-head"><h2 id="dw-set-h" class="dw-h2">SETTINGS</h2>' +
        '<button type="button" class="dw-btn dw-btn--icon" data-act="back" aria-label="Close settings"><span class="dw-btn-in">' + ICONS.close + '</span></button></header>' +
      '<div class="dw-panel-body dw-scroll">' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-q">Graphics quality<small>Auto adapts to your device</small></div>' +
          '<div class="dw-seg" role="radiogroup" aria-labelledby="dw-l-q" data-set="quality">' +
            '<button type="button" role="radio" data-v="auto"><span>AUTO</span></button><button type="button" role="radio" data-v="low"><span>LOW</span></button><button type="button" role="radio" data-v="med"><span>MED</span></button><button type="button" role="radio" data-v="high"><span>HIGH</span></button></div></div>' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-m">Music</div>' +
          '<div class="dw-slider"><input type="range" min="0" max="100" step="5" aria-labelledby="dw-l-m" data-set="music"><output></output></div></div>' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-s">Sound effects</div>' +
          '<div class="dw-slider"><input type="range" min="0" max="100" step="5" aria-labelledby="dw-l-s" data-set="sfx"><output></output></div></div>' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-mu">Mute all sound<small>Also on the M key</small></div>' +
          '<button type="button" class="dw-switch" role="switch" aria-labelledby="dw-l-mu" data-set="muted"><i></i><span class="dw-switch-txt"></span></button></div>' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-i">Invert vertical steering<small>Push up to dive</small></div>' +
          '<button type="button" class="dw-switch" role="switch" aria-labelledby="dw-l-i" data-set="invertY"><i></i><span class="dw-switch-txt"></span></button></div>' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-r">Reduce motion<small>Calmer camera, no streak effects</small></div>' +
          '<button type="button" class="dw-switch" role="switch" aria-labelledby="dw-l-r" data-set="reduceMotion"><i></i><span class="dw-switch-txt"></span></button></div>' +
        '<div class="dw-row dw-row--touch"><div class="dw-row-label" id="dw-l-t">Touch controls size<small>Stick and buttons</small></div>' +
          '<div class="dw-slider"><input type="range" min="70" max="140" step="5" aria-labelledby="dw-l-t" data-set="touchSize"><output></output></div></div>' +
        '<div class="dw-row"><div class="dw-row-label" id="dw-l-f">Show FPS</div>' +
          '<button type="button" class="dw-switch" role="switch" aria-labelledby="dw-l-f" data-set="showFps"><i></i><span class="dw-switch-txt"></span></button></div>' +
        '<div class="dw-help"><div class="dw-sect"><span>HOW TO PLAY</span></div>' +
          '<p>Race 3 laps against five rivals. Fly through boost rings for a speed surge and collect pearls to fill your boost meter. Walls and obstacles slow you down, so hold a clean line.</p>' +
          '<p>Rings and near misses (skimming an obstacle or a rival without touching it) build a FLOW bonus. Boost to cash it in. A hit or a missed ring loses it.</p>' +
          LEGEND_HTML +
        '</div>' +
      '</div>' +
      '<footer class="dw-panel-foot"><button type="button" class="dw-btn dw-btn--primary" data-act="back"><span class="dw-btn-in"><span class="dw-btn-label">DONE</span></span></button></footer>' +
    '</div>';
  screens.settings = sSettings;

  // ---- loading -----------------------------------------------------
  const sLoading = el('section', 'dw-screen dw-loading');
  sLoading.setAttribute('aria-live', 'polite');
  sLoading.setAttribute('aria-label', 'Loading');
  sLoading.innerHTML =
    '<div class="dw-scrim dw-scrim--full dw-scrim--loading"></div>' +
    '<div class="dw-load-wrap">' +
      '<div class="dw-logo dw-logo--sm" aria-hidden="true"><span class="dw-logo-a">DEEP</span><span class="dw-logo-b">WAKE</span></div>' +
      '<div class="dw-load-text" data-ref="lText">Loading</div>' +
      '<div class="dw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i class="dw-bar-fill" data-ref="lFill"></i><i class="dw-bar-shine"></i></div>' +
      '<div class="dw-load-pct" data-ref="lPct">0%</div>' +
      '<p class="dw-tip"><b>TIP</b><span data-ref="lTip"></span></p>' +
    '</div>';
  screens.loading = sLoading;

  // ---- pause -------------------------------------------------------
  const sPause = el('section', 'dw-screen dw-pause');
  sPause.setAttribute('role', 'dialog');
  sPause.setAttribute('aria-modal', 'true');
  sPause.setAttribute('aria-label', 'Paused');
  sPause.innerHTML =
    '<div class="dw-scrim dw-scrim--pause"></div>' +
    '<div class="dw-panel dw-glass dw-panel--pause">' +
      '<h2 class="dw-h2 dw-h2--big">PAUSED</h2>' +
      '<div class="dw-stack">' +
        '<button type="button" class="dw-btn dw-btn--primary" data-act="resume"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.play + '</span><span class="dw-btn-label">RESUME</span></span></button>' +
        '<button type="button" class="dw-btn dw-btn--ghost" data-act="restart"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.restart + '</span><span class="dw-btn-label">RESTART</span></span></button>' +
        '<button type="button" class="dw-btn dw-btn--ghost" data-act="settings"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.gear + '</span><span class="dw-btn-label">SETTINGS</span></span></button>' +
        '<button type="button" class="dw-btn dw-btn--danger" data-act="quit"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.menu + '</span><span class="dw-btn-label">QUIT TO MENU</span></span></button>' +
      '</div>' +
      LEGEND_HTML +
    '</div>';
  screens.pause = sPause;

  // ---- results -----------------------------------------------------
  const sResults = el('section', 'dw-screen dw-results');
  sResults.setAttribute('aria-label', 'Race results');
  sResults.innerHTML =
    '<div class="dw-scrim dw-scrim--full dw-scrim--results"></div>' +
    '<div class="dw-res-grid">' +
      '<div class="dw-res-hero" data-ref="resHero"></div>' +
      '<div class="dw-res-list dw-glass" data-ref="resList"></div>' +
      '<div class="dw-res-actions">' +
        '<button type="button" class="dw-btn dw-btn--primary" data-act="again"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.restart + '</span><span class="dw-btn-main"><span class="dw-btn-label">RACE AGAIN</span><span class="dw-btn-sub" data-ref="againSub"></span></span></span></button>' +
        '<button type="button" class="dw-btn dw-btn--ghost" data-act="next"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.next + '</span><span class="dw-btn-main"><span class="dw-btn-label">NEXT CIRCUIT</span><span class="dw-btn-sub" data-ref="nextSub"></span></span></span></button>' +
        '<button type="button" class="dw-btn dw-btn--ghost" data-act="menu"><span class="dw-btn-in"><span class="dw-btn-ico">' + ICONS.menu + '</span><span class="dw-btn-label">MENU</span></span></button>' +
      '</div>' +
    '</div>';
  screens.results = sResults;

  // ---- HUD ---------------------------------------------------------
  hudRoot.innerHTML =
    '<div class="hud-pos"><div class="hud-pos-main"><span class="hud-pn" data-ref="pn">1</span><span class="hud-ps"><sup class="hud-po" data-ref="po">ST</sup><span class="hud-pt" data-ref="pt">/6</span></span></div>' +
      '<div class="hud-lap"><span class="lbl">LAP</span><span class="hud-ln" data-ref="ln">1</span><span class="hud-lt" data-ref="lt">/3</span></div></div>' +
    '<div class="hud-time"><div class="hud-time-main"><span class="lbl">TIME</span><span class="hud-time-dg" data-ref="timeDg"></span></div>' +
      '<div class="hud-time-sub"><span class="hud-sub"><span class="lbl">LAP</span><span data-ref="lapDg"></span></span><span class="hud-sub hud-sub--best"><span class="lbl">BEST</span><span data-ref="bestDg"></span></span></div>' +
      '<div class="hud-gaps"><span class="gap gap--a is-off" data-ref="gapA"><span class="gap-ico">' + ICONS.up + '</span><span class="gap-v" data-ref="gapAv"></span></span>' +
        '<span class="gap gap--b is-off" data-ref="gapB"><span class="gap-ico">' + ICONS.down + '</span><span class="gap-v" data-ref="gapBv"></span></span></div></div>' +
    '<div class="hud-corner"><button type="button" class="hud-pause" tabindex="-1" aria-label="Pause">' + ICONS.pause + '</button>' +
      '<div class="hud-map" aria-hidden="true"><canvas data-ref="mapCv"></canvas></div></div>' +
    '<div class="hud-dock"><span class="hud-flow" data-ref="flowChip" aria-hidden="true"><span class="hud-flow-in"><span class="hud-flow-lbl">FLOW</span><b data-ref="flowN">\u00d70</b></span></span>' +
      '<div class="hud-speed"><span class="hud-speed-dg" data-ref="speedDg"></span><span class="hud-unit">KM/H</span></div>' +
      '<div class="hud-boost" data-ref="boostBox"><span class="lbl">BOOST</span><div class="hud-bar" role="progressbar" aria-label="Boost" aria-valuemin="0" aria-valuemax="100"><i class="hud-bar-fill" data-ref="boostFill"></i><i class="hud-bar-flow" data-ref="flowFill"></i><i class="hud-bar-seg"></i></div></div></div>' +
    '<div class="hud-wrong" data-ref="wrong" aria-hidden="true">WRONG WAY</div>';
  hudRoot.setAttribute('aria-label', 'Race HUD');

  layerCenter.innerHTML = '<div class="dw-flashes" aria-live="polite"></div><div class="dw-count" data-ref="count" aria-live="assertive"></div><div class="dw-sr" role="status" aria-live="polite" aria-atomic="true" data-ref="sr"></div>';

  root.append(sTitle, sSettings, sLoading, sPause, sResults, hudRoot, layerCenter, fpsEl);

  // ref lookup (data-ref) per container
  const refs = {};
  for (const c of [sTitle, sSettings, sLoading, sPause, sResults, hudRoot, layerCenter]) {
    for (const n of c.querySelectorAll('[data-ref]')) refs[n.dataset.ref] = n;
  }
  const flashesEl = layerCenter.querySelector('.dw-flashes');

  // Screen-reader announcements (visually hidden live region). Messages are keyed and coalesced so a pass-heavy lap never floods the queue.
  let srQ = [], srT = 0;
  function announce(key, text, delay = 700) {
    srQ = srQ.filter((m) => m.key !== key); srQ.push({ key, text });
    clearTimeout(srT);
    srT = setTimeout(() => { refs.sr.textContent = srQ.map((m) => m.text).join('. '); srQ = []; }, delay);
  }
  function announceClear() { clearTimeout(srT); srQ = []; refs.sr.textContent = ''; }

  // ------------------------------------------------------------------ HUD cached state
  const D = {
    speed: makeDigits('000'), time: makeDigits('0:00.00'), lap: makeDigits('0:00.00'), best: makeDigits('0:00.00'),
  };
  refs.speedDg.appendChild(D.speed.el);
  refs.timeDg.appendChild(D.time.el);
  refs.lapDg.appendChild(D.lap.el);
  refs.bestDg.appendChild(D.best.el);
  const hud = {
    lastSpeed: -1, lastTime: -1, lastLap: -1, lastBest: -2, lastBoost: -1, boosting: null, low: null, flowQ: -1, flowMode: -1, flowN: -1,
    pos: -1, racers: -1, lap: -1, laps: -1, gapA: -2, gapB: -2, wrong: null,
    posNode: document.createTextNode('1'), sufNode: document.createTextNode('ST'), ofNode: document.createTextNode('/6'),
    lapNode: document.createTextNode('1'), lapsNode: document.createTextNode('/3'),
    gapAnode: document.createTextNode(''), gapBnode: document.createTextNode(''),
    shown: false, touchBoostAt: -1,
  };
  refs.pn.textContent = ''; refs.pn.appendChild(hud.posNode);
  refs.po.textContent = ''; refs.po.appendChild(hud.sufNode);
  refs.pt.textContent = ''; refs.pt.appendChild(hud.ofNode);
  refs.ln.textContent = ''; refs.ln.appendChild(hud.lapNode);
  refs.lt.textContent = ''; refs.lt.appendChild(hud.lapsNode);
  refs.gapAv.textContent = ''; refs.gapAv.appendChild(hud.gapAnode);
  refs.gapBv.textContent = ''; refs.gapBv.appendChild(hud.gapBnode);
  D.speed.setInt(0); D.time.set('0:00.00'); D.lap.set('0:00.00'); D.best.set('-:--.--');

  const rm = () => !!settings.reduceMotion || docEl.getAttribute('data-rm') === '1';
  const canAnimate = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

  function pop(node, scale = 1.35, ms = 360) {
    if (!canAnimate || rm()) return;
    node.animate([{ transform: 'scale(' + scale + ')', filter: 'brightness(1.8)' }, { transform: 'scale(1)', filter: 'brightness(1)' }], { duration: ms, easing: 'cubic-bezier(.2,1.3,.4,1)' });
  }

  // ---- minimap
  const map = { cv: refs.mapCv, ctx: refs.mapCv.getContext('2d'), cache: null, ptsRef: null, bounds: null, w: 0, h: 0, dpr: 1, sc: 1, ox: 0, oy: 0, dirty: true };
  function sizeMap() {
    const r = map.cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (w !== map.w || h !== map.h || dpr !== map.dpr) {
      map.w = w; map.h = h; map.dpr = dpr; map.cv.width = w; map.cv.height = h; map.dirty = true;
    }
  }
  let mapRO = null;
  if (typeof ResizeObserver !== 'undefined') { mapRO = new ResizeObserver(sizeMap); mapRO.observe(map.cv); cleanups.push(() => mapRO.disconnect()); }
  listen(window, 'resize', sizeMap);

  function buildMapCache(mm) {
    const { pts, bounds } = mm;
    if (!pts || pts.length < 3 || !bounds) { map.cache = null; return; }
    const w = map.w, h = map.h, d = map.dpr;
    if (!map.cache) map.cache = doc.createElement('canvas');
    const cc = map.cache; cc.width = w; cc.height = h;
    const g = cc.getContext('2d');
    const bw = Math.max(1e-3, bounds.maxX - bounds.minX), bh = Math.max(1e-3, bounds.maxZ - bounds.minZ);
    const pad = Math.min(w, h) * 0.12;
    const sc = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
    map.sc = sc; map.ox = (w - bw * sc) / 2 - bounds.minX * sc; map.oy = (h - bh * sc) / 2 - bounds.minZ * sc;
    const path = new Path2D();
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i][0] * sc + map.ox, y = pts[i][1] * sc + map.oy;
      if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
    }
    path.closePath();
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,8,18,.75)'; g.lineWidth = 7.5 * d; g.stroke(path);
    g.strokeStyle = 'rgba(56,242,255,.30)'; g.lineWidth = 5.5 * d; g.stroke(path);
    g.strokeStyle = 'rgba(214,250,255,.95)'; g.lineWidth = 2.2 * d; g.stroke(path);
    // start / finish tick at pts[0], perpendicular to the direction of travel
    const a = pts[0], b = pts[Math.min(3, pts.length - 1)];
    const ax = a[0] * sc + map.ox, ay = a[1] * sc + map.oy;
    let dx = (b[0] - a[0]) * sc, dy = (b[1] - a[1]) * sc;
    const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
    g.strokeStyle = '#ffc23d'; g.lineWidth = 3 * d; g.lineCap = 'butt';
    g.beginPath(); g.moveTo(ax - dy * 6 * d, ay + dx * 6 * d); g.lineTo(ax + dy * 6 * d, ay - dx * 6 * d); g.stroke();
  }

  function drawMap(mm, tNow) {
    const g = map.ctx, w = map.w, h = map.h;
    if (!w) return;
    if (map.dirty || mm.pts !== map.ptsRef || mm.bounds !== map.bounds) {
      map.ptsRef = mm.pts; map.bounds = mm.bounds; map.dirty = false;
      buildMapCache(mm);
    }
    g.clearRect(0, 0, w, h);
    if (map.cache) g.drawImage(map.cache, 0, 0);
    const dots = mm.dots, bnd = mm.bounds;
    if (!dots || !bnd || !map.cache) return;
    const d = map.dpr;
    let player = null;
    for (let i = 0; i < dots.length; i++) {
      const dt = dots[i];
      if (dt.isPlayer) { player = dt; continue; }
      const x = dt.x * map.sc + map.ox, y = dt.z * map.sc + map.oy;
      g.beginPath(); g.arc(x, y, 3.6 * d, 0, 6.2832); g.fillStyle = 'rgba(0,8,18,.8)'; g.fill();
      g.beginPath(); g.arc(x, y, 2.6 * d, 0, 6.2832); g.fillStyle = dt.color || '#ff5d8f'; g.fill();
    }
    if (player) {
      const x = player.x * map.sc + map.ox, y = player.z * map.sc + map.oy;
      const pulse = rm() ? 0.5 : 0.5 + 0.5 * Math.sin(tNow * 0.005);
      g.beginPath(); g.arc(x, y, (7.5 + pulse * 3) * d, 0, 6.2832); g.fillStyle = 'rgba(56,242,255,' + (0.12 + 0.14 * (1 - pulse)).toFixed(3) + ')'; g.fill();
      g.beginPath(); g.arc(x, y, 5 * d, 0, 6.2832); g.fillStyle = '#ffffff'; g.fill();
      g.beginPath(); g.arc(x, y, 3.3 * d, 0, 6.2832); g.fillStyle = player.color || '#38f2ff'; g.fill();
    }
  }

  // ------------------------------------------------------------------ updateHUD (per frame)
  function updateHUD(h) {
    if (!h || !hud.shown) return;
    // speed (km/h)
    const kmh = Math.round((h.speed > 0 ? h.speed : 0) * 3.6);
    if (kmh !== hud.lastSpeed) { hud.lastSpeed = kmh; D.speed.setInt(Math.min(kmh, 999)); }
    // boost
    const boost = clamp(Number(h.boost) || 0, 0, 100);
    const bq = Math.round(boost * 2);                  // half-percent resolution
    if (bq !== hud.lastBoost) {
      hud.lastBoost = bq;
      refs.boostFill.style.transform = 'scaleX(' + (boost / 100).toFixed(3) + ')';
      const low = boost < 20;
      if (low !== hud.low) { hud.low = low; refs.boostBox.classList.toggle('is-low', low); }
      refs.boostFill.parentNode.setAttribute('aria-valuenow', String(Math.round(boost)));
      if (touchRootEl) touchRootEl.style.setProperty('--dw-boost', (boost / 100).toFixed(3));
    }
    // flow: the chain count chip, and its energy drawn after the meter's fill (striped while banked and at risk, solid once
    // cashed in and burning). The touch BOOST button's ring shows the same thing.
    const chain = h.flow | 0, bank = Math.max(0, Number(h.flowBank) || 0), burn = Math.max(0, Number(h.flowBurn) || 0);
    const mode = burn > 0.05 ? 2 : bank > 0.05 ? 1 : 0, extra = Math.min(mode === 2 ? burn : bank, 100 - boost);
    const fq = Math.round(extra * 2) * 1000 + bq;
    if (mode !== hud.flowMode) {
      hud.flowMode = mode;
      refs.boostBox.classList.toggle('has-bank', mode === 1); refs.boostBox.classList.toggle('has-burn', mode === 2);
      if (touchRootEl) { touchRootEl.classList.toggle('has-bank', mode === 1); touchRootEl.classList.toggle('has-burn', mode === 2); }
    }
    if (fq !== hud.flowQ) {
      hud.flowQ = fq;
      refs.flowFill.style.transform = 'translateX(' + boost.toFixed(1) + '%) scaleX(' + (Math.max(0, extra) / 100).toFixed(3) + ')';
      if (touchRootEl) touchRootEl.style.setProperty('--dw-flow', (Math.max(0, extra) / 100).toFixed(3));
    }
    if (chain !== hud.flowN) {
      const up = chain > hud.flowN && hud.flowN >= 0;
      hud.flowN = chain;
      if (chain > 0) refs.flowN.textContent = '\u00d7' + chain;     // at 0 the chip fades out still showing its last count
      refs.flowChip.classList.toggle('is-on', chain > 0);
      refs.flowChip.classList.toggle('is-hot', chain >= 8);
      if (up && chain > 0) pop(refs.flowChip, 1.3, 320);
    }
    const boosting = !!h.boosting;
    if (boosting !== hud.boosting) {
      hud.boosting = boosting;
      refs.boostBox.classList.toggle('is-boosting', boosting);
      hudRoot.classList.toggle('is-boosting', boosting);
      if (touchRootEl) touchRootEl.classList.toggle('is-boosting', boosting);
    }
    // lap & position
    const laps = h.laps | 0;
    const lap = Math.max(1, Math.min(laps > 0 ? laps : 99, h.lap | 0));     // h.lap is the 1-based lap being run
    if (lap !== hud.lap) { const prevLap = hud.lap; hud.lap = lap; hud.lapNode.nodeValue = String(lap); pop(refs.ln, 1.5, 420); if (prevLap > 0 && lap > prevLap) announce('lap', (lap === laps ? 'Final lap' : 'Lap ' + lap + ' of ' + laps), 300); }
    if (laps !== hud.laps) { hud.laps = laps; hud.lapsNode.nodeValue = '/' + laps; }
    const pos = h.position | 0, racers = h.racers | 0;
    if (pos !== hud.pos) {
      const prev = hud.pos;
      hud.pos = pos;
      const o = ordParts(Math.max(1, pos));
      hud.posNode.nodeValue = String(o.n); hud.sufNode.nodeValue = o.suf;
      hudRoot.dataset.pos = pos >= 1 && pos <= 3 ? String(pos) : 'x';
      if (prev > 0) { pop(refs.pn, pos < prev ? 1.55 : 1.15, 480); hudRoot.classList.toggle('pos-up', pos < prev); announce('pos', 'Position ' + pos + ' of ' + (racers || 6), 1100); }
    }
    if (racers !== hud.racers) { hud.racers = racers; hud.ofNode.nodeValue = '/' + racers; }
    // times (fixed-width digit cells; only recompute when the centisecond changes)
    const tc = Math.floor((h.time > 0 ? h.time : 0) * 100);
    if (tc !== hud.lastTime) { hud.lastTime = tc; D.time.set(fmtTime(tc / 100)); }
    const lc = Math.floor((h.lapTime > 0 ? h.lapTime : 0) * 100);
    if (lc !== hud.lastLap) { hud.lastLap = lc; D.lap.set(fmtTime(lc / 100)); }
    const bl = h.bestLap > 0 ? Math.floor(h.bestLap * 100) : -1;
    if (bl !== hud.lastBest) { hud.lastBest = bl; D.best.set(bl < 0 ? '-:--.--' : fmtTime(bl / 100)); refs.bestDg.parentNode.classList.toggle('is-empty', bl < 0); }
    // gaps to the cars ahead / behind
    const ga = h.gapAhead != null && h.gapAhead >= 0 ? Math.round(h.gapAhead * 100) : -1;
    if (ga !== hud.gapA) {
      hud.gapA = ga;
      refs.gapA.classList.toggle('is-off', ga < 0);
      if (ga >= 0) hud.gapAnode.nodeValue = (ga < 1000 ? (ga / 100).toFixed(2) : (ga / 100).toFixed(1)) + 's';
    }
    const gb = h.gapBehind != null && h.gapBehind >= 0 ? Math.round(h.gapBehind * 100) : -1;
    if (gb !== hud.gapB) {
      hud.gapB = gb;
      refs.gapB.classList.toggle('is-off', gb < 0);
      if (gb >= 0) hud.gapBnode.nodeValue = (gb < 1000 ? (gb / 100).toFixed(2) : (gb / 100).toFixed(1)) + 's';
    }
    // wrong way
    const wrong = !!h.wrongWay;
    if (wrong !== hud.wrong) { hud.wrong = wrong; refs.wrong.classList.toggle('is-on', wrong); }
    // minimap
    if (h.minimap) drawMap(h.minimap, performance.now());
  }

  // ------------------------------------------------------------------ title content (cards, chips)
  const cardsEl = refs.cards, chipsEl = refs.chips;
  let selTrack = clamp(settings.lastTrack | 0, 0, Math.max(0, tracks.length - 1));

  function trackStyle(td) {
    const fb = FALLBACK_BIOME[td.id] || FALLBACK_BIOME.shallows;
    const b = td.biome || {};
    const near = (b.water && b.water.near) || fb.near, far = (b.water && b.water.far) || fb.far;
    const accent = (b.palette && b.palette.accent) || fb.accent;
    const glow = (b.palette && (b.id === 'trench' ? b.palette.glowB : b.palette.glowA)) || fb.glow;
    return '--c1:' + near + ';--c2:' + far + ';--ac:' + accent + ';--gl:' + glow;
  }

  function buildCards() {
    cardsEl.innerHTML = '';
    tracks.forEach((td, i) => {
      const b = el('button', 'dw-card');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.dataset.i = String(i);
      b.setAttribute('style', trackStyle(td));
      b.innerHTML =
        '<span class="dw-card-art" aria-hidden="true"><span class="dw-card-num">' + String(i + 1).padStart(2, '0') + '</span></span>' +
        '<span class="dw-card-body"><span class="dw-card-name">' + esc(td.name) + '</span>' +
          '<span class="dw-stars" role="img" aria-label="Difficulty ' + (td.stars | 0) + ' of 3">' + starsHtml(td.stars | 0) + '</span>' +
          '<span class="dw-card-tag">' + esc(td.tagline || '') + '</span></span>' +
        '<span class="dw-card-rec"><span class="dw-rec-medal" data-r="medal"></span><span class="dw-rec-time" data-r="time"></span><span class="dw-rec-lbl">BEST</span></span>';
      cardsEl.appendChild(b);
    });
  }

  function refreshRecords() {
    const cards = cardsEl.children;
    for (let i = 0; i < tracks.length; i++) {
      const td = tracks[i], c = cards[i];
      if (!c) continue;
      const best = storage.getBest(td.id);
      const timeEl = c.querySelector('[data-r="time"]'), medEl = c.querySelector('[data-r="medal"]');
      if (best && best.time) {
        const m = storage.medal(td.id, best.time, td);
        timeEl.textContent = fmtTimeLong(best.time);
        medEl.innerHTML = m ? ICONS.medal(m) : '<span class="dw-medal-none"></span>';
        medEl.dataset.m = m || 'none';
        c.classList.add('has-best');
        c.setAttribute('aria-label', td.name + ', best time ' + fmtTimeLong(best.time) + (m ? ', ' + m + ' medal' : ''));
      } else {
        timeEl.textContent = 'NO TIME';
        medEl.innerHTML = '<span class="dw-medal-none"></span>';
        medEl.dataset.m = 'none';
        c.classList.remove('has-best');
        c.setAttribute('aria-label', td.name + ', no best time yet');
      }
    }
  }

  function buildChips() {
    chipsEl.innerHTML = '';
    for (const [id, label, bars] of [['easy', 'EASY', 1], ['normal', 'NORMAL', 2], ['hard', 'HARD', 3]]) {
      const b = el('button', 'dw-chip');
      b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.v = id;
      b.innerHTML = '<span class="dw-chip-bars" aria-hidden="true"><i></i><i></i><i></i></span><span class="dw-chip-lbl">' + label + '</span>';
      const bs = b.querySelectorAll('.dw-chip-bars i');
      for (let k = 0; k < bars; k++) bs[k].classList.add('on');
      chipsEl.appendChild(b);
    }
  }

  function syncPicker() {
    const cards = cardsEl.children;
    for (let i = 0; i < cards.length; i++) {
      const on = i === selTrack;
      cards[i].setAttribute('aria-checked', on ? 'true' : 'false');
      cards[i].classList.toggle('is-selected', on);
    }
    for (const c of chipsEl.children) {
      const on = c.dataset.v === settings.difficulty;
      c.setAttribute('aria-checked', on ? 'true' : 'false');
      c.classList.toggle('is-selected', on);
    }
    const td = tracks[selTrack];
    const dn = settings.difficulty.charAt(0).toUpperCase() + settings.difficulty.slice(1);
    refs.raceSub.textContent = td ? td.name + ' · ' + dn : '';
    sTitle.style.setProperty('--sel-ac', td ? (td.biome && td.biome.palette && td.biome.palette.accent) || '#38f2ff' : '#38f2ff');
    if (refs.nextSub) refs.nextSub.textContent = tracks.length ? tracks[(selTrack + 1) % tracks.length].name : '';
  }

  buildCards(); buildChips(); refreshRecords(); syncPicker();

  // ------------------------------------------------------------------ settings controls
  function syncSettingsControls() {
    settings = storage.getSettings();
    for (const seg of sSettings.querySelectorAll('.dw-seg')) {
      const key = seg.dataset.set;
      for (const b of seg.children) { const on = b.dataset.v === String(settings[key]); b.setAttribute('aria-checked', on ? 'true' : 'false'); b.classList.toggle('is-selected', on); }
    }
    for (const inp of sSettings.querySelectorAll('input[type=range]')) {
      const key = inp.dataset.set;
      const pct = Math.round((key === 'touchSize' ? settings[key] : settings[key]) * 100);
      inp.value = String(pct);
      paintSlider(inp);
    }
    for (const sw of sSettings.querySelectorAll('.dw-switch')) {
      const on = !!settings[sw.dataset.set];
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
      sw.classList.toggle('is-on', on);
      sw.querySelector('.dw-switch-txt').textContent = on ? 'ON' : 'OFF';
    }
  }
  function paintSlider(inp) {
    const min = +inp.min, max = +inp.max, v = +inp.value;
    inp.style.setProperty('--p', ((v - min) / (max - min) * 100).toFixed(1) + '%');
    const out = inp.parentNode.querySelector('output');
    if (out) out.textContent = v + '%';
    inp.setAttribute('aria-valuetext', v + ' percent');
  }

  // ------------------------------------------------------------------ screen manager
  let current = null;           // name of the open menu screen (title/settings/loading/pause/results) or null
  let settingsFrom = 'title';
  let openedAt = 0;
  let inputMode = '';          // '' until detected below so that the first setInputMode() always writes the data-input attribute (CSS keys on it)
  const MENU_NAMES = ['title', 'settings', 'loading', 'pause', 'results'];

  function setInputMode(m) { if (inputMode !== m) { inputMode = m; root.dataset.input = m; docEl.dataset.input = m; } }
  setInputMode(window.matchMedia && window.matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse');

  function removeBoot() {
    const b = doc.getElementById('dw-boot');
    if (!b || b.dataset.gone) return;
    b.dataset.gone = '1';
    b.classList.add('is-gone');
    setTimeout(() => { if (b.parentNode) b.parentNode.removeChild(b); }, 700);
  }

  function closeScreens(except) {
    for (const n of MENU_NAMES) {
      if (n === except) continue;
      const s = screens[n];
      if (s.classList.contains('is-open')) {
        s.classList.remove('is-open'); s.setAttribute('inert', ''); s.setAttribute('aria-hidden', 'true');
        if (n === 'loading') clearInterval(tipTimer);
      }
    }
  }

  function defaultFocus(name) {
    const s = screens[name];
    if (name === 'title') return s.querySelector('[data-act="race"]');
    if (name === 'results') return s.querySelector('[data-act="again"]');
    if (name === 'pause') return s.querySelector('[data-act="resume"]');
    if (name === 'settings') return s.querySelector('[data-set="quality"] .is-selected') || s.querySelector('.dw-seg button');
    return null;
  }

  function focusEl(e) {
    if (!e) return;
    try { e.focus({ preventScroll: true }); } catch (err) { e.focus(); }
  }

  function open(name, { focus = true } = {}) {
    if (destroyed) return;
    const s = screens[name];
    removeBoot();
    closeScreens(name);
    if (name === 'settings' && current && current !== 'settings') settingsFrom = current;
    const wasOpen = s.classList.contains('is-open');
    s.classList.add('is-open');
    s.removeAttribute('inert'); s.setAttribute('aria-hidden', 'false');
    current = name;
    root.dataset.screen = name;
    docEl.dataset.screen = name;
    if (!wasOpen) {
      openedAt = performance.now();
      if (name !== 'loading') sfx('uiOpen');
      if (name === 'title' && canAnimate && s.getAnimations) {        // replay the one-shot entrance animation each time the title returns
        for (const an of s.getAnimations({ subtree: true })) { if (an.animationName === 'dw-rise') { an.cancel(); an.play(); } }
      }
    }
    if (name === 'settings') syncSettingsControls();
    if (focus && name !== 'loading') {
      // wait a frame so the screen is laid out / visible before focusing
      requestAnimationFrame(() => { if (current === name && !destroyed) focusEl(defaultFocus(name)); });
    }
  }

  function closeAll() {
    closeScreens(null);
    current = null;
    delete root.dataset.screen; delete docEl.dataset.screen;
    const a = doc.activeElement;
    if (a && a !== doc.body && root.contains(a) && a.blur) a.blur();
  }

  // ------------------------------------------------------------------ actions
  function play(trackIndex) {
    const q = QUALITY_TO_PLAY[settings.quality];
    const payload = { trackIndex, difficulty: settings.difficulty, quality: q === undefined ? 'auto' : q };
    if (hnd.onPlay) hnd.onPlay(payload);
  }

  function locked() { return performance.now() - openedAt < 350; }   // swallow stray presses (e.g. a held boost key) right after a screen opens

  function act(name) {
    switch (name) {
      case 'race': sfx('uiClick'); patchSettings({ lastTrack: selTrack }, false); play(selTrack); break;
      case 'settings': sfx('uiClick'); open('settings'); break;
      case 'back': back(); break;
      case 'resume': sfx('uiClick'); closeAll(); if (hnd.onResume) hnd.onResume(); break;
      case 'restart': sfx('uiClick'); closeAll(); if (hnd.onRestart) hnd.onRestart(); break;
      case 'quit': sfx('uiBack'); closeAll(); if (hnd.onQuit) hnd.onQuit(); break;
      case 'again': sfx('uiClick'); closeAll(); if (hnd.onRestart) hnd.onRestart(); else if (hnd.onPlay) play(resultIndex); break;
      case 'next': { sfx('uiClick'); closeAll(); const n = tracks.length ? (resultIndex + 1) % tracks.length : 0; selTrack = n; patchSettings({ lastTrack: n }, false); syncPicker(); play(n); break; }
      case 'menu': sfx('uiBack'); closeAll(); if (hnd.onQuit) hnd.onQuit(); break;
      default: break;
    }
  }

  function back() {
    if (current === 'settings') { sfx('uiBack'); if (settingsFrom === 'pause') open('pause'); else open('title'); }
    else if (current === 'pause') { sfx('uiBack'); closeAll(); if (hnd.onResume) hnd.onResume(); }
  }

  let resultIndex = 0;

  // ------------------------------------------------------------------ pointer / click wiring (delegated)
  listen(root, 'click', (e) => {
    const t = e.target.closest ? e.target.closest('button, [data-act]') : null;
    if (!t || !root.contains(t)) return;
    if (t.classList.contains('hud-pause')) { t.blur(); doPause(); return; }
    if ((current === 'results' || current === 'pause') && locked() && t.dataset.act) return;
    if (t.dataset.act) { act(t.dataset.act); return; }
    if (t.classList.contains('dw-card')) { selTrack = +t.dataset.i; patchSettings({ lastTrack: selTrack }, false); syncPicker(); sfx('uiClick'); return; }
    if (t.classList.contains('dw-chip')) { patchSettings({ difficulty: t.dataset.v }); syncPicker(); sfx('uiClick'); return; }
    if (t.parentNode && t.parentNode.classList && t.parentNode.classList.contains('dw-seg')) {
      patchSettings({ [t.parentNode.dataset.set]: t.dataset.v }); syncSettingsControls(); sfx('uiClick'); return;
    }
    if (t.classList.contains('dw-switch')) {
      const key = t.dataset.set; patchSettings({ [key]: !settings[key] }); syncSettingsControls(); sfx('uiClick');
    }
  });

  listen(root, 'input', (e) => {
    const inp = e.target;
    if (!inp || inp.type !== 'range') return;
    paintSlider(inp);
    const key = inp.dataset.set;
    patchSettings({ [key]: (+inp.value) / 100 });
  });
  listen(root, 'change', (e) => { if (e.target && e.target.type === 'range') sfx('uiClick'); });

  // hover moves focus (mouse only) so keyboard/mouse share one "selected item"
  // (a resting pointer also gets pointerover whenever a menu appears or an item slides under it: those synthetic events carry the old
  //  coordinates and must neither steal keyboard/pad focus nor flip the input mode back to "mouse")
  let ptrX = -1, ptrY = -1;
  listen(window, 'pointermove', (e) => { if (e.pointerType === 'mouse') { ptrX = e.clientX; ptrY = e.clientY; } }, true);
  listen(root, 'pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    if (e.clientX === ptrX && e.clientY === ptrY) return;
    ptrX = e.clientX; ptrY = e.clientY;
    setInputMode('mouse');
    if (!current || current === 'loading') return;
    const t = e.target.closest ? e.target.closest('button, input[type=range]') : null;
    if (t && screens[current].contains(t) && doc.activeElement !== t) { focusEl(t); sfx('uiHover'); }
  });
  listen(window, 'pointerdown', (e) => { if (e.pointerType === 'touch' || e.pointerType === 'pen') setInputMode('touch'); }, true);

  // HUD pause button: never activated by keyboard (Space is boost!)
  const pauseBtn = hudRoot.querySelector('.hud-pause');
  const stopKey = (e) => { if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space') e.preventDefault(); };
  pauseBtn.addEventListener('keydown', stopKey); pauseBtn.addEventListener('keyup', stopKey);
  pauseBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  function doPause() {
    sfx('uiClick');
    if (hnd.onPause) { try { hnd.onPause(); } catch (e) { console.error(e); } }
    try { window.dispatchEvent(new CustomEvent('deepwake:pause')); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ keyboard + gamepad menu navigation
  const NAV_KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right' };

  function visibleFocusables(scr) {
    const out = [];
    for (const e of scr.querySelectorAll('button:not([disabled]), input:not([disabled])')) {
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push(e);
    }
    return out;
  }

  function navigate(dir) {
    if (!current || current === 'loading') return false;
    const scr = screens[current];
    const list = visibleFocusables(scr);
    if (!list.length) return false;
    const cur = doc.activeElement;
    if (!cur || !list.includes(cur)) { focusEl(defaultFocus(current) || list[0]); return true; }
    const r = cur.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let best = null, bestScore = Infinity;
    for (const e of list) {
      if (e === cur) continue;
      const b = e.getBoundingClientRect();
      const dx = b.left + b.width / 2 - cx, dy = b.top + b.height / 2 - cy;
      let prim, perp;
      if (dir === 'right') { if (dx <= 4) continue; prim = dx; perp = Math.abs(dy); }
      else if (dir === 'left') { if (dx >= -4) continue; prim = -dx; perp = Math.abs(dy); }
      else if (dir === 'down') { if (dy <= 4) continue; prim = dy; perp = Math.abs(dx); }
      else { if (dy >= -4) continue; prim = -dy; perp = Math.abs(dx); }
      const score = prim + perp * 2.4;
      if (score < bestScore) { bestScore = score; best = e; }
    }
    if (!best && (dir === 'up' || dir === 'down')) {   // wrap around vertically
      for (const e of list) {
        if (e === cur) continue;
        const b = e.getBoundingClientRect();
        const dy = b.top + b.height / 2 - cy, dx = Math.abs(b.left + b.width / 2 - cx);
        const score = (dir === 'down' ? dy : -dy) + dx * 2.4;      // most extreme in the opposite direction
        if (score < bestScore) { bestScore = score; best = e; }
      }
    }
    if (best) { focusEl(best); return true; }
    return false;
  }

  function onKeyDown(e) {
    if (!current && inputMode !== 'kb' && !destroyed && (NAV_KEYS[e.code] || e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'Escape' || e.code === 'KeyP')) setInputMode('kb');   // in-race key press: the pause legend shows keyboard keys
    if (destroyed || !current || current === 'loading') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code, key = e.key;
    const dir = NAV_KEYS[code];
    const onRange = e.target && e.target.type === 'range';
    if (dir) {
      if (onRange && (dir === 'left' || dir === 'right')) { setInputMode('kb'); e.stopPropagation(); return; }   // native slider adjust
      setInputMode('kb');
      if (navigate(dir)) { e.preventDefault(); sfx('uiHover'); }
      e.stopPropagation();
      return;
    }
    if (key === 'Escape' || key === 'Backspace') {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      setInputMode('kb');
      if (current === 'settings' || current === 'pause') back();
      else if (current === 'results' && key === 'Escape' && !locked()) act('menu');
      return;
    }
    if (key === ' ' || key === 'Enter') {
      setInputMode('kb');
      if (locked() && (current === 'results' || current === 'pause')) { e.preventDefault(); e.stopPropagation(); return; }
      if (!doc.activeElement || doc.activeElement === doc.body || !root.contains(doc.activeElement)) {
        const d = defaultFocus(current); if (d) { e.preventDefault(); focusEl(d); }
      }
      e.stopPropagation();       // keep the game's own key handler (Space = boost, Esc = pause) from seeing menu presses
      return;
    }
    if (key === 'Tab') { setInputMode('kb'); }
    if (e.code === 'KeyP' || e.code === 'KeyM' || e.code === 'KeyC' || e.code === 'KeyR') e.stopPropagation();
  }
  listen(window, 'keydown', onKeyDown, true);
  listen(window, 'keyup', (e) => {
    if (destroyed || !current || current === 'loading') return;
    if ((e.key === ' ' || e.key === 'Enter') && locked() && (current === 'results' || current === 'pause')) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // gamepad: d-pad / left stick to move, A to confirm, B to go back (only polled while a menu is open and a pad exists)
  const pad = { raf: 0, prev: { a: false, b: false }, nextAt: 0, held: null };
  function padLoop() {
    pad.raf = 0;
    if (destroyed) return;
    if (current && current !== 'loading' && navigator.getGamepads) {
      let p = null;
      try { const ps = navigator.getGamepads(); for (let i = 0; i < ps.length; i++) if (ps[i] && ps[i].connected !== false) { p = ps[i]; break; } } catch (e) { p = null; }
      if (p) {
        const b = p.buttons || [], ax = p.axes || [];
        const pr = (i) => !!(b[i] && b[i].pressed);
        let dir = null;
        if (pr(12) || ax[1] < -0.6) dir = 'up'; else if (pr(13) || ax[1] > 0.6) dir = 'down'; else if (pr(14) || ax[0] < -0.6) dir = 'left'; else if (pr(15) || ax[0] > 0.6) dir = 'right';
        const t = performance.now();
        if (dir) {
          if (pad.held !== dir) { pad.held = dir; pad.nextAt = t + 380; setInputMode('pad'); if (navigate(dir)) sfx('uiHover'); }
          else if (t >= pad.nextAt) { pad.nextAt = t + 130; if (navigate(dir)) sfx('uiHover'); }
        } else pad.held = null;
        const a = pr(0), bb = pr(1);
        if (a && !pad.prev.a && !locked()) { const f = doc.activeElement; if (f && root.contains(f) && f.click) { setInputMode('pad'); f.click(); } }
        if (bb && !pad.prev.b && !locked()) { setInputMode('pad'); back(); }
        pad.prev.a = a; pad.prev.b = bb;
      }
    }
    pad.raf = requestAnimationFrame(padLoop);
  }
  pad.raf = requestAnimationFrame(padLoop);

  // ------------------------------------------------------------------ public API
  function showTitle() {
    refreshRecords(); syncPicker();
    open('title');
  }
  function showTrackSelect() {
    showTitle();
    requestAnimationFrame(() => { const c = cardsEl.children[selTrack]; if (c) focusEl(c); });
  }
  function showSettings() { open('settings'); }

  let tipTimer = 0, tipIdx = Math.floor(Math.random() * 64);
  function nextTip() {
    const tips = TIPS_COMMON.concat(TIPS_BY_INPUT[inputMode === 'touch' ? 'touch' : inputMode === 'pad' ? 'pad' : 'kb']);
    tipIdx = (tipIdx + 1) % tips.length;
    const e = refs.lTip;
    if (canAnimate && !rm()) { e.animate([{ opacity: 0, transform: 'translateY(.4rem)' }, { opacity: 1, transform: 'none' }], { duration: 400, easing: 'ease-out' }); }
    e.textContent = tips[tipIdx];
  }
  const loadState = { p: -1 };
  function showLoading(text, progress01) {
    if (!sLoading.classList.contains('is-open')) {
      open('loading', { focus: false });
      nextTip();
      clearInterval(tipTimer); tipTimer = setInterval(nextTip, 4200);
    }
    if (text != null && refs.lText.textContent !== text) refs.lText.textContent = text;
    const p = clamp(Number(progress01) || 0, 0, 1);
    const pq = Math.round(p * 1000);
    if (pq !== loadState.p) {
      loadState.p = pq;
      refs.lFill.style.transform = 'scaleX(' + p.toFixed(3) + ')';
      refs.lPct.textContent = Math.round(p * 100) + '%';
      refs.lFill.parentNode.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    }
  }

  function showHUD(on) {
    on = !!on;
    if (on) { closeAll(); removeBoot(); }
    hud.shown = on;
    hudRoot.classList.toggle('is-on', on);
    hudRoot.setAttribute('aria-hidden', on ? 'false' : 'true');
    if (on) {
      sizeMap();
      requestAnimationFrame(sizeMap);
      // force first-frame redraws of everything
      hud.flowQ = hud.flowMode = hud.flowN = -1;
      hud.lastSpeed = hud.lastTime = hud.lastLap = hud.lastBoost = -1; hud.lastBest = -2; hud.pos = -1; hud.lap = -1; hud.gapA = hud.gapB = -2; hud.boosting = null; hud.low = null; hud.wrong = null;
      map.dirty = true;
    } else {
      clearCenter();
    }
  }

  let countAnim = null;
  function showCountdown(n) {
    const c = refs.count;
    if (n == null || n < 0 || !Number.isFinite(n)) { clearCountdown(); return; }
    const go = n === 0;
    c.textContent = go ? 'GO!' : String(Math.round(n));
    c.dataset.kind = go ? 'go' : 'n';
    c.classList.add('is-on');
    if (countAnim) { try { countAnim.cancel(); } catch (e) { /* ignore */ } countAnim = null; }
    if (canAnimate) {
      const frames = rm()
        ? [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }]
        : go
          ? [{ opacity: 0, transform: 'scale(.6)', easing: 'cubic-bezier(.2,.9,.3,1.2)' }, { opacity: 1, transform: 'scale(1.18)', offset: 0.18, easing: 'ease-out' }, { opacity: 1, transform: 'scale(1)', offset: 0.35, easing: 'linear' }, { opacity: 1, transform: 'scale(1.06)', offset: 0.7, easing: 'ease-in' }, { opacity: 0, transform: 'scale(2.2)' }]
          : [{ opacity: 0, transform: 'scale(2.4)', easing: 'cubic-bezier(.15,.9,.25,1)' }, { opacity: 1, transform: 'scale(1)', offset: 0.2, easing: 'linear' }, { opacity: 1, transform: 'scale(.94)', offset: 0.78, easing: 'ease-in' }, { opacity: 0, transform: 'scale(.6)' }];
      countAnim = c.animate(frames, { duration: go ? 1100 : 940, easing: 'linear', fill: 'forwards' });
      countAnim.onfinish = () => { c.classList.remove('is-on'); };
    } else {
      clearTimeout(c._t); c._t = setTimeout(() => c.classList.remove('is-on'), 900);
    }
    // restart the glow ring (CSS animation) by toggling the attribute the stylesheet keys on
    c.dataset.tick = String(((+c.dataset.tick || 0) + 1) % 2);
  }
  function clearCountdown() {
    const c = refs.count;
    if (countAnim) { try { countAnim.cancel(); } catch (e) { /* ignore */ } countAnim = null; }
    c.classList.remove('is-on');
  }

  /** Centre-screen message. `key` makes a message replace a still-visible one with the same key (ring combos, position changes). */
  function flash(text, kind = 'info', key = '') {
    if (!text) return;
    const k = ['info', 'good', 'bad', 'gold'].includes(kind) ? kind : 'info';
    if (key) {
      for (const old of Array.from(flashesEl.children)) {
        if (old.dataset.key === key) { if (old._anim) { try { old._anim.cancel(); } catch (e) { /* ignore */ } } if (old.parentNode) old.parentNode.removeChild(old); }
      }
    }
    const f = el('div', 'dw-flash k-' + k);
    if (key) f.dataset.key = key;
    if (key === 'pos') f.setAttribute('aria-hidden', 'true');        // spoken by announce() instead ("P4" reads badly)
    const span = el('span', 'dw-flash-in'); span.textContent = String(text);
    f.appendChild(span);
    while (flashesEl.children.length >= 2) { const o = flashesEl.firstChild; if (o._anim) { try { o._anim.cancel(); } catch (e) { /* ignore */ } } flashesEl.removeChild(o); }
    flashesEl.appendChild(f);
    const done = () => { if (f.parentNode) f.parentNode.removeChild(f); };
    if (canAnimate) {
      const frames = rm()
        ? [{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }]
        : [{ opacity: 0, transform: 'translateY(-1.4rem) scale(.86)', easing: 'cubic-bezier(.2,.9,.3,1)' }, { opacity: 1, transform: 'none', offset: 0.12, easing: 'linear' }, { opacity: 1, transform: 'none', offset: 0.8, easing: 'ease-in' }, { opacity: 0, transform: 'translateY(.8rem) scale(.98)' }];
      const a = f.animate(frames, { duration: k === 'gold' ? 2400 : 1600, easing: 'linear', fill: 'forwards' });
      f._anim = a;
      a.onfinish = done;
    } else setTimeout(done, 1600);
  }
  function clearCenter() {
    clearCountdown();
    while (flashesEl.firstChild) flashesEl.removeChild(flashesEl.firstChild);
    refs.wrong.classList.remove('is-on'); hud.wrong = null;
    announceClear();
  }

  /** a pad whose Start button is down opened this pause: show the gamepad legend */
  function sniffPad() {
    try {
      const ps = navigator.getGamepads ? navigator.getGamepads() : null;
      if (ps) for (let i = 0; i < ps.length; i++) { const p = ps[i]; if (p && p.connected !== false && p.buttons && p.buttons[9] && p.buttons[9].pressed) { setInputMode('pad'); return; } }
    } catch (e) { /* ignore */ }
  }
  function showPause() { clearCenter(); sniffPad(); open('pause'); }

  function showResults(r) {
    r = r || {};
    const td = r.trackDef || tracks[selTrack] || {};
    resultIndex = Math.max(0, tracks.findIndex((t) => t.id === td.id));
    if (!tracks.length) resultIndex = 0;
    const pos = r.playerPosition | 0;
    const o = ordParts(Math.max(1, pos || 1));
    const medal = r.medal || null;
    const medalName = medal ? medal.charAt(0).toUpperCase() + medal.slice(1) : '';
    const lt = td.lapTimes;
    // medals only count on 3-lap races (the medal targets are 3-lap times): say so instead of quoting a target that does not apply
    const noMedalNote = r.medalEligible === false ? ((r.laps | 0) !== 3 ? 'Medals are awarded on 3-lap races' : 'Medals are not awarded for this run')
      : (lt && lt.bronze ? 'Bronze: ' + fmtTimeLong(lt.bronze) + ' or faster' : 'Keep racing');
    const kind = pos === 1 ? 'VICTORY' : pos > 0 && pos <= 3 ? 'PODIUM FINISH' : 'RACE COMPLETE';
    // "so close": how near this run came to the next place / medal / personal best (see so_close.js)
    const sc = soClose({ rows: r.rows || [], playerTime: r.playerTime, lapTimes: lt, prevBest: r.prevBest, medalEligible: !!r.medalEligible });
    let closeLine = '';
    if (sc.place && sc.place.kind === 'behind') closeLine = '<div class="res-close"><b>' + fmtGap(sc.place.gap) + '</b> from ' + (sc.place.target === 1 ? 'the win' : esc(ordinal(sc.place.target))) + '</div>';
    else if (sc.place && sc.place.kind === 'won') closeLine = '<div class="res-close is-won">Won by <b>' + fmtGap(sc.place.gap) + '</b></div>';
    let medalNote = esc(noMedalNote);
    if (sc.medal && sc.medal.next) medalNote = '<b class="t-' + sc.medal.next + '">' + fmtGap(sc.medal.gap) + '</b> from ' + MEDAL_NAME[sc.medal.next];
    else if (sc.medal && sc.medal.have === 'gold') medalNote = 'Under Gold by <b class="t-gold">' + fmtGap(sc.medal.under) + '</b>';
    else if (medal) medalNote = lt && lt[medal] ? 'Target ' + fmtTimeLong(lt[medal]) : '';
    const bestStat = sc.best
      ? '<div class="res-stat res-vs is-' + sc.best.kind + '"><span class="lbl">VS BEST</span><span class="val">' + (sc.best.kind === 'new' ? '\u2212' : sc.best.kind === 'off' ? '+' : '\u00b1') + fmtGap(sc.best.gap).replace(' s', '') + '</span></div>'
      : '';
    const ladder = sc.ladder ? ladderHTML(sc.ladder) : '';
    const dn = settings.difficulty.toUpperCase();
    refs.resHero.dataset.pos = pos >= 1 && pos <= 3 ? String(pos) : 'x';
    refs.resHero.setAttribute('style', trackStyle(td));
    refs.resHero.innerHTML =
      '<div class="res-kind">' + esc(kind) + '</div>' +
      '<div class="res-ord"><span class="res-ord-n">' + o.n + '</span><span class="res-ord-suf"><sup>' + o.suf + '</sup><span class="res-ord-of">/' + (r.rows ? r.rows.length : 6) + '</span></span></div>' +
      '<div class="res-track">' + esc(td.name || '') + ' <i>·</i> ' + esc(dn) + '</div>' +
      (closeLine || r.newBest ? '<div class="res-tags">' + closeLine + (r.newBest ? '<div class="res-newbest" role="status"><span>NEW BEST</span></div>' : '') + '</div>' : '') +
      '<div class="res-stats">' +
        '<div class="res-stat"><span class="lbl">TOTAL TIME</span><span class="val">' + (r.playerTime > 0 ? fmtTimeLong(r.playerTime) : 'DNF') + '</span></div>' +
        '<div class="res-stat"><span class="lbl">BEST LAP</span><span class="val">' + (r.bestLap > 0 ? fmtTimeLong(r.bestLap) : '--:--.--') + '</span></div>' +
        bestStat +
      '</div>' +
      '<div class="res-medal' + (medal ? ' has-medal m-' + medal : '') + (ladder ? ' has-ladder' : '') + '">' +
        (medal
          ? '<span class="res-medal-ico">' + ICONS.medal(medal) + '</span><span class="res-medal-txt"><b>' + medalName.toUpperCase() + ' MEDAL</b><small>' + medalNote + '</small>' + ladder + '</span>'
          : '<span class="res-medal-ico"><span class="dw-medal-none"></span></span><span class="res-medal-txt"><b>NO MEDAL</b><small>' + medalNote + '</small>' + ladder + '</span>') +
      '</div>';
    if (refs.againSub) refs.againSub.textContent = sc.hook;

    const rows = r.rows || [];
    let list = '<div class="res-head"><span class="c-pos">POS</span><span class="c-name">DRIVER</span><span class="c-time">TIME</span><span class="c-lap">BEST LAP</span></div>';
    rows.forEach((row, i) => {
      const p = row.position || i + 1;
      list += '<div class="res-row' + (row.isPlayer ? ' is-you' : '') + ' p' + (p <= 3 ? p : 'x') + '" style="--i:' + i + ';--rc:' + esc(row.color || '#38f2ff') + '">' +
        '<span class="c-pos"><b>' + p + '</b></span>' +
        '<span class="c-name"><i class="res-dot"></i><span class="res-nm">' + esc(row.name) + '</span>' + (row.isPlayer ? '<em>YOU</em>' : '') + '</span>' +
        '<span class="c-time">' + (row.time > 0 ? fmtTimeLong(row.time) : 'DNF') + '</span>' +
        '<span class="c-lap">' + (row.bestLap > 0 ? fmtTimeLong(row.bestLap) : '--:--.--') + '</span></div>';
    });
    refs.resList.innerHTML = list;
    refs.resList.setAttribute('role', 'table');
    syncPicker();
    refreshRecords();
    clearCenter();
    open('results');
    announce('result', 'Race finished. You placed ' + o.n + o.suf.toLowerCase() + ' of ' + (rows.length || 6) + (r.playerTime > 0 ? ', total time ' + (r.playerTime >= 60 ? Math.floor(r.playerTime / 60) + ' minutes ' : '') + (r.playerTime % 60).toFixed(1) + ' seconds' : '') + (medal ? '. ' + medalName + ' medal' : '') + (r.newBest ? '. New best time' : '') + closeSpeech(sc), 500);
  }

  function hideAll() {
    closeAll();
    hud.shown = false;
    hudRoot.classList.remove('is-on');
    hudRoot.setAttribute('aria-hidden', 'true');
    clearCenter();
    clearInterval(tipTimer);
  }

  let lastFps = -1;
  function setFps(fps) {
    if (!settings.showFps) return;
    const v = Math.round(fps);
    if (v !== lastFps) { lastFps = v; fpsEl.textContent = v + ' FPS'; }
  }

  applySettingsToDom();
  // The first screen is shown by main.js (showTitle / showLoading). Until then the boot splash stays visible.

  const ui = {
    showTitle, showTrackSelect, showSettings, showLoading, showHUD, updateHUD, showCountdown, flash,
    showPause, showResults, hideAll,
    get isMenuOpen() { return current !== null; },
    setFps,
    destroy() {
      destroyed = true;
      clearInterval(tipTimer);
      if (pad.raf) cancelAnimationFrame(pad.raf);
      for (const fn of cleanups) { try { fn(); } catch (e) { /* ignore */ } }
      cleanups.length = 0;
      root.innerHTML = '';
      root.classList.remove('dw-ui');
    },
  };
  return ui;
}
