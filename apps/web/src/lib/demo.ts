/**
 * The demo workspace (`pnpm demo`, docs/demo.md). The demo server answers `GET /demo/status` with `{ "demo": true, ... }`; any other
 * server has no such route (404, or the web app's own page). The shell shows a slim, permanent bar when the answer says demo.
 */

import { k } from './i18n/t.ts';

/** Whether an answer of `GET /demo/status` says this is the demo workspace. Anything else (HTML, an error body, nothing) is not demo. */
export function isDemoStatus(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && (value as Record<string, unknown>).demo === true
  );
}

/** The message key of the sentence of the bar (translate it with `t()` where it is drawn). */
export const DEMO_BANNER_KEY = k('shell:demo.banner');

/** True only in the hosted demo build (`vite build --mode static-demo`, docs/demo.md): the app answers from a recording. */
export const STATIC_DEMO: boolean =
  typeof __KILN_STATIC_DEMO__ !== 'undefined' && __KILN_STATIC_DEMO__ === true;

/** The message keys of the extra bar of the hosted demo. */
export const RECORDED_BANNER_KEY = k('shell:demo.recorded');
export const RECORDED_WEBSITE_KEY = k('shell:demo.recordedWebsite');
export const RECORDED_GITHUB_KEY = k('shell:demo.recordedGithub');

export const REPOSITORY_URL = 'https://github.com/ossappscollective/kiln';

/** The website the hosted demo lives under: `https://x.github.io/kiln/demo/` is `https://x.github.io/kiln/`. */
export function siteRootOf(href: string): string {
  const url = new URL(href);
  url.hash = '';
  url.search = '';
  url.pathname = url.pathname.replace(/\/demo(\/index\.html)?\/?$/, '/').replace(/[^/]*$/, '');
  return url.href;
}
