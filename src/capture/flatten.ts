/**
 * Runs INSIDE the captured page (via page.evaluate). Turns the live, rendered page into a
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
  const fixCssUrls = (css: string, base: string) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => (u.startsWith('data:') ? m : `url("${abs(u, base)}")`));

  // 1. stable ids on every element + element index from the live layout
  const elements: CapturedElement[] = [];
  let next = 1;
  const all = Array.from(document.body.querySelectorAll('*')) as HTMLElement[];
  const idOf = new Map<Element, number>();
  for (const el of all) { const id = next++; idOf.set(el, id); el.setAttribute('data-md-id', String(id)); }
  // opacity doesn't inherit in computed style, so check ancestors (closed menus, fade-in states)
  const transparent = new Map<Element, boolean>();
  const isTransparent = (el: Element | null): boolean => {
    if (!el || el === document.body) return false;
    let v = transparent.get(el);
    if (v === undefined) { v = getComputedStyle(el).opacity === '0' || isTransparent(el.parentElement); transparent.set(el, v); }
    return v;
  };
  for (const el of all) {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || isTransparent(el)) continue;
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
    const label = (own || el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || (typeof el.className === 'string' ? el.className.split(' ')[0] : '') || '').slice(0, 60);
    elements.push({
      id: idOf.get(el)!, parent: el.parentElement && idOf.has(el.parentElement) ? idOf.get(el.parentElement)! : null,
      tag: el.tagName.toLowerCase(), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, label, display: cs.display,
    });
  }

  // 2. freeze dynamic state into attributes
  document.querySelectorAll('input').forEach(i => { if (i.type === 'checkbox' || i.type === 'radio') { if (i.checked) i.setAttribute('checked', ''); else i.removeAttribute('checked'); } else i.setAttribute('value', i.value); });
  document.querySelectorAll('textarea').forEach(t => { t.textContent = t.value; });
  document.querySelectorAll('select').forEach(s => Array.from(s.options).forEach(o => (o.selected ? o.setAttribute('selected', '') : o.removeAttribute('selected'))));
  document.querySelectorAll('canvas').forEach(c => {
    try { const img = document.createElement('img'); img.src = c.toDataURL(); img.width = c.width; img.height = c.height; img.setAttribute('style', c.getAttribute('style') ?? ''); img.className = c.className; img.setAttribute('data-md-id', c.getAttribute('data-md-id') ?? ''); c.replaceWith(img); } catch { /* tainted canvas */ }
  });

  // 3. absolute URLs; images use the resolution actually shown
  const imageUrls = new Set<string>();
  document.querySelectorAll('img').forEach(img => {
    const src = img.currentSrc || img.src; if (src) { img.setAttribute('src', abs(src)); if (!src.startsWith('data:')) imageUrls.add(abs(src)); }
    img.removeAttribute('srcset'); img.removeAttribute('sizes'); img.removeAttribute('loading');
  });
  document.querySelectorAll('picture source').forEach(s => s.remove());
  document.querySelectorAll('[href]').forEach(e => e.setAttribute('href', abs(e.getAttribute('href')!)));
  document.querySelectorAll('[style]').forEach(e => e.setAttribute('style', fixCssUrls(e.getAttribute('style')!, document.baseURI)));
  document.querySelectorAll('svg use').forEach(u => { const h = u.getAttribute('href') ?? u.getAttribute('xlink:href'); if (h && !h.startsWith('#')) u.setAttribute('href', abs(h)); });

  // 4. inline readable stylesheets (keeps cascade order); unreadable cross-origin ones stay as <link>
  const sheets = Array.from(document.styleSheets);
  for (const sheet of sheets) {
    const owner = sheet.ownerNode as Element | null; if (!owner) continue;
    let css: string | null = null;
    try { css = Array.from(sheet.cssRules).map(r => r.cssText).join('\n'); } catch { css = null; }
    if (css === null) continue;
    const style = document.createElement('style');
    style.textContent = fixCssUrls(css, sheet.href ?? document.baseURI);
    const media = (owner as HTMLLinkElement).media; if (media) style.setAttribute('media', media);
    owner.replaceWith(style);
  }

  // 5. strip behaviour: scripts, handlers, autoplay; keep it a pure static document
  document.querySelectorAll('script, noscript, link[rel="preload"], link[rel="modulepreload"], link[rel="prefetch"]').forEach(s => s.remove());
  for (const el of Array.from(document.querySelectorAll('*'))) {
    for (const a of Array.from(el.attributes)) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
  }
  document.querySelectorAll('video').forEach(v => { v.removeAttribute('autoplay'); v.setAttribute('preload', 'metadata'); });
  document.querySelectorAll('a[href]').forEach(a => a.setAttribute('data-md-href', a.getAttribute('href')!));

  const doc = document.documentElement;
  return {
    html: '<!doctype html>\n' + doc.outerHTML, title: document.title, elements,
    docWidth: Math.max(doc.scrollWidth, document.body.scrollWidth), docHeight: Math.max(doc.scrollHeight, document.body.scrollHeight),
    imageUrls: Array.from(imageUrls),
  };
}
