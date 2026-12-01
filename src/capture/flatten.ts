/**
 * Runs INSIDE the captured page (Playwright page.evaluate, or the extension's chrome.scripting). Turns the live, rendered page into a
 * static, self-contained HTML snapshot plus an index of every visible element.
 * Kept free of imports/closures so Playwright can serialize it.
 */
export interface CapturedElement {
  id: number; parent: number | null; tag: string;
  /** Page coordinates (scroll-independent) at capture time. */
  x: number; y: number; w: number; h: number;
  /** Short human label: text, alt, aria-label, or class name. */
  label: string;
  display: string;
}
export interface FlattenResult {
  html: string; title: string; elements: CapturedElement[];
  docWidth: number; docHeight: number; imageUrls: string[];
}

export function flattenInPage(): FlattenResult {
  const abs = (u: string, base = document.baseURI) => { try { return new URL(u, base).href; } catch { return u; } };
  // the editor shows the whole page in one tall frame, so viewport units must be frozen to the capture viewport
  const vw = document.documentElement.clientWidth || innerWidth, vh = document.documentElement.clientHeight || innerHeight;
  const freezeVp = (css: string) => css.replace(/(?<![\w.-])(-?\d*\.?\d+)(s|l|d)?(vh|vw|vmin|vmax)\b/g, (_m, n, _k, u) => {
    const unit = u === 'vh' ? vh : u === 'vw' ? vw : u === 'vmin' ? Math.min(vw, vh) : Math.max(vw, vh);
    return `${Math.round(parseFloat(n) * unit) / 100}px`;
  });
  const fixCssUrlsRaw = (css: string, base: string) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => (u.startsWith('data:') ? m : `url("${abs(u, base)}")`));
  const fixCssUrls = (css: string, base: string) => freezeVp(fixCssUrlsRaw(css, base));

  // The live page is never changed (the browser extension runs this in the user's own tab):
  // ids are set just long enough to clone, then removed, and all freezing happens on the clone.
  // 1. stable ids on every element + element index from the live layout
  const elements: CapturedElement[] = [];
  let next = 1;
  const all = Array.from(document.body.querySelectorAll('*')) as HTMLElement[];
  const idOf = new Map<Element, number>();
  for (const el of all) { const id = next++; idOf.set(el, id); el.setAttribute('data-md-id', String(id)); }
  for (const el of all) {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none') continue;
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
    const label = (own || el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || (typeof el.className === 'string' ? el.className.split(' ')[0] : '') || '').slice(0, 60);
    elements.push({
      id: idOf.get(el)!, parent: el.parentElement && idOf.has(el.parentElement) ? idOf.get(el.parentElement)! : null,
      tag: el.tagName.toLowerCase(), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, label, display: cs.display,
    });
  }
  // mark stylesheet owners too (they may live in <head>), then clone and clean the live page again
  const sheets = Array.from(document.styleSheets);
  sheets.forEach((sh, i) => (sh.ownerNode as Element | null)?.setAttribute?.('data-md-sheet', String(i)));
  const root = document.documentElement.cloneNode(true) as HTMLElement;
  for (const el of all) el.removeAttribute('data-md-id');
  sheets.forEach(sh => (sh.ownerNode as Element | null)?.removeAttribute?.('data-md-sheet'));
  const twin = new Map<Element, Element>();
  root.querySelectorAll('[data-md-id]').forEach(c => { const live = all[Number(c.getAttribute('data-md-id')) - 1]; if (live) twin.set(live, c); });
  const q = <T extends Element>(sel: string) => Array.from(document.body.querySelectorAll<T>(sel)).map(l => [l, twin.get(l)] as const).filter((p): p is readonly [T, T] => !!p[1]);

  // 2. freeze dynamic state into attributes
  q<HTMLInputElement>('input').forEach(([l, c]) => { if (l.type === 'checkbox' || l.type === 'radio') { if (l.checked) c.setAttribute('checked', ''); else c.removeAttribute('checked'); } else if (l.type !== 'password' && l.type !== 'file') c.setAttribute('value', l.value); else c.removeAttribute('value'); });
  q<HTMLTextAreaElement>('textarea').forEach(([l, c]) => { c.textContent = l.value; });
  q<HTMLSelectElement>('select').forEach(([l, c]) => { const lo = Array.from(l.options); Array.from((c as HTMLSelectElement).options).forEach((o, i) => (lo[i]?.selected ? o.setAttribute('selected', '') : o.removeAttribute('selected'))); });
  q<HTMLCanvasElement>('canvas').forEach(([l, c]) => {
    try { const img = document.createElement('img'); img.src = l.toDataURL(); img.width = l.width; img.height = l.height; img.setAttribute('style', c.getAttribute('style') ?? ''); img.className = l.className; img.setAttribute('data-md-id', c.getAttribute('data-md-id') ?? ''); c.replaceWith(img); } catch { /* tainted canvas */ }
  });

  // 3. absolute URLs; images use the resolution actually shown
  const imageUrls = new Set<string>();
  q<HTMLImageElement>('img').forEach(([l, c]) => {
    const src = l.currentSrc || l.src; if (src) { c.setAttribute('src', abs(src)); if (!src.startsWith('data:')) imageUrls.add(abs(src)); }
    c.removeAttribute('srcset'); c.removeAttribute('sizes'); c.removeAttribute('loading');
  });
  root.querySelectorAll('picture source').forEach(s => s.remove());
  // video/audio/iframe sources and posters
  root.querySelectorAll('video[src], audio[src], source[src], track[src], iframe[src], embed[src]').forEach(e => e.setAttribute('src', abs(e.getAttribute('src')!)));
  root.querySelectorAll('video[poster]').forEach(e => e.setAttribute('poster', abs(e.getAttribute('poster')!)));
  // invisible frames are trackers/tag managers: drop them so the copy doesn't try to load them
  q<HTMLIFrameElement>('iframe').forEach(([l, c]) => { if (l.clientWidth < 2 || l.clientHeight < 2 || getComputedStyle(l).display === 'none') c.remove(); });
  // fixed elements (headers, cookie banners) stay where they were on screen, instead of pinning to the tall editor frame
  q<HTMLElement>('*').forEach(([l, c]) => {
    const cs = getComputedStyle(l); if (cs.position !== 'fixed' || cs.display === 'none') return;
    const r = l.getBoundingClientRect();
    // absolute is relative to the nearest positioned/transformed ancestor, so measure from it
    let p = l.parentElement, ox = -scrollX, oy = -scrollY;
    while (p) {
      const ps = getComputedStyle(p);
      if (ps.position !== 'static' || ps.transform !== 'none' || ps.filter !== 'none' || ps.contain.includes('paint')) {
        const pr = p.getBoundingClientRect(); ox = pr.left + p.clientLeft - p.scrollLeft; oy = pr.top + p.clientTop - p.scrollTop; break;
      }
      p = p.parentElement;
    }
    const st = (c as HTMLElement).style;
    st.setProperty('position', 'absolute', 'important'); st.setProperty('top', `${r.top - oy}px`, 'important'); st.setProperty('left', `${r.left - ox}px`, 'important');
    st.setProperty('bottom', 'auto', 'important'); st.setProperty('right', 'auto', 'important'); st.setProperty('width', `${r.width}px`, 'important'); st.setProperty('margin', '0', 'important');
  });
  root.querySelectorAll('[href]').forEach(e => e.setAttribute('href', abs(e.getAttribute('href')!)));
  root.querySelectorAll('[style]').forEach(e => e.setAttribute('style', fixCssUrls(e.getAttribute('style')!, document.baseURI)));
  root.querySelectorAll('svg use').forEach(u => { const h = u.getAttribute('href') ?? u.getAttribute('xlink:href'); if (h && !h.startsWith('#')) u.setAttribute('href', abs(h)); });

  // 4. inline readable stylesheets (keeps cascade order); unreadable cross-origin ones stay as <link>
  const cssOf = (sheet: CSSStyleSheet) => { try { return Array.from(sheet.cssRules).map(r => r.cssText).join('\n'); } catch { return null; } };
  sheets.forEach((sheet, i) => {
    const owner = root.querySelector(`[data-md-sheet="${i}"]`); if (!owner) return;
    owner.removeAttribute('data-md-sheet');
    const css = cssOf(sheet); if (css === null) return;
    const style = document.createElement('style');
    style.textContent = fixCssUrls(css, sheet.href ?? document.baseURI);
    const media = (sheet.ownerNode as HTMLLinkElement).media; if (media) style.setAttribute('media', media);
    owner.replaceWith(style);
  });
  root.querySelectorAll('[data-md-sheet]').forEach(e => e.removeAttribute('data-md-sheet'));
  // constructed stylesheets (CSS-in-JS, web frameworks) have no element: append them last, like the browser does
  const adopted = ((document as any).adoptedStyleSheets ?? []) as CSSStyleSheet[];
  for (const sheet of adopted) { const css = cssOf(sheet); if (css) { const s = document.createElement('style'); s.textContent = fixCssUrls(css, document.baseURI); root.querySelector('head')?.appendChild(s); } }

  // 5. strip behaviour: scripts, handlers, autoplay; keep it a pure static document
  root.querySelectorAll('script, noscript, link[rel="preload"], link[rel="modulepreload"], link[rel="prefetch"]').forEach(s => s.remove());
  for (const el of Array.from(root.querySelectorAll('*'))) {
    for (const a of Array.from(el.attributes)) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
  }
  root.querySelectorAll('video').forEach(v => { v.removeAttribute('autoplay'); v.setAttribute('preload', 'metadata'); });
  root.querySelectorAll('a[href]').forEach(a => a.setAttribute('data-md-href', a.getAttribute('href')!));

  // pin the body's font as rendered: extension pages get a browser-injected body font that would beat the site's @layer rules
  const bcs = getComputedStyle(document.body);
  const pin = document.createElement('style'); pin.setAttribute('data-md-pin', '');
  pin.textContent = `html body{font-family:${bcs.fontFamily};font-size:${bcs.fontSize}}`;
  root.querySelector('head')?.prepend(pin);

  const doc = document.documentElement;
  return {
    html: '<!doctype html>\n' + root.outerHTML, title: document.title, elements,
    docWidth: Math.max(doc.scrollWidth, document.body.scrollWidth), docHeight: Math.max(doc.scrollHeight, document.body.scrollHeight),
    imageUrls: Array.from(imageUrls),
  };
}
