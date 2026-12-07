// A soft light that follows the pointer over the small feature tiles (a fine pointer only; it is decoration).
export function initBento() {
  const list = document.querySelector('[data-bento]');
  if (!list || typeof matchMedia !== 'function' || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let frame = 0;
  list.addEventListener('pointermove', (event) => {
    const tile = event.target instanceof Element ? event.target.closest('li') : null;
    if (!tile || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const r = tile.getBoundingClientRect();
      tile.style.setProperty('--mx', `${event.clientX - r.left}px`);
      tile.style.setProperty('--my', `${event.clientY - r.top}px`);
    });
  });
}
