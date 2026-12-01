/**
 * "Save to Manual Design": the only step where a captured page leaves the browser.
 * Uploads the snapshot and its edits to the Manual Design app (the local `npm run dev` server by
 * default, or the hosted app), using the capture API: POST /api/captures {snapshot}, then
 * PUT /api/captures/:id/edits. Returns the app's editor URL for the saved copy.
 */
import type { Snapshot } from '../capture/capture';
import type { EditsDoc } from '../editor/storage';

const KEY = 'md.server';
export const DEFAULT_SERVER = 'http://localhost:5173';

export function getServer(): string {
  try { return localStorage.getItem(KEY) || DEFAULT_SERVER; } catch { return DEFAULT_SERVER; }
}
export function setServer(url: string): string {
  const u = new URL(url.trim()); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Use an http(s) address');
  const v = u.origin; try { localStorage.setItem(KEY, v); } catch { /* ignore */ } return v;
}

/** Ask for access to the app's address. Must be called straight from a click (user gesture). */
export function requestServerAccess(server = getServer()): Promise<boolean> {
  return chrome.permissions.request({ origins: [new URL(server).origin + '/*'] });
}

export async function sendToApp(snap: Snapshot, edits: EditsDoc, server = getServer()): Promise<{ id: string; editorUrl: string }> {
  const base = new URL(server).origin;
  const post = async (path: string, method: string, body: unknown) => {
    let r: Response;
    try { r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
    catch {
      const allowed = await chrome.permissions?.contains({ origins: [base + '/*'] }).catch(() => true) ?? true;
      throw new Error(allowed ? `Could not reach Manual Design at ${base}. Is it running?` : `The extension isn't allowed to reach ${base} yet. Press Save again and allow access when Chrome asks.`);
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `${r.status} ${r.statusText}`);
    return j;
  };
  const created = await post('/api/captures', 'POST', { snapshot: snap });
  const id = String(created.id);
  if (edits.edits.length) await post(`/api/captures/${encodeURIComponent(id)}/edits`, 'PUT', { ...edits, snapshot: id });
  const editorUrl = new URL(created.editorUrl ?? `/editor.html?capture=${encodeURIComponent(id)}`, base).href;
  return { id, editorUrl };
}
