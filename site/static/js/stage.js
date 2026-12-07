// The feature stage. Each chapter holds its own illustration, so the page works without this script and on small screens.
// On a wide, tall window the illustrations are moved into a sticky stage, and the chapter that is in view decides which
// one is shown and playing. Elsewhere each illustration plays while it is on screen. One pause button covers them all
// (WCAG 2.2.2). The media query below must stay the same as the one in stage.css.
import { animOn, createPlayer, pauseButton, watchVisible } from './motion.js';

const WIDE = '(min-width: 64rem) and (min-height: 38rem)';
const ICON = '<svg width="18" height="18" aria-hidden="true" focusable="false"><use href="#__"/></svg>';

export function initStage() {
  const wrap = document.querySelector('[data-stage-wrap]');
  const stage = wrap?.querySelector('[data-stage]');
  const slides = wrap?.querySelector('[data-stage-slides]');
  if (!stage || !slides) return;
  const chapters = [...wrap.querySelectorAll('[data-chapter]')];
  const figs = chapters.map((c) => c.querySelector('[data-viz]'));
  if (figs.some((f) => !f)) return;
  const motion = animOn();
  const players = motion ? figs.map((f) => createPlayer(f, { steps: Number(f.dataset.steps), interval: Number(f.dataset.interval) || 1000, hold: Number(f.dataset.hold) || 3000 })) : [];

  let paused = false;
  let active = 0;
  let wide = false;
  let stageVisible = false;
  const buttons = [];

  // ----- the pause button: one in the stage head, one under each illustration for the stacked layout
  const pauseSetters = [];
  const makePause = (label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pause-btn';
    b.innerHTML = '<span class="pause-ico" aria-hidden="true"></span><span data-label></span>';
    const ctl = pauseButton(b, {
      pause: label,
      play: label.replace('Pause', 'Play'),
      onChange: (p) => {
        paused = p;
        for (const s of pauseSetters) s.set(p);
        refreshPlayers();
      },
    });
    pauseSetters.push(ctl);
    return b;
  };

  // ----- who plays
  function refreshPlayers() {
    if (!motion) return;
    figs.forEach((f, i) => {
      const on = wide ? i === active && stageVisible : visible.has(i);
      players[i].update({ visible: on, paused });
    });
  }
  const visible = new Set();

  function setActive(i, { scroll = false } = {}) {
    if (i === active && !scroll) return;
    const prev = active;
    active = i;
    chapters.forEach((c, j) => c.classList.toggle('on', j === i));
    figs.forEach((f, j) => f.classList.toggle('is-active', j === i));
    buttons.forEach((b, j) => b.setAttribute('aria-current', String(j === i)));
    if (motion && prev !== i) {
      const p = players[prev];
      setTimeout(() => {
        if (active !== prev) p.rewind();
      }, 600);
      players[i].rewind();
    }
    refreshPlayers();
    if (scroll) chapters[i].scrollIntoView({ block: 'center', behavior: motion ? 'smooth' : 'auto' });
  }

  // ----- stacked layout: every illustration plays while it is on screen
  figs.forEach((f, i) => {
    if (motion) {
      const note = f.querySelector('.viz-note');
      if (note) note.append(makePause('Pause the animation'));
      f.querySelector('.viz-note .pause-btn')?.classList.add('viz-pause');
    }
    watchVisible(f, (v) => {
      if (v) visible.add(i);
      else {
        visible.delete(i);
        if (!wide && motion) players[i].rewind();
      }
      refreshPlayers();
    }, { threshold: 0.4 });
  });

  // ----- stage layout: the chapter near the middle of the window is the active one
  const inBand = new Set();
  const pick = () => {
    if (!wide || inBand.size === 0) return;
    const mid = innerHeight / 2;
    let best = active;
    let bestD = Infinity;
    for (const i of inBand) {
      const r = chapters[i].getBoundingClientRect();
      const d = Math.abs(r.top + r.height / 2 - mid);
      if (d < bestD) [best, bestD] = [i, d];
    }
    setActive(best);
  };
  const bandObserver =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              const i = chapters.indexOf(e.target);
              if (e.isIntersecting) inBand.add(i);
              else inBand.delete(i);
            }
            pick();
          },
          { rootMargin: '-42% 0px -42% 0px' },
        )
      : null;
  chapters.forEach((c, i) => {
    bandObserver?.observe(c);
    c.addEventListener('focusin', () => wide && setActive(i));
  });
  watchVisible(wrap, (v) => {
    stageVisible = v;
    refreshPlayers();
  }, { threshold: 0.05, rootMargin: '0px' });

  // ----- the controls of the stage head (built here: without a script there is nothing to operate)
  const head = document.createElement('div');
  head.className = 'stage-head';
  const nav = document.createElement('nav');
  nav.className = 'stage-nav';
  nav.setAttribute('aria-label', 'Jump to a feature');
  chapters.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', c.dataset.name);
    b.title = c.dataset.name;
    b.innerHTML = ICON.replace('__', c.dataset.icon);
    b.addEventListener('click', () => setActive(i, { scroll: true }));
    nav.append(b);
    buttons.push(b);
  });
  nav.addEventListener('keydown', (event) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!d) return;
    event.preventDefault();
    buttons[(buttons.indexOf(document.activeElement) + d + buttons.length) % buttons.length]?.focus();
  });
  head.append(nav);
  if (motion) head.append(makePause('Pause the animation'));
  stage.prepend(head);

  // ----- move the illustrations between the chapters and the stage
  const mq = matchMedia(WIDE);
  const apply = () => {
    wide = mq.matches;
    wrap.classList.toggle('stage-on', wide);
    if (wide) {
      for (const f of figs) slides.append(f);
    } else {
      figs.forEach((f, i) => chapters[i].append(f));
      figs.forEach((f) => f.classList.remove('is-active'));
    }
    if (wide) figs.forEach((f, j) => f.classList.toggle('is-active', j === active));
    refreshPlayers();
  };
  mq.addEventListener?.('change', apply);
  chapters.forEach((c, j) => c.classList.toggle('on', j === 0));
  buttons[0]?.setAttribute('aria-current', 'true');
  buttons.slice(1).forEach((b) => b.setAttribute('aria-current', 'false'));
  apply();
}
