# Demo mode

Try the whole product in a browser without any real account. Everything the stores, GitHub, translation, AI and analytics would answer is simulated; nothing leaves your machine.

    pnpm demo          # builds the web app, seeds "Demo Studio", serves http://localhost:8788
    pnpm demo:reset    # wipes the demo data and seeds again

Open http://localhost:8788/demo/login. It signs you in as the demo owner. Other users: `/demo/login?as=admin|member|viewer`.

Want to look first, with nothing installed? [The hosted demo](https://ossappscollective.github.io/kiln/demo/) is the same web app in your browser, on a recording of this demo ([Hosted demo](#hosted-demo)). It is recorded and read-only: every screen opens, nothing you do is saved.

## Hosted demo

The project website has the real web app at `<site>/demo/` (<https://ossappscollective.github.io/kiln/demo/>), with no server behind it: GitHub Pages serves static files only. It is a **recorded demo**.

How it works: a recorder walks the live demo above in headless Chromium and keeps every `GET` answer of the API in one JSON file (the recording, `scripts/demo-static/fixture/demo-fixture.json`, committed). A separate build of the web app (`vite build --mode static-demo`) loads that file at start and replaces `fetch` with a small fake API that answers from it. The normal build contains none of this code: the flag is a build-time constant, and `scripts/demo-static/assemble.mjs --check-normal` proves it.

**What works.** Every screen the recorder reached: all apps, each app and platform (overview, releases and the Prepare release steps, store listing per language, graphics, pending changes and the pending drawer, products, reviews, Insights with its views, ASO keywords, the Lifecycle chart with its ranges, windows, event drawer, watches and custom sources such as the Followers line, test builds, builds and workflows, app settings), the inbox, alerts, settings, credentials, members, API tokens, webhooks and the audit log. The four languages, light and dark, and phone widths work like the real app. The data is the demo's: made up, with the dates shifted so "3 days ago" and the last 90 days of a chart look as they did on the day of the recording.

**What does not.** Changes are not saved: every write (a button that stages, publishes, saves, syncs, signs out) is answered with "This is a recorded demo: you can look at every screen, but nothing you do is saved" and the screen stays as it was. A filter or date range nobody recorded shows the closest recorded one, or an empty list; an address that was never recorded answers "not in the recorded demo". Downloads, the passkey step-up and anything that needs a person to be signed in as another user are not there. To change things, use `pnpm demo`.

**Record it again** (after the UI or the seed data changed; needs `pnpm install`, a one-time `cd scripts/screenshots && npm install && npx playwright install chromium`, or `KILN_SCREENSHOT_CHROMIUM=/path/to/Chromium`):

    pnpm demo:static:record       # builds the web app, boots the demo on a free port in a temporary folder, records, writes the fixture
    pnpm demo:static:build        # builds apps/web/dist-static-demo from the committed recording and checks it
    pnpm demo:static:serve        # serves it under /kiln/demo/ like GitHub Pages does: http://127.0.0.1:8090/kiln/demo/

The recorder never touches your data: the server gets its own temporary demo folder, a free port and a small environment (no `.env`, no token, no database), and every write the pages try during the walk is refused. It removes session state and absolute folders and fails, writing nothing, if the recording holds `.kiln-demo` or anything that looks like a credential. Commit the new fixture (check `git diff --stat`: it is one file, about 11 MB, 1 MB gzipped, which is what Pages serves). Details: [scripts/demo-static/README.md](../scripts/demo-static/README.md); how the site is built and deployed: [website.md](website.md#the-hosted-demo).

## What is simulated

App Store Connect, Google Play, GitHub (repository, workflows, runs), translation, AI (a deterministic built-in provider), analytics and the ASO sources. The data is seeded through the normal API on a virtual clock, so histories (60 days of ranks, 90 days of analytics, audit events) look real. All gated writes are on.

Test builds work end to end: TestFlight public links (Demo Notes iOS: on, 100 testers; Demo Weather iOS: off; Demo Focus: none), tiny workflow artifacts (`.ipa`, `.apk`, `.aab`, `.dmg`, a few hundred bytes, created by finished build runs), downloads (on; `KILN_BUILDS_DOWNLOAD_ENABLED=false` switches them off), and Share to device (Google Play internal app sharing with a made-up link; the passkey step-up is approved automatically).

## What is real

The server, the API, the database schema (migrations), permissions, previews, confirmation hashes and audit log. Only the outside world is replaced.

## Moving the story forward

- `POST /demo/advance {"hours": 30, "outcome": "approve" | "reject" | "none"}`: time passes, reviews finish, phased releases start. The alert evaluator then runs once, so conditions the time brought (a sync that keeps failing, a stalled release) appear in the inbox; the answer has an `alerts` summary. The inbox already holds a few alerts (some read, some not) and the delivery log has their inbox entries; email is off in the demo, and "a competitor changed its listing" is turned off so the seeded ASO history does not flood it ([alerts](alerts.md)).
- `POST /demo/fail {"connector": "appstoreconnect", "kind": "rate_limit", "count": 1}`: make the next calls fail. Connectors: appstoreconnect, googleplay, stores, github, translation, ai, analytics, aso. Kinds: rate_limit, auth, forbidden, server, unknown, unknown_applied. `DELETE /demo/fail` clears them.
- `GET /demo/status`, `POST /demo/reset`. The web app reads `GET /demo/status` once at start: when it answers `demo: true` the shell shows a slim, permanent "Demo workspace" bar (any other server has no such route, so no bar).

The Android demo apps also have a release in the internal track ("Promote to production"), and "Check with Google Play" answers without Google: a release to everybody (100%) while another release rolls out gets one clearly labelled example error, anything else finds no errors.

A walk through: fix the alpha screenshot on Demo Notes (iOS), push the draft, submit, advance 30 hours with approve, release, advance 2 hours, pause the rollout.

## Safety

Off unless `KILN_DEMO=true`. It listens on 127.0.0.1 only, uses its own folder (`apps/server/.kiln-demo`, `KILN_DEMO_DIR`), its own SQLite file and a built-in master key. It never reads `.env`, the real master key or `.kiln-data`. It refuses to start when `DATABASE_URL` is Postgres, `NODE_ENV=production`, `KILN_MASTER_KEY` or `KILN_MODE=single_user` is set (override the look-alike cases with `KILN_DEMO_FORCE=true`; a folder that is not a demo folder is never accepted). `/demo/*` routes exist only in demo mode. Port: `KILN_DEMO_PORT` (default 8788).


Demo Focus has an iOS record where nothing is in flight: 1.6.2 is on the store, a newer TestFlight build (1.7.0, build 906) is proposed as "Create release 1.7.0", and two builds numbered `115.1` from months ago are hidden on Test builds by default ("older than the latest release"; docs/adr/0080-stale-builds.md). The store also still lists an old `115.1` version (replaced, April): it does not stop the create-version form from offering 1.7.0, because the bar is the live 1.6.2 (docs/adr/0081-version-bar.md).
