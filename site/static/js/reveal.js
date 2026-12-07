// Scroll reveal: an element with data-reveal fades in once when it comes into view. Children of [data-stagger] follow
// one after the other. The hidden state exists only under html.anim (see home.css), so without motion or without this
// script everything is simply there.
import { animOn } from './motion.js';

export function initReveal() {
  for (const group of document.querySelectorAll('[data-stagger]')) {
    [...group.children].forEach((child, i) => {
      child.setAttribute('data-reveal', '');
      child.style.setProperty('--i', String(i));
    });
  }
  const items = [...document.querySelectorAll('[data-reveal], [data-stagger]')];
  if (!animOn() || typeof IntersectionObserver !== 'function') {
    for (const el of items) el.classList.add('in');
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.06 },
  );
  for (const el of items) io.observe(el);
}
