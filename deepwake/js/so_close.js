// so_close.js — the results screen's "so close" readout: how near a run came to the next place, the next medal and the
// player's own best, plus a medal ladder (slow on the left, fast on the right). Pure data, no DOM, so node can test it.
//
//   const c = soClose({ rows, playerTime, lapTimes, prevBest, medalEligible });
//   c.place  { kind: 'behind', gap, target, name } | { kind: 'won', gap, name } | null   (null: DNF, or too far back)
//   c.medal  { have, next, gap, under } | null        have/next: 'gold'|'silver'|'bronze'|null; gap: s to `next`;
//                                                     under: s inside gold when have === 'gold'. null: no medal run.
//   c.best   { kind: 'new'|'off'|'tie', gap } | null  vs the best time stored BEFORE this run (null: first finish)
//   c.ladder { marks: [{ key, t, x }], you: { t, x, off }, pb: { t, x } | null } | null   x: 0..1 along the bar
//   c.hook   short line for the Race Again button ('Chase Silver · 0.62 s') or ''

export const PLACE_CLOSE = 5;   // only call out the car ahead when it is this close (s): a 20 s gap is not "so close"
const MEDALS = ['bronze', 'silver', 'gold'];
const NAME = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };
const ok = (t) => typeof t === 'number' && Number.isFinite(t) && t > 0;

/** Gap in seconds as short text: 0.41 s, 12.4 s, 1:02.5. Never shows 0.00 for a real (positive) gap. */
export function fmtGap(g) {
  g = Math.abs(g);
  if (g < 10) return Math.max(0.01, Math.round(g * 100) / 100).toFixed(2) + ' s';
  if (g < 60) return (Math.round(g * 10) / 10).toFixed(1) + ' s';
  const m = Math.floor(g / 60), s = g - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
}

export function ordinal(n) {
  const v = n % 100, suf = v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return n + suf;
}

export function soClose({ rows = [], playerTime = null, lapTimes = null, prevBest = null, medalEligible = false } = {}) {
  const out = { place: null, medal: null, best: null, ladder: null, hook: '' };
  if (!ok(playerTime)) return out;
  const t = playerTime;

  // ---- place: the car directly ahead (or, for a win, the margin over 2nd) ----
  const i = rows.findIndex((r) => r && r.isPlayer);
  if (i === 0) {
    const second = rows[1];
    if (second && ok(second.time) && second.time > t) out.place = { kind: 'won', gap: second.time - t, name: second.name || '' };
  } else if (i > 0) {
    const ahead = rows[i - 1];
    if (ahead && ok(ahead.time)) {
      const gap = Math.max(0, t - ahead.time);
      if (gap <= PLACE_CLOSE) out.place = { kind: 'behind', gap, target: ahead.position || i, name: ahead.name || '' };
    }
  }

  // ---- medal: what this run earned, and how far it was from the next one ----
  const T = lapTimes;
  const medalsOk = medalEligible && T && MEDALS.every((k) => ok(T[k])) && T.gold < T.silver && T.silver < T.bronze;
  if (medalsOk) {
    const have = t <= T.gold ? 'gold' : t <= T.silver ? 'silver' : t <= T.bronze ? 'bronze' : null;
    const next = have === 'gold' ? null : MEDALS[have ? MEDALS.indexOf(have) + 1 : 0];
    out.medal = { have, next, gap: next ? t - T[next] : 0, under: have === 'gold' ? T.gold - t : 0 };

    // ladder: bronze..gold plus some room either side; a run far outside it sits at the edge with off = -1 / +1
    const span = T.bronze - T.gold, lo = T.bronze + 0.45 * span, hi = T.gold - 0.25 * span;
    const x = (v) => (lo - v) / (lo - hi);
    const clampX = (v) => Math.min(1, Math.max(0, x(v)));
    const yx = x(t);
    out.ladder = {
      marks: MEDALS.map((k) => ({ key: k, t: T[k], x: x(T[k]) })),
      you: { t, x: clampX(t), off: yx < 0 ? -1 : yx > 1 ? 1 : 0 },
      pb: ok(prevBest) && x(prevBest) >= 0 && x(prevBest) <= 1 ? { t: prevBest, x: x(prevBest) } : null,
    };
  }

  // ---- personal best (only meaningful on runs that can set one) ----
  if (medalEligible && ok(prevBest)) {
    const d = t - prevBest;
    out.best = { kind: d < -0.005 ? 'new' : d > 0.005 ? 'off' : 'tie', gap: Math.abs(d) };
  }

  // ---- hook for the retry button: the nearest thing still to chase ----
  const chase = [];
  if (out.place && out.place.kind === 'behind') chase.push({ gap: out.place.gap, text: 'Chase ' + (out.place.target === 1 ? 'the win' : ordinal(out.place.target)) });
  if (out.medal && out.medal.next) chase.push({ gap: out.medal.gap, text: 'Chase ' + NAME[out.medal.next] });
  if (out.best && out.best.kind === 'off') chase.push({ gap: out.best.gap, text: 'Beat your best' });
  chase.sort((a, b) => a.gap - b.gap);
  if (chase.length) out.hook = chase[0].text + ' \u00b7 ' + fmtGap(chase[0].gap);
  else if (out.medal && out.medal.have === 'gold') out.hook = 'Go even faster';
  return out;
}

export const MEDAL_NAME = NAME;
