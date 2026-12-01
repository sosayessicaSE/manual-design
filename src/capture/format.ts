/**
 * The capture format shared by every way into Manual Design: the cloud "paste a URL" capture,
 * the local dev-server capture, the browser extension and the MCP server.
 *
 * A capture is one JSON document (`Snapshot`). Whoever produces it (a headless browser on a
 * server, or the extension inside the user's tab) runs the same `flattenInPage()` and wraps the
 * result with `toSnapshot()`. The editor only ever reads this format, so it doesn't care where a
 * capture came from. Edits made in the editor are stored next to it as an `EditsDoc`.
 *
 * See docs/capture-api.md for the HTTP API that stores and serves these documents.
 */
import type { CapturedElement, FlattenResult } from './flatten';
export type { CapturedElement, FlattenResult } from './flatten';

export const SNAPSHOT_FORMAT = 'manual-design-snapshot';
export const SNAPSHOT_VERSION = 1;

/** Where a capture came from. Informational; the editor treats all sources the same. */
export type CaptureSource = 'cloud' | 'local' | 'extension' | 'mcp' | 'cli';

export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT; version: typeof SNAPSHOT_VERSION;
  url: string; title: string; capturedAt: string;
  /** Viewport the page was rendered at. The editor shows it at exactly this width. */
  viewport: { w: number; h: number };
  docWidth: number; docHeight: number;
  /** The static page: scripts removed, styles and (usually) images inlined, `data-md-id` on every element. */
  html: string;
  elements: CapturedElement[];
  source?: CaptureSource;
}

/** One element's change, as the editor reports it (also what Claude reads back through MCP). */
export interface DescribedEdit {
  id: number; tag?: string; label?: string;
  before?: { x: number; y: number; w: number; h: number };
  after?: { x: number; y: number; w: number; h: number };
  hidden?: boolean; fontScale?: number;
  [k: string]: unknown;
}

export interface EditsDoc {
  /** Capture id the edits belong to. */
  snapshot?: string; url?: string; updatedAt?: string;
  /** Who wrote this version: the editor (mouse/hands) or Claude through MCP. */
  source?: 'editor' | 'claude' | string;
  edits: DescribedEdit[];
  /** Producers may add fields; the server stores the document as sent. */
  [k: string]: unknown;
}

/** Wrap the output of `flattenInPage()` as a Snapshot. Used by every capture producer. */
export function toSnapshot(res: FlattenResult, meta: { url: string; viewport: { w: number; h: number }; html?: string; source?: CaptureSource; capturedAt?: string }): Snapshot {
  return {
    format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION,
    url: meta.url, title: res.title, capturedAt: meta.capturedAt ?? new Date().toISOString(),
    viewport: meta.viewport, docWidth: res.docWidth, docHeight: res.docHeight,
    html: meta.html ?? res.html, elements: res.elements, source: meta.source,
  };
}

export const LIMITS = {
  /** Largest snapshot the API accepts or produces (inlined images count). */
  maxSnapshotBytes: 25 * 1024 * 1024,
  maxElements: 200_000,
  maxViewport: 4096,
};

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

/**
 * Check an untrusted object (an upload from the extension, MCP, or a file) is a well-formed
 * Snapshot. Returns the snapshot with only known fields kept, or throws with a readable reason.
 */
export function validateSnapshot(o: any): Snapshot {
  const fail = (why: string): never => { throw new Error('Invalid snapshot: ' + why); };
  if (!o || typeof o !== 'object') fail('not an object');
  if (o.format !== SNAPSHOT_FORMAT) fail(`format must be "${SNAPSHOT_FORMAT}"`);
  if (o.version !== SNAPSHOT_VERSION) fail(`unsupported version ${o.version} (this server reads version ${SNAPSHOT_VERSION})`);
  if (typeof o.url !== 'string') fail('url missing');
  try { const u = new URL(o.url); if (!/^(https?|file):$/.test(u.protocol)) fail('url must be http(s) or file'); } catch (e: any) { if (e.message?.startsWith('Invalid snapshot')) throw e; fail('url is not a URL'); }
  if (typeof o.html !== 'string' || !o.html) fail('html missing');
  if (!o.viewport || !num(o.viewport.w) || !num(o.viewport.h) || o.viewport.w < 1 || o.viewport.h < 1 || o.viewport.w > LIMITS.maxViewport || o.viewport.h > LIMITS.maxViewport) fail('viewport must be {w, h} between 1 and ' + LIMITS.maxViewport);
  if (!num(o.docWidth) || !num(o.docHeight)) fail('docWidth/docHeight missing');
  if (!Array.isArray(o.elements)) fail('elements must be an array');
  if (o.elements.length > LIMITS.maxElements) fail('too many elements');
  const elements: CapturedElement[] = o.elements.map((e: any, i: number) => {
    if (!e || !Number.isInteger(e.id) || !num(e.x) || !num(e.y) || !num(e.w) || !num(e.h)) fail(`element ${i} needs integer id and numeric x, y, w, h`);
    return { id: e.id, parent: Number.isInteger(e.parent) ? e.parent : null, tag: String(e.tag ?? '').slice(0, 40), x: e.x, y: e.y, w: e.w, h: e.h, label: String(e.label ?? '').slice(0, 200), display: String(e.display ?? '').slice(0, 40) };
  });
  const capturedAt = typeof o.capturedAt === 'string' && !Number.isNaN(Date.parse(o.capturedAt)) ? o.capturedAt : new Date().toISOString();
  const sources: CaptureSource[] = ['cloud', 'local', 'extension', 'mcp', 'cli'];
  return {
    format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, url: o.url, title: String(o.title ?? '').slice(0, 500), capturedAt,
    viewport: { w: o.viewport.w, h: o.viewport.h }, docWidth: o.docWidth, docHeight: o.docHeight, html: o.html, elements,
    source: sources.includes(o.source) ? o.source : undefined,
  };
}

export function validateEdits(o: any): EditsDoc {
  if (!o || typeof o !== 'object' || !Array.isArray(o.edits)) throw new Error('Invalid edits: expected {edits: [...]}');
  if (o.edits.some((e: any) => !e || !Number.isInteger(e.id))) throw new Error('Invalid edits: every edit needs an integer id');
  return { ...o, updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : new Date().toISOString() };
}
