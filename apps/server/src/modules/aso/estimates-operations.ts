import { z } from 'zod';
import { type Draft, timestamp, W } from '../../operations/shared.ts';

/**
 * The operations of the keyword estimates (docs/api/aso.md#estimates, docs/adr/0057-keyword-estimates.md). Database only: the
 * signals were read by the ASO refresh. Everything here is an ESTIMATE, never Apple's or Google's popularity.
 */

const note =
  'Reads this server’s database only: no store is contacted. These are ESTIMATES worked out from public signals and the team’s own data: ' +
  'never Apple’s popularity score (Apple’s own score is shown separately, in `appleAds`, when Apple Ads is linked) and never a Google Play number. ';

const confidence = z.enum(['low', 'medium', 'high']);
const reason = z.object({
  code: z
    .string()
    .describe(
      'The input: hints_position, hints_absent, hints_empty, results_demand, own_visitors, ads_impressions, results_strength, results_title_match, results_crowding, rank_volatility, or why there is no estimate (no_signal, play_needs_own_data, play_no_competition_data, results_empty, too_few_results).',
    ),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  points: z
    .number()
    .nullable()
    .describe('What this input alone suggests, 0 to 100; null: it only explains.'),
  weight: z.number().describe('Its share in the blend; 0: not part of the score.'),
});
const measure = z.object({
  score: z.number().int().min(0).max(100).nullable().describe('null: no estimate (never 0).'),
  confidence: confidence.nullable(),
  origin: z
    .enum(['own_data', 'ads_data', 'public_signals'])
    .nullable()
    .describe(
      '`own_data`: the team’s own Google Play numbers; `ads_data`: the team’s own Apple Ads campaigns; `public_signals`: public signals only.',
    ),
  reasons: z.array(reason),
});
const estimate = z.object({
  model: z.string().describe('The formula version, `v1`.'),
  popularity: measure,
  difficulty: measure,
  opportunity: z.object({
    score: z.number().int().nullable(),
    confidence: confidence.nullable(),
    roomFactor: z.number().nullable(),
  }),
  signalsAt: timestamp.nullable(),
  hints: z.array(z.string()),
  top: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullable(),
      ratingCount: z.number().int().nullable(),
    }),
  ),
});
const keywordRef = z.object({
  id: z.string(),
  term: z.string(),
  country: z.string(),
  locale: z.string(),
  platform: z.string(),
});
const store = z.enum(['app_store', 'google_play']);

export const estimateOperations: Draft[] = [
  {
    id: 'listAsoKeywordEstimates',
    method: 'get',
    path: `${W}/apps/{id}/aso/keyword-estimates`,
    tags: ['aso'],
    summary: 'The popularity and difficulty estimates of the tracked keywords',
    description:
      note +
      'One row per tracked keyword, in the order of the keyword list. Each estimate carries its inputs (`reasons`), a confidence and where the signal came from. A score of `null` is "no estimate" with the reason in `reasons`, never 0. Google Play keywords have an estimate only from the team’s own search terms file.',
    risk: 'read',
    mcp: {
      tool: 'list_aso_keyword_estimates',
      description:
        'The popularity and difficulty estimates of the tracked keywords, one row per keyword, each with its inputs, a confidence and where the signal came from.',
      units:
        "ESTIMATES from public signals and the team's own data, never Apple's popularity score (shown separately in `appleAds` when Apple Ads is linked) and never a Google Play number. A score of null is no estimate (the reasons say why), never 0.",
      untrusted: ['term', 'reasons'],
    },
    access: { action: 'aso.read' },
    appScope: { kind: 'param', name: 'id' },
    responses: {
      '200': {
        description: 'The estimates.',
        schema: z.object({
          appId: z.string(),
          model: z.string(),
          store,
          estimates: z.array(
            z.object({
              keywordId: z.string(),
              term: z.string(),
              country: z.string(),
              locale: z.string(),
              platform: z.string(),
              estimate,
            }),
          ),
        }),
      },
    },
  },
  {
    id: 'getAsoKeywordEstimate',
    method: 'get',
    path: `${W}/apps/{id}/aso/keywords/{keywordId}/estimate`,
    tags: ['aso'],
    summary: 'The estimate of one keyword with the hints, the competing apps and the trend',
    description:
      note +
      '`trend` has one point per stored day (oldest first, at most 90), worked out from the public signals read up to that day.',
    risk: 'read',
    access: { action: 'aso.read' },
    appScope: { kind: 'param', name: 'id' },
    responses: {
      '200': {
        description: 'The keyword, its estimate and the trend.',
        schema: z.object({
          model: z.string(),
          keyword: keywordRef,
          estimate,
          trend: z.array(
            z.object({
              day: z.string(),
              popularity: z.number().int().nullable(),
              difficulty: z.number().int().nullable(),
            }),
          ),
          retentionDays: z.number().int(),
          appleAds: z
            .object({
              campaigns: z
                .object({
                  impressions: z.number().int(),
                  taps: z.number().int(),
                  installs: z.number().int(),
                  days: z.number().int(),
                })
                .nullable()
                .describe(
                  'What the team’s own Apple Ads campaigns showed for the term; null when it never appeared in a report.',
                ),
              popularity: z
                .array(
                  z.object({
                    genre: z.string(),
                    period: z.string().nullable(),
                    popularity100: z.number().int().nullable(),
                    popularity5: z.number().int().nullable(),
                    rankInGenre: z.number().int().nullable(),
                    fetchedAt: timestamp,
                  }),
                )
                .describe(
                  'Apple’s own 1 to 100 popularity of the term, per genre, highest first. Beside the estimate, never merged into it. Empty unless Apple Ads is linked and the term is tracked.',
                ),
            })
            .nullable()
            .describe('null for a Google Play app.'),
        }),
      },
    },
  },
  {
    id: 'listAsoKeywordSuggestions',
    method: 'get',
    path: `${W}/apps/{id}/aso/keyword-suggestions`,
    tags: ['aso'],
    summary: 'Related terms from the App Store search hints of the tracked keywords',
    description:
      note +
      'The hints read by the refresh, minus the terms already tracked in that storefront; `from` lists the tracked keywords that brought each term. To track one, use `POST /apps/{id}/aso/keywords` (needs `aso.write`). Empty for Google Play apps.',
    risk: 'read',
    mcp: {
      tool: 'list_aso_keyword_suggestions',
      description:
        'Related terms from the App Store search hints of the tracked keywords, minus the terms already tracked in that storefront; `from` lists the tracked keywords that brought each term.',
      units: 'Estimates from public signals, not search volumes. Empty for Google Play apps.',
      untrusted: ['term', 'from'],
    },
    access: { action: 'aso.read' },
    appScope: { kind: 'param', name: 'id' },
    query: z.object({
      country: z.string().optional().describe('Two lower case letters.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 30.'),
    }),
    responses: {
      '200': {
        description: 'The suggestions, the ones several keywords brought first.',
        schema: z.object({
          appId: z.string(),
          store,
          suggestions: z.array(
            z.object({
              term: z.string(),
              country: z.string(),
              locale: z.string(),
              from: z.array(z.string()),
            }),
          ),
        }),
      },
    },
  },
];
