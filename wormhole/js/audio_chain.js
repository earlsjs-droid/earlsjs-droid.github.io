// The three paths sound can take to the pilot's ears, the one room they share, and the limiter they meet in.
//   engine   loops of engines and what they shake > low-pass that opens under boost > given two sides > hull
//   hull     and everything that knocks at it ----+
//   cabin    ------------------------------------ + > glue > tape > effects level > master (mute, pause) > thick > limiter
//   headset  ------------------------------------ +
//            each also, by its distance, > the room > glue
//   headset is made of: radio > level riding > drop-outs > saturation > narrow band > tone > tape delay;  onboard tones join at the saturation
//   music    somebody else's, past all of this, through its own level straight into master
// The two levels are the player's, from the sound panel. They sit after everything that shapes the sound, so they change how loud it is and nothing else.
import { dB, follow, makeup, roomBuffer, softClip, wideBuffer, wobbleBuffer } from './audio_dsp.js';

const CEILING = 0.8;                                     // the clip's ceiling; leaves room for the peaks between samples
const LIMIT = { threshold: -11, knee: 8, ratio: 10, attack: 0.003, release: 0.18 }, GLUE = { threshold: -22, knee: 12, ratio: 2, attack: 0.014, release: 0.24 }, RIDE = { threshold: -26, knee: 14, ratio: 3, attack: 0.03, release: 0.45 };
// How much of each path reaches the room, as level against its direct sound. They differ as distance would: the cabin is all round, the
// hull a wall away, the earpiece at the ear. Nothing has a room of its own.
export const SEND = { cabin: dB(-7.5), hull: dB(-7), headset: dB(-11) };

export function createChain(ctx, seed) {
  const fixed = []; let count = 0;
  const keep = (n) => { count++; fixed.push(n); return n; };
  const node = (make, set = {}, channels = 0) => {
    const n = keep(ctx[`create${make}`]()); if (channels) { n.channelCount = channels; n.channelCountMode = 'explicit'; }      // a filter that changes width in flight forgets its state and clicks
    for (const [k, v] of Object.entries(set)) { if (n[k] instanceof AudioParam) n[k].value = v; else n[k] = v; } return n;
  };
  const line = (...list) => { list.reduce((a, b) => (a.connect(b), b)); return list.at(-1); };
  const loop = (buffer) => { const s = node('BufferSource', { buffer, loop: true }); s.start(0); return s; };

  const master = node('Gain', { gain: 0 }, 2), music = node('Gain', { gain: 1 }, 2), limiter = node('DynamicsCompressor', LIMIT), clip = node('WaveShaper', { curve: softClip(CEILING, 0.6, 1 / makeup(LIMIT)) });
  const own = { music: node('Gain', { gain: 1 }, 2), effects: node('Gain', { gain: 1 }, 2) };
  // Slow motion near a throat: the air thickens. A low-pass that is exactly no filter at all while it stands at the top of its range.
  const top = ctx.sampleRate / 2, thick = node('BiquadFilter', { type: 'lowpass', frequency: top, Q: -3.01 }, 2); let thickness = 0;
  line(master, thick, limiter, clip, ctx.destination); line(music, own.music, master);
  const bus = node('DynamicsCompressor', GLUE, 2), tape = node('WaveShaper', { curve: softClip(0.92, 0.22, 1 / makeup(GLUE)) });
  line(bus, tape, own.effects, master);

  const room = node('Convolver', { normalize: false, buffer: roomBuffer(ctx, seed + 1) }, 1), back = node('Gain', { gain: 1 }, 2); line(room, back, bus);
  const path = (name, channels) => { const out = node('Gain', { gain: 1 }, channels), send = node('Gain', { gain: SEND[name] }, 1); out.connect(bus); line(out, send, room); return out; };
  const hull = path('hull', 2), cabin = path('cabin', 2), headset = path('headset', 1);
  const engine = node('BiquadFilter', { type: 'lowpass', frequency: 900, Q: 0.5 }, 1); line(engine, node('BiquadFilter', { type: 'lowshelf', frequency: 80, gain: -6 }, 1), node('Convolver', { normalize: false, buffer: wideBuffer(ctx) }, 1), hull);

  const ride = makeup(RIDE), radio = node('DynamicsCompressor', RIDE, 1), drop = node('Gain', { gain: 1 / ride }, 1), warm = node('WaveShaper', { curve: softClip(0.5, 0.1) }, 1);
  const edge = (type, frequency, q) => node('BiquadFilter', { type, frequency, Q: 20 * Math.log10(q) }, 1), band = edge('lowpass', 3500, 0.62);       // the narrow radio path: fourth order at both ends, the upper one shared with the tone control
  const tone = node('BiquadFilter', { type: 'lowpass', frequency: 3400, Q: 0.8 }, 1), reel = keep(ctx.createDelay(0.1)), wobble = node('Gain', { gain: 0.001 }, 1); reel.delayTime.value = 0.014;
  line(loop(wobbleBuffer(ctx, seed + 2)), wobble, reel.delayTime);
  line(radio, drop, warm, edge('highpass', 270, 0.541196), edge('highpass', 270, 1.306563), band, tone, reel, headset);

  // The open channel's noise rides on the signal as behind a badly set companding gate: |signal|, smoothed, drives its gain.
  const level = node('WaveShaper', { curve: Float32Array.from({ length: 257 }, (_, i) => Math.min(0.5, 1.6 * Math.abs(i / 128 - 1))) });
  const lag = node('BiquadFilter', { type: 'lowpass', frequency: 2.6, Q: 0.4 }, 1), hiss = node('Gain', { gain: 0 }, 1);
  line(band, level, lag, hiss.gain); line(hiss, tone);

  return {
    count, bus, music, engine, hull, cabin, radio, onboard: warm, channel: hiss, own: { music: own.music.gain, effects: own.effects.gain },
    set: {
      master: follow(master.gain, 0), music: follow(music.gain, 1), hull: follow(hull.gain, 1), open: follow(engine.frequency, 900), cabin: follow(cabin.gain, 1), room: follow(back.gain, 1),
      headset: follow(headset.gain, 1), tone: follow(tone.frequency, 3400), wobble: follow(wobble.gain, 0.001), hiss: follow(hiss.gain, 0),
    },
    // How thick the air is, 0 (not at all) to 1 (about 500 Hz and up are gone). Below a hundredth it is none: the filter goes back to the very
    // top and stays there. through: the ship is out of the throat; the air clears at once, so that the next place's music opens with its
    // first bar whole, while the ship's sounds stay slowed until time comes back. One filter for both: the graph gains a single node.
    thicken(amount, at, through = false) {
      const k = through || amount < 0.01 ? 0 : Math.min(1, amount), f = thick.frequency; if (Math.abs(k - thickness) < 0.01 && (k > 0 || thickness === 0)) return; thickness = k; f.cancelScheduledValues(at);
      if (k > 0) f.setTargetAtTime(top * (500 / top) ** k, at, 0.04); else { f.setTargetAtTime(top, at, 0.05); f.setValueAtTime(top, at + 0.4); }
    },
    // One short gap in the radio, written down whole.
    gap(at, seconds, depth) { drop.gain.setTargetAtTime(depth / ride, at, 0.004); drop.gain.setTargetAtTime(1 / ride, at + seconds, 0.011); },
    dispose() { for (const n of fixed) { try { n.stop?.(); } catch { /* never started */ } n.disconnect(); } },
  };
}
