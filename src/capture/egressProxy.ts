/**
 * Egress proxy for the cloud capture browser (Node only).
 *
 * The headless browser sends ALL its traffic (page, redirects, subresources, iframes, workers,
 * websockets) through this local proxy. For every connection the proxy resolves the host itself,
 * refuses private / loopback / metadata addresses (NetGuard), and connects to the vetted IP. That
 * covers redirects (each hop is a new proxy request) and DNS rebinding (the name is resolved once,
 * here), which request interception inside the browser can't.
 */
import { createServer, request as httpRequest, IncomingMessage, Server } from 'node:http';
import { connect, Socket } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { NetGuard } from './netguard';

export const BLOCKED_HEADER = 'x-manual-design-blocked';

export class EgressProxy {
  private server?: Server;
  readonly username = 'md';
  readonly password = randomBytes(18).toString('base64url');
  private sockets = new Set<Socket>();
  /** Requests refused, newest last (for errors and tests). */
  readonly blocked: { target: string; reason: string }[] = [];
  constructor(private guard: NetGuard, private timeoutMs = 30_000) {}

  get url() { const a = this.server?.address(); if (!a || typeof a === 'string') throw new Error('proxy not started'); return `http://127.0.0.1:${a.port}`; }
  get playwrightProxy() { return { server: this.url, username: this.username, password: this.password, bypass: '<-loopback>' }; }

  private authorized(req: IncomingMessage) {
    const h = String(req.headers['proxy-authorization'] ?? '');
    const want = Buffer.from('Basic ' + Buffer.from(`${this.username}:${this.password}`).toString('base64'));
    const got = Buffer.from(h);
    return got.length === want.length && timingSafeEqual(got, want);
  }
  private block(target: string, reason: string) { this.blocked.push({ target, reason }); if (this.blocked.length > 200) this.blocked.shift(); }

  async start() {
    if (this.server) return this;
    const server = createServer();
    server.on('connection', s => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });

    // plain http:// requests arrive in absolute form: GET http://host/path
    server.on('request', async (req, res) => {
      if (!this.authorized(req)) { res.writeHead(407, { 'proxy-authenticate': 'Basic realm="md"' }); return res.end(); }
      let u: URL;
      try { u = new URL(req.url!); if (u.protocol !== 'http:') throw new Error(); } catch { res.writeHead(400); return res.end(); }
      const port = Number(u.port) || 80;
      let ip: string;
      try { ip = await this.guard.resolveForConnect(u.hostname, port); }
      catch (e: any) { this.block(u.href, e.message); res.writeHead(403, { [BLOCKED_HEADER]: encodeURIComponent(e.message), 'content-type': 'text/plain' }); return res.end('Blocked by Manual Design: ' + e.message); }
      const headers = { ...req.headers }; delete headers['proxy-authorization']; delete headers['proxy-connection'];
      const up = httpRequest({ host: ip, port, method: req.method, path: u.pathname + u.search, headers: { ...headers, host: u.host }, timeout: this.timeoutMs }, upRes => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers); upRes.pipe(res);
      });
      up.on('timeout', () => up.destroy(new Error('timeout')));
      up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(up);
    });

    // https:// and wss:// arrive as CONNECT host:port
    server.on('connect', async (req, client: Socket, head: Buffer) => {
      client.on('error', () => {});
      if (!this.authorized(req)) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="md"\r\n\r\n'); return; }
      const m = String(req.url).match(/^\[?([^\]]+?)\]?:(\d+)$/);
      if (!m) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      let ip: string;
      try { ip = await this.guard.resolveForConnect(m[1], Number(m[2])); }
      catch (e: any) { this.block(req.url!, e.message); client.end(`HTTP/1.1 403 Forbidden\r\n${BLOCKED_HEADER}: ${encodeURIComponent(e.message)}\r\n\r\n`); return; }
      const up = connect({ host: ip, port: Number(m[2]), timeout: this.timeoutMs }, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) up.write(head);
        up.pipe(client); client.pipe(up);
      });
      up.setTimeout(this.timeoutMs, () => up.destroy());
      up.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
      client.on('close', () => up.destroy());
    });

    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    this.server = server;
    return this;
  }

  async close() {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>(r => (this.server ? this.server.close(() => r()) : r()));
    this.server = undefined;
  }
}
