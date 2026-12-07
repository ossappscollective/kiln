import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isGenericName,
  matchFrameFile,
  matchingFiles,
  NO_MATCH,
  normalizeFramePath,
} from './suspect-files.ts';

test('normalising: schemes, query strings, slashes and home folders', () => {
  const norm = (p: string) => normalizeFramePath(p)?.path ?? null;
  // The real shape of a GlitchTip JS event (docs/spikes/error-tracker-fixtures/glitchtip/event-latest-js.json).
  assert.equal(norm('/./app/models/OCRDocument.ts'), 'app/models/OCRDocument.ts');
  assert.equal(norm('webpack:///./src/a/B.ts?1a2b3c'), 'src/a/B.ts');
  assert.equal(norm('webpack://my-app/./src/a/B.ts'), 'my-app/src/a/B.ts');
  assert.equal(
    norm('app:///Sources/Checkout/CheckoutSheet.swift#L88'),
    'Sources/Checkout/CheckoutSheet.swift',
  );
  assert.equal(
    norm('file:///Users/ci/work/App/Sources/Sheet.swift'),
    'work/App/Sources/Sheet.swift',
  );
  assert.equal(norm('/home/runner/work/app/app/src/a.ts'), 'work/app/app/src/a.ts');
  assert.equal(norm('C:\\Users\\dev\\App\\src\\a.ts'), 'App/src/a.ts');
  assert.equal(norm('https://cdn.acme.test/static/js/app.js?v=3'), 'static/js/app.js');
  assert.equal(norm('Sources//Checkout/./Sheet.swift'), 'Sources/Checkout/Sheet.swift');
  // A project that has a folder called Users is only dropped for an absolute path.
  assert.equal(norm('Users/Models/User.swift'), 'Users/Models/User.swift');
});

test('normalising: what is not a file of the app is refused', () => {
  for (const p of [
    '',
    '   ',
    '<anonymous>',
    '[native code]',
    'native',
    'unknown',
    '/usr/lib/system/libdispatch.dylib',
    '/System/Library/Frameworks/UIKit.framework/UIKit',
    '/Library/Developer/CoreSimulator/x.swift',
    '/private/var/containers/Bundle/Application/X/App.app/App',
    '/data/app/com.acme/base.apk',
    'webpack:///./node_modules/react/index.js',
    '/Users/ci/App/Pods/Alamofire/Source/Session.swift',
    '/Users/ci/Library/Developer/Xcode/DerivedData/App-abc/SourcePackages/checkouts/x/y.swift',
    'src/../../etc/passwd',
    `${'a/'.repeat(300)}b.ts`,
    'a\u0000b.ts',
  ])
    assert.equal(normalizeFramePath(p), null, JSON.stringify(p.slice(0, 40)));
  assert.equal(normalizeFramePath(undefined as unknown as string), null);
});

const changed = [
  'app/models/OCRDocument.ts',
  'app/models/index.ts',
  'ios/App/Checkout/CheckoutSheet.swift',
  'android/app/src/main/java/com/acme/Scanner.kt',
  'README.md',
];

test('exact, long suffix, short suffix and directory classes', () => {
  const exact = matchFrameFile('/./app/models/OCRDocument.ts', changed);
  assert.equal(exact.class, 'exact');
  assert.equal(exact.file, 'app/models/OCRDocument.ts');
  assert.equal(exact.suffix, 'app/models/OCRDocument.ts');
  assert.equal(exact.segments, 3);

  // A builder's checkout folder in front: the tail is still the repository path.
  const long = matchFrameFile('/Users/ci/work/App/ios/App/Checkout/CheckoutSheet.swift', changed);
  assert.equal(long.class, 'long_suffix');
  assert.equal(long.suffix, 'ios/App/Checkout/CheckoutSheet.swift');
  assert.equal(long.segments, 4);

  const short = matchFrameFile('Sources/Checkout/CheckoutSheet.swift', changed);
  assert.equal(short.class, 'short_suffix');
  assert.equal(short.suffix, 'Checkout/CheckoutSheet.swift');
  assert.equal(short.segments, 2);

  // The folder matches, the file name does not (a renamed or split file).
  const dir = matchFrameFile('src/app/models/Other.ts', changed);
  assert.equal(dir.class, 'directory');
  assert.equal(dir.file, 'app/models/OCRDocument.ts');
});

test('a distinctive file name alone matches; a generic one never does', () => {
  const one = matchFrameFile('CheckoutSheet.swift', changed);
  assert.equal(one.class, 'short_suffix');
  assert.equal(one.segments, 1);
  assert.equal(one.suffix, 'CheckoutSheet.swift');
  for (const name of [
    'index.ts',
    'main.ts',
    'utils.ts',
    'AppDelegate.swift',
    'MainActivity.kt',
    'types.ts',
    'App.tsx',
  ])
    assert.equal(isGenericName(name), true, name);
  assert.equal(isGenericName('CheckoutSheet.swift'), false);
  // `index.ts` is in the range, but the frame's file has no other segment in common.
  assert.deepEqual(matchFrameFile('index.ts', changed), NO_MATCH);
  assert.deepEqual(matchFrameFile('src/screens/index.ts', ['lib/index.ts', 'x/y.ts']), NO_MATCH);
  // With a second segment it matches.
  const two = matchFrameFile('src/models/index.ts', changed);
  assert.equal(two.class, 'short_suffix');
  assert.equal(two.suffix, 'models/index.ts');
});

test('a name two folders share is a match with others', () => {
  const m = matchFrameFile('Widget.swift', ['a/Widget.swift', 'b/Widget.swift', 'c/Other.swift']);
  assert.equal(m.class, 'short_suffix');
  assert.equal(m.others, 1);
  const one = matchFrameFile('b/Widget.swift', ['a/Widget.swift', 'b/Widget.swift']);
  assert.equal(one.others, 0);
  assert.equal(one.file, 'b/Widget.swift');
  assert.deepEqual(
    matchingFiles('Widget.swift', ['a/Widget.swift', 'b/Widget.swift', 'c/Other.swift']),
    ['a/Widget.swift', 'b/Widget.swift'],
  );
});

test('the compiled twin of a source file matches, and says so; the real file wins a tie', () => {
  const twin = matchFrameFile('webpack:///./src/screens/Scan.js', ['src/screens/Scan.tsx', 'x.ts']);
  assert.equal(twin.class, 'exact');
  assert.equal(twin.twin, true);
  assert.equal(twin.suffix, 'src/screens/Scan.tsx');
  const both = matchFrameFile('src/Scan.js', ['src/Scan.ts', 'src/Scan.js']);
  assert.equal(both.twin, false);
  assert.equal(both.file, 'src/Scan.js');
  assert.equal(matchFrameFile('src/Scan.js', ['src/Scan.swift']).class, 'none');
});

test('case is ignored and windows paths match', () => {
  const m = matchFrameFile('C:\\Users\\dev\\App\\Ios\\App\\CHECKOUT\\checkoutsheet.swift', changed);
  assert.equal(m.class, 'long_suffix');
  assert.equal(m.file, 'ios/App/Checkout/CheckoutSheet.swift');
});

test('no frames, no changed files, unreadable frames: no match, never a guess', () => {
  assert.deepEqual(matchFrameFile('', changed), NO_MATCH);
  assert.deepEqual(matchFrameFile('<anonymous>', changed), NO_MATCH);
  assert.deepEqual(matchFrameFile('app/models/OCRDocument.ts', []), NO_MATCH);
  assert.deepEqual(matchFrameFile('node_modules/x/y.js', ['x/y.js']), NO_MATCH);
  assert.deepEqual(matchingFiles('nothing/here.swift', changed), []);
});

test('the real fixtures: the JS frame matches its source file, the native crash and the hang have no file', () => {
  assert.equal(
    matchFrameFile('/./app/models/OCRDocument.ts', ['app/models/OCRDocument.ts']).class,
    'exact',
  );
  // A native frame has no `filename`: the adapter gives no top frame, so there is nothing to match (the symbol's library is not a repository path).
  assert.deepEqual(matchFrameFile('/redacted/lib.so', ['src/lib.so.ts']), NO_MATCH);
});
