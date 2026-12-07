import { mount } from 'svelte';
import './app.css';
import './styles/accents.css';
import './styles/tint.css';
import App from './App.svelte';
import { initI18n } from './lib/i18n/i18n.svelte.ts';

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

// Mount only once the person's language is loaded (English is bundled), so the first paint is never a row of keys.
// `initI18n` never rejects: a language that cannot be fetched leaves the app in English.
const start = () => void initI18n().then(() => mount(App, { target }));

// The hosted demo (`vite build --mode static-demo`, docs/demo.md): a fake API answers from a recording before anything asks the server.
// The flag is a build-time constant, so the normal build drops this branch and its module altogether.
if (__KILN_STATIC_DEMO__)
  void import('./static-demo/install.ts').then((m) => m.installStaticDemo()).then(start);
else start();
