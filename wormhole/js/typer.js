// Writes words the way a terminal does: letter after letter, one line at a time, with a cursor. `heard` is told of every letter and of every finished line, for the sound.
const PACE = 0.055, CURSOR = 0.7;                        // seconds per letter; how long the cursor rests at the end of a line

export function createTyper(heard, calm) {
  let queue = [], resting = [], wait = 0, seed = 7;
  const chance = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const settle = (job) => job.cells.forEach((c) => { c.classList.add('seen'); c.classList.remove('at'); });
  const drop = (gone, show = true) => { if (show) [...queue, ...resting].filter(gone).forEach(settle); queue = queue.filter((j) => !gone(j)); resting = resting.filter((j) => !gone(j)); };

  return {
    // All letters take their places at once but stay unseen, so that a centred line does not wander while it is written.
    // `into` splits a line over several elements, one for each word, such as a title whose words differ in size.
    write(node, words, { delay = 0, done = null, into = null } = {}) {
      drop((j) => j.node === node); node.setAttribute('role', 'img'); node.setAttribute('aria-label', words);
      const spell = (text) => [...text].map((ch) => { const c = document.createElement('span'); c.textContent = ch; return c; }), rows = into ? words.split(' ').map(spell) : [spell(words)];
      const cells = rows.flat(), job = { node, cells, delay, done, i: 0, rest: CURSOR, starts: new Set(rows.map((r) => r[0])) };
      node.classList.add('typed'); rows.forEach((r, i) => (into?.[i] ?? node).replaceChildren(...r));
      if (calm()) { settle(job); done?.(); } else queue.push(job);
    },
    get busy() { return queue.length > 0 && queue[0].delay <= 0; },          // a line is being typed now
    finish(node) { drop((j) => !node || j.node === node); },
    stop(node) { drop((j) => j.node === node, false); },
    update(dt) {
      resting = resting.filter((j) => (j.rest -= dt) > 0 || j.cells.at(-1).classList.remove('at'));
      const job = queue[0]; if (!job) return;
      if (job.delay > 0) { job.delay -= dt; return; }
      wait -= dt; let fresh = false;
      while (wait <= 0 && job.i < job.cells.length) {
        const cell = job.cells[job.i], gap = cell.textContent === ' '; job.cells[job.i - 1]?.classList.remove('at'); cell.classList.add('seen', 'at'); job.i++;
        fresh ||= !gap; wait += PACE * (0.72 + 0.56 * chance()) * (gap || job.starts.has(job.cells[job.i]) ? 1.7 : 1);
      }
      if (fresh) heard('letter');
      if (job.i === job.cells.length) { queue.shift(); resting.push(job); wait = 3 * PACE; heard('end'); job.done?.(); }
    },
  };
}
