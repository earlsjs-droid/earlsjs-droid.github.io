// audio_engine.js — continuous layered craft-engine sound for DEEPWAKE (owner: AUDIO).
// Layers: turbine whine (detuned saws + FM through band-pass), low rumble + sub hum, water rush (noise rising with
// speed), boost roar + shimmer, and a scrape grind. Every parameter is driven with setTargetAtTime so the engine
// never zippers, however abruptly the game state changes.
import { clamp, hasFinite } from './audio_dsp.js';

export const ENGINE_TRIM = 0.62;      // overall engine level (calibrated by dev/audio.html: ~ -24 dBFS RMS at cruise)
/** Per-layer mix trims (calibrated with dev/audio.html; mutable so the test bench can solo layers). */
export const ENGINE_MIX = { whine: 0.87, fm: 0.4, rumble: 0.158, sub: 0.114, rush: 2.24, boost: 0.85, roar: 0.55, shimmer: 0.9, scrape: 2.4, squeal: 1.9 };

export function createEngine(rig, t0 = rig.ctx.currentTime) {
  const ctx = rig.ctx, nodes = [], srcs = [];
  const N = (n) => { nodes.push(n); return n; };
  const gain = (v) => { const g = N(ctx.createGain()); g.gain.value = v; return g; };
  const filt = (type, f, q) => { const b = N(ctx.createBiquadFilter()); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
  const osc = (type, f, det = 0) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = det; srcs.push(o); return o; };
  const noiseSrc = (color) => { const s = ctx.createBufferSource(); s.buffer = rig.noise[color]; s.loop = true; srcs.push(s); s._off = rig.rand() * rig.noise.length * 0.9; return s; };

  // ----- output chain: mix -> depth low-pass -> sfx bus (+ a little reverb send) -------------------------------
  const out = gain(0);
  const depthLP = filt('lowpass', 9000, 0.5);
  const send = gain(0.08);
  out.connect(depthLP); depthLP.connect(rig.buses.sfx); depthLP.connect(send); send.connect(rig.buses.sfxWet);

  // ----- turbine whine -----------------------------------------------------------------------------------------
  const w1 = osc('sawtooth', 300), w2 = osc('sawtooth', 300, 9);
  const whBP = filt('bandpass', 800, 3), whG = gain(0);
  w1.connect(whBP); w2.connect(whBP); whBP.connect(whG); whG.connect(out);
  const fmC = osc('sine', 600), fmM = osc('sine', 900), fmMG = gain(380), fmG = gain(0);
  fmM.connect(fmMG); fmMG.connect(fmC.frequency); fmC.connect(fmG); fmG.connect(out);

  // ----- rumble + sub hum --------------------------------------------------------------------------------------
  const rb = noiseSrc('brown'), rbLP = filt('lowpass', 170, 0.7), rbG = gain(0);
  rb.connect(rbLP); rbLP.connect(rbG); rbG.connect(out);
  const sub = osc('sine', 44), subG = gain(0), sub2 = osc('triangle', 88), sub2G = gain(0);
  sub.connect(subG); subG.connect(out); sub2.connect(sub2G); sub2G.connect(out);

  // ----- water rush --------------------------------------------------------------------------------------------
  const rs = noiseSrc('pink'), rsBP = filt('bandpass', 900, 0.65), rsG = gain(0);
  rs.connect(rsBP); rsBP.connect(rsG); rsG.connect(out);

  // ----- boost: bright roar + shimmer --------------------------------------------------------------------------
  const bn = noiseSrc('white'), bHP = filt('highpass', 1100, 0.5), bBP = filt('bandpass', 3000, 0.9), bG = gain(0);
  bn.connect(bHP); bHP.connect(bBP); bBP.connect(bG); bG.connect(out);
  const r1 = osc('sawtooth', 70), r2 = osc('sawtooth', 70, 14), rLP = filt('lowpass', 700, 1.1), rG = gain(0);
  r1.connect(rLP); r2.connect(rLP); rLP.connect(rG); rG.connect(out);
  const shMix = gain(1), shTrem = gain(0.5), shG = gain(0), shLfo = osc('sine', 7.3), shLfoG = gain(0.5);
  for (const [f, d] of [[1760, 0], [2349, 6], [3136, -5]]) osc('triangle', f, d).connect(shMix);
  shLfo.connect(shLfoG); shLfoG.connect(shTrem.gain);
  shMix.connect(shTrem); shTrem.connect(shG); shG.connect(out);

  // ----- scrape grind + squeal ---------------------------------------------------------------------------------
  const sn = noiseSrc('white'), sBP = filt('bandpass', 2100, 2.4), sAM = gain(0.5), sLfo = osc('sine', 43), sLfoG = gain(0.5), sG = gain(0);
  sLfo.connect(sLfoG); sLfoG.connect(sAM.gain);
  sn.connect(sBP); sBP.connect(sAM); sAM.connect(sG); sG.connect(out);
  const sq = osc('sawtooth', 1320), sqBP = filt('bandpass', 1500, 9), sqG = gain(0), sqLfo = osc('sine', 5.1), sqLfoG = gain(35);
  sqLfo.connect(sqLfoG); sqLfoG.connect(sq.frequency);
  sq.connect(sqBP); sqBP.connect(sqG); sqG.connect(out);

  // ----- start everything --------------------------------------------------------------------------------------
  let live = srcs.length, disposed = false;
  const dispose = () => { if (disposed) return; disposed = true; for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ok */ } } for (const s of srcs) { try { s.disconnect(); } catch (e) { /* ok */ } } };
  for (const s of srcs) {
    s.onended = () => { if (--live <= 0) dispose(); };
    try { if (s._off !== undefined) s.start(t0, s._off); else s.start(t0); } catch (e) { live--; }
  }
  out.gain.setValueAtTime(0, t0);
  out.gain.linearRampToValueAtTime(ENGINE_TRIM, t0 + 0.6);

  // ----- parameter mapping -------------------------------------------------------------------------------------
  let boostAmt = 0, lastApply = t0, lastScrape = 0, stopped = false;
  const targets = (p, bAmt) => {
    const s = clamp(p.speed01, 0, 1.25), d = clamp(p.depth01, 0, 1), sc = clamp(p.scrape, 0, 1);
    const wf = (250 + 900 * s) * (1 + 0.34 * bAmt);                       // whine fundamental (Hz)
    const X = ENGINE_MIX;
    return {
      wf, whBP: wf * 2.7, whG: X.whine * (0.07 + 0.34 * Math.pow(s, 1.3)), fmF: wf * 2, fmMF: wf * 3, fmMG: wf * 1.3, fmG: X.fm * (0.02 + 0.13 * s),
      rbG: X.rumble * (0.55 + 0.4 * s) * (1 + 0.3 * d), subF: 42 + 32 * s, subG: X.sub * (0.22 + 0.16 * s), sub2F: 84 + 64 * s, sub2G: X.sub * (0.05 + 0.07 * s),
      rsG: X.rush * (0.01 + 0.34 * Math.pow(s, 1.7)), rsF: 650 + 2500 * Math.pow(s, 1.2),
      bG: X.boost * 0.38 * Math.pow(bAmt, 1.1), bF: 1900 + 4200 * bAmt, rF: wf * 0.5, rG: X.roar * 0.12 * bAmt, rLP: 500 + 1500 * bAmt, shG: X.shimmer * 0.07 * bAmt,
      sG: X.scrape * 0.5 * sc, sF: 1700 + 900 * sc, sqG: X.squeal * 0.075 * sc * sc, sqF: 1250 + 450 * sc,
      lp: 11000 - 7500 * d, send: 0.07 + 0.14 * d,
    };
  };
  const set = (param, v, now, tc) => { if (hasFinite(v)) param.setTargetAtTime(v, now, tc); };
  const apply = (T, now) => {
    set(w1.frequency, T.wf, now, 0.07); set(w2.frequency, T.wf, now, 0.07); set(whBP.frequency, T.whBP, now, 0.08); set(whG.gain, T.whG, now, 0.1);
    set(fmC.frequency, T.fmF, now, 0.07); set(fmM.frequency, T.fmMF, now, 0.07); set(fmMG.gain, T.fmMG, now, 0.07); set(fmG.gain, T.fmG, now, 0.1);
    set(rbG.gain, T.rbG, now, 0.12); set(sub.frequency, T.subF, now, 0.1); set(subG.gain, T.subG, now, 0.12);
    set(sub2.frequency, T.sub2F, now, 0.1); set(sub2G.gain, T.sub2G, now, 0.12);
    set(rsG.gain, T.rsG, now, 0.1); set(rsBP.frequency, T.rsF, now, 0.1);
    set(bG.gain, T.bG, now, 0.08); set(bBP.frequency, T.bF, now, 0.08); set(r1.frequency, T.rF, now, 0.08); set(r2.frequency, T.rF, now, 0.08);
    set(rG.gain, T.rG, now, 0.1); set(rLP.frequency, T.rLP, now, 0.1); set(shG.gain, T.shG, now, 0.1);
    set(sG.gain, T.sG, now, 0.05); set(sBP.frequency, T.sF, now, 0.06); set(sqG.gain, T.sqG, now, 0.06); set(sq.frequency, T.sqF, now, 0.08);
    set(depthLP.frequency, T.lp, now, 0.25); set(send.gain, T.send, now, 0.3);
  };
  // initial (idle) state set directly so nothing ramps in from the wrong place
  const T0 = targets({ speed01: 0, depth01: 0, scrape: 0 }, 0);
  const direct = { wf: [w1.frequency, w2.frequency], whBP: [whBP.frequency], whG: [whG.gain], fmF: [fmC.frequency], fmMF: [fmM.frequency], fmMG: [fmMG.gain], fmG: [fmG.gain], rbG: [rbG.gain], subF: [sub.frequency], subG: [subG.gain], sub2F: [sub2.frequency], sub2G: [sub2G.gain], rsG: [rsG.gain], rsF: [rsBP.frequency], bG: [bG.gain], bF: [bBP.frequency], rF: [r1.frequency, r2.frequency], rG: [rG.gain], rLP: [rLP.frequency], shG: [shG.gain], sG: [sG.gain], sF: [sBP.frequency], sqG: [sqG.gain], sqF: [sq.frequency], lp: [depthLP.frequency], send: [send.gain] };
  for (const k of Object.keys(direct)) for (const prm of direct[k]) prm.value = T0[k];

  return {
    /** p = { speed01, boosting, scrape, depth01 }; now = context time (defaults to ctx.currentTime) */
    update(p, now = ctx.currentTime) {
      if (stopped || disposed) return;
      if (now - lastApply < 0.03 && now >= lastApply) return;               // ~30 Hz is plenty for smoothed params
      const dt = clamp(now - lastApply, 0.001, 0.25); lastApply = now;
      const goal = p.boosting ? 1 : 0;
      boostAmt += clamp(goal - boostAmt, -2.4 * dt, 1.7 * dt);               // slew: rises over ~0.6 s, falls over ~0.4 s
      lastScrape += (clamp(p.scrape || 0, 0, 1) - lastScrape) * (1 - Math.exp(-dt / 0.05));
      apply(targets({ speed01: hasFinite(p.speed01) ? p.speed01 : 0, depth01: hasFinite(p.depth01) ? p.depth01 : 0, scrape: lastScrape }, boostAmt), now);
    },
    stop(fade = 0.4, now = ctx.currentTime) {
      if (stopped) return; stopped = true;
      try { out.gain.cancelScheduledValues(now); out.gain.setTargetAtTime(0, now, Math.max(0.03, fade / 5)); } catch (e) { /* ignore */ }
      for (const s of srcs) { try { s.stop(now + fade + 0.05); } catch (e) { /* ignore */ } }
    },
    kill() { stopped = true; for (const s of srcs) { try { s.stop(); } catch (e) { /* ignore */ } } dispose(); },
    get stopped() { return stopped; },
  };
}
