import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * ONE owner decides what is live, what is older history and what a new version has to be higher than (`liveOf`, `versionBarOf`,
 * `suggestedVersionOf` in this folder, docs/state-model.md, docs/adr/0081-version-bar.md). A user report (2026-12-04) came from a second
 * rule that picked the "newest" version by its version STRING, so an old `115.1` in the store's list refused `2.0.2` while the live version
 * was `2.0.1`. This test keeps a new ad-hoc "newest version" decision from appearing unnoticed: every source file that orders or compares
 * VERSION STRINGS is listed below with what it uses the order for. A file that is not listed fails the test; the person adding it has to
 * say why the order is not a live / history / bar decision, or use the owner.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'target' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}
const files = [
  'packages/core/src',
  'packages/connectors/src',
  'apps/server/src',
  'apps/web/src',
].flatMap((d) => sources(join(root, d)));
const rel = (f: string) => relative(root, f).split('\\').join('/');
const using = (pattern: RegExp) =>
  files
    .filter((f) => pattern.test(readFileSync(f, 'utf8')))
    .map(rel)
    .sort();
const listed = (table: Record<string, string>) => Object.keys(table).sort();

const COMPARES =
  /\b(compareVersions|tryCompareVersions|compareDottedVersions|compareNatural|newestDottedVersion|newestVersionFirst|compareReleases|tryCompareReleases|newestReleaseFirst|newestNonEditableVersion|liveVersionOf)\b/;

/** Every file that orders or compares version strings, and what for. None of them decides what is live, history, or the bar of a create. */
const ORDERS: Record<string, string> = {
  // the owners
  'packages/core/src/versions/compare.ts': 'the comparator itself',
  'packages/core/src/versions/live.ts':
    'OWNER: liveOf, newestMadeFirst (store time first, then version), isObsolete, isNewerThanLive',
  'packages/core/src/versions/rules.ts':
    'OWNER: versionBarOf, createReleaseRules, suggestedVersionOf (the bar of a create)',
  'packages/core/src/versions/candidates.ts':
    'OWNER: the candidate model; orders the candidates that are already newer than live, asks createReleaseRules',
  'packages/core/src/release/release-pipeline.ts':
    'the pipeline picks its newest version / build among those NOT left behind by liveOf',
  'packages/core/src/release/store-version.ts':
    'nextVersion (the patch after a version), the deprecated compareDottedVersions, newestDottedVersion (by number alone, not a bar)',
  // display order of lists and pickers (newest number first); no live, history or bar decision is taken from it
  'apps/web/src/lib/portfolio.ts':
    'compareReleases: the display order of releases; latestRelease asks liveOf and versionBarOf first, then orders what is left',
  'apps/web/src/lib/app-header.ts':
    'the version picker order (old history after the rest, `leftBehindOf`) and the release that stands for a platform',
  'apps/web/src/lib/releases-table.ts': 'the display order of the Releases table (compareReleases)',
  'apps/web/src/lib/release.ts': 'the display order of the known versions of an app',
  'apps/web/src/lib/dashboard.ts':
    'a planned release newer than the latest release (latestRelease is the owner-based one)',
  'apps/web/src/lib/app-state/projections.ts': 'a comment about the order of rows',
  // other things than the store's releases
  'packages/core/src/release/review-information.ts':
    'reviewSourceOrder: which version to copy the App Review Information from (the store time first, then the number)',
  'packages/core/src/insights/engine.ts':
    'the two newest versions that have reviews (version_rating): a reviews insight, not a store state',
  'packages/connectors/src/apple/appstore-draft.ts':
    'release notes history: newest creation date first, the number only breaks a tie',
  'packages/connectors/src/github/git-history.ts':
    'git tags and their natural order (compareNatural): repository history, not the store',
  'apps/server/src/modules/ratings/health.ts': 'crash-rate rows per version, a display order',
  'apps/server/src/modules/release-links/service.ts':
    'git tags (compareNatural): the commits between two tags, not the store',
  'apps/server/src/modules/listing/asset-proposal.ts':
    'the release BEFORE the one asked about (only lower versions), for the asset proposal base',
  // the server's create check wraps the owner
  'apps/server/src/modules/publish/store-version.ts':
    'liveVersionOf: the bar, from versionBarOf of core with the fresh rows and the stored times',
};

test('every file that orders version strings is listed with what it is for', () => {
  assert.deepEqual(using(COMPARES), listed(ORDERS));
});

test("the version offered next is the owner's: nextVersion is only called in core, behind suggestedVersionOf", () => {
  assert.deepEqual(using(/\bnextVersion\(/), [
    'packages/core/src/release/store-version.ts',
    'packages/core/src/versions/rules.ts',
  ]);
  assert.deepEqual(using(/\bnewestDottedVersion\(/), [
    'packages/core/src/release/store-version.ts',
  ]);
});

test('the bar of a create: only the owner computes it, the server and the web ask through the owner', () => {
  assert.deepEqual(using(/\bversionBarOf\(/), [
    'apps/server/src/modules/publish/store-version-rename.ts', // the rename message names the same bar as the rule it applied
    'apps/server/src/modules/publish/store-version.ts', // `liveVersionOf` and the preview's `ignored`
    'apps/web/src/lib/portfolio.ts', // `latestRelease`: a version the store made before the live one is history
    'packages/core/src/versions/rules.ts',
  ]);
  assert.deepEqual(using(/\bcreateReleaseRules\(/), [
    'apps/server/src/modules/publish/candidate-rules.ts', // the create verdict of each build (stored rows)
    'apps/server/src/modules/publish/store-version-rename.ts',
    'apps/server/src/modules/publish/store-version.ts', // the server's own check, the authority
    'packages/core/src/versions/candidates.ts', // the next step of the model
    'packages/core/src/versions/rules.ts',
  ]);
  assert.deepEqual(using(/\bnewestNonEditableVersion\b/), ['packages/core/src/versions/rules.ts']);
});

test('a version is never ordered by its text or by Number() outside the comparator', () => {
  // `version.localeCompare`, `Number(version)`, `parseFloat(version)`: the shapes the audits found before the comparator existed.
  const shapes = using(
    /\b\w*[vV]ersion(?:String)?\w*\)?\.localeCompare\(|\b(?:Number|parseFloat)\(\s*\w+\.(?:version|versionString)\s*\)/,
  );
  assert.deepEqual(shapes, []);
});
