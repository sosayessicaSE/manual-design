/**
 * Local API for the editor, served by the Vite dev server (localhost only):
 *   POST /api/capture        {url, width?, height?}   headless capture -> saves snapshots/<name>.json
 *   POST /api/capture/open   {url, width?, height?}   visible browser for pages that need a login
 *   POST /api/capture/take   {}                        snapshot the page showing in that browser
 *   GET  /api/info                                     {app: 'manual-design', root} so the MCP server knows it's this checkout
 *   GET  /api/snapshots                                list saved snapshots
 *   GET  /api/snapshots/:name                          one snapshot
 *   GET/PUT /api/edits/:name                           the edits made to a snapshot (read and written by the MCP server)
 * Requests from other origins are refused, so a web page can't drive the capture browser.
 */
import type { Plugin, ViteDevServer } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { capture, InteractiveCapture, Snapshot } from '../capture/capture';

const DIR = path.resolve('snapshots');
const safeName = (s: string) => s.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'snapshot';

function nameFor(snap: Snapshot) {
  const u = new URL(snap.url);
  return safeName(`${u.hostname}${u.pathname === '/' ? '' : u.pathname}`) + '-' + snap.capturedAt.slice(0, 19).replace(/[:T]/g, '-');
}

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  const s = Buffer.concat(chunks).toString('utf8'); return s ? JSON.parse(s) : {};
}
function send(res: ServerResponse, code: number, data: unknown) {
  res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data));
}
function sameOrigin(req: IncomingMessage) {
  // Browsers always send Origin on POST/PUT, so a request without one comes from a local
  // non-browser client (the MCP server, curl). Cross-site pages are still refused below.
  const origin = req.headers.origin; if (!origin) return true;
  try { const o = new URL(origin); return o.host === req.headers.host && ['localhost', '127.0.0.1', '[::1]'].includes(o.hostname); } catch { return false; }
}

export function manualDesignApi(): Plugin {
  const interactive = new InteractiveCapture();
  const save = (snap: Snapshot) => { mkdirSync(DIR, { recursive: true }); const name = nameFor(snap); writeFileSync(path.join(DIR, name + '.json'), JSON.stringify(snap)); return name; };
  return {
    name: 'manual-design-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        if (!sameOrigin(req)) return send(res, 403, { error: 'Cross-origin requests are not allowed' });
        const url = new URL(req.url, 'http://localhost');
        try {
          if (req.method === 'GET' && url.pathname === '/api/info') {
            // lets the MCP server check it's talking to this checkout, not another app on the port
            return send(res, 200, { app: 'manual-design', apiVersion: 1, root: process.cwd(), writable: true });
          }
          if (req.method === 'POST' && url.pathname === '/api/capture') {
            const b = await body(req); const snap = await capture(String(b.url), { width: b.width, height: b.height });
            return send(res, 200, { name: save(snap), title: snap.title, elements: snap.elements.length });
          }
          if (req.method === 'POST' && url.pathname === '/api/capture/open') {
            const b = await body(req); await interactive.start(String(b.url), b.width, b.height); return send(res, 200, { ok: true });
          }
          if (req.method === 'POST' && url.pathname === '/api/capture/take') {
            const snap = await interactive.take(); return send(res, 200, { name: save(snap), title: snap.title, elements: snap.elements.length });
          }
          if (req.method === 'POST' && url.pathname === '/api/capture/close') { await interactive.close(); return send(res, 200, { ok: true }); }
          if (req.method === 'GET' && url.pathname === '/api/snapshots') {
            const list = existsSync(DIR) ? readdirSync(DIR).filter(f => f.endsWith('.json') && !f.endsWith('.edits.json'))
              .map(f => ({ name: f.slice(0, -5), mtime: statSync(path.join(DIR, f)).mtimeMs })).sort((a, b) => b.mtime - a.mtime) : [];
            return send(res, 200, list);
          }
          const m = url.pathname.match(/^\/api\/(snapshots|edits)\/([^/]+)$/);
          if (m) {
            const name = safeName(decodeURIComponent(m[2]));
            const file = path.join(DIR, m[1] === 'edits' ? `${name}.edits.json` : `${name}.json`);
            if (req.method === 'GET') { if (!existsSync(file)) return send(res, m[1] === 'edits' ? 200 : 404, m[1] === 'edits' ? { edits: [] } : { error: 'Not found' }); res.setHeader('content-type', 'application/json'); return res.end(readFileSync(file)); }
            if (req.method === 'PUT' && m[1] === 'edits') { const b = await body(req); mkdirSync(DIR, { recursive: true }); writeFileSync(file, JSON.stringify(b, null, 2)); return send(res, 200, { ok: true }); }
          }
          return send(res, 404, { error: 'Unknown endpoint' });
        } catch (e: any) { return send(res, 500, { error: String(e?.message ?? e) }); }
      });
    },
  };
}
