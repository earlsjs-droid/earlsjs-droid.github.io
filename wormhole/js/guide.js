// The way on. A bracket round the next gate or bubble with its distance (and, for a bubble, where it leads) under or over it,
// three chevrons just ahead of the ship that point to it and light in turn like a runway's approach lights, and the sign at the
// screen edge for when it is out of sight. Driven from ui.update; worked out in CSS pixels from the camera in the flight state.
import { PLACES, WH } from './config.js';
import { GATES, MOUTHS, GATE, MOON, LENGTH, beyond, along, routeAt } from './track.js';
import { qrot } from './throat.js';
import { createTyper } from './typer.js';

const RIM = GATE.inner / Math.cos(Math.PI / 6) + 11, ORB = WH.rho * 1.45;      // metres from a target's middle to its bracket: just clear of the metal, just outside the lens
const FAR = 4000;                           // px: where a target behind the camera is taken to be, in the direction to turn
const LEAD = 160;                           // metres: inside the moon the chevrons show the way this far on along the tunnel
const NS = 'http://www.w3.org/2000/svg', HEX = [0, 1, 2, 3, 4, 5].map((j) => [Math.cos((j * Math.PI) / 3), Math.sin((j * Math.PI) / 3)]);
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t, ease = (dt, tau) => 1 - Math.exp(-dt / tau), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), o = (v) => v.toFixed(1);
const word = (id) => PLACES[id].name.split(/['’ ]/)[0];                        // on a signpost, Jupiter's shadow is Jupiter
const reading = (d) => (d < 995 ? `${d < 100 ? Math.round(d) : Math.round(d / 10) * 10} m` : `${(d / 1000).toFixed(1)} km`);
// Whether the straight line from a to b runs into the moon's rock: somewhere well inside the moon and off the tunnel's middle line.
// A little beyond the tunnel's least radius still counts as open, since a gate's rim shows before its middle does.
function rock(a, b) {
  const d = b.map((v, k) => v - a[k]), n = Math.ceil(Math.hypot(...d) / 30), C = MOON.centre; let hint = -1;
  for (let i = 1; i < n; i++) {
    const p = a.map((v, k) => v + (d[k] * i) / n); if (Math.hypot(p[0] - C[0], p[1] - C[1], p[2] - C[2]) > MOON.radius - 40) continue;
    const w = along(MOON.place, p, hint); hint = w.s; if (w.off > MOON.clear + 10) return true;
  }
  return false;
}
const meets = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1], edges = (r) => [r.left, r.top, r.right, r.bottom];

// Each gate's frame: its corners, and which way is up across it. The hexagon has a flat side up, as the gate does.
const FRAME = new Map(Object.values(GATES).flat().map((g) => {
  const z = g.dir.map((v) => -v), x = [z[2], 0, -z[0]].map((v, _, a) => v / Math.hypot(...a)), y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [g, { y, corners: HEX.map(([c, s]) => g.pos.map((p, k) => p + RIM * (c * x[k] + s * y[k]))) }];
}));

export function createGuide({ mark, typed, calm }) {
  const $ = (id) => document.getElementById(id), body = document.body, svg = $('guide'), tag = $('tag'), [to, far] = tag.children, thumb = $('stick'), typer = createTyper(typed, calm);
  // Every shape is drawn three times: a dark edge that holds it over bright cloud, a wide faint stroke for the glow, and the line itself.
  const shape = (d) => { const g = svg.appendChild(document.createElementNS(NS, 'g')); for (const k of ['under', 'halo', 'line']) { const p = g.appendChild(document.createElementNS(NS, 'path')); p.setAttribute('class', k); if (d) p.setAttribute('d', d); } return g; };
  const box = shape(), chevrons = [0, 1, 2].map(() => shape('M-5 -10 5 0-5 10')), outline = [...box.children];
  let key = '', wanted = false, first = 0.9, lock = 0, busy = false, tick = 0, look = 0, fixed = [], zones = [], stick = null, thumbed = false, on = 0, urge = 1, turn = null, edge = null, phase = 0;
  let flip = 0, side = 0, pressing = 0, since = 9, pick = false, faint = 0, size = [0, 0], shove = [0, 0], route = -1, grown = 0, was = null;
  const fade = (el, v) => { v = Math.round(v * 100) / 100; if (el.dataset.o !== String(v)) { el.dataset.o = v; el.style.opacity = v; } };

  // What the guide keeps clear of: the readouts, the corner buttons, the touch stick, and the place's name and the hint while they
  // are up (the hint by its words, as its box is the width of the screen). Measured now and then, not every frame.
  function measure() {
    const rect = (ids) => ids.map((id) => $(id)?.getBoundingClientRect()).filter((r) => r?.width > 0);
    const words = (id) => { const e = $(id); if (!e?.classList.contains('on')) return []; const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return b.width > 0 ? [b] : []; };
    thumbed = thumb.classList.contains('on'); stick = thumbed ? rect(['stick'])[0] ?? null : null;
    fixed = [...rect(['read', 'sound', 'leave', 'boost', 'brake']), ...words('place')]; zones = [...fixed, ...words('hint'), ...(stick ? [stick] : [])];
  }
  const inside = (x, y, pad, list = zones) => list.some((r) => x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad);
  // Moves a point the shortest way out of any zone it is in, staying on screen.
  function clear(x, y, pad, W, H) {
    for (const r of zones) {
      if (!(x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad)) continue;
      const ways = [[r.left - pad - x, 0], [r.right + pad - x, 0], [0, r.top - pad - y], [0, r.bottom + pad - y]].filter(([dx, dy]) => x + dx > pad && x + dx < W - pad && y + dy > pad && y + dy < H - pad);
      const [dx, dy] = ways.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))[0] ?? [0, 0]; x += dx; y += dy;
    }
    return [x, y];
  }
  // The distance, changed in place a figure at a time, so that a line being typed goes on being typed.
  function figures(node, v) {
    const cells = node.children; if (node.getAttribute('aria-label') === v) return;
    if (cells.length === v.length) { for (let i = 0; i < v.length; i++) if (cells[i].textContent !== v[i]) cells[i].textContent = v[i]; }
    else if (!busy) node.replaceChildren(...[...v].map((ch) => Object.assign(document.createElement('span'), { textContent: ch, className: 'seen' })));
    else return;
    if (node.getAttribute('aria-label')?.length !== v.length) size = [0, 0]; node.setAttribute('aria-label', v);
  }
  // A new target: the bracket closes in on it from wide, and its name and distance type on.
  function acquire(place, bubble, distance, delay) {
    lock = calm() ? 0 : 1; busy = true; typer.stop(to); typer.stop(far); size = [0, 0]; pick = true; route = -1;
    if (bubble) typer.write(to, word(beyond(place, 'out').place), { delay }); else { to.replaceChildren(); to.removeAttribute('aria-label'); }
    typer.write(far, reading(distance), { delay: bubble ? 0 : delay, done: () => { busy = false; } });
  }

  const shown = {};                         // what was drawn last, for the tests
  return {
    shown,
    // A fresh flight: whatever is next is announced again, after the place's own name has begun.
    reset() { key = ''; wanted = false; first = 0.9; edge = turn = was = null; on = lock = flip = side = pressing = faint = 0; since = 9; pick = false; route = -1; urge = 1; tick = look = 0; shove = [0, 0]; fade(svg, 0); fade(tag, 0); mark.classList.remove('on'); },
    update(s, dt, fovY) {
      typer.update(dt);
      const c = s.camera, id = s.shipPlace, W = innerWidth, H = innerHeight, m = Math.min(W, H), f = H / 2 / Math.tan((fovY * Math.PI) / 360), touch = body.classList.contains('touch');
      // On a large screen the signs grow with it, as a road sign would; on a phone they keep the size that suits a thumb's distance.
      const big = Math.min(1.75, Math.max(1, m / 720)), small = touch || m < 500;
      if (big !== grown) { grown = big; svg.style.setProperty('--big', big.toFixed(3)); }
      const gate = GATES[id]?.[s.gate], bubble = !gate, goal = gate?.pos ?? MOUTHS[id]?.out, away = !goal || id !== c.place || s.transit > 0.02;
      const ship = s.ship.pos, distance = goal ? Math.max(0, Math.hypot(goal[0] - ship[0], goal[1] - ship[1], goal[2] - ship[2]) - (bubble ? WH.rho : 0)) : 0;      // to a bubble's edge, to a gate's middle
      if ((look -= dt) <= 0 || thumb.classList.contains('on') !== thumbed) { look = 0.5; measure(); }
      // Seen from the camera: x right, y up, looking down -z.
      const cam = (p) => qrot([-c.quat[0], -c.quat[1], -c.quat[2], c.quat[3]], [p[0] - c.pos[0], p[1] - c.pos[1], p[2] - c.pos[2]]), screen = (v) => [W / 2 + (v[0] / -v[2]) * f, H / 2 - (v[1] / -v[2]) * f];

      // A new target, or the ship set down somewhere else (a fresh start; in flight it moves at most a few metres a frame): announce it afresh.
      const jumped = was && Math.hypot(ship[0] - was[0], ship[1] - was[1], ship[2] - was[2]) > 40; was = ship;
      if (id + s.gate !== key || jumped) { key = id + s.gate; wanted = true; }
      on += ((away ? 0 : 1) - on) * ease(dt, away ? 0.08 : 0.25);
      if (away || !goal) { fade(svg, on); fade(tag, on); mark.classList.remove('on'); edge = null; return; }
      if (wanted) { wanted = false; acquire(id, bubble, distance, first); first = 0.15; }
      lock = Math.max(0, lock - dt / 0.5);
      if ((tick -= dt) <= 0) { tick = 0.1; figures(far, reading(distance)); }

      // Inside the moon the straight line to the next gate runs through rock, and a player who followed it would fly into the wall.
      // There the chevrons follow the tunnel instead, a little way on along it, and the bracket on the gate beyond is drawn faint
      // while the gate is behind the rock, not while it shows through the far end.
      const here = along(id, ship, route), end = gate?.s ?? LENGTH[id]; route = here.off < 900 ? here.s : -1;
      const tube = id === MOON.place && here.off < 90 ? smooth(MOON.s[0] - 60, MOON.s[0], here.s) * (1 - smooth(MOON.s[1] - 40, MOON.s[1] + 50, here.s)) : 0;        // fully on from the portal in
      const veil = tube * smooth(LEAD, LEAD + 100, end - here.s), way = veil > 0 ? routeAt(id, here.s + LEAD).pos.map((p, k) => mix(goal[k], p, veil)) : goal;

      const v = cam(goal), depth = -v[2], front = depth > 1, [X, Y] = front ? screen(v) : [0, 0], real = ((bubble ? ORB : RIM) * f) / Math.max(depth, 1);
      const seen = front && X > 4 && X < W - 4 && Y > 4 && Y < H - 4, near = smooth(50, 110, distance), least = (small ? 23 : 19) * big;

      // ---------------------------------------------------------------- the bracket
      const filling = seen ? smooth(0.2 * m, 0.32 * m, real) : 0, r = Math.max(least, real) * (1 + 1.5 * lock * lock), shut = lock * lock;
      let d = '', low = r, high = r;
      if (seen && filling < 1) {
        if (bubble) {
          // Four arcs on the diagonals: round, like the bubble, and unlike the gates.
          for (let k = 0; k < 4; k++) { const a = (k + 0.5) * (Math.PI / 2), b = a - 0.36, e = a + 0.36; d += `M${o(X + r * Math.cos(b))} ${o(Y + r * Math.sin(b))}A${o(r)} ${o(r)} 0 0 1 ${o(X + r * Math.cos(e))} ${o(Y + r * Math.sin(e))}`; }
        } else {
          // Corner ticks of a hexagon turned as the gate is turned on screen; once the gate is big enough, on its own corners in perspective.
          const F = FRAME.get(gate), up = cam(goal.map((p, k) => p + F.y[k])), roll = Math.atan2(up[0] - v[0], up[1] - v[1]), ex = [Math.cos(roll), Math.sin(roll)], ey = [Math.sin(roll), -Math.cos(roll)];
          const true_ = F.corners.map(cam), ok = true_.every((q) => -q[2] > 1), P = ok ? true_.map(screen) : null, span = ok ? P.reduce((a, q) => a + Math.hypot(q[0] - X, q[1] - Y), 0) / 6 : 0;
          const facing = Math.abs(v[0] * gate.dir[0] + v[1] * gate.dir[1] + v[2] * gate.dir[2]) / Math.hypot(...v), w = ok ? smooth(1.4 * least, 2.6 * least, span) * smooth(0.3, 0.6, facing) : 0, grow = 1 + 1.5 * lock * lock;
          const at = HEX.map(([cs, sn], j) => { const rx = r * (cs * ex[0] + sn * ey[0]), ry = r * (cs * ex[1] + sn * ey[1]); return w > 0 ? [X + mix(rx, (P[j][0] - X) * grow, w), Y + mix(ry, (P[j][1] - Y) * grow, w)] : [X + rx, Y + ry]; });
          const arm = Math.min(13, Math.max(6, 0.28 * r)) * big; low = high = 0;
          at.forEach(([x, y], j) => {
            const [pa, pb] = [at[(j + 5) % 6], at[(j + 1) % 6]], la = Math.hypot(pa[0] - x, pa[1] - y) || 1, lb = Math.hypot(pb[0] - x, pb[1] - y) || 1, ka = Math.min(arm / la, 0.4), kb = Math.min(arm / lb, 0.4);
            d += `M${o(x + (pa[0] - x) * ka)} ${o(y + (pa[1] - y) * ka)}L${o(x)} ${o(y)}L${o(x + (pb[0] - x) * kb)} ${o(y + (pb[1] - y) * kb)}`; low = Math.max(low, y - Y); high = Math.max(high, Y - y);
          });
        }
      }
      for (const p of outline) p.setAttribute('d', d);
      const held = seen ? (1 - filling) * (1 - shut) * (inside(X, Y, r * 0.5, fixed) ? 0.3 : 1) : 0;      // dimmed where it would sit on a readout or a button
      faint += ((veil > 0 && rock(c.pos, goal) ? veil : 0) - faint) * ease(dt, 0.15);
      fade(box, on * held * (1 - 0.6 * faint));

      // ---------------------------------------------------------------- the chevrons
      // They hang between the ship and the point it is heading for, and point the way on: at the target while it is in front,
      // and the shorter way round while it is behind. Lined up they settle back, small and dim; off course they grow, reach out and run.
      const lane = veil > 0 ? cam(way) : v, ahead = -lane[2] > 1, [AX, AY] = ahead ? screen(lane) : [0, 0], inView = ahead && AX > 4 && AX < W - 4 && AY > 4 && AY < H - 4, boxed = seen && veil < 0.3;
      const nose = qrot(s.ship.quat, [0, 0, -1]), hv = cam(ship.map((p, k) => p + nose[k] * 5000)), sv = cam(ship), [sx, sy] = screen(sv), [hx, hy] = -hv[2] > 1 ? screen(hv) : [W / 2, H / 2];
      const px = mix(hx, sx, 0.3), py = mix(hy, sy, 0.3), q = [lane[0], -lane[1]], n = Math.hypot(...q) || 1;
      let [gx, gy] = ahead ? [AX, AY] : [W / 2 + (q[0] / n) * FAR, H / 2 + (q[1] / n) * FAR]; const off = Math.hypot(gx - W / 2, gy - H / 2); if (off > FAR) { gx = W / 2 + ((gx - W / 2) * FAR) / off; gy = H / 2 + ((gy - H / 2) * FAR) / off; }
      const span = Math.hypot(gx - px, gy - py), aim = Math.atan2(gy - py, gx - px), wide = Math.atan2(Math.hypot(lane[0], lane[1]), -lane[2]);
      turn = turn === null ? aim : span < 2 ? turn : turn + wrap(aim - turn) * ease(dt, 0.09);
      urge += ((inView ? smooth(0.07, 0.4, wide) : 1) - urge) * ease(dt, 0.25);
      const quiet = calm(), k = mix(0.85, 2.2, urge) * (small ? 0.9 : big), gap = 13 * k, ux = Math.cos(turn), uy = Math.sin(turn), deg = (turn * 180) / Math.PI;
      // Pointing down they draw back; they never reach into the bracket, are lifted clear of the ship, and fade if the two leave no room.
      const want = gap * mix(-0.5, 0.6, urge) * (1 - 2 * Math.max(0, uy)), lead = boxed ? Math.min(want, span - 0.9 * r - 6 - gap - 5 * k) : want, ds = Math.max(-sv[2], 1), roof = sy - (1.9 * f) / ds;
      const spots = [0, 1, 2].map((i) => [px + ux * (lead + (i - 1) * gap), py + uy * (lead + (i - 1) * gap)]), lift = Math.max(0, Math.max(...spots.map((p) => p[1])) + 10 * k - roof);
      for (const p of spots) p[1] -= lift;
      // A thumb on the touch stick would hide them: they step out from under it, the shorter way.
      const reach = 11 * k, extent = () => [Math.min(...spots.map((p) => p[0])) - reach, Math.min(...spots.map((p) => p[1])) - reach, Math.max(...spots.map((p) => p[0])) + reach, Math.max(...spots.map((p) => p[1])) + reach];
      let aside = [0, 0]; const e0 = extent(), z = stick && [stick.left - 8, stick.top - 8, stick.right + 8, stick.bottom + 8];
      if (z && meets(e0, z)) aside = [[z[2] - e0[0], 0], [z[0] - e0[2], 0], [0, z[1] - e0[3]], [0, z[3] - e0[1]]].sort((p, q) => Math.hypot(...p) - Math.hypot(...q))[0];
      shove = shove.map((v, i) => v + (aside[i] - v) * ease(dt, 0.12));
      for (const p of spots) { p[0] += shove[0]; p[1] += shove[1]; }
      const room = boxed ? Math.min(...spots.map((p) => Math.hypot(p[0] - X, p[1] - Y))) - 0.9 * r - 10 * k - 2 : 99;
      const show = on * mix(0.5, 1, urge) * (1 - 0.6 * filling) * smooth(-6, 4, room) * near;
      phase = (phase + dt / mix(1.9, 0.8, urge)) % 1;
      chevrons.forEach((g, i) => {
        const ago = (((phase * 4 - i) % 4) + 4) % 4, lit = quiet ? 0.8 : mix(0.5, 1, Math.max(0, 1 - ago / 1.5) ** 1.5);
        g.setAttribute('transform', `translate(${o(spots[i][0])} ${o(spots[i][1])}) rotate(${o(deg)}) scale(${k.toFixed(3)})`); fade(g, show);
        for (const p of [g.children[1], g.children[2]]) p.style.opacity = lit.toFixed(2);          // the light runs; the dark edge under it stays, to hold it over bright rock
      });
      fade(svg, 1);

      // ---------------------------------------------------------------- the name and distance
      // Under the bracket, unless that would put them on the chevrons, the ship, a button or off the screen: then over it. The side
      // changes only once the other has been the better one for a moment, and not again soon after, so that the label does not flutter.
      if (!size[0]) size = [tag.offsetWidth, tag.offsetHeight];
      const hull = [sx - (3.6 * f) / ds, sy - (2 * f) / ds, sx + (3.6 * f) / ds, sy + (2 * f) / ds], lights = extent();
      const tx = Math.min(W - 10 - size[0] / 2, Math.max(10 + size[0] / 2, X)), below = Y + low + 7, above = Y - high - 7 - size[1];
      const clash = (y, pad) => { const t = [tx - size[0] / 2 - pad, y - pad, tx + size[0] / 2 + pad, y + size[1] + pad]; return t[1] < 10 || t[3] > H - 10 || meets(t, hull) || (show > 0.05 && meets(t, lights)) || zones.some((z) => meets(t, edges(z))); };
      if (pick && seen) { pick = false; side = flip = +(clash(below, 3) && !clash(above, 3)); since = 0; }            // a label being typed anew starts on the right side
      const better = side ? +clash(below, 12) : +(clash(below, 3) && !clash(above, 3)), lost = (y) => y < 10 || y + size[1] > H - 10;
      pressing = seen && better !== side ? pressing + dt : 0; since += dt;              // nothing is decided while the target is out of sight
      if (better !== side && (lost(side ? above : below) ? pressing > 0.1 : pressing > (better ? 0.3 : 0.8) && since > 1.6)) { side = better; pressing = since = 0; }
      flip += (side - flip) * ease(dt, 0.1);
      // A change of side is a blink, out on one side and back on the other, rather than a slide across the bracket.
      tag.style.transform = `translate(${o(tx - size[0] / 2)}px, ${o(flip > 0.5 ? above : below)}px)`;
      fade(tag, on * held * smooth(0, 0.35, Math.abs(2 * flip - 1)));
      Object.assign(shown, { target: seen ? [X, Y] : null, radius: r, chevrons: show, pointing: turn, urge, over: flip > 0.5, scale: k, tunnel: veil, faint, spots });

      // ---------------------------------------------------------------- the sign at the edge
      const out = !seen && distance > 70;
      if (out) {
        const a = Math.atan2(v[0], v[1]), inset = 34 * big; edge = edge === null ? a : edge + wrap(a - edge) * ease(dt, 1 / 12);
        const [mx, my] = clear(W / 2 + Math.sin(edge) * (W / 2 - inset), H / 2 - Math.cos(edge) * (H / 2 - inset), 26 * big, W, H);
        mark.style.transform = `translate(${o(mx)}px, ${o(my)}px) rotate(${edge.toFixed(3)}rad) scale(${big.toFixed(3)})`; mark.dataset.to = bubble ? 'mouth' : 'gate';
      } else edge = null;
      mark.classList.toggle('on', out);
    },
  };
}
