// The sound panel behind the speaker button: the player's own levels for the music and the effects, a mute for both, and the vibration
// where the device has any. A click outside it or Escape closes it. ui.js decides what the game does meanwhile: it is told by shown(open).
//   const levels = createLevels({ audio, haptics, button, shown });   levels.open, levels.close(), levels.key(e) while open, levels.sync()
const $ = (id) => document.getElementById(id);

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
  // A level that is moved means the player wants to hear it, so it lifts the mute too.
  for (const s of sliders) s.input.addEventListener('input', () => { audio.setLevel(s.which, +s.input.value); if (audio.muted) audio.mute(false); audio.unlock(); sync(); });
  mute.addEventListener('click', () => { audio.mute(!audio.muted); if (!audio.muted) audio.unlock(); sync(); });
  buzz.addEventListener('change', () => { if (haptics) { haptics.on = buzz.checked; haptics.sample(); } sync(); });
  // The panel covers the screen with an empty layer, so that a click beside the card closes it and does nothing else.
  panel.addEventListener('click', (e) => { if (!card.contains(e.target)) show(false); });
  // The page stops every touch move so that nothing scrolls or zooms; a slider dragged by a finger needs its own.
  panel.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
  panel.addEventListener('focusout', (e) => { const to = e.relatedTarget; if (open && to && !panel.contains(to) && to !== button) show(false); });
  for (const t of ['gamepadconnected', 'gamepaddisconnected']) addEventListener(t, () => { if (open) sync(); });
  sync();

  return {
    get open() { return open; },
    close: () => show(false),
    sync,
    // Keys while the panel is open: the sliders keep their arrows and the flight gets nothing. Escape closes, M still mutes.
    key(e) {
      if (e.code === 'Escape') { e.preventDefault(); show(false, true); }
      else if (e.code === 'KeyM' && !e.repeat && !(e.metaKey || e.ctrlKey || e.altKey)) { audio.mute(!audio.muted); if (!audio.muted) audio.unlock(); sync(); }
    },
  };
}
