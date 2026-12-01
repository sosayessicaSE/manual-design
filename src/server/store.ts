/**
 * Where captures and their edits live. The file store keeps `<dir>/<id>.json` and
 * `<dir>/<id>.edits.json` (the same layout PR #4's local editor used, so old snapshots still open).
 * A cloud deployment can swap in an object-storage implementation of `CaptureStore`.
 */
import { mkdir, readdir, readFile, writeFile, stat, rename, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Snapshot, EditsDoc } from '../capture/format';

export interface CaptureStore {
  put(id: string, snap: Snapshot): Promise<void>;
  get(id: string): Promise<Buffer | null>;
  getEdits(id: string): Promise<Buffer | null>;
  putEdits(id: string, edits: EditsDoc): Promise<void>;
  exists(id: string): Promise<boolean>;
  list(): Promise<{ name: string; mtime: number }[]>;
  /** Remove captures older than maxAgeMs; returns how many were removed. */
  prune(maxAgeMs: number): Promise<number>;
}

/** Ids are filesystem- and URL-safe. Existing names from PR #4 (host + timestamp) are valid ids. */
export const safeId = (s: string) => s.replace(/[^a-z0-9._-]+/gi, '-').replace(/^[-.]+|-+$/g, '').slice(0, 100);

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
/** Readable but unguessable: `getcultiva.com-k3j9x2q8m4abq7`. The random part (~70 bits) is the access key. */
export function newCaptureId(url: string) {
  let host = 'page';
  try { host = new URL(url).hostname.replace(/^www\./, '') || 'page'; } catch {}
  const bytes = randomBytes(14);
  const rand = Array.from(bytes, b => ALPHABET[b & 31]).join('');
  return safeId(host).slice(0, 60) + '-' + rand;
}

export class FileStore implements CaptureStore {
  constructor(readonly dir: string) {}
  private file(id: string, edits = false) {
    const clean = safeId(id); if (!clean || clean !== id) throw new Error('Bad capture id');
    return path.join(this.dir, edits ? `${clean}.edits.json` : `${clean}.json`);
  }
  private async write(file: string, data: string) {
    await mkdir(this.dir, { recursive: true });
    const tmp = file + '.' + randomBytes(4).toString('hex') + '.tmp';
    await writeFile(tmp, data); await rename(tmp, file); // atomic: readers never see half a file
  }
  private async read(file: string) { try { return await readFile(file); } catch (e: any) { if (e.code === 'ENOENT') return null; throw e; } }
  put(id: string, snap: Snapshot) { return this.write(this.file(id), JSON.stringify(snap)); }
  get(id: string) { return this.read(this.file(id)); }
  getEdits(id: string) { return this.read(this.file(id, true)); }
  putEdits(id: string, edits: EditsDoc) { return this.write(this.file(id, true), JSON.stringify(edits, null, 2)); }
  async exists(id: string) { try { await stat(this.file(id)); return true; } catch { return false; } }
  async list() {
    let files: string[] = [];
    try { files = await readdir(this.dir); } catch { return []; }
    const out = await Promise.all(files.filter(f => f.endsWith('.json') && !f.endsWith('.edits.json'))
      .map(async f => ({ name: f.slice(0, -5), mtime: (await stat(path.join(this.dir, f))).mtimeMs })));
    return out.sort((a, b) => b.mtime - a.mtime);
  }
  async prune(maxAgeMs: number) {
    const cutoff = Date.now() - maxAgeMs; let n = 0;
    for (const { name, mtime } of await this.list()) {
      if (mtime >= cutoff) continue;
      const e = await stat(this.file(name, true)).catch(() => null);
      if (e && e.mtimeMs >= cutoff) continue; // still being edited
      await unlink(this.file(name)).catch(() => {}); await unlink(this.file(name, true)).catch(() => {}); n++;
    }
    return n;
  }
}
