// Shared motion helpers for the home page. Motion is on only when <html> has the class "anim": the inline script in
// <head> (site/lib/render.mjs) adds it unless the visitor asks for reduced motion or the address has ?static, and takes
// it away again if this script never starts. Without it every illustration shows its final state and nothing moves.
const html = document.documentElement;

export const animOn = () => html.classList.contains('anim');

/** Calls cb(true|false) whenever `el` enters or leaves the viewport (cb(false) at once when IntersectionObserver is missing). */
export function watchVisible(el, cb, options = { threshold: 0.2 }) {
  if (typeof IntersectionObserver !== 'function') {
    cb(true);
    return () => {};
  }
  const io = new IntersectionObserver((entries) => cb(entries[entries.length - 1].isIntersecting), options);
  io.observe(el);
  return () => io.disconnect();
}

/**
 * Drives an illustration: it sets the custom property --step on `el` from 0 to `steps`, one step per `interval` ms,
 * holds the last one for `hold` ms and starts again. The CSS turns --step into opacity, transforms and stroke offsets
 * (see stage.css), so the script only counts. `visible`, `paused` and `active` decide whether it counts at all.
 */
export function createPlayer(el, { steps, interval = 1100, hold = 2800, lead = 500 }) {
  const state = { visible: false, paused: false, active: true };
  let step = steps;
  let timer = 0;
  let started = false;

  const set = (n) => {
    step = n;
    el.style.setProperty('--step', String(n));
  };
  const clear = () => {
    clearTimeout(timer);
    timer = 0;
  };
  const tick = () => {
    timer = 0;
    if (step >= steps) {
      set(0);
      timer = setTimeout(tick, lead + 400);
      return;
    }
    set(step + 1);
    timer = setTimeout(tick, step >= steps ? hold : interval);
  };
  const running = () => animOn() && state.visible && state.active && !state.paused && !document.hidden;
  const refresh = () => {
    if (!animOn()) return;
    if (running()) {
      if (!timer) {
        if (!started) {
          started = true;
          set(0);
          timer = setTimeout(tick, lead);
        } else timer = setTimeout(tick, step >= steps ? hold : interval);
      }
    } else clear();
  };
  document.addEventListener('visibilitychange', refresh);
  return {
    /** Sets one of visible, paused, active and re-evaluates. */
    update(patch) {
      Object.assign(state, patch);
      refresh();
    },
    /** Back to the first step, so the next run starts from an empty illustration. */
    rewind() {
      clear();
      started = false;
      if (animOn()) set(0);
    },
    get paused() {
      return state.paused;
    },
  };
}

/** A pause/play button: its text names the action, and `onChange(paused)` is called after each press. */
export function pauseButton(button, { pause, play, onChange }) {
  const label = button.querySelector('[data-label]') ?? button;
  let paused = false;
  const paint = () => {
    label.textContent = paused ? play : pause;
    button.classList.toggle('is-paused', paused);
  };
  paint();
  button.addEventListener('click', () => {
    paused = !paused;
    paint();
    onChange(paused);
  });
  return {
    set(value) {
      paused = value;
      paint();
    },
  };
}
