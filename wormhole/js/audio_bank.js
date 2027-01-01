// The sound files: what there is, what is in memory, and short or looping pieces of it by name.
import { WAITS } from './audio.js';
import { num } from './audio_dsp.js';

const BAD = 3;                                           // a file that cannot be decoded is given up after this many tries

export function createBank(base) {
  const files = new Map(), root = base.endsWith('/') ? base : `${base}/`; let clips = {}, index = null, gone = false;
  const fetched = async (name, kind, priority = 'auto') => { const r = await fetch(root + name, { priority }); if (!r.ok) throw new Error(`${r.status} ${name}`); return r[kind](); };
  const of = (name) => Object.values(clips).filter((c) => c.file === name);
  // Decoded outside the playing context, so that it works before the first touch, and at the lowest rate that holds all of the file: that saves most of the memory.
  async function decode(name, data) {
    const Ctx = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext; let ctx;
    for (const rate of [num(of(name)[0]?.rate, 44100), 22050, 44100]) try { ctx = new Ctx(1, 1, rate); break; } catch { /* some browsers refuse low rates */ }
    return ctx.decodeAudioData(data);
  }

  const good = (c) => c && typeof c.file === 'string' && num(c.at, -1) >= 0 && num(c.len, 0) > 0;
  function open() {
    return (index ??= fetched('bank.json', 'json').then((j) => {
      clips = Object.fromEntries(Object.entries(j ?? {}).filter(([, c]) => good(c)).map(([k, c]) => [k, { ...c, gain: Math.min(40, Math.max(0, num(c.gain, 1))) }])); return true;
    }, () => { index = null; return false; }));
  }
  // f.got resolves when the download is over, f.job when the sound is ready, either way without an error.
  function loadFile(name) {
    const f = files.get(name) ?? { buffer: null, data: null, bad: 0, misses: 0, job: null, got: null, wanted: true, timer: 0 }; files.set(name, f); f.wanted = true;
    if (f.buffer || f.job || f.bad >= BAD || gone) return f;
    clearTimeout(f.timer); f.timer = 0;
    const bytes = f.data ? Promise.resolve(f.data) : fetched(name, 'arrayBuffer', /engine|hull/.test(name) ? 'high' : 'auto'); f.got = bytes.then(() => {}, () => {});
    f.job = bytes.then(async (data) => {
      f.misses = 0; const visits = of(name).some((c) => c.place); f.data = visits ? data : null;              // a place comes round again every lap: its file is kept as it came, and only decoded anew
      let b; try { b = await decode(name, visits ? data.slice(0) : data); } catch { f.bad++; f.data = null; throw new Error(`no sound in ${name}`); }
      f.bad = 0; f.late = lateness(name, b); if (f.wanted && !gone) f.buffer = b;
    }).catch(() => { if (f.wanted && !gone && f.bad < BAD) f.timer = setTimeout(() => { f.timer = 0; if (f.wanted) loadFile(name); }, 1000 * WAITS[Math.min(f.misses++, WAITS.length - 1)]); }).finally(() => { f.job = null; });
    return f;
  }
  // Decoders disagree about the padding of an mp3. One that leaves it in gives a longer sound than the bank expects, one that cuts more a shorter.
  function lateness(name, buffer) { const more = buffer.duration - num(of(name)[0]?.total, buffer.duration); return more > 0.01 ? num(of(name)[0]?.pad, 0.02506) : more < -0.01 ? Math.max(more, -0.06) : 0; }
  const fileOf = (name) => clips[name]?.file, filesOf = (names) => [...new Set(names.map(fileOf).filter(Boolean))];

  return {
    open, has: (name) => name in clips,
    // One download after the other, in the order given: on a slow line the most needed sound is there first. Tells whether everything is in memory.
    async load(names) {
      const all = filesOf(names), jobs = []; for (const n of all) { const f = loadFile(n); jobs.push(f.job); if (f.job) await f.got; }
      await Promise.all(jobs); return all.length > 0 && all.every((n) => files.get(n)?.buffer || !files.get(n)?.wanted);
    },
    again() { for (const [n, f] of files) if (f.timer) { f.misses = 0; loadFile(n); } },                      // the line is back
    ready: (name) => !!files.get(fileOf(name))?.buffer,
    clip(name) {
      const c = clips[name], { buffer, late = 0 } = files.get(c?.file) ?? {}; if (!buffer || c.at + late >= buffer.duration) return null;
      const [a, b] = Array.isArray(c.loop) ? c.loop.map((t) => num(t, -1) + late) : [], loop = num(a, -1) >= 0 && num(b, -1) > a + 0.05 && b <= buffer.duration ? [a, b] : null; return { name, buffer, at: Math.max(0, c.at + late), len: c.len, gain: c.gain, loop };
    },
    // Forgets the files of these sounds unless one of the sounds in `keep` lives in the same file.
    drop(names, keep) { const stay = new Set(filesOf(keep)); for (const n of filesOf(names)) if (!stay.has(n)) { const f = files.get(n); if (f) { f.wanted = false; f.buffer = null; clearTimeout(f.timer); f.timer = 0; } } },
    stats: () => { let bytes = 0; const held = []; for (const [n, f] of files) if (f.buffer) { bytes += f.buffer.length * f.buffer.numberOfChannels * 4; held.push(n); } return { bytes, files: held }; },
    dispose() { gone = true; for (const f of files.values()) clearTimeout(f.timer); files.clear(); clips = {}; },
  };
}
