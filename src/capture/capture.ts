/**
 * Site capture (Node side). Opens a URL in a real browser, waits for it to render, and turns it
 * into a static, self-contained snapshot the editor can open full-screen.
 *
 * Uses the user's installed Chrome (or Edge) through playwright-core, so there's no extra browser
 * download. Set MD_CHROMIUM_PATH to use a specific browser binary.
 */
import { chromium, Browser, BrowserContext, Page } from 'playwright-core';
import { flattenInPage } from './flatten';
import { freezeViewportUnitsInHtml } from './cssFreeze';
import { Snapshot, CaptureSource, toSnapshot, LIMITS } from './format';
import { NetGuard } from './netguard';
import { EgressProxy, BLOCKED_HEADER } from './egressProxy';
import { absolutizeMedia, settleAnimations, freezeMedia, inlineStylesheetsAndFonts, contentHeight, Fetcher, loadedFontFaces, toUsedFaces } from './fidelity';
import path from 'node:path';

export type { Snapshot } from './format';

export interface CaptureOptions {
  width?: number; height?: number; waitMs?: number; inlineImages?: boolean;
  /** When set, every request the page makes (and every inlined image) must pass this guard. */
  guard?: NetGuard;
  source?: CaptureSource;
  /** Overall time limit for the capture in ms (default 60s). */
  timeoutMs?: number;
}

export function assertCaptureUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Not a valid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) URLs can be captured');
  return u;
}

type LaunchExtra = Pick<NonNullable<Parameters<typeof chromium.launch>[0]>, 'proxy' | 'args'>;
export async function launch(headless: boolean, userDataDir?: string, extra: LaunchExtra = {}): Promise<{ browser?: Browser; context: BrowserContext }> {
  const exe = process.env.MD_CHROMIUM_PATH;
  const attempts: Parameters<typeof chromium.launch>[0][] = exe ? [{ executablePath: exe }] : [{ channel: 'chrome' }, { channel: 'msedge' }, {}];
  let lastErr: unknown;
  for (const a of attempts) {
    try {
      if (userDataDir) return { context: await chromium.launchPersistentContext(userDataDir, { ...a, headless, viewport: null }) };
      const args = [...(process.env.MD_CHROMIUM_ARGS?.trim().split(/\s+(?=--)/).filter(Boolean) ?? []), ...(extra.args ?? [])];
      const browser = await chromium.launch({ ...a, headless, args, proxy: extra.proxy });
      return { browser, context: await browser.newContext() };
    } catch (e) { lastErr = e; }
  }
  throw new Error('Could not start Chrome or Edge for capture: ' + String((lastErr as Error)?.message ?? lastErr).split('\n')[0]);
}

/** Snapshot a page that is already open (used by the headless capture and the login flow). */
export async function snapshotPage(page: Page, opts: CaptureOptions = {}): Promise<Snapshot> {
  // layout size without a scrollbar, so the editor's fixed-width copy wraps exactly like the page did
  const vp = await page.evaluate(() => ({ width: document.documentElement.clientWidth || innerWidth, height: document.documentElement.clientHeight || innerHeight }));
  await page.evaluate(async () => { await (document as any).fonts?.ready; });
  // scroll through the page so lazy-loaded images and scroll-triggered sections render, then back to the top
  await page.evaluate(async () => {
    const step = innerHeight * 0.7, start = Date.now();
    for (let y = 0; y < document.documentElement.scrollHeight && Date.now() - start < 12000; y += step) { scrollTo(0, y); await new Promise(r => setTimeout(r, 220)); }
    scrollTo(0, document.documentElement.scrollHeight); await new Promise(r => setTimeout(r, 400));
    scrollTo(0, 0); await new Promise(r => setTimeout(r, 500));
  });
  // bundlers (esbuild/tsx) may wrap functions with a __name helper that doesn't exist in the page
  await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
  await page.evaluate(settleAnimations);
  await page.waitForTimeout(300);
  const url = page.url();
  const ctx = page.context();
  const fetcher: Fetcher = async src => {
    if (opts.guard && await opts.guard.check(src)) return null;
    const r = await ctx.request.get(src, { timeout: 10000, headers: { referer: url } });
    if (!r.ok()) return null;
    return { type: r.headers()['content-type']?.split(';')[0] ?? '', body: await r.body() };
  };
  const usedFaces = toUsedFaces(await page.evaluate(loadedFontFaces).catch(() => []));
  // videos, WebGL canvases and iframes come out blank in static HTML: freeze what they show
  await freezeMedia(page).catch(() => 0);
  await page.evaluate(absolutizeMedia);
  // flatten a copy of the live page: run in the page, which mutates its DOM (static snapshot)
  const res = await page.evaluate(flattenInPage);
  let html = res.html;
  if (opts.inlineImages !== false) {
    // inline images as data URLs (fetched with the page's cookies) so the snapshot works offline
    let total = html.length;
    await Promise.all(res.imageUrls.slice(0, 300).map(async src => {
      try {
        const r = await fetcher(src);
        if (!r || !r.type.startsWith('image/')) return;
        const body = r.body; if (body.length > 3_000_000) return;
        if ((total += body.length * 1.37) > LIMITS.maxSnapshotBytes * 0.7) return; // keep the absolute URL past the size budget
        html = html.split(`src="${src.replace(/&/g, '&amp;')}"`).join(`src="data:${r.type};base64,${body.toString('base64')}"`);
      } catch { /* keep the absolute URL */ }
    }));
    // fonts and stylesheets on CDNs without CORS headers would be blocked in the editor
    html = (await inlineStylesheetsAndFonts(html, src => fetcher(src).catch(() => null), Math.min(10_000_000, Math.max(0, LIMITS.maxSnapshotBytes * 0.95 - total)), usedFaces)).html;
  }
  // the editor frame is as tall as the page: freeze vh/vw to this viewport (values only; see cssFreeze.ts).
  // Runs after stylesheet inlining so CDN sheets are frozen too.
  html = freezeViewportUnitsInHtml(html, vp.width, vp.height);
  res.docHeight = contentHeight(res.elements, vp.width, res.docHeight);
  res.docWidth = Math.min(res.docWidth, vp.width * 2); // off-canvas tracks inflate scrollWidth
  if (html.length > LIMITS.maxSnapshotBytes) throw new Error('This page is too large to capture');
  return toSnapshot(res, { url, viewport: { w: vp.width, h: vp.height }, html, source: opts.source });
}

/** Close popups a page tries to open during capture. */
function blockPopups(context: BrowserContext) {
  context.on('page', p => { p.on('popup', pop => { pop.close().catch(() => {}); }); });
}

/** Load a URL in a fresh page of `context` and snapshot it. */
async function captureIn(context: BrowserContext, u: URL, opts: CaptureOptions): Promise<Snapshot> {
  const page = await context.newPage();
  await page.setViewportSize({ width: opts.width ?? 1440, height: opts.height ?? 900 });
  const resp = await page.goto(u.href, { waitUntil: 'networkidle', timeout: 30000 }).catch(async e => {
    // https redirect into the private network: the egress proxy refused the CONNECT
    if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_BLOCKED_BY_CLIENT/.test(String(e))) throw new Error(`Can't capture ${u.host}: it redirects to a private or local address`);
    if (/ERR_NAME_NOT_RESOLVED/.test(String(e))) throw new Error(`Could not load ${u.href} (that address doesn't exist)`);
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {}); return null;
  });
  const blocked = resp?.headers()[BLOCKED_HEADER];
  if (blocked) throw new Error(`Can't capture ${u.host}: it redirects to a blocked address (${decodeURIComponent(blocked)})`);
  await page.waitForTimeout(opts.waitMs ?? 600);
  if (page.url().startsWith('chrome-error:') || page.url() === 'about:blank') throw new Error(`Could not load ${u.href} (the site didn't respond or blocked us)`);
  if (resp && resp.status() >= 400) throw new Error(`${u.host} answered with HTTP ${resp.status()}`);
  return await snapshotPage(page, opts);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took longer than ${Math.round(ms / 1000)}s`)), ms); })]).finally(() => clearTimeout(t));
}

export class BusyError extends Error {}

/**
 * Server-side capture service: one shared headless browser, a fresh isolated context per capture
 * (no cookies or storage shared between users), a concurrency limit and a short queue. All browser
 * traffic goes through an EgressProxy that refuses private addresses, unless the guard allows them
 * (local mode).
 */
export class CaptureService {
  private browser?: Promise<Browser>;
  private proxy?: EgressProxy;
  private running = 0;
  private queue: (() => void)[] = [];
  constructor(private o: { guard: NetGuard; concurrency?: number; maxQueue?: number; source?: CaptureSource; userAgent?: string } ) {}

  get stats() { return { running: this.running, queued: this.queue.length }; }

  private async getBrowser() {
    if (!this.browser) {
      this.browser = (async () => {
        let extra: LaunchExtra = {};
        if (!this.o.guard.allowPrivate) {
          this.proxy ??= await new EgressProxy(this.o.guard).start();
          // no UDP around the proxy (WebRTC), no QUIC; everything else is forced through the proxy
          extra = { proxy: this.proxy.playwrightProxy, args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'] };
        }
        return launch(true, undefined, extra);
      })().then(({ browser }) => {
        browser!.on('disconnected', () => { this.browser = undefined; });
        return browser!;
      }).catch(e => { this.browser = undefined; throw e; });
    }
    return this.browser;
  }

  private async slot() {
    if (this.running < (this.o.concurrency ?? 2)) { this.running++; return; }
    if (this.queue.length >= (this.o.maxQueue ?? 8)) throw new BusyError('The capture service is busy. Try again in a minute.');
    await new Promise<void>(r => this.queue.push(r)); // running count is handed over by release()
  }
  private release() { const next = this.queue.shift(); if (next) next(); else this.running--; }

  async capture(rawUrl: string, opts: CaptureOptions = {}): Promise<Snapshot> {
    const u = assertCaptureUrl(rawUrl);
    await this.o.guard.assert(u.href);
    await this.slot();
    let context: BrowserContext | undefined;
    try {
      const browser = await this.getBrowser();
      context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, userAgent: this.o.userAgent, viewport: { width: opts.width ?? 1440, height: opts.height ?? 900 }, proxy: this.proxy?.playwrightProxy });
      blockPopups(context);
      return await withTimeout(captureIn(context, u, { ...opts, guard: this.o.guard, source: opts.source ?? this.o.source }), opts.timeoutMs ?? 60000, 'The capture');
    } finally {
      await context?.close().catch(() => {});
      this.release();
    }
  }

  async close() { const b = await this.browser?.catch(() => undefined); this.browser = undefined; await b?.close(); await this.proxy?.close(); this.proxy = undefined; }
}

/** One-shot headless capture of a public (or local, no-login) page. */
export async function capture(rawUrl: string, opts: CaptureOptions = {}): Promise<Snapshot> {
  const u = assertCaptureUrl(rawUrl);
  if (opts.guard) { const svc = new CaptureService({ guard: opts.guard, concurrency: 1 }); try { return await svc.capture(u.href, opts); } finally { await svc.close(); } }
  const { browser, context } = await launch(true);
  try {
    blockPopups(context);
    return await captureIn(context, u, opts);
  } finally { await (browser ? browser.close() : context.close()); }
}

/**
 * Login flow: open a visible browser window (with a persistent profile, so sign-ins are
 * remembered), let the user sign in and navigate, then snapshot whatever page is showing.
 */
export class InteractiveCapture {
  private context?: BrowserContext;
  constructor(private profileDir = path.resolve('.capture-profile')) {}
  get open() { return !!this.context; }
  async start(rawUrl: string, width = 1440, height = 900) {
    const u = assertCaptureUrl(rawUrl);
    if (!this.context) {
      const { context } = await launch(false, this.profileDir);
      this.context = context;
      context.on('close', () => { this.context = undefined; });
    }
    const page = this.context.pages()[0] ?? await this.context.newPage();
    await page.setViewportSize({ width, height });
    await page.goto(u.href, { waitUntil: 'domcontentloaded' });
  }
  async take(opts: CaptureOptions = {}): Promise<Snapshot> {
    if (!this.context) throw new Error('No capture browser is open');
    const pages = this.context.pages(); const page = pages[pages.length - 1];
    if (!page) throw new Error('The capture browser has no open page');
    // flattenInPage works on a copy of the DOM, but freezing videos/canvases swaps them in the live page
    const snap = await snapshotPage(page, opts);
    await page.reload().catch(() => {});
    return snap;
  }
  async close() { await this.context?.close(); this.context = undefined; }
}
