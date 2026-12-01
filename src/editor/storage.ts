/**
 * Where the editor reads snapshots and keeps edits.
 *  - ServerStore: the local Manual Design server (/api/..., `npm run dev`).
 *  - LocalStore: the browser extension. Everything stays in the browser's IndexedDB until the
 *    user presses "Save to Manual Design".
 */
import { API_BASE } from '../apiBase';
import type { Snapshot } from '../capture/capture';
import type { Edit } from './edits';
import { idbGet, idbList, idbPut } from '../extension/db';

export interface EditsDoc { snapshot: string; url?: string; updatedAt?: string; source?: string; edits: Array<Edit & Record<string, unknown>> }
export interface SnapshotListItem { name: string; title?: string; capturedAt?: string }

export interface SnapshotStore {
  readonly kind: 'server' | 'local';
  list(): Promise<SnapshotListItem[]>;
  get(name: string): Promise<Snapshot>;
  getEdits(name: string): Promise<{ edits: Edit[]; updatedAt?: string; source?: string }>;
  putEdits(name: string, doc: EditsDoc): Promise<void>;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(API_BASE + path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const j = await r.json(); if (!r.ok) throw new Error(j.error ?? r.statusText); return j as T;
}

export class ServerStore implements SnapshotStore {
  readonly kind = 'server';
  list() { return api<SnapshotListItem[]>('/api/snapshots'); }
  get(name: string) { return api<Snapshot>('/api/snapshots/' + encodeURIComponent(name)); }
  getEdits(name: string) { return api<{ edits: Edit[]; updatedAt?: string; source?: string }>('/api/edits/' + encodeURIComponent(name)); }
  async putEdits(name: string, doc: EditsDoc) { await api('/api/edits/' + encodeURIComponent(name), { method: 'PUT', body: JSON.stringify(doc) }); }
}

export class LocalStore implements SnapshotStore {
  readonly kind = 'local';
  async list() {
    const all = await idbList<SnapshotListItem>('index');
    return all.sort((a, b) => (b.capturedAt ?? '').localeCompare(a.capturedAt ?? ''));
  }
  async get(name: string) { const s = await idbGet<Snapshot>('snapshots', name); if (!s) throw new Error('Snapshot not found in this browser: ' + name); return s; }
  async getEdits(name: string) { return (await idbGet<EditsDoc>('edits', name)) ?? { edits: [] }; }
  async putEdits(name: string, doc: EditsDoc) { await idbPut('edits', name, doc); }
}

export const inExtension = () => typeof location !== 'undefined' && location.protocol === 'chrome-extension:';
export const createStore = (): SnapshotStore => (inExtension() ? new LocalStore() : new ServerStore());
