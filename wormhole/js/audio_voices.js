// Players: one-shots that never repeat themselves straight away, and loops that exist only while they can be heard.
import { clamp, dB, follow } from './audio_dsp.js';
import { SOUNDS } from './audio_mix.js';

const MOST = 18, TAIL = 0.03;

export function createVoices(ctx, bank, chain, rnd) {
  const shots = [], loops = new Set(), last = {}; let played = 0, pace = 1;          // pace: how fast time runs, near a throat less than 1; every tape runs that much slower
  const pick = (role, usable) => {
    const names = (SOUNDS[role]?.names ?? []).filter(usable); if (!names.length) return null;
    const fresh = names.length > 1 ? names.filter((n) => n !== last[role]) : names; return (last[role] = rnd.pick(fresh));
  };
  const sweep = (at) => { for (let i = shots.length - 1; i >= 0; i--) if (shots[i].end < at) shots.splice(i, 1); };

  // Plays one of a role's sounds at time `at`, or `hold` seconds of it if it is a loop. `hunt` lets a motor's speed wander by that much while
  // it runs. Returns { length, to, fade }, or null if there is nothing to play or too much going on.
  function shot(role, at, { gain = 1, rate = 1, pan = 0, most = 5, rank = 1, hold = 0, hunt = 0 } = {}) {
    const def = SOUNDS[role]; if (!def || !(gain > 0.002)) return null;
    sweep(at); if (shots.length >= MOST + 4 * rank || shots.filter((s) => s.role === role).length >= most) return null;
    const clip = bank.clip(pick(role, bank.ready)); if (!clip) return null;
    const loud = gain * clip.gain * dB(def.db), speed = clamp(rate * pace, 0.25, 4), source = ctx.createBufferSource(), level = ctx.createGain(), chainOf = [source, level], length = hold || clip.len / speed;
    source.buffer = clip.buffer; source.playbackRate.value = speed; level.gain.value = loud; source.connect(level);
    let end = level; if (Math.abs(pan) > 0.04 && ctx.createStereoPanner) { end = ctx.createStereoPanner(); end.pan.value = clamp(pan, -1, 1); level.connect(end); chainOf.push(end); }
    for (const to of [def.into].flat()) end.connect(chain[to]);
    for (let t = at; hunt && t < at + length; t += rnd.between(0.05, 0.16)) source.playbackRate.setTargetAtTime(speed * (1 + hunt * rnd.between(-1, 1)), t, 0.04);
    source.onended = () => { for (const n of chainOf) n.disconnect(); };
    if (hold && clip.loop) { [source.loopStart, source.loopEnd] = clip.loop; source.loop = true; level.gain.setValueAtTime(0, at); level.gain.linearRampToValueAtTime(loud, at + 0.02); level.gain.setValueAtTime(loud, at + hold - 0.02); level.gain.linearRampToValueAtTime(0, at + hold); source.start(at, clip.loop[0]); source.stop(at + hold); } else source.start(at, clip.at, clip.len + TAIL);
    played++;
    const s = { role, name: clip.name, at, end: at + length + TAIL }; shots.push(s);
    return { length, name: clip.name, rate: speed, to(part, when, tau = 0.08) { if (when < s.end) level.gain.setTargetAtTime(part * loud, when, tau); }, fade(when, tau = 0.05) { if (when >= s.end) return; level.gain.setTargetAtTime(0, when, tau); source.stop(when + tau * 6); s.end = Math.min(s.end, when + tau * 6); } };
  }

  // A loop of one role. Call set() on every step; its nodes come and go by themselves. A wide one runs twice, left and right; a double one
  // twice in the same place. The second copy runs a little slower, so that the two never meet in the same way again.
  function loop(role) {
    const def = SOUNDS[role], copies = def.wide || def.double ? [1, 0.977] : [1]; let live = null, silentAt = Infinity;
    const me = {
      role, get playing() { return !!live; }, get nodes() { return live?.nodes.length ?? 0; }, get name() { return live?.name ?? null; },
      set(gain, rate, at, tau = 0.08) {
        const on = gain > (live ? 0.0005 : 0.002), speed = clamp(rate * pace, 0.05, 4); if (!live) { if (!on || !start(at, speed)) return; }
        live.gain.to(on ? gain * live.trim : 0, at, tau); live.rates.forEach((r, i) => r.to(speed * copies[i], at, 0.05));
        if (on) silentAt = Infinity; else if (silentAt === Infinity) silentAt = at; else if (at - silentAt > tau * 6) me.stop(at);
      },
      stop(at) { if (!live) return; const { sources, level, nodes } = live; level.gain.setTargetAtTime(0, at, 0.02); for (const s of sources) s.stop(at + 0.15); sources[0].onended = () => { for (const n of nodes) n.disconnect(); }; live = null; silentAt = Infinity; },
    };
    function start(at, speed) {
      const clip = bank.clip(pick(role, bank.ready)); if (!clip) return false;
      const level = ctx.createGain(), [a, b] = clip.loop ?? [clip.at, Math.min(clip.at + clip.len, clip.buffer.duration)], from = rnd.between(0, b - a - 0.01), sides = def.wide ? ctx.createChannelMerger(2) : null, sources = [];
      for (let i = 0; i < copies.length; i++) {
        const s = ctx.createBufferSource(); s.buffer = clip.buffer; s.loop = true; s.loopStart = a; s.loopEnd = b; sources.push(s); if (sides) s.connect(sides, 0, i); else s.connect(level);
        s.start(at, a + ((from + (i * (b - a)) / 2) % (b - a)));
      }
      sides?.connect(level); level.connect(chain[def.into]); const nodes = [...sources, level, ...(sides ? [sides] : [])];
      live = { sources, level, nodes, name: clip.name, trim: clip.gain * dB(def.db), gain: follow(level.gain, 0), rates: sources.map((s, i) => follow(s.playbackRate, speed * copies[i], 0.0008)) }; return true;
    }
    loops.add(me); return me;
  }

  return {
    shot, loop,
    pace(v) { pace = clamp(Number.isFinite(v) ? v : 1, 0.05, 1); },
    stats: (at) => { sweep(at); const on = [...loops].filter((l) => l.playing); return { loops: on.map((l) => l.name), loopNodes: on.reduce((n, l) => n + l.nodes, 0), shots: shots.length, played }; },
    stop(at) { for (const l of loops) l.stop(at); },
  };
}
