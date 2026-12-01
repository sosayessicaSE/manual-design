/**
 * Manual Design extension service worker: "Design this page".
 * Captures the current tab exactly as the user sees it (signed-in pages, localhost, dev builds),
 * stores the snapshot in this browser's IndexedDB and opens it in the bundled editor.
 * Nothing is uploaded: the page only leaves the browser if the user presses "Save to Manual Design".
 */
import { flattenInPage } from '../capture/flatten';
import type { Snapshot } from '../capture/capture';
import { fetchImagesInPage, prepareInPage, removeToastInPage, restoreScrollInPage, toastInPage } from './inPage';
import { idbPut, snapshotName } from './db';
import { fontFaceUrls, freezeViewportUnitsInHtml, inlineStylesheetLinks, replaceCssUrls } from '../capture/cssFreeze';

const MAX_IMAGES = 300, MAX_FONTS = 40, MAX_FONT_BYTES = 12_000_000;

async function run<A extends unknown[], R>(tabId: number, func: (...args: A) => R | Promise<R>, ...args: A): Promise<R> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: func as any, args: args as any });
  if (!res) throw new Error('The page did not answer');
  return res.result as R;
}

function blobToDataUrl(b: Blob): Promise<string> {
  // FileReader isn't available in service workers: encode by hand
  return b.arrayBuffer().then(buf => {
    const bytes = new Uint8Array(buf); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${b.type || 'image/png'};base64,${btoa(bin)}`;
  });
}

/** Second chance for images the page couldn't read (its CSP or CORS): fetch them from the extension. */
async function fetchRemaining(urls: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(urls.map(async u => {
    try {
      const r = await fetch(u, { credentials: 'omit', signal: AbortSignal.timeout(10000) }); if (!r.ok) return;
      const b = await r.blob(); if (!b.type.startsWith('image/') || b.size > 3_000_000) return;
      out[u] = await blobToDataUrl(b);
    } catch { /* keep the absolute URL */ }
  }));
  return out;
}

export function inlineImages(html: string, images: Record<string, string>): string {
  for (const [src, data] of Object.entries(images)) html = html.split(`src="${src.replace(/&/g, '&amp;')}"`).join(`src="${data}"`);
  return html;
}

function canCapture(url = ''): boolean {
  return /^(https?|file):/.test(url) && !/^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/.test(url);
}

async function badge(tabId: number, text: string, color = '#1f2937', title?: string) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  if (title !== undefined) await chrome.action.setTitle({ tabId, title }).catch(() => {});
}

/** Capture one tab into IndexedDB. Returns the snapshot name. */
export async function captureTab(tab: chrome.tabs.Tab, opts: { openEditor?: boolean } = {}): Promise<string> {
  const tabId = tab.id!;
  if (!canCapture(tab.url)) {
    await badge(tabId, '!', '#b42318', 'Manual Design can\'t capture this kind of page (browser pages, the Web Store). Open a website and try again.');
    throw new Error('This page can\'t be captured: ' + (tab.url || 'unknown page'));
  }
  await badge(tabId, '…', '#1f2937', 'Capturing this page…');
  try {
    await run(tabId, toastInPage, 'Manual Design: capturing this page…', 'busy').catch(() => {});
    const view = await run(tabId, prepareInPage);
    await run(tabId, removeToastInPage).catch(() => {}); // keep our toast out of the snapshot
    let res;
    try { res = await run(tabId, flattenInPage); }
    finally { await run(tabId, restoreScrollInPage, view.scrollX, view.scrollY).catch(() => {}); }
    const urls = res.imageUrls.slice(0, MAX_IMAGES);
    const images = await run(tabId, fetchImagesInPage, urls).catch(() => ({} as Record<string, string>));
    Object.assign(images, await fetchRemaining(urls.filter(u => !images[u])));
    // cross-origin stylesheets the page wouldn't let us read: works for CDNs that allow CORS, and for
    // every site once the user allows "read site stylesheets" in the options (optional host access)
    const css = await inlineStylesheetLinks(res.html, async u => {
      const r = await fetch(u, { credentials: 'omit', signal: AbortSignal.timeout(10000) }); return r.ok ? r.text() : null;
    });
    // web fonts: the copy is opened from the extension, which a font CDN's CORS rules don't allow,
    // so read them from inside the page (where they already loaded) and embed them
    const fontUrls = fontFaceUrls(css.html).slice(0, MAX_FONTS);
    const fonts = await run(tabId, fetchImagesInPage, fontUrls, 'font' as const).catch(() => ({} as Record<string, string>));
    let fontBytes = 0;
    for (const [u, d] of Object.entries(fonts)) { fontBytes += d.length; if (fontBytes > MAX_FONT_BYTES) delete fonts[u]; }
    const html = freezeViewportUnitsInHtml(replaceCssUrls(inlineImages(css.html, images), fonts), view.w, view.h);
    const capturedAt = new Date().toISOString();
    const url = tab.url!;
    const snap: Snapshot & { source: 'extension' } = {
      format: 'manual-design-snapshot', version: 1, source: 'extension',
      url, title: res.title || tab.title || url, capturedAt,
      viewport: { w: view.w, h: view.h }, docWidth: res.docWidth, docHeight: res.docHeight,
      html, elements: res.elements,
    };
    const name = snapshotName(url, capturedAt);
    await idbPut('snapshots', name, snap);
    await idbPut('index', name, { name, title: snap.title, url, capturedAt });
    await badge(tabId, '', undefined, 'Design this page');
    await run(tabId, toastInPage, 'Opened in Manual Design', 'done').catch(() => {});
    if (opts.openEditor !== false) await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html?s=' + encodeURIComponent(name)), index: tab.index + 1, openerTabId: tabId });
    return name;
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    await badge(tabId, '!', '#b42318', 'Capture failed: ' + msg);
    await run(tabId, toastInPage, 'Manual Design could not capture this page: ' + msg, 'error').catch(() => {});
    throw e;
  }
}

chrome.action.onClicked.addListener(tab => { captureTab(tab).catch(e => console.warn('[manual-design]', e)); });

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'design-this-page', title: 'Design this page', contexts: ['page', 'frame', 'selection', 'image', 'link'] });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'design-this-page' && tab) captureTab(tab).catch(e => console.warn('[manual-design]', e));
});

(globalThis as any).__mdCaptureTab = captureTab; // test hook (scripts/test-extension.ts)
