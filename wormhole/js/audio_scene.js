// What the flight sounds like: turns the state of the game, step by step, into loop levels, cues and the settings of the chain.
import { clamp, dB, ease, lerp, num, smooth } from './audio_dsp.js';
import { PLACES, PULL_LEAD, SPOOL } from './audio_mix.js';

const NEXT = { A: 'B', B: 'C', C: 'A' }, FAR = 1e5, TWO_PI = Math.PI * 2;
const LEAK = 620;                                        // metres from the bubble at which the next place starts to be heard
const LOOPS = ['hull.cruise', 'hull.boost', 'hull.turbine', 'hull.rattle', 'hull.brake', 'hull.scrape', 'hull.moan', 'hull.throat', 'cabin.air', 'cabin.pump', 'headset.buzz', 'headset.static', 'headset.floor'];
const LIMITS = { slow: [0.05, 1], speed: [0, 2000], throttle: [0, 1], boost: [0, 1], brake: [0, 1], yaw: [-1, 1], pitch: [-1, 1], roll: [-1, 1], heat: [0, 1], tuck: [0, 1], lights: [0, 1], transit: [0, 1], progress: [0, 1], sunLevel: [0, 1], enclosed: [0, 1], distance: [0, FAR], gateDistance: [0, FAR], gate: [0, 9], wall: [0, FAR] };
const known = (p) => typeof p === 'string' && Object.hasOwn(PLACES, p);

export function createScene({ chain, voices, rnd, wantPlace }) {
  const { set } = chain, { shot } = voices, { between, next: roll } = rnd;
  const L = Object.fromEntries(LOOPS.map((r) => [r, voices.loop(r)])), beds = Object.fromEntries(Object.keys(PLACES).map((p) => [p, voices.loop(`headset.bed.${p}`)]));
  const phase = Array.from({ length: 8 }, () => between(0, TWO_PI));
  const sway = (k, period, at) => 0.6 * Math.sin((TWO_PI * at) / period + phase[k]) + 0.4 * Math.sin((TWO_PI * at) / (period * 0.381) + phase[(k + 3) % 8]);   // slow wandering, -1..1

  // Everything remembered between steps. c holds the last good value of every field of S.
  const c = { slow: 1, speed: 120, throttle: 0.55, boost: 0, brake: 0, yaw: 0, pitch: 0, roll: 0, heat: 0.1, tuck: 0, lights: 0, transit: 0, progress: 0, sunLevel: 1, enclosed: 0, distance: FAR, gateDistance: FAR, gate: 0, wall: FAR, auto: false };
  let place = null, started = false, title = false, near = false, needed = '', crossed = false, pull = 0, hold = -1, through = false;
  let gateAt = -9, boosting = false, boostAt = -9, spool = null, turning = 0, grown = 0, spin = 1, braking = false, roar = 0, thrust = 0.5, brakeRoar = 0, surge = 0;
  let lit = false, open = false, late = 0, hot = 0, warmth = 0, warmed = false, shade = 0, scrapeTill = -1, touched = -9, knock = 0;
  let radioDuck = 0, duckHold = -1, voiceUp = 0.4, loudTill = -1, bloom = 0, bloomed = false, buried = false, tuned = false, bar = 0, bars = -9, hailed = -1, coil = null, grip = null, holds = 0, wasOff = FAR, closing = 1, drift = 0, count = 1;
  let calling = true, callTill = 0, hue = 1, owed = 0;
  const was = { yaw: 0, pitch: 0, roll: 0 }, push = { yaw: 0, pitch: 0, roll: 0 };
  const due = { rcs: 0, gap: 0, ping: 0, idle: 3.5, groan: 8, fold: 0, caution: 0, hit: 0 };
  let busy = 0, lately = '', plan = [];

  const claim = (at, seconds) => { busy = Math.max(busy, at + seconds); };                      // keeps idle chatter out of the way of something important
  const duck = (amount, at, seconds) => { radioDuck = Math.max(radioDuck, amount); duckHold = Math.max(duckHold, at + seconds); };
  const later = (at, fn) => { plan.push([at, fn]); plan.sort((a, b) => a[0] - b[0]); };
  const often = (perSecond, dt) => roll() < 1 - Math.exp(-perSecond * dt);
  const gap = (at, seconds, depth, click = 0) => { if (at < due.gap) return; due.gap = at + seconds + 0.05; chain.gap(at, seconds, depth); if (click) shot('headset.drop', at, { gain: click, rate: between(0.95, 1.05), most: 2, rank: 0 }); };

  function read(S) {
    for (const k in LIMITS) c[k] = clamp(num(S[k], (k === 'gateDistance' || k === 'distance') && S[k] === null ? FAR : c[k]), ...LIMITS[k]);
    if (!('wall' in S)) c.wall = FAR;
    if (typeof S.auto === 'boolean') c.auto = S.auto;
    return Array.isArray(S.events) ? S.events.filter((e) => e && typeof e.type === 'string') : [];
  }

  // ---------------------------------------------------------------- one-off happenings
  function gatePassed(at) {
    surge = 1; gateAt = at; claim(at, 1.3); duck(0.35, at, 0.4); gap(at + 0.02, between(0.04, 0.08), 0.25);
    grip?.fade(at + 0.02, 0.09); grip = null; shot('hull.go', at, { gain: 1, rate: between(0.95, 1.06), rank: 2 });
    shot('headset.gate', at + between(0.02, 0.06), { rank: 2 });
    if (c.enclosed > 0) return;                          // the gate at the tunnel's mouth: the rock has the next word
    let t = at + between(0.7, 1.2); for (let n = 1 + Math.floor(roll() * 3); n > 0; n--, t += between(0.16, 0.5)) shot('cabin.dish', t, { gain: between(0.6, 1), rate: between(0.95, 1.06), pan: -0.25 });      // the dish turns to the next gate
  }
  function gateMissed(at) {                              // the field lets go of nothing: the pull is gone before the relay drops and the low tone says so
    claim(at, 1.8); grip?.fade(at, 0.045); grip = null; coil = c.gate; shot('headset.miss', at + 0.18, { rank: 2 });
  }
  function hit(force, at) {
    const f = clamp(num(force, 0.4), 0.05, 1), sliding = at < touched + 0.4; knock = 1; touched = at;
    if (sliding && f < 0.25) { scrapeTill = Math.max(scrapeTill, at + 0.22); return; }             // along a rock the game reports a light hit several times a second: one long scrape
    if (at < due.hit) return; due.hit = at + 0.12; loudTill = at + 0.6; claim(at, 2.8);
    shot('hull.hit', at, { gain: lerp(0.35, 1.1, f), rate: lerp(1.12, 0.94, f) * between(0.97, 1.03), pan: between(-0.35, 0.35), rank: 3 }); hot = Math.max(hot, 0.35 * f);
    if (f > 0.15) { bloom = Math.max(bloom, 0.5 * f); shot('headset.burst', at + 0.012, { gain: lerp(0.4, 1, f), rank: 2 }); }
    if (f > 0.2 && !c.auto && at > due.caution) { due.caution = at + 7; loudTill = at + 1.05; duck(0.6, at, 2); shot('headset.caution', at + 0.45, { gain: lerp(0.8, 1.1, f), rank: 3 }); }
  }
  function arrived(at) {                                 // the far side: relays lock again, the receiver finds the new voice, a burst of data comes in
    claim(at, 2.6); due.idle = at + between(3, 5); owed = PLACES[place].owed;
    shot('cabin.relock', at, { rate: between(0.8, 0.86), pan: -0.3, rank: 2 }); shot('cabin.relock', at + between(0.11, 0.19), { gain: 0.75, rate: between(0.86, 0.94), pan: 0.35, rank: 2 });
    shot(`headset.arrive.${place}`, at + between(0.24, 0.34), { rank: 2 });
  }

  // ---------------------------------------------------------------- engine, valves and doors
  function engines(dt, at) {
    const starts = (c.throttle > 0.7 && c.boost > 0.25) || c.boost > 0.8, stops = c.boost < 0.3 || c.throttle < 0.84;
    if (!boosting && starts && at - boostAt > 0.25) {
      boosting = true; boostAt = at; grown = 0; claim(at, 1.8); duck(0.3, at, 1);
      shot('hull.ignite', at, { rate: between(0.97, 1.03), rank: 2 }); spool = shot('hull.spool', at + 0.04, { rate: between(0.97, 1.04), rank: 2 }); spin = spool?.rate ?? 1;
    } else if (boosting && stops && at - boostAt > 0.3) {
      const lasted = at - boostAt, size = smooth(0.15, 1.3, lasted), heard = !crossed && pull < 0.3; boosting = false; boostAt = at; spool?.fade(at, 0.1); spool = null;      // in the throat it just ends: the far side belongs to the radio
      if (heard) { claim(at, 2); shot('hull.cutoff', at, { gain: lerp(0.35, 1, size), rate: between(0.97, 1.03), rank: 2 }); shot('hull.unspool', at + 0.03, { gain: lerp(0.3, 1, size), rate: clamp(spin * (1 + 0.05 * grown) * smooth(-0.5, SPOOL, lasted), 0.4, 1.2), rank: 2 }); }
      if (heard && size > 0.4) shot('cabin.vent', at + between(0.75, 1.15), { gain: 0.5 + 0.5 * size, rate: between(0.94, 1.06), pan: between(-0.5, 0.5), rank: 2 });
      hot = Math.max(hot, 0.3 + 0.7 * smooth(0.5, 4, lasted));
    }
    const shuts = c.brake < 0.28, opens = (c.brake > 0.4 && c.throttle < 0.36) || c.brake > 0.72;
    if (!braking && opens) {
      braking = true; claim(at, 1.2); const side = 0.45 * rnd.sign();
      shot('hull.door', at, { pan: side, rate: between(0.97, 1.03), rank: 2 }); shot('hull.door', at + between(0.11, 0.19), { gain: 0.85, pan: -side, rate: between(0.9, 0.98), rank: 2 });
    } else if (braking && shuts) { braking = false; shot('hull.door', at, { gain: 0.5, pan: -0.4, rate: 1.1 }); shot('hull.latch', at + between(0.14, 0.24), { gain: 0.8, pan: 0.4 }); hot = Math.max(hot, 0.4); }

    roar += ((boosting ? smooth(0.08, 0.8, at - boostAt) * Math.max(0.6, c.boost) : 0) - roar) * ease(dt, boosting ? 0.16 : 0.11);
    thrust += (c.throttle - thrust) * ease(dt, 0.12); brakeRoar += ((braking ? smooth(0.1, 0.8, c.brake) : 0) - brakeRoar) * ease(dt, braking ? 0.07 : 0.14);
    surge *= Math.exp(-dt / 0.5); hot *= Math.exp(-dt / 5);

    const tape = Math.max(0.06, 1 - 0.93 * pull ** 1.3), other = Math.max(roar, 0.8 * brakeRoar), v = (c.speed - 120) / 120, wander = (i, period) => 1 + 0.011 * sway(i, period, at);
    // Thrust is not there at once: for as long as the burn is held it grows, in level, in brightness and in pitch, most of it in the first four seconds.
    if (boosting) grown += (1 - grown) * ease(dt, 2.1); const push = roar * grown, up = boosting && at > boostAt + SPOOL / spin; turning += ((up ? 1 : 0) - turning) * ease(dt, up ? 0.22 : 0.05);
    L['hull.cruise'].set((0.3 + 1.27 * thrust) * dB(1.5 * sway(0, 19, at)) * (1 - smooth(0, 0.6, other)) * (1 - 0.35 * shade) * (1 + 0.35 * surge), tape * wander(1, 9.1) * (0.84 + 0.27 * thrust + 0.05 * clamp(v, -1, 1) + 0.03 * surge), at);
    L['hull.boost'].set(roar * dB(-3.4 + 3.8 * grown + 0.5 * sway(2, 3.1, at)) * (1 + 0.08 * surge), tape * wander(2, 7.3) * (0.91 + 0.05 * roar + 0.07 * grown), at, 0.05);
    L['hull.turbine'].set(turning * (1 - pull) * dB(1.6 * sway(6, 2.7, at)), tape * spin * (1 + 0.05 * grown + 0.008 * sway(1, 3.3, at)), at, 0.06);
    L['hull.brake'].set(brakeRoar * (0.75 + 0.25 * smooth(40, 180, c.speed)), tape * wander(4, 5.9) * (0.94 + 0.1 * brakeRoar), at, 0.04);
    const shake = other * (0.94 + 0.1 * grown) * (1 + 0.16 * sway(3, 1.7, at) + 0.1 * sway(6, 0.43, at)) + 0.25 * surge; L['hull.rattle'].set(smooth(0.62, 1.15, shake) * (1 - pull), 1 + 0.05 * sway(5, 2.3, at), at, 0.05);   // loose things answer only above a certain push
    set.open.to(900 + 1900 * other + 1500 * push + 260 * surge, at, 0.08);
  }

  // Small thrusters: a puff whenever the hands ask for a new rate of turn, never more often than valves could manage.
  function thrusters(dt, at) {
    let axis = null, most = c.auto ? 0.34 : 0.24;
    for (const k of ['yaw', 'pitch', 'roll']) {
      const d = clamp(c[k] - was[k], -0.5, 0.5) * (k === 'roll' ? 0.55 : 1); was[k] = c[k]; push[k] = push[k] * Math.exp(-dt / 0.16) + d; if (Math.abs(push[k]) > most) { most = Math.abs(push[k]); axis = k; }
    }
    if (!axis || pull > 0.3 || at < due.rcs) return;
    due.rcs = at + (c.auto ? between(0.9, 2.2) : between(0.32, 0.8)); const way = Math.sign(push[axis]), pan = axis === 'pitch' ? between(-0.14, 0.14) : -way * between(0.45, 0.7), size = clamp(0.4 + 0.7 * most, 0.4, 1) * (1 - 0.35 * shade) * (at < busy ? 0.65 : 1); push[axis] = 0;
    shot('hull.rcs', at, { gain: size * between(0.88, 1.06), rate: between(0.94, 1.07), pan, most: 4 }); const gas = shot('hull.gas', at + 0.011, { gain: size, rate: between(0.95, 1.12), pan, most: 3 });
    if (gas && most > 0.4) shot('hull.rcs', at + gas.length * 0.72, { gain: 0.45 * size, rate: between(1.08, 1.16), pan, most: 5, rank: 0 });
  }

  function fittings(dt, at) {
    const warm = smooth(0.25, 0.9, c.heat), tape = Math.max(0.1, 1 - 0.9 * pull), quiet = 1 - 0.3 * shade;
    L['cabin.air'].set(quiet, tape * (1 + 0.006 * sway(5, 17.3, at)), at, 0.15);
    L['cabin.pump'].set(pull > 0.6 ? 0 : (0.35 + 0.8 * warm) * quiet, tape * (0.94 + 0.17 * warm + 0.008 * sway(6, 6.7, at)), at, pull > 0.2 ? 0.04 : 0.2);
    const want = open ? c.tuck < 0.5 && c.heat > 0.3 : c.heat > 0.5 && c.tuck < 0.4;
    if (want === open) late = at; else if (at - late > 2.2 || pull > 0.05) open = want;                 // too much else going on just then: they move unheard
    else if (at > due.fold && at > busy) {                 // the radiators: brake off, motor, end stop, two latches
      open = want; due.fold = at + 9; claim(at, 1.8); const speed = (open ? 1 : 0.9) * between(0.93, 1.07), head = shot('cabin.servo.start', at, { rate: speed, pan: 0.15 }), t = at + (head?.length ?? 0) - 0.02, run = between(0.75, 1), end = t + run - 0.02; shot('cabin.servo', t, { rate: speed * 0.97, pan: 0.15, hold: run, hunt: 0.022 });
      const tail = shot('cabin.servo.stop', end, { rate: speed, pan: 0.15 }); shot('hull.latch', end + (tail?.length ?? 0.3) * 0.7, { gain: 0.9, pan: -0.4 }); shot('hull.latch', end + (tail?.length ?? 0.3) * 0.7 + between(0.05, 0.13), { gain: 0.7, rate: 1.06, pan: 0.4 });
    }
    if (lit !== c.lights > (lit ? 0.35 : 0.5)) { lit = !lit; shot('cabin.relay', at, { pan: -0.25, rate: lit ? 1 : 0.94 }); }

    if (place !== 'C' || c.sunLevel < 0.05) warmed = false; else if (!warmed && c.sunLevel > 0.3) {              // the first sun on cold metal: one tick, a long wait, another, then more and more of them
      warmed = true; const n = 8 + Math.floor(roll() * 3); for (let k = 0; k < n; k++) later(at + 10.5 * Math.sqrt((k + between(0.15, 0.85)) / n), (t) => { if (pull > 0.1) return; const dull = k % 5 === 1 || k % 5 === 3; shot(dull ? 'hull.tick' : 'cabin.tick', t, { gain: dull ? between(1.4, 2) : between(1.7, 2.5), rate: between(0.86, 1.16), pan: between(-0.75, 0.75), most: 6 }); });
    }
    warmth *= Math.exp(-dt / 9); const ticking = Math.max(hot * (1 - roar), warmth) * (1 - pull);
    if (ticking > 0.06 && at > busy && often(2.1 * ticking ** 1.4, dt)) shot('cabin.tick', at, { gain: between(0.25, 1) * (0.45 + 0.55 * ticking), rate: between(0.88, 1.18), pan: between(-0.75, 0.75), most: 4, rank: 0 });
    const strain = Math.max(Math.abs(c.yaw), Math.abs(c.pitch)) * smooth(60, 200, c.speed); if (strain > 0.62 && pull < 0.1 && at > busy && at > due.groan) { due.groan = at + between(10, 24); claim(at, 2); shot('hull.groan', at, { gain: 0.5 + 0.5 * strain, rate: between(0.9, 1.1), pan: between(-0.3, 0.3) }); }
    L['hull.scrape'].set(at < scrapeTill ? 0.75 + 0.25 * sway(7, 0.9, at) : 0, 0.97 + 0.07 * sway(4, 1.3, at), at, at < scrapeTill ? 0.025 : 0.06);
  }

  // ---------------------------------------------------------------- the radio and the places
  function radio(dt, at) {
    const def = PLACES[place], ahead = NEXT[place], rock = c.enclosed, sun = place === 'C' ? c.sunLevel : 1, leak = c.distance < LEAK ? smooth(LEAK, 70, c.distance) : 0;
    radioDuck *= at < duckHold ? 1 : Math.exp(-dt / 0.45); bloom *= Math.exp(-dt / 0.35);
    const rising = place === 'C' ? 4 * sun * (1 - sun) : 0, edge = 4 * rock * (1 - rock), air = (1 - rock) ** 2, goal = c.gate < 3 ? c.gateDistance : c.distance;
    // The planet's voice stays back while there is something to do and comes forward in the gaps: half way between two gates, towards the
    // bubble and at the rock's edge. In the shadow, where it is most of what there is, it calls for a while and then falls silent, and comes back at another pitch.
    if (at > callTill) { calling = !calling; callTill = at + (calling ? between(7, 10) : between(9, 11.5)); if (calling && voiceUp === 0) { const old = hue; do hue = between(0.84, 1.08); while (Math.abs(hue - old) < 0.07); } }
    const gapOpen = smooth(1330, 1020, goal) * smooth(250, 470, goal); voiceUp += (Math.max(lerp(0.36, 0.8, shade), gapOpen * (1 - shade), leak > 0 ? 1 : 0, edge > 0.05 ? 1 : 0) * (1 - shade * (leak > 0 || calling ? 0 : 1)) * (shade > 0.5 ? 1.15 : 1) - voiceUp) * ease(dt, calling ? 1.2 : 0.8); if (voiceUp < 0.02) voiceUp = 0;
    const tape = Math.max(0.05, 1 - 0.95 * pull ** 1.2);
    const voice = dB(2.4 * sway(0, 23, at) + 1.1 * sway(1, 7.9, at)) * (1 - radioDuck) * (1 - 0.35 * roar) * air * voiceUp;        // a hand that rides the level
    for (const id in beds) {
      if (id === place) beds[id].set(def.bed * voice * (1 - 0.45 * leak) * (1 - 0.3 * rising), def.rate * (place === 'C' ? hue : 1) * tape * (1 - 0.11 * leak * leak), at, 0.12);
      else beds[id].set(id === ahead ? PLACES[id].bed * 0.75 * leak ** 1.5 * voice : 0, PLACES[id].rate * tape * lerp(1.2, 1.03, leak), at, id === ahead ? 0.12 : 0.04);
    }
    // Some three seconds out the receiver starts to slide across the band towards the next place's voice.
    if (c.distance < 900 && c.distance / Math.max(60, c.speed) < 3.3) { if (!tuned) { tuned = true; claim(at, 4); shot(`headset.tune.${ahead}`, at, { rank: 2 }); } } else if (c.distance > 1200) tuned = false;
    const noise = Math.max(0.9 * edge, 0.35 * rock * (1 - 0.7 * smooth(0.6, 1, rock)), 0.5 * rising, bloom);
    L['headset.static'].set(noise * (1 - pull), 1 + 0.02 * sway(2, 4.3, at), at, 0.06); L['headset.floor'].set(1, 1, at); set.hiss.to(def.hiss * (1 + 2.2 * noise) * (1 - 0.35 * roar) * (0.5 + 0.5 * voiceUp), at, 0.08);
    set.tone.to(lerp(def.tone, 2000, rock) * (1 + (place === 'C' ? 0.5 * sun : 0)), at, 0.15); set.wobble.to(0.00075 * (1 + 2.6 * leak * leak + 0.8 * rock + 1.5 * surge), at, 0.1);
    if (place === 'C' && sun > 0.08 && sun < 0.9) { if (!bloomed) { bloomed = true; claim(at, 3.5); shot('headset.sunrise.C', at, { rank: 2 }); } } else if (place !== 'C' || sun < 0.02) bloomed = false;

    if (edge > 0.06 && at > due.gap && often(9 * edge, dt)) gap(at, between(0.03, 0.16), between(0.02, 0.3), roll() < 0.3 ? 0.6 : 0);        // rock closing in
    else if (air > 0.9 && pull < 0.05 && at > busy && often(1 / 15, dt)) gap(at, between(0.03, 0.09), between(0.1, 0.45), between(0.4, 0.9));
    if (buried !== rock > (buried ? 0.3 : 0.55)) { buried = !buried; const from = Math.max(at, gateAt + 0.75); claim(from, 1.5); shot(buried ? 'headset.lost' : 'headset.back', from, { rank: 2 }); }
    if (rock < 0.1) due.ping = Math.max(due.ping, at + 1.9); else if (rock > 0.5 && at > due.ping) {
      const room = c.wall < FAR ? smooth(7, 34, c.wall) : clamp(0.72 + 0.4 * sway(5, 3.7, at) - 0.5 * knock, 0, 1);
      shot('headset.ping', at, { gain: lerp(1, 0.8, room), rate: lerp(1.03, 1, room), rank: 2 }); shot('headset.echo', at + lerp(0.07, 0.34, room), { gain: lerp(1, 0.6, room) }); due.ping = at + lerp(0.26, 1.35, room) * between(0.97, 1.03);
    }
    knock *= Math.exp(-dt / 1.5);
    const dark = place === 'B' ? 1 - c.sunLevel : 0; if (dark - bar > 0.3) { bars = at; gap(at, between(0.03, 0.055), between(0.06, 0.2)); } bar = dark;
    L['hull.moan'].set(at - bars < 1.2 ? (0.7 + 0.3 * sway(7, 2.1, at)) * (1 - pull) : 0, 1 + 0.05 * sway(3, 4.7, at), at, at - bars < 1.2 ? 0.25 : 0.5);
  }

  function gates(dt, at) {
    const d = c.gateDistance, ahead = c.gate < 3, buzz = ahead && d < 230 ? smooth(215, 12, d) ** 1.5 : 0; L['headset.buzz'].set(buzz * (1 - pull), 1 + 0.004 * sway(3, 2.9, at), at, buzz ? 0.05 : 0.16);
    // How far beside the gate the ship will pass shows in how fast it comes nearer, set against the ship's own speed.
    if (dt > 0) { const v = (wasOff - d) / dt; if (Math.abs(v) < 1.5 * Math.max(60, c.speed)) closing += (clamp(v / Math.max(40, c.speed), 0, 1) - closing) * ease(dt, 0.12); wasOff = d; }
    const aside = d * Math.sqrt(1 - closing * closing), on = lerp(0.16, 1, 1 - smooth(22, 62, aside));
    // The coil's grip on the hull builds up, so it is started early enough to be strongest at the moment of passing. It lets go when the gate is passed.
    const eta = d / Math.max(40, c.speed); if (ahead && eta < PULL_LEAD && d > 20 && coil !== c.gate) { coil = c.gate; claim(at, eta); holds = on; grip = shot('hull.pull', at, { rate: clamp(PULL_LEAD / eta, 0.95, 1.5) * between(0.96, 1.04), rank: 2 }); grip?.to(on, at, 0.01); } else if (d > 900) coil = grip = null;
    if (grip && Math.abs(on - holds) > 0.08) { holds = on; grip.to(on, at, 0.09); }
    // A gate's old transponder answers once, somewhere between half a kilometre and a kilometre out.
    if (ahead && hailed !== c.gate && d < 820 && d > 420 && at > busy + 0.3 && c.enclosed < 0.02) { hailed = c.gate; if (roll() < 0.4) { claim(at, 0.8); shot('headset.hail', at); } }
  }

  // Jupiter's shadow: counts from the radiation belts. Chance with a memory: the rate itself wanders, so the counts come in flurries.
  function belts(dt, at) {
    if (place !== 'C' || pull > 0.4 || !(dt > 0)) return;
    drift += (-drift * dt) / 9 + Math.sqrt((2 * dt) / 9) * Math.sqrt(-2 * Math.log(1 - roll())) * Math.cos(TWO_PI * roll());
    count -= clamp(0.3 * (0.15 + 0.85 * (1 - c.sunLevel)) * (1 + 1.2 * smooth(0.12, 0.3, c.progress)) * Math.exp(0.8 * drift), 0.03, 7) * dt;
    if (count <= 0) { count = -Math.log(1 - roll()); shot('headset.geiger.C', at, { gain: dB(between(-6, 1.5)), rate: between(0.96, 1.04), most: 6, rank: 0 }); }
  }

  // Small signs of life, far apart, only when nothing else is going on. Each place owes the pilot a little telemetry: it comes first, and
  // waits for a gap no longer than it has to; planets, relays and the hull fill in between.
  function idle(at) {
    if (at < due.idle) return;
    const def = PLACES[place], calm = at > busy + 0.15 && pull < 0.05 && c.distance > 800 && !boosting && !braking && (c.gate > 2 || c.gateDistance > 300) && c.enclosed < 0.05 && !(place === 'C' && c.sunLevel > 0.02 && c.sunLevel < 0.9);
    if (!calm) { due.idle = at + between(0.2, 1.4); return; }
    const list = Object.entries(def.idle).filter(([k]) => k !== lately).map(([k, w]) => [k, /idle|data/.test(k) ? w / 2 : w]); let r = roll() * list.reduce((n, [, w]) => n + w, 0); let [role] = list.find(([, w]) => (r -= w) <= 0) ?? list[0]; const data = `headset.idle.${place}`;
    if (owed > 0 && lately !== data) role = data; if (role === data) owed--; lately = role;
    const played = shot(role, at, { gain: between(0.75, 1), rate: between(0.98, 1.02), pan: role.startsWith('headset') ? 0 : between(-0.6, 0.6), rank: 0 });
    if (!played) { due.idle = at + 2; return; } if (role.startsWith('headset')) duck(role.includes('accent') ? 0.5 : 0.35, at, played.length);
    const [short, long] = def.rest; due.idle = at + played.length + between(short, long) * (owed > 0 ? 0.5 : 1); claim(at, played.length + 0.3);
  }

  // The places whose radio has to be in memory: this one, soon the next, and any that still sounds.
  const places = () => Object.keys(beds).filter((p) => p === place || (near && p === NEXT[place]) || beds[p].playing);

  return {
    get place() { return place; }, get auto() { return c.auto; },
    places,
    step(dt, S, at) {
      const events = read(S && typeof S === 'object' ? S : {}), cross = events.find((e) => e.type === 'cross'), to = known(S?.place) ? S.place : known(cross?.place) ? cross.place : place ?? 'A';
      voices.pace(c.slow);                                          // S.slow, the flight's seconds to a real one: near a throat every tape of the ship runs slower and lower
      if (!started) { started = true; for (const k in was) was[k] = c[k]; lit = c.lights > 0.5; title = true; late = at; wasOff = c.gateDistance; callTill = at + between(7, 10); for (const k in due) due[k] += at; }
      near = c.distance < 1700;
      if (to !== place) { place = to; owed = PLACES[place].owed; hailed = -1; coil = grip = null; wasOff = c.gateDistance; }
      const need = places().join(); if (need !== needed) { needed = need; wantPlace(); }
      if (title && !c.auto) { claim(at, 2.4); shot('headset.boot', at + 0.1, { rank: 2 }); } title = c.auto;
      for (; plan.length && plan[0][0] <= at; plan.shift()) plan[0][1](at);
      if (cross) { crossed = true; hold = Math.max(hold, at + 0.4); }
      if (c.transit > 0.5) { crossed = true; hold = at + 0.34; }

      // The throat: everything is drawn out like a tape being stopped a moment before the glass, and let go on the far side.
      const soon = c.distance < 400 ? 0.9 * (1 - smooth(0.04, 0.55, c.distance / Math.max(60, c.speed))) : 0, deep = at < hold ? 1 : Math.max(c.transit, soon);
      pull += (deep - pull) * ease(dt, deep > pull ? 0.1 : 0.2); if (pull < 0.004) pull = 0;
      if (crossed && at >= hold && pull < 0.62) { crossed = false; arrived(at); }

      shade += ((place === 'C' ? 1 - c.sunLevel : 0) - shade) * ease(dt, 0.8); if (place === 'C' && c.sunLevel > 0.3 && c.sunLevel < 0.98) warmth = Math.max(warmth, 0.5 * smooth(0.3, 0.9, c.sunLevel));
      for (const e of events) {
        if (e.type === 'gate') gatePassed(at); else if (e.type === 'miss') gateMissed(at); else if (e.type === 'hit') hit(e.force, at);
        else if (e.type === 'scrape') { if (at > scrapeTill + 0.3) { knock = 1; claim(at, 1.5); } scrapeTill = at + 0.16; touched = at; }
      }
      engines(dt, at); thrusters(dt, at); fittings(dt, at); radio(dt, at); gates(dt, at); belts(dt, at); idle(at);

      const hush = c.auto ? 0.5 : 1, keep = hush * (1 - pull ** 0.8), close = c.enclosed, down = at < loudTill ? -6 : (S?.music === 'light' ? 2 : -1.5) * smooth(0.15, 0.85, roar), now = dB(down); set.music.to(now, at, now < set.music.value ? 0.07 : 0.3);
      L['hull.throat'].set(hush * pull ** 1.5, 1, at, 0.08);
      if (cross) through = true; else if (c.slow > 0.999) through = false;
      chain.thicken((1 - c.slow) * 1.5, at, through);              // slow motion: the air thickens, and clears once the ship is through
      set.hull.to(keep * dB(2 * close - 3.5 * shade), at, 0.06); set.cabin.to(keep * dB(3 * close - 2.5 * shade - 1.5 * roar), at, 0.06); set.headset.to(keep * dB(-0.5 * shade), at, 0.05); set.room.to(1 - 0.35 * close, at, 0.15);
    },
  };
}
