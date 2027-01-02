// The sound panel behind the speaker button: the player's own levels for the music and the effects, a mute for both, and the vibration
// where the device has any. A click outside it or Escape closes it; while it is open it keeps the keyboard focus to itself, as a dialog
// should. ui.js decides what the game does meanwhile: it is told by shown(open).
//   const levels = createLevels({ audio, haptics, button, shown });   levels.open, levels.close(), levels.key(e) while open, levels.sync()
const $ = (id) => document.getElementById(id);
const THUMB = 18;                                        // the width of a slider's thumb in css/levels.css

export function createLevels({ audio, haptics = null, button, shown = () => {} }) {
  const panel = $('levels'), card = panel.firstElementChild, mute = $('lv-mute'), shake = $('lv-shake'), buzz = shake.querySelector('input');
  const sliders = ['music', 'effects'].map((which) => { const input = $(`lv-${which}`); return { which, input, out: input.nextElementSibling }; });
  let open = false;

  const paint = ({ input, out }) => { out.textContent = input.value; input.style.setProperty('--at', `${input.value}%`); };
  // The controls and the speaker follow the sound system, whoever changed it: the panel, the M key or a setting kept from last time.
  function sync() {
    const v = audio.levels; for (const s of sliders) { if (+s.input.value !== v[s.which]) s.input.value = v[s.which]; paint(s); }
    mute.setAttribute('aria-pressed', audio.muted); button.toggleAttribute('data-quiet', audio.muted || (v.music === 0 && v.effects === 0));
    shake.hidden = !haptics?.can; buzz.checked = !!haptics?.on; buzz.nextElementSibling.textContent = buzz.checked ? 'On' : 'Off';
  }
  // Closed from the keyboard, the focus goes back to the speaker; closed by a click it goes nowhere, or Space would open the panel again.
  function show(yes, keyed = false) {
    if (yes === open) return; open = yes; panel.classList.toggle('on', open); button.setAttribute('aria-expanded', open);
    if (open) { sync(); audio.unlock(); shown(true); sliders[0].input.focus({ preventScroll: true }); return; }
    const at = document.activeElement; if (panel.contains(at) || at === button) { if (keyed) button.focus({ preventScroll: true }); else at.blur(); }
    shown(false);
  }

  button.addEventListener('click', (e) => show(!open, !e.detail));
  // A second finger makes no click, and the first may be on the stick: so a finger that is not the first opens the panel as it lifts.
  button.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch' && !e.isPrimary) show(!open); });
  // A level that is moved means the player wants to hear it, so it lifts the mute too.
  for (const s of sliders) s.input.addEventListener('input', () => { audio.setLevel(s.which, +s.input.value); if (audio.muted) audio.mute(false); audio.unlock(); sync(); });
  mute.addEventListener('click', () => { audio.mute(!audio.muted); if (!audio.muted) audio.unlock(); sync(); });
  buzz.addEventListener('change', () => { if (haptics) { haptics.on = buzz.checked; haptics.sample(); } sync(); });
  // A finger moves a level from wherever it lands on the line, not only from the thumb. Safari on the iPhone lets a finger drag nothing but
  // the thumb itself, far too small to find, and not even that once the slider has the focus (WebKit bug 266283). So the sliders take
  // their touches here, as the RangeTouch library does, and the page's guard against scrolling and zooming can stay on everywhere.
  for (const { input } of sliders) {
    let id = null;
    const to = (t) => {
      const r = input.getBoundingClientRect(), v = Math.round(100 * Math.max(0, Math.min(1, (t.clientX - r.left - THUMB / 2) / (r.width - THUMB))));
      if (+input.value !== v) { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    const mine = (e) => [...e.changedTouches].find((t) => t.identifier === id);
    input.addEventListener('touchstart', (e) => { e.preventDefault(); if (id === null) { id = e.changedTouches[0].identifier; input.toggleAttribute('data-held', true); to(e.changedTouches[0]); } }, { passive: false });
    input.addEventListener('touchmove', (e) => { e.preventDefault(); const t = mine(e); if (t) to(t); }, { passive: false });
    for (const t of ['touchend', 'touchcancel']) input.addEventListener(t, (e) => { if (mine(e)) { id = null; input.removeAttribute('data-held'); input.dispatchEvent(new Event('change', { bubbles: true })); } });
  }
  // The panel covers the screen with an empty layer, so that a click beside the card closes it and does nothing else. Only a click that
  // begins and ends there: a thumb dragged past the edge of the card and let go must not close it.
  let outside = false;
  panel.addEventListener('pointerdown', (e) => { outside = !card.contains(e.target); });
  panel.addEventListener('pointerup', (e) => { outside &&= !card.contains(e.target); });
  panel.addEventListener('click', (e) => { if (outside && !card.contains(e.target)) show(false); });
  // Whatever moves the focus out while the panel is open, it comes back to the first control, so no key can reach the game behind.
  const controls = () => [...card.querySelectorAll('input, button')].filter((c) => !c.closest('[hidden]'));
  document.addEventListener('focusin', (e) => { if (open && !card.contains(e.target)) controls()[0]?.focus({ preventScroll: true }); });
  for (const t of ['gamepadconnected', 'gamepaddisconnected']) addEventListener(t, () => { if (open) sync(); });
  sync();

  return {
    get open() { return open; },
    close: () => show(false),
    sync,
    // Keys while the panel is open: the sliders keep their arrows and the flight gets nothing. Escape closes, M still mutes, and Tab goes
    // round the panel's own controls instead of on to the buttons behind it.
    key(e) {
      if (e.code === 'Escape') { e.preventDefault(); show(false, true); }
      else if (e.code === 'Tab' && !(e.metaKey || e.ctrlKey || e.altKey)) {
        e.preventDefault(); const list = controls(), n = list.length, i = list.indexOf(document.activeElement);
        list[i < 0 ? (e.shiftKey ? n - 1 : 0) : (i + (e.shiftKey ? n - 1 : 1)) % n]?.focus({ preventScroll: true });
      }
      else if (e.code === 'KeyM' && !e.repeat && !(e.metaKey || e.ctrlKey || e.altKey)) { audio.mute(!audio.muted); if (!audio.muted) audio.unlock(); sync(); }
    },
  };
}
