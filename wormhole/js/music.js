// The flight plays the record: every place has its own track, and what happens on the way sets off the track's own sections, always on
// the bar line. createMusic() never throws; without files, without a context or switched off it stays silent.
//   const music = createMusic(); music.attach(audio); music.load();        music.update(dt, S) every frame
//
// music.json: { tracks: { title|A|B|C: { title, bpm, bar: seconds, gain, file, total: seconds, sections, start, flow } } }
//   sections  { name: { at: seconds into the file, len: seconds, whole bars, grid, lift, level, loop, next: name } }; loop = again and again until
//             something happens; grid = a section may be left at every multiple of so many bars (1); lift = decibels up for a section that
//             would drown in the ship's noise (0); level = light, mid or full
//   start     [names]: the opening of the first visit, of the second and so on, round and round
//   flow      { tunnel, exit, glow, sunrise, gate1, gate2, gate3: name }: where a moment leads; a list of names goes by visits like start.
//             gate1 is the first gate flown through in this visit, whichever it is; glow is what leads up to the sunrise
//   tail      samples that the mp3 coder added at the end
// Gates and the sunrise are seen coming, so that the music changes on the bar line nearest to them and not on the one after.
import { createDeck, MARGIN } from './music_deck.js';
import { createFiles } from './music_files.js';

const KEY = 'wormhole.music', NEXT = { A: 'B', B: 'C', C: 'A' }, FIRST = 'A';           // FIRST: where every flight sets out
const LEAD = 1.6, SEIZE = 0.4, HUSH = 0.42, THROAT = 24, LOW = 0.8;                      // the bubble: seconds of bending, of stopping and of silence; metres between S.distance = 0 and the crossing; speed under the thumb
const PASSED = 2.5, CLEAR = 3, AGAIN = 2;                                               // seconds without a crossing after which the tape runs again; seconds from the bubble that count as away from it, or as a new approach
const DAWN = 0.01, SUNRISE = 0.25, MUFFLED = 420, FLAT = -3.01, BAR = 1.6, AGREE = 2;      // DAWN: less light than this is night. FLAT: dB, no bump at the edge of the filter
const EARLY = 0.5, COMMIT = 0.14, THROUGH = 25, SETBACK = 600;                          // seconds by which the music may be ahead of a gate or the sun, and before a bar line at which that is decided; metres from a gate's centre that will be a pass; metres the bubble jumps away when the flight starts again

const num = (v, or) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
const path = (light) => 0.5 - Math.sin(Math.asin(1 - 2 * Math.min(1, Math.max(0, light))) / 3);                  // the sun comes out along a smoothstep: how far along that is, 0 to 1
const store = { get() { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } }, set(v) { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* private window */ } } };

// The rock around the tunnel: a low-pass that is exactly no filter at all while it stands at the top of its range.
function createMuffle(ctx, to) {
  const node = ctx.createBiquadFilter(), top = ctx.sampleRate / 2; let a = { t: 0, f: top }, b = a;
  node.type = 'lowpass'; node.Q.value = FLAT; node.channelCount = 2; node.channelCountMode = 'explicit'; node.frequency.value = top; node.frequency.setValueAtTime(top, 0); node.connect(to);
  const at = (t) => (t >= b.t ? b.f : a.f * (b.f / a.f) ** Math.max(0, (t - a.t) / (b.t - a.t)));
  const sweep = (from, until, f) => { a = { t: from, f: at(from) }; b = { t: until, f }; node.frequency.cancelScheduledValues(from + 1e-6); node.frequency.exponentialRampToValueAtTime(a.f, from); node.frequency.exponentialRampToValueAtTime(f, until); };
  return { node, close: (from, until) => sweep(from, until, MUFFLED), open: (from, until) => sweep(from, until, top) };
}

export function createMusic({ base = new URL('../assets/music/', import.meta.url).href } = {}) {
  const files = createFiles(base), visits = {}, opened = {}; let on = store.get(), ctx = null, offline = false, muffle = null, gone = false, clock = 0, wall = 0;
  let place = FIRST, title = false, inside = false, muffled = false, half = false, settle = null, left = null;
  let visit = enter(FIRST), deck = null, old = [], rest = 0, slept = false, approach = null, steady = 0, touched = -9;

  // One stay at one place, or one spell on the title.
  function enter(key) { return { key, since: wall, gates: 0, early: -9, dark: false, glow: false, lit: false, name: null, moments: [], near: false, gate: { at: null, pace: 0, due: null }, sun: { at: null, pace: 0, due: null } }; }
  const wanted = () => (title ? ['title', FIRST] : half ? [visit.key, NEXT[place]] : [visit.key]);

  // ---------------------------------------------------------------- what the flight says
  function read(S, dt) {
    const events = Array.isArray(S.events) ? S.events.filter((e) => e && typeof e === 'object') : [], known = (p) => typeof p === 'string' && Object.hasOwn(NEXT, p), was = visit.key; let moved = false;
    for (const e of events) if (e.type === 'cross') {
      if (e.place === place && wall - visit.since < AGREE) continue;                       // the game may show the new place a frame before it reports the crossing
      place = known(e.place) ? e.place : known(S.place) && S.place !== place ? S.place : NEXT[place]; settle = { place, left: AGREE }; moved = true;
    }
    // The camera follows the ship through the throat a moment later: until S.place agrees with the crossing, or time is up, the crossing counts.
    if (settle) { settle.left -= dt; if (S.place === settle.place || settle.left < 0) settle = null; }
    if (!settle && known(S.place) && S.place !== place) { place = S.place; moved = true; }
    if (typeof S.auto === 'boolean') title = S.auto;
    const distance = num(S.distance, null), again = !moved && left !== null && distance > left + SETBACK; left = distance ?? left;
    const key = title ? 'title' : place; if (key !== was || ((moved || again) && !title)) { visit = enter(key); half = false; approach = null; inside = false; }

    const progress = num(S.progress, null), sun = num(S.sunLevel, null), walls = num(S.enclosed, inside ? 1 : 0);
    if (!moved && !settle) half ||= distance === null ? progress > 0.5 : distance < 2700;            // progress is the camera's, and old news just after a crossing
    if (title) { inside = false; return; }
    for (const e of events) if (e.type === 'gate' && visit.gates < 9) { visit.gates++; if (!expected()) moment(`gate${visit.gates}`); visit.early = -9; }
    const gap = num(S.gateDistance, null), speed = num(S.speed, 0), { gate } = visit; foresee(gate, gap, dt, -1);
    const aim = speed > 1 ? Math.min(1, gate.pace / speed) : 0; gate.due = aim > 0 && gap * Math.sqrt(1 - aim * aim) < THROUGH ? gap / speed : null;
    if (sun !== null && sun < DAWN) visit.dark = true;
    foresee(visit.sun, sun === null ? null : path(sun), dt, 1); visit.sun.due = visit.dark && sun >= DAWN && visit.sun.pace > 0 ? (path(SUNRISE) - path(sun)) / visit.sun.pace : null;
    if (!visit.lit && (sun === null ? progress > 0.62 : visit.dark && sun >= SUNRISE)) { visit.lit = true; moment('sunrise'); }
    if (walls > 0.5 !== inside) { inside = !inside; moment(inside ? 'tunnel' : 'exit'); }
  }
  // How fast something changes, smoothed over an eighth of a second. A jump the wrong way is another gate.
  function foresee(what, value, dt, sign) {
    if (value !== null && what.at !== null && dt > 0) { const pace = (sign * (value - what.at)) / dt; what.pace = pace < 0 ? 0 : what.pace + (pace - what.pace) * Math.min(1, 8 * dt); } what.at = value;
  }
  const expected = () => wall - visit.early < 2 * EARLY + COMMIT;
  // Moments wait until the track is there and its tape runs; the last one that leads somewhere counts.
  const moment = (what) => { visit.moments = [...visit.moments.slice(-9), what]; };
  const pick = (list) => list[(visits[visit.key] - 1) % list.length];

  // ---------------------------------------------------------------- the machine
  function retire(now, seconds, silence) {               // stops the tape; the next track may start after the silence
    if (!deck) return; rest = Math.max(rest, now);
    if (slept || now < deck.begun) deck.drop(); else { rest = deck.stop(now, seconds) + silence; old.push(deck); }
    deck = null; approach = null;
  }
  function begin(now) {
    const key = visit.key, track = files.get(key); if (!track) return;
    if (!visit.name) {                                   // never the same opening twice in a row
      visits[key] = (visits[key] ?? 0) + 1; if (track.start.length > 1 && pick(track.start) === opened[key]) visits[key]++;
      visit.name = opened[key] = pick(track.start);
    }
    const goal = visit.moments.findLast((m) => track.flow[m]); visit.moments = []; if (goal) visit.name = pick(track.flow[goal]);
    deck = createDeck(ctx, muffle.node, track, visit.name, Math.max(rest, now + MARGIN + 0.01)); deck.visit = visit; deck.flow = track.flow; steady = now;
  }
  // Decides at the last moment before a bar line at which the music may change, so that nothing ever has to be taken back.
  function ahead(now) {
    const { flow } = deck, { gate, sun } = visit, room = deck.next(now) - now, next = `gate${visit.gates + 1}`; if (room > COMMIT) return;
    if (gate.due !== null && flow[next] && !expected() && gate.due - room < EARLY) { visit.early = wall; moment(next); }
    if (sun.due !== null && flow.glow && !visit.glow && !visit.lit && sun.due - room - deck.length(pick(flow.glow)) < EARLY) { visit.glow = true; moment('glow'); }
  }
  function bubble(now, S) {
    // S.away: seconds until the ship crosses, when the flight can tell better than distance over speed (time slows near a throat, warp.js).
    const away = num(S.away, null) ?? (num(S.speed, 0) > 1 && num(S.distance, null) !== null ? (S.distance + THROAT) / S.speed : null);
    if (deck.halt <= now) { if (now > deck.halt + PASSED) { visit.name = deck.section(now).name; visit.near = false; retire(now, 0, 0); } return; }
    if (away > AGAIN) visit.near = true;
    if (away !== null && visit.near) {
      const there = now + away;
      if (approach && away > CLEAR) { steady = deck.release(now); approach = null; }                                                  // turned away from it
      else if (approach ? now < approach - HUSH - SEIZE && Math.abs(there - approach) > 0.05 : away < LEAD) { approach = there; deck.bend(now, there - LEAD, there - HUSH - SEIZE, there - HUSH, LOW); }
    }
  }

  const tidy = () => { old = old.filter((d) => { if (d.empty) d.drop(); return !d.empty; }); };
  function play(now, S) {
    if (deck && deck.visit !== visit) retire(now, 0.3, 0.2);
    slept = false; if (!deck) begin(now);
    let land = now + MARGIN + (deck?.bar ?? BAR) / 2;
    if (deck) {
      if (!title) bubble(now, S);                        // the title flies through its bubbles without a word
      const hit = Array.isArray(S.events) && S.events.find((e) => e?.type === 'hit');
      if (deck && hit && !title && !approach && deck.halt === Infinity) {                // sliding along rock reports one light hit after another: only the first is felt
        const force = Math.min(1, Math.max(0, num(hit.force, 0.5))), felt = force > 0.25 || now > touched + 1.5; touched = now; if (felt && now > steady) steady = deck.jolt(now, 0.02 + 0.18 * force) + 0.15;
      }
      if (deck && !title && !visit.moments.length && deck.halt === Infinity) ahead(now);
      if (deck && visit.moments.length && deck.halt === Infinity) {                       // the way out of the rock leaves the filter time to open
        const { flow } = deck, goal = visit.moments.findLast((m) => flow[m]); visit.moments = [];
        if (goal) land = deck.cue(visit.name = pick(flow[goal]), now, { wait: goal === 'exit' ? 0.12 : 0, then: goal === 'glow' && flow.sunrise ? pick(flow.sunrise) : undefined });
      }
      deck?.step(now);
    }
    if (inside !== muffled) { muffled = inside; if (inside) muffle.close(now + MARGIN, now + MARGIN + (deck?.bar ?? BAR)); else muffle.open(now + MARGIN, Math.max(land, now + 2 * MARGIN)); }
  }

  return {
    attach(audio) {
      audio?.onready?.(() => {
        if (gone || ctx || !audio.context || !audio.music) return;
        ctx = audio.context; offline = typeof ctx.startRendering === 'function'; if (offline) on = true; muffle = createMuffle(ctx, audio.music); files.use(ctx);
      });
    },
    // Fetches ahead of the first touch. Offline, or with a name, resolves when everything, or that track, can be played.
    load(key) { return gone || !on ? Promise.resolve(false) : files.load(key ? [key] : offline ? null : [FIRST, 'title'], wall).catch(() => false); },
    update(dt, S, at) {
      if (gone) return; const step = Math.min(1, Math.max(0, num(dt, 0))), s = S && typeof S === 'object' ? S : {}; wall += step; read(s, step);
      if (on) files.want(wanted(), wall); if (!ctx) return;
      if (!offline && ctx.state !== 'running') { slept = true; if (deck && deck.visit !== visit) retire(clock, 0, 0); return; }      // the tape stands still with the context; the flight may go on
      clock = Number.isFinite(at) ? Math.max(offline ? clock : 0, at) : offline ? clock + step : ctx.currentTime; tidy(); if (on) play(clock, s);
    },
    setOn(v = true) {
      if (gone || on === !!v) return; on = !!v; if (!offline) store.set(on);
      if (!on) { slept ||= !offline && ctx?.state !== 'running'; visit.name = null; retire(offline ? clock : ctx?.currentTime ?? 0, SEIZE, 0.2); files.clear(); }
    },
    get on() { return on; },
    get level() { return deck ? deck.section(offline ? clock : ctx.currentTime).level : null; },                     // light, mid or full: how much the engine has to leave it room
    stats() { const now = offline ? clock : ctx?.currentTime ?? 0; return { on, place, track: deck?.visit.key ?? null, ...(deck ? deck.section(now) : { name: null, bar: 0 }), halted: !!deck && deck.halt <= now, muffled, nodes: (muffle ? 1 : 0) + [deck, ...old].reduce((n, d) => n + (d?.nodes ?? 0), 0), ...files.stats() }; },
    dispose() { if (gone) return; gone = true; for (const d of [deck, ...old]) d?.drop(); deck = null; old = []; muffle?.node.disconnect(); muffle = null; files.dispose(); },
  };
}
