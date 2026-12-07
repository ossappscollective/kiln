import { createGuardedFetch, type PostExchange } from '../../services/translate-net.ts';
import type { Resolver } from '../../services/webhook-transport.ts';

/**
 * The network of the error tracker module (docs/adr/0075-error-tracker.md). A tracker address is chosen by a person, so it goes through the same rules as the
 * LibreTranslate address and a webhook (services/translate-net.ts, webhook-transport.ts): https only (plain http only to a loopback address, and only with the switch),
 * the host is resolved here and every answer must be public (private and loopback addresses only with KILN_TRACKER_ALLOW_PRIVATE_URLS=true; cloud metadata
 * addresses never), the connection goes to the checked address, a redirect is never followed, an answer is read up to a cap and the whole call has a time limit.
 * The connector keeps its own rules on top (no `Link` URL is followed to another host, a token is never in an error).
 */
export type TrackerNet = {
  /** KILN_TRACKER_ALLOW_PRIVATE_URLS: the tracker may be on a private or loopback address (a self-hosted one on a LAN). */
  allowPrivateUrls?: boolean | undefined;
  /** Replaces the whole network (tests). */
  fetch?: typeof fetch | undefined;
  resolve?: Resolver | undefined;
  exchange?: PostExchange | undefined;
  /** Per request. Default 25 seconds (the events list of GlitchTip is large). */
  timeoutMs?: number | undefined;
  /** Replaces the pause of a rate limit (tests). */
  sleep?: ((ms: number) => Promise<void>) | undefined;
};

/** The largest answer one request may be (the connector caps one answer at 6 MiB and the events read at 12 MiB). */
export const TRACKER_FETCH_MAX_BYTES = 13 * 1024 * 1024;

export function trackerFetch(net: TrackerNet | undefined): typeof fetch {
  if (net?.fetch) return net.fetch;
  return createGuardedFetch({
    ...(net?.allowPrivateUrls ? { allowPrivate: true } : {}),
    ...(net?.resolve ? { resolve: net.resolve } : {}),
    ...(net?.exchange ? { exchange: net.exchange } : {}),
    maxBytes: TRACKER_FETCH_MAX_BYTES,
    timeoutMs: net?.timeoutMs ?? 25_000,
  }).fetch;
}
