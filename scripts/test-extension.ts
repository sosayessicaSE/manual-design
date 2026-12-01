/**
 * End-to-end check of the browser extension in a real Chromium (npm run test:extension).
 * Serves a fixture "signed-in" page, clicks "Design this page" (through the service worker's
 * capture function), and checks: the live page is untouched, sign-in-only images are inlined,
 * the editor opens the page, edits are kept in IndexedDB, and Save uploads to the app's capture API.
 */
import { chromium } from 'playwright-core';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// A test copy of the built extension. A real toolbar click grants activeTab on that tab; a script
// can't click the toolbar, so the copy gets host access to the fixture server instead.
const EXT = mkdtempSync(path.join(tmpdir(), 'md-ext-build-'));
cpSync(path.resolve('dist-extension'), EXT, { recursive: true });
const manifest = JSON.parse(readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*']; // localhost = the "other domain" CDN, as if the user allowed reading site stylesheets
writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(manifest));
const FIX = path.resolve('tests/fixtures');
const exe = process.env.MD_CHROMIUM_PATH || (process.platform === 'linux' ? '/opt/pw-browsers/chromium' : undefined);
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// --- fixture site: overview page + an image that needs the session cookie
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const site = http.createServer((req, res) => {
  const url = new URL(req.url!, 'http://x');
  if (url.pathname === '/cdn.css') { // cross-origin stylesheet without CORS headers, like Stripe's CDN
    res.setHeader('content-type', 'text/css'); return res.end('@font-face{font-family:CdnFont;src:url(cdn-font.woff2) format("woff2")}#cdnhero{font-family:CdnFont;min-height:min(30svh,9999px);background:url(cdn-bg.png)}');
  }
  if (url.pathname === '/cdn-font.woff2') { // fonts load with CORS for the page's origin only
    res.setHeader('access-control-allow-origin', SITE); res.setHeader('content-type', 'font/woff2'); return res.end(Buffer.from('wOF2fakefontdata'));
  }
  if (url.pathname === '/private.png') {
    if (!/session=ok/.test(req.headers.cookie ?? '')) { res.statusCode = 403; return res.end('sign in'); }
    res.setHeader('content-type', 'image/png'); return res.end(PNG);
  }
  if (url.pathname === '/overview') {
    const html = readFileSync(path.join(FIX, 'overview.html'), 'utf8').replace('<title>', '<title>').replace('<input value="typed" id="q">', '<input value="typed" id="q"><input type="password" id="pw" value="hunter2"><img id="priv" src="/private.png" width="40" height="40" alt="avatar"><style>@layer base{body{font-size:15px}}</style><link rel="stylesheet" href="CDN/cdn.css"><section id="cdnhero">cdn</section><section id="hero" style="height:50vh;background:#eee">hero</section><p id="para">Some text with <span id="inl">an inline span</span> inside.</p><video id="vid" src="/media/promo.mp4" poster="/media/poster.webp"></video><iframe id="tracker" src="/track" width="0" height="0"></iframe><div id="banner" style="position:fixed;bottom:0;left:0;width:200px;height:30px;background:#000;color:#fff">cookies</div><div style="height:2000px"></div>');
    res.setHeader('content-type', 'text/html'); return res.end(html.replace('CDN/', `http://localhost:${(site.address() as any).port}/`));
  }
  const f = path.join(FIX, path.basename(url.pathname));
  // body font-size comes only from an @layer rule (as on github.com), which the extension page's injected body font would beat
  try { let body: Buffer | string = readFileSync(f); if (f.endsWith('fixture.css')) body = body.toString().replace('font:14px system-ui;', 'font-family:system-ui;'); res.setHeader('content-type', f.endsWith('.css') ? 'text/css' : f.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream'); res.end(body); }
  catch { res.statusCode = 404; res.end(); }
});
// --- mock Manual Design app (the capture API the extension saves to)
const received: any[] = [];
const app = http.createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*'); res.setHeader('access-control-allow-headers', 'content-type'); res.setHeader('access-control-allow-methods', 'POST, PUT');
  if (req.method === 'OPTIONS') return res.end();
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  received.push({ method: req.method, path: req.url, origin: req.headers.origin, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
  res.setHeader('content-type', 'application/json');
  if (req.method === 'POST' && req.url === '/api/captures') return res.end(JSON.stringify({ id: 'abc123', editorUrl: '/editor.html?capture=abc123' }));
  res.end(JSON.stringify({ ok: true }));
});
await new Promise<void>(r => site.listen(0, '127.0.0.1', r));
await new Promise<void>(r => app.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${(site.address() as any).port}`, APP = `http://127.0.0.1:${(app.address() as any).port}`;

const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'md-ext-')), {
  executablePath: exe, headless: true, viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
try {
  const page = await ctx.newPage();
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  await ctx.addCookies([{ name: 'session', value: 'ok', url: SITE }]);

  await page.goto(SITE + '/overview');
  await page.evaluate(() => scrollTo(0, 300));
  const before = await page.evaluate(() => document.documentElement.outerHTML);
  const live = await page.evaluate(() => ({ cw: document.documentElement.clientWidth, ch: document.documentElement.clientHeight, font: getComputedStyle(document.body).fontSize + ' ' + getComputedStyle(document.body).fontFamily }));

  const editorP = ctx.waitForEvent('page', { timeout: 20000 }); editorP.catch(() => {});
  // what a toolbar click does (activeTab can't be granted by a synthetic click, so call it directly)
  const name = await sw.evaluate(async (u: string) => {
    const [tab] = await chrome.tabs.query({ url: u + '/*' });
    return (globalThis as any).__mdCaptureTab(tab);
  }, SITE);
  check(typeof name === 'string' && name.startsWith('127.0.0.1-overview-'), `captured into IndexedDB as "${name}"`);

  const after = await page.evaluate(() => document.documentElement.outerHTML.replace(/<div id="__manual_design_toast__"[^>]*>.*?<\/div>/, ''));
  check(after === before, 'live page DOM is unchanged after capture');
  check(await page.evaluate(() => !!document.querySelector('canvas#c') && (document.getElementById('q') as HTMLInputElement).value === 'live value'), 'live canvas and typed input are untouched');
  check(await page.evaluate(() => scrollY) === 300, 'scroll position restored');

  const editor = await editorP;
  await editor.waitForLoadState();
  check(editor.url().startsWith(`chrome-extension://${extId}/editor.html?s=`), 'editor opened from the extension');
  await editor.waitForFunction(() => !!(window as any).__md?.doc?.querySelector('h1'), null, { timeout: 15000 });
  const info = await editor.evaluate(() => {
    const md = (window as any).__md; const d: Document = md.doc;
    return {
      h1: d.querySelector('h1')?.textContent, elements: md.snap.elements.length, source: md.snap.source,
      input: d.getElementById('q')?.getAttribute('value'), pw: d.getElementById('pw')?.getAttribute('value'),
      canvasImg: !!d.querySelector('img[src^="data:image/png"][data-md-id]'), scripts: d.querySelectorAll('script').length,
      priv: d.getElementById('priv')?.getAttribute('src')?.slice(0, 22), invite: d.querySelector('button')?.getAttribute('onclick'),
      captureHidden: (document.getElementById('captureForm') as HTMLElement).hidden, sendShown: !(document.getElementById('sendBtn') as HTMLElement).hidden,
      viewport: md.snap.viewport,
      hero: d.getElementById('hero')!.getBoundingClientRect().height,
      bannerTop: d.getElementById('banner')!.getBoundingClientRect().top,
      vid: d.getElementById('vid')?.getAttribute('src'), poster: d.getElementById('vid')?.getAttribute('poster'),
      cdnHero: d.getElementById('cdnhero')!.getBoundingClientRect().height, cdnInlined: !!d.querySelector('style[data-md-href$="/cdn.css"]'), cdnBg: d.querySelector('style[data-md-href$="/cdn.css"]')?.textContent?.includes('/cdn-bg.png")'),
      cdnFont: /url\("data:font\/woff2;base64,/.test(d.querySelector('style[data-md-href$="/cdn.css"]')?.textContent ?? ''),
      tracker: !!d.getElementById('tracker'), pin: !!d.querySelector('style[data-md-pin]'),
      bodyFont: getComputedStyle(d.body).fontSize + ' ' + getComputedStyle(d.body).fontFamily,
      bodyFontUnpinned: (() => { d.querySelector('style[data-md-pin]')!.setAttribute('media', 'not all'); const v = getComputedStyle(d.body).fontSize; d.querySelector('style[data-md-pin]')!.removeAttribute('media'); return v; })(),
    };
  });
  check(info.h1 === 'Overview' && info.elements > 10, `editor shows the page (${info.elements} elements)`);
  check(info.source === 'extension' && info.viewport.w === live.cw, `snapshot uses the tab's layout width without the scrollbar (${info.viewport.w} = ${live.cw})`);
  check(Math.abs(info.hero - live.ch / 2) < 1, `50vh stays half the captured viewport (${info.hero}px)`);
  check(Math.abs(info.bannerTop - (live.ch - 30)) < 1, `fixed bottom banner stays where it was on screen (top ${info.bannerTop})`);
  check(info.vid === SITE + '/media/promo.mp4' && info.poster === SITE + '/media/poster.webp', 'video src and poster are absolute');
  check(info.cdnInlined && !!info.cdnBg && Math.abs(info.cdnHero - Math.round(live.ch * 0.3)) < 1, `cross-site stylesheet is copied and its svh frozen (${info.cdnHero}px)`);
  check(info.cdnFont, 'web font from a CDN (CORS only for the site) is embedded in the copy');
  check(!info.tracker, 'invisible tracking iframes are dropped');
  check(info.pin && info.bodyFont === live.font && info.bodyFontUnpinned !== '15px', `site's @layer body font survives in the extension editor (${info.bodyFont}; live ${live.font}; without the pin: ${info.bodyFontUnpinned})`);
  check(info.input === 'live value', 'typed input value is frozen into the copy');
  check(info.pw === null, 'password field value is not copied');
  check(info.canvasImg, 'canvas drawn content is kept as an image');
  check(info.scripts === 0 && info.invite === null, 'scripts and inline handlers are stripped');
  check(info.priv === 'data:image/png;base64,', 'image that needs the sign-in cookie is inlined');
  check(info.captureHidden && info.sendShown, 'extension toolbar: no server capture, shows Save to Manual Design');

  // move the h1 by 40px with the shared drag pipeline, then check IndexedDB has the edit
  await editor.evaluate(async () => {
    const md = (window as any).__md; const d: Document = md.doc;
    const ifr = document.getElementById('page')!.getBoundingClientRect(); const r = d.querySelector('h1')!.getBoundingClientRect();
    const sc = ifr.width / d.documentElement.clientWidth;
    const x = ifr.left + (r.left + r.width / 2) * sc, y = ifr.top + (r.top + r.height / 2) * sc;
    md.down(x, y, 'mouse'); for (let i = 1; i <= 10; i++) md.move(x + 4 * i * sc, y, 'mouse'); md.up('mouse');
    await new Promise(r => setTimeout(r, 600));
  });
  const saved = await editor.evaluate((n: string) => (window as any).__md.backend.getEdits(n), name);
  check(saved.edits.length >= 1 && saved.edits[0].tx > 20 && saved.edits[0].ty === 0, `edit kept in this browser (moved ${Math.round(saved.edits[0]?.tx)}px right)`);
  check(received.length === 0, 'nothing was sent anywhere before saving');
  // inline elements must move too (translate doesn't apply to inline boxes)
  const inlineMove = await editor.evaluate(async () => {
    const md = (window as any).__md; const d: Document = md.doc; const el = d.getElementById('inl')!;
    const x0 = el.getBoundingClientRect().left;
    const ifr = document.getElementById('page')!.getBoundingClientRect(); const r = el.getBoundingClientRect();
    const sc = ifr.width / d.documentElement.clientWidth;
    const x = ifr.left + (r.left + r.width / 2) * sc, y = ifr.top + (r.top + r.height / 2) * sc;
    md.down(x, y, 'mouse'); for (let i = 1; i <= 10; i++) md.move(x + 5 * i * sc, y, 'mouse'); md.up('mouse');
    return el.getBoundingClientRect().left - x0;
  });
  check(inlineMove > 20, `dragging an inline span moves it (${Math.round(inlineMove)}px)`);

  const sent = await editor.evaluate(async (server: string) => { const md = (window as any).__md; return md.sendToApp(md.snap, md.editsDoc(), server); }, APP);
  check(sent.editorUrl === APP + '/editor.html?capture=abc123', 'Save returns the app\'s editor link');
  const post = received.find(r => r.method === 'POST'), put = received.find(r => r.method === 'PUT');
  check(post?.path === '/api/captures' && post.body.snapshot?.format === 'manual-design-snapshot', 'Save uploads the snapshot to POST /api/captures');
  check(put?.path === '/api/captures/abc123/edits' && put.body.edits.length === 2, 'Save uploads the edits to PUT /api/captures/:id/edits');

  // restricted page: friendly error, no editor tab
  const blank = await ctx.newPage(); await blank.goto('chrome://version'); await blank.bringToFront();
  const err = await sw.evaluate(async () => { const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); try { await (globalThis as any).__mdCaptureTab(tab); return ''; } catch (e: any) { return e.message; } });
  check(/can't be captured/.test(err), 'browser pages give a clear error');

  check(/'wasm-unsafe-eval'/.test(manifest.content_security_policy?.extension_pages ?? ''), 'extension CSP lets MediaPipe compile its WASM (camera)');
  // camera page assets are bundled (MediaPipe WASM must load from the extension, not a CDN)
  const wasm = await editor.evaluate(async () => (await fetch('/mediapipe/wasm/vision_wasm_internal.wasm')).ok);
  check(wasm, 'MediaPipe WASM is bundled in the extension');
} finally {
  await ctx.close(); site.close(); app.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll extension checks passed');
process.exit(failures ? 1 : 0);
