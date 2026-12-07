import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';

/** The recording of the hosted demo (`pnpm demo:static:record`): committed, copied beside the page of the static-demo build only. */
const FIXTURE = fileURLToPath(
  new URL('../../scripts/demo-static/fixture/demo-fixture.json', import.meta.url),
);

function demoFixture(): Plugin {
  return {
    name: 'kiln-static-demo-fixture',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'demo-fixture.json',
        source: readFileSync(FIXTURE),
      });
    },
    // A page that says what it is, and that search engines leave alone (it is a recording, not a product page).
    transformIndexHtml: (html) =>
      html
        .replace('<title>Kiln</title>', '<title>Kiln demo (recorded)</title>')
        .replace('</head>', '    <meta name="robots" content="noindex" />\n  </head>'),
  };
}

export default defineConfig(({ mode }) => {
  // `vite build --mode static-demo`: the app that answers from a recording, for GitHub Pages under a sub-path (docs/demo.md).
  const staticDemo = mode === 'static-demo';
  return {
    // Relative, so the files resolve under any sub-path (`/kiln/demo/`). The app's router is hash-based and nothing is absolute.
    ...(staticDemo ? { base: './' } : {}),
    define: { __KILN_STATIC_DEMO__: JSON.stringify(staticDemo) },
    plugins: [svelte(), ...(staticDemo ? [demoFixture()] : [])],
    ...(staticDemo ? { build: { outDir: 'dist-static-demo', emptyOutDir: true } } : {}),
    server: {
      port: 5173,
      // The API runs separately in development. Do not use the string shorthand here: it turns on
      // changeOrigin, which rewrites Host to :8787 while the browser's Origin stays :5173, and the
      // server's same-origin check then rejects every write as a cross-site request.
      proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: false } },
    },
  };
});
