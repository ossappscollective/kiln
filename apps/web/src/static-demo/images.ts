import type { Replay } from './fixture.ts';
import { splitUrl } from './key.ts';

/**
 * Pictures of the server (`<img src="/api/workspaces/.../assets/file?...">`) are not `fetch` requests, and on a sub-path such as
 * `/kiln/demo/` an address starting with `/api/` would leave the demo. Setting `src` on an image is answered with the recorded bytes
 * as a data: URL instead. A picture nobody recorded keeps its address, so the browser shows its usual broken-image state.
 */
export function installImages(replay: Replay): void {
  if (typeof HTMLImageElement === 'undefined') return;
  const rewrite = (value: string): string => {
    const { path } = splitUrl(value);
    if (!path.startsWith('/api/')) return value;
    return replay.imageUrl(value) ?? value;
  };
  const proto = HTMLImageElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'src');
  if (descriptor?.set) {
    const { set } = descriptor;
    Object.defineProperty(proto, 'src', {
      ...descriptor,
      set(this: HTMLImageElement, value: string) {
        set.call(this, rewrite(String(value)));
      },
    });
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    if (name.toLowerCase() === 'src' && this instanceof HTMLImageElement) {
      return setAttribute.call(this, name, rewrite(String(value)));
    }
    return setAttribute.call(this, name, value);
  };
}
