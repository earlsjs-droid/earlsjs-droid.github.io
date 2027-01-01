// The camera's automatic exposure and white balance: what it would settle on for the light it is in, and how it gets there. Like a real one it
// ignores small changes, closes down much faster than it opens up, runs a little past the mark and is never perfectly still.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const DARK = 1.6, LIT = 1.2;              // a place whose exposure is set above DARK is a dark one: if its sun comes out, the camera has to close down to LIT
const TUNNEL = 1.3, THROAT = 1.0;         // stops opened for the dark inside the moon, and for the dark rim that fills the picture in a throat
const DULL = { bright: 1.0, dark: 0.45 };     // stops the picture may be off before the camera does something about it
const CLOSE = { w: 6.2, z: 0.6 }, OPEN = { w: 2.3, z: 0.85 };

export function createEye() {
  const out = { exposure: 1, balance: [1, 1, 1] }, gain = [1, 1, 1], last = { def: null, progress: 0, sun: 1, enclosed: 0 };
  let ev = 0, rate = 0, goal = 0, busy = false, t = 0;

  function metered({ def, enclosed = 0, sunLevel = 1 }) {            // stops
    const lit = clamp(sunLevel, 0, 1), v = def.exposure > DARK ? -Math.log2(lit / LIT + (1 - lit) / def.exposure) : Math.log2(def.exposure);
    return v + TUNNEL * enclosed;
  }
  function neutral({ def }, i) { const c = def.sunColor; return c ? (c[1] / c[i]) ** 0.13 : 1; }          // takes the edge off the colour of the light, no more
  function write() {
    const hunt = 0.022 * Math.sin(t * 1.9) * Math.sin(t * 0.53 + 1) + 0.012 * Math.sin(t * 5.3);
    out.exposure = 2 ** clamp(ev + hunt, -2.5, 3.5); for (let i = 0; i < 3; i++) out.balance[i] = gain[i]; return out;
  }
  function snap(v) { ev = goal = metered(v); rate = 0; busy = false; for (let i = 0; i < 3; i++) gain[i] = neutral(v, i); note(v); return write(); }
  function note(v) { last.def = v.def; last.progress = v.progress ?? 0; last.sun = v.sunLevel ?? 1; last.enclosed = v.enclosed ?? 0; }

  // A cut (somewhere else without having flown there) snaps, and so does a dt of more than half a second. With dt 0 the picture holds.
  function cut(dt, v) {
    if (v.def !== last.def) return !((v.state?.camera?.l ?? 1e9) < 130 && dt > 0);
    return Math.abs((v.progress ?? 0) - last.progress) > (dt ? 0.03 : 1e-5) || (!dt && (Math.abs((v.sunLevel ?? 1) - last.sun) > 1e-5 || Math.abs((v.enclosed ?? 0) - last.enclosed) > 1e-5));
  }
  function step(dt, v) {
    if (dt > 0.5 || !last.def || cut(dt, v)) return snap(v);
    const crossed = v.def !== last.def, to = metered(v) + THROAT * smooth(170, 30, v.state?.camera?.l ?? 1e9), off = to - goal; note(v); t += dt;
    if (crossed || off < -DULL.bright || off > DULL.dark) busy = true;
    goal += off * (busy ? 1 : 1 - Math.exp(-dt / 12));
    for (let left = dt; left > 1e-6;) {
      const h = Math.min(left, 1 / 120), { w, z } = goal < ev ? CLOSE : OPEN; left -= h;
      rate += (w * w * (goal - ev) - 2 * z * w * rate) * h; ev += rate * h;
    }
    if (busy && Math.abs(goal - ev) < 0.03 && Math.abs(rate) < 0.05) busy = false;
    for (let i = 0; i < 3; i++) gain[i] += (neutral(v, i) - gain[i]) * (1 - Math.exp(-dt / 1.6));
    return write();
  }
  return { out, step, snap };
}
