#!/usr/bin/env node
// Serves a folder under a URL prefix, to try the hosted demo the way GitHub Pages serves it (under a sub-path):
//   node scripts/demo-static/serve.mjs apps/web/dist-static-demo --prefix /kiln/demo/ --port 8090
//   open http://127.0.0.1:8090/kiln/demo/
// A request outside the prefix is a 404, like a site that has nothing there. Listens on 127.0.0.1 only. No dependencies.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/** The file a URL path names under `root` for a `prefix` (`/kiln/demo/`), or null when it is outside the prefix or outside the folder. */
export function fileFor(root, prefix, urlPath) {
  let path;
  try {
    path = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return null;
  }
  const bare = prefix.replace(/\/$/, '');
  if (path !== bare && !path.startsWith(prefix)) return null;
  const rest = path === bare ? '' : path.slice(prefix.length);
  const file = normalize(
    join(root, rest.endsWith('/') || rest === '' ? join(rest, 'index.html') : rest),
  );
  if (!file.startsWith(root)) return null;
  return file;
}

export function createStaticServer(root, prefix) {
  return createServer((req, res) => {
    const file = fileFor(root, prefix, req.url ?? '/');
    if (req.url === prefix.replace(/\/$/, '')) {
      res.writeHead(301, { location: prefix });
      return res.end();
    }
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const dir = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  if (!dir) {
    console.error('Usage: serve.mjs <folder> [--prefix /kiln/demo/] [--port 8090]');
    process.exit(2);
  }
  const prefix = (flag('--prefix', '/') ?? '/').replace(/\/?$/, '/');
  const port = Number(flag('--port', '8090'));
  createStaticServer(resolve(dir), prefix).listen(port, '127.0.0.1', () =>
    console.log(`http://127.0.0.1:${port}${prefix}  (Ctrl+C to stop)`),
  );
}
