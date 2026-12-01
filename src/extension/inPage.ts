/**
 * Functions the extension injects into the user's tab with chrome.scripting.executeScript.
 * Each one is serialized on its own, so it must not use imports or anything outside its body.
 */

/** Wait for fonts, scroll through once so lazy content renders, then return to the top. */
export async function prepareInPage(): Promise<{ scrollX: number; scrollY: number; w: number; h: number }> {
  // the layout width excludes a classic scrollbar (innerWidth would be ~15px too wide)
  const de = document.documentElement;
  const start = { scrollX, scrollY, w: de.clientWidth || innerWidth, h: de.clientHeight || innerHeight };
  try { await (document as any).fonts?.ready; } catch { /* ignore */ }
  const go = (y: number) => window.scrollTo({ top: y, left: 0, behavior: 'instant' as ScrollBehavior });
  const step = innerHeight * 0.8, end = Math.min(document.documentElement.scrollHeight, 40000);
  for (let y = 0; y < end; y += step) { go(y); await new Promise(r => setTimeout(r, 100)); }
  go(0); await new Promise(r => setTimeout(r, 200));
  return start;
}

/** Put the user's scroll position back after capture. */
export function restoreScrollInPage(x: number, y: number): void {
  window.scrollTo({ top: y, left: x, behavior: 'instant' as ScrollBehavior });
}

/**
 * Read images (or web fonts) as data URLs from inside the page, so images that need the user's sign-in
 * (cookies) still show in the editor. Cross-origin images without CORS are skipped here.
 */
export async function fetchImagesInPage(urls: string[], kind: 'image' | 'font' = 'image'): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(urls.map(async u => {
    try {
      const same = new URL(u).origin === location.origin;
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
      const r = await fetch(u, { credentials: same ? 'include' : 'omit', mode: same ? 'same-origin' : 'cors', signal: ctl.signal });
      clearTimeout(t);
      if (!r.ok) return;
      const b = await r.blob();
      // fonts load with CORS for the page's origin, so the page can read them even from a CDN
      const okType = kind === 'image' ? b.type.startsWith('image/') : /font|octet-stream|woff|ttf|otf/.test(b.type) || /\.(woff2?|ttf|otf)(\?|#|$)/i.test(u);
      if (!okType || b.size > 3_000_000) return;
      out[u] = await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result as string); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
    } catch { /* keep the absolute URL */ }
  }));
  return out;
}

/** Small progress/error toast in the page, so the user knows the click did something. */
export function toastInPage(text: string, kind: 'busy' | 'done' | 'error'): void {
  const ID = '__manual_design_toast__';
  let el = document.getElementById(ID);
  if (!el) {
    el = document.createElement('div'); el.id = ID;
    el.setAttribute('style', 'all:initial;position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:340px;padding:10px 14px;border-radius:10px;font:500 13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.25);pointer-events:none;transition:opacity .3s');
    document.documentElement.appendChild(el);
  }
  el.style.background = kind === 'error' ? '#b42318' : '#1f2937';
  el.style.opacity = '1';
  el.textContent = text;
  clearTimeout((window as any).__mdToastTimer);
  if (kind !== 'busy') (window as any).__mdToastTimer = setTimeout(() => { el!.style.opacity = '0'; setTimeout(() => el!.remove(), 400); }, kind === 'error' ? 6000 : 2500);
}

export function removeToastInPage(): void { document.getElementById('__manual_design_toast__')?.remove(); }
