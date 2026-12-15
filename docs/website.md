# The project website

The site at <https://ossappscollective.github.io/kiln/> is built from the `site/` folder and the Markdown in this repository. It has no dependencies: hand-written HTML and CSS, a few small JavaScript modules and one Node build script. Nothing is installed to build it, and the page makes no third-party requests. The single optional exception is a request to GitHub's public releases API when a visitor scrolls to the download section.

## Layout

| Path                                 | What it is                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `site/build.mjs`                     | The generator: `node site/build.mjs` writes `site/dist` (git-ignored).                                                             |
| `site/lib/`                          | The Markdown renderer, link rewriting, search index, page templates and `config.mjs` (site settings and the list of docs pages).   |
| `site/pages/home.html`               | The body of the home page. `{{name}}` placeholders are filled by the build, and an unknown name fails the build.                   |
| `site/content/`                      | Docs pages written for the site (getting started, self-hosting, configuration, FAQ, API overview).                                 |
| `site/static/`                       | Copied to `dist` as is: `css/`, `js/` and `assets/` (logo, favicon, social image, and `assets/shots/`, the optimised screenshots). |
| `site/test/`                         | Tests, run with `node --test`.                                                                                                     |
| `site/tools/render-og.py`            | Renders `assets/og.png` (needs Python with Pillow and numpy).                                                                      |
| `site/tools/optimize-screenshots.py` | Writes `static/assets/shots/*.webp` and its `manifest.json` from the PNGs in `docs/assets/screenshots` (needs Pillow with WebP).   |

## Build and test

```sh
pnpm site:build     # node site/build.mjs, output in site/dist
pnpm site:test      # node --test "site/test/*.test.mjs"
```

To look at the result, serve `site/dist` with any static server, for example `python3 -m http.server -d site/dist 8000`, and open `http://localhost:8000/`. Pages use relative URLs, so they also work under a sub-path such as `/kiln/`.

The build reads `SITE_URL` (default `https://ossappscollective.github.io/kiln/`). It is used for the canonical links, the Open Graph tags, `sitemap.xml` and `robots.txt`, and for the absolute asset paths of `404.html` (a 404 page is served at any depth, so it cannot use relative URLs).

## Add a docs page

1. Write the Markdown file, either under `docs/` or, for a page that only makes sense on the site, under `site/content/`.
2. Add an entry to `docsGroups` in `site/lib/config.mjs`: `{ slug: 'my-page', source: 'docs/my-page.md', nav: 'Sidebar title' }`. The first `# Heading` becomes the page title, and the first paragraph becomes the description (set `description` to override it).
3. Run `pnpm site:build` and `pnpm site:test`.

How links are handled: a relative link to another Markdown file that is in the list becomes a link to that page on the site. Any other relative link (an ADR, a source file, a folder) becomes a link to that file on GitHub. Images in Markdown are shown as links, not embedded. Raw HTML in Markdown is shown as text. Only `http`, `https` and `mailto` addresses survive in links.

A page can be marked `optional: true`: it is skipped when the file does not exist (this is how `docs/releasing.md` is linked only once it exists).

## Look and feel

`site/static/css/tokens.css` is a copy of the colour, type and spacing tokens of the app (`apps/web/src/styles/theme.css`), light and dark. A test fails when a solid colour differs from the app's, and another checks WCAG contrast (4.5:1 for text, 3:1 for interface parts) for the pairs the site uses, in both themes. The theme toggle stores its choice in `localStorage` (and works when storage is blocked). Motion follows the rules under [The home page](#the-home-page).

## Publish with GitHub Pages

1. In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**.
2. Push to `main`. The workflow `.github/workflows/pages.yml` runs when `site/**`, `docs/**`, `apps/web/**`, `packages/core/**`, `scripts/demo-static/**` or the lockfile change (or by hand with **Run workflow**). It tests the site and the hosted demo, builds the demo from its committed recording, builds the site, copies the demo to `demo/` and deploys. It needs no server and no secret; `contents: read` for the build and `pages: write` plus `id-token: write` for the deploy job only.
3. The site appears at `https://<owner>.github.io/<repo>/`, and the demo at `https://<owner>.github.io/<repo>/demo/`.

### A custom domain

1. Under **Settings > Pages > Custom domain**, enter the domain and follow GitHub's DNS instructions (an `A`/`AAAA` record set or a `CNAME` for a subdomain), then enable **Enforce HTTPS**.
2. Nothing else is needed: the workflow passes the address that `actions/configure-pages` reports (your custom domain when one is set) to the build as `SITE_URL`, so canonical links, the sitemap and `404.html` follow it. For a local build, set `SITE_URL` yourself.
3. Because every URL on the pages is relative, nothing else changes. With a custom domain the site is served from the root instead of `/kiln/`.

## The hosted demo

`<site>/demo/` is the real web app answering from a recording (the user side is in [demo.md](demo.md#hosted-demo); the recorder is in [scripts/demo-static/README.md](../scripts/demo-static/README.md)). It is not part of the site generator: the site is plain HTML, the demo is the Svelte app.

How the Pages workflow puts them together, in order: install the web app's dependencies (`pnpm install --frozen-lockfile --filter "@kiln/web..."`), test the site (`node --test "site/test/*.test.mjs"`), test the demo (`scripts/demo-static/*.test.mjs` and `apps/web/src/static-demo/*.test.ts`), build the demo (`pnpm demo:static:build`: `vite build --mode static-demo`, output `apps/web/dist-static-demo`, with `base: './'` so it works under any sub-path, and the committed `scripts/demo-static/fixture/demo-fixture.json` copied beside the page), check that a normal `pnpm --filter @kiln/web build` holds no replay code (`assemble.mjs --check-normal`), build the site into `site/dist` as before, and copy the demo to `site/dist/demo/` (`assemble.mjs`, which refuses a demo build that is incomplete, absolute or foreign). No server runs in CI and nothing is recorded there: re-recording is a local step ([demo.md](demo.md#hosted-demo)) whose result is committed.

Rules the site keeps:

- A "Try the demo" button on the home page links to `{{root}}demo/` (the hosted demo); the guide `docs/demo/` still describes the local `pnpm demo`. The site tests (`site/test/home.test.mjs`) check this and that the page says the demo is recorded and read-only. A link to `demo/` is not looked up in the built files (the site build does not make it); every other internal link still is.
- Markdown in the repository names the hosted demo by its public address (`https://ossappscollective.github.io/kiln/demo/`), because a relative link would be broken on GitHub. The link resolver (`site/lib/links.mjs`) rewrites a link that starts with that address to a relative one, so it stays on the same origin on the site and under a custom domain.
- The demo is a same-origin sub-path: it makes no third-party request (the site tests' rule), loads its language files and recording from its own folder, and says `noindex`. It is left out of `sitemap.xml`.
- To look at the whole site with the demo locally: `pnpm demo:static:build && pnpm site:build && node scripts/demo-static/assemble.mjs site/dist apps/web/dist-static-demo && node scripts/demo-static/serve.mjs site/dist --prefix /kiln/ --port 8091`.

## What is not verified

The home page was looked at in headless Chromium (Playwright) at 1280, 820 and 390 px wide, in light and dark, with and without reduced motion, and its tabs, dialog and pause buttons were driven by script. Not checked: the hosted demo on a real Pages deployment (it was served from a sub-path with a local server and driven in headless Chromium), other browsers (Safari and Firefox in particular), a real pointer and real scrolling by hand (the stage follows the chapter near the middle of the window; it was checked by scrolling with a script, not by a person), a Lighthouse run, the Pages deployment itself, and the live GitHub releases lookup (its fallback is static links to the releases page).

## The home page

`site/pages/home.html` is plain HTML with `{{name}}` placeholders; `site/static/css/home.css` (hero, motion primitives, showcase, bento, closing band) and `site/static/css/stage.css` (the feature stage and its illustrations) style it, and `site/static/js/home.js` starts a few small modules: `hero.js`, `stage.js`, `showcase.js`, `bento.js`, `reveal.js` and the shared `motion.js`. Nothing is installed or bundled. The budget is under 60 KB gzipped for the page's HTML, CSS and scripts together (a test measures it, now about 48 KB), and no image is loaded eagerly.

### Motion rules

- Motion exists only when `<html>` has the class `anim`. The inline script in `<head>` (`site/lib/render.mjs`) adds it unless the visitor asks for `prefers-reduced-motion: reduce` or the address has `?static` (a way to see every finished state, handy for screenshots). It takes `anim` away again after 4 seconds if the page script has not added `ready`, so a script that fails never leaves content in a start state.
- Hidden or start states (`[data-reveal]:not(.in)`, `--step: 0`) are written only under `html.anim`. Without a script, or without motion, the page is a plain document and every illustration shows its finished state. A test enforces this.
- Only `transform`, `opacity`, `stroke-dashoffset` and `clip-path` are animated, plus colour changes. Loops start only while on screen (IntersectionObserver) and stop when the tab is hidden. Space is reserved (aspect ratios, grid cells, fixed caption rows), so nothing shifts.
- Every looping thing has a visible pause button (the hero, the stage, each illustration in the stacked layout, the screenshot tour). Under reduced motion there are no loops and no buttons.

### How an illustration works

An illustration (`.viz`) has one custom property, `--step`, that `motion.js` counts from 0 to `data-steps`, one step per `data-interval` ms, holding the last step for `data-hold` ms before it starts again. Each piece of the drawing is a `.vz` element with `style="--at:3"` (the step it appears at) and optionally `--until` (the step it goes away at). The CSS (top of `home.css`) turns that into `--in`, `--out` and `--p` between 0 and 1, and a helper class maps it: `fade` (opacity), `rise` and `slide` (opacity and a move), `pop` (opacity and scale), `sweepx` (a bar growing from the left), `draw` (an SVG path with `pathLength="1"` drawing itself), `type` (a clip-path reveal in steps), `reveal-x`. `--delay` and `--dur` stagger and slow a piece. Because the default is `--step: 99`, the finished state is what every piece looks like at the end; design it first, then choose the order.

### The feature stage

`#features` is a list of `article.chapter` elements, each holding its text (`.chapter-body`) and its `figure.viz[data-viz]`. On a window that is at least 64rem wide and 38rem tall (the same query is in `stage.css` and `stage.js`), `stage.js` moves the figures into the sticky `[data-stage-slides]` on the right and shows the one of the chapter nearest the middle of the window, crossfaded; the chapter gets the class `on`. Elsewhere, and without a script, each figure stays under its text and plays while it is on screen. The script also builds the row of jump buttons (`aria-current` marks the chapter in view) and the pause button.

To add a chapter: copy an `article.chapter` in `home.html`, give it a `data-name` and `data-icon` (a symbol of the sprite at the top of the file), a heading with an id and `aria-labelledby`, one or two honest sentences, a `.pills` item for anything that is off by default, and a `Read more` link to its design record or doc page. Build the figure from `.vz` pieces (a `role="img"` card with a long `aria-label`, drawn parts inside an `aria-hidden` body, a `viz-note` saying the data is made up), put its CSS in `stage.css`, and run `pnpm site:test`: the tests check the structure, that the linked files exist and that colour pairs reach WCAG contrast. Colours must be tokens; add any new text or graphic pair to the lists in `site/test/contrast.test.mjs`.

### The screenshot showcase

The section exists only when `site/static/assets/shots/manifest.json` exists at build time. `site/tools/optimize-screenshots.py` writes it: it picks eight shots from `docs/assets/screenshots` (the list `SHOTS` in the tool: all apps, prepare a release, store listing, pending changes, reviews, Lifecycle, outside events, custom sources), crops the tall full-page ones to a 16:10 window, scales to 1600 px wide and saves light and dark WebP (about 1.2 MB for all sixteen, none over 100 KB). Run it after `pnpm screenshots` and commit the result:

```sh
python3 site/tools/optimize-screenshots.py
```

The build copies only the files the manifest names into `dist/assets/shots/`, and writes one frame with a tab strip, a `<picture>` per shot (dark and light, lazy, with `width` and `height`) and a native `<dialog>` to enlarge one (`site/static/js/showcase.js`). Only the shown shot and the next one are laid out, so lazy loading fetches nothing else. A tour goes through the tabs while the frame is on screen; it stops when a visitor picks a tab, can be paused, and does not exist under reduced motion. An entry whose file is missing or whose name is not a plain `.webp` name is skipped with a warning; a manifest that is not valid JSON fails the build. Without a manifest the section and its links are absent. `site/lib/screenshots.mjs` holds the code and `site/test/screenshots.test.mjs` tests it, including the committed set (size, width, both themes).
