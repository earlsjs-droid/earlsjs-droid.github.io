// audio_dsp.js — low-level WebAudio building blocks for the DEEPWAKE audio engine (owner: AUDIO).
// Pure helpers: envelopes, noise buffers, a feedback-delay-network reverb, a soft clipper and a voice manager
// that tracks groups of nodes so they can be stolen (polyphony limit) and are always disconnected when finished.
import { mulberry32 } from './config.js';

export const FLOOR = 1e-4;                      // -80 dB: "silence" for exponential ramps (never 0, never audible)
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const dbToGain = (db) => Math.pow(10, db / 20);
export const hasFinite = (x) => typeof x === 'number' && Number.isFinite(x);

// ---------------------------------------------------------------------------------------------------------
// Envelopes (all start and end at FLOOR, so voices never click)
// ---------------------------------------------------------------------------------------------------------
/** Percussive: linear attack, exponential decay to -80 dB over `dur`. Returns the end time. */
export function envPerc(param, t, peak, atk, dur) {
  param.setValueAtTime(FLOOR, t);
  param.linearRampToValueAtTime(Math.max(peak, FLOOR * 2), t + atk);
  param.exponentialRampToValueAtTime(FLOOR, t + atk + dur);
  return t + atk + dur;
}
/** Sustained: linear attack, hold at peak, exponential release. Returns the end time. */
export function envSustain(param, t, peak, atk, hold, rel) {
  param.setValueAtTime(FLOOR, t);
  param.linearRampToValueAtTime(Math.max(peak, FLOOR * 2), t + atk);
  param.setValueAtTime(Math.max(peak, FLOOR * 2), t + atk + hold);
  param.exponentialRampToValueAtTime(FLOOR, t + atk + hold + rel);
  return t + atk + hold + rel;
}
/** Smooth swell (sin^2 bell with its maximum at `skew` of the duration). Starts/ends at exactly 0. */
export function envBell(param, t, dur, peak, skew = 0.5) {
  const n = 32, curve = new Float32Array(n);
  const k = Math.log(0.5) / Math.log(clamp(skew, 0.05, 0.95));
  for (let i = 0; i < n; i++) { const x = i / (n - 1); const s = Math.sin(Math.PI * Math.pow(x, k)); curve[i] = peak * s * s; }
  param.setValueCurveAtTime(curve, t, dur);
  return t + dur;
}
/** Exponential frequency/cutoff sweep from `a` to `b` between t and t+dur. */
export function sweep(param, t, a, b, dur) {
  param.setValueAtTime(Math.max(a, 1), t);
  if (b && b !== a) param.exponentialRampToValueAtTime(Math.max(b, 1), t + dur);
}

// ---------------------------------------------------------------------------------------------------------
// Noise buffers (shared per context, deterministic, seamless loop)
// ---------------------------------------------------------------------------------------------------------
export function makeNoiseBuffers(ctx, seed = 1337) {
  const sr = ctx.sampleRate, L = Math.floor(sr * 2.5), X = Math.floor(sr * 0.2);
  const rng = mulberry32(seed);
  const white = new Float32Array(L + X), pink = new Float32Array(L + X), brown = new Float32Array(L + X);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0;
  for (let i = 0; i < L + X; i++) {
    const w = rng() * 2 - 1;
    white[i] = w;
    // Paul Kellet's economy pink filter
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    pink[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
    br = (br + 0.02 * w) / 1.02; brown[i] = br;
  }
  const mk = (raw, rms) => {
    const d = new Float32Array(L);
    for (let i = 0; i < L; i++) d[i] = raw[i];
    // equal-power crossfade of the head with the (uncorrelated) overrun so the loop point is seamless
    for (let i = 0; i < X; i++) { const a = (i / X) * Math.PI * 0.5; d[i] = raw[i] * Math.sin(a) + raw[L + i] * Math.cos(a); }
    let sum = 0; for (let i = 0; i < L; i++) sum += d[i] * d[i];
    const k = rms / Math.sqrt(sum / L || 1);
    for (let i = 0; i < L; i++) d[i] = Math.tanh(d[i] * k * 0.9) / 0.9;   // tame rare peaks, keep RMS ~ target
    const buf = ctx.createBuffer(1, L, sr);
    buf.copyToChannel(d, 0);
    return buf;
  };
  return { white: mk(white, 0.3), pink: mk(pink, 0.3), brown: mk(brown, 0.3), length: L / sr };
}

// ---------------------------------------------------------------------------------------------------------
// Soft clipper curve: linear below 0.6, smooth tanh knee above, hard ceiling ~0.905
// ---------------------------------------------------------------------------------------------------------
export function makeSoftClipCurve(n = 4097) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, ax = Math.abs(x);
    const y = ax < 0.6 ? ax : 0.6 + 0.4 * Math.tanh((ax - 0.6) / 0.4);
    c[i] = x < 0 ? -y : y;
  }
  return c;
}
/** Warm saturation curve for sub bass (adds harmonics so small speakers can "hear" the fundamental). */
export function makeDriveCurve(drive = 3, n = 2049) {
  const c = new Float32Array(n), norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * drive) / norm; }
  return c;
}

// ---------------------------------------------------------------------------------------------------------
// Schroeder all-pass diffuser built from a delay line + feedback (no ConvolverNode, no impulse file)
// ---------------------------------------------------------------------------------------------------------
function makeAllpass(ctx, D, g, nodes) {
  const sum = ctx.createGain(), del = ctx.createDelay(0.1), fb = ctx.createGain(), neg = ctx.createGain(), y = ctx.createGain();
  del.delayTime.value = D; fb.gain.value = g; neg.gain.value = -g;
  sum.connect(del); del.connect(fb); fb.connect(sum);    // v[n] = x[n] + g v[n-D]
  sum.connect(neg); neg.connect(y); del.connect(y);      // y[n] = -g v[n] + v[n-D]
  nodes.push(sum, del, fb, neg, y);
  return { input: sum, output: y };
}

// ---------------------------------------------------------------------------------------------------------
// Lush stereo reverb (Freeverb/Moorer style, no ConvolverNode, no impulse file): pre-delay -> input diffusers ->
// 6 damped feedback combs per channel with slowly modulated delay times -> 3 series all-passes per channel ->
// stereo tone filters. Every feedback loop is an independent single-delay loop (stable by construction and
// robust across browser engines). Decay time (RT60), damping and tone are adjustable at runtime.
// ---------------------------------------------------------------------------------------------------------
export function createReverb(ctx) {
  const nodes = [], oscs = [];
  const gainNode = (v) => { const g = ctx.createGain(); g.gain.value = v; nodes.push(g); return g; };
  const input = gainNode(1), output = gainNode(1);
  const pre = ctx.createDelay(0.25); pre.delayTime.value = 0.022; nodes.push(pre);
  const inHp = ctx.createBiquadFilter(); inHp.type = 'highpass'; inHp.frequency.value = 160; inHp.Q.value = 0.5; nodes.push(inHp);
  const ap0 = makeAllpass(ctx, 0.0113, 0.5, nodes);
  input.connect(pre); pre.connect(inHp); inHp.connect(ap0.input);
  const feed = gainNode(0.24);                              // input trim into the comb bank (6 combs sum up)
  ap0.output.connect(feed);

  const SP = 1 / 44100, base = [1116, 1277, 1422, 1557, 1188, 1617].map((n) => n * SP * 1.5);   // 6 combs per channel (CPU-friendly)
  const combs = [];                                          // { delay, lp, fb, D }
  const lfos = [0.19, 0.27, 0.34, 0.43].map((hz) => { const o = ctx.createOscillator(), g = gainNode(0.0005); o.frequency.value = hz; o.connect(g); oscs.push(o); return g; });
  const merger = ctx.createChannelMerger(2);
  const chOut = [];
  for (let ch = 0; ch < 2; ch++) {
    const mix = gainNode(1), aps = [];
    for (let i = 0; i < base.length; i++) {
      const D = base[i] + ch * 23 * SP * 1.5;
      const sum = gainNode(1), del = ctx.createDelay(0.2), lp = ctx.createBiquadFilter(), fb = gainNode(0.8);
      del.delayTime.value = D; lp.type = 'lowpass'; lp.frequency.value = 3600; lp.Q.value = -3;   // Q in dB: -3 = no resonance bump
      feed.connect(sum); sum.connect(del); del.connect(lp); lp.connect(fb); fb.connect(sum);      // y = delay(x + g*lp(y))
      lp.connect(mix);
      if (i % 2 === 0) lfos[(i + ch) % 4].connect(del.delayTime);     // modulate half the combs: enough to kill metallic ringing, cheaper
      nodes.push(del, lp); combs.push({ lp, fb, D });
    }
    let node = mix;
    for (const [d, g] of [[0.0126, 0.5], [0.01, 0.5], [0.0077, 0.5]]) { const ap = makeAllpass(ctx, d + ch * 0.0005, g, nodes); node.connect(ap.input); node = ap.output; }
    chOut.push(node);
  }
  const outHp = ctx.createBiquadFilter(), outLp = ctx.createBiquadFilter(), outTrim = gainNode(0.55);
  outHp.type = 'highpass'; outHp.frequency.value = 140; outHp.Q.value = 0.5;
  outLp.type = 'lowpass'; outLp.frequency.value = 5200; outLp.Q.value = -3;
  chOut[0].connect(merger, 0, 0); chOut[1].connect(merger, 0, 1);
  merger.connect(outHp); outHp.connect(outLp); outLp.connect(outTrim); outTrim.connect(output);
  nodes.push(merger, outHp, outLp);
  for (const o of oscs) o.start();

  const api = {
    input, output,
    /** rt60 seconds, damp = in-loop lowpass Hz, tone = output lowpass Hz (underwater darkness) */
    set({ rt60: r, damp, tone, predelay } = {}, t = ctx.currentTime, tc = 0.5) {
      if (hasFinite(r)) { const rt = clamp(r, 0.4, 9); for (const c of combs) c.fb.gain.setTargetAtTime(Math.min(0.96, Math.pow(10, (-3 * c.D) / rt)), t, tc); }
      if (hasFinite(damp)) for (const c of combs) c.lp.frequency.setTargetAtTime(clamp(damp, 500, 12000), t, tc);
      if (hasFinite(tone)) outLp.frequency.setTargetAtTime(clamp(tone, 800, 14000), t, tc);
      if (hasFinite(predelay)) pre.delayTime.setTargetAtTime(clamp(predelay, 0.001, 0.2), t, tc);
    },
    dispose() {
      for (const o of oscs) { try { o.stop(); } catch (e) { /* already stopped */ } try { o.disconnect(); } catch (e) { /* ok */ } }
      for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ok */ } }
    },
  };
  api.set({ rt60: 3, damp: 3600, tone: 5200 }, 0, 0.001);
  return api;
}

// ---------------------------------------------------------------------------------------------------------
// Voice manager: a Voice is a group of nodes (oscillators, filters, gains) with one output gain. When the last
// source node ends, everything is disconnected (no leaks). A kind-specific polyphony limit steals the oldest,
// lowest-priority voice with a 12 ms fade-out; if nothing is cheap enough to steal the new voice is skipped.
// ---------------------------------------------------------------------------------------------------------
export class Voice {
  constructor(mgr, kind, prio, dest, pan, gain) {
    const ctx = mgr.ctx;
    this.mgr = mgr; this.ctx = ctx; this.kind = kind; this.prio = prio; this.seq = mgr.seq++;
    this.nodes = []; this.srcs = []; this.live = 0; this.killed = false; this.disposed = false;
    this.out = ctx.createGain(); this.out.gain.value = gain;
    this.nodes.push(this.out);
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1);
      this.out.connect(p); p.connect(dest); this.nodes.push(p);
    } else this.out.connect(dest);
  }
  add(n) { this.nodes.push(n); return n; }
  /** Start a source node (Oscillator / BufferSource / ConstantSource) and stop it at tEnd. */
  start(src, t, tEnd, offset) {
    this.srcs.push(src); this.live++;
    src.onended = () => { if (--this.live <= 0) this.dispose(); };
    try {
      if (offset !== undefined) src.start(t, offset); else src.start(t);
      if (tEnd !== undefined) src.stop(tEnd);
    } catch (e) { this.live--; if (this.live <= 0) this.dispose(); }
    return src;
  }
  kill(t = this.ctx.currentTime) {
    if (this.killed || this.disposed) return;
    this.killed = true; this.mgr._remove(this);
    try {
      const g = this.out.gain; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + 0.012);
    } catch (e) { /* ignore */ }
    for (const s of this.srcs) { try { s.stop(t + 0.02); } catch (e) { /* ignore */ } }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.mgr._remove(this);
    for (const n of this.nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
    for (const s of this.srcs) { try { s.disconnect(); } catch (e) { /* ignore */ } s.onended = null; }
    this.nodes.length = 0; this.srcs.length = 0;
  }
}

export class VoiceManager {
  constructor(ctx, limits = {}) { this.ctx = ctx; this.limits = limits; this.active = new Set(); this.counts = {}; this.seq = 0; this.stolen = 0; this.skipped = 0; }
  count(kind) { return this.counts[kind] || 0; }
  begin(kind, prio, dest, { pan = 0, gain = 1 } = {}) {
    const lim = this.limits[kind] || 32;
    if (this.count(kind) >= lim && !this._steal(kind, prio)) { this.skipped++; return null; }
    const v = new Voice(this, kind, prio, dest, pan, gain);
    this.active.add(v); this.counts[kind] = this.count(kind) + 1;
    return v;
  }
  _steal(kind, prio) {
    let best = null;
    for (const v of this.active) {
      if (v.kind !== kind || v.killed) continue;
      if (!best || v.prio < best.prio || (v.prio === best.prio && v.seq < best.seq)) best = v;
    }
    if (best && best.prio <= prio) { best.kill(); this.stolen++; return true; }
    return false;
  }
  _remove(v) { if (this.active.delete(v)) this.counts[v.kind] = Math.max(0, this.count(v.kind) - 1); }
  killAll(kind, t) { for (const v of Array.from(this.active)) if (!kind || v.kind === kind) v.kill(t); }
  size() { return this.active.size; }
}
