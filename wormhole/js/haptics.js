// What the pilot feels: short patterns on a phone that can vibrate, and rumble in a gamepad. Only in the player's own flight, only when
// something happens, never a lasting buzz, and nothing while the game is paused, hidden, on its title or switched off. Never throws.
//   const haptics = createHaptics({ phone });   haptics.update(dt, flight.state, input) every frame;   haptics.on = false
// iPhones cannot take part. Safari has no Vibration API. Its switch control (<input type=checkbox switch>) ticks under a finger, and a hidden
// one clicked from script used to tick too, but since January 2025 WebKit only allows that while a real tap is being handled (its bug
// 285120). Almost all of these moments come from the frame loop; the one exception, boost, begins as a finger goes down on its button,
// and by the web's rules for user activation a touch only counts when it lifts.
const KEY = 'wormhole.haptics';
const store = { get() { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } }, set(v) { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* private window */ } } };

// Each moment twice over. A phone's motor knows only on and off, so it gets [on, off, on, ...] milliseconds and a stronger moment is a
// longer one. A gamepad has two motors with a strength each, so it gets [start, milliseconds, weak, strong] steps; the weak motor is the
// quick, bright one and the strong one the deep one. rank: which moment may cut into which.
const FEEL = {
  gate: { rank: 2, buzz: [16], rumble: [[0, 70, 0.6, 0]] },                                          // one crisp light tap
  miss: { rank: 2, buzz: [10, 120, 10], rumble: [[0, 55, 0.3, 0], [175, 55, 0.3, 0]] },             // two soft ones
  scrape: { rank: 0, buzz: [9], rumble: [[0, 60, 0.25, 0]] },                                        // a short light buzz
  boost: { rank: 1, buzz: [12], rumble: [[0, 70, 0.35, 0.12]] },                                     // a brief tap as the engines light
  // Into the bubble: taps that grow longer and closer together, then one strong pulse as the throat carries the ship over.
  enter: { rank: 4, buzz: [10, 110, 16, 85, 24, 60, 34, 40, 46], rumble: [[0, 90, 0.15, 0.05], [130, 90, 0.28, 0.16], [250, 90, 0.4, 0.3], [360, 100, 0.55, 0.45]] },
  cross: { rank: 5, buzz: [90], rumble: [[0, 240, 0.8, 1]] },
};
const hit = (f) => ({ rank: 3, buzz: [Math.round(35 + 85 * f)], rumble: [[0, Math.round(90 + 150 * f), 0.3 + 0.5 * f, 0.35 + 0.65 * f]] });     // f: the force, 0 to 1
const span = (f) => Math.max(f.buzz.reduce((a, b) => a + b, 0), ...f.rumble.map(([at, ms]) => at + ms)) / 1000;
const felt = (f) => f.buzz.reduce((a, b, i) => a + (i % 2 ? 0 : b), 0) / 1000;
// BUDGET: seconds of motor in any one second, the bubble apart. SCRAPE, HITS: least seconds between two scrapes, and between two hits of
// about the same force. THROAT: metres from distance 0 to the crossing (as in music.js). LEAD: seconds before the crossing that the taps begin.
const BUDGET = 0.42, SCRAPE = 0.35, HITS = 0.2, THROAT = 24, LEAD = 0.75;

export function createHaptics({ phone = false } = {}) {
  let on = store.get(), now = 0, busy = -1, rank = -1, steps = [], spent = [], scraped = -9, struck = { at: -9, force: 0 }, pressed = false, entered = false, live = false;
  const page = globalThis.document, nav = globalThis.navigator;
  const vibrates = () => phone && typeof nav?.vibrate === 'function';
  const rumbles = (g) => { const a = g.vibrationActuator; return !!a && typeof a.playEffect === 'function' && (a.effects ? a.effects.includes('dual-rumble') : !a.type || a.type === 'dual-rumble'); };
  const pad = () => { try { return [...(nav?.getGamepads?.() ?? [])].find((g) => g?.connected && g.mapping === 'standard' && rumbles(g)) ?? null; } catch { return null; } };
  // Android's Chrome refuses to vibrate until the page has been touched once; asking earlier would only fill the console.
  const allowed = () => nav?.userActivation?.hasBeenActive !== false;

  function buzz(pattern) { try { if (vibrates() && allowed()) nav.vibrate(pattern); } catch { /* not this browser */ } }
  function rumble({ g, s: [, ms, weak, strong] }) { try { g.vibrationActuator.playEffect('dual-rumble', { startDelay: 0, duration: ms, weakMagnitude: weak, strongMagnitude: strong })?.catch?.(() => {}); } catch { /* not this pad */ } }
  function quiet() { steps = []; busy = rank = -1; buzz(0); try { pad()?.vibrationActuator.reset?.()?.catch?.(() => {}); } catch { /* still already */ } }
  // Plays a moment, unless a stronger one is still going or the last second has had its share.
  function feel(f) {
    if ((now < busy && f.rank < rank) || !on) return false;
    spent = spent.filter(([at]) => at > now - 1); if (f.rank < FEEL.enter.rank && spent.reduce((a, [, s]) => a + s, 0) + felt(f) > BUDGET) return false;
    spent.push([now, felt(f)]); busy = now + span(f); rank = f.rank;
    buzz(f.buzz); const g = pad(); steps = g ? f.rumble.map((s) => ({ at: now + s[0] / 1000, s, g })) : []; play();
    return true;
  }
  function play() { steps = steps.filter((k) => (k.at <= now + 1e-6 ? (rumble(k), false) : true)); }       // a gamepad's later steps wait for their frame

  const hide = () => { if (page?.hidden && live) { live = false; quiet(); } };
  page?.addEventListener?.('visibilitychange', hide); globalThis.addEventListener?.('pagehide', quiet);

  return {
    // Whether this device has anything to feel with: a phone that can vibrate, or a gamepad that can rumble.
    get can() { return vibrates() || !!pad(); },
    get on() { return on; },
    set on(v) { on = !!v; store.set(on); if (!on) quiet(); },
    // One tap to show what it feels like, for the switch in the sound panel: called from the tap itself.
    sample() { busy = -1; spent = []; feel(FEEL.gate); },
    update(dt, s, input = {}) {
      const boosting = !!input.boost && !input.brake, lit = boosting && !pressed; pressed = boosting;
      // Anything still going stops the moment the flight stops: paused, hidden, handed to the autopilot or switched off.
      if (!on || !(dt > 0) || !s || s.auto || page?.hidden) { if (live) quiet(); live = entered = false; return; }
      live = true; now += dt; play();
      for (const e of s.events ?? []) {
        if (e.type === 'gate' || e.type === 'miss') feel(FEEL[e.type]);
        else if (e.type === 'cross') { entered = true; feel(FEEL.cross); }
        else if (e.type === 'hit') {
          const force = Math.min(1, Math.max(0, Number(e.force) || 0.5)); if (now - struck.at < HITS && force < struck.force + 0.2) continue;      // rock slid along reports hit after hit
          if (feel(hit(force))) struck = { at: now, force };
        } else if (e.type === 'scrape' && now - scraped > SCRAPE && feel(FEEL.scrape)) scraped = now;
      }
      if (lit) feel(FEEL.boost);
      // The bubble is seen coming: once the gates are behind, the taps begin when the crossing is LEAD seconds away.
      const eta = s.gate >= (s.gates?.length || 3) && s.speed > 1 ? (s.distance + THROAT) / s.speed : Infinity;
      if (!entered && eta < LEAD) { entered = true; feel(FEEL.enter); } else if (eta > 2 * LEAD) entered = false;
    },
    stop: quiet,
    dispose() { quiet(); page?.removeEventListener?.('visibilitychange', hide); globalThis.removeEventListener?.('pagehide', quiet); },
  };
}
