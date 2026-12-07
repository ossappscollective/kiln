// Screenshot showcase: one browser-like frame with a tab strip, the shots crossfade, and a click enlarges one in a native
// <dialog>. The pictures follow the site's theme toggle (a <picture> alone follows only the system setting). A tour
// goes through the tabs by itself while the frame is on screen; it has a pause button, stops for good when a visitor picks
// a tab, and does not exist under reduced motion. Without this script the shots are a plain list.
import { animOn, pauseButton, watchVisible } from './motion.js';

function siteTheme() {
  const set = document.documentElement.getAttribute('data-theme');
  if (set === 'dark' || set === 'light') return set;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function syncPictures(root) {
  const dark = siteTheme() === 'dark';
  for (const pic of root.querySelectorAll('picture')) {
    const source = pic.querySelector('source[data-theme-source]');
    const img = pic.querySelector('img');
    if (!source || !img) continue;
    // 'all' always matches, 'not all' never: the toggle decides, whatever the system says.
    source.media = dark ? 'all' : 'not all';
    const next = dark ? img.dataset.dark : img.dataset.light;
    if (img.getAttribute('src') !== next) img.src = next;
  }
}

function initDialog(section) {
  const dialog = section.querySelector('dialog');
  if (!dialog || typeof dialog.showModal !== 'function') return; // without it the links open the image itself
  const title = dialog.querySelector('#shots-dialog-title');
  const big = dialog.querySelector('[data-shot-big]');
  for (const link of section.querySelectorAll('a[data-shot]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const pic = link.querySelector('picture').cloneNode(true);
      pic.querySelector('img').removeAttribute('loading');
      big.replaceChildren(pic);
      title.textContent = link.closest('[data-shot-slide]').dataset.title ?? '';
      syncPictures(dialog);
      dialog.showModal();
    });
  }
  // A click on the backdrop (outside the dialog's box) closes it.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => big.replaceChildren());
}

export function initShowcase() {
  const section = document.querySelector('[data-showcase]');
  if (!section) return;
  syncPictures(section);
  new MutationObserver(() => syncPictures(section)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => syncPictures(section));
  initDialog(section);

  const slides = [...section.querySelectorAll('[data-shot-slide]')];
  const tabs = section.querySelector('[data-shot-tabs]');
  if (slides.length < 2 || !tabs) return;

  // Tabs and panels (built here: without a script the list of shots is all there is).
  section.classList.add('is-tabs');
  section.querySelector('.shots').setAttribute('role', 'presentation');
  const buttons = slides.map((slide, i) => {
    slide.id = `shot-${i}`;
    slide.setAttribute('role', 'tabpanel');
    slide.setAttribute('aria-labelledby', `shot-tab-${i}`);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab';
    b.id = `shot-tab-${i}`;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', slide.id);
    b.textContent = slide.dataset.title;
    b.addEventListener('click', () => {
      stopTour();
      select(i);
    });
    tabs.append(b);
    return b;
  });
  tabs.hidden = false;
  tabs.addEventListener('keydown', (event) => {
    const keys = { ArrowRight: 1, ArrowLeft: -1, Home: 'first', End: 'last' };
    if (!(event.key in keys)) return;
    event.preventDefault();
    const k = keys[event.key];
    const to = k === 'first' ? 0 : k === 'last' ? slides.length - 1 : (current + k + slides.length) % slides.length;
    stopTour();
    select(to, { focus: true });
  });

  let current = -1;
  let leaving = null;
  const select = (i, { focus = false } = {}) => {
    if (i === current) return;
    const prev = slides[current];
    if (prev) {
      prev.classList.remove('on');
      prev.classList.add('leaving');
      leaving = prev;
      setTimeout(() => {
        if (leaving === prev) prev.classList.remove('leaving');
      }, 480);
    }
    current = i;
    slides.forEach((s, j) => {
      s.classList.remove('arming');
      if (j !== i && s !== prev) s.classList.remove('on', 'leaving');
    });
    const slide = slides[i];
    slide.classList.remove('leaving');
    slide.classList.add('arming');
    requestAnimationFrame(() => requestAnimationFrame(() => slide.classList.add('on')));
    // the next shot is fetched in the background, so the next click or step is instant
    slides[(i + 1) % slides.length].classList.add('arming');
    buttons.forEach((b, j) => {
      b.setAttribute('aria-selected', String(j === i));
      b.tabIndex = j === i ? 0 : -1;
    });
    if (focus) buttons[i].focus();
    // keep the active tab in view in the strip without moving the page
    const tab = buttons[i];
    if (tabs.scrollWidth > tabs.clientWidth) tabs.scrollTo({ left: tab.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2, behavior: animOn() ? 'smooth' : 'auto' });
  };

  // The tour.
  const frame = section.querySelector('.frame');
  const button = section.querySelector('[data-shot-pause]');
  const state = { tour: animOn(), visible: false, paused: false, hold: false };
  const paint = () => section.classList.toggle('is-touring', state.tour && state.visible && !state.paused && !state.hold);
  function stopTour() {
    state.tour = false;
    section.classList.remove('has-tour', 'is-touring');
    if (button) button.hidden = true;
  }
  select(0);
  if (!state.tour) return;
  section.classList.add('has-tour');
  if (button) {
    button.hidden = false;
    pauseButton(button, { pause: 'Pause the tour', play: 'Play the tour', onChange: (p) => ((state.paused = p), paint()) });
  }
  // The progress bar of the selected tab runs only while touring; when it ends, the next shot is shown.
  tabs.addEventListener('animationend', (event) => {
    if (event.animationName !== 'tab-fill' || !state.tour) return;
    select((current + 1) % slides.length);
  });
  frame.addEventListener('pointerenter', () => ((state.hold = true), paint()));
  frame.addEventListener('pointerleave', () => ((state.hold = false), paint()));
  frame.addEventListener('focusin', () => ((state.hold = true), paint()));
  frame.addEventListener('focusout', () => ((state.hold = false), paint()));
  watchVisible(frame, (v) => ((state.visible = v), paint()), { threshold: 0.35 });
}
