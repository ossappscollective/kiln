#!/usr/bin/env node
// Checks the two builds of the web app and puts the hosted demo into the built website (docs/demo.md, "Hosted demo"; docs/website.md).
//
//   node scripts/demo-static/assemble.mjs --check-normal apps/web/dist               the normal build holds no replay code and no recording
//   node scripts/demo-static/assemble.mjs --check-demo apps/web/dist-static-demo     the demo build is complete, relative and clean
//   node scripts/demo-static/assemble.mjs site/dist apps/web/dist-static-demo        both checks on the demo, then copy it to site/dist/demo/
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Strings that exist only in the replay code and the recording. The normal build must hold none of them. */
export const DEMO_MARKERS = ['not_in_static_demo', 'x-static-demo', 'demo-fixture.json'];
export const FIXTURE_FILE = 'demo-fixture.json';

export function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, base));
    else out.push(relative(base, p));
  }
  return out;
}

/** Files of a folder that contain any of the markers (text files only), as `[{ file, marker }]`. */
export function findMarkers(dir, markers = DEMO_MARKERS) {
  const hits = [];
  for (const file of walk(dir)) {
    if (!/\.(js|mjs|css|html|json|map|svg|txt)$/.test(file)) continue;
    const text = readFileSync(join(dir, file), 'utf8');
    for (const marker of markers) if (text.includes(marker)) hits.push({ file, marker });
  }
  return hits;
}

/** Problems of the normal build (empty means fine): none of the replay code and no recording. */
export function checkNormalBuild(dir) {
  if (!existsSync(join(dir, 'index.html')))
    return [`${dir} has no index.html: build the web app first (pnpm build)`];
  const problems = [];
  if (existsSync(join(dir, FIXTURE_FILE))) problems.push(`${FIXTURE_FILE} is in the normal build`);
  for (const { file, marker } of findMarkers(dir))
    problems.push(`${file} contains "${marker}" (replay code in the normal build)`);
  return problems;
}

/** Problems of the demo build (empty means fine): a page, relative files, the recording, the replay code. */
export function checkDemoBuild(dir) {
  const problems = [];
  const indexPath = join(dir, 'index.html');
  if (!existsSync(indexPath)) return [`${dir} has no index.html: run pnpm demo:static:build`];
  const html = readFileSync(indexPath, 'utf8');
  for (const m of html.matchAll(/\b(?:src|href)="([^"]*)"/g)) {
    const ref = m[1];
    if (ref.startsWith('/') && !ref.startsWith('//'))
      problems.push(
        `index.html has an absolute address ("${ref}"): it would leave a sub-path such as /kiln/demo/`,
      );
    if (/^https?:\/\//.test(ref) || ref.startsWith('//'))
      problems.push(`index.html loads from another origin ("${ref}")`);
  }
  for (const file of walk(dir).filter((f) => f.endsWith('.css'))) {
    for (const m of readFileSync(join(dir, file), 'utf8').matchAll(
      /url\(\s*['"]?(\/[^)'"]*|https?:[^)'"]*)/g,
    ))
      problems.push(`${file} has an absolute url(${m[1]})`);
  }
  const fixturePath = join(dir, FIXTURE_FILE);
  if (!existsSync(fixturePath)) problems.push(`${FIXTURE_FILE} is missing`);
  else {
    try {
      const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
      if (fixture.version !== 1 || !fixture.entries || !Array.isArray(fixture.bodies))
        problems.push(`${FIXTURE_FILE} is not a recording`);
      else if (!('GET /api/me' in fixture.entries) || !('GET /demo/status' in fixture.entries))
        problems.push(
          `${FIXTURE_FILE} lacks the answers the app needs to start (/api/me, /demo/status)`,
        );
    } catch (e) {
      problems.push(`${FIXTURE_FILE} is not valid JSON (${e.message})`);
    }
  }
  const hits = findMarkers(dir, ['not_in_static_demo']).filter((h) => h.file.endsWith('.js'));
  if (hits.length === 0)
    problems.push(
      'no script holds the replay code (not_in_static_demo): was it built with --mode static-demo?',
    );
  return problems;
}

/** Copies the demo build to `<siteDist>/demo/`, after both checks. Returns the folder written. */
export function assemble(siteDist, demoDist) {
  if (!existsSync(join(siteDist, 'index.html')))
    throw new Error(`${siteDist} has no index.html: run pnpm site:build first`);
  const problems = checkDemoBuild(demoDist);
  if (problems.length > 0)
    throw new Error(`The demo build is not ready:\n  - ${problems.join('\n  - ')}`);
  const target = join(siteDist, 'demo');
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(demoDist, target, { recursive: true });
  return target;
}

export function main(argv = process.argv.slice(2)) {
  try {
    if (argv[0] === '--check-normal' || argv[0] === '--check-demo') {
      const dir = resolve(argv[1] ?? '');
      const problems = argv[0] === '--check-normal' ? checkNormalBuild(dir) : checkDemoBuild(dir);
      if (problems.length > 0) {
        console.error(`${argv[0]} ${dir}:\n  - ${problems.join('\n  - ')}`);
        return 1;
      }
      console.log(`${argv[0]}: ${dir} is fine.`);
      return 0;
    }
    if (argv.length !== 2) {
      console.error(
        'Usage: assemble.mjs <site dist> <demo dist>  |  --check-normal <dir>  |  --check-demo <dir>',
      );
      return 2;
    }
    const target = assemble(resolve(argv[0]), resolve(argv[1]));
    console.log(`The hosted demo is in ${target}`);
    return 0;
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = main();
