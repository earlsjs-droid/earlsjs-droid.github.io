// The page around the picture: loading line, title, readouts, touch, keyboard and gamepad input.
import { PLACES } from './config.js';
import { GATES, MOUTHS } from './track.js';
import { createTyper } from './typer.js';
import { createLevels } from './levels.js';

const DAY = [194, 234, 206], NIGHT = [250, 190, 128], light = (s) => (s.sunLevel ?? 1) * (1 - (s.enclosed ?? 0));

const SUN = { A: '1.43 billion km from the Sun', B: '150 million km from the Sun', C: '778 million km from the Sun' };

const $ = (id) => document.getElementById(id), body = document.body, clamp = (v) => Math.max(-1, Math.min(1, v));
const KEYS = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', Space: 'boost', ShiftLeft: 'brake', ShiftRight: 'brake' };
const REACH = 56;                           // stick travel in CSS px

export function createUI({ canvas, phone, audio, haptics = null, typed = (kind) => audio.letter(kind) }) {
  const el = Object.fromEntries(['load', 'title', 'hud', 'read', 'speed', 'range', 'unit', 'pips', 'place', 'hint', 'mark', 'stick', 'boost', 'brake', 'leave', 'resume', 'sound', 'credits', 'note'].map((id) => [id, $(id)]));
  const still = matchMedia('(prefers-reduced-motion: reduce)'), bar = el.load.firstElementChild, knob = el.stick.firstElementChild, pips = [...el.pips.children];
  const [name, call] = el.title.children, words = [...name.querySelectorAll('b, small')], title = words.map((w) => w.textContent).join(' '), typer = createTyper(typed, () => still.matches);
  const held = new Set(), touch = { boost: null, brake: null }, stick = { id: null, x0: 0, y0: 0, x: 0, y: 0 }, keys = { x: 0, y: 0 };
  let state = 'loading', flight = null, moved = false, done = 0, dip = 0, tick = 0, hintFor = 0, edge = null, padWas = false, turned = false, naming = 0, advice = '', night = 0;

  // The flight never runs under the open sound panel, whatever asked it to start: it waits, held, and flies on when the panel closes.
  const go = (next) => { if (next === 'fly' && levels.open) { back = 'fly'; next = 'pause'; } state = next; body.dataset.state = next; hear(); };
  const touchy = (on) => { body.classList.toggle('touch', on); typer.finish(call); call.textContent = on ? 'Tap to fly' : 'Click to fly'; el.resume.lastElementChild.textContent = on ? 'Tap to continue' : 'Click to continue'; };
  const text = (node, v) => { if (node.textContent !== v) node.textContent = v; };
  // Every figure sits in a cell of its own, because the digits differ in width and a running number would jitter.
  function figures(node, v) {
    if (node.dataset.v === v) return; node.dataset.v = v;
    while (node.children.length > v.length) node.lastChild.remove();
    for (let i = 0; i < v.length; i++) { const cell = node.children[i] ?? node.appendChild(document.createElement('i')); text(cell, v[i]); cell.className = v[i] === '.' ? 'dot' : ''; }
  }
  const hush = () => { audio.mute(!audio.muted); if (!audio.muted) audio.unlock(); levels.sync(); };
  touchy(phone);

  // The sound panel. Opened in flight it stops the flight where it is, so that nobody hits anything while looking away, but the sound
  // plays on, so that every change can be heard; closing it flies on. Over the title and the pause screen it simply comes and goes.
  let back = null;
  const hear = () => audio.pause((state === 'pause' && !levels.open) || state === 'note');
  const levels = createLevels({ audio, haptics, button: el.sound, shown(open) {
    el.sound.toggleAttribute('data-in-flight', open && state === 'fly');
    if (open) { back = state; if (state === 'fly') { letGo(); go('pause'); } else hear(); return; }
    const to = back; back = null; if (to === 'fly' && state === 'pause') { letGo(); go('fly'); document.activeElement?.blur(); } else hear();
  } });

  function letGo() {
    held.clear(); stick.id = touch.boost = touch.brake = null; stick.x = stick.y = keys.x = keys.y = 0;
    for (const k of ['stick', 'boost', 'brake']) el[k].classList.remove('on');
  }
  function through(change) {                // a short dip to black hides a cut
    clearTimeout(dip); body.classList.add('dip');
    dip = setTimeout(() => { change(); requestAnimationFrame(() => requestAnimationFrame(() => body.classList.remove('dip'))); }, 340);
  }
  // The displays follow the light like a night-vision-safe cockpit: green by day, amber behind a planet or inside the rock.
  function adapt(s, dt) {
    const was = night, goal = night > 0.5 ? (light(s) < 0.35 ? 1 : 0) : light(s) < 0.2 ? 1 : 0;
    night += Math.max(-dt / 1.4, Math.min(dt / 1.4, goal - night)); night = Math.max(0, Math.min(1, night));
    if (night !== was) body.style.setProperty('--tint', DAY.map((v, i) => Math.round(v + (NIGHT[i] - v) * night)).join(', '));
  }
  function greet() { typer.finish(); typer.write(name, title, { delay: 1.1, into: words }); typer.write(call, call.textContent); }
  function announce(place, delay = 0) { naming = Infinity; const [big, fact] = el.place.children; fact.replaceChildren(); el.place.classList.add('on'); typer.write(big, PLACES[place].name.replace(/'/, '’'), { delay }); typer.write(fact, SUN[place], { done: () => { naming = 3.2; } }); }
  function takeOver() {
    letGo(); go('fly'); moved = turned = false; hintFor = 9; edge = null; typer.finish(); el.hint.classList.remove('on'); announce(flight.state.shipPlace, 0.5);
    advice = body.classList.contains('touch') ? 'Drag to steer' : 'Arrow keys steer, Space boosts, Shift brakes';
  }
  function start() {
    audio.unlock();
    if (state !== 'title' || body.classList.contains('dip')) return;
    // If the title flight has only just set out, the player simply takes the controls.
    const f = flight.state; if (f.place === 'A' && f.shipPlace === 'A' && f.gate === 0 && f.distance > 4700) takeOver(); else restart();
  }
  const restart = () => through(() => { flight.place(); takeOver(); });
  const leave = () => through(() => { letGo(); flight.reset(); go('title'); greet(); });
  const resume = () => { if (state === 'pause') { letGo(); go('fly'); } };
  const pause = () => { letGo(); if (state === 'fly') go('pause'); if (back === 'fly') back = 'pause'; };

  // ---------------------------------------------------------------- touch and mouse
  const inFlight = (e) => state === 'fly' && e.button <= 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (!inFlight(e) || stick.id !== null || (e.pointerType === 'touch' && e.clientX > innerWidth * 0.67)) return;
    stick.id = e.pointerId; stick.x0 = e.clientX; stick.y0 = e.clientY; stick.x = stick.y = 0; try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    el.stick.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`; knob.style.transform = ''; el.stick.classList.add('on');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stick.id) return;
    let dx = e.clientX - stick.x0, dy = e.clientY - stick.y0; const d = Math.hypot(dx, dy);
    if (d > REACH) { const k = 1 - REACH / d; stick.x0 += dx * k; stick.y0 += dy * k; dx -= dx * k; dy -= dy * k; }   // the centre follows a long drag
    const m = Math.min(1, d / REACH), gain = m < 0.06 ? 0 : m ** 0.35 / REACH; stick.x = dx * gain; stick.y = -dy * gain; if (m > 0.4) moved = true;
    el.stick.style.transform = `translate(${stick.x0}px, ${stick.y0}px)`; knob.style.transform = `translate(${dx}px, ${dy}px)`;
  });
  const drop = (e) => { if (e.pointerId === stick.id) { stick.id = null; stick.x = stick.y = 0; el.stick.classList.remove('on'); } };
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(t, drop);
  for (const k of ['boost', 'brake']) {
    el[k].addEventListener('pointerdown', (e) => { touch[k] = e.pointerId; el[k].classList.add('on'); });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) el[k].addEventListener(t, (e) => { if (e.pointerId === touch[k]) { touch[k] = null; el[k].classList.remove('on'); } });
  }
  addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' !== body.classList.contains('touch')) touchy(e.pointerType === 'touch'); }, true);
  el.title.addEventListener('click', start); el.resume.addEventListener('click', resume); el.leave.addEventListener('click', leave);
  el.note.lastElementChild.addEventListener('click', () => location.reload());

  // No scrolling, pinching, double-tap zoom, long-press menu or edge swipe while flying.
  const stop = (e) => e.preventDefault();
  for (const t of ['gesturestart', 'gesturechange', 'dblclick', 'contextmenu', 'selectstart']) document.addEventListener(t, stop);
  document.addEventListener('touchmove', stop, { passive: false }); canvas.addEventListener('touchstart', stop, { passive: false });

  // ---------------------------------------------------------------- keyboard, gamepad, leaving the page
  addEventListener('keydown', (e) => {
    if (levels.open) return levels.key(e);
    if (e.metaKey || e.ctrlKey || e.altKey || ((e.target === el.sound || e.target === el.credits) && /^(Space|Enter)$/.test(e.code))) return;
    const k = KEYS[e.code]; if (k || e.code === 'Escape') e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'KeyM') { hush(); return; }
    if (state === 'title' && (e.code === 'Space' || e.code === 'Enter')) { e.preventDefault(); start(); }
    else if (state === 'pause') { if (e.code === 'Escape') leave(); else if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); resume(); } }
    else if (state === 'fly') { if (k) { held.add(k); moved ||= !/boost|brake/.test(k); } else if (e.code === 'KeyR') restart(); else if (e.code === 'Escape') leave(); }
  });
  addEventListener('keyup', (e) => { const k = KEYS[e.code]; if (k) held.delete(k); });
  addEventListener('blur', letGo); addEventListener('pagehide', pause);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  canvas.addEventListener('webglcontextlost', () => say('The picture was lost, probably because the device needed its memory back.'));

  const dead = (v) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88);
  function pad() {
    const p = [...(navigator.getGamepads?.() ?? [])].find((g) => g?.connected && g.mapping === 'standard'); if (!p) return null;
    const on = (i) => p.buttons[i]?.value > 0.3, press = on(0) || on(9); if (press && !padWas) { if (levels.open) levels.close(); else if (state === 'title') start(); else resume(); } padWas = press;
    return { x: dead(p.axes[0]), y: -dead(p.axes[1]), boost: on(7) || (on(0) && state === 'fly'), brake: on(6) || on(1) };
  }

  function say(message) { back = null; levels.close(); text(el.note.firstElementChild, message); go('note'); }        // straight to the note, not through flight

  return {
    get titled() { return state === 'title'; },
    get paused() { return state === 'pause' || state === 'note'; },
    get hearing() { return levels.open; },                  // paused, but the sound should play on
    levels,
    connect(f) { flight = f; },
    progress(part) { done = Math.max(done, part || 0); bar.style.transform = `scaleX(${done})`; },
    ready() { bar.style.transform = 'scaleX(1)'; go('title'); greet(); },
    start, restart, leave,
    input(dt) {
      const g = pad(), on = (k) => (held.has(k) ? 1 : 0), calm = still.matches;
      if (state !== 'fly') return { auto: true, calm };
      // Keys press the stick over in a quarter of a second, so a tap is a small correction.
      const push = (v, to) => v + Math.max(-dt * 7, Math.min(dt * 7, to - v)) * (to ? 0.6 : 1); keys.x = push(keys.x, on('right') - on('left')); keys.y = push(keys.y, on('up') - on('down'));
      const x = clamp(keys.x + stick.x + (g?.x ?? 0)), y = clamp(keys.y + stick.y + (g?.y ?? 0)); turned ||= moved || Math.abs(x) + Math.abs(y) > 0.5;
      return { x, y, boost: !!(on('boost') || touch.boost !== null || g?.boost), brake: !!(on('brake') || touch.brake !== null || g?.brake), calm };
    },
    // fovY is the camera's vertical field of view in degrees as drawn.
    update(s, dt, fovY = s.camera.fov) {
      typer.update(dt); adapt(s, dt); if (state !== 'fly') return;
      for (const e of s.events) if (e.type === 'cross') announce(e.place, 0.35);
      if ((naming -= dt) <= 0) el.place.classList.remove('on');
      hintFor = turned ? Math.min(hintFor, 0) : hintFor - dt; const helping = hintFor > 0 && hintFor < 8;
      if (helping !== el.hint.classList.contains('on')) { el.hint.classList.toggle('on', helping); if (helping) typer.write(el.hint, advice); else typer.stop(el.hint); }
      for (let i = 0; i < 3; i++) { const v = s.gate === i ? 'next' : s.gates[i]; if (pips[i].dataset.is !== v) pips[i].dataset.is = v; }
      if ((tick -= dt) <= 0) {
        tick = 0.1; figures(el.speed, String(Math.round(s.speed))); const d = s.distance;
        figures(el.range, d < 995 ? String(d < 100 ? Math.round(d) : Math.round(d / 10) * 10) : (d / 1000).toFixed(1)); text(el.unit, d < 995 ? 'm' : 'km');
      }
      // The marker: a small sign just inside the screen edge, pointing the way to turn for the next gate or the next bubble.
      const c = s.camera, [x, y, z, w] = c.quat, goal = GATES[c.place][s.gate]?.pos ?? MOUTHS[c.place].out, p = c.pos.map((v, i) => v - goal[i]), W = innerWidth, h = innerHeight, tan = Math.tan((fovY * Math.PI) / 360);
      const tx = 2 * (y * p[2] - z * p[1]), ty = 2 * (z * p[0] - x * p[2]), tz = 2 * (x * p[1] - y * p[0]);          // minus p, turned into the camera's axes
      const vx = -(p[0] - w * tx + y * tz - z * ty), vy = -(p[1] - w * ty + z * tx - x * tz), vz = -(p[2] - w * tz + x * ty - y * tx);
      const sx = vx / (-vz * tan * (W / h)), sy = vy / (-vz * tan), seen = s.shipPlace !== c.place || Math.hypot(...p) < 70 || (vz < 0 && Math.abs(sx) < 1 && Math.abs(sy) < 1);
      if (!seen) {
        const a = Math.atan2(vx, vy), k = 1 - Math.exp(-dt * 12); edge = edge === null ? a : edge + Math.atan2(Math.sin(a - edge), Math.cos(a - edge)) * k;
        el.mark.style.transform = `translate(${W / 2 + Math.sin(edge) * (W / 2 - 34)}px, ${h / 2 - Math.cos(edge) * (h / 2 - 34)}px) rotate(${edge}rad)`; el.mark.dataset.to = s.gate < 3 ? 'gate' : 'mouth';
      } else edge = null;
      el.mark.classList.toggle('on', !seen);
    },
    error(e) {
      console.error(e); const c = document.createElement('canvas');
      say(c.getContext('webgl2') ? 'Something went wrong while loading. Reloading usually helps.' : 'This needs WebGL 2, which this browser does not have switched on. A current Safari, Chrome, Edge or Firefox should work.');
    },
  };
}
