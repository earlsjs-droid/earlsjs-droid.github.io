// dev/audio_lib.js — offline render + analysis helpers for the DEEPWAKE audio test page (throw-away dev tool).
import { createAudio } from '../js/audio.js';
import { ENGINE_MIX } from '../js/audio_engine.js';

export const SR = 44100;
export const TRACK_DEFS = [
  { id: 'shallows', seed: 1701, music: { bpm: 126, root: 'D', mode: 'lydian', mood: 'bright' } },
  { id: 'fleet', seed: 2203, music: { bpm: 118, root: 'A', mode: 'dorian', mood: 'mystic' } },
  { id: 'trench', seed: 3109, music: { bpm: 140, root: 'E', mode: 'phrygian', mood: 'dark' } },
];
export const SFX = ['uiHover', 'uiClick', 'uiBack', 'uiOpen', 'countBeep', 'countGo', 'ring', 'pearl', 'boostOn', 'boostOff', 'scrape', 'hit', 'bump',
  'lap', 'finalLap', 'finish', 'win', 'lose', 'overtake', 'passed', 'bubble', 'whoosh'];
export const ENGINE_PRESETS = {
  idle: { p: { speed01: 0, boosting: false, scrape: 0, depth01: 0.2 } },
  cruise: { p: { speed01: 0.67, boosting: false, scrape: 0, depth01: 0.3 } },
  fast: { p: { speed01: 1, boosting: false, scrape: 0, depth01: 0.3 } },
  boost: { p: { speed01: 1, boosting: true, scrape: 0, depth01: 0.3 } },
  scrape: { p: { speed01: 0.67, boosting: false, scrape: 0.9, depth01: 0.3 } },
  deep: { p: { speed01: 0.67, boosting: false, scrape: 0, depth01: 1 } },
  sweep: { fn: (t) => ({ speed01: Math.min(1, t / 2.2), boosting: t > 1.4 && t < 2.3, scrape: t > 2.5 ? 0.7 : 0, depth01: t / 3 }) },
};

const mk = (dur) => new OfflineAudioContext(2, Math.ceil(SR * dur), SR);

// ---------------------------------------------------------------------------------------------------------------
// renderers: each returns { buf, audio, extra }
// ---------------------------------------------------------------------------------------------------------------
export async function renderSfx(name, opts = {}, dur = 3) {
  const ctx = mk(dur), audio = createAudio({ context: ctx });
  audio.sfx(name, Object.assign({ time: 0.05 }, opts));
  const buf = await ctx.startRendering(); const stats = audio.stats(); audio.dispose();
  return { buf, stats };
}
export async function renderMusic(def, intensity, dur = 8, { fade = 0.4, solo = null } = {}) {
  const ctx = mk(dur), audio = createAudio({ context: ctx });
  audio.setIntensity(intensity); audio.startMusic(def, { fade });
  if (solo) { const L = audio._internals.music.layers; for (const k of Object.keys(L)) if (!solo.includes(k)) L[k].input.gain.value = 0; }
  audio.pump(dur + 0.4);
  const buf = await ctx.startRendering(); const stats = audio.stats(); audio.dispose();
  return { buf, stats };
}
export async function renderEngine(preset, dur = 3) {
  const ctx = mk(dur), audio = createAudio({ context: ctx });
  audio.startEngine();
  const P = ENGINE_PRESETS[preset];
  for (let t = 0; t < dur; t += 1 / 60) audio.updateEngine(P.fn ? P.fn(t) : P.p, t);
  const buf = await ctx.startRendering(); const stats = audio.stats(); audio.dispose();
  return { buf, stats };
}
/** Everything at once: dark music at full intensity + boosting engine + a barrage of SFX. Checks the master chain. */
export async function renderMix(dur = 10) {
  const ctx = mk(dur), audio = createAudio({ context: ctx });
  audio.setIntensity(1); audio.startMusic(TRACK_DEFS[2], { fade: 0.3 }); audio.pump(dur + 0.4);
  audio.startEngine();
  for (let t = 0; t < dur; t += 1 / 60) audio.updateEngine({ speed01: 1, boosting: t > 2, scrape: t > 6 ? 0.8 : 0, depth01: 0.6 }, t);
  const hits = [['countBeep', 0.5], ['countGo', 1.5], ['boostOn', 2.0], ['ring', 2.5], ['ring', 2.6, { streak: 1 }], ['ring', 2.7, { streak: 2 }], ['pearl', 2.9], ['hit', 4.0], ['bump', 4.4], ['lap', 5], ['finalLap', 6.2], ['finish', 7.5], ['win', 7.8], ['overtake', 8.5], ['whoosh', 9.0]];
  for (const [n, t, o] of hits) audio.sfx(n, Object.assign({ time: t }, o || {}));
  const buf = await ctx.startRendering(); const stats = audio.stats(); audio.dispose();
  return { buf, stats };
}
/** 120 sfx fired within 100 ms: polyphony limit + voice stealing must hold and nothing may clip or throw. */
export async function renderStorm(dur = 3) {
  const ctx = mk(dur), audio = createAudio({ context: ctx });
  const names = ['ring', 'pearl', 'bubble', 'scrape', 'hit', 'whoosh', 'uiClick', 'bump'];
  for (let i = 0; i < 120; i++) audio.sfx(names[i % names.length], { time: 0.1 + (i / 120) * 0.1, pan: (i % 7) / 3.5 - 1, pitch: 0.8 + (i % 5) * 0.1 });
  const buf = await ctx.startRendering(); const stats = audio.stats(); audio.dispose();
  return { buf, stats };
}
/** Music with real-time style scheduling (0.4 s look-ahead via OfflineAudioContext.suspend): real polyphony limits,
 *  real voice lifetimes, smooth intensity changes. `iFn(t)` gives the intensity over time; stops with a fade at `stopAt`. */
export async function renderLive(def, dur, iFn, { stopAt = null, fade = 1.5, intro = 1.0, extra = null } = {}) {
  const ctx = mk(dur), audio = createAudio({ context: ctx, musicVoiceLimit: 64 });
  audio.setIntensity(iFn(0)); audio.startMusic(def, { fade: intro });
  if (extra) extra(audio, ctx);
  const dt = 0.2; let maxVoices = 0;
  for (let t = dt; t < dur - 0.3; t += dt) {
    ctx.suspend(t).then(() => {
      audio.setIntensity(iFn(t));
      if (stopAt !== null && t >= stopAt && audio._internals.music) audio.stopMusic(fade, t);
      audio.pump(t + 0.4); maxVoices = Math.max(maxVoices, audio.stats().voices); ctx.resume();
    });
  }
  const t0 = performance.now(); const buf = await ctx.startRendering(); const cpu = (performance.now() - t0) / 1000;
  const stats = Object.assign(audio.stats(), { maxVoices, cpu: +cpu.toFixed(2) }); audio.dispose();
  return { buf, stats };
}
export async function renderMusicJourney(def, dur = 20) {
  return renderLive(def, dur, (t) => Math.min(1, Math.max(0, (t - 1) / (dur - 6))), { stopAt: dur - 3.5, fade: 1.5 });
}

// ---------------------------------------------------------------------------------------------------------------
// analysis
// ---------------------------------------------------------------------------------------------------------------
function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
const db = (x) => (x > 1e-9 ? 20 * Math.log10(x) : -180);

export function analyze(buf, { from = 0, to, minAbs = 0.02, ratio = 12 } = {}) {
  const sr = buf.sampleRate, nch = buf.numberOfChannels;
  const chs = []; for (let c = 0; c < nch; c++) chs.push(buf.getChannelData(c));
  const s0 = Math.floor(from * sr), s1 = Math.min(buf.length, Math.floor((to ?? buf.duration) * sr)), n = s1 - s0;
  let peak = 0, sumsq = 0, nan = 0, clips = 0; const dc = new Array(nch).fill(0);
  for (let c = 0; c < nch; c++) {
    const d = chs[c]; let s = 0;
    for (let i = s0; i < s1; i++) {
      const x = d[i];
      if (!Number.isFinite(x)) { nan++; continue; }
      const a = Math.abs(x); if (a > peak) peak = a; if (a >= 0.999) clips++; sumsq += x * x; s += x;
    }
    dc[c] = s / Math.max(1, n);
  }
  const rms = Math.sqrt(sumsq / Math.max(1, n * nch));
  // mono mix
  const m = new Float32Array(n);
  for (let i = 0; i < n; i++) { let v = 0; for (let c = 0; c < nch; c++) { const x = chs[c][s0 + i]; v += Number.isFinite(x) ? x : 0; } m[i] = v / nch; }
  // spectrum (avg power over Hann-windowed 2048 frames)
  const N = 2048, hop = 1024, re = new Float64Array(N), im = new Float64Array(N), pow = new Float64Array(N / 2), win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  let frames = 0;
  for (let p = 0; p + N <= n; p += hop) {
    for (let i = 0; i < N; i++) { re[i] = m[p + i] * win[i]; im[i] = 0; }
    fftInPlace(re, im);
    for (let k = 0; k < N / 2; k++) pow[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  let tot = 0, cen = 0, lo = 0, mid = 0, hi = 0;
  for (let k = 1; k < N / 2; k++) {
    const f = (k * sr) / N, e = pow[k]; tot += e; cen += e * f;
    if (f < 250) lo += e; else if (f < 2500) mid += e; else hi += e;
  }
  // clicks: isolated impulses in the 2nd difference, relative to the surrounding (+-32 sample) activity
  const r = new Float64Array(n), P = new Float64Array(n + 1);
  for (let i = 2; i < n; i++) r[i] = m[i] - 2 * m[i - 1] + m[i - 2];
  for (let i = 0; i < n; i++) P[i + 1] = P[i] + r[i] * r[i];
  const clickList = []; let maxJump = 0, lastClick = -1e9;
  for (let i = 40; i < n - 40; i++) {
    const j = Math.abs(m[i] - m[i - 1]); if (j > maxJump) maxJump = j;
    const ar = Math.abs(r[i]); if (ar < minAbs) continue;
    const nb = Math.sqrt((P[i - 2] - P[i - 34] + P[i + 34] - P[i + 3]) / 62);
    if (ar > ratio * nb + minAbs * 0.5 && i - lastClick > sr * 0.005) { clickList.push({ t: +((s0 + i) / sr).toFixed(4), mag: +ar.toFixed(3), nb: +nb.toFixed(4) }); lastClick = i; }
  }
  // tail: peak of the last 50 ms (should be ~0 for one-shots rendered long enough)
  let tail = 0; for (let i = Math.max(0, n - Math.floor(sr * 0.05)); i < n; i++) tail = Math.max(tail, Math.abs(m[i]));
  // loudness profile: RMS per second (dBFS)
  const prof = []; const sec = Math.floor(sr);
  for (let p = 0; p + sec <= n; p += sec) { let s = 0; for (let i = p; i < p + sec; i++) s += m[i] * m[i]; prof.push(+db(Math.sqrt(s / sec)).toFixed(1)); }
  return {
    peakDb: +db(peak).toFixed(1), peak: +peak.toFixed(4), rmsDb: +db(rms).toFixed(1), crestDb: +(db(peak) - db(rms)).toFixed(1),
    dc: +Math.max(...dc.map(Math.abs)).toExponential(1), nan, clips,
    centroid: Math.round(cen / (tot || 1)), low: Math.round((100 * lo) / (tot || 1)), mid: Math.round((100 * mid) / (tot || 1)), high: Math.round((100 * hi) / (tot || 1)),
    clicks: clickList.length, clickList: clickList.slice(0, 6), maxJump: +maxJump.toFixed(3), tailDb: +db(tail).toFixed(1), prof,
    firstDb: +db(Math.abs(m[0] || 0)).toFixed(1),
  };
}

export function toWavBase64(buf, maxSeconds = 1e9) {
  const nch = buf.numberOfChannels, n = Math.min(buf.length, Math.floor(maxSeconds * buf.sampleRate)), bytes = 44 + n * nch * 2;
  const ab = new ArrayBuffer(bytes), dv = new DataView(ab);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, bytes - 8, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, nch, true);
  dv.setUint32(24, buf.sampleRate, true); dv.setUint32(28, buf.sampleRate * nch * 2, true); dv.setUint16(32, nch * 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, n * nch * 2, true);
  const chs = []; for (let c = 0; c < nch; c++) chs.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nch; c++) { const x = Math.max(-1, Math.min(1, chs[c][i])); dv.setInt16(o, x < 0 ? x * 32768 : x * 32767, true); o += 2; }
  const u8 = new Uint8Array(ab); let bin = ''; const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(bin);
}

/** Spectrogram (log-frequency, dB colour) + waveform envelope strip as a PNG data URL. */
export function spectrogramPng(buf, { from = 0, to, width = 960, height = 360, fmin = 40, fmax = 16000 } = {}) {
  const sr = buf.sampleRate, s0 = Math.floor(from * sr), s1 = Math.min(buf.length, Math.floor((to ?? buf.duration) * sr)), n = s1 - s0;
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const N = 2048, re = new Float64Array(N), im = new Float64Array(N), win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const cv = document.createElement('canvas'); cv.width = width; cv.height = height; const g = cv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, width, height);
  const wfH = 56, specH = height - wfH, img = g.createImageData(width, specH);
  const cmap = (v) => { // 0..1 -> inferno-ish
    const r = Math.min(255, Math.max(0, 255 * (1.6 * v - 0.2))), gg = Math.min(255, Math.max(0, 255 * (1.6 * v * v - 0.1))), b = Math.min(255, Math.max(0, 255 * (v < 0.5 ? 2 * v * 0.8 : 0.8 - 1.2 * (v - 0.5))));
    return [r, gg, b];
  };
  for (let x = 0; x < width; x++) {
    const c = s0 + Math.floor((x / width) * n);
    for (let i = 0; i < N; i++) { const k = c - N / 2 + i; re[i] = k >= 0 && k < buf.length ? 0.5 * (L[k] + R[k]) * win[i] : 0; im[i] = 0; }
    fftInPlace(re, im);
    for (let y = 0; y < specH; y++) {
      const f = fmin * Math.pow(fmax / fmin, 1 - y / (specH - 1)), bin = (f * N) / sr, b0 = Math.floor(bin);
      const m = Math.hypot(re[b0], im[b0]) / (N / 4), dbv = 20 * Math.log10(m + 1e-9);
      const v = Math.min(1, Math.max(0, (dbv + 95) / 75)), [r, gg, b] = cmap(v), o = (y * width + x) * 4;
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, wfH);
  g.fillStyle = '#071722'; g.fillRect(0, 0, width, wfH); g.strokeStyle = '#38f2ff'; g.beginPath();
  for (let x = 0; x < width; x++) {
    const a = s0 + Math.floor((x / width) * n), b = s0 + Math.floor(((x + 1) / width) * n); let pk = 0;
    for (let i = a; i < b; i++) pk = Math.max(pk, Math.abs(L[i] || 0), Math.abs(R[i] || 0));
    g.moveTo(x, wfH / 2 - pk * (wfH / 2 - 2)); g.lineTo(x, wfH / 2 + pk * (wfH / 2 - 2));
  }
  g.stroke();
  g.fillStyle = '#ffffff88'; g.font = '10px monospace';
  for (const f of [100, 250, 500, 1000, 2500, 5000, 10000]) { const y = wfH + (specH - 1) * (1 - Math.log(f / fmin) / Math.log(fmax / fmin)); g.fillRect(0, y, 6, 1); g.fillText(f >= 1000 ? f / 1000 + 'k' : f, 8, y + 3); }
  const secs = n / sr; for (let t = 0; t < secs; t += secs > 8 ? 2 : 1) { const x = (t / secs) * width; g.fillRect(x, height - 6, 1, 6); g.fillText(t + 's', x + 2, height - 8); }
  return cv.toDataURL('image/png');
}

/** One named test case -> { name, kind, ...analysis [, wav] } */
export async function runCase(spec, { wav = false, png = false } = {}) {
  let r, from = 0, to;
  switch (spec.kind) {
    case 'sfx': r = await renderSfx(spec.name, spec.opts || {}, spec.dur || (['win', 'lose', 'finish', 'finalLap', 'lap'].includes(spec.name) ? 6 : 3)); break;
    case 'music': r = await renderMusic(TRACK_DEFS[spec.track], spec.intensity, spec.dur || 8, { solo: spec.solo }); from = 1.5; break;
    case 'engine': {
      const saved = Object.assign({}, ENGINE_MIX);
      if (spec.solo) for (const k of Object.keys(ENGINE_MIX)) if (!spec.solo.includes(k)) ENGINE_MIX[k] = 0;
      try { r = await renderEngine(spec.preset, spec.dur || 3); } finally { Object.assign(ENGINE_MIX, saved); }
      from = spec.preset === 'sweep' ? 0 : 1; break;
    }
    case 'mix': r = await renderMix(spec.dur || 10); from = 1; break;
    case 'storm': r = await renderStorm(spec.dur || 3); break;
    case 'journey': r = await renderMusicJourney(TRACK_DEFS[spec.track], spec.dur || 20); break;
    default: throw new Error('bad kind ' + spec.kind);
  }
  const a = analyze(r.buf, { from, to, minAbs: spec.minAbs ?? (window.__minAbs ?? 0.02), ratio: spec.ratio ?? (window.__ratio ?? 12) });
  const out = Object.assign({ name: spec.label || spec.name || `${spec.kind}`, kind: spec.kind }, a, { voices: r.stats });
  if (wav) out.wav = toWavBase64(r.buf);
  if (png) out.png = spectrogramPng(r.buf, { from: spec.pngFrom ?? 0, to: spec.pngTo });
  return out;
}

export function allSpecs() {
  const specs = [];
  for (const n of SFX) specs.push({ kind: 'sfx', name: n, label: 'sfx:' + n });
  specs.push({ kind: 'sfx', name: 'ring', opts: { streak: 3 }, label: 'sfx:ring(streak3)' }, { kind: 'sfx', name: 'ring', opts: { streak: 8 }, label: 'sfx:ring(streak8)' }, { kind: 'sfx', name: 'pearl', opts: { pitch: 1.5, pan: -0.8 }, label: 'sfx:pearl(1.5,pan-.8)' });
  const names = ['shallows(bright)', 'fleet(mystic)', 'trench(dark)'];
  for (let t = 0; t < 3; t++) for (const i of [0, 0.5, 1]) specs.push({ kind: 'music', track: t, intensity: i, label: `music:${names[t]} I=${i}` });
  for (const p of Object.keys(ENGINE_PRESETS)) specs.push({ kind: 'engine', preset: p, label: 'engine:' + p, dur: p === 'sweep' ? 4 : 3 });
  for (const [l, p] of [['whine', 'cruise'], ['fm', 'cruise'], ['rumble', 'cruise'], ['sub', 'cruise'], ['rush', 'cruise'], ['boost', 'boost'], ['roar', 'boost'], ['shimmer', 'boost'], ['scrape', 'scrape'], ['squeal', 'scrape']]) specs.push({ kind: 'engine', preset: p, solo: [l], label: `esolo:${l}(${p})` });
  specs.push({ kind: 'mix', label: 'mix:everything' }, { kind: 'storm', label: 'storm:120 sfx' });
  for (let t = 0; t < 3; t++) for (const l of ['sub', 'pad', 'pluck', 'bass', 'kick', 'hat', 'clap', 'bell', 'fx']) specs.push({ kind: 'music', track: t, intensity: 1, solo: [l], label: `solo:${['bright', 'mystic', 'dark'][t]}:${l}` });
  for (let t = 0; t < 3; t++) specs.push({ kind: 'journey', track: t, label: `journey:${names[t]}` });
  return specs;
}

// ---------------------------------------------------------------------------------------------------------------
// real-time + robustness smoke tests (run in the real browser AudioContext)
// ---------------------------------------------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function realtimeSmoke(seconds = 6) {
  const out = { errors: [] };
  const audio = createAudio({ autoUnlock: false });
  try {
    out.available = audio.available; out.ok0 = await audio.unlock(); out.state = audio.state; out.unlockAgain = await audio.unlock();
    const rc = audio.context.renderCapacity, loads = [];
    if (rc && rc.start) { rc.addEventListener('update', (e) => loads.push([e.averageLoad, e.peakLoad])); rc.start({ updateInterval: 1 }); }
    audio.startMusic(TRACK_DEFS[0]); audio.setIntensity(0.2); audio.startEngine();
    const t0 = performance.now(); let frames = 0, maxVoices = 0;
    while (performance.now() - t0 < seconds * 1000) {
      const t = (performance.now() - t0) / 1000;
      audio.setIntensity(Math.min(1, t / seconds));
      audio.updateEngine({ speed01: 0.4 + 0.5 * Math.min(1, t / 3), boosting: t > 3 && t < 4.5, scrape: t > 4.8 ? 0.6 : 0, depth01: 0.3 });
      if (frames % 20 === 0) audio.sfx(SFX[(frames / 20) % SFX.length | 0], { pan: Math.sin(t) });
      maxVoices = Math.max(maxVoices, audio.stats().voices);
      frames++; await sleep(16);
    }
    out.renderCapacity = loads.map((l) => l.map((x) => +x.toFixed(3)));
    out.ctxTime = +audio.context.currentTime.toFixed(2); out.wall = seconds; out.frames = frames; out.maxVoices = maxVoices; out.stats = audio.stats();
    out.baseLatency = audio.context.baseLatency; out.sampleRate = audio.context.sampleRate;
    audio.suspend(); await sleep(150); out.stateSuspended = audio.state; audio.sfx('ring'); audio.resume(); await sleep(300); out.stateResumed = audio.state;
    audio.setMuted(true); audio.sfx('hit'); audio.setMuted(false); audio.setMuffle(1); audio.setMuffle(0);
    audio.startMusic(TRACK_DEFS[2]);                      // crossfade to another circuit while playing
    await sleep(2500); out.statsAfterSwitch = audio.stats();
    audio.stopMusic(0.4); audio.stopEngine(0.2); await sleep(1800);
    out.statsAfterStop = audio.stats();
    audio.dispose(); out.stateDisposed = audio.state;
    audio.sfx('ring'); audio.updateEngine({}); audio.startMusic(TRACK_DEFS[0]); audio.dispose();   // must not throw after dispose
  } catch (e) { out.errors.push(String(e && e.stack || e)); }
  return out;
}
export async function noAudioContext() {
  const out = { errors: [] }; const AC = window.AudioContext, WK = window.webkitAudioContext;
  try {
    window.AudioContext = undefined; window.webkitAudioContext = undefined;
    const a = createAudio();
    out.available = a.available; out.unlock = await a.unlock();
    a.startMusic(TRACK_DEFS[1]); a.setIntensity(1); a.startEngine(); a.updateEngine({ speed01: 1 }); a.sfx('ring'); a.sfx('nope'); a.setVolumes({ master: 0.5 }); a.setMuted(true); a.setMuffle(1);
    a.suspend(); a.resume(); a.stopMusic(); a.stopEngine(); a.dispose(); out.muted = a.muted;
  } catch (e) { out.errors.push(String(e && e.stack || e)); } finally { window.AudioContext = AC; window.webkitAudioContext = WK; }
  return out;
}
/** Simulate iOS "interrupted": state getter lies, resume() must be attempted and nothing may throw. */
export async function interruptedState() {
  const out = { errors: [] };
  try {
    const a = createAudio({ autoUnlock: false }); await a.unlock();
    const ctx = a.context; let resumes = 0; const origResume = ctx.resume.bind(ctx);
    ctx.resume = () => { resumes++; return origResume(); };
    Object.defineProperty(ctx, 'state', { get: () => (resumes < 2 ? 'interrupted' : 'running'), configurable: true });
    await a.unlock(); await a.unlock(); window.dispatchEvent(new Event('pointerdown'));
    out.resumes = resumes; a.dispose();
  } catch (e) { out.errors.push(String(e && e.stack || e)); }
  return out;
}
export async function cpuCost(dur = 10) {
  const res = {};
  const time = async (label, setup) => {
    const ctx = mk(dur), audio = createAudio({ context: ctx }); setup(audio, ctx);
    const t0 = performance.now(); await ctx.startRendering(); res[label] = +((performance.now() - t0) / 1000).toFixed(2); audio.dispose();
  };
  await time('idle (reverb+graph only)', () => {});
  await time('engine', (a) => { a.startEngine(); for (let t = 0; t < dur; t += 1 / 30) a.updateEngine({ speed01: 0.8, boosting: t > 4 && t < 6, scrape: 0 }, t); });
  for (let i = 0; i < 3; i++) { const r = await renderLive(TRACK_DEFS[i], dur, () => 1); res[`music ${TRACK_DEFS[i].music.mood} I=1 (live scheduling)`] = r.stats.cpu; res[`  maxVoices ${TRACK_DEFS[i].music.mood}`] = r.stats.maxVoices; }
  res.note = `seconds of CPU to render ${dur}s of audio (OfflineAudioContext, this machine; real-time load ~ value/${dur})`;
  return res;
}
