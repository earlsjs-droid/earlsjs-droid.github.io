// The cinematography of a crossing, laid over the physics of the lens: a film speed ramp, a short dolly zoom, and what the glass does
// with the light at the rim. No three.js, no DOM: runs in node.
//
// Slow motion. Clocks do run slow deep in a gravitational field (a clock held at radius r from a mass M ticks at sqrt(1 - 2GM/rc^2) of a
// far one), and a wormhole in general (Morris and Thorne's form, ds^2 = -e^(2 Phi) dt^2 + ...) slows them near its throat. The throat
// drawn here takes Phi = 0, as the film's did, so strictly it has no such effect: the slowing is the film's licence, in the spirit of
// what a heavier mouth would do. It is only a scale on the time the page hands to the flight and the pictures, never a change to the
// flight model, so a flight at normal speed is exactly what it was.
import { WH } from './config.js';
import { mouthAngle } from './wormhole_math.js';

export const SLOW = 1 / 3;                                // the slowest: a third of real time
const NEAR = { from: 110, to: 35 };                       // the camera's proper distance from the throat over which time slows on the way in, metres
const HOLD = 0.3, BACK = 1;                               // real seconds at the slowest once the camera is through, and of the ramp back to speed
const ARM = 17;                                           // metres the camera hangs behind the ship, about: the ship is through that much sooner
const DOLLY = { from: 260, to: 45, most: 1.35, calm: 1.1, widest: 88 };         // widening by the tangent of the half angle, and its limit in degrees
const RIPPLE = { seconds: 1, reach: 1.4, size: 0.032, calm: 0.25 };           // frame heights
const FRINGE = { rim: 0.0042, far: 0.0012, all: 0.006 };                       // how far apart red and blue fall, frame heights

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const slowing = (l) => 1 - (1 - SLOW) * smooth(NEAR.from, NEAR.to, l);          // time scale on the way in, by the camera's distance

export function createWarp() {
  // dive: the camera is closing on a throat; since: real seconds since it came out of one (Infinity: not lately).
  let scale = 1, clock = 0, paced = false, dive = false, least = Infinity, since = Infinity, calm = false, was = null;
  const quiet = () => { dive = false; least = Infinity; since = Infinity; scale = 1; };

  // How a dive and a crossing go, once a frame, with the real time that has passed: returns the time scale for the flight and the picture.
  // softly: the player asked for reduced motion; the dolly zoom and the ripple are kept small.
  function pace(dt, s, softly = false) {
    const c = s.camera, l = c.l; calm = !!softly; paced = true; if (!(dt > 0)) return scale; clock += dt;
    // Through a throat, or put down somewhere else. Far from both mouths the camera may change the one it counts from, which is no move.
    const moved = was && (c.place !== was.place ? !(was.l < 60 && l < 60) : c.mouth !== was.mouth ? Math.min(l, was.l) < 250 : Math.abs(l - was.l) > 80);
    if (moved) quiet();
    else if (was && c.place !== was.place) { dive = false; since = 0; }
    else {
      since += dt; if (l < least) least = l;
      if (!dive && since > HOLD + BACK && was && l < was.l && l < 700) { dive = true; least = l; }
      if (dive && (l > least + 15 || l > 720)) dive = false;                  // turned away
    }
    was = { place: c.place, mouth: c.mouth, l };
    const goal = since < HOLD + BACK ? SLOW + (1 - SLOW) * smooth(HOLD, HOLD + BACK, since) : dive ? slowing(l) : 1;
    scale = goal < scale ? goal : scale + (goal - scale) * (1 - Math.exp(-dt / (dive || since < HOLD + BACK ? 0.02 : 0.3)));
    return scale;
  }

  // 0 to 1: how far into the crossing the picture is, from a little before the throat to a second after it.
  const crossing = (l) => (since < HOLD + BACK ? 1 - smooth(0.15, 1.1, since) : dive ? smooth(30, 3, l) : 0);

  return {
    pace,
    get scale() { return scale; }, get clock() { return clock; }, get since() { return since; }, get dive() { return dive; },

    // The vertigo shot: while the ship dives in, the lens goes wider as the camera closes, so the bubble keeps more of its size and
    // the world round it stretches; it eases back after the crossing. fov and the answer are vertical fields of view in degrees.
    widen(fov, l) {
      const k = since < HOLD + BACK ? 1 - smooth(0.1, HOLD + BACK, since) : dive ? smooth(DOLLY.from, DOLLY.to, l) : 0; if (k <= 0) return fov;
      const g = 1 + ((calm ? DOLLY.calm : DOLLY.most) - 1) * k, t = Math.tan((fov * Math.PI) / 360) * g;
      return Math.max(fov, Math.min(DOLLY.widest, (360 / Math.PI) * Math.atan(t)));
    },

    // Metres of flight a real second, against metres a flight second: what the sound has to count by. While diving, the slowing still
    // to come is counted in, so that what is timed to the ship's crossing (the music's stop, the tape pull) lands on it in real time.
    rate(s) {
      if (!dive || s.shipPlace !== s.camera.place) return scale;
      const l = s.ship.l ?? s.camera.l, v = Math.max(1, s.speed); if (!(l > 0) || l > 700) return scale;
      let real = 0; const n = 24; for (let i = 0; i < n; i++) { const x = ((i + 0.5) / n) * l; real += l / n / (v * slowing(x + ARM)); }
      return l / v / real;
    },

    // What the last pass of the picture needs: where the bubble is, in frame heights about its centre, and how strongly the glass splits
    // and streaks its light. cam: { quaternion: { x, y, z, w }, fov (vertical, degrees), aspect }, as a three.js camera has them.
    look(fx, s, cam) {
      const c = s.camera, l = c.l, x = crossing(l), out = fx.warp ?? (fx.warp = { at: [0.5, 0.5], rim: 50, fringe: 0, all: 0, ripple: [0, 0], streak: 0 });
      // The mouth's centre lies along -n from the camera; turn that into the camera's axes and onto the frame.
      const { x: qx, y: qy, z: qz, w: qw } = cam.quaternion, d = c.n.map((v) => -v), tx = 2 * (qy * d[2] - qz * d[1]), ty = 2 * (qz * d[0] - qx * d[2]), tz = 2 * (qx * d[1] - qy * d[0]);
      const vx = d[0] - qw * tx + qy * tz - qz * ty, vy = d[1] - qw * ty + qz * tx - qx * tz, vz = d[2] - qw * tz + qx * ty - qy * tx, tan = Math.tan((cam.fov * Math.PI) / 360);
      const ahead = vz < -0.05 && l > WH.a, rim = l > WH.a ? Math.min(50, (0.5 * Math.tan(mouthAngle(l))) / tan) : 50;
      if (ahead) out.at = [0.5 + (0.5 * vx) / (-vz * tan * cam.aspect), 0.5 + (0.5 * vy) / (-vz * tan)]; else out.at = [0.5, 0.5];
      out.rim = rim; out.fringe = ahead ? (FRINGE.far + FRINGE.rim * smooth(300, 40, l)) * smooth(1500, 800, l) : 0; out.all = FRINGE.all * x;
      const t = since / RIPPLE.seconds; out.ripple = t < 1 ? [RIPPLE.reach * (1 - (1 - t) ** 2), RIPPLE.size * (1 - t) ** 1.2 * (calm ? RIPPLE.calm : 1)] : [0, 0];
      out.streak = x; fx.pace = scale; if (paced) fx.clock = clock;
      return out;
    },
  };
}
