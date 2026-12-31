// events.js — wires race events (SPEC 4.8) to audio / ui / guides / fx / post / camera.
// Race events fire for ALL racers; everything player-facing is filtered on `racer.isPlayer` (and never fires in attract mode).
//
//   const events = createEvents({ world: () => currentWorld, ui, audio, post: () => post, rig, flow });
//   createRace({ ..., onEvent: events.handle })
//
// flow = { onGo(), onPlayerFinish(e), onRaceRestart() }  (implemented by main.js)
import * as THREE from 'three';
import { TrackFrame } from './track.js';
import { clamp } from './config.js';

export function createEvents(h) {
  const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Vector3();
  const fr = new TrackFrame();
  let lastScrapeSfx = -9, lastPosFlash = -9, lastRingFlashStreak = 0, lastHitFlash = -9, cashHint = false;
  const noop = () => {};
  let lastW = null, epoch = 0;     // epoch: bumped on every restart so delayed messages of the old run never show

  // (exceptions thrown in here are caught and reported once by race_physics World.emit, so the simulation never aborts half-way)
  function handle(e) {
    const w = h.world();
    if (!w || !e) return;
    // the throttles below compare against w.clock, which restarts at 0 in every new world: forget the previous circuit's timestamps
    if (w !== lastW) { lastW = w; lastScrapeSfx = lastPosFlash = lastHitFlash = -9; lastRingFlashStreak = 0; }
    const demo = w.demo;
    const racer = e.racer;
    const mine = !!(racer && racer.isPlayer) && !demo;
    const ui = h.ui, audio = h.audio, post = h.post(), rig = h.rig, fx = w.fx, guides = w.guides, track = w.track;
    const clock = w.clock;
    const P = w.biome.palette || {};

    switch (e.type) {
      case 'countdown': {
        guides.setCountdownLights(e.n);
        if (!demo) { ui.showCountdown(e.n); audio.sfx('countBeep', { pitch: 1 }); }
        break;
      }
      case 'go': {
        cashHint = false;
        guides.setCountdownLights(0);
        if (!demo) {
          ui.showCountdown(0); audio.sfx('countGo');
          if (post) post.flash('#ffffff', 0.07, 0.3);
          rig.kick(0.25); rig.shake(0.1);
          h.flow.onGo();
        }
        break;
      }
      case 'restart': {
        epoch++;
        w.resetVisuals();
        lastRingFlashStreak = 0; cashHint = false;
        h.flow.onRaceRestart();
        break;
      }
      case 'ring': {
        // byPlayer=false on purpose: the strong white pass-flash would fill the screen as the chase camera flies through the ring ~0.15 s
        // after the player; the pop comes from the ring-burst particles, the post flash and the audio instead.
        guides.ringPassed(e.ringId, false);
        if (mine) {
          const ring = e.ring;
          // with flow on, the chime climbs with the whole chain (rings + near misses) and the HUD chip shows the count
          const chain = e.flow | 0;
          audio.sfx('ring', { streak: Math.max(0, (chain > 0 ? chain : e.streak | 0) - 1), pan: 0 });
          if (ring) {
            track.worldPos(ring.s, ring.u, ring.v, _p);
            track.frameAt(ring.s, fr);
            fx.emit('ringBurst', _p, { color: P.accent || '#ffd166', dir: fr.tangent, intensity: 1, radius: (ring.r || 4) + 0.8 });
          }
          if (post) post.flash(P.accent || '#ffd166', 0.14, 0.22);
          const st = e.streak | 0;
          if (chain > 0) maybeCashHint(chain);
          else if (st === 3 || st === 5 || st === 8 || (st > 8 && st % 4 === 0)) ui.flash('RING x' + st, st >= 8 ? 'gold' : 'good', 'ring');
        }
        break;
      }
      case 'ringMiss': {
        if (mine && (e.hadStreak | 0) >= 3 && !(e.hadFlow > 0)) ui.flash('STREAK LOST', 'info', 'ring');   // a lost flow says so itself
        break;
      }
      case 'pearl': {
        if (mine) {
          guides.collectPearl(e.pearlId);
          audio.sfx('pearl');
          const pe = e.pearl;
          if (pe) { track.worldPos(pe.s, pe.u, pe.v, _p); fx.emit('pearl', _p, { color: '#c4f6ff', intensity: 0.9 }); }
        }
        break;
      }
      case 'nearMiss':
      case 'closePass': {
        if (!mine) break;
        const near = e.type === 'nearMiss', chain = e.chain | 0;
        const tu = near ? (e.obstacle ? e.obstacle.u : racer.u) : (e.other ? e.other.u : racer.u);
        audio.sfx('nearMiss', { streak: chain - 1, pan: clamp((tu - racer.u) / 4, -1, 1) });
        ui.flash(near ? 'NEAR MISS' : 'CLOSE PASS', 'good', 'flow');
        if (post) post.flash('#9ffcff', 0.07, 0.18);
        rig.kick(0.18);
        if (near && e.obstacle) {                        // a glint on the obstacle's surface, on the side the craft skimmed
          const o = e.obstacle;
          let du = racer.u - o.u, dv = racer.v - o.v; const dl = Math.hypot(du, dv) || 1; du /= dl; dv /= dl;
          track.worldPos(o.s, o.u + du * ((o.r || 1) + 0.4), o.v + dv * ((o.r || 1) + 0.4), _p);
          fx.emit('pearl', _p, { color: '#9ffcff', intensity: 1 });
        }
        maybeCashHint(chain);
        break;
      }
      case 'flowCash': {
        if (!mine) break;
        const chain = e.chain | 0;
        audio.sfx('flowCash', { chain });
        if (chain >= 2) ui.flash('FLOW \u00d7' + chain, 'gold', 'flow');
        if (post) post.flash(P.accent || '#ffd166', 0.16, 0.3);
        fx.emit('boostPop', w.playerPos, { color: '#ffd166', dir: w.playerDir(_d), intensity: 1.3 });
        rig.kick(0.35);
        break;
      }
      case 'flowLost': {
        if (!mine) break;
        if ((e.chain | 0) >= 3 || (e.bank || 0) >= 12) { audio.sfx('flowLost'); ui.flash('FLOW LOST', 'bad', 'flow'); }
        break;
      }
      case 'boost': {
        if (mine) {
          if (e.on) {
            audio.sfx('boostOn');
            fx.emit('boostPop', w.playerPos, { color: P.accent || '#ffd166', dir: w.playerDir(_d), intensity: 1 });
            rig.kick(0.55); rig.shake(0.1);
          } else audio.sfx('boostOff');
        }
        break;
      }
      case 'scrape': {
        if (mine) {
          const r = racer, st = clamp(e.strength || 0.3, 0.05, 1);
          if (clock - lastScrapeSfx > 0.16) { lastScrapeSfx = clock; audio.sfx('scrape', { gain: 0.5 + 0.5 * st }); }
          // contact point on the wall, on the side the craft is rubbing
          const rho = Math.hypot(r.u, r.v) || 1, R = track.radiusAt(r.s);
          const nu = r.u / rho, nv = r.v / rho;
          track.frameAt(r.s, fr);
          track.worldPos(r.s, nu * (R - 0.35), nv * (R - 0.35), _p);
          _d.copy(fr.tangent).multiplyScalar(-0.85).addScaledVector(fr.right, -nu * 0.5).addScaledVector(fr.up, -nv * 0.5);
          fx.emit('sparks', _p, { color: '#ffd9a0', dir: _d, intensity: 0.6 + 0.6 * st });
          rig.shake(0.05 + 0.07 * st);
        }
        break;
      }
      case 'hit': {
        guides.obstacleHit(e.obstacleId);
        const idx = racer ? racer.id : 0;
        const craft = w.crafts[idx];
        if (craft) {
          _q.copy(craft.object3D.position);
          fx.emit('hit', _q, { color: P.accent2 || '#ff5d8f', intensity: mine ? 1 : 0.7 });
        }
        if (mine) {
          audio.sfx('hit');
          if (post) post.flash('#ff2a4a', 0.34, 0.32);
          rig.shake(0.75);
          if (clock - lastHitFlash > 0.8) { lastHitFlash = clock; ui.flash('HIT', 'bad', 'hit'); }
        }
        break;
      }
      case 'bump': {
        if (demo) break;
        const a = e.racer, b = e.other;
        if (!a || !b || !(a.isPlayer || b.isPlayer)) break;
        const me = a.isPlayer ? a : b, other = a.isPlayer ? b : a;
        const st = clamp(e.strength || 0.3, 0.1, 1);
        audio.sfx('bump', { pan: clamp((other.u - me.u) / 4, -1, 1), gain: 0.5 + 0.5 * st });
        const ca = w.crafts[me.id], cb = w.crafts[other.id];
        if (ca && cb) {
          _p.copy(ca.object3D.position).add(cb.object3D.position).multiplyScalar(0.5);
          track.frameAt(me.s, fr);
          _d.copy(fr.right).multiplyScalar(other.u >= me.u ? -1 : 1).addScaledVector(fr.tangent, -0.4);
          fx.emit('sparks', _p, { color: '#ffe2b0', dir: _d, intensity: 0.5 + 0.5 * st });
        }
        rig.shake(0.12 + 0.25 * st);
        break;
      }
      case 'lap': {
        if (!mine) break;
        const laps = w.race.laps;
        if (e.final) break;                              // the finish event takes over
        guides.resetLap();
        if (e.finalNext) { audio.sfx('finalLap'); ui.flash('FINAL LAP', 'gold', 'lap'); }
        else { audio.sfx('lap'); ui.flash('LAP ' + (e.lap + 1) + ' / ' + laps, 'good', 'lap'); }
        if (e.best && e.lap >= 2) { const race0 = w.race, ep = epoch; setTimeout(() => { if (h.world() === w && w.race === race0 && ep === epoch && !w.demo && !w.disposed) ui.flash('NEW BEST LAP', 'good', 'lapbest'); }, 650); }   // (not after a quit / restart)
        break;
      }
      case 'overtake': {
        if (demo) break;
        const me = w.race.racers[0];
        if (clock - lastPosFlash > 1.1) {
          lastPosFlash = clock;
          ui.flash('P' + me.position, e.racer && e.racer.isPlayer ? 'good' : 'bad', 'pos');
        }
        audio.sfx(e.racer && e.racer.isPlayer ? 'overtake' : 'passed', { pan: 0 });
        break;
      }
      case 'finish': {
        if (mine) h.flow.onPlayerFinish(e);
        break;
      }
      default: break;
    }
  }

  // first races only: once a chain is worth cashing, tell the player how (main.js decides whether hints remain)
  function maybeCashHint(chain) {
    if (cashHint || chain < 4 || !h.flow.cashHint) return;
    const w = h.world();
    if (!w || !w.race || !(w.race.time > 9)) return;           // not on top of GO and the opening tips
    cashHint = true;
    if (h.flow.cashHint()) h.ui.flash('BOOST TO CASH IN FLOW', 'info', 'hint');
  }

  return { handle };
}
