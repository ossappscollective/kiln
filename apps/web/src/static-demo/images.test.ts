import assert from 'node:assert/strict';
import test from 'node:test';
import { type Fixture, Replay } from './fixture.ts';
import { installImages } from './images.ts';

// A very small DOM: the module only needs these three things.
class FakeImage {
  attrs = new Map<string, string>();
  _src = '';
  get src() {
    return this._src;
  }
  set src(v: string) {
    this._src = v;
  }
}
class FakeElement {
  attrs = new Map<string, string>();
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v);
  }
}
test('setting src or the src attribute of an image gives the recorded bytes; other addresses are left alone', () => {
  const g = globalThis as Record<string, unknown>;
  g.HTMLImageElement = FakeImage;
  g.Element = FakeElement;
  Object.setPrototypeOf(FakeImage.prototype, FakeElement.prototype);
  const fixture: Fixture = {
    version: 1,
    recordedAt: 1,
    bodies: [{ b64: 'AAEC', type: 'image/png' }],
    entries: { 'GET /api/workspaces/w/apps/a/icon': { s: 200, t: 'image/png', b: 0 } },
  };
  installImages(new Replay(fixture));
  const img = new FakeImage() as unknown as HTMLImageElement;
  img.src = '/api/workspaces/w/apps/a/icon';
  assert.equal(img.src, 'data:image/png;base64,AAEC');
  img.src = '/assets/logo.svg';
  assert.equal(img.src, '/assets/logo.svg');
  img.src = '/api/workspaces/w/apps/zzz/icon';
  assert.equal(img.src, '/api/workspaces/w/apps/zzz/icon');
  img.setAttribute('src', '/api/workspaces/w/apps/a/icon');
  assert.equal(
    img.getAttribute?.('src') ?? (img as unknown as FakeElement).attrs.get('src'),
    'data:image/png;base64,AAEC',
  );
});
