/**
 * Post-processing of captured HTML (runs in Node for server captures and in the extension's
 * service worker; no DOM needed).
 *
 * The editor shows the whole page in one tall frame, so viewport units (100vh heroes) would
 * grow to the frame's height. They are frozen to px at the capture viewport, but only inside
 * declaration VALUES: selectors (Tailwind's .h-[100vh]), at-rule preludes, strings and url()s
 * (data: fonts) are left exactly as they were.
 */

// container units (cqh…) depend on the container, not the viewport, so they are left alone
const UNIT = /(?<![\w.#\\-])(-?\d*\.?\d+)(?:s|l|d)?(vh|vw|vi|vb|vmin|vmax)\b/gi;

function freezeValue(value: string, vw: number, vh: number): string {
  let out = '', i = 0, plain = '';
  const flush = () => {
    out += plain.replace(UNIT, (_m, n: string, u: string) => {
      
      u = u.toLowerCase();
      const unit = u === 'vh' || u === 'vb' ? vh : u === 'vw' || u === 'vi' ? vw : u === 'vmin' ? Math.min(vw, vh) : Math.max(vw, vh);
      return `${Math.round(parseFloat(n) * unit) / 100}px`;
    });
    plain = '';
  };
  while (i < value.length) {
    const c = value[i];
    if (c === '\\') { plain += value.slice(i, i + 2); i += 2; continue; }
    if (c === '/' && value[i + 1] === '*') { flush(); const j = value.indexOf('*/', i + 2); const k = j < 0 ? value.length : j + 2; out += value.slice(i, k); i = k; continue; }
    if (c === '"' || c === "'") { // string: copy verbatim
      flush(); let j = i + 1; while (j < value.length && value[j] !== c) j += value[j] === '\\' ? 2 : 1;
      out += value.slice(i, j + 1); i = j + 1; continue;
    }
    if (/^url\(/i.test(value.slice(i, i + 4))) { // url(...): copy verbatim
      flush(); let j = i + 4, q = '';
      while (j < value.length) { const d = value[j]; if (q) { if (d === '\\') j++; else if (d === q) q = ''; } else if (d === '"' || d === "'") q = d; else if (d === ')') break; j++; }
      out += value.slice(i, j + 1); i = j + 1; continue;
    }
    plain += c; i++;
  }
  flush();
  return out;
}

/** Freeze viewport units in a stylesheet's text, touching declaration values only. */
export function freezeViewportUnitsInCss(css: string, vw: number, vh: number): string {
  if (!/\d(?:s|l|d)?(?:vh|vw|vi|vb|vmin|vmax)\b/i.test(css)) return css;
  let out = '', seg = '', i = 0;
  const endSeg = (isDecl: boolean) => {
    if (isDecl) {
      const colon = findTop(seg, ':');
      if (colon > 0 && !/^\s*@/.test(seg)) { out += seg.slice(0, colon + 1) + freezeValue(seg.slice(colon + 1), vw, vh); seg = ''; return; }
    }
    out += seg; seg = '';
  };
  while (i < css.length) {
    const c = css[i];
    if (c === '\\') { seg += css.slice(i, i + 2); i += 2; continue; } // escaped char (Tailwind .content-\[\'\'\])
    if (c === '/' && css[i + 1] === '*') { const j = css.indexOf('*/', i + 2); const k = j < 0 ? css.length : j + 2; seg += css.slice(i, k); i = k; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1; seg += css.slice(i, j + 1); i = j + 1; continue; }
    if (/^url\(/i.test(css.slice(i, i + 4))) { let j = i + 4, q = ''; while (j < css.length) { const d = css[j]; if (q) { if (d === '\\') j++; else if (d === q) q = ''; } else if (d === '"' || d === "'") q = d; else if (d === ')') break; j++; } seg += css.slice(i, j + 1); i = j + 1; continue; }
    if (c === '{') { endSeg(false); out += c; i++; continue; } // selector / at-rule prelude
    if (c === ';' || c === '}') { endSeg(true); out += c; i++; continue; } // declaration
    seg += c; i++;
  }
  endSeg(true);
  return out;
}

/** Index of ch at nesting level 0, outside strings and parentheses. */
function findTop(s: string, ch: string): number {
  let depth = 0, q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const j = s.indexOf('*/', i + 2); i = j < 0 ? s.length : j + 1; continue; }
    if (c === '"' || c === "'") q = c; else if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--; else if (c === ch && depth === 0) return i;
  }
  return -1;
}

const unescapeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Freeze viewport units in every <style> block and style="" attribute of serialized HTML. */
export function freezeViewportUnitsInHtml(html: string, vw: number, vh: number): string {
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, a, css, b) => a + freezeViewportUnitsInCss(css, vw, vh) + b);
  // style="" attributes, only inside real tags (text can't contain a raw "<", so it can't fake one)
  return html.replace(/<[a-zA-Z][^>]*\sstyle="[^"]*"[^>]*>/g, tag => tag.replace(/(\sstyle=")([^"]*)(")/i, (m, a, v, b) =>
    (/v[hwib]|vm/i.test(v) ? a + escapeAttr(freezeViewportUnitsInCss(unescapeAttr(v), vw, vh)) + b : m)));
}

const absUrl = (u: string, base: string) => { try { return new URL(u, base).href; } catch { return u; } };
/** Make url() and @import references in a stylesheet absolute against the sheet's own address. */
export function absolutizeCssUrls(css: string, base: string): string {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, u: string) => (u.startsWith('data:') ? m : `url("${absUrl(u, base)}")`))
    .replace(/@import\s+(['"])([^'"]+)\1/g, (_m, q, u) => `@import ${q}${absUrl(u, base)}${q}`);
}

/**
 * Replace <link rel=stylesheet> tags the page wouldn't let us read (cross-origin, no CORS) with
 * inline <style>, using a fetcher that can read them (the server's browser context, or the
 * extension when it has access to that site). Links that can't be fetched stay as they are.
 */
export async function inlineStylesheetLinks(html: string, fetchText: (url: string) => Promise<string | null>, max = 40): Promise<{ html: string; inlined: number; left: number }> {
  const attr = (t: string, n: string) => t.match(new RegExp(`\\s${n}="([^"]*)"`, 'i'))?.[1];
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]).filter(t => {
    const rel = (attr(t, 'rel') ?? '').toLowerCase().split(/\s+/);
    // only active sheets: alternate/disabled ones (theme switchers) would switch on if inlined
    return rel.includes('stylesheet') && !rel.includes('alternate') && !/\sdisabled(?:[\s=>/])/i.test(t) && !!attr(t, 'href');
  });
  let inlined = 0;
  const found = await Promise.all(links.slice(0, max).map(async tag => {
    const href = unescapeAttr(attr(tag, 'href')!);
    if (!/^https?:/.test(href)) return null;
    const css = await fetchText(href).catch(() => null);
    if (css == null) return null;
    const media = attr(tag, 'media');
    return [tag, `<style data-md-href="${escapeAttr(href)}"${media ? ` media="${media}"` : ''}>${absolutizeCssUrls(css, href).replace(/<\/style/gi, '<\\/style')}</style>`] as const;
  }));
  for (const f of found) if (f) { html = html.split(f[0]).join(f[1]); inlined++; }
  return { html, inlined, left: links.length - inlined };
}

/** First woff2 (else woff/ttf/otf) url of each @font-face in the page's <style> blocks. */
export function fontFaceUrls(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const urls = [...m[1].matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map(u => u[2]).filter(u => /^https?:/.test(u));
    const pick = urls.find(u => /\.woff2(\?|#|$)/i.test(u)) ?? urls.find(u => /\.(woff|ttf|otf)(\?|#|$)/i.test(u));
    if (pick) out.add(pick);
  }
  return [...out];
}
/** Swap url("X") for the given data URLs. */
export function replaceCssUrls(html: string, data: Record<string, string>): string {
  return html.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, u: string) => (data[u] ? `url("${data[u]}")` : m));
}
