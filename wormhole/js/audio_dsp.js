// Small pieces shared by the sound modules: numbers, seeded chance, curves, and parameters that are only told about real changes.
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const dB = (v) => 10 ** (v / 20);
export const num = (v, or) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
export const ease = (dt, tau) => 1 - Math.exp(-dt / tau);

export function chance(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, between: (a, b) => a + (b - a) * next(), sign: () => (next() < 0.5 ? -1 : 1), pick: (list) => list[Math.floor(next() * list.length)] };
}

// Wraps an AudioParam. Its value is never read back, because offline everything is written down before it is played.
export function follow(param, value, grain = 0.012) {
  param.value = value; let last = value, when = -1;
  return {
    get value() { return last; },
    to(v, at, tau = 0.05) {
      if (!Number.isFinite(v) || v === last) return;
      const step = Math.abs(v - last), size = Math.max(Math.abs(v), Math.abs(last));
      if (v !== 0 && (step < grain * size || (at - when < 0.03 && step < 0.25 * size))) return;
      last = v; when = at; param.setTargetAtTime(v, at, tau);
    },
  };
}

export const softClip = (ceiling, knee, pre = 1, n = 4097) => Float32Array.from({ length: n }, (_, i) => {
  const x = ((i / (n - 1)) * 2 - 1) * pre, a = Math.abs(x), k = ceiling - knee; return Math.sign(x) * (a <= knee ? a : knee + k * Math.tanh((a - knee) / k));
});

// Every browser lifts the output of a compressor by the amount the specification lays down. This is that amount, as a factor.
export function makeup({ threshold, knee, ratio }) {
  const T = dB(threshold), from = dB(threshold + knee), bent = (x, k) => T + (1 - Math.exp(-k * (x - T))) / k, log = (v) => 20 * Math.log10(v);
  const slope = (k) => (log(bent(from * 1.001, k)) - log(bent(from, k))) / log(1.001); let lo = 0.1, hi = 1e4;
  for (let i = 0; i < 40; i++) { const k = Math.sqrt(lo * hi); if (slope(k) < 1 / ratio) hi = k; else lo = k; }
  return dB(log(bent(from, lo)) - (threshold + knee) / ratio) ** -0.6;
}

// The two sounds below take a while to work out, so they can be made ahead of the first tap (prepare) and are kept.
const kept = new Map(), once = (key, make) => { if (!kept.has(key)) kept.set(key, make()); return kept.get(key); };
const filled = (ctx, rate, sides) => { const buffer = ctx.createBuffer(sides.length, sides[0].length, rate); sides.forEach((x, c) => buffer.copyToChannel(x, c)); return buffer; };
export const wobbleBuffer = (ctx, seed) => filled(ctx, WOBBLE, [once(`wobble ${seed}`, () => wobble(seed))]);
export const roomBuffer = (ctx, seed) => filled(ctx, ctx.sampleRate, once(`room ${seed} ${ctx.sampleRate}`, () => room(ctx.sampleRate, seed)));
// One piece at a time, with a rest in between, for the two rates that sound cards have.
export function prepare(wobbleSeed, roomSeed) { const jobs = [() => once(`wobble ${wobbleSeed}`, () => wobble(wobbleSeed)), ...[48000, 44100].map((rate) => () => once(`room ${roomSeed} ${rate}`, () => room(rate, roomSeed)))]; (function next() { const job = jobs.shift(); if (job) { job(); setTimeout(next, 50); } })(); }

// Tape speed wander written as a delay in units of one millisecond: slow wow, quick flutter and a little wander, all whole cycles long.
const WOBBLE = 8000;
function wobble(seed, seconds = 16) {
  const n = WOBBLE * seconds, out = new Float32Array(n), { between } = chance(seed);
  for (const [k, size] of [[3, 0.5], [7, 0.42], [9, 0.9], [11, 0.38], [19, 0.1], [103, 0.016], [117, 0.03], [141, 0.018]]) {
    const w = (2 * Math.PI * k) / n, c = Math.cos(w), s = Math.sin(w), p = between(0, 6.283); let x = size * Math.sin(p), y = size * Math.cos(p);      // a turning pointer: no sine per sample
    for (let i = 0; i < n; i++) { out[i] += x; const t = x * c + y * s; y = y * c - x * s; x = t; }
  }
  return out;
}

// The one room everything is heard in: a small padded metal cabin. A handful of soft early knocks from walls within three metres, then
// a dark tail that has died by 60 dB after a third of a second, the highs first. Level 1 on each side between 250 Hz and 3 kHz, so that a
// send's level is the wet level there.
function room(rate, seed, seconds = 0.32) {
  const n = Math.round(rate * seconds), sides = [new Float32Array(n), new Float32Array(n)], { next, between } = chance(seed), pole = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / rate);
  for (let c = 0; c < 2; c++) {
    const out = sides[c], dark = pole(3600), air = pole(7000), cut = pole(170); let low = 0, low2 = 0, high = 0, soft = 0, soft2 = 0, base = 0, base2 = 0, sum = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate, w = (next() * 2 - 1) * smooth(0.002, 0.016, t); low += (w - low) * dark; low2 += (low - low2) * dark; high += (w - high) * air; out[i] = 2.1 * low2 * Math.exp(-t / 0.046) + 0.7 * high * Math.exp(-t / 0.019);
    }
    for (let k = 0; k < 9; k++) out[Math.round(between(0.0019, 0.019) * rate)] += between(1.1, 2.9) * (next() < 0.5 ? -1 : 1) * (1 - k * 0.06);
    for (let i = 0; i < n; i++) {                          // padding on the walls takes the top, and a room this small holds no lows
      soft += (out[i] - soft) * air; soft2 += (soft - soft2) * air; base += (soft2 - base) * cut; const a = soft2 - base; base2 += (a - base2) * cut; out[i] = (a - base2) * Math.min(1, (n - i) / (0.03 * rate)); sum += out[i] * out[i];
    }
    const k = 0.37 / Math.sqrt(sum); for (let i = 0; i < n; i++) out[i] *= k;
  }
  return sides;
}

// Gives one sound two sides: the same strength at every pitch left and right, but different arrival times, except under 150 Hz, where both agree.
// Three all-pass steps a side; both sides' delays add up to the same, which is what keeps the lows together.
export function wideBuffer(ctx, strength = 0.2) {
  const rate = ctx.sampleRate, n = Math.round(0.03 * rate), buffer = ctx.createBuffer(2, n, rate);
  [[0.00041, 0.00187, 0.00091], [0.00143, 0.00029, 0.00147]].forEach((delays, c) => {
    let x = new Float32Array(n); x[0] = 1;
    for (const d of delays) { const k = Math.round(d * rate), y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = -strength * x[i] + (i >= k ? x[i - k] + strength * y[i - k] : 0); x = y; }
    buffer.copyToChannel(x, c);
  });
  return buffer;
}
