// One track on one tape machine: sections of its file spliced at the bar lines, and a motor whose speed can be bent, jolted or stopped.
// Two clocks: t is the time of the audio context, m is seconds of tape since the opening's first bar. The speed is a list of points with
// straight lines between them, so the moment at which any bar line will pass the head is known exactly, whatever the motor does.
const SEAM = 0.008;                                      // a splice fades over this long and is over when the bar begins: its first attack stays whole
const AHEAD = 1;                                         // seconds of tape threaded in advance; anything not yet sounding can still be replaced
const SOON = 0.005, AUDIBLE = 0.5, SLOWEST = 0.001;      // AUDIBLE: below this speed a tape head's output dies away. SLOWEST: some browsers take a rate of 0 for 1
const QUARTERS = [0.25, 0.5, 0.75, 1];

export const MARGIN = 0.03;                              // nothing is written closer to the present than this

export function createDeck(ctx, to, track, opening, at) {
  const { buffer, late, sections, bar, gain } = track, out = ctx.createGain(), snap = (t) => Math.max(0, Math.round(t * ctx.sampleRate) / ctx.sampleRate);
  const piece = (name, m0) => ({ name, m0, enter: m0, m1: m0 + sections[name].len, src: null });
  let points = [{ t: at, m: 0, r: 1, g: 1 }], queue = [piece(opening, 0)];
  out.gain.value = gain; out.gain.setValueAtTime(gain, snap(at - 0.1)); out.connect(to);

  // ---------------------------------------------------------------- the motor
  function look(t) {                                     // tape position, speed and level at a time
    let i = points.length - 1; while (i > 0 && points[i].t > t) i--;
    const a = points[i], b = points[i + 1]; if (!b || t < a.t) return { t, m: a.m + (t - a.t) * a.r, r: a.r, g: a.g };
    const k = (t - a.t) / (b.t - a.t), r = a.r + (b.r - a.r) * k; return { t, m: a.m + ((t - a.t) * (a.r + r)) / 2, r, g: a.g + (b.g - a.g) * k };
  }
  function when(m) {                                     // the time at which a tape position passes the head; Infinity if the tape stops before
    let i = points.length - 1; while (i > 0 && points[i].m > m) i--;
    const a = points[i], b = points[i + 1], d = m - a.m; if (d === 0) return a.t; if (!b && a.r === 0) return Infinity;
    const s = b && d > 0 ? (b.r - a.r) / (b.t - a.t) : 0; return a.t + (2 * d) / (a.r + Math.sqrt(Math.max(0, a.r * a.r + 2 * s * d)));
  }
  const halt = () => (points.at(-1).r === 0 ? points.at(-1).t : Infinity);
  const write = (param, from, value) => {                // ramps to where the old line would have been, so that nothing jumps before `from`
    param.cancelScheduledValues(from + 1e-6); param.linearRampToValueAtTime(value(look(from)), from); for (const p of points) if (p.t > from) param.linearRampToValueAtTime(value(p), p.t);
  };
  const speed = (p) => Math.max(SLOWEST, p.r), level = (p) => p.g * gain;

  // list: [time, speed, level = 1] points to go through from `from` on.
  function warp(from, list) {
    points = [...points.filter((p) => p.t < from), look(from)];
    for (const [t, r, g = 1] of list) { const a = points.at(-1); if (t > a.t) points.push({ t, r, g, m: a.m + ((t - a.t) * (a.r + r)) / 2 }); }
    write(out.gain, from, level);
    for (const s of queue) if (s.src) { if (s.from > from) unthread(s); else { write(s.src.playbackRate, from, speed); close(s, s.like, from); } }
  }
  const brake = (from, r, seconds) => (r > AUDIBLE ? [[from + seconds * (1 - AUDIBLE / r), AUDIBLE]] : []).concat([[from + seconds, 0, 0]]);

  // ---------------------------------------------------------------- the splices
  // How alike two pieces of the tape are, -0.5 to 1. Two fades that sum to equal power for strangers would bulge by 3 dB where the music simply runs on.
  function likeness(i, j) {
    const n = Math.round(SEAM * buffer.sampleRate), x = buffer.getChannelData(0), a = Math.round(i * buffer.sampleRate), b = Math.round(j * buffer.sampleRate); let ab = 0, aa = 1e-9, bb = 1e-9;
    for (let k = 0; k < n; k++) { const p = x[a + k] ?? 0, q = x[b + k] ?? 0; ab += p * q; aa += p * p; bb += q * q; } return Math.max(-0.5, ab / Math.sqrt(aa * bb));
  }
  const fade = (param, t, up, like, lift) => { for (const u of QUARTERS) { const a = Math.sin((u * Math.PI) / 2), b = Math.cos((u * Math.PI) / 2); param.linearRampToValueAtTime((lift * (up ? a : b)) / Math.sqrt(1 + 2 * like * a * b), t + u * SEAM); } };
  const spot = (s, m) => late + sections[s.name].at + m - s.m0;

  function thread(s, before) {
    const t = snap(when(s.enter - SEAM)), src = ctx.createBufferSource(), env = ctx.createGain(), like = before ? likeness(spot(before, before.m1 - SEAM), spot(s, s.enter - SEAM)) : 0;
    src.buffer = buffer; src.connect(env); env.connect(out); env.gain.value = 0; env.gain.setValueAtTime(0, t); fade(env.gain, t, true, like, sections[s.name].lift);
    src.playbackRate.setValueAtTime(speed(look(t)), t); for (const p of points) if (p.t > t) src.playbackRate.linearRampToValueAtTime(speed(p), p.t);
    src.start(t, snap(spot(s, s.enter - SEAM))); Object.assign(s, { src, env, from: t, full: t + SEAM, end: Infinity, like: 0 }); close(s, 0, 0); if (before) close(before, like, 0);
  }
  function close(s, like, now) {                         // where and how a piece ends
    if (s.end <= now + SEAM) return; const end = when(s.m1); s.like = like; s.end = Math.min(end, halt());
    const { lift } = sections[s.name], last = s.end - SEAM; s.env.gain.cancelScheduledValues(Math.max(now, s.full) + 1e-6);
    if (s.end === end) { s.env.gain.setValueAtTime(lift, last); fade(s.env.gain, last, false, like, lift); } s.src.stop(s.end + SOON);
  }
  function unthread(s) { s.src.stop(0); s.src.disconnect(); s.env.disconnect(); s.src = s.env = null; }

  // The next bar line at which the present section may be left, at least `wait` from now.
  function exit(now, wait) {
    const { m } = look(now + MARGIN + SEAM + wait); while (queue.at(-1).m1 <= m) queue.push(follow(queue.at(-1)));
    const i = queue.findIndex((q) => m < q.m1), s = queue[i], unit = sections[s.name].grid * bar; return { i, s, land: Math.min(s.m1, s.m0 + Math.max(0, Math.ceil((m - s.m0) / unit - 1e-6)) * unit) };
  }
  const follow = (s) => { const { loop, next } = sections[s.name]; return piece(s.then ?? (loop ? s.name : next), s.m1); };

  return {
    bar,
    get halt() { return halt(); }, get begun() { return at - SEAM; }, get nodes() { return 1 + 2 * queue.filter((s) => s.src).length; },
    get empty() { return ctx.currentTime > halt() + 0.05; },
    section(now) { const { m } = look(now), s = queue.find((q) => m < q.m1) ?? queue.at(-1); return { name: s.name, level: sections[s.name].level, bar: Math.max(1, Math.floor((m - s.m0) / bar + 1e-6) + 1) }; },

    // Threads what is due. After a gap in the calls the record has gone on turning unheard, and the music joins it at its next bar line.
    step(now) {
      const played = ctx.currentTime; while (queue.length > 1 && queue[0].src && queue[0].end + 2 * SOON < played) unthread(queue.shift());
      while (points.length > 1 && points[1].t < played - 1) points.shift();
      if (halt() <= now) return; const far = look(now + AHEAD).m;
      for (let i = 0; i < queue.length; i++) {
        const s = queue[i]; if (i === queue.length - 1 && s.m1 <= far) queue.push(follow(s)); if (s.src || s.enter > far) continue;
        if (when(s.enter - SEAM) < now + SOON) { s.enter = s.m0 + Math.ceil((look(now + MARGIN + SEAM).m - s.m0) / bar) * bar; if (s.enter > s.m1 - bar / 2) { if (i === queue.length - 1) queue.push(follow(s)); queue.splice(i--, 1); continue; } }
        if (when(s.enter) < halt()) { const before = queue[i - 1]; thread(s, before?.src && before.m1 === s.enter ? before : null); }
      }
    },
    next(now) { return when(exit(now, 0).land); }, length(name) { return sections[name].len; },
    // Goes over to another section there, and on to `then`. Returns when.
    cue(name, now, { wait = 0, then } = {}) {
      const { i, s, land } = exit(now, wait); if (s.name === name) return when(land);
      for (const q of queue.splice(i + 1)) if (q.src) unthread(q);
      if (land > s.enter) { s.m1 = Math.min(s.m1, land); if (s.src) close(s, 0, now); } else { queue.pop(); if (s.src) unthread(s); }
      queue.push({ ...piece(name, land), then }); return when(land);
    },

    // ---------------------------------------------------------------- tape moves. All return the time at which the tape is as they leave it.
    // A thumb on the reel from `start`, pressing it down to `low` by `slow`; then it seizes and stands still at `end`.
    bend(now, start, slow, end, low) {
      const from = now + MARGIN, { r } = look(from), list = []; let t = from, v = r;
      if (start > from + 0.2) { list.push([from + 0.2, 1], [start, 1]); t = start; v = 1; }
      if (slow > t + 0.05) { for (const u of [0.25, 0.5, 0.75, 1]) list.push([t + (slow - t) * u, v + (Math.min(v, low) - v) * u ** 1.5]); v = Math.min(v, low); t = slow; }
      warp(from, [...list, ...brake(t, v, Math.max(0.2, end - t))]); return halt();
    },
    stop(now, seconds) { const from = now + MARGIN; if (halt() > from + seconds) warp(from, brake(from, look(from).r, seconds)); return halt(); },
    release(now) { const from = now + MARGIN; warp(from, [[from + 0.3, 1]]); return from + 0.3; },
    jolt(now, depth) { const from = now + MARGIN; warp(from, [[from + 0.05, 1 - depth], [from + 0.09, 1 - depth], [from + 0.25, 1]]); return from + 0.25; },

    drop() { for (const s of queue) if (s.src) unthread(s); queue.length = 0; out.disconnect(); },
  };
}
