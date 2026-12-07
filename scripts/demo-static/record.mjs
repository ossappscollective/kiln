#!/usr/bin/env node
// Records the demo for the hosted version of the website (docs/demo.md, "Hosted demo"; scripts/demo-static/README.md).
//
// It boots the real demo server on a free port with a temporary demo folder, signs in as the demo owner, drives the real web app in headless
// Chromium across every screen (a planned list of addresses, then the links, tabs and rows each page offers) and keeps every GET answer of the
// API. The result is one JSON file the static build of the web app replays. It never reads `.env` or the real data folder: the server gets a
// small environment of its own, and every write the pages try is refused here, so the recording is a read-only walk.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  FixtureBuilder,
  findLeaks,
  isReadOnlyWrite,
  isRecordable,
  planRoutes,
  routeKey,
  sanitiseBody,
  serialise,
  skipRoute,
  summarise,
} from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
export const DEFAULT_OUT = join(here, 'fixture/demo-fixture.json');
const VIEWPORT = { width: 1440, height: 900 };

export const HELP = `Usage: node scripts/demo-static/record.mjs [options]

Boots the demo on a free port (own temporary folder), records every API answer the web app needs for every screen, and writes the fixture
the hosted demo replays. Needs a built web app (pnpm build) and Playwright (cd scripts/screenshots && npm install).

  --out <file>          fixture to write (default scripts/demo-static/fixture/demo-fixture.json)
  --base <url>          record from a demo server that is already running instead of booting one (it must answer GET /demo/status with demo:true)
  --concurrency <n>     pages open at once (default 4)
  --max-pages <n>       stop opening new pages after this many (default 900)
  --only <text>         only addresses that contain this text (for trying a part)
  --list                print the planned addresses and stop (needs a running demo, --base)
  --headed              show the browser
  --keep                keep the temporary demo folder (printed at the end)
  --verbose             one line per page
  -h, --help
`;

export function parseArgs(argv) {
  const o = {
    out: DEFAULT_OUT,
    base: null,
    concurrency: 4,
    maxPages: 900,
    only: null,
    list: false,
    headed: false,
    keep: false,
    verbose: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case '--out':
        o.out = resolve(process.cwd(), next());
        break;
      case '--base':
        o.base = next().replace(/\/+$/, '');
        break;
      case '--concurrency':
        o.concurrency = Math.max(1, Math.min(8, Number(next()) || 4));
        break;
      case '--max-pages':
        o.maxPages = Math.max(1, Number(next()) || 900);
        break;
      case '--only':
        o.only = next();
        break;
      case '--list':
        o.list = true;
        break;
      case '--headed':
        o.headed = true;
        break;
      case '--keep':
        o.keep = true;
        break;
      case '--verbose':
        o.verbose = true;
        break;
      case '-h':
      case '--help':
        o.help = true;
        break;
      default:
        throw new Error(`Unknown option ${a}. Try --help.`);
    }
  }
  return o;
}

/** The environment the demo server gets: nothing of this shell (no token, no database, no key), only what it needs to run. */
export function serverEnv({ dir, port, parent = process.env }) {
  const env = { KILN_DEMO: 'true', KILN_DEMO_DIR: dir, KILN_DEMO_PORT: String(port) };
  for (const name of ['PATH', 'TMPDIR', 'LANG', 'LC_ALL'])
    if (parent[name]) env[name] = parent[name];
  return env;
}

const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function demoStatus(base) {
  const res = await fetch(`${base}/demo/status`, { signal: AbortSignal.timeout(5000) });
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.demo !== true)
    throw new Error(
      `${base} is not the Kiln demo (GET /demo/status did not say demo:true). This tool only records the demo.`,
    );
  return body;
}

async function bootServer(opts) {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-demo-record-'));
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'src/demo/main.ts'],
    {
      cwd: join(root, 'apps/server'),
      env: serverEnv({ dir: join(dir, 'data'), port }),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const base = `http://127.0.0.1:${port}`;
  const started = Date.now();
  let status = null;
  while (Date.now() - started < 180_000) {
    if (child.exitCode !== null)
      throw new Error(`The demo server stopped:\n${output.slice(-1500)}`);
    try {
      status = await demoStatus(base);
      break;
    } catch {
      await sleep(500);
    }
  }
  if (!status) {
    child.kill('SIGTERM');
    throw new Error(`The demo server did not come up in 3 minutes:\n${output.slice(-1500)}`);
  }
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      for (let i = 0; i < 50 && child.exitCode === null; i++) await sleep(100);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  };
  return { base, dir, status, stop };
}

async function loadPlaywright() {
  const tries = [
    () => import('playwright'),
    () =>
      import(
        pathToFileURL(
          createRequire(join(root, 'scripts/screenshots/package.json')).resolve('playwright'),
        ).href
      ),
  ];
  for (const t of tries) {
    try {
      const mod = await t();
      return mod.chromium ? mod : mod.default;
    } catch {
      /* next */
    }
  }
  throw new Error(
    'Playwright is not installed. Run: cd scripts/screenshots && npm install && npx playwright install chromium',
  );
}

const CSS_QUIET =
  '*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important;caret-color:transparent!important}';

/** Counts the requests a page has in flight, so a screen can be called quiet without waiting for the network to be idle (some screens poll). */
function watchTraffic(page) {
  const state = { open: 0 };
  page.on('request', () => state.open++);
  page.on('requestfinished', () => state.open--);
  page.on('requestfailed', () => state.open--);
  page.traffic = state;
}

/** Waits until nothing is in flight for a short while (at most `max` ms), then a short pause for the screen to draw. */
async function settle(page, ms = 150, max = 4000) {
  const started = Date.now();
  let quietSince = 0;
  while (Date.now() - started < max) {
    if ((page.traffic?.open ?? 0) <= 0) {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= 120) break;
    } else quietSince = 0;
    await page.waitForTimeout(40);
  }
  await page
    .waitForFunction(
      () => !document.querySelector('[role="status"][aria-label*="oading" i], [aria-busy="true"]'),
      null,
      { timeout: 2500 },
    )
    .catch(() => {});
  await page.waitForTimeout(ms);
}

/**
 * Clicks, inside the page, every visible element that matches `selector`, one after the other with a short pause (a click can draw
 * something new, so the list is read again each time, and an element is clicked once). Much faster than driving each click from here.
 * Returns how many were clicked.
 */
async function clickAll(page, selector, { max = 20, pause = 60 } = {}) {
  return page
    .evaluate(
      async ({ selector, max, pause }) => {
        const done = new WeakSet();
        const visible = (el) =>
          el.getClientRects().length > 0 &&
          getComputedStyle(el).visibility !== 'hidden' &&
          !el.disabled;
        let n = 0;
        for (let i = 0; i < max; i++) {
          const el = [...document.querySelectorAll(selector)].find(
            (e) => !done.has(e) && visible(e),
          );
          if (!el) break;
          done.add(el);
          el.click();
          n++;
          await new Promise((r) => setTimeout(r, pause));
        }
        return n;
      },
      { selector, max, pause },
    )
    .catch(() => 0);
}

/** Opens each header button (activity, account, workspaces) and the pending-changes drawer, then closes them. */
async function openShellMenus(page) {
  const n = await page
    .locator('header button:visible, [data-testid="pending-cart-button"]')
    .count();
  for (let i = 0; i < Math.min(n, 12); i++) {
    try {
      await page
        .locator('header button:visible, [data-testid="pending-cart-button"]')
        .nth(i)
        .click({ timeout: 1500, noWaitAfter: true });
    } catch {
      continue;
    }
    await settle(page, 150, 2500);
    await clickAll(
      page,
      'dialog[open] [aria-expanded="false"], [role="dialog"] [aria-expanded="false"]',
      { max: 8 },
    );
    await settle(page, 100, 2500);
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(80);
  }
}

/** Reads the screen the way a person would: switch every tab and toggle, open every row, try every list choice, open the dialogs. */
export async function explore(page, route) {
  await clickAll(page, '[role="tab"]', { max: 14, pause: 120 });
  await settle(page, 100, 3000);
  await clickAll(page, 'main [aria-pressed="false"]', { max: 20, pause: 100 });
  await settle(page, 100, 3000);
  await clickAll(page, 'main [aria-expanded="false"]', { max: 30, pause: 80 });
  await settle(page, 100, 3000);
  // Choices: a list of locales, ranges, sorts. Not on the settings pages (their selects change the language and the account).
  if (!/^#\/settings/.test(route) && !/\/settings\b/.test(route)) {
    const picked = await page
      .evaluate(async () => {
        let n = 0;
        for (const select of [...document.querySelectorAll('main select')].slice(0, 6)) {
          const start = select.value;
          for (const option of [...select.options].slice(0, 12)) {
            if (option.value === select.value) continue;
            select.value = option.value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
            n++;
            await new Promise((r) => setTimeout(r, 250));
          }
          select.value = start;
        }
        return n;
      })
      .catch(() => 0);
    if (picked > 0) await settle(page, 100, 3000);
  }
  // Lifecycle: the events on the chart open a drawer, the watches and custom sources open panels.
  if (/\/lifecycle\b/.test(route)) {
    for (const sel of [
      '[data-testid="lifecycle"] [role="group"] button',
      '[data-testid="lifecycle-chart"] button',
      '[data-testid="watch-strip"] button',
      '[data-testid="lifecycle-sources"] button',
      '[data-testid="suspects-list"] button',
    ]) {
      await clickAll(page, sel, { max: 10, pause: 250 });
      await clickAll(
        page,
        '[data-testid="lifecycle-drawer"] [aria-expanded="false"], dialog[open] [aria-expanded="false"]',
        { max: 6 },
      );
      await settle(page, 100, 2500);
      await page.keyboard.press('Escape').catch(() => {});
    }
  }
}

/** The hash links a page shows, as routes. */
async function linksOf(page) {
  const hrefs = await page
    .locator('a[href^="#/"]')
    .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  return [...new Set(hrefs.filter((h) => typeof h === 'string' && !skipRoute(h)))];
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  if (opts.help) {
    log(HELP);
    return 0;
  }
  if (!existsSync(join(root, 'apps/web/dist/index.html')) && !opts.base) {
    console.error('The web app is not built. Run: pnpm build');
    return 2;
  }
  let server = null;
  let browser = null;
  try {
    let base = opts.base;
    let status;
    if (base) status = await demoStatus(base);
    else {
      log('Starting the demo server (own temporary folder, free port) ...');
      server = await bootServer(opts);
      ({ base, status } = server);
      log(`Demo ready at ${base}`);
    }
    const workspaceId = status.workspace?.id;
    if (!workspaceId) throw new Error('/demo/status has no workspace.');
    const recordedAt = status.clock?.now ?? Date.now();

    const { chromium } = await loadPlaywright();
    const executablePath =
      process.env.KILN_SCREENSHOT_CHROMIUM ||
      (existsSync('/Applications/Chromium.app/Contents/MacOS/Chromium')
        ? '/Applications/Chromium.app/Contents/MacOS/Chromium'
        : undefined);
    browser = await chromium.launch({
      headless: !opts.headed,
      ...(executablePath ? { executablePath } : {}),
    });
    const context = await browser.newContext({
      viewport: VIEWPORT,
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });
    await context.addInitScript(
      ({ css }) => {
        try {
          localStorage.setItem('kiln.theme', 'light');
          localStorage.setItem('kiln.locale', 'en');
        } catch {}
        const add = () => {
          const el = document.createElement('style');
          el.textContent = css;
          (document.head ?? document.documentElement).appendChild(el);
        };
        if (document.head) add();
        else document.addEventListener('DOMContentLoaded', add, { once: true });
      },
      { css: CSS_QUIET },
    );

    const login = await context.request.get(`${base}/demo/login?json`);
    if (!login.ok()) throw new Error(`GET /demo/login answered ${login.status()}`);

    const ctx = { dirs: [server?.dir, root, process.env.HOME].filter(Boolean) };
    const fixture = new FixtureBuilder({ workspaceId, recordedAt });
    const blocked = new Map();
    const inflight = new Set();

    // Reads only. Anything else the pages try is refused here and counted, so the walk cannot change the demo.
    await context.route('**/api/**', (route) => {
      const m = route.request().method();
      if (m === 'GET' || m === 'HEAD' || isReadOnlyWrite(m, route.request().url()))
        return route.continue();
      const key = `${m} ${new URL(route.request().url()).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`;
      blocked.set(key, (blocked.get(key) ?? 0) + 1);
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'recorder_read_only' }),
      });
    });
    context.on('response', (res) => {
      const req = res.request();
      if (
        (req.method() !== 'GET' && !isReadOnlyWrite(req.method(), req.url())) ||
        !isRecordable(req.url())
      )
        return;
      const job = (async () => {
        let buf;
        try {
          buf = await res.body();
        } catch {
          return; // a redirect, or a page that closed
        }
        const type = res.headers()['content-type'] ?? '';
        fixture.add(req.method(), req.url(), res.status(), type, sanitiseBody(buf, type, ctx));
      })().finally(() => inflight.delete(job));
      inflight.add(job);
    });

    // The planned list needs the apps of the workspace: read them through the signed-in context.
    const appsRes = await context.request.get(
      `${base}/api/workspaces/${encodeURIComponent(workspaceId)}/apps`,
    );
    if (!appsRes.ok()) throw new Error(`GET apps answered ${appsRes.status()}`);
    const apps = (await appsRes.json()).apps ?? [];
    let queue = planRoutes(apps);
    if (opts.only) queue = queue.filter((r) => r.includes(opts.only));
    if (opts.list) {
      log(queue.join('\n'));
      log(`\n${queue.length} addresses`);
      return 0;
    }
    log(
      `${apps.length} app records, ${queue.length} planned addresses, ${opts.concurrency} pages at once.`,
    );

    const seen = new Set(queue.map(routeKey));
    const opened = [];
    const failures = [];
    let shellDone = false;
    const worker = async (id) => {
      const page = await context.newPage();
      watchTraffic(page);
      page.on('pageerror', (e) => opts.verbose && log(`  pageerror ${e.message.split('\n')[0]}`));
      while (queue.length > 0 && opened.length < opts.maxPages) {
        const route = queue.shift();
        opened.push(route);
        const t0 = Date.now();
        let tLoad = 0;
        try {
          await page.goto('about:blank');
          await page.goto(`${base}/${route}`, { waitUntil: 'load', timeout: 30_000 });
          await page
            .waitForSelector('main, [data-testid="app-shell"], .shell', { timeout: 15_000 })
            .catch(() => {});
          await settle(page, 300, 8000);
          tLoad = Date.now() - t0;
          if (!shellDone) {
            shellDone = true;
            await openShellMenus(page);
          }
          await explore(page, route);
          for (const link of await linksOf(page)) {
            const k = routeKey(link);
            if (!seen.has(k) && (!opts.only || link.includes(opts.only))) {
              seen.add(k);
              queue.push(link);
            }
          }
          if (opts.verbose)
            log(
              `  [${id}] ${route}  (${Object.keys(fixture.entries).length} entries, ${queue.length} queued, load ${tLoad} ms, total ${Date.now() - t0} ms)`,
            );
        } catch (e) {
          failures.push({ route, error: String(e.message).split('\n')[0] });
          log(`  FAILED ${route}: ${String(e.message).split('\n')[0]}`);
        }
        if (opened.length % 25 === 0)
          log(
            `  ${opened.length} pages, ${Object.keys(fixture.entries).length} answers, ${queue.length} queued`,
          );
      }
      await page.close().catch(() => {});
    };
    await Promise.all(Array.from({ length: opts.concurrency }, (_, i) => worker(i)));
    await Promise.all([...inflight]);

    // Things the app asks at start that a first load shows (status, me, workspaces): a final plain load of the root makes sure they are in.
    const final = await context.newPage();
    watchTraffic(final);
    await final.goto(`${base}/#/portfolio`, { waitUntil: 'load' });
    await settle(final, 500, 8000);
    await final.close();
    await Promise.all([...inflight]);
    // The demo status is read by the shell on every start.
    const st = await context.request.get(`${base}/demo/status`);
    const stBuf = await st.body();
    fixture.add(
      'GET',
      '/demo/status',
      st.status(),
      st.headers()['content-type'] ?? 'application/json',
      sanitiseBody(stBuf, 'application/json', ctx),
    );

    const data = fixture.toJSON();
    const leaks = findLeaks(data);
    if (leaks.length > 0) {
      for (const l of leaks.slice(0, 20)) console.error(`LEAK ${l.where}: ${l.what}`);
      throw new Error(
        `The recording holds ${leaks.length} forbidden string(s); nothing was written.`,
      );
    }
    mkdirSync(dirname(opts.out), { recursive: true });
    const text = serialise(data);
    writeFileSync(opts.out, text);
    const s = summarise(data);
    log(`\nWrote ${opts.out}`);
    log(
      `  ${opened.length} pages opened (${failures.length} failed), ${s.entries} answers, ${s.bodies} distinct bodies`,
    );
    log(
      `  ${(s.bytes / 1024).toFixed(0)} KB raw, ${(gzipSync(text).length / 1024).toFixed(0)} KB gzip`,
    );
    if (blocked.size > 0) {
      log('\nWrites the pages tried (refused here, not recorded):');
      for (const [k, n] of [...blocked].sort()) log(`  ${n}x ${k}`);
    }
    if (fixture.skipped.length > 0) log(`${fixture.skipped.length} non-GET answers skipped.`);
    return failures.length > 0 ? 1 : 0;
  } catch (e) {
    console.error(e.message);
    return 2;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) {
      await server.stop();
      if (opts.keep) log(`Kept the demo folder: ${server.dir}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
