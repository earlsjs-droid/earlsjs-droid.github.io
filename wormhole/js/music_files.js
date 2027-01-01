// The cut tracks: what music.json says of them, and the one or two that are in memory.
const PAUSES = [4, 6, 10, 15, 30], ANSWER = 20, WHOLE = 90;  // seconds: between tries, until a server has to answer, until a file has to be there
const EDGE = 0.1, SPOILT = 2;                            // EDGE: every file ends this long after its last section. SPOILT: so many files that are no music, and it is not fetched again
const FRONT = 1105, FRAME = 1152, RATE = 44100;          // samples that an mp3 coder puts in front, and in its header frame, which should be silent and skipped

const num = (v, or) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
const named = (list, sections) => (Array.isArray(list) ? list : [list]).filter((n) => typeof n === 'string' && Object.hasOwn(sections, n));

// Takes only what can be played: every name leads somewhere, every section is a whole number of bars.
function checked(t) {
  const bar = num(t?.bar, 240 / num(t?.bpm, 0)); if (!(bar > 0.2 && bar < 20) || typeof t.file !== 'string') return null;
  const sections = Object.fromEntries(Object.entries(t.sections ?? {}).filter(([, s]) => num(s?.at, -1) >= 0 && num(s.len, 0) > bar / 2).map(([n, s]) => [n, { at: s.at, len: Math.max(1, Math.round(s.len / bar)) * bar, grid: Math.max(0.25, num(s.grid, 1)), level: s.level, lift: 10 ** (Math.min(6, Math.max(-24, num(s.lift, 0))) / 20), loop: !!s.loop, next: s.next }])), names = Object.keys(sections);
  if (!names.length) return null;
  for (const s of Object.values(sections)) { [s.next] = named(s.next, sections); s.loop ||= !s.next; }
  const start = named(t.start, sections), flow = Object.fromEntries(Object.entries(t.flow ?? {}).map(([k, n]) => [k, named(n, sections)]).filter(([, n]) => n.length));
  return { title: t.title, file: t.file, bar, gain: Math.min(4, Math.max(0, num(t.gain, 1))), sections, tail: num(t.tail, 0), start: start.length ? start : names.slice(0, 1), flow, total: num(t.total, Math.max(...Object.values(sections).map((s) => s.at + s.len)) + EDGE) };
}

// How late the music starts in what a decoder made of a file, told by how much longer that is than the music. Decoders cut off all that the coder
// added, or only what is at the end or nothing of it, or even play the header frame.
function padding(more, tail) {
  const cases = [[0, 0], [tail, 0], [FRONT, FRONT], [FRONT + tail, FRONT], [FRAME + FRONT + tail, FRAME + FRONT]], miss = ([length]) => Math.abs(more - length);
  return cases.reduce((a, b) => (miss(b) < miss(a) ? b : a))[1] / RATE;
}

export function createFiles(base) {
  const root = base.endsWith('/') ? base : `${base}/`, held = new Map(); let ctx = null, tracks = null, all = false, gone = false;
  async function fetched(name, kind) {
    const stop = new AbortController(), within = (s) => setTimeout(() => stop.abort(), s * 1000); let timer = within(ANSWER);
    try { const r = await fetch(root + name, { signal: stop.signal }); if (!r.ok) throw new Error(`${r.status} ${name}`); clearTimeout(timer); timer = within(WHOLE); return await r[kind](); } finally { clearTimeout(timer); }
  }
  const index = { tries: 0, again: 0, job: null };

  // One more try at something, unless it is under way or has only just failed.
  function attempt(f, clock, run) {
    if (f.job || clock < f.again) return f.job;
    return (f.job = run().then(() => { f.tries = 0; }, () => { f.again = clock + PAUSES[Math.min(f.tries++, PAUSES.length - 1)]; }).finally(() => { f.job = null; }));
  }
  const open = (clock) => (tracks ? null : attempt(index, clock, async () => { const j = await fetched('music.json', 'json'); tracks = Object.fromEntries(Object.entries(j?.tracks ?? {}).map(([k, t]) => [k, checked(t)]).filter(([, t]) => t)); }));
  function bring(key, clock) {
    const t = tracks?.[key]; if (!t || gone) return null; const f = held.get(key) ?? { tries: 0, again: 0, job: null, data: null, buffer: null, spoilt: 0 }; held.set(key, f);
    if (f.buffer || f.spoilt >= SPOILT || (f.data && !ctx)) return null;
    return attempt(f, clock, async () => {
      f.data ??= await fetched(t.file, 'arrayBuffer'); if (!ctx || held.get(key) !== f) return;                      // without a context it waits undecoded: only the context knows the rate that spares resampling
      const data = f.data; f.data = null; let buffer; try { buffer = await ctx.decodeAudioData(data); } catch (e) { f.spoilt++; throw e; }
      f.buffer = buffer; f.late = padding((buffer.duration - t.total) * RATE, t.tail);
    });
  }

  return {
    use(context) { ctx = context; },
    // Called all the time with the tracks that should be at hand, the most urgent first; lets go of all others.
    want(keys, clock) { if (gone) return; open(clock); if (!all) for (const k of held.keys()) if (!keys.includes(k)) held.delete(k); for (const k of keys) bring(k, clock); },
    async load(keys, clock) { all ||= !keys; await open(clock); await Promise.all((keys ?? Object.keys(tracks ?? {})).map((k) => bring(k, clock))); return !!tracks; },
    get(key) { const f = held.get(key); return f?.buffer ? { ...tracks[key], buffer: f.buffer, late: f.late } : null; },
    clear() { all = false; held.clear(); index.tries = index.again = 0; },
    stats() { let bytes = 0; const files = []; for (const [k, f] of held) if (f.buffer) { bytes += f.buffer.length * f.buffer.numberOfChannels * 4; files.push(k); } return { files, megabytes: +(bytes / 1048576).toFixed(1) }; },
    dispose() { gone = true; held.clear(); tracks = null; },
  };
}
