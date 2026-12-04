import { isOlderThanRelease, type LiveFacts } from '@kiln/core';
import type { ArtifactItem, StoreBuildItem } from './service.ts';

/**
 * The window and the page of the builds list (docs/api/builds.md, docs/adr/0080-stale-builds.md). The list used to hand over every
 * artifact and every store build an app ever had (166 rows, 132 of them hidden by the page's own filters). The query now says which
 * sources to read, whether to leave out what is OLDER THAN THE LATEST RELEASE (`isOlderThanRelease` of @kiln/core: by the store's time and
 * the build number, never by the version string), which rows the filters drop, and which page of the rest to return. Every part is
 * optional and the default is what the route always answered, so a token, an assistant or an old client sees no change.
 *
 * One order, stable between pages: the time of the row, newest first, then its key. A row with no time goes last.
 * Pure: the service reads, this decides.
 */

/** The most rows one page returns; also what an unpaged answer is capped at (the store keeps at most 200 builds, a repository a few hundred files). */
export const BUILDS_PAGE_MAX = 500;

export type BuildsSource = 'ci' | 'store' | 'testflight';
const SOURCES: readonly BuildsSource[] = ['ci', 'store', 'testflight'];

export type BuildsQuery = {
  /** `ci`: the artifacts of the repository (GitHub); `store`: the builds of the last sync; `testflight`: the public-link groups (App Store Connect). */
  sources: readonly BuildsSource[];
  /** `release`: leave out what is older than the latest release (and say how many); `all`: everything. */
  window: 'release' | 'all';
  /** Leave out expired builds and files. */
  hideExpired: boolean;
  /** Leave out test reports, logs and other artifacts that do not look like a build. */
  hideOther: boolean;
  /** Rows to return; null: all of them (at most BUILDS_PAGE_MAX). 0: only the counts. */
  limit: number | null;
  offset: number;
};

export const defaultBuildsQuery = (): BuildsQuery => ({
  sources: SOURCES,
  window: 'all',
  hideExpired: false,
  hideOther: false,
  limit: null,
  offset: 0,
});

/** What the answer says about the rows it did not return, so a person is told the truth about a short list. */
export type BuildsPage = {
  /** Rows of the sources asked for, before the window and the filters. */
  all: number;
  /** Rows left out because they are older than the latest release (`window=release`); 0 otherwise. In-flight builds are never counted here. */
  olderHidden: number;
  /** Rows of the window that the filters left out (`hideExpired`, `hideOther`). */
  hiddenByFilters: number;
  /** Rows that pass the window and the filters: what the pages run over. */
  total: number;
  offset: number;
  /** The page size asked for; null when none was. */
  limit: number | null;
  /** Rows in this answer. */
  returned: number;
  /** More rows follow at `offset + returned`. */
  hasMore: boolean;
  /** The release the window is relative to: the latest one (what is live), with when its build was uploaded; null when nothing is live. */
  latestRelease: { version: string; builtAt: number | null } | null;
};

type Row =
  | { kind: 'ci'; key: string; at: number | null; item: ArtifactItem }
  | { kind: 'store'; key: string; at: number | null; item: StoreBuildItem };

const num = (value: string | undefined): number | null =>
  value !== undefined && /^\d{1,9}$/.test(value) ? Number(value) : null;

/** The query of the request, or why it is refused (a word for each parameter, never an echo of the value). */
export function parseBuildsQuery(
  raw: Readonly<Record<string, string | undefined>>,
): { ok: true; query: BuildsQuery } | { ok: false; param: string } {
  const query = defaultBuildsQuery();
  if (raw.sources !== undefined) {
    const wanted = raw.sources.split(',').filter((s) => s !== '');
    if (wanted.length === 0 || wanted.some((s) => !SOURCES.includes(s as BuildsSource)))
      return { ok: false, param: 'sources' };
    query.sources = SOURCES.filter((s) => wanted.includes(s));
  }
  if (raw.window !== undefined) {
    if (raw.window !== 'release' && raw.window !== 'all') return { ok: false, param: 'window' };
    query.window = raw.window;
  }
  for (const flag of ['hideExpired', 'hideOther'] as const) {
    const value = raw[flag];
    if (value === undefined) continue;
    if (value !== '1' && value !== '0') return { ok: false, param: flag };
    query[flag] = value === '1';
  }
  if (raw.limit !== undefined) {
    const limit = num(raw.limit);
    if (limit === null || limit > BUILDS_PAGE_MAX) return { ok: false, param: 'limit' };
    query.limit = limit;
  }
  if (raw.offset !== undefined) {
    const offset = num(raw.offset);
    if (offset === null) return { ok: false, param: 'offset' };
    query.offset = offset;
  }
  return { ok: true, query };
}

const order = (a: Row, b: Row): number =>
  (b.at ?? Number.NEGATIVE_INFINITY) === (a.at ?? Number.NEGATIVE_INFINITY)
    ? a.key.localeCompare(b.key)
    : (b.at ?? Number.NEGATIVE_INFINITY) > (a.at ?? Number.NEGATIVE_INFINITY)
      ? 1
      : -1;

/**
 * The page of the builds list. `inFlight`: the build numbers (or Play version codes) a release that is on its way holds: they are never
 * "older", whatever their time. `live`: what is live (`liveOf` of the app's releases).
 */
export function shapeBuilds(input: {
  artifacts: readonly ArtifactItem[];
  store: readonly StoreBuildItem[];
  live: Pick<LiveFacts, 'platform' | 'ref'>;
  inFlight: ReadonlySet<string>;
  query: BuildsQuery;
}): { artifacts: ArtifactItem[]; store: StoreBuildItem[]; page: BuildsPage } {
  const { query, live } = input;
  const rows: Row[] = [];
  if (query.sources.includes('ci'))
    for (const a of input.artifacts)
      rows.push({ kind: 'ci', key: `ci:${a.id}`, at: a.createdAt, item: a });
  if (query.sources.includes('store'))
    for (const b of input.store)
      rows.push({ kind: 'store', key: `store:${b.buildNumber}`, at: b.uploadedAt, item: b });

  const older = (row: Row): boolean => {
    const built =
      row.kind === 'ci'
        ? { version: row.item.build?.version, buildNumber: row.item.build?.number }
        : { version: row.item.version, buildNumber: row.item.buildNumber };
    if (built.buildNumber !== undefined && input.inFlight.has(built.buildNumber)) return false;
    return isOlderThanRelease({ ...built, at: row.at }, live);
  };
  const expired = (row: Row): boolean => row.item.expired === true;
  const other = (row: Row): boolean => row.kind === 'ci' && row.item.kind === 'other';

  let olderHidden = 0;
  let hiddenByFilters = 0;
  const kept: Row[] = [];
  for (const row of rows) {
    if (query.window === 'release' && older(row)) {
      olderHidden++;
      continue;
    }
    if ((query.hideExpired && expired(row)) || (query.hideOther && other(row))) {
      hiddenByFilters++;
      continue;
    }
    kept.push(row);
  }
  kept.sort(order);
  const size = query.limit === null ? BUILDS_PAGE_MAX : query.limit;
  const slice = kept.slice(query.offset, query.offset + size);
  const artifacts: ArtifactItem[] = [];
  const store: StoreBuildItem[] = [];
  for (const row of slice) {
    if (row.kind === 'ci') artifacts.push(row.item);
    else store.push(row.item);
  }
  const ref = live.ref;
  return {
    artifacts,
    store,
    page: {
      all: rows.length,
      olderHidden,
      hiddenByFilters,
      total: kept.length,
      offset: query.offset,
      limit: query.limit,
      returned: slice.length,
      hasMore: query.offset + slice.length < kept.length,
      latestRelease: ref === null ? null : { version: ref.version, builtAt: ref.builtAt ?? null },
    },
  };
}
