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
const PENT_MAJ = [0, 2, 4, 7, 9], PENT_MIN = [0, 3, 5, 7, 10];
/** Tonal context of the currently playing score (rig.key is set by audio_music.js), so chimes/stingers are always
 *  in key with the music. Defaults to D major (the original hard-coded centre) when no music is running.
 *  shift = transposition of the C-based note numbers used below into the music key (range -6..+5 semitones). */
function keyInfo(rig) {
  const k = rig.key || { pc: 2, major: true };
  const major = !!k.major;
  const shift = ((k.pc + 6) % 12) - 6, shiftA = ((k.pc - 9 + 18) % 12) - 6;     // C-based and A-based transpositions
  return { pc: k.pc, major, shift, R: 72 + shift, RA: 69 + shiftA, third: major ? 4 : 3, pent: major ? PENT_MAJ : PENT_MIN };
}
/** n-th degree of the key's pentatonic scale (n may be negative or > 4: wraps by octaves), as semitones above the root. */
function pentDegree(K, n) { const L = K.pent.length, o = Math.floor(n / L); return K.pent[((n % L) + L) % L] + 12 * o; }
/** Nearest pentatonic degree (semitones above the root) to a free pitch offset in semitones. */
function snapToKey(K, semis) {
  const oct = Math.floor(semis / 12), r = semis - 12 * oct; let best = 0;
  for (const p of [...K.pent, 12]) if (Math.abs(p - r) < Math.abs(best - r)) best = p;
  return oct * 12 + best;
}

// --- sound definitions ---------------------------------------------------------------------------------------
// build(g, t, P, o, K, st): g = Voice, t = start time, P = pitch ratio, o = caller opts, K = key info of the running score
// (see keyInfo), st = per-engine state. trim = per-sound loudness trim; wet = reverb send; duck = [amount, hold, release] for music.
const DEFS = {
  uiHover: { prio: 1, gap: 0.04, trim: 1.3, wet: 0.12, build(g, t, P) {
    glass(g, { t, f: 2349.3 * P, d: 0.07, v: 0.14 });
    tone(g, { t, f: 3520 * P, d: 0.03, v: 0.04 });
  } },
  uiClick: { prio: 2, gap: 0.03, trim: 0.9, wet: 0.2, build(g, t, P) {
    glass(g, { t, f: 1174.7 * P, d: 0.2, v: 0.3 });
    tone(g, { t, f: 330 * P, f1: 150 * P, glide: 0.05, d: 0.07, v: 0.28 });
    noise(g, { t, hp: 5000, d: 0.012, v: 0.05 });
  } },
  uiBack: { prio: 2, gap: 0.03, trim: 1.05, wet: 0.2, build(g, t, P) {
    tone(g, { t, f: 880 * P, f1: 560 * P, glide: 0.12, d: 0.16, v: 0.24, lp: 3000 });
    glass(g, { t: t + 0.01, f: 660 * P, d: 0.18, v: 0.16 });
    tone(g, { t, f: 220 * P, f1: 120 * P, d: 0.08, v: 0.18 });
  } },
  uiOpen: { prio: 2, gap: 0.05, trim: 1.2, wet: 0.3, build(g, t, P) {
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
  ring: { prio: 3, gap: 0.05, trim: 1.0, wet: 0.45, build(g, t, P, o, K) {
    // pitch climbs the key's pentatonic scale with the ring streak (opts.streak = 0,1,2.. or a free opts.pitch ratio
    // which is snapped to the nearest scale degree), so a chain of rings plays a rising melody in key with the music
    const deg = hasFinite(o.streak) ? Math.floor(Math.max(0, o.streak)) : null;
    const semi = Math.min(24, deg !== null ? pentDegree(K, deg) : snapToKey(K, 12 * Math.log2(clamp(P, 0.5, 4))));
    const f = mtof(K.R) * Math.pow(2, semi / 12);                                  // tonic: D5 / A4 / E5 for the three circuits
    tone(g, { t, f, d: 0.7, v: 0.26 });
    tone(g, { t, type: 'triangle', f, d: 0.5, v: 0.1, lp: 5000 });
    tone(g, { t: t + 0.022, f: f * 1.5, d: 0.6, v: 0.2 });
    tone(g, { t: t + 0.045, f: f * 2, d: 0.55, v: 0.2 });
    tone(g, { t: t + 0.075, f: f * 3, d: 0.45, v: 0.12 });
    tone(g, { t: t + 0.11, f: f * 4, d: 0.4, v: 0.07 });
    tone(g, { t, f: f * 0.5, f1: f * 0.4, glide: 0.15, d: 0.2, v: 0.26 });          // soft body "pluck"
    noise(g, { t, hp: 6000, d: 0.05, v: 0.07 });
  } },
  pearl: { prio: 1, gap: 0.03, trim: 1.33, wet: 0.28, build(g, t, P, o, K, st) {
    // consecutive pearls (< 0.45 s apart) climb and fall through the key's pentatonic scale, like running a harp
    // across the strings (an isolated pearl is the bright tonic)
    const run = st.pearlT !== undefined && t - st.pearlT < 0.45 && t >= st.pearlT ? st.pearlRun + 1 : 0;
    st.pearlT = t; st.pearlRun = run;
    const n = run % 14, idx = n < 7 ? n : 13 - n;                       // 0..6..0 ping-pong over ~1.5 octaves
    const f = mtof(K.R + 12 + pentDegree(K, idx)) * P;
    tone(g, { t, f, f1: f * 1.012, glide: 0.04, d: 0.13, v: 0.2, a: 0.002 });
    tone(g, { t, f: f * 2, d: 0.07, v: 0.07, a: 0.002 });
    tone(g, { t, f: f * 2.76, d: 0.05, v: 0.04, a: 0.002 });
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
  bump: { prio: 2, gap: 0.08, trim: 0.75, wet: 0.15, duck: [0.2, 0.15, 0.3], build(g, t, P, o, K) {
    tone(g, { t, f: 105 * P, f1: 48 * P, glide: 0.14, d: 0.24, v: 0.6, a: 0.002 });
    noise(g, { t, f: 1800, f1: 500, q: 0.9, a: 0.002, d: 0.12, v: 0.3, drive: 3 });
    glass(g, { t, f: mtof(K.R + 7) * P, d: 0.14, v: 0.06 });
  } },
  lap: { prio: 3, gap: 0.2, trim: 0.9, wet: 0.42, duck: [0.3, 0.4, 0.6], build(g, t, P, o, K) {
    // tonic - fifth - octave chime in the music's key (register kept around 590..880 Hz)
    const r = K.R < 72 ? K.R + 12 : K.R;
    [[0, 0], [7, 0.13], [12, 0.26]].forEach(([semi, dt], i) => {
      const f = mtof(r + semi) * P;
      glass(g, { t: t + dt, f, d: i === 2 ? 1.1 : 0.55, v: 0.3 });
      tone(g, { t: t + dt, type: 'triangle', f, d: i === 2 ? 0.9 : 0.4, v: 0.1, lp: 4000 });
    });
    tone(g, { t, f: mtof(r - 36), f1: mtof(r - 36) * 0.75, d: 0.3, v: 0.3 });
  } },
  finalLap: { prio: 4, gap: 0.3, trim: 0.82, wet: 0.3, duck: [0.35, 0.8, 0.6], build(g, t, P, o, K) {
    // urgent root-root-third-fifth run, then a held octave pad on the root (key + mode aware)
    const r = K.RA + 12;
    const seq = [[r, 0], [r, 0.12], [r + K.third, 0.24], [r + 7, 0.36]];
    seq.forEach(([m, dt]) => {
      tone(g, { t: t + dt, type: 'sawtooth', f: mtof(m) * P, d: 0.14, v: 0.17, lp: 4200, a: 0.003 });
      tone(g, { t: t + dt, type: 'square', f: mtof(m) * P, d: 0.14, v: 0.06, lp: 3000, a: 0.003 });
    });
    const fh = mtof(r + 12) * P;
    tone(g, { t: t + 0.5, type: 'sawtooth', f: fh, hold: 0.35, rel: 0.35, a: 0.01, v: 0.15, lp: 5000, det: 6 });
    tone(g, { t: t + 0.5, type: 'sawtooth', f: fh, hold: 0.35, rel: 0.35, a: 0.01, v: 0.15, lp: 5000, det: -6 });
    tone(g, { t: t + 0.5, f: fh * 0.5, hold: 0.35, rel: 0.4, a: 0.01, v: 0.2 });
    for (let i = 0; i < 3; i++) tone(g, { t: t + i * 0.24, f: mtof(K.RA - 24), f1: mtof(K.RA - 24) * 0.64, glide: 0.1, d: 0.14, v: 0.45 });
    noise(g, { t: t + 0.4, f: 800, f1: 6000, q: 1.2, shape: 'bell', skew: 0.7, d: 0.5, v: 0.12 });
  } },
  finish: { prio: 4, gap: 0.3, trim: 0.63, wet: 0.4, duck: [0.45, 1.2, 0.8], build(g, t, P, o, K) {
    // two fanfare stabs on the key's tonic chord (major third in lydian/major circuits, minor third in the darker ones)
    const R = K.R, T = K.third;
    const stab = (t0, notes, hold, rel, v) => notes.forEach((m) => {
      for (const det of [-7, 7]) tone(g, { t: t0, type: 'sawtooth', f: mtof(m) * P, det, hold, rel, a: 0.012, v, lp: 4200, lp1: 1800 });
    });
    stab(t, [R, R + T, R + 7, R + 12], 0.07, 0.12, 0.07);
    stab(t + 0.26, [R + T, R + 7, R + 12, R + 12 + T], 0.55, 0.7, 0.07);
    stab(t + 0.26, [R - 12, R - 5], 0.55, 0.7, 0.1);
    for (const [dt, m] of [[0.32, R + 24], [0.42, R + 24 + T], [0.52, R + 31]]) glass(g, { t: t + dt, f: mtof(m) * P, d: 0.7, v: 0.1 });
    tone(g, { t, f: 130, f1: 52, glide: 0.2, d: 0.4, v: 0.6 });
    tone(g, { t: t + 0.26, f: 130, f1: 52, glide: 0.2, d: 0.7, v: 0.6 });
    noise(g, { t: t + 0.26, f: 3000, type: 'highpass', shape: 'bell', skew: 0.1, d: 0.9, v: 0.1 });
  } },
  win: { prio: 4, gap: 0.5, trim: 0.66, wet: 0.5, duck: [0.45, 2.2, 1.0], build(g, t, P, o, K) {
    // rising arpeggio through the tonic chord, then a big sustained chord + glass shimmer (key + mode aware)
    const R = K.R, T = K.third;
    const arp = [R, R + T, R + 7, R + 12, R + 12 + T, R + 19, R + 24];
    arp.forEach((m, i) => {
      const tt = t + i * 0.085;
      glass(g, { t: tt, f: mtof(m) * P, d: 0.7, v: 0.2 });
      tone(g, { t: tt, type: 'triangle', f: mtof(m) * P, d: 0.45, v: 0.1, lp: 5000 });
    });
    const t2 = t + arp.length * 0.085 + 0.05;
    for (const m of [R - 12, R, R + T, R + 7, R + 12]) tone(g, { t: t2, f: mtof(m) * P, hold: 0.9, rel: 1.4, a: 0.02, v: 0.1 });
    for (const m of [R, R + 7, R + 12]) tone(g, { t: t2, type: 'sawtooth', f: mtof(m) * P, hold: 0.6, rel: 1.2, a: 0.03, v: 0.04, lp: 2600 });
    for (const [dt, m] of [[0.1, R + 24 + T], [0.28, R + 24 + 7], [0.5, R + 36]]) glass(g, { t: t2 + dt, f: mtof(Math.min(m, 108)) * P, d: 0.9, v: 0.07 });
    tone(g, { t: t2, f: mtof(R - 24), f1: mtof(R - 24) * 0.5, glide: 0.25, d: 0.8, v: 0.5 });
    noise(g, { t: t2, f: 6000, type: 'highpass', shape: 'bell', skew: 0.1, d: 1.3, v: 0.07 });
  } },
  lose: { prio: 4, gap: 0.5, trim: 0.73, wet: 0.55, duck: [0.3, 1.4, 0.8], build(g, t, P, o, K) {
    // slow descending minor line resolving on the tonic, with a low pedal underneath (A-based register, in key)
    const R = K.RA;
    [[R + 7, 0], [R + 5, 0.36], [R + 2, 0.72], [R, 1.1]].forEach(([m, dt], i) => {
      tone(g, { t: t + dt, f: mtof(m) * P, d: 0.9, v: 0.2, lp: 2200, a: 0.02 });
      tone(g, { t: t + dt, type: 'triangle', f: mtof(m) * P, d: 0.7, v: 0.1, lp: 1500, a: 0.02 });
      if (i === 3) tone(g, { t: t + dt, f: mtof(m - 24) * P, hold: 0.9, rel: 1.4, a: 0.1, v: 0.22 });
    });
    tone(g, { t: t + 1.1, f: mtof(R - 5) * P, hold: 0.7, rel: 1.4, a: 0.1, v: 0.12, lp: 1400 });
  } },
  overtake: { prio: 2, gap: 0.25, trim: 2.0, wet: 0.22, build(g, t, P, o, K) {
    noise(g, { t, f: 500, f1: 4200, q: 1.0, shape: 'bell', skew: 0.75, d: 0.3, v: 0.32 });
    tone(g, { t, f: 480 * P, f1: 1500 * P, glide: 0.22, d: 0.26, v: 0.14, lp: 3500 });
    glass(g, { t: t + 0.17, f: mtof(K.R + 19) * P, d: 0.25, v: 0.1 });
  } },
  passed: { prio: 2, gap: 0.25, trim: 2.3, wet: 0.18, build(g, t, P) {
    noise(g, { t, f: 3000, f1: 380, q: 0.9, shape: 'bell', skew: 0.25, d: 0.34, v: 0.26 });
    tone(g, { t, type: 'triangle', f: 640 * P, f1: 240 * P, glide: 0.25, d: 0.28, v: 0.14, lp: 1800 });
  } },
  bubble: { prio: 1, gap: 0.04, trim: 1.35, wet: 0.18, build(g, t, P) {
    const r = g.mgr.rand;
    const f = (340 + r() * 760) * P;
    tone(g, { t, f, f1: f * (1.35 + r() * 0.5), glide: 0.05, d: 0.085, v: 0.2, a: 0.004 });
    if (r() < 0.4) { const f2 = f * (1.1 + r() * 0.3); tone(g, { t: t + 0.05 + r() * 0.06, f: f2, f1: f2 * 1.4, glide: 0.04, d: 0.06, v: 0.11, a: 0.003 }); }
  } },
  // ---- flow (near misses build a chain; boosting cashes it in; a hit or a missed ring loses it) ----
  nearMiss: { prio: 3, gap: 0.08, trim: 1.6, wet: 0.3, build(g, t, P, o, K) {
    // a tight air-rip past the obstacle, then a bright chime one step higher for every link in the chain
    const deg = Math.min(14, Math.max(0, Math.floor(hasFinite(o.streak) ? o.streak : 0)));
    const f = mtof(K.R + 12 + pentDegree(K, deg)) * P;
    noise(g, { t, f: 700, f1: 5200, q: 1.3, shape: 'bell', skew: 0.2, d: 0.22, v: 0.42 });
    noise(g, { t: t + 0.03, f: 4200, f1: 900, q: 0.9, shape: 'bell', skew: 0.3, d: 0.2, v: 0.12, color: 'pink' });
    glass(g, { t: t + 0.06, f, d: 0.32, v: 0.16 });
    tone(g, { t: t + 0.06, type: 'triangle', f: f * 0.5, d: 0.14, v: 0.08, lp: 3000 });
  } },
  flowCash: { prio: 4, gap: 0.2, trim: 0.9, wet: 0.45, duck: [0.3, 0.35, 0.5], build(g, t, P, o, K) {
    // a rising arpeggio through the key (longer chains climb higher), over a deep thump
    const n = 3 + Math.min(3, Math.floor((hasFinite(o.chain) ? o.chain : 3) / 4));
    for (let i = 0; i < n; i++) glass(g, { t: t + i * 0.045, f: mtof(K.R + pentDegree(K, i * 2)) * P, d: 0.45 - i * 0.04, v: 0.16 + i * 0.015 });
    tone(g, { t, type: 'sawtooth', f: mtof(K.R - 12) * P, f1: mtof(K.R + 7) * P, glide: 0.3, d: 0.38, v: 0.09, lp: 1200, lp1: 5200 });
    tone(g, { t, f: 90, f1: 40, glide: 0.2, d: 0.34, v: 0.6 });
    noise(g, { t, f: 400, f1: 6000, q: 0.9, shape: 'bell', skew: 0.6, d: 0.45, v: 0.16 });
  } },
  flowLost: { prio: 3, gap: 0.25, trim: 1.3, wet: 0.3, build(g, t, P, o, K) {
    // the chain's chime falling away, muffled
    const f = mtof(K.R + 12) * P;
    tone(g, { t, type: 'triangle', f, f1: f * 0.5, glide: 0.32, d: 0.36, v: 0.2, lp: 2600, lp1: 700 });
    tone(g, { t: t + 0.09, type: 'triangle', f: f * 0.75, f1: f * 0.375, glide: 0.3, d: 0.34, v: 0.15, lp: 2000, lp1: 500 });
    noise(g, { t, f: 2400, f1: 300, q: 0.8, shape: 'bell', skew: 0.2, d: 0.35, v: 0.12 });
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
  const last = {}, st = {};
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
      def.build(g, t, P, o, keyInfo(rig), st);
      if (def.duck) rig.duck(def.duck[0], def.duck[1], def.duck[2], t);
    } catch (e) { /* a failing voice must never break the game */ }
    if (g.live <= 0) g.dispose();
    return true;
  }
  return { play, names: SFX_NAMES, trims: DEFS };
}
