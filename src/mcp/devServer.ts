/**
 * Finds (or starts) the editor dev server for THIS checkout.
 *
 * Another copy of Manual Design, or another app, may already hold the default port. We only use a
 * server that reports this folder as its root; otherwise we start ours on the next free port.
 * Vite is started directly with node (no shell), so no console window opens on Windows, and its
 * output goes to .manual-design-dev.log so a failed start can say why.
 */
import { spawn } from 'node:child_process';
import { openSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { ApiClient } from './api';

const samePath = (a: string, b: string) => {
  const n = (p: string) => { const r = path.resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? r.toLowerCase() : r; };
  return n(a) === n(b);
};

export async function ensureDevServer(api: ApiClient, root: string, opts: { explicitUrl: boolean; log: (...a: unknown[]) => void }): Promise<void> {
  if (!api.isLocal) {
    const p = await api.probe();
    if (p.kind === 'free') throw new Error(`The Manual Design API at ${api.base} is not reachable.`);
    return;
  }
  const first = api.port;
  const skipped: string[] = [];
  for (let port = first; port < first + 20; port++) {
    const base = `${new URL(api.base).protocol}//localhost:${port}`;
    api.setBase(base);
    const p = await api.probe();
    if (p.kind === 'md' && p.root && samePath(p.root, root)) return; // ours, already running
    if (p.kind === 'free') { await start(port, root, api, opts.log); return; }
    const who = p.kind === 'md' ? `a Manual Design editor from ${p.root}` : p.kind === 'legacy' ? 'an older Manual Design editor (another copy)' : 'another app';
    skipped.push(`${port} (${who})`);
    if (opts.explicitUrl) throw new Error(`MD_API_URL points to port ${port}, which is used by ${who}, not by this checkout (${root}). Stop it or pick a free port.`);
    opts.log(`port ${port} is used by ${who}; trying the next one`);
  }
  throw new Error(`No free port found for the editor. Busy: ${skipped.join(', ')}.`);
}

async function start(port: number, root: string, api: ApiClient, log: (...a: unknown[]) => void) {
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(vite)) throw new Error(`Vite isn't installed in ${root}. Run "npm install" there first.`);
  const logFile = path.join(root, '.manual-design-dev.log');
  const out = openSync(logFile, 'w');
  log(`starting the editor on port ${port} (log: ${logFile})`);
  const child = spawn(process.execPath, [vite, '--port', String(port), '--strictPort'], { cwd: root, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  let exited: number | null = null; child.on('exit', c => { exited = c ?? -1; });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 500));
    const p = await api.probe();
    if (p.kind === 'md') return;
    if (exited !== null) break;
  }
  const tail = (() => { try { return readFileSync(logFile, 'utf8').trim().split(/\r?\n/).slice(-12).join('\n'); } catch { return ''; } })();
  throw new Error(`Started the editor on port ${port} but it ${exited !== null ? `exited (code ${exited})` : "didn't answer within 30s"}.${tail ? `\nDev server output:\n${tail}` : ''}`);
}
