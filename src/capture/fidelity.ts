/**
 * Capture fidelity helpers, used by every capture producer (server and, in-page parts, the extension).
 *
 * Real sites lose things when frozen into static HTML:
 *  - videos (often MediaSource `blob:` URLs), WebGL canvases and third-party iframes come out
 *    blank: we replace each visible one with a screenshot of exactly what it showed (`freezeMedia`);
 *  - relative video/poster/source URLs break once the HTML is served from another origin
 *    (`absolutizeMedia`, in-page);
 *  - fonts and stylesheets on CDNs without CORS headers are blocked in the editor: we fetch them
 *    server-side and inline them as data URLs (`inlineStylesheetsAndFonts`);
 *  - scroll-triggered animations are caught half-way: we finish finite animations (`settleAnimations`).
 */
import type { Page } from 'playwright-core';

/** In-page: make media URLs absolute. Self-contained so it can be serialized into a page. */
export function absolutizeMedia(): void {
  const abs = (u: string) => { try { return new URL(u, document.baseURI).href; } catch { return u; } };
  document.querySelectorAll('video[src], audio[src], video source[src], audio source[src], track[src], embed[src], object[data]').forEach(e => {
    const attr = e.hasAttribute('src') ? 'src' : 'data'; const v = e.getAttribute(attr)!;
    if (!v.startsWith('blob:') && !v.startsWith('data:')) e.setAttribute(attr, abs(v));
  });
  document.querySelectorAll('video[poster]').forEach(v => v.setAttribute('poster', abs(v.getAttribute('poster')!)));
}

/** In-page: jump finite CSS/Web animations to their end state (counters, fade-ins, slide-ins). */
export function settleAnimations(): void {
  for (const a of (document as any).getAnimations?.() ?? []) {
    try { const t = a.effect?.getComputedTiming?.(); if (t && t.iterations !== Infinity && t.endTime !== Infinity) a.finish(); } catch { /* ignore */ }
  }
}

const MAX_SHOTS = 30;

/**
 * Server-side: screenshot every visible <video>, <canvas> and <iframe> on its own (everything else
 * hidden, transparent background) and swap it for an <img> of that frame. Must run before flattening.
 * Returns how many elements were frozen.
 */
export async function freezeMedia(page: Page): Promise<number> {
  const count = await page.evaluate((max: number) => {
    const vw = document.documentElement.clientWidth;
    const els = Array.from(document.querySelectorAll('video, canvas, iframe')) as HTMLElement[];
    let n = 0;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width < 24 || r.height < 24 || r.width * r.height > 4096 * 4096 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      if (r.right + scrollX < 0 || r.left + scrollX > vw + 50 || r.top + scrollY > 40000) continue; // off-canvas carousels etc.
      if (el.closest('[data-md-shot]')) continue;
      el.setAttribute('data-md-shot', String(n++));
      if (n >= max) break;
    }
    return n;
  }, MAX_SHOTS);
  if (!count) return 0;
  const shots: Record<string, string> = {};
  const style = await page.addStyleTag({ content: 'html.md-shooting, html.md-shooting * { visibility:hidden !important; caret-color:transparent !important } html.md-shooting, html.md-shooting body { background:transparent !important } html.md-shooting [data-md-shot-now], html.md-shooting [data-md-shot-now] * { visibility:visible !important }' });
  try {
    await page.evaluate(() => document.documentElement.classList.add('md-shooting'));
    for (let i = 0; i < count; i++) {
      const loc = page.locator(`[data-md-shot="${i}"]`);
      try {
        // bring it into view and clip to the visible part. No fullPage screenshots: those resize the
        // viewport, which resets scroll-triggered sections and clears WebGL canvases.
        const box = await loc.evaluate(e => {
          e.setAttribute('data-md-shot-now', '');
          e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
          const r = e.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = innerHeight;
          const x0 = Math.max(0, r.left), x1 = Math.min(vw, r.right), y0 = Math.max(0, r.top), y1 = Math.min(vh, r.bottom);
          return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, ox: x0 - r.left, oy: y0 - r.top, full: x0 === r.left && y0 === r.top && x1 === r.right && y1 === r.bottom };
        });
        if (box.w < 8 || box.h < 8) continue;
        await page.waitForTimeout(60);
        const png = await page.screenshot({ omitBackground: true, timeout: 8000, animations: 'allow', clip: { x: box.x, y: box.y, width: box.w, height: box.h } });
        if (png.length < 3_000_000) shots[i] = JSON.stringify({ src: 'data:image/png;base64,' + png.toString('base64'), ox: box.ox, oy: box.oy, full: box.full });
      } catch { /* leave the element as it is */ }
      finally { await loc.evaluate(e => e.removeAttribute('data-md-shot-now')).catch(() => {}); }
    }
  } finally {
    await page.evaluate(() => { document.documentElement.classList.remove('md-shooting'); scrollTo(0, 0); }).catch(() => {});
    await style.evaluate(s => (s as Element).remove()).catch(() => {});
  }
  await page.evaluate((shots: Record<string, string>) => {
    document.querySelectorAll('[data-md-shot]').forEach(el => {
      const raw = shots[el.getAttribute('data-md-shot')!]; el.removeAttribute('data-md-shot');
      if (!raw) return;
      const { src, ox, oy, full } = JSON.parse(raw) as { src: string; ox: number; oy: number; full: boolean };
      // layout size, not the on-screen rect: an ancestor transform (scale) would otherwise apply twice
      const r = el.getBoundingClientRect();
      const lw = (el as HTMLElement).offsetWidth || r.width, lh = (el as HTMLElement).offsetHeight || r.height;
      const img = document.createElement('img');
      img.src = src; img.alt = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '';
      if (el.id) img.id = el.id;
      const cls = el.getAttribute('class'); if (cls) img.setAttribute('class', cls);
      // keep the element's own positioning, pin the size it rendered at
      img.setAttribute('style', `${el.getAttribute('style') ?? ''};width:${lw}px!important;height:${lh}px!important;${full ? 'object-fit:fill!important;' : `object-fit:none!important;object-position:${ox}px ${oy}px!important;`}max-width:none!important;max-height:none!important;display:${getComputedStyle(el).display === 'inline' ? 'inline-block' : getComputedStyle(el).display}`);
      img.setAttribute('data-md-frozen', el.tagName.toLowerCase());
      // tag-specific CSS (video.x {...}) no longer matches an <img>: carry over what affects how it looks
      const ecs = getComputedStyle(el);
      for (const p of ['mix-blend-mode', 'filter', 'clip-path', 'mask-image', '-webkit-mask-image', 'border-radius', 'opacity', 'position', 'top', 'left', 'right', 'bottom', 'transform', 'z-index'])
        { const v = ecs.getPropertyValue(p); if (v && v !== 'none' && v !== 'normal' && v !== 'auto') img.style.setProperty(p, v); }
      el.replaceWith(img);
    });
    // iframes we didn't freeze are invisible trackers/consent frames: drop them
    document.querySelectorAll('iframe').forEach(f => { const r = f.getBoundingClientRect(); if (r.width < 24 || r.height < 24 || getComputedStyle(f).visibility === 'hidden') f.remove(); });
  }, shots);
  return Object.keys(shots).length;
}

/** family (lowercase) -> set of "weight style" the page actually loaded. */
export type UsedFaces = Map<string, Set<string>>;

const weightRange = (v: string): [number, number] => {
  const n = v.trim().split(/\s+/).map(t => Number(t) || (t === 'bold' ? 700 : 400));
  return [n[0], n[n.length - 1]];
};
/** face is FontFace "weight style" from the page ("400 normal", or "1 1000 normal" for variable fonts). */
export function faceMatches(face: string, weight: string, style: string) {
  const parts = face.trim().split(/\s+/);
  const fs = parts.pop()!;
  const [a0, a1] = weightRange(parts.join(' ') || '400'), [b0, b1] = weightRange(weight);
  const okW = a0 <= b1 && b0 <= a1; // ranges overlap
  const okS = (fs === 'normal') === (style === 'normal');
  return okW && okS;
}

/** In-page: the font faces the page actually loaded, as [family, "weight style"] pairs. */
export function loadedFontFaces(): [string, string][] {
  const out: [string, string][] = [];
  (document as any).fonts?.forEach((f: any) => { if (f.status === 'loaded') out.push([f.family.replace(/^["']|["']$/g, '').toLowerCase(), `${f.weight} ${f.style}`]); });
  return out;
}

export function toUsedFaces(pairs: [string, string][]): UsedFaces | undefined {
  if (!pairs.length) return undefined;
  const m: UsedFaces = new Map();
  for (const [fam, face] of pairs) { if (!m.has(fam)) m.set(fam, new Set()); m.get(fam)!.add(face); }
  return m;
}

export type Fetcher = (url: string) => Promise<{ type: string; body: Buffer } | null>;

const FONT_TYPES: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject' };
const decodeAttr = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const absCss = (css: string, base: string) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, u) => {
  if (u.startsWith('data:') || u.startsWith('#')) return m;
  try { return `url("${new URL(u, base).href}")`; } catch { return m; }
});

/**
 * Server-side, on the flattened HTML: replace stylesheets the page couldn't read (cross-origin
 * <link>s) with inline <style>, then inline every font referenced by @font-face as a data URL.
 * Stays within `budget` bytes of added data; anything past it keeps its absolute URL.
 */
export async function inlineStylesheetsAndFonts(html: string, fetch: Fetcher, budget = 8_000_000, usedFaces?: UsedFaces): Promise<{ html: string; sheets: number; fonts: number }> {
  let sheets = 0, fonts = 0, used = 0;
  // 1. cross-origin stylesheets
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]).filter(t => /\brel=["']?[^"'>]*stylesheet/i.test(t));
  await Promise.all(links.map(async tag => {
    const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1]; if (!href) return;
    const url = decodeAttr(href);
    const r = await fetch(url).catch(() => null);
    if (!r || !/css|text\/plain/.test(r.type) || r.body.length > 2_000_000) return;
    const media = tag.match(/\bmedia=["']([^"']+)["']/i)?.[1];
    const css = absCss(r.body.toString('utf8'), url).replace(/<\/style/gi, '<\\/style');
    html = html.split(tag).join(`<style${media ? ` media="${media}"` : ''} data-md-from="${href}">${css}</style>`);
    sheets++;
  }));
  // 2. fonts: per @font-face rule inline ONE file (woff2 preferred), only for faces the page used
  const blocks = [...new Set(html.match(/@font-face\s*\{[^}]*\}/gi) ?? [])];
  const norm = (f: string) => f.trim().replace(/^["']|["']$/g, '').toLowerCase();
  const wanted = blocks.map(block => {
    const family = norm(block.match(/font-family\s*:\s*([^;}]+)/i)?.[1] ?? '');
    if (usedFaces && !usedFaces.has(family)) return null;
    const weight = block.match(/font-weight\s*:\s*([^;}]+)/i)?.[1]?.trim() ?? '400';
    const style = (block.match(/font-style\s*:\s*([^;}]+)/i)?.[1]?.trim() ?? 'normal').split(/\s/)[0];
    const faces = usedFaces?.get(family);
    if (faces && faces.size && ![...faces].some(f => faceMatches(f, weight, style))) return null;
    const srcs = [...block.matchAll(/url\(\s*["']?(https?:[^"')]+)["']?\s*\)/gi)].map(m => m[1]);
    const pick = srcs.find(u => /\.woff2(\?|#|$)/i.test(u)) ?? srcs.find(u => /\.woff(\?|#|$)/i.test(u)) ?? srcs[0];
    return pick ? { block, pick } : null;
  }).filter(Boolean) as { block: string; pick: string }[];
  // used faces first in page order; the budget decides where to stop
  for (const { block, pick } of wanted.slice(0, 250)) {
    const r = await fetch(decodeAttr(pick)).catch(() => null);
    if (!r || r.body.length > 1_500_000) continue;
    if (used + r.body.length * 1.37 > budget) continue;
    const ext = pick.split(/[?#]/)[0].split('.').pop()!.toLowerCase();
    const type = FONT_TYPES[ext] ?? (r.type.includes('font') ? r.type : /octet-stream/.test(r.type) ? 'font/woff2' : '');
    if (!type) continue;
    used += r.body.length * 1.37;
    const fmt = { 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'truetype', 'font/otf': 'opentype' }[type] ?? '';
    const data = `url("data:${type};base64,${r.body.toString('base64')}")${fmt ? ` format("${fmt}")` : ''}`;
    // replace the whole src list so the browser can't pick a (blocked) http fallback first
    const rebuilt = block.replace(/src\s*:[^;}]*(;|(?=\}))/i, `src:${data}$1`);
    html = html.split(block).join(rebuilt);
    fonts++;
  }
  return { html, sheets, fonts };
}

/**
 * Height of the real content: the lowest visible element that overlaps the viewport horizontally.
 * Off-canvas carousels and huge hidden-overflow tracks inflate scrollHeight/scrollWidth (Apple's
 * home page reports 16667px for ~6000px of content), which would leave a long blank tail.
 */
export function contentHeight(elements: { x: number; y: number; w: number; h: number; tag: string }[], viewportW: number, fallback: number): number {
  let bottom = 0;
  for (const e of elements) {
    if (e.x >= viewportW || e.x + e.w <= 0 || e.h > 30000 || e.tag === 'html' || e.tag === 'body') continue;
    bottom = Math.max(bottom, e.y + e.h);
  }
  return bottom > 0 ? Math.min(fallback, Math.ceil(bottom)) : fallback;
}
