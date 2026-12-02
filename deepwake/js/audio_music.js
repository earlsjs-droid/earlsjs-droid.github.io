// audio_music.js — adaptive generative score for DEEPWAKE (owner: AUDIO).
// A look-ahead step sequencer (16th-note grid on the AudioContext clock) builds layered parts from trackDef.music
// {bpm, root, mode, mood}: sub drone, evolving pad chords, arp/pluck, bass pulse, kick/hat/clap, sparkly bells and
// risers. Every layer fades in with setIntensity(0..1). All variation is seeded (deterministic per circuit), chord
// progressions re-roll every 4 chords and arp patterns every 2 bars, so the loop never repeats exactly.
import { mulberry32, hashString } from './config.js';
import { FLOOR, clamp, mtof, sstep, envSustain, makeDriveCurve, hasFinite } from './audio_dsp.js';
import { tone, noise } from './audio_sfx.js';

const MODES = {
  lydian: [0, 2, 4, 6, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11],
};
const PCS = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
const MOOD_BY_MODE = { lydian: 'bright', major: 'bright', dorian: 'mystic', phrygian: 'dark', minor: 'dark' };
const PUMPED = { pad: 1, sub: 0.8, pluck: 0.6, bell: 0.3 };      // relative sidechain depth per layer
// scheduling look-ahead (s). Long enough to ride out main-thread hitches (shader compiles, GC) without gaps, short enough
// that intensity-gated note thresholds still react within a beat or two (layer gains themselves react in real time).
export const LOOKAHEAD = 0.75;
const LAYERS = ['sub', 'pad', 'pluck', 'bass', 'kick', 'hat', 'clap', 'bell', 'fx'];

// layer level (0..1) as a function of intensity — this is what makes the score "build" as the race heats up
const LEVEL = {
  sub: (I) => 0.7 + 0.3 * I, pad: (I) => 0.8 + 0.2 * sstep(0.4, 1, I),
  pluck: (I) => sstep(0.06, 0.38, I), bell: (I) => 0.4 + 0.6 * sstep(0.15, 0.7, I),
  bass: (I) => sstep(0.32, 0.6, I), kick: (I) => sstep(0.4, 0.58, I), hat: (I) => sstep(0.5, 0.74, I),
  clap: (I) => sstep(0.66, 0.86, I), fx: (I) => sstep(0.4, 0.6, I),
};

// ---- per-mood personality ---------------------------------------------------------------------------------------
const MOODS = {
  bright: {            // lydian, shallows: glittering 16th arps, four-on-the-floor, short airy reverb
    level: 1.33, pump: 0.45, chordBars: 2, center: 67, ninth: 0.4, swing: 0, echoSteps: 3, echoFb: 0.36, rt60: 2.3, damp: 5600, tone: 7800,
    progs: [[0, 1, 0, 4], [0, 1, 5, 4], [0, 4, 1, 0], [0, 5, 1, 4], [0, 1, 4, 1]], subs: [4, 5, 1],
    pad: { wave: 'sawtooth', det: 9, cut: 2500, q: 0.7, depth: 0.35, lfo: 0.12, atk: 0.9, rel: 1.8, v: 0.045 },
    pluck: { wave: 'sawtooth', cut: 4600, cut1: 1100, q: 1.5, decay: 0.2, v: 0.075, sub: [2, 0.4] },
    bass: { wave: 'sawtooth', cut: 800, cut1: 260, q: 3, v: 0.15, sineV: 0.2 },
    kick: { f0: 150, f1: 48, sw: 0.09, dec: 0.3, v: 0.85, click: 0.25 },
    hat: { f: 7500, type: 'highpass', d: 0.035, open: 0.16, v: 0.16, a: 0.001 },
    clap: { f: 1300, tail: 0.2, v: 0.4, body: 0.12 },
    bell: { d: 1.5, v: 0.1, partials: [[1, 1, 1], [2, 0.3, 0.6], [4.02, 0.15, 0.3]] },
    mix: { sub: 0.135, pad: 1.245, pluck: 1.93, bass: 1.05, kick: 0.65, hat: 1.14, clap: 2.04, bell: 1.6, fx: 0.7 },
    wet: { sub: 0, pad: 0.5, pluck: 0.3, bass: 0.03, kick: 0.02, hat: 0.1, clap: 0.3, bell: 0.7, fx: 0.4 },
    echo: { pluck: 0.34, bell: 0.3 },
  },
  mystic: {            // dorian, fleet: slow 4-bar chords, long lush reverb, sparse dotted-8th echoes, half-time pulse
    level: 1.19, pump: 0.22, chordBars: 4, center: 63, ninth: 0.85, swing: 0.06, echoSteps: 3, echoFb: 0.5, rt60: 5.4, damp: 3600, tone: 5200,
    progs: [[0, 3, 0, 6], [0, 6, 3, 0], [0, 3, 6, 4], [0, 4, 3, 6]], subs: [6, 4, 3],
    pad: { wave: 'triangle', det: 7, cut: 1700, q: 0.6, depth: 0.5, lfo: 0.07, atk: 2.4, rel: 3.2, v: 0.065, shimmer: true },
    pluck: { wave: 'triangle', cut: 3200, cut1: 800, q: 1, decay: 0.8, v: 0.1, sub: [2, 0.35] },
    bass: { wave: 'triangle', cut: 520, cut1: 260, q: 1.5, v: 0.22, sineV: 0.22 },
    kick: { f0: 118, f1: 50, sw: 0.1, dec: 0.4, v: 0.7, click: 0.1 },
    hat: { f: 5200, type: 'bandpass', q: 1.2, d: 0.07, open: 0.12, v: 0.13, a: 0.012 },
    clap: { f: 1000, tail: 0.5, v: 0.28, body: 0.1 },
    bell: { d: 3.4, v: 0.11, partials: [[1, 1, 1], [2.76, 0.35, 0.55], [5.4, 0.15, 0.3]] },
    mix: { sub: 0.127, pad: 0.87, pluck: 2.09, bass: 0.61, kick: 0.6, hat: 2.18, clap: 1.82, bell: 1.07, fx: 0.8 },
    wet: { sub: 0, pad: 0.7, pluck: 0.5, bass: 0.06, kick: 0.06, hat: 0.2, clap: 0.6, bell: 0.9, fx: 0.6 },
    echo: { pluck: 0.45, bell: 0.4 },
  },
  dark: {              // phrygian, trench: heavy saturated sub, dissonant pad, sparse half-time hits, gated clap
    level: 1.0, pump: 0.3, chordBars: 2, center: 57, ninth: 0.2, swing: 0.03, echoSteps: 6, echoFb: 0.48, rt60: 4.2, damp: 2600, tone: 4200,
    progs: [[0, 1, 0, 1], [0, 1, 6, 0], [0, 6, 1, 0], [0, 3, 1, 0], [0, 1, 5, 1]], subs: [6, 3, 5],
    pad: { wave: 'sawtooth', det: 13, cut: 950, q: 1.2, depth: 0.45, lfo: 0.09, atk: 1.0, rel: 1.8, v: 0.05 },
    pluck: { wave: 'sawtooth', cut: 1700, cut1: 300, q: 5, decay: 0.5, v: 0.09, sub: [0.5, 0.7] },
    bass: { wave: 'sawtooth', cut: 520, cut1: 120, q: 6, v: 0.2, sineV: 0.3, drive: 3 },
    kick: { f0: 108, f1: 34, sw: 0.15, dec: 0.62, v: 1.0, click: 0.16, drive: 2 },
    hat: { f: 8500, type: 'highpass', d: 0.03, open: 0.1, v: 0.12, a: 0.001 },
    clap: { f: 800, tail: 0.6, v: 0.5, body: 0.2 },
    bell: { d: 3.6, v: 0.1, partials: [[1, 1, 1], [2.32, 0.4, 0.7], [4.18, 0.2, 0.4], [0.5, 0.5, 1]] },
    mix: { sub: 0.174, pad: 1.16, pluck: 2.0, bass: 0.78, kick: 0.57, hat: 1.82, clap: 1.9, bell: 1.05, fx: 1.0 },
    wet: { sub: 0, pad: 0.55, pluck: 0.45, bass: 0.05, kick: 0.05, hat: 0.2, clap: 0.65, bell: 0.85, fx: 0.7 },
    echo: { pluck: 0.4, bell: 0.35 },
  },
};
export const MOOD_NAMES = Object.keys(MOODS);

const ARP_PATS = [
  [0, 1, 2, 3, 4, 3, 2, 1, 0, 2, 4, 2, 5, 4, 3, 2], [0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 4, 3, 2, 1, 0],
  [0, 3, 1, 4, 2, 5, 3, 6, 4, 2, 5, 3, 1, 4, 2, 0], [0, 4, 0, 5, 0, 4, 0, 3, 0, 5, 0, 6, 0, 5, 0, 4],
];

export function createMusic(rig, def, opts = {}) {
  const ctx = rig.ctx, offline = rig.offline;
  const music = (def && def.music) || {};
  const mode = MODES[music.mode] ? music.mode : 'dorian';
  const mood = MOODS[music.mood] ? music.mood : MOOD_BY_MODE[mode];
  const M = MOODS[mood];
  const bpm = clamp(+music.bpm || 120, 70, 190), stepDur = 60 / bpm / 4;
  const rootPc = PCS[music.root] !== undefined ? PCS[music.root] : 2, scale = MODES[mode];
  const seed = (hashString(String((def && def.id) || mood) + '|' + (music.root || 'D') + mode + bpm) ^ Math.imul(((def && def.seed) | 0) || 1, 2654435761)) >>> 0;
  const rng = mulberry32(seed), mrng = mulberry32(seed ^ 0x9e3779b9);
  const sid = rig.nextSession = (rig.nextSession || 0) + 1;
  rig.key = { pc: rootPc, mode, mood, major: mode === 'lydian' || mode === 'major', sid };      // tonal centre for the SFX (chimes/stingers play in key)
  const nodes = [];
  const N = (n) => { nodes.push(n); return n; };
  const gain = (v) => { const g = N(ctx.createGain()); g.gain.value = v; return g; };

  // ---------------- graph: layers -> session fade -> music dry/wet buses (+ ping-pong echo) ----------------------
  const fadeDry = gain(0), fadeWet = gain(0);
  fadeDry.connect(rig.buses.musicDry); fadeWet.connect(rig.buses.musicWet);
  const echoIn = gain(1), echoOut = gain(0.7);
  {
    const dL = N(ctx.createDelay(2)), dR = N(ctx.createDelay(2)), fbL = gain(M.echoFb), fbR = gain(M.echoFb);
    const lpL = N(ctx.createBiquadFilter()), lpR = N(ctx.createBiquadFilter()), mg = N(ctx.createChannelMerger(2));
    dL.delayTime.value = dR.delayTime.value = stepDur * M.echoSteps;
    lpL.type = lpR.type = 'lowpass'; lpL.frequency.value = lpR.frequency.value = 2800;
    echoIn.connect(dL); dL.connect(lpL); lpL.connect(fbL); fbL.connect(dR); dR.connect(lpR); lpR.connect(fbR); fbR.connect(dL);
    dL.connect(mg, 0, 0); dR.connect(mg, 0, 1); mg.connect(echoOut); echoOut.connect(fadeDry);
    const w = gain(0.3); echoOut.connect(w); w.connect(fadeWet);
  }
  const layers = {};
  let I = clamp(opts.intensity ?? 0, 0, 1), targetI = I;
  for (const name of LAYERS) {
    const input = gain(LEVEL[name](I) * M.mix[name]), dry = gain(1), wet = gain(M.wet[name]);
    const pump = PUMPED[name] ? gain(1) : null, tap = pump || input;      // pumped layers duck on every kick (sidechain feel)
    if (pump) input.connect(pump);
    tap.connect(dry); dry.connect(fadeDry);
    if (M.wet[name] > 0) { tap.connect(wet); wet.connect(fadeWet); }
    if (M.echo[name]) { const e = gain(M.echo[name]); tap.connect(e); e.connect(echoIn); }
    layers[name] = { input, pump, target: LEVEL[name](I), lastActive: -1e9, active: true, mix: M.mix[name] };
  }

  // ---------------- theory ----------------------------------------------------------------------------------------
  const sd = (d) => { const o = Math.floor(d / 7), i = ((d % 7) + 7) % 7; return scale[i] + 12 * o; };
  const scalePcs = scale.map((s) => (rootPc + s) % 12);
  const poolOf = (pcs, lo, hi) => { const r = []; for (let m = lo; m <= hi; m++) if (pcs.includes(m % 12)) r.push(m); return r; };
  const blocks = [];
  function block(k) {
    while (blocks.length <= k) {
      const prev = blocks.length ? blocks[blocks.length - 1].src : null;
      let src = M.progs[(rng() * M.progs.length) | 0], tries = 0;
      while (src === prev && tries++ < 6) src = M.progs[(rng() * M.progs.length) | 0];
      const degs = src.slice();
      if (rng() < 0.4) degs[3] = M.subs[(rng() * M.subs.length) | 0];
      blocks.push({ src, degs });
    }
    return blocks[k];
  }
  const chords = new Map();
  function chord(idx) {
    let c = chords.get(idx);
    if (c) return c;
    const prev = idx > 0 ? (chords.get(idx - 1) || (idx < 3 ? chord(idx - 1) : null)) : null;   // no deep recursion after a long mute/stall skip
    const deg = block(Math.floor(idx / 4)).degs[idx % 4];
    const nine = rng() < M.ninth;
    const semis = [deg, deg + 2, deg + 4, deg + 6].concat(nine ? [deg + 8] : []).map(sd);
    const base = 48 + rootPc;
    let best = null, bestCost = 1e9;
    for (let inv = 0; inv < semis.length; inv++) for (let sh = -24; sh <= 12; sh += 12) {
      const notes = semis.map((s, i) => base + s + (i < inv ? 12 : 0) + sh).sort((a, b) => a - b);
      const mean = notes.reduce((a, b) => a + b, 0) / notes.length;
      let cost = Math.abs(mean - M.center) + 0.12 * (notes[notes.length - 1] - notes[0]) + (prev ? 1.2 * Math.abs(mean - prev.mean) : 0);
      if (notes[0] < 45) cost += 30; if (notes[notes.length - 1] > 82) cost += 30;
      if (cost < bestCost) { bestCost = cost; best = { notes, mean }; }
    }
    const pc = (rootPc + sd(deg)) % 12;
    let sub = 24 + pc; if (sub < 26) sub += 12;
    c = { idx, deg, pad: best.notes, mean: best.mean, tonePcs: semis.map((s) => (rootPc + s) % 12), sub, bass: sub + 12 };
    chords.set(idx, c); chords.delete(idx - 8);
    return c;
  }

  // ---------------- bar plans (pure data, generated in bar order from the seeded structure RNG) ---------------------
  const plans = new Map(); let lastPlanned = -1; const st = { arpPat: ARP_PATS[0] };
  const pick = (a) => a[(rng() * a.length) | 0];
  function getPlan(bar) {
    while (lastPlanned < bar) { lastPlanned++; plans.set(lastPlanned, makePlan(lastPlanned)); plans.delete(lastPlanned - 6); }
    return plans.get(bar) || plans.get(lastPlanned);
  }
  function makePlan(bar) {
    const ch = chord(Math.floor(bar / M.chordBars)), pb = bar % 8;
    const P = { bar, pb, arp: new Array(16).fill(null), bass: new Array(16).fill(null), kick: new Array(16).fill(null),
      hat: new Array(16).fill(null), clap: new Array(16).fill(null), bells: [], ticks: [], riser: pb === 7, crash: pb === 0 && bar > 0 };
    const chordPool = (lo, hi) => poolOf(ch.tonePcs, lo, hi);
    const pan = () => (rng() * 2 - 1) * 0.6;
    if (mood === 'bright') {
      if (bar % 2 === 0) st.arpPat = pick(ARP_PATS);
      const pool = chordPool(67, 93), sc = poolOf(scalePcs, 67, 93), base = Math.floor(pool.length * 0.12);
      for (let s = 0; s < 16; s++) {
        const strong = s % 4 === 0, eighth = s % 2 === 0;
        let m = pool[Math.min(base + st.arpPat[s], pool.length - 1)];
        if (!eighth && rng() < 0.35) m = sc[Math.min(base + st.arpPat[s] + 1, sc.length - 1)];     // lydian colour on the weak 16ths
        if (!eighth && rng() < 0.18) continue;
        P.arp[s] = { m, v: strong ? 1 : eighth ? 0.72 : 0.48, th: strong ? 0.02 : eighth ? 0.3 : 0.62 + rng() * 0.08, pan: (s % 4 - 1.5) * 0.28 };
      }
      const b = ch.bass, fifth = pick([0, 0, 12, 7]);
      for (const s of [2, 6, 10]) P.bass[s] = { m: b, v: 1, len: 2, th: 0 };
      P.bass[14] = { m: b + fifth, v: 0.85, len: 2, th: 0 };
      P.bass[3] = { m: b + 12, v: 0.5, len: 1, th: 0.78 }; P.bass[11] = { m: b + 12, v: 0.5, len: 1, th: 0.8 };
      for (const s of [0, 4, 8, 12]) P.kick[s] = { v: s === 0 ? 1 : 0.9, th: 0 };
      if (pb === 7) { P.kick[14] = { v: 0.8, th: 0.8 }; P.kick[15] = { v: 0.7, th: 0.85 }; }
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) P.hat[s] = { v: 0.38 + (s % 4 === 3 ? 0.12 : 0), open: false, th: 0.72 };
      for (const s of [2, 6, 10, 14]) P.hat[s] = { v: 0.75, open: true, th: 0 };
      P.clap[4] = { v: 0.9, th: 0 }; P.clap[12] = { v: 0.9, th: 0 };
      if (pb === 7) for (const s of [13, 14, 15]) P.clap[s] = { v: 0.5 + (s - 12) * 0.12, th: 0.85 };
      const bp = poolOf(scalePcs, 84, 103), cp = chordPool(84, 103), n = 2 + (rng() < 0.5 ? 1 : 0);
      for (let i = 0; i < n; i++) P.bells.push({ s: pick([0, 2, 3, 5, 6, 8, 10, 11, 13]), m: rng() < 0.6 ? pick(cp) : pick(bp), v: 0.5 + rng() * 0.5, th: 0.12 + rng() * 0.5, pan: pan() });
    } else if (mood === 'mystic') {
      const pool = chordPool(57, 84), sc = poolOf(scalePcs, 60, 86), prob = [0.75, 0.35, 0.55, 0.4, 0.7, 0.35, 0.5, 0.4];
      let idx = st.arpIdx = clamp((st.arpIdx ?? Math.floor(pool.length / 2)) + pick([-2, -1, 1, 2]), 2, pool.length - 1);
      for (let k = 0; k < 8; k++) {
        const r1 = rng(), r2 = rng(), r3 = rng();
        idx = clamp(idx + pick([-3, -2, -1, 1, 2, 3]), 1, pool.length - 1);
        if (r3 < 0.14) continue;
        const m = r2 < 0.75 ? pool[idx] : sc[Math.min(sc.length - 1, idx)];
        P.arp[k * 2] = { m, v: 0.5 + rng() * 0.5, th: clamp(0.05 + (1 - prob[k]) * 0.85 * (0.6 + 0.8 * r1), 0, 0.95), pan: pan() };
      }
      st.arpIdx = idx;
      const b = ch.bass;
      P.bass[0] = { m: b, v: 1, len: 5, th: 0 }; P.bass[6] = { m: b + pick([0, 7, 12]), v: 0.7, len: 3, th: 0.3 }; P.bass[10] = { m: b, v: 0.8, len: 3, th: 0.15 };
      P.kick[0] = { v: 1, th: 0 }; P.kick[10] = { v: 0.7, th: 0.3 };
      if (pb === 7) { P.kick[14] = { v: 0.6, th: 0.75 }; }
      for (const s of [2, 6, 10, 14]) P.hat[s] = { v: 0.55, open: false, th: 0.45 };
      for (const s of [3, 11]) P.hat[s] = { v: 0.35, open: false, th: 0.75 };
      P.clap[8] = { v: 0.8, th: 0 }; P.ticks.push({ s: 14, th: 0.62, f: 3100 });
      const bp = poolOf(scalePcs, 79, 96), cp = chordPool(79, 96), n = 3 + ((rng() * 2) | 0);
      for (let i = 0; i < n; i++) P.bells.push({ s: pick([0, 2, 3, 4, 6, 7, 8, 10, 11, 12, 14]), m: rng() < 0.55 ? pick(cp) : pick(bp), v: 0.4 + rng() * 0.6, th: 0.05 + rng() * 0.55, pan: pan() });
    } else {
      const pool = chordPool(48, 69), sc = poolOf(scalePcs, 48, 70), prob = [0.9, 0.1, 0.25, 0.35, 0.55, 0.1, 0.35, 0.2];
      let idx = st.arpIdx = clamp((st.arpIdx ?? Math.floor(pool.length / 2)) + pick([-1, 1]), 1, pool.length - 1);
      for (let k = 0; k < 8; k++) {
        const r1 = rng(), r2 = rng(), r3 = rng();
        idx = clamp(idx + pick([-3, -2, -1, 0, 1, 2]), 0, pool.length - 1);
        if (r3 < 0.1 + (1 - prob[k]) * 0.3) continue;
        const m = r2 < 0.7 ? pool[idx] : sc[Math.min(sc.length - 1, idx)];
        P.arp[k * 2] = { m, v: 0.55 + rng() * 0.45, th: clamp(0.04 + (1 - prob[k]) * 0.8 * (0.5 + r1), 0, 0.95), pan: pan() };
      }
      st.arpIdx = idx;
      const b = ch.bass;
      P.bass[0] = { m: b, v: 1, len: 6, th: 0 }; P.bass[3] = { m: b, v: 0.7, len: 2, th: 0.2 }; P.bass[10] = { m: b + pick([0, 0, 1, 7]), v: 0.8, len: 3, th: 0.1 };
      P.bass[14] = { m: b + pick([0, 1, 12]), v: 0.65, len: 2, th: 0.6 };
      P.kick[0] = { v: 1, th: 0 }; P.kick[7] = { v: 0.75, th: 0.4 }; P.kick[10] = { v: 0.9, th: 0.2 }; P.kick[14] = { v: 0.6, th: 0.8 };
      if (pb === 7) for (const s of [12, 13, 14, 15]) P.kick[s] = { v: 0.5 + (s - 12) * 0.12, th: 0.85 };
      for (const s of [2, 6, 10, 14]) if (rng() < 0.55) P.hat[s] = { v: 0.5, open: false, th: 0.45 };
      for (let s = 1; s < 16; s += 2) if (rng() < 0.3) P.hat[s] = { v: 0.3, open: false, th: 0.8 };
      P.clap[8] = { v: 1, th: 0 };
      for (let i = 0; i < 2; i++) P.ticks.push({ s: pick([1, 3, 5, 7, 9, 11, 13, 15]), th: 0.3 + rng() * 0.6, f: 5200 + rng() * 2600 });
      if (rng() < 0.55) { const bp = poolOf(scalePcs, 64, 84); P.bells.push({ s: pick([0, 3, 6, 8, 11, 14]), m: pick(bp), v: 0.5 + rng() * 0.5, th: 0.05 + rng() * 0.5, pan: pan() }); }
    }
    return P;
  }

  // ---------------- voices --------------------------------------------------------------------------------------
  const V = (layer, prio, pan = 0) => {
    const v = rig.voices.begin('music', prio, layers[layer].input, { pan });
    if (v) v.owner = sid;
    return v;
  };
  function padVoice(t, ch, dur) {
    const P = M.pad, g = V('pad', 3); if (!g) return;
    const atk = P.atk, hold = Math.max(0.2, dur - atk), tEnd = t + atk + hold + P.rel + 0.1;
    const filt = g.add(ctx.createBiquadFilter()); filt.type = 'lowpass'; filt.Q.value = P.q; filt.frequency.value = P.cut; filt.connect(g.out);
    const lfo = ctx.createOscillator(), lfoG = g.add(ctx.createGain());
    lfo.frequency.value = P.lfo * (0.8 + mrng() * 0.5); lfoG.gain.value = P.cut * P.depth; lfo.connect(lfoG); lfoG.connect(filt.frequency);
    g.start(lfo, t, tEnd);
    const n = ch.pad.length;
    ch.pad.forEach((m, i) => {
      const f = mtof(m), ts = t + i * 0.035, env = g.add(ctx.createGain()); env.gain.value = 0;
      envSustain(env.gain, ts, P.v, atk, hold, P.rel);
      for (const det of [-P.det, P.det]) {
        const o = ctx.createOscillator(); o.type = P.wave; o.frequency.value = f; o.detune.value = det * (0.7 + mrng() * 0.6);
        o.connect(env); g.start(o, ts, tEnd);
      }
      if (ctx.createStereoPanner) { const pn = g.add(ctx.createStereoPanner()); pn.pan.value = ((i / Math.max(1, n - 1)) * 2 - 1) * 0.55; env.connect(pn); pn.connect(filt); } else env.connect(filt);
    });
    if (P.shimmer) {                                    // airy octave-up sines with slow tremolo (mystic)
      const top = ch.pad[n - 1] + 12, env = g.add(ctx.createGain()); env.gain.value = 0;
      envSustain(env.gain, t, P.v * 0.5, atk * 1.2, hold, P.rel);
      const trem = g.add(ctx.createGain()), tl = ctx.createOscillator(), tg = g.add(ctx.createGain());
      trem.gain.value = 0.6; tg.gain.value = 0.4; tl.frequency.value = 0.23; tl.connect(tg); tg.connect(trem.gain); g.start(tl, t, tEnd);
      for (const d of [-6, 6]) { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = mtof(top); o.detune.value = d; o.connect(trem); g.start(o, t, tEnd); }
      trem.connect(env); env.connect(g.out);
    }
  }
  function subVoice(t, ch, dur) {
    const g = V('sub', 3); if (!g) return;
    const f = mtof(ch.sub), atk = 0.5, hold = Math.max(0.2, dur - atk), rel = 1.2, tEnd = t + atk + hold + rel + 0.1;
    const env = g.add(ctx.createGain()); env.gain.value = 0; envSustain(env.gain, t, 0.55, atk, hold, rel);
    let sink = env;
    if (mood === 'dark') {                                 // saturated sub: harmonics make it audible on phone speakers
      const sh = g.add(ctx.createWaveShaper()); sh.curve = makeDriveCurve(2.6); const lp = g.add(ctx.createBiquadFilter());
      lp.type = 'lowpass'; lp.frequency.value = 240; lp.Q.value = 0.7; sh.connect(lp); lp.connect(env); sink = sh;
    }
    const o1 = ctx.createOscillator(); o1.frequency.value = f; o1.connect(sink); g.start(o1, t, tEnd);
    const h = g.add(ctx.createGain()); h.gain.value = mood === 'dark' ? 0.18 : 0.3;
    const o2 = ctx.createOscillator(); o2.frequency.value = f * 2; o2.connect(h); h.connect(env); g.start(o2, t, tEnd);
    env.connect(g.out);
    const am = ctx.createOscillator(), amG = g.add(ctx.createGain());                // slow breathing
    am.frequency.value = 0.17 + mrng() * 0.1; amG.gain.value = 0.12; am.connect(amG); amG.connect(g.out.gain); g.start(am, t, tEnd);
    g.out.gain.value = 0.88;
  }
  function pluckNote(t, a) {
    const g = V('pluck', 1, a.pan); if (!g) return;
    const P = M.pluck, f = mtof(a.m);
    tone(g, { t, type: P.wave, f, d: P.decay, v: P.v * a.v, a: 0.004, lp: P.cut * (0.6 + 0.5 * a.v), lp1: P.cut1, lpq: P.q });
    tone(g, { t, type: 'sine', f: f * P.sub[0], d: P.decay * 0.8, v: P.v * P.sub[1] * a.v, a: 0.004 });
  }
  function bassNote(t, b) {
    const g = V('bass', 2); if (!g) return;
    const P = M.bass, f = mtof(b.m), d = Math.max(0.12, b.len * stepDur * 0.95);
    const gi = P.drive ? 1 : 1;
    tone(g, { t, type: P.wave, f, d, v: P.v * b.v * gi, a: 0.005, lp: P.cut, lp1: P.cut1, lpq: P.q });
    tone(g, { t, type: 'sine', f, d: d * 1.15, v: P.sineV * b.v, a: 0.006 });
  }
  function kickHit(t, vel) {
    for (const nm of Object.keys(PUMPED)) {                              // fake sidechain: fast duck, smooth release
      const p = layers[nm].pump.gain, d = 1 - M.pump * vel * PUMPED[nm];
      p.setTargetAtTime(d, t - 0.002, 0.004); p.setTargetAtTime(1, t + 0.03, 0.09);
    }
    const g = V('kick', 2); if (!g) return;
    const K = M.kick;
    tone(g, { t, f: K.f0, f1: K.f1, glide: K.sw, d: K.dec, v: K.v * vel, a: 0.002 });
    noise(g, { t, f: 3200, q: 1, d: 0.012, v: K.click * vel, a: 0.001 });
    if (mood === 'dark') tone(g, { t, f: 52, f1: 33, glide: 0.3, d: 0.8, v: 0.5 * vel, a: 0.004 });
  }
  function hatHit(t, h) {
    const g = V('hat', 0, (mrng() - 0.5) * 0.5); if (!g) return;
    const H = M.hat;
    noise(g, { t, f: H.f, type: H.type, q: H.q ?? 0.7, d: h.open ? H.open : H.d, v: H.v * h.v, a: H.a });
  }
  function clapHit(t, c) {
    const g = V('clap', 2); if (!g) return;
    const C = M.clap;
    for (let k = 0; k < 3; k++) noise(g, { t: t + k * 0.011, f: C.f, q: 1, d: 0.03, v: C.v * c.v * 0.9, a: 0.001 });
    noise(g, { t: t + 0.033, f: C.f * 0.9, q: 0.9, d: C.tail, v: C.v * c.v, a: 0.002 });
    tone(g, { t: t + 0.03, type: 'triangle', f: 210, f1: 140, d: 0.12, v: C.body * c.v, a: 0.002 });
  }
  function tickHit(t, k) {
    const g = V('hat', 0, (mrng() - 0.5) * 0.9); if (!g) return;
    noise(g, { t, f: k.f, q: 14, d: 0.07, v: 0.22, a: 0.001 });
  }
  function bellNote(t, b) {
    const g = V('bell', 1, b.pan); if (!g) return;
    const B = M.bell, f = mtof(b.m);
    for (const [r, a, dm] of B.partials) tone(g, { t, f: f * r, d: B.d * dm, v: B.v * b.v * a, a: 0.002 });
  }
  function riser(t, dur) {
    const g = V('fx', 1); if (!g) return;
    noise(g, { t, f: 300, f1: 7000, q: 1.3, shape: 'bell', skew: 0.93, d: dur, v: 0.3 });
    tone(g, { t, type: 'sine', f: 220, f1: 1760, glide: dur, d: dur, v: 0.05, a: dur * 0.8 });
  }
  function crash(t) {
    const g = V('fx', 1); if (!g) return;
    if (mood === 'dark') {
      noise(g, { t, f: 1500, f1: 300, q: 0.6, shape: 'bell', skew: 0.03, d: 2.2, v: 0.45 });
      tone(g, { t, f: 70, f1: 34, glide: 0.5, d: 1.6, v: 0.55, a: 0.005 });
    } else noise(g, { t, f: 2800, type: 'highpass', q: 0.6, shape: 'bell', skew: 0.04, d: 1.8, v: 0.3 });
  }

  // ---------------- scheduler -----------------------------------------------------------------------------------
  let step = 0, curBar = -1, plan = null, chordPlayed = -1, ended = false, endAt = 0, padUntil = 0;
  const t0 = (hasFinite(opts.startTime) ? opts.startTime : ctx.currentTime) + 0.06;
  let nextT = t0, lastTick = ctx.currentTime;
  const on = (layer, th = 0) => layers[layer].active && I >= th;

  function playStep(sIdx, t) {
    const bar = Math.floor(sIdx / 16), s = sIdx % 16;
    if (bar !== curBar) { curBar = bar; plan = getPlan(bar); }
    const cIdx = Math.floor(bar / M.chordBars);
    if (cIdx !== chordPlayed) {
      chordPlayed = cIdx;
      const ch = chord(cIdx), remain = ((cIdx + 1) * M.chordBars * 16 - sIdx) * stepDur;
      padVoice(t, ch, Math.max(remain, 1.2)); subVoice(t, ch, Math.max(remain, 1.2)); padUntil = t + Math.max(remain, 1.2);
    }
    const tt = t + ((s & 1) ? M.swing * stepDur : 0);
    const P = plan;
    const a = P.arp[s]; if (a && on('pluck', a.th)) pluckNote(tt, a);
    const b = P.bass[s]; if (b && on('bass', b.th)) bassNote(t, b);
    const k = P.kick[s]; if (k && on('kick', k.th)) kickHit(t, k.v);
    const h = P.hat[s]; if (h && on('hat', h.th)) hatHit(tt, h);
    const c = P.clap[s]; if (c && on('clap', c.th)) clapHit(t, c);
    for (const e of P.bells) if (e.s === s && on('bell', e.th)) bellNote(tt, e);
    for (const e of P.ticks) if (e.s === s && on('hat', e.th)) tickHit(tt, e);
    if (s === 0 && P.riser && on('fx', 0.5)) riser(t, 16 * stepDur);
    if (s === 0 && P.crash && on('fx', 0.6)) crash(t);
  }

  function updateLevels(now) {
    for (const name of LAYERS) {
      const L = layers[name], tgt = LEVEL[name](I);
      if (Math.abs(tgt - L.target) > 0.004) { L.input.gain.setTargetAtTime(tgt * L.mix, now, 0.45); L.target = tgt; }
      if (tgt > 0.005) L.lastActive = now;
      L.active = tgt > 0.005 || now - L.lastActive < 1.6;
    }
  }

  const api = {
    sid, mood, mode, bpm, stepDur, chord, getPlan, layers,
    /** Advance the scheduler up to `horizon` (context time). Called by a timer, or directly when rendering offline. */
    tick(horizon) {
      if (ended) return;
      const now = ctx.currentTime;
      if (offline) I = targetI; else { I += (targetI - I) * (1 - Math.exp(-clamp(now - lastTick, 0, 0.5) / 0.9)); }
      lastTick = now;
      updateLevels(now);
      if (!offline && nextT < now - 0.06) {                              // timer was throttled (background tab): skip, stay on the grid
        const miss = Math.ceil((now + 0.03 - nextT) / stepDur); step += miss; nextT = t0 + step * stepDur; if (now + 0.1 > padUntil) chordPlayed = -1;   // re-trigger the chord only if its pad has ended
      }
      if (horizon === undefined) horizon = now + LOOKAHEAD;
      let guard = 0;
      while (nextT < horizon && guard++ < 512) { playStep(step, nextT); step++; nextT = t0 + step * stepDur; }
    },
    setIntensity(v) { if (hasFinite(v)) targetI = clamp(v, 0, 1); },
    get intensity() { return targetI; },
    /** Fade the session in (called once on creation). */
    fadeIn(fade) {
      const now = ctx.currentTime;
      for (const f of [fadeDry, fadeWet]) {
        f.gain.cancelScheduledValues(now); f.gain.setValueAtTime(0, now);
        if (fade > 0.02) f.gain.linearRampToValueAtTime(M.level, now + fade); else f.gain.setValueAtTime(M.level, now);
      }
    },
    /** Fade out and release everything when the fade is done (driven by the audio clock, not a timer). */
    stop(fade = 1.2, at = ctx.currentTime) {
      if (ended) return;
      ended = true; fade = Math.max(0.15, fade);
      for (const f of [fadeDry, fadeWet]) {
        try { f.gain.cancelScheduledValues(at); f.gain.setValueAtTime(offline ? M.level : f.gain.value, at); f.gain.linearRampToValueAtTime(0, at + fade); } catch (e) { /* ignore */ }
      }
      endAt = at + fade + 0.15;
      const keeper = ctx.createOscillator();                             // an unconnected oscillator is our "end of fade" alarm
      keeper.onended = () => api.dispose();
      try { keeper.start(at); keeper.stop(endAt); } catch (e) { api.dispose(); }
    },
    get ended() { return ended; },
    _debug() { return { chords: chords.size, plans: plans.size, blocks: blocks.length, step }; },
    dispose() {
      ended = true;
      for (const v of Array.from(rig.voices.active)) if (v.owner === sid) v.kill();
      for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
      nodes.length = 0;
      if (rig.key && rig.key.sid === sid) rig.key = null;
      if (api.onDispose) api.onDispose(api);
    },
  };
  return api;
}
