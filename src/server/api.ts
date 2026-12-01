/**
 * The Manual Design capture API (v1), shared by the Vite dev server (local mode) and the
 * standalone cloud server (cloud mode). Full reference: docs/capture-api.md.
 *
 *   GET  /api/config                       {mode, version, limits, features}
 *   GET  /api/info                         {app, apiVersion, mode, writable, root (local only)}
 *   POST /api/captures   {url, width?, height?}   capture a URL with the server's headless browser
 *   POST /api/captures   {snapshot}               store a capture made elsewhere (extension, MCP)
 *   GET  /api/captures/:id                 the Snapshot
 *   GET  /api/captures/:id/edits           the EditsDoc ({edits: []} when none yet)
 *   PUT  /api/captures/:id/edits           replace the EditsDoc (stored as sent)
 *   GET  /api/captures                     list (local mode only)
 *   POST /api/capture/open|take|close      visible-browser sign-in flow (local mode only)
 *
 * PR #4's paths stay as aliases: POST /api/capture, GET /api/snapshots[/:id], GET/PUT /api/edits/:id.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CaptureService, InteractiveCapture, BusyError } from '../capture/capture';
import { NetGuard, BlockedUrlError } from '../capture/netguard';
import { validateSnapshot, validateEdits, LIMITS, Snapshot } from '../capture/format';
import { CaptureStore, newCaptureId, safeId } from './store';

export type Mode = 'local' | 'cloud';

export interface ApiOptions {
  mode: Mode;
  store: CaptureStore;
  /** Defaults to a CaptureService with a guard matching the mode. */
  capturer?: Pick<CaptureService, 'capture'>;
  guard?: NetGuard;
  /** Captures (URL or upload) per client IP per hour in cloud mode. Default 30. */
  capturesPerHour?: number;
  /** Extra origins allowed to call the API from a browser (e.g. a separately hosted web app). */
  allowedOrigins?: string[];
  /** Browser extension ids allowed to upload; empty = any extension. */
  extensionIds?: string[];
  /** Use X-Forwarded-For for the client IP (only behind a trusted proxy). */
  trustProxy?: boolean;
  /** Public base URL used to build absolute editor links, e.g. https://manual.design. */
  publicUrl?: string;
}

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function readBody(req: IncomingMessage, max: number): Promise<any> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new HttpError(413, `Request too large (limit ${Math.round(max / 1024 / 1024)} MB)`);
    chunks.push(c as Buffer);
  }
  const s = Buffer.concat(chunks).toString('utf8');
  if (!s) return {};
  try { return JSON.parse(s); } catch { throw new HttpError(400, 'Body must be JSON'); }
}
function send(res: ServerResponse, code: number, data: unknown) {
  res.statusCode = code; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(data));
}
function sendRaw(res: ServerResponse, buf: Buffer) {
  res.statusCode = 200; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(buf);
}

type Caller = 'same-origin' | 'extension' | 'no-origin' | 'allowed-origin';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Simple per-key token bucket. */
class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private perHour: number, private burst = Math.max(3, Math.ceil(perHour / 6))) {}
  take(key: string): number | null {
    const now = Date.now(); const rate = this.perHour / 3_600_000;
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + (now - b.at) * rate); b.at = now;
    if (this.buckets.size > 10_000) this.buckets.clear();
    if (b.tokens < 1) { this.buckets.set(key, b); return Math.ceil((1 - b.tokens) / rate / 1000); }
    b.tokens -= 1; this.buckets.set(key, b); return null;
  }
}

export function createApi(o: ApiOptions) {
  const local = o.mode === 'local';
  const guard = o.guard ?? new NetGuard({ allowPrivate: local });
  const capturer = o.capturer ?? new CaptureService({ guard, source: local ? 'local' : 'cloud', concurrency: Number(process.env.MD_CONCURRENCY) || 2 });
  const interactive = local ? new InteractiveCapture() : null;
  const limiter = new RateLimiter(o.capturesPerHour ?? 30);
  const allowed = new Set((o.allowedOrigins ?? []).map(s => s.replace(/\/$/, '')));

  function caller(req: IncomingMessage): Caller | null {
    const host = req.headers.host ?? '';
    // local mode: refuse DNS-rebinding (a page on evil.com resolving to 127.0.0.1)
    if (local && !LOCAL_HOSTS.includes(host.replace(/:\d+$/, ''))) return null;
    const origin = req.headers.origin;
    if (!origin) return 'no-origin'; // non-browser client (MCP server, CLI). Browsers always send Origin on POST/PUT.
    if (/^(chrome|moz|safari-web)-extension:\/\//.test(origin)) {
      const id = origin.replace(/^[a-z-]+:\/\//, '').replace(/\/$/, '');
      return !o.extensionIds?.length || o.extensionIds.includes(id) ? 'extension' : null;
    }
    if (allowed.has(origin)) return 'allowed-origin';
    try { const u = new URL(origin); if (u.host === host && (!local || LOCAL_HOSTS.includes(u.hostname))) return 'same-origin'; } catch {}
    return null;
  }
  const clientIp = (req: IncomingMessage) => (o.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
  const editorUrl = (id: string) => `${o.publicUrl?.replace(/\/$/, '') ?? ''}/editor.html?capture=${encodeURIComponent(id)}`;
  const summary = (id: string, s: Snapshot) => ({ id, name: id, title: s.title, url: s.url, elements: s.elements.length, capturedAt: s.capturedAt, source: s.source, editorUrl: editorUrl(id) });

  async function save(snap: Snapshot) {
    const id = newCaptureId(snap.url);
    await o.store.put(id, snap);
    return summary(id, snap);
  }
  function rateLimit(req: IncomingMessage, res: ServerResponse) {
    if (local) return false;
    const wait = limiter.take(clientIp(req));
    if (wait === null) return false;
    res.setHeader('retry-after', String(wait));
    send(res, 429, { error: `Too many captures. Try again in ${wait < 120 ? wait + ' seconds' : Math.ceil(wait / 60) + ' minutes'}.` });
    return true;
  }
  function normalizeUrl(raw: unknown) {
    const url = String(raw ?? '').trim();
    if (!url) throw new HttpError(400, 'Paste a URL to capture');
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : 'https://' + url; // "getcultiva.com" -> https://getcultiva.com
  }
  async function captureUrl(b: any) {
    const width = Math.round(Number(b.width) || 1440), height = Math.round(Number(b.height) || 900);
    if (width < 320 || width > 2560 || height < 320 || height > 2000) throw new HttpError(400, 'width must be 320-2560 and height 320-2000');
    return capturer.capture(normalizeUrl(b.url), { width, height });
  }

  return async function handle(req: IncomingMessage, res: ServerResponse, next?: () => void): Promise<void> {
    if (!req.url?.startsWith('/api/')) { if (next) return next(); return send(res, 404, { error: 'Not found' }); }
    const who = caller(req);
    if (!who) return send(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (who === 'allowed-origin') {
      res.setHeader('access-control-allow-origin', req.headers.origin!); res.setHeader('vary', 'origin');
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT'); res.setHeader('access-control-allow-headers', 'content-type');
      if (req.method === 'OPTIONS') { res.statusCode = 204; return void res.end(); }
    }
    const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');
    const m = req.method;
    try {
      // lets a local client (the MCP server) check the server on this port is its own checkout
      if (m === 'GET' && path === '/api/info') {
        return send(res, 200, { app: 'manual-design', apiVersion: 1, mode: o.mode, writable: true, ...(local ? { root: process.cwd() } : {}) });
      }
      if (m === 'GET' && path === '/api/config') {
        return send(res, 200, { mode: o.mode, version: 1, limits: { maxSnapshotBytes: LIMITS.maxSnapshotBytes }, features: { signInCapture: local, list: local, upload: true } });
      }

      // ---- create a capture
      if (m === 'POST' && (path === '/api/captures' || path === '/api/capture')) {
        const b = await readBody(req, LIMITS.maxSnapshotBytes + 64 * 1024);
        if (b.snapshot !== undefined) {
          if (rateLimit(req, res)) return;
          let snap: Snapshot;
          try { snap = validateSnapshot(b.snapshot); } catch (e: any) { throw new HttpError(400, e.message); }
          return send(res, 201, await save(snap));
        }
        if (who === 'extension') throw new HttpError(403, 'Extensions can upload snapshots but not start server captures');
        b.url = normalizeUrl(b.url);
        const blocked = await guard.check(b.url); // refuse bad addresses before they cost quota
        if (blocked) throw new HttpError(400, `Can't capture this address: ${blocked}`);
        if (rateLimit(req, res)) return;
        return send(res, 201, await save(await captureUrl(b)));
      }

      // ---- list (local only; in the cloud an id is the key to a capture, so there is no index)
      if (m === 'GET' && (path === '/api/captures' || path === '/api/snapshots')) {
        if (!local) throw new HttpError(404, 'Unknown endpoint');
        return send(res, 200, await o.store.list());
      }

      // ---- sign-in flow (local only: it opens a window on this computer)
      if (m === 'POST' && path.startsWith('/api/capture/')) {
        if (!interactive || who === 'extension') throw new HttpError(404, 'Unknown endpoint');
        const b = await readBody(req, 64 * 1024);
        if (path === '/api/capture/open') { await interactive.start(String(b.url), b.width, b.height); return send(res, 200, { ok: true }); }
        if (path === '/api/capture/take') return send(res, 201, await save(await interactive.take()));
        if (path === '/api/capture/close') { await interactive.close(); return send(res, 200, { ok: true }); }
      }

      // ---- one capture and its edits
      let cm: { id: string; edits: boolean } | null = null;
      let hit = path.match(/^\/api\/captures\/([^/]+)(\/edits)?$/);
      if (hit) cm = { id: hit[1], edits: !!hit[2] };
      else if ((hit = path.match(/^\/api\/(snapshots|edits)\/([^/]+)$/))) cm = { id: hit[2], edits: hit[1] === 'edits' }; // PR #4 aliases
      if (cm) {
        let id = cm.id;
        try { id = decodeURIComponent(id); } catch { throw new HttpError(404, 'Capture not found'); }
        if (!id || safeId(id) !== id) throw new HttpError(404, 'Capture not found');
        if (!cm.edits) {
          if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
          const buf = await o.store.get(id); if (!buf) throw new HttpError(404, 'Capture not found');
          return sendRaw(res, buf);
        }
        if (m === 'GET') { const buf = await o.store.getEdits(id); return buf ? sendRaw(res, buf) : send(res, 200, { snapshot: id, edits: [] }); }
        if (m === 'PUT') {
          if (!(await o.store.exists(id))) throw new HttpError(404, 'Capture not found');
          let doc;
          try { doc = validateEdits(await readBody(req, 4 * 1024 * 1024)); } catch (e: any) { if (e instanceof HttpError) throw e; throw new HttpError(400, e.message); }
          await o.store.putEdits(id, { ...doc, snapshot: id });
          return send(res, 200, { ok: true, updatedAt: doc.updatedAt });
        }
        throw new HttpError(405, 'Method not allowed');
      }
      throw new HttpError(404, 'Unknown endpoint');
    } catch (e: any) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof BlockedUrlError) return send(res, 400, { error: e.message });
      if (e instanceof BusyError) { res.setHeader('retry-after', '30'); return send(res, 503, { error: e.message }); }
      const msg = String(e?.message ?? e).split('\n')[0];
      if (/^(Not a valid URL|Only http|Could not load|Can't capture|.* answered with HTTP|The capture took|This page is too large)/.test(msg)) return send(res, 422, { error: msg });
      console.error('[api]', req.method, path, e);
      return send(res, 500, { error: local ? msg : 'Something went wrong while capturing. Try again.' });
    }
  };
}
