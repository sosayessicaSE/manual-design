/**
 * Client for the editor's HTTP API (src/server/vitePlugin.ts locally, or the cloud capture server).
 * Uses the endpoints PR #4 introduced; the capture API keeps these as aliases.
 */
import type { EditsDoc, SnapshotLike } from '../handoff/changes';

export class ApiClient {
  base: string;
  constructor(base: string) { this.base = base.replace(/\/+$/, ''); }
  setBase(base: string) { this.base = base.replace(/\/+$/, ''); }
  get port(): number { const u = new URL(this.base); return Number(u.port || (u.protocol === 'https:' ? 443 : 80)); }
  get isLocal() { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.base).hostname); } catch { return false; } }

  private async req<T>(p: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
    const r = await fetch(this.base + p, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
    const body = await r.text(); let j: any;
    try { j = body ? JSON.parse(body) : {}; } catch { throw new Error(`${p}: unexpected response (${r.status})`); }
    if (!r.ok) throw new Error(j?.error ?? `${p}: HTTP ${r.status}`);
    return j as T;
  }
  /**
   * Who answers at base: 'free' (nothing listening), this API's identity, 'legacy' (a Manual Design
   * editor without /api/info, e.g. an older copy) or 'other' (some other app on the port).
   */
  async probe(): Promise<{ kind: 'free' } | { kind: 'md'; root?: string; writable?: boolean } | { kind: 'legacy' } | { kind: 'other' }> {
    let r: Response;
    try { r = await fetch(this.base + '/api/info', { signal: AbortSignal.timeout(2500) }); }
    catch (e: any) { return e?.name === 'TimeoutError' ? { kind: 'other' } : { kind: 'free' }; }
    const j = await r.json().catch(() => null);
    if (r.ok && j?.app === 'manual-design') return { kind: 'md', root: j.root, writable: j.writable };
    try { const s = await fetch(this.base + '/api/snapshots', { signal: AbortSignal.timeout(2500) }); if (s.ok && Array.isArray(await s.json())) return { kind: 'legacy' }; } catch {}
    return { kind: 'other' };
  }
  list() { return this.req<{ name: string; mtime: number }[]>('/api/snapshots'); }
  capture(url: string, width: number, height: number) {
    return this.req<{ name: string; title: string; elements: number }>('/api/capture', { method: 'POST', body: JSON.stringify({ url, width, height }) }, 120000);
  }
  async snapshot(name: string) {
    try { return await this.req<SnapshotLike>('/api/snapshots/' + encodeURIComponent(name), undefined, 60000); }
    catch (e: any) { if (/not found|404/i.test(e.message)) throw new Error(`No snapshot named "${name}". Call list_snapshots to see the captured pages.`); throw e; }
  }
  async edits(name: string): Promise<EditsDoc> { const d = await this.req<EditsDoc>('/api/edits/' + encodeURIComponent(name)); return { ...d, edits: Array.isArray(d.edits) ? d.edits : [] }; }
  putEdits(name: string, doc: EditsDoc) { return this.req('/api/edits/' + encodeURIComponent(name), { method: 'PUT', body: JSON.stringify(doc) }); }
  editorUrl(name: string) { return `${this.base}/editor.html?s=${encodeURIComponent(name)}`; }
}
