// quality.js — device-aware start tier + frame-time based adaptive quality for DEEPWAKE.
//
//   const q = createQuality({ apply: (tier) => ..., setScale: (s) => ..., mode: 'auto' | 0 | 1 | 2 });
//   q.update(frameMs, active)       // call once per rendered frame (active=false during countdown / pause / menus -> no adaptation)
//
// Adaptation: if the frame-time EMA stays above ~22 ms for 1.5 s the render scale steps down by 0.08 (floor 0.62; 0.14 steps after 0.8 s when the EMA is above 34 ms); at the floor the
// tier drops (scale restored to 0.85). If it stays below ~12 ms for 6 s the scale steps back up, then the tier. Cooldowns and a
// "ban" on a tier that was just left again keep it from oscillating; tier changes are >= 4 s apart (env rebuilds chunks).

export const DPR_CAP = [1.25, 1.5, 2];

/** Start tier + the highest tier auto mode may climb to, from device hints. */
export function pickDeviceTier() {
  let coarse = false, small = false, mobileUA = false;
  try { coarse = window.matchMedia('(pointer: coarse)').matches; } catch (e) { /* ignore */ }
  try { small = Math.min(screen.width, screen.height) < 820; } catch (e) { /* ignore */ }
  try { mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || ''); } catch (e) { /* ignore */ }
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  const phone = (coarse && small) || mobileUA;
  if (phone) return { start: (cores <= 4 || mem <= 3) ? 0 : 1, max: 1, phone: true };
  if (cores <= 2 || mem <= 2) return { start: 0, max: 1, phone: false };
  if (coarse) return { start: 1, max: 2, phone: false };       // tablets / touch laptops: start safe, may climb
  return { start: 2, max: 2, phone: false };
}

export function createQuality({ apply, setScale, mode = 'auto', settings = {} }) {
  const dev = pickDeviceTier();
  const S = {
    mode: 'auto', tier: dev.start, maxTier: dev.max, scale: 1, ema: 16.7, lowT: 0, highT: 0, cool: 0, sinceTier: 99,
    clock: 0, lastUp: -99, bans: [false, false, false, false], changes: 0, device: dev,
  };
  const MIN_SCALE = 0.62;

  function resolve(m) {
    if (m === 'auto' || m === undefined || m === null) { S.mode = 'auto'; S.tier = Math.min(dev.start, dev.max); }
    else {
      const t = m === 'low' ? 0 : m === 'med' ? 1 : m === 'high' ? 2 : +m;
      S.mode = 'fixed'; S.tier = t === 0 || t === 1 || t === 2 ? t : Math.min(dev.start, dev.max);
    }
    S.scale = 1; S.lowT = S.highT = 0; S.cool = 2; S.ema = 16.7; S.sinceTier = 99; S.bans.fill(false);
  }
  resolve(mode);

  function commit(newTier, newScale) {
    const tierChanged = newTier !== S.tier;
    S.tier = newTier;
    if (newScale !== undefined) S.scale = newScale;
    S.changes++;
    if (tierChanged) apply(S.tier);
    setScale(S.scale);
  }

  const q = {
    get tier() { return S.tier; },
    get scale() { return S.scale; },
    get mode() { return S.mode; },
    get auto() { return S.mode === 'auto'; },
    get ema() { return S.ema; },
    state: S,
    /** (re)select the mode: 'auto' | 'low' | 'med' | 'high' | 0 | 1 | 2. Returns the tier now in force. */
    setMode(m) { resolve(m); return S.tier; },
    /** report one frame; `ms` = wall-clock frame time, `active` = adaptation allowed right now. */
    update(ms, active) {
      if (S.mode !== 'auto' || !active || !(ms > 0)) return;
      // A single very long frame (shader compile, tab switch) barely moves the EMA, but sustained slowness (even >250 ms per frame on
      // a weak device) must still be seen, so long frames are clamped rather than ignored.
      const dt = Math.min(ms, 1000) / 1000;
      S.clock += dt; S.cool -= dt; S.sinceTier += dt;
      S.ema += (Math.min(ms, 400) - S.ema) * 0.07;
      if (S.ema > 22) { S.lowT += dt; S.highT = 0; }
      else if (S.ema < 12) { S.highT += dt; S.lowT = 0; }
      else { S.lowT = 0; S.highT = 0; }
      // A clearly struggling device (EMA > 34 ms, i.e. < 30 fps) reacts faster and in bigger steps: 1.0 -> 0.62 in ~4.5 s instead of ~13 s
      const severe = S.ema > 34;
      if (S.lowT > (severe ? 0.8 : 1.5) && S.cool <= 0) {
        S.lowT = 0;
        if (S.scale > MIN_SCALE + 1e-3) { commit(S.tier, Math.max(MIN_SCALE, S.scale - (severe ? 0.14 : 0.08))); S.cool = severe ? 0.7 : 1.2; }
        else if (S.tier > 0 && S.sinceTier > 4) {
          if (S.clock - S.lastUp < 25) S.bans[S.tier] = true;      // we just climbed to this tier and it does not hold: stay below it
          commit(S.tier - 1, 0.85); S.sinceTier = 0; S.cool = 4; S.ema = 17;
        }
      } else if (S.highT > 6 && S.cool <= 0) {
        S.highT = 0;
        if (S.scale < 1 - 1e-3) { commit(S.tier, Math.min(1, S.scale + 0.08)); S.cool = 3; }
        else if (S.tier < S.maxTier && !S.bans[S.tier + 1] && S.sinceTier > 8) {
          commit(S.tier + 1, 0.9); S.sinceTier = 0; S.cool = 6; S.lastUp = S.clock; S.ema = 17;
        }
      }
    },
  };
  return q;
}
