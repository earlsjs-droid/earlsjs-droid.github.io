// input.js — unified keyboard / touch / gamepad input for DEEPWAKE.
//
//   const input = createInput(canvas, { touchRoot });
//   input.state  -> { x, y, boost, brake }   x: -1 left .. +1 right, y: -1 dive .. +1 climb (screen-up = climb)
//   input.poll() -> { pause, camera, restart, mute }   one-shot flags since the last poll (object is REUSED: read it now)
//
// Sources are summed and clamped, so keyboard + stick + pad can coexist.  The touch overlay (floating stick on the left
// ~60% of the screen, BOOST + BRAKE buttons bottom-right) is created inside `touchRoot` and styled by css/style.css.
// Pointer events drive touch; window-level move/up listeners make multi-touch safe (each finger is tracked by pointerId).
//
// Extras beyond SPEC 4.9 (all optional for the integrator): update(dt), setTouchScale(s), setBoostLevel(0..1),
// restartProgress (0..1 while R is held), enabled getter, URL override ?touch=1|0 (force overlay on/off for testing).

const HOLD_RESTART_S = 0.6;
const STICK_ZONE = 0.6;             // left 60% of the target starts the floating stick
const TOUCH_DEADZONE = 0.12;
const PAD_DEADZONE = 0.16;

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const GAME_KEYS = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD', 'KeyW', 'KeyS',
  'Space', 'ShiftLeft', 'ShiftRight', 'Escape', 'KeyP', 'KeyC', 'KeyR', 'KeyM',
]);

/** Linear approach of `cur` towards `tgt` by at most `step`. */
function approach(cur, tgt, step) {
  if (cur < tgt) return Math.min(cur + step, tgt);
  if (cur > tgt) return Math.max(cur - step, tgt);
  return cur;
}

/** Exponential smoothing (frame-rate independent); snaps when within 0.001 so rest is exactly 0. */
function damp(cur, tgt, lambda, dt) {
  const v = cur + (tgt - cur) * (1 - Math.exp(-lambda * dt));
  return Math.abs(v - tgt) < 0.001 ? tgt : v;
}

/** Radial deadzone with rescale; (x,y) in -1..1 -> writes into out.{x,y}. */
function radialDeadzone(x, y, dz, out) {
  const m = Math.hypot(x, y);
  if (m <= dz) { out.x = 0; out.y = 0; return out; }
  const k = Math.min((m - dz) / (1 - dz), 1) / m;
  out.x = x * k; out.y = y * k;
  return out;
}

function isTypingTarget(t) {
  if (!t || !t.tagName) return false;
  const n = t.tagName;
  return n === 'INPUT' || n === 'TEXTAREA' || n === 'SELECT' || t.isContentEditable === true;
}

function makeEl(tag, cls, html) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
}

const BOLT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M13.6 1.5 4.5 13.4h6.1l-1.8 9.1 9.7-12.6h-6.4z"/></svg>';

export function createInput(target, { touchRoot } = {}) {
  if (!target && typeof document !== 'undefined') target = document.body;
  const state = { x: 0, y: 0, boost: false, brake: false };
  const flags = { pause: false, camera: false, restart: false, mute: false };
  const outFlags = { pause: false, camera: false, restart: false, mute: false };

  const doc = typeof document !== 'undefined' ? document : null;
  const win = typeof window !== 'undefined' ? window : null;
  const listeners = [];           // [target, type, fn, opts] for destroy()
  const on = (t, type, fn, opts) => { if (!t) return; t.addEventListener(type, fn, opts); listeners.push([t, type, fn, opts]); };

  // ------------------------------------------------------------------ configuration
  let enabled = true;
  let invertY = false;
  let sens = 1;
  let touchWanted = true;         // setTouchVisible()
  let usingTouch = false;
  let usingGamepad = false;
  let forceTouch = null;          // ?touch=1|0
  try {
    const q = new URLSearchParams(win.location.search).get('touch');
    if (q === '1') forceTouch = true; else if (q === '0') forceTouch = false;
  } catch (e) { /* ignore */ }

  function detectTouch() {
    if (forceTouch !== null) return forceTouch;
    try {
      const coarse = win.matchMedia('(pointer: coarse)').matches;
      const fine = win.matchMedia('(any-pointer: fine)').matches && win.matchMedia('(any-hover: hover)').matches;
      return coarse || (navigator.maxTouchPoints > 0 && !fine);
    } catch (e) { return false; }
  }
  usingTouch = detectTouch();

  // ------------------------------------------------------------------ raw + smoothed sources
  const held = new Set();                       // keyboard codes currently down
  let sKX = 0, sKY = 0;                         // smoothed keyboard axes
  let sTX = 0, sTY = 0, rawTX = 0, rawTY = 0;   // smoothed / raw touch stick
  let sGX = 0, sGY = 0, rawGX = 0, rawGY = 0;   // smoothed / raw gamepad stick
  let padBoost = false, padBrake = false;
  let touchBoost = false, touchBrake = false;
  let rDownAt = 0, rFired = false;
  let padStartPrev = false, padYPrev = false, padBackHoldAt = 0, padBackFired = false;
  const dzOut = { x: 0, y: 0 };

  // ------------------------------------------------------------------ touch overlay DOM
  let overlay = null, stickEl = null, ringEl = null, knobEl = null, hintEl = null, boostBtn = null, brakeBtn = null;
  const stick = { id: -1, ox: 0, oy: 0, x: 0, y: 0, R: 64, dirty: false, used: false, minX: 0, maxX: 0, minY: 0, maxY: 0 };
  let boostId = -1, brakeId = -1;
  let hintDismissed = false;
  try { hintDismissed = win.localStorage.getItem('deepwake.touchhint') === '1'; } catch (e) { /* ignore */ }

  function buildOverlay() {
    if (!touchRoot || !doc) return;
    overlay = makeEl('div', 'dw-tc');
    overlay.dataset.show = '0';
    overlay.innerHTML =
      '<div class="dw-tc-hint" aria-hidden="true"><div class="dw-tc-hint-ring"><i></i></div><span>DRAG TO STEER</span></div>' +
      '<div class="dw-tc-stick" aria-hidden="true"><div class="dw-tc-ring"><i></i><i></i><i></i><i></i></div><div class="dw-tc-knob"></div></div>' +
      '<button type="button" class="dw-tc-btn dw-tc-brake" aria-label="Brake"><span class="dw-tc-label">BRAKE</span></button>' +
      '<button type="button" class="dw-tc-btn dw-tc-boost" aria-label="Boost"><span class="dw-tc-bolt">' + BOLT_SVG + '</span><span class="dw-tc-label">BOOST</span></button>';
    touchRoot.appendChild(overlay);
    stickEl = overlay.querySelector('.dw-tc-stick');
    ringEl = overlay.querySelector('.dw-tc-ring');
    knobEl = overlay.querySelector('.dw-tc-knob');
    hintEl = overlay.querySelector('.dw-tc-hint');
    boostBtn = overlay.querySelector('.dw-tc-boost');
    brakeBtn = overlay.querySelector('.dw-tc-brake');
    overlay.dataset.hint = hintDismissed ? '0' : '1';
    sizeStick();
  }

  function touchScale() {
    if (!overlay || !win.getComputedStyle) return 1;
    const v = parseFloat(win.getComputedStyle(overlay).getPropertyValue('--dw-touch-scale'));
    return Number.isFinite(v) && v > 0 ? clamp(v, 0.5, 2) : 1;
  }

  /** Ring radius in CSS px. CSS reads --dw-r so the visual ring and the input radius always agree. */
  function sizeStick() {
    if (!overlay) return;
    const w = win.innerWidth || 800, h = win.innerHeight || 450;
    stick.R = clamp(Math.min(w, h) * 0.15, 46, 118) * touchScale();
    overlay.style.setProperty('--dw-r', stick.R.toFixed(1) + 'px');
  }

  function overlayVisible() { return !!overlay && touchWanted && usingTouch && enabled; }

  function refreshOverlay() {
    if (!overlay) return;
    const show = overlayVisible();
    overlay.dataset.show = show ? '1' : '0';
    if (!show) { releaseTouch(); }
  }

  function releaseTouch() {
    stick.id = -1; rawTX = 0; rawTY = 0; stick.dirty = true;
    touchBoost = false; touchBrake = false; boostId = -1; brakeId = -1;
    if (boostBtn) boostBtn.classList.remove('is-down');
    if (brakeBtn) brakeBtn.classList.remove('is-down');
    if (overlay) overlay.classList.remove('is-steering');
  }

  // ------------------------------------------------------------------ device mode switching
  function noteTouch() {
    if (forceTouch === false) return;
    if (!usingTouch || usingGamepad) { usingTouch = true; usingGamepad = false; refreshOverlay(); }
  }
  function noteKeyboard() {
    if (forceTouch === true) { if (usingGamepad) usingGamepad = false; return; }
    if (usingTouch || usingGamepad) { usingTouch = false; usingGamepad = false; refreshOverlay(); }
  }
  function noteGamepad() {
    if (!usingGamepad) { usingGamepad = true; if (forceTouch !== true) usingTouch = false; refreshOverlay(); }
  }

  // ------------------------------------------------------------------ keyboard
  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code;
    if (!GAME_KEYS.has(code)) return;
    if (!enabled || isTypingTarget(e.target)) return;
    e.preventDefault();                    // stop arrow/space page scroll
    noteKeyboard();
    held.add(code);                        // also on auto-repeat: a key still held down after pause/resume or a menu re-registers by itself
    if (e.repeat) return;
    if (code === 'Escape' || code === 'KeyP') flags.pause = true;
    else if (code === 'KeyC') flags.camera = true;
    else if (code === 'KeyM') flags.mute = true;
    else if (code === 'KeyR') { rDownAt = now(); rFired = false; }
  }
  function onKeyUp(e) {
    const code = e.code;
    held.delete(code);
    if (code === 'KeyR') { rDownAt = 0; rFired = false; }
  }
  function releaseKeys() { held.clear(); rDownAt = 0; rFired = false; }

  // ------------------------------------------------------------------ touch: floating stick
  function onStickDown(e) {
    if (!enabled || !overlayVisible()) return;
    if (e.pointerType === 'mouse' && forceTouch !== true) return;   // desktop mouse never steers
    if (stick.id !== -1) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || e.clientX - rect.left > rect.width * STICK_ZONE) return;
    sizeStick();
    const R = stick.R, pad = R * 0.15;
    // keep the whole ring on screen; the finger may start off-centre when near an edge
    stick.minX = rect.left + R + pad; stick.maxX = Math.max(stick.minX, rect.right - R - pad);
    stick.minY = rect.top + R + pad; stick.maxY = Math.max(stick.minY, rect.bottom - R - pad);
    stick.ox = clamp(e.clientX, stick.minX, stick.maxX);
    stick.oy = clamp(e.clientY, stick.minY, stick.maxY);
    stick.x = e.clientX; stick.y = e.clientY;
    stick.id = e.pointerId; stick.dirty = true; stick.used = true;
    overlay.classList.add('is-steering');
    if (!hintDismissed) {
      hintDismissed = true; overlay.dataset.hint = '0';
      try { win.localStorage.setItem('deepwake.touchhint', '1'); } catch (err) { /* ignore */ }
    }
    updateStickVector();
    if (e.cancelable) e.preventDefault();
  }

  function updateStickVector() {
    const R = stick.R;
    let dx = stick.x - stick.ox, dy = stick.y - stick.oy;
    const d = Math.hypot(dx, dy);
    if (d > R) {                           // floating: the origin trails the finger so re-centering is instant
      const over = (d - R) / d;
      stick.ox = clamp(stick.ox + dx * over, stick.minX, stick.maxX);   // ...but the ring never leaves the screen
      stick.oy = clamp(stick.oy + dy * over, stick.minY, stick.maxY);
      dx = stick.x - stick.ox; dy = stick.y - stick.oy;
      const d2 = Math.hypot(dx, dy);
      if (d2 > R) { dx = dx / d2 * R; dy = dy / d2 * R; }      // exactly full deflection
    }
    const gain = sens / R;
    let rx = clamp(dx * gain, -1, 1), ry = clamp(-dy * gain, -1, 1);
    const m = Math.hypot(rx, ry);
    if (m > 1) { rx /= m; ry /= m; }
    radialDeadzone(rx, ry, TOUCH_DEADZONE, dzOut);
    const mm = Math.hypot(dzOut.x, dzOut.y);
    const curve = mm > 0 ? Math.pow(mm, 1.15) / mm : 0;   // slightly softer around centre
    rawTX = dzOut.x * curve; rawTY = dzOut.y * curve;
    if (Math.abs(rawTX) > 0.999) rawTX = rawTX < 0 ? -1 : 1;     // full deflection is exactly +/-1
    if (Math.abs(rawTY) > 0.999) rawTY = rawTY < 0 ? -1 : 1;
    stick.dirty = true;
  }

  function onPointerMove(e) {
    if (e.pointerId === stick.id) {
      stick.x = e.clientX; stick.y = e.clientY;
      updateStickVector();
      if (e.cancelable) e.preventDefault();
    }
  }

  function onPointerUp(e) {
    if (e.pointerId === stick.id) {
      stick.id = -1; rawTX = 0; rawTY = 0; stick.dirty = true;
      if (overlay) overlay.classList.remove('is-steering');
    }
    if (e.pointerId === boostId) { boostId = -1; touchBoost = false; if (boostBtn) boostBtn.classList.remove('is-down'); }
    if (e.pointerId === brakeId) { brakeId = -1; touchBrake = false; if (brakeBtn) brakeBtn.classList.remove('is-down'); }
  }

  function onBtnDown(which) {
    return (e) => {
      if (!enabled || !overlayVisible()) return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') noteTouch();
      if (e.cancelable) e.preventDefault();
      if (which === 'boost') { boostId = e.pointerId; touchBoost = true; boostBtn.classList.add('is-down'); }
      else { brakeId = e.pointerId; touchBrake = true; brakeBtn.classList.add('is-down'); }
    };
  }

  // ------------------------------------------------------------------ gamepad
  function pollPad() {
    if (!win || !navigator.getGamepads) return;
    let pads;
    try { pads = navigator.getGamepads(); } catch (e) { return; }
    let pad = null;
    if (pads) for (let i = 0; i < pads.length; i++) { if (pads[i] && pads[i].connected !== false) { pad = pads[i]; break; } }
    if (!pad) { rawGX = 0; rawGY = 0; padBoost = false; padBrake = false; padStartPrev = false; padYPrev = false; padBackHoldAt = 0; return; }
    const b = pad.buttons || [];
    const pressed = (i) => !!(b[i] && (b[i].pressed || b[i].value > 0.5));
    const axes = pad.axes || [];
    let ax = axes[0] || 0, ay = -(axes[1] || 0);
    if (pressed(14)) ax -= 1; if (pressed(15)) ax += 1;
    if (pressed(12)) ay += 1; if (pressed(13)) ay -= 1;
    ax = clamp(ax, -1, 1); ay = clamp(ay, -1, 1);
    radialDeadzone(ax, ay, PAD_DEADZONE, dzOut);
    const gx = dzOut.x, gy = dzOut.y;
    const boost = pressed(0) || (b[7] && b[7].value > 0.3);
    const brake = pressed(1) || (b[6] && b[6].value > 0.3);
    const start = pressed(9), yBtn = pressed(3), back = pressed(8);
    const active = Math.abs(gx) > 0.25 || Math.abs(gy) > 0.25 || boost || brake || start || yBtn || back;
    if (active) noteGamepad();
    if (!enabled) { rawGX = 0; rawGY = 0; padBoost = false; padBrake = false; padStartPrev = start; padYPrev = yBtn; return; }
    rawGX = gx * sens; rawGY = gy * sens;
    padBoost = boost; padBrake = brake;
    if (start && !padStartPrev) flags.pause = true;
    if (yBtn && !padYPrev) flags.camera = true;
    if (back) {
      if (!padBackHoldAt) { padBackHoldAt = now(); padBackFired = false; }
      else if (!padBackFired && now() - padBackHoldAt >= HOLD_RESTART_S * 1000) { flags.restart = true; padBackFired = true; }
    } else { padBackHoldAt = 0; padBackFired = false; }
    padStartPrev = start; padYPrev = yBtn;
  }

  // ------------------------------------------------------------------ per-frame integration
  let lastT = now();
  function tick(dtOverride) {
    const t = now();
    let dt = dtOverride !== undefined ? dtOverride : (t - lastT) / 1000;
    lastT = t;
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);

    pollPad();

    // keyboard axes with a little inertia so taps give gentle nudges and holds ramp to full lock
    let tkx = 0, tky = 0;
    if (enabled) {
      tkx = ((held.has('ArrowRight') || held.has('KeyD')) ? 1 : 0) - ((held.has('ArrowLeft') || held.has('KeyA')) ? 1 : 0);
      tky = ((held.has('ArrowUp') || held.has('KeyW')) ? 1 : 0) - ((held.has('ArrowDown') || held.has('KeyS')) ? 1 : 0);
    }
    const kr = clamp(sens, 0.5, 1.5);
    sKX = approach(sKX, tkx, (tkx === 0 ? 10 : (sKX * tkx < 0 ? 13 : 6.5)) * kr * dt);
    sKY = approach(sKY, tky, (tky === 0 ? 10 : (sKY * tky < 0 ? 13 : 6.5)) * kr * dt);

    sTX = damp(sTX, rawTX, 28, dt); sTY = damp(sTY, rawTY, 28, dt);
    sGX = damp(sGX, rawGX, 30, dt); sGY = damp(sGY, rawGY, 30, dt);

    let x = clamp(sKX + sTX + sGX, -1, 1);
    let y = clamp(sKY + sTY + sGY, -1, 1);
    if (invertY) y = -y;
    state.x = Math.abs(x) < 0.002 ? 0 : x;
    state.y = Math.abs(y) < 0.002 ? 0 : y;
    state.boost = enabled && (held.has('Space') || touchBoost || padBoost);
    state.brake = enabled && (held.has('ShiftLeft') || held.has('ShiftRight') || touchBrake || padBrake);

    if (enabled && rDownAt && !rFired && t - rDownAt >= HOLD_RESTART_S * 1000) { flags.restart = true; rFired = true; }

    if (stick.dirty && ringEl) renderStick();
  }

  function renderStick() {
    stick.dirty = false;
    if (stick.id === -1) { stickEl.style.transform = 'translate3d(-9999px,0,0)'; knobEl.style.transform = 'translate3d(0,0,0)'; return; }
    const R = stick.R;
    let kx = stick.x - stick.ox, ky = stick.y - stick.oy;
    const d = Math.hypot(kx, ky);
    if (d > R) { kx = kx / d * R; ky = ky / d * R; }
    stickEl.style.transform = 'translate3d(' + stick.ox.toFixed(1) + 'px,' + stick.oy.toFixed(1) + 'px,0)';
    knobEl.style.transform = 'translate3d(' + kx.toFixed(1) + 'px,' + ky.toFixed(1) + 'px,0)';
  }

  let raf = 0;
  function loop() { tick(); raf = win.requestAnimationFrame(loop); }

  // ------------------------------------------------------------------ wiring
  buildOverlay();
  refreshOverlay();

  on(win, 'keydown', onKeyDown);
  on(win, 'keyup', onKeyUp);
  on(win, 'blur', () => { releaseKeys(); releaseTouch(); });
  on(doc, 'visibilitychange', () => { if (doc.hidden) { releaseKeys(); releaseTouch(); } });
  on(win, 'resize', sizeStick);
  on(win, 'orientationchange', sizeStick);
  on(win, 'pointerdown', (e) => { if (e.pointerType === 'touch' || e.pointerType === 'pen') noteTouch(); }, true);
  on(target, 'pointerdown', onStickDown);
  on(win, 'pointermove', onPointerMove, { passive: false });
  on(win, 'pointerup', onPointerUp);
  on(win, 'pointercancel', onPointerUp);
  if (boostBtn) on(boostBtn, 'pointerdown', onBtnDown('boost'));
  if (brakeBtn) on(brakeBtn, 'pointerdown', onBtnDown('brake'));
  // no context menu / long-press callout / text selection / pinch-zoom on the play surface
  const stop = (e) => { if ((enabled || (e.type === 'contextmenu')) && e.cancelable) e.preventDefault(); };   // (cancelable: Chrome logs an error for preventDefault() on a touch event it already treats as scrolling)
  for (const el of [target, touchRoot]) {
    if (!el) continue;
    on(el, 'contextmenu', (e) => e.preventDefault());
    on(el, 'touchstart', stop, { passive: false });
    on(el, 'touchmove', stop, { passive: false });
    on(el, 'selectstart', (e) => e.preventDefault());
    try { el.style.touchAction = 'none'; el.style.webkitUserSelect = 'none'; el.style.userSelect = 'none'; el.style.webkitTouchCallout = 'none'; } catch (e) { /* ignore */ }
  }
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) on(doc, ev, (e) => e.preventDefault());
  on(win, 'gamepadconnected', () => { /* polling picks it up; activity switches the mode */ });

  raf = win.requestAnimationFrame(loop);

  // ------------------------------------------------------------------ public API
  const input = {
    state,

    /** One-shot flags since last poll. The returned object is reused between calls. */
    poll() {
      tick();
      outFlags.pause = flags.pause; outFlags.camera = flags.camera; outFlags.restart = flags.restart; outFlags.mute = flags.mute;
      flags.pause = flags.camera = flags.restart = flags.mute = false;
      return outFlags;
    },

    /** Advance smoothing by an explicit dt (seconds). Normally unnecessary: an internal rAF loop and poll() do it. */
    update(dt) { tick(dt); },

    setEnabled(on_) {
      const v = !!on_;
      if (v === enabled) return;
      enabled = v;
      if (!v) {
        releaseKeys(); releaseTouch();
        rawGX = rawGY = 0; padBoost = padBrake = false;
        flags.pause = flags.camera = flags.restart = flags.mute = false;
      }
      refreshOverlay();
    },
    setInvertY(on_) { invertY = !!on_; },
    /** Whether the touch overlay is allowed to show at all (it still only shows when touch is the active device). */
    setTouchVisible(on_) { touchWanted = !!on_; refreshOverlay(); },
    setSensitivity(s) { sens = clamp(Number(s) || 1, 0.5, 1.5); },
    /** Scale of the touch overlay (also driven by the CSS var --dw-touch-scale that ui.js sets from settings). */
    setTouchScale(s) {
      if (!overlay) return;
      overlay.style.setProperty('--dw-touch-scale', String(clamp(Number(s) || 1, 0.5, 2)));
      sizeStick();
    },
    /** 0..1 boost meter level mirrored onto the BOOST button ring. */
    setBoostLevel(p) { if (overlay) overlay.style.setProperty('--dw-boost', clamp(Number(p) || 0, 0, 1).toFixed(3)); },

    get usingTouch() { return usingTouch; },
    get usingGamepad() { return usingGamepad; },
    get enabled() { return enabled; },
    get restartProgress() { return rDownAt ? clamp((now() - rDownAt) / (HOLD_RESTART_S * 1000), 0, 1) : 0; },

    destroy() {
      if (raf) win.cancelAnimationFrame(raf);
      raf = 0;
      for (const [t, type, fn, opts] of listeners) t.removeEventListener(type, fn, opts);
      listeners.length = 0;
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      overlay = null;
    },
  };
  return input;
}
