// The hero illustration: a looped sequence (the pending changes arrive, the installs chart is drawn, a pointer goes to
// the button, the release stepper advances) driven by motion.js, a pause button, and a slight tilt that follows the pointer
// on devices that have one. Reduced motion: nothing here starts and the illustration shows its final state.
import { animOn, createPlayer, pauseButton, watchVisible } from './motion.js';

export function initHero() {
  const hero = document.querySelector('[data-hero]');
  const viz = hero?.querySelector('[data-hero-viz]');
  if (!viz) return;
  const button = hero.querySelector('[data-hero-pause]');
  if (!animOn()) return;

  const player = createPlayer(viz, { steps: Number(viz.dataset.steps), interval: Number(viz.dataset.interval), hold: Number(viz.dataset.hold) });
  let paused = false;
  let visible = true;
  const still = () => hero.classList.toggle('is-still', paused || !visible);
  watchVisible(hero, (v) => {
    visible = v;
    player.update({ visible: v });
    still();
  }, { threshold: 0.15 });
  if (button) {
    button.hidden = false;
    pauseButton(button, { pause: 'Pause the animation', play: 'Play the animation', onChange: (p) => ((paused = p), player.update({ paused: p }), still()) });
  }

  // Tilt and a little parallax for the floating note, only with a real pointer and while the loop is not paused.
  const tilt = hero.querySelector('[data-tilt]');
  if (tilt && typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let frame = 0;
    hero.addEventListener('pointermove', (event) => {
      if (frame || paused) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = tilt.getBoundingClientRect();
        const x = Math.max(-1, Math.min(1, ((event.clientX - r.left) / r.width - 0.5) * 2));
        const y = Math.max(-1, Math.min(1, ((event.clientY - r.top) / r.height - 0.5) * 2));
        tilt.style.setProperty('--ry', `${(x * 2.2).toFixed(2)}deg`);
        tilt.style.setProperty('--rx', `${(-y * 1.6).toFixed(2)}deg`);
        tilt.style.setProperty('--px', x.toFixed(2));
        tilt.style.setProperty('--py', y.toFixed(2));
      });
    });
    hero.addEventListener('pointerleave', () => {
      for (const k of ['--ry', '--rx', '--px', '--py']) tilt.style.removeProperty(k);
    });
  }
}
