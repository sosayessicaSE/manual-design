/**
 * Site capture (Node side). Opens a URL in a real browser, waits for it to render, and turns it
 * into a static, self-contained snapshot the editor can open full-screen.
 *
 * Uses the user's installed Chrome (or Edge) through playwright-core, so there's no extra browser
 * download. Set MD_CHROMIUM_PATH to use a specific browser binary.
 */
import { chromium, Browser, BrowserContext, Page } from 'playwright-core';
import { flattenInPage, CapturedElement } from './flatten';
import { freezeViewportUnitsInHtml } from './cssFreeze';
import path from 'node:path';

export interface Snapshot {
  format: 'manual-design-snapshot'; version: 1;
  url: string; title: string; capturedAt: string;
  viewport: { w: number; h: number };
  docWidth: number; docHeight: number;
  html: string;
  elements: CapturedElement[];
}

export interface CaptureOptions { width?: number; height?: number; waitMs?: number; inlineImages?: boolean }

export function assertCaptureUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Not a valid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) URLs can be captured');
  return u;
}

async function launch(headless: boolean, userDataDir?: string): Promise<{ browser?: Browser; context: BrowserContext }> {
  const exe = process.env.MD_CHROMIUM_PATH;
  const attempts: Parameters<typeof chromium.launch>[0][] = exe ? [{ executablePath: exe }] : [{ channel: 'chrome' }, { channel: 'msedge' }, {}];
  let lastErr: unknown;
  for (const a of attempts) {
    try {
      if (userDataDir) return { context: await chromium.launchPersistentContext(userDataDir, { ...a, headless, viewport: null }) };
      const browser = await chromium.launch({ ...a, headless });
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
  // scroll through the page so lazy-loaded images and sections render, then back to the top
  await page.evaluate(async () => {
    const step = innerHeight * 0.8;
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) { scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); }
    scrollTo(0, 0); await new Promise(r => setTimeout(r, 200));
  });
  const url = page.url();
  // bundlers (esbuild/tsx) may wrap functions with a __name helper that doesn't exist in the page
  await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
  // flatten a copy of the live page (the page itself is left untouched)
  const res = await page.evaluate(flattenInPage);
  let html = res.html;
  if (opts.inlineImages !== false) {
    // inline images as data URLs (fetched with the page's cookies) so the snapshot works offline
    const ctx = page.context();
    await Promise.all(res.imageUrls.slice(0, 300).map(async src => {
      try {
        const r = await ctx.request.get(src, { timeout: 10000 });
        if (!r.ok()) return;
        const type = r.headers()['content-type']?.split(';')[0] ?? 'image/png';
        if (!type.startsWith('image/')) return;
        const body = await r.body(); if (body.length > 3_000_000) return;
        html = html.split(`src="${src.replace(/&/g, '&amp;')}"`).join(`src="data:${type};base64,${body.toString('base64')}"`);
      } catch { /* keep the absolute URL */ }
    }));
  }
  // the editor frame is as tall as the page: freeze vh/vw to this viewport (values only; see cssFreeze.ts).
  // Run it after any step that inlines more CSS.
  html = freezeViewportUnitsInHtml(html, vp.width, vp.height);
  return {
    format: 'manual-design-snapshot', version: 1, url, title: res.title, capturedAt: new Date().toISOString(),
    viewport: { w: vp.width, h: vp.height }, docWidth: res.docWidth, docHeight: res.docHeight, html, elements: res.elements,
  };
}

/** One-shot headless capture of a public (or local, no-login) page. */
export async function capture(rawUrl: string, opts: CaptureOptions = {}): Promise<Snapshot> {
  const u = assertCaptureUrl(rawUrl);
  const { browser, context } = await launch(true);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: opts.width ?? 1440, height: opts.height ?? 900 });
    await page.goto(u.href, { waitUntil: 'networkidle', timeout: 45000 }).catch(async () => { await page.waitForLoadState('load'); });
    await page.waitForTimeout(opts.waitMs ?? 600);
    if (page.url().startsWith('chrome-error:')) throw new Error(`Could not load ${u.href} (network error or blocked)`);
    return await snapshotPage(page, opts);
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
    // flattenInPage works on a copy of the DOM, so the signed-in page stays as it is
    return snapshotPage(page, opts);
  }
  async close() { await this.context?.close(); this.context = undefined; }
}
