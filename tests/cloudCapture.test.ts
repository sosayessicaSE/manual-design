/**
 * End-to-end cloud capture with a real headless Chromium against a local fixture site.
 * The "public" site is served on 127.0.0.2 as site.test (the guard is told 127.0.0.2 is public);
 * a separate "internal" server on 127.0.0.1 stands in for localhost / cloud metadata. The page
 * embeds and redirects to the internal server: it must never receive a request.
 * Skips when no Chromium is available (set MD_CHROMIUM_PATH).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CaptureService } from '../src/capture/capture';
import { NetGuard, isPrivateAddress } from '../src/capture/netguard';

const exe = process.env.MD_CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : '');
const FIX = path.resolve('tests/fixtures');

describe.skipIf(!exe)('cloud capture in a real browser', () => {
  let server: Server, internal: Server, port = 0, iport = 0, svc: CaptureService;
  const hits: string[] = [], internalHits: string[] = [];
  beforeAll(async () => {
    internal = createServer((req, res) => { internalHits.push(String(req.url)); res.setHeader('content-type', 'image/svg+xml'); res.end('<svg xmlns="http://www.w3.org/2000/svg"/>'); });
    await new Promise<void>(r => internal.listen(0, '127.0.0.1', r));
    iport = (internal.address() as any).port;
    server = createServer((req, res) => {
      hits.push(`${req.headers.host}${req.url}`);
      if (req.url === '/') {
        const html = readFileSync(path.join(FIX, 'overview.html'), 'utf8')
          .replace('</main>', `<img id="leak" src="http://127.0.0.1:${iport}/img" alt="internal"><img src="http://localhost:${iport}/img2"><iframe src="http://127.0.0.1:${iport}/frame"></iframe>
            <script>fetch('http://127.0.0.1:${iport}/fetch').catch(()=>{}); new Image().src='http://site.test:${port}/redirect';</script></main>`);
        res.setHeader('content-type', 'text/html'); return res.end(html);
      }
      if (req.url === '/media') {
        res.setHeader('content-type', 'text/html');
        return res.end(`<!doctype html><html><head><title>Media</title><link rel="stylesheet" href="http://cdn.test:${port}/cdn.css"></head><body style="margin:0;height:1200px">
          <h1 class="brand">Hello</h1>
          <video id="v" src="/clip.mp4" poster="/fixture-poster.svg" width="320" height="180"></video>
          <canvas id="gl" width="200" height="100"></canvas>
          <div style="width:9000px;height:40px;position:relative;left:-100px;overflow:visible"><div style="position:absolute;left:5000px;top:0;width:100px;height:20000px">offscreen track</div></div>
          <script>const g=document.getElementById('gl').getContext('webgl',{preserveDrawingBuffer:false});g.clearColor(1,0,0,1);g.clear(g.COLOR_BUFFER_BIT);</script>
        </body></html>`);
      }
      if (req.url === '/cdn.css') { res.setHeader('content-type', 'text/css'); return res.end(`@font-face{font-family:Brand;src:url(fonts/brand.woff2) format("woff2")} .brand{font-family:Brand,serif;color:rgb(1,2,3)}`); }
      if (req.url === '/fonts/brand.woff2') { res.setHeader('content-type', 'font/woff2'); return res.end(Buffer.from('wOF2fakefontbytes')); }
      if (req.url === '/fixture-poster.svg') { res.setHeader('content-type', 'image/svg+xml'); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#0a7"/></svg>'); }
      if (req.url === '/redirect') { res.statusCode = 302; res.setHeader('location', `http://127.0.0.1:${iport}/redirected`); return res.end(); }
      if (req.url === '/missing') { res.statusCode = 404; return res.end('nope'); }
      const f = path.join(FIX, path.basename(req.url!));
      if (existsSync(f)) { res.setHeader('content-type', f.endsWith('.css') ? 'text/css' : 'image/svg+xml'); return res.end(readFileSync(f)); }
      res.statusCode = 404; res.end();
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.2', r));
    port = (server.address() as any).port;
    process.env.MD_CHROMIUM_PATH = exe;
    process.env.MD_CHROMIUM_ARGS = '--no-sandbox';
    const guard = new NetGuard({ ports: [80, 443, port, iport], resolver: async h => (h === 'site.test' || h === 'cdn.test' ? ['127.0.0.2'] : ['127.0.0.1']),
      isPrivate: ip => ip !== '127.0.0.2' && isPrivateAddress(ip) });
    svc = new CaptureService({ guard, source: 'cloud' });
  });
  afterAll(async () => { await svc?.close(); server?.close(); internal?.close(); });

  it('captures the page and blocks requests to internal addresses', async () => {
    const snap = await svc.capture(`http://site.test:${port}/`, { width: 1280, height: 800 });
    expect(snap).toMatchObject({ format: 'manual-design-snapshot', source: 'cloud', title: 'Overview · Fixture', viewport: { w: 1280, h: 800 } });
    expect(snap.elements.length).toBeGreaterThan(10);
    expect(snap.html).toContain('data-md-id');
    expect(snap.html).not.toContain('<script');
    expect(snap.html).toContain('.kpi strong'); // inline style kept
    expect(hits.some(h => h.startsWith('site.test') && h.endsWith('/fixture.css'))).toBe(true);
    expect(internalHits).toEqual([]); // the internal server was never reached: not by img, iframe, fetch, nor a redirect
  }, 60000);

  it('freezes video and WebGL, inlines cross-origin stylesheets and fonts, and ignores off-canvas height', async () => {
    const snap = await svc.capture(`http://site.test:${port}/media`, { width: 1280, height: 800 });
    expect(snap.html).toMatch(/<img[^>]+data-md-frozen="video"/);
    expect(snap.html).toMatch(/<img[^>]+data-md-frozen="canvas"/);
    expect(snap.html).not.toMatch(/<video/);
    expect(snap.html).toMatch(/\.brand\s*\{[^}]*font-family:\s*Brand/);
    expect(snap.html).toMatch(/data-md-from="http:\/\/cdn\.test:\d+\/cdn\.css"/);
    expect(snap.html).toMatch(/url\("data:font\/woff2;base64,/);
    expect(snap.html).not.toContain('<link rel="stylesheet"');
    expect(snap.docHeight).toBeLessThan(2000); // not the 20000px off-canvas track
  }, 60000);

  it('refuses redirects into the private network and error pages', async () => {
    await expect(svc.capture(`http://site.test:${port}/redirect`)).rejects.toThrow(/redirects to a blocked address/);
    await expect(svc.capture(`http://site.test:${port}/missing`)).rejects.toThrow(/HTTP 404/);
    await expect(svc.capture(`http://127.0.0.1:${iport}/`)).rejects.toThrow(/private or local/);
    await expect(svc.capture(`http://localhost:${iport}/`)).rejects.toThrow(/local address/);
    expect(internalHits).toEqual([]);
  }, 60000);

  it('runs captures in parallel with isolated browser contexts', async () => {
    const snaps = await Promise.all([1, 2, 3].map(() => svc.capture(`http://site.test:${port}/`)));
    expect(snaps.map(s => s.title)).toEqual(Array(3).fill('Overview · Fixture'));
  }, 90000);
});
