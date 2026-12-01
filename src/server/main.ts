/**
 * Standalone Manual Design server: the built web app (dist/) plus the capture API.
 *
 *   npm run build && npm start              cloud mode on :8080 (strict network guard, rate limits)
 *   npm run start:local                    local mode (like `npm run dev`, but production build)
 *
 * Environment: PORT, HOST, MD_MODE, MD_SNAPSHOT_DIR, MD_PUBLIC_URL, MD_CAPTURES_PER_HOUR,
 * MD_CONCURRENCY, MD_RETENTION_DAYS, MD_ALLOWED_ORIGINS, MD_EXTENSION_IDS, MD_TRUST_PROXY,
 * MD_CHROMIUM_PATH, MD_CHROMIUM_ARGS. See docs/capture-api.md.
 */
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createApi, Mode } from './api';
import { FileStore } from './store';

const env = process.env;
const mode: Mode = env.MD_MODE === 'local' || process.argv.includes('--local') ? 'local' : 'cloud';
const port = Number(env.PORT) || 8080;
const host = env.HOST ?? (mode === 'local' ? 'localhost' : '0.0.0.0');
const list = (s?: string) => s?.split(',').map(x => x.trim()).filter(Boolean);
const store = new FileStore(path.resolve(env.MD_SNAPSHOT_DIR ?? 'snapshots'));
const api = createApi({
  mode, store,
  publicUrl: env.MD_PUBLIC_URL,
  capturesPerHour: Number(env.MD_CAPTURES_PER_HOUR) || 30,
  allowedOrigins: list(env.MD_ALLOWED_ORIGINS),
  extensionIds: list(env.MD_EXTENSION_IDS),
  trustProxy: env.MD_TRUST_PROXY === '1',
});

const DIST = path.resolve(env.MD_DIST_DIR ?? 'dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream',
};
// the editor shows untrusted captured HTML in a sandboxed iframe (no scripts); keep the app itself locked down too
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
};

async function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
  let p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(DIST, path.normalize(p));
  if (!file.startsWith(DIST + path.sep)) { res.statusCode = 403; return res.end(); }
  try {
    const st = await stat(file); if (!st.isFile()) throw new Error();
    res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    res.setHeader('cache-control', p.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.end(req.method === 'HEAD' ? undefined : await readFile(file));
  } catch { res.statusCode = 404; res.setHeader('content-type', 'text/plain'); res.end('Not found'); }
}

const server = createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  if (req.url === '/healthz') { res.setHeader('content-type', 'text/plain'); return res.end('ok'); }
  if (req.url?.startsWith('/api/')) return void api(req, res);
  void serveStatic(req, res);
});
server.requestTimeout = 120_000;
server.listen(port, host, () => console.log(`Manual Design (${mode} mode) on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`));

// cloud captures are temporary: delete ones nobody has opened or edited for MD_RETENTION_DAYS (default 30)
const days = Number(env.MD_RETENTION_DAYS ?? (mode === 'cloud' ? 30 : 0));
if (days > 0) {
  const prune = () => store.prune(days * 86_400_000).then(n => n && console.log(`Removed ${n} captures older than ${days} days`)).catch(e => console.error('prune', e));
  prune(); setInterval(prune, 6 * 3_600_000).unref();
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { server.close(); process.exit(0); });
