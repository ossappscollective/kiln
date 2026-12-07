/**
 * Numeric lines from outside Kiln on the Lifecycle page (docs/adr/0083-custom-series.md, docs/api/lifecycle.md `customSeries`): a follower count, the stars of a repository, a
 * newsletter's subscribers. The pure view model: the lines of the one-chart layout, the panels of the stacked one, the tooltip rows, the table columns and the words of the
 * "about" list. Nothing here reads the network, the clock or the DOM. Written for the ES2017 web build.
 *
 * The rules: a series is its OWN line, never a vital: it is kept in `customSeries`, never in `series` (typed by the closed list of vitals), so the functions of lifecycle.ts for the
 * store and tracker vitals are untouched and these take the extra input beside them. It is on the same scale as the other lines (the same `normalise`, sigma or index), never summed or
 * merged with a vital, and always labelled as outside Kiln. A day with no stored point is a gap (null), never zero and never interpolated; the line is drawn as the numbers it holds
 * and is NOT averaged (a count that was true on a day: a series with a point every few days would vanish under a 7-day average that needs three). It is context only: no
 * before-and-after, no watch, no event. The name and the unit come from outside (UNTRUSTED TEXT): every screen draws them as text.
 */
import type { CustomColour, CustomSeriesApi } from '@kiln/core';
import { formatValue } from '../analytics/analytics.ts';
import {
  colourVar,
  kindText,
  latestText,
  seriesValueText,
  sourceColour,
} from '../custom-sources/custom-sources.ts';
import { t } from '../i18n/t.ts';
import {
  type Domain,
  datesOf,
  type LifecycleApi,
  normalise,
  type PageState,
  type Scale,
  type TableData,
  pageState,
  panelDomain,
  tableData,
  type Values,
} from './lifecycle.ts';

/** What the functions here read of the Lifecycle answer: the vitals (as every other function of the page) and the outside lines beside them. */
export type OutsideApi = Pick<LifecycleApi, 'series'> & {
  customSeries?: readonly CustomSeriesApi[] | undefined;
};

/** The outside lines of the answer (none for a server that has not got them). */
export const customSeriesOf = (api: Pick<OutsideApi, 'customSeries'>): readonly CustomSeriesApi[] =>
  api.customSeries ?? [];

/** The id of every outside line, in the order of the answer. */
export const outsideIds = (api: Pick<OutsideApi, 'customSeries'>): string[] =>
  customSeriesOf(api).map((s) => s.id);

/**
 * The days of the chart: the days of the vitals; for an app that has no vital at all (only an outside line) the days of its first line, which the server keeps on the same axis.
 * With vitals this is exactly `datesOf`.
 */
export function outsideDates(api: OutsideApi): string[] {
  const own = datesOf(api);
  if (own.length > 0) return own;
  return customSeriesOf(api)[0]?.points.map((p) => p.day) ?? [];
}

/**
 * The colour token of a line: its own, else one chosen by the place of its source in the app's list of sources (oldest first, `order` is those ids), so it matches the lane colours
 * and does not move when another source is added. With no list, by its place among the outside lines.
 */
export function outsideColour(
  api: Pick<OutsideApi, 'customSeries'>,
  s: Pick<CustomSeriesApi, 'sourceId' | 'colour'>,
  order: readonly string[] | null,
): CustomColour {
  const known = order ?? [];
  const at = known.indexOf(s.sourceId);
  const place =
    at >= 0 ? at : known.length + customSeriesOf(api).findIndex((x) => x.sourceId === s.sourceId);
  return sourceColour(s.colour, place);
}

const realOf = (s: CustomSeriesApi): (number | null)[] => s.points.map((p) => p.value);
const present = (values: Values): number[] => values.filter((v): v is number => v !== null);

export type OutsideLine = {
  /** `cs:<sourceId>`. */
  id: string;
  sourceId: string;
  /** UNTRUSTED TEXT. */
  name: string;
  /** UNTRUSTED TEXT: at most 16 characters. */
  unit: string | null;
  colour: CustomColour;
  /** The CSS colour of the token (`var(--src1)`). */
  color: string;
  /** What is drawn: normalised in the one-chart layout, the real numbers in a stacked panel. */
  values: (number | null)[];
  /** The real numbers of the days, for the tooltip and the table. */
  real: (number | null)[];
  latest: CustomSeriesApi['latest'];
};
export type OutsidePanel = OutsideLine & { domain: Domain };

type LineOptions = { shown: ReadonlySet<string>; order: readonly string[] | null };

const lineOf = (
  api: OutsideApi,
  s: CustomSeriesApi,
  order: readonly string[] | null,
  values: (number | null)[],
): OutsideLine => {
  const colour = outsideColour(api, s, order);
  return {
    id: s.id,
    sourceId: s.sourceId,
    name: s.name,
    unit: s.unit,
    colour,
    color: colourVar(colour),
    values,
    real: realOf(s),
    latest: s.latest,
  };
};

/**
 * The outside lines of the one-chart layout: every shown line with a number in the range, on the SAME scale as the vitals (`normalise`: sigma from its own average, or an index of
 * 100 for its first 14 days). A line with no number on any day of the range is not drawn (its chip and its note say so), never a zero line; a gap day stays null.
 */
export function outsideLines(
  api: OutsideApi,
  options: LineOptions & { scale: Scale },
): OutsideLine[] {
  const out: OutsideLine[] = [];
  for (const s of customSeriesOf(api)) {
    if (!options.shown.has(s.id)) continue;
    const real = realOf(s);
    if (present(real).length === 0) continue;
    const values = normalise(real, options.scale);
    // Too few numbers to set the scale (the same rule as the vitals: an index needs five days in the first fortnight, a deviation two): nothing to draw, `outsideNotes` says so.
    if (present(values).length === 0) continue;
    out.push(lineOf(api, s, options.order, values));
  }
  return out;
}

/**
 * Why a shown line has nothing to draw, one sentence each: no number in these days, or (one chart, `scale` given) too few to put on the chosen scale. Never silent. The stacked
 * layout draws the real numbers, so it passes `scale: null` and only a line with no number at all is noted.
 */
export function outsideNotes(
  api: OutsideApi,
  options: LineOptions & { scale: Scale | null },
): string[] {
  const out: string[] = [];
  for (const s of customSeriesOf(api)) {
    if (!options.shown.has(s.id)) continue;
    const real = realOf(s);
    if (present(real).length === 0) out.push(t('lifecycle:outside.noNumbers', { name: s.name }));
    else if (options.scale !== null && present(normalise(real, options.scale)).length === 0)
      out.push(t('lifecycle:outside.tooFew', { name: s.name }));
  }
  return out;
}

/** The panels of the stacked layout: one small panel per shown outside line, its own axis in real numbers (following its data, never forced to zero). */
export function outsidePanels(api: OutsideApi, options: LineOptions): OutsidePanel[] {
  const out: OutsidePanel[] = [];
  for (const s of customSeriesOf(api)) {
    if (!options.shown.has(s.id)) continue;
    const real = realOf(s);
    const a = present(real);
    if (a.length === 0) continue;
    out.push({ ...lineOf(api, s, options.order, real), domain: panelDomain(a, false) });
  }
  return out;
}

/** The days of a line that have a number and no neighbour with one: a line cannot join them, so the chart draws them as dots (a gap is never bridged). */
export function isolatedDays(values: Values): number[] {
  const out: number[] = [];
  values.forEach((v, i) => {
    if (
      v !== null &&
      (i === 0 || values[i - 1] === null) &&
      (i === values.length - 1 || values[i + 1] === null)
    )
      out.push(i);
  });
  return out;
}

/** The text of a tick of a stacked panel: a real number, compact. */
export const outsideTickText = (v: number): string => formatValue('count', v);

// ---------------------------------------------------------------------------------------------
// Tooltip, table, summary

export type OutsideTooltipRow = {
  id: string;
  color: string;
  /** UNTRUSTED TEXT. */
  name: string;
  /** The real number with its unit, or "No number" (never 0). */
  value: string;
  /** "Outside Kiln": where it comes from, on every row. */
  source: string;
};

/** The real number of every shown outside line on day `i`, with its unit. A day with no number says so; it is never "0". */
export function outsideTooltipRows(
  api: OutsideApi,
  i: number,
  options: LineOptions,
): OutsideTooltipRow[] {
  const rows: OutsideTooltipRow[] = [];
  for (const s of customSeriesOf(api)) {
    if (!options.shown.has(s.id)) continue;
    const p = s.points[i];
    if (!p) continue;
    rows.push({
      id: s.id,
      color: colourVar(outsideColour(api, s, options.order)),
      name: s.name,
      value: seriesValueText(p.value, s.unit),
      source: t('lifecycle:outside.source'),
    });
  }
  return rows;
}

/** The header of a column of the table and the name read aloud: "Followers (outside Kiln)". */
export const outsideName = (s: Pick<CustomSeriesApi, 'name'>): string =>
  t('lifecycle:outside.named', { name: s.name });

/** The most characters of a name written at the end of a line (the label column is narrow): a longer name is cut with an ellipsis. */
export const END_LABEL_NAME = 16;

/** The label at the end of a line of the one chart: "Followers (outside Kiln)", the name cut so it fits. */
export const outsideEndLabel = (s: Pick<CustomSeriesApi, 'name'>): string =>
  outsideName({
    name: s.name.length > END_LABEL_NAME ? `${s.name.slice(0, END_LABEL_NAME - 1)}…` : s.name,
  });

/**
 * The data table with the shown outside lines as extra columns after the vitals, newest day first like the table of the vitals. With no outside line shown it is exactly
 * `tableData`. An app with no vital has the days of its outside lines.
 */
export function tableWithOutside(
  api: OutsideApi,
  shown: ReadonlySet<LifecycleApi['series'][number]['id']>,
  outsideShown: ReadonlySet<string>,
): TableData {
  const base = tableData(api, shown);
  const list = customSeriesOf(api).filter((s) => outsideShown.has(s.id));
  if (list.length === 0) return base;
  const dates = outsideDates(api);
  const rows =
    base.rows.length > 0
      ? base.rows
      : dates.map((day) => ({ day, cells: [] as string[] })).reverse();
  return {
    headers: base.headers.concat(list.map(outsideName)),
    rows: rows.map((row) => {
      const i = dates.indexOf(row.day);
      return {
        day: row.day,
        cells: row.cells.concat(
          list.map((s) => seriesValueText(s.points[i]?.value ?? null, s.unit)),
        ),
      };
    }),
  };
}

/** A one-line reading of an outside line for a screen reader: how many days, the newest number in its unit, and that it is outside Kiln. */
export function outsideSummary(s: CustomSeriesApi): string {
  const last = s.points
    .map((p) => p.value)
    .reduce<number | null>((n, v) => (v === null ? n : v), null);
  return t('lifecycle:outside.summary', {
    name: s.name,
    days: s.days,
    value: seriesValueText(last, s.unit),
  });
}

// ---------------------------------------------------------------------------------------------
// The "about" list

export type OutsideAbout = {
  id: string;
  /** UNTRUSTED TEXT. */
  name: string;
  colour: CustomColour;
  color: string;
  /** "Outside Kiln · Number from a JSON address". */
  origin: string;
  /** "12 days with a number, 78 without." */
  days: string;
  /** "Newest number: 1,204 followers on 4 Dec 2026 (3 days ago)." The newest stored point of the source, even before the range. */
  latest: string;
  /** The reading for a screen reader (see `outsideSummary`). */
  summary: string;
};

/** What the about list says of each outside line: where it comes from, how many days of the range have a number, and when its last point is. */
export function outsideAbout(
  api: OutsideApi,
  order: readonly string[] | null,
  today: string,
): OutsideAbout[] {
  return customSeriesOf(api).map((s) => {
    const colour = outsideColour(api, s, order);
    return {
      id: s.id,
      name: s.name,
      colour,
      color: colourVar(colour),
      origin: t('lifecycle:outside.origin', { kind: kindText(s.type, 'series') }),
      days: t('lifecycle:about.days', {
        days: s.days,
        gaps: Math.max(0, s.points.length - s.days),
      }),
      latest: latestText(s, today),
      summary: outsideSummary(s),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// The page

/**
 * The state of the page with the outside lines: the same as `pageState` for an app with vitals; an app with NO vital but an outside line with a number is `partial` (the line is
 * drawn, and the page says the vitals are missing) instead of empty.
 */
export function pageStateWith(
  api: Pick<LifecycleApi, 'series' | 'missing' | 'events'> & Pick<OutsideApi, 'customSeries'>,
): PageState {
  const base = pageState(api);
  if (base !== 'empty') return base;
  return customSeriesOf(api).some((s) => present(realOf(s)).length > 0) ? 'partial' : base;
}
