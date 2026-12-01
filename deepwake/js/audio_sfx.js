// audio_sfx.js — procedural one-shot sound effects for DEEPWAKE (owner: AUDIO). Zero assets: every sound is
// built from oscillators and filtered noise, scheduled sample-accurately on the AudioContext timeline.
import { FLOOR, clamp, mtof, envPerc, envSustain, envBell, sweep, makeDriveCurve, hasFinite } from './audio_dsp.js';

const DRIVE = new Map();
const driveCurve = (d) => { if (!DRIVE.has(d)) DRIVE.set(d, makeDriveCurve(d)); return DRIVE.get(d); };

// --- builder primitives (each adds nodes to a Voice `g`, scheduled at absolute time o.t) ------------------------
/** Oscillator voice. o: t,type,f,f1,glide,a,d,v,det,lp,lp1,lpq,hp,hold,rel (hold => sustained envelope) */
function tone(g, o) {
  if (!(o.f > 8 && o.f < 18000)) return null;                    // inaudible / invalid partials are skipped (no NaN, no aliasing)
  const ctx = g.ctx, t = o.t, a = o.a ?? 0.004, d = o.d ?? 0.2;
  const osc = ctx.createOscillator(); osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(o.f, t);
  if (o.f1 && o.f1 !== o.f) osc.frequency.exponentialRampToValueAtTime(clamp(o.f1, 8, 18000), t + (o.glide ?? (a + d)));
  if (o.det) osc.detune.value = o.det;
  const amp = g.add(ctx.createGain()); amp.gain.value = 0;
  const tEnd = o.hold !== undefined ? envSustain(amp.gain, t, o.v ?? 0.3, a, o.hold, o.rel ?? d) : envPerc(amp.gain, t, o.v ?? 0.3, a, d);
  let node = osc;
  if (o.hp) { const f = g.add(ctx.createBiquadFilter()); f.type = 'highpass'; f.frequency.value = o.hp; node.connect(f); node = f; }
  if (o.lp) {
    const f = g.add(ctx.createBiquadFilter()); f.type = 'lowpass'; f.Q.value = o.lpq ?? 0.7;
    sweep(f.frequency, t, o.lp, o.lp1, tEnd - t); node.connect(f); node = f;
  }
  node.connect(amp); amp.connect(g.out);
  g.start(osc, t, tEnd + 0.03);
  return amp;
}
/** Filtered noise burst. o: t,color,type,f,f1,q,a,d,v,shape('perc'|'bell'),skew,drive,am:{rate,depth},hp */
function noise(g, o) {
  const ctx = g.ctx, t = o.t, a = o.a ?? 0.003, d = o.d ?? 0.2;
  const src = ctx.createBufferSource(); src.buffer = g.mgr.noise[o.color || 'white'];
  const room = Math.max(0.05, g.mgr.noise.length - (a + d) - 0.05);
  let node = src;
  if (o.drive) { const w = g.add(ctx.createWaveShaper()); w.curve = driveCurve(o.drive); node.connect(w); node = w; }
  if (o.hp) { const f = g.add(ctx.createBiquadFilter()); f.type = 'highpass'; f.frequency.value = o.hp; node.connect(f); node = f; }
  if (o.f) {
    const f = g.add(ctx.createBiquadFilter()); f.type = o.type || 'bandpass'; f.Q.value = o.q ?? 0.8;
    sweep(f.frequency, t, o.f, o.f1, a + d); node.connect(f); node = f;
  }
  const amp = g.add(ctx.createGain()); amp.gain.value = 0;
  let tEnd;
  if (o.shape === 'bell') { tEnd = envBell(amp.gain, t, a + d, o.v ?? 0.3, o.skew ?? 0.4); }
  else tEnd = envPerc(amp.gain, t, o.v ?? 0.3, a, d);
  node.connect(amp); node = amp;
  if (o.am) {                                    // amplitude modulation => grinding / rattling texture
    const am = g.add(ctx.createGain()), lfo = ctx.createOscillator(), depth = g.add(ctx.createGain());
    am.gain.value = 1 - o.am.depth * 0.5; depth.gain.value = o.am.depth * 0.5;
    lfo.frequency.value = o.am.rate; lfo.connect(depth); depth.connect(am.gain);
    node.connect(am); node = am; g.start(lfo, t, tEnd + 0.03);
  }
  node.connect(g.out);
  g.start(src, t, tEnd + 0.03, g.mgr.rand() * room);
  return amp;
}
/** Struck-glass bell: three inharmonic partials with shorter decays for the upper ones. */
function glass(g, o) {
  const d = o.d ?? 0.4, v = o.v ?? 0.25;
  tone(g, { t: o.t, f: o.f, d, v, a: o.a ?? 0.002 });
  tone(g, { t: o.t, f: o.f * 2.76, d: d * 0.5, v: v * 0.35, a: o.a ?? 0.002 });
  tone(g, { t: o.t, f: o.f * 5.4, d: d * 0.25, v: v * 0.15, a: o.a ?? 0.002 });
}
const PENTA = [0, 2, 4, 7, 9, 12];
/** Snap a free pitch ratio to the nearest pentatonic degree (so ring pitches always sit in key together). */
function snapPenta(ratio) {
  const semi = 12 * Math.log2(clamp(ratio, 0.5, 4)), oct = Math.floor(semi / 12), r = semi - 12 * oct;
  let best = 0; for (const p of PENTA) if (Math.abs(p - r) < Math.abs(best - r)) best = p;
  return oct * 12 + best;
}

// --- sound definitions ---------------------------------------------------------------------------------------
// build(g, t, P, o): g = Voice, t = start time, P = pitch ratio, o = caller opts. trim = per-sound loudness trim.
const DEFS = {
  uiHover: { prio: 1, gap: 0.04, trim: 0.86, wet: 0.12, build(g, t, P) {
    glass(g, { t, f: 2300 * P, d: 0.07, v: 0.14 });
    tone(g, { t, f: 3500 * P, d: 0.03, v: 0.04 });
  } },
  uiClick: { prio: 2, gap: 0.03, trim: 0.6, wet: 0.2, build(g, t, P) {
    glass(g, { t, f: 1250 * P, d: 0.2, v: 0.3 });
    tone(g, { t, f: 330 * P, f1: 150 * P, glide: 0.05, d: 0.07, v: 0.28 });
    noise(g, { t, hp: 5000, d: 0.012, v: 0.05 });
  } },
  uiBack: { prio: 2, gap: 0.03, trim: 0.76, wet: 0.2, build(g, t, P) {
    tone(g, { t, f: 880 * P, f1: 560 * P, glide: 0.12, d: 0.16, v: 0.24, lp: 3000 });
    glass(g, { t: t + 0.01, f: 660 * P, d: 0.18, v: 0.16 });
    tone(g, { t, f: 220 * P, f1: 120 * P, d: 0.08, v: 0.18 });
  } },
  uiOpen: { prio: 2, gap: 0.05, trim: 0.84, wet: 0.3, build(g, t, P) {
    noise(g, { t, f: 500, f1: 3000, q: 1.1, shape: 'bell', skew: 0.7, d: 0.3, v: 0.1 });
    glass(g, { t: t + 0.05, f: 880 * P, d: 0.35, v: 0.2 });
    glass(g, { t: t + 0.11, f: 1320 * P, d: 0.4, v: 0.17 });
  } },
  countBeep: { prio: 3, gap: 0.2, trim: 1.05, wet: 0.18, duck: [0.25, 0.2, 0.3], build(g, t, P) {
    tone(g, { t, type: 'triangle', f: 659.25 * P, d: 0.3, v: 0.42, lp: 4000 });
    tone(g, { t, f: 1318.5 * P, d: 0.16, v: 0.12 });
    tone(g, { t, f: 165 * P, f1: 110 * P, d: 0.14, v: 0.2 });
  } },
  countGo: { prio: 3, gap: 0.2, trim: 0.79, wet: 0.3, duck: [0.35, 0.4, 0.5], build(g, t, P) {
    tone(g, { t, type: 'sawtooth', f: 1318.5 * P, d: 0.7, v: 0.2, lp: 7000, lp1: 2500, a: 0.005, det: -5 });
    tone(g, { t, type: 'sawtooth', f: 1318.5 * P, d: 0.7, v: 0.2, lp: 7000, lp1: 2500, a: 0.005, det: 5 });
    tone(g, { t, f: 2637 * P, d: 0.55, v: 0.18 });
    tone(g, { t, f: 659.25 * P, d: 0.6, v: 0.25 });
    tone(g, { t, f: 140, f1: 55, glide: 0.2, d: 0.4, v: 0.4 });
    noise(g, { t, f: 900, f1: 7000, q: 1.2, shape: 'bell', skew: 0.35, d: 0.4, v: 0.14 });
  } },
  ring: { prio: 3, gap: 0.05, trim: 1.0, wet: 0.45, build(g, t, P, o) {
    // pitch climbs the pentatonic scale with the ring streak (opts.streak = 0,1,2.. or opts.pitch ratio)
    const semi = hasFinite(o.streak) ? PENTA[Math.min(5, Math.max(0, Math.floor(o.streak))) % 6] + 12 * Math.floor(Math.max(0, o.streak) / 6) : snapPenta(P);
    const f = 587.33 * Math.pow(2, Math.min(semi, 24) / 12);
    tone(g, { t, f, d: 0.7, v: 0.26 });
    tone(g, { t, type: 'triangle', f, d: 0.5, v: 0.1, lp: 5000 });
    tone(g, { t: t + 0.022, f: f * 1.5, d: 0.6, v: 0.2 });
    tone(g, { t: t + 0.045, f: f * 2, d: 0.55, v: 0.2 });
    tone(g, { t: t + 0.075, f: f * 3, d: 0.45, v: 0.12 });
    tone(g, { t: t + 0.11, f: f * 4, d: 0.4, v: 0.07 });
    tone(g, { t, f: f * 0.5, f1: f * 0.4, glide: 0.15, d: 0.2, v: 0.26 });          // soft body "pluck"
    noise(g, { t, hp: 6000, d: 0.05, v: 0.07 });
  } },
  pearl: { prio: 1, gap: 0.03, trim: 1.33, wet: 0.28, build(g, t, P, o) {
    const f = 1850 * P * (0.93 + g.mgr.rand() * 0.16);
    tone(g, { t, f, f1: f * 1.04, glide: 0.04, d: 0.12, v: 0.2, a: 0.002 });
    tone(g, { t, f: f * 2.76, d: 0.06, v: 0.06, a: 0.002 });
    noise(g, { t, hp: 7000, d: 0.01, v: 0.04 });
  } },
  boostOn: { prio: 3, gap: 0.12, trim: 0.82, wet: 0.25, duck: [0.3, 0.3, 0.5], build(g, t, P) {
    noise(g, { t, f: 250, f1: 4200, q: 1.1, shape: 'bell', skew: 0.7, d: 0.7, v: 0.55 });
    tone(g, { t, type: 'sawtooth', f: 110 * P, f1: 720 * P, glide: 0.6, d: 0.7, v: 0.1, lp: 900, lp1: 3500 });
    tone(g, { t, f: 100, f1: 38, glide: 0.25, d: 0.42, v: 0.85 });
    for (const m of [1800, 2400, 3200]) tone(g, { t: t + 0.05, f: m * P, f1: m * 1.2 * P, glide: 0.5, d: 0.55, v: 0.05 });
  } },
  boostOff: { prio: 2, gap: 0.12, trim: 1.0, wet: 0.2, build(g, t, P) {
    noise(g, { t, f: 2800, f1: 320, q: 0.9, shape: 'bell', skew: 0.2, d: 0.5, v: 0.3 });
    tone(g, { t, f: 220 * P, f1: 70 * P, glide: 0.3, d: 0.4, v: 0.22, lp: 900 });
    tone(g, { t, f: 70, f1: 36, d: 0.3, v: 0.28 });
  } },
  scrape: { prio: 1, gap: 0.09, trim: 2.8, wet: 0.08, build(g, t, P) {
    noise(g, { t, f: 1700 * P, f1: 2700 * P, q: 2.2, a: 0.006, d: 0.22, v: 0.45, am: { rate: 61, depth: 0.85 } });
    noise(g, { t, f: 5200, type: 'highpass', q: 0.7, d: 0.14, v: 0.12, a: 0.004 });
    tone(g, { t, type: 'sawtooth', f: 1500 * P, f1: 1180 * P, glide: 0.2, d: 0.2, v: 0.05, lp: 2400, lpq: 6 });
  } },
  hit: { prio: 4, gap: 0.1, trim: 0.45, wet: 0.28, duck: [0.5, 0.35, 0.6], build(g, t, P) {
    tone(g, { t, f: 140, f1: 34, glide: 0.3, d: 0.5, v: 0.95, a: 0.002 });
    noise(g, { t, f: 3200, f1: 420, q: 0.8, a: 0.002, d: 0.32, v: 0.6, drive: 4 });
    tone(g, { t, type: 'triangle', f: 520 * P, f1: 85 * P, glide: 0.4, d: 0.42, v: 0.3, lp: 1500 });
    noise(g, { t, color: 'brown', f: 320, type: 'lowpass', d: 0.55, v: 0.6, a: 0.004 });
  } },
  bump: { prio: 2, gap: 0.08, trim: 0.75, wet: 0.15, duck: [0.2, 0.15, 0.3], build(g, t, P) {
    tone(g, { t, f: 105 * P, f1: 48 * P, glide: 0.14, d: 0.24, v: 0.6, a: 0.002 });
    noise(g, { t, f: 1800, f1: 500, q: 0.9, a: 0.002, d: 0.12, v: 0.3, drive: 3 });
    glass(g, { t, f: 740 * P, d: 0.14, v: 0.06 });
  } },
  lap: { prio: 3, gap: 0.2, trim: 0.9, wet: 0.42, duck: [0.3, 0.4, 0.6], build(g, t, P) {
    [[659.25, 0], [987.77, 0.13], [1318.5, 0.26]].forEach(([f, dt], i) => {
      glass(g, { t: t + dt, f: f * P, d: i === 2 ? 1.1 : 0.55, v: 0.3 });
      tone(g, { t: t + dt, type: 'triangle', f: f * P, d: i === 2 ? 0.9 : 0.4, v: 0.1, lp: 4000 });
    });
    tone(g, { t, f: 110, f1: 82, d: 0.3, v: 0.3 });
  } },
  finalLap: { prio: 4, gap: 0.3, trim: 0.82, wet: 0.3, duck: [0.35, 0.8, 0.6], build(g, t, P) {
    const seq = [[880, 0], [880, 0.12], [1046.5, 0.24], [1318.5, 0.36]];
    seq.forEach(([f, dt]) => {
      tone(g, { t: t + dt, type: 'sawtooth', f: f * P, d: 0.14, v: 0.17, lp: 4200, a: 0.003 });
      tone(g, { t: t + dt, type: 'square', f: f * P, d: 0.14, v: 0.06, lp: 3000, a: 0.003 });
    });
    tone(g, { t: t + 0.5, type: 'sawtooth', f: 1760 * P, hold: 0.35, rel: 0.35, a: 0.01, v: 0.15, lp: 5000, det: 6 });
    tone(g, { t: t + 0.5, type: 'sawtooth', f: 1760 * P, hold: 0.35, rel: 0.35, a: 0.01, v: 0.15, lp: 5000, det: -6 });
    tone(g, { t: t + 0.5, f: 880 * P, hold: 0.35, rel: 0.4, a: 0.01, v: 0.2 });
    for (let i = 0; i < 3; i++) tone(g, { t: t + i * 0.24, f: 110, f1: 70, glide: 0.1, d: 0.14, v: 0.45 });
    noise(g, { t: t + 0.4, f: 800, f1: 6000, q: 1.2, shape: 'bell', skew: 0.7, d: 0.5, v: 0.12 });
  } },
  finish: { prio: 4, gap: 0.3, trim: 0.63, wet: 0.4, duck: [0.45, 1.2, 0.8], build(g, t, P) {
    const stab = (t0, notes, hold, rel, v) => notes.forEach((m) => {
      for (const det of [-7, 7]) tone(g, { t: t0, type: 'sawtooth', f: mtof(m) * P, det, hold, rel, a: 0.012, v, lp: 4200, lp1: 1800 });
    });
    stab(t, [72, 76, 79, 84], 0.07, 0.12, 0.07);
    stab(t + 0.26, [76, 79, 84, 88], 0.55, 0.7, 0.07);
    stab(t + 0.26, [60, 67], 0.55, 0.7, 0.1);
    for (const [dt, m] of [[0.32, 96], [0.42, 100], [0.52, 103]]) glass(g, { t: t + dt, f: mtof(m) * P, d: 0.7, v: 0.1 });
    tone(g, { t, f: 130, f1: 52, glide: 0.2, d: 0.4, v: 0.6 });
    tone(g, { t: t + 0.26, f: 130, f1: 52, glide: 0.2, d: 0.7, v: 0.6 });
    noise(g, { t: t + 0.26, f: 3000, type: 'highpass', shape: 'bell', skew: 0.1, d: 0.9, v: 0.1 });
  } },
  win: { prio: 4, gap: 0.5, trim: 0.66, wet: 0.5, duck: [0.45, 2.2, 1.0], build(g, t, P) {
    const arp = [72, 76, 79, 84, 88, 91, 96];
    arp.forEach((m, i) => {
      const tt = t + i * 0.085;
      glass(g, { t: tt, f: mtof(m) * P, d: 0.7, v: 0.2 });
      tone(g, { t: tt, type: 'triangle', f: mtof(m) * P, d: 0.45, v: 0.1, lp: 5000 });
    });
    const t2 = t + arp.length * 0.085 + 0.05;
    for (const m of [60, 72, 76, 79, 84]) tone(g, { t: t2, f: mtof(m) * P, hold: 0.9, rel: 1.4, a: 0.02, v: 0.1 });
    for (const m of [72, 79, 84]) tone(g, { t: t2, type: 'sawtooth', f: mtof(m) * P, hold: 0.6, rel: 1.2, a: 0.03, v: 0.04, lp: 2600 });
    for (const [dt, m] of [[0.1, 100], [0.28, 103], [0.5, 108]]) glass(g, { t: t2 + dt, f: mtof(m) * P, d: 0.9, v: 0.07 });
    tone(g, { t: t2, f: 130.8, f1: 65, glide: 0.25, d: 0.8, v: 0.5 });
    noise(g, { t: t2, f: 6000, type: 'highpass', shape: 'bell', skew: 0.1, d: 1.3, v: 0.07 });
  } },
  lose: { prio: 4, gap: 0.5, trim: 0.73, wet: 0.55, duck: [0.3, 1.4, 0.8], build(g, t, P) {
    [[76, 0], [74, 0.36], [71, 0.72], [69, 1.1]].forEach(([m, dt], i) => {
      tone(g, { t: t + dt, f: mtof(m) * P, d: 0.9, v: 0.2, lp: 2200, a: 0.02 });
      tone(g, { t: t + dt, type: 'triangle', f: mtof(m) * P, d: 0.7, v: 0.1, lp: 1500, a: 0.02 });
      if (i === 3) tone(g, { t: t + dt, f: mtof(m - 24) * P, hold: 0.9, rel: 1.4, a: 0.1, v: 0.22 });
    });
    tone(g, { t: t + 1.1, f: mtof(64) * P, hold: 0.7, rel: 1.4, a: 0.1, v: 0.12, lp: 1400 });
  } },
  overtake: { prio: 2, gap: 0.25, trim: 2.0, wet: 0.22, build(g, t, P) {
    noise(g, { t, f: 500, f1: 4200, q: 1.0, shape: 'bell', skew: 0.75, d: 0.3, v: 0.32 });
    tone(g, { t, f: 480 * P, f1: 1500 * P, glide: 0.22, d: 0.26, v: 0.14, lp: 3500 });
    glass(g, { t: t + 0.17, f: 1568 * P, d: 0.25, v: 0.1 });
  } },
  passed: { prio: 2, gap: 0.25, trim: 2.3, wet: 0.18, build(g, t, P) {
    noise(g, { t, f: 3000, f1: 380, q: 0.9, shape: 'bell', skew: 0.25, d: 0.34, v: 0.26 });
    tone(g, { t, type: 'triangle', f: 640 * P, f1: 240 * P, glide: 0.25, d: 0.28, v: 0.14, lp: 1800 });
  } },
  bubble: { prio: 1, gap: 0.04, trim: 1.1, wet: 0.18, build(g, t, P) {
    const r = g.mgr.rand;
    const f = (340 + r() * 760) * P;
    tone(g, { t, f, f1: f * (1.35 + r() * 0.5), glide: 0.05, d: 0.085, v: 0.2, a: 0.004 });
    if (r() < 0.4) { const f2 = f * (1.1 + r() * 0.3); tone(g, { t: t + 0.05 + r() * 0.06, f: f2, f1: f2 * 1.4, glide: 0.04, d: 0.06, v: 0.11, a: 0.003 }); }
  } },
  whoosh: { prio: 2, gap: 0.05, trim: 2.5, wet: 0.2, build(g, t, P) {
    noise(g, { t, f: 350, f1: 2200, q: 0.7, shape: 'bell', skew: 0.45, d: 0.55, v: 0.38 });
    noise(g, { t, f: 2200, f1: 500, q: 0.7, shape: 'bell', skew: 0.55, d: 0.55, v: 0.12, color: 'pink' });
  } },
};

export { tone, noise, glass };
export const SFX_NAMES = Object.keys(DEFS);

/** rig: { ctx, voices, buses:{sfx,sfxWet}, duck(amt,hold,rel,t), noise, rand } */
export function createSfx(rig) {
  const last = {};
  function play(name, o = {}) {
    const def = DEFS[name];
    if (!def) return false;
    const ctx = rig.ctx;
    const t = hasFinite(o.time) ? o.time : ctx.currentTime + 0.012;
    if (def.gap && last[name] !== undefined && t - last[name] < def.gap && t >= last[name]) return false;
    const P = clamp(hasFinite(o.pitch) && o.pitch > 0 ? o.pitch : 1, 0.25, 4);
    const gain = (def.trim ?? 1) * (hasFinite(o.gain) ? clamp(o.gain, 0, 2) : 1);
    if (gain <= 0.001) return false;
    const g = rig.voices.begin('sfx', def.prio, rig.buses.sfx, { pan: hasFinite(o.pan) ? clamp(o.pan, -1, 1) : 0, gain });
    if (!g) return false;
    last[name] = t;
    try {
      if (def.wet) { const s = g.add(ctx.createGain()); s.gain.value = def.wet; g.out.connect(s); s.connect(rig.buses.sfxWet); }
      def.build(g, t, P, o);
      if (def.duck) rig.duck(def.duck[0], def.duck[1], def.duck[2], t);
    } catch (e) { /* a failing voice must never break the game */ }
    if (g.live <= 0) g.dispose();
    return true;
  }
  return { play, names: SFX_NAMES, trims: DEFS };
}
