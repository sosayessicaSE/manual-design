/**
 * Client for the editor's HTTP API (src/server/vitePlugin.ts locally, or the cloud capture server).
 * Uses the endpoints PR #4 introduced; the capture API keeps these as aliases.
 */
import type { EditsDoc, SnapshotLike } from '../handoff/changes';

export class ApiClient {
  readonly base: string;
  constructor(base: string) { this.base = base.replace(/\/+$/, ''); }
  get isLocal() { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.base).hostname); } catch { return false; } }

  private async req<T>(p: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
    const r = await fetch(this.base + p, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
    const body = await r.text(); let j: any;
    try { j = body ? JSON.parse(body) : {}; } catch { throw new Error(`${p}: unexpected response (${r.status})`); }
    if (!r.ok) throw new Error(j?.error ?? `${p}: HTTP ${r.status}`);
    return j as T;
  }
  async reachable(): Promise<boolean> { try { await this.req('/api/snapshots', undefined, 2000); return true; } catch { return false; } }
  list() { return this.req<{ name: string; mtime: number }[]>('/api/snapshots'); }
  capture(url: string, width: number, height: number) {
    return this.req<{ name: string; title: string; elements: number }>('/api/capture', { method: 'POST', body: JSON.stringify({ url, width, height }) }, 120000);
  }
  snapshot(name: string) { return this.req<SnapshotLike>('/api/snapshots/' + encodeURIComponent(name), undefined, 60000); }
  async edits(name: string): Promise<EditsDoc> { const d = await this.req<EditsDoc>('/api/edits/' + encodeURIComponent(name)); return { ...d, edits: Array.isArray(d.edits) ? d.edits : [] }; }
  putEdits(name: string, doc: EditsDoc) { return this.req('/api/edits/' + encodeURIComponent(name), { method: 'PUT', body: JSON.stringify(doc) }); }
  editorUrl(name: string) { return `${this.base}/editor.html?s=${encodeURIComponent(name)}`; }
}
