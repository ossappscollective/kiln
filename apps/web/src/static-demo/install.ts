import { installClock } from './clock.ts';
import { type Fixture, Replay } from './fixture.ts';
import { installImages } from './images.ts';
import { createDemoFetch } from './intercept.ts';

/**
 * The entry of the hosted demo (docs/demo.md, "Hosted demo"). `main.ts` imports this module only in the static-demo build
 * (`vite build --mode static-demo`), so the normal build contains none of it. It loads the recording that sits beside the page, then
 * replaces `fetch`, the clock and the pictures before the app starts. A recording that cannot be loaded leaves the page as it is: the app
 * then says it cannot reach the server, which is the truth.
 */
export async function installStaticDemo(
  fixtureUrl = './demo-fixture.json',
): Promise<Replay | null> {
  const realFetch = window.fetch.bind(window);
  let fixture: Fixture;
  try {
    const response = await realFetch(fixtureUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    fixture = (await response.json()) as Fixture;
  } catch (error) {
    console.error('[static demo] the recording could not be loaded', error);
    return null;
  }
  const replay = new Replay(fixture);
  installClock(fixture.recordedAt);
  // What the recording could not answer exactly, for a person with the console open: `__kilnStaticDemo.miss`, `.path`, `.empty`, `.refused`.
  const seen: Record<string, string[]> = { exact: [], path: [], empty: [], miss: [], refused: [] };
  (window as unknown as { __kilnStaticDemo: unknown }).__kilnStaticDemo = seen;
  window.fetch = createDemoFetch(replay, realFetch, (outcome, method, url) => {
    if (outcome !== 'exact') (seen[outcome] as string[]).push(`${method} ${url}`);
  });
  installImages(replay);
  return replay;
}
