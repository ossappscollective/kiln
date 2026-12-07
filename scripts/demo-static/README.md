# Hosted demo: recorder and tools

The website serves the real web app at `<site>/demo/` with no server: the app replays a recording of the demo (docs/demo.md, "Hosted demo"). This folder is the recorder and the small tools around it. It is not part of the pnpm workspace; Playwright comes from `scripts/screenshots/node_modules`.

| File                        | What it is                                                                                                                                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `record.mjs`                | Boots the demo on a free port with a temporary folder, drives the web app in Chromium across every screen, writes `fixture/demo-fixture.json`.                                                                                         |
| `lib.mjs`                   | The pure parts: request keys, the sanitiser, the fixture builder, the leak check, the list of addresses to visit. Tested by `lib.test.mjs`.                                                                                            |
| `assemble.mjs`              | `--check-normal <dir>` (the normal web build holds no replay code), `--check-demo <dir>` (the demo build is complete and relative), and `<site dist> <demo dist>` (copy the demo to `site/dist/demo/`). Tested by `assemble.test.mjs`. |
| `serve.mjs`                 | A tiny static server that serves a folder under a prefix, to try the demo as Pages serves it.                                                                                                                                          |
| `fixture/demo-fixture.json` | The recording. Committed.                                                                                                                                                                                                              |

The replay layer itself lives in `apps/web/src/static-demo/` (key, fixture lookup, fake `fetch`, clock, pictures) and is imported by `apps/web/src/main.ts` only in the static-demo build.

## Record

```sh
cd scripts/screenshots && npm install && npx playwright install chromium    # once (or KILN_SCREENSHOT_CHROMIUM=/path/to/Chromium)
pnpm demo:static:record                                                     # about 15 to 25 minutes on a busy machine
```

`pnpm demo:static:record` builds the web app (the server serves `apps/web/dist`), then runs `node scripts/demo-static/record.mjs`. Options: `--out <file>`, `--base <url>` (record from a demo that already runs instead of booting one; it must say `demo:true` on `/demo/status`), `--only <text>` (only addresses containing the text, for trying a part), `--concurrency <n>`, `--max-pages <n>`, `--headed`, `--keep` (keep the temporary folder), `--verbose`, `--list`.

What it does:

1. Starts `apps/server/src/demo/main.ts` on a free port, `KILN_DEMO_DIR` in a new temporary folder, with an environment that has only `PATH` and the `KILN_DEMO*` variables. It reads no `.env`, no real data folder and passes on none of your tokens.
2. Signs in as the demo owner (`/demo/login`) and plans every address of the app (`planRoutes` in `lib.mjs`): the workspace pages and settings sections, and for every app record and each platform scope its overview, pending, store listing (text, graphics), releases and each step of Prepare release, products, reviews, Insights views and the nine keyword views, Lifecycle (every range and window, stacked, index scale), builds, tests, workflows and the settings sections.
3. Opens each address in a fresh page, then reads the screen like a person: every tab and toggle, every row that opens, every choice of a list, the top bar menus, the pending drawer, the Lifecycle event drawer, watches and sources. The links, locales and releases it finds are added to the list (up to `--max-pages`).
4. Keeps every `GET` answer of `/api/...` and `/demo/status`: method, normalised URL key (path and query sorted), status, content type, body. The first answer to a key wins; identical bodies are stored once. Pictures are kept as base64.
5. Refuses every write during the walk (`POST`, `PUT`, `PATCH`, `DELETE` answer 403 inside the browser and are listed at the end), so the recording cannot change the demo.
6. Sanitises (`lib.mjs`): members named like a session or a secret (`csrf`, `session*`, `challenge`, `password`, `grant`, `secret`, ...) and strings that look like a credential become `[removed from the recording]`; the temporary folder, the repository path and the home folder become `/demo`. Then it checks the whole recording and **writes nothing** if the text `.kiln-demo` or a credential pattern is still in it.
7. Writes the compact JSON fixture and prints the number of pages, answers, distinct bodies and its size, raw and gzip.

A page that cannot be read (a timeout) is listed and gives exit code 1 but does not stop the run. Run it again, or look at the page in the demo by hand.

## Build and try

```sh
pnpm demo:static:build      # vite build --mode static-demo -> apps/web/dist-static-demo (git-ignored), then --check-demo
pnpm demo:static:serve      # http://127.0.0.1:8090/kiln/demo/  (a sub-path, like GitHub Pages)
node scripts/demo-static/assemble.mjs --check-normal apps/web/dist   # after pnpm build: no replay code in the normal bundle
```

To try the whole site with the demo: `pnpm site:build && node scripts/demo-static/assemble.mjs site/dist apps/web/dist-static-demo && node scripts/demo-static/serve.mjs site/dist --prefix /kiln/ --port 8091`, then open `http://127.0.0.1:8091/kiln/`.

## Tests

```sh
node --test "scripts/demo-static/*.test.mjs"                                                        # recorder parts, assembler, server
cd apps/web && node --import ./src/lib/i18n/test-setup.ts --test "src/static-demo/*.test.ts"       # replay layer
```

Both also run in `pnpm test:scripts` and `pnpm test`, and in `.github/workflows/pages.yml` before the deploy.

## What a person should know

- The replay answers an address that was recorded with another query by the recorded query that shares the most parameters; an endpoint nobody recorded for one app but recorded for another gets an empty list of the same shape; anything else is `404 {"error":"not_in_static_demo"}`. All three are `GET` only.
- The replay shifts the clock: `new Date()` starts at the moment of the recording, so relative dates and chart ranges match the data whenever the demo is opened.
- A screen that needs a write (publish, stage, save) shows the refusal (error code `demo.readOnly`, text in `apps/web/locales/errors`).
