// Loaded on the home page. Each part starts on its own, so one failing does not stop the others.
import { initBento } from './bento.js';
import { initDownload } from './download.js';
import { initHero } from './hero.js';
import { initReveal } from './reveal.js';
import { initShowcase } from './showcase.js';
import { initStage } from './stage.js';

for (const init of [initReveal, initHero, initStage, initShowcase, initBento, initDownload]) {
  try {
    init();
  } catch (error) {
    console.error(error);
  }
}
// The inline script in <head> takes the motion classes away if this class has not appeared after a few seconds.
document.documentElement.classList.add('ready');
