// Loaded on the home page.
import { initDownload } from './download.js';
import { initReveal } from './reveal.js';
import { initShowcase } from './showcase.js';

initReveal();
initShowcase();
initDownload();
document.documentElement.classList.add('ready');
