import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, Server, request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApi, ApiOptions } from '../src/server/api';
import { FileStore } from '../src/server/store';
import { toSnapshot } from '../src/capture/format';
import { NetGuard } from '../src/capture/netguard';

const fakeSnap = (url: string) => toSnapshot({ html: '<p data-md-id="1">x</p>', title: 'Fake ' + url, docWidth: 1440, docHeight: 900, imageUrls: [],
  elements: [{ id: 1, parent: null, tag: 'p', x: 0, y: 0, w: 1, h: 1, label: 'x', display: 'block' }] }, { url, viewport: { w: 1440, h: 900 }, source: 'cloud' });

async function start(opts: Partial<ApiOptions>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'md-api-'));
  const calls: string[] = [];
  const guard = new NetGuard({ resolver: async h => (h === 'internal.example' ? ['10.0.0.1'] : ['76.76.21.21']) });
  const handle = createApi({ mode: 'cloud', store: new FileStore(dir), guard,
    capturer: { capture: async (url: string) => { calls.push(url); await guard.assert(url); return fakeSnap(url); } }, ...opts });
  const server: Server = createServer((req, res) => void handle(req, res));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = (p: string, init: RequestInit & { origin?: string } = {}) => fetch(base + p, { ...init, headers: { 'content-type': 'application/json', ...(init.origin ? { origin: init.origin } : {}), ...(init.headers as any) } });
  return { base, call, calls, close: () => { server.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe('capture API (cloud mode)', () => {
  let s: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => { s = await start({ capturesPerHour: 600 }); });
  afterAll(() => s.close());
  const post = (body: unknown, origin?: string) => s.call('/api/captures', { method: 'POST', body: JSON.stringify(body), origin: origin ?? s.base });

  it('reports cloud mode', async () => {
    expect(await (await s.call('/api/config')).json()).toMatchObject({ mode: 'cloud', features: { signInCapture: false, list: false } });
    const info = await (await s.call('/api/info')).json();
    expect(info).toMatchObject({ app: 'manual-design', apiVersion: 1, writable: true }); expect(info.root).toBeUndefined();
  });

  it('captures a pasted URL, then serves the snapshot and its edits', async () => {
    const r = await post({ url: 'getcultiva.com' });
    expect(r.status).toBe(201);
    const j = await r.json();
    expect(s.calls.at(-1)).toBe('https://getcultiva.com');
    expect(j.id).toMatch(/^getcultiva\.com-[a-z2-9]{14}$/);
    expect(j.editorUrl).toBe('/editor.html?capture=' + j.id);
    const snap = await (await s.call('/api/captures/' + j.id)).json();
    expect(snap).toMatchObject({ format: 'manual-design-snapshot', url: 'https://getcultiva.com' });
    expect(await (await s.call(`/api/captures/${j.id}/edits`)).json()).toEqual({ snapshot: j.id, edits: [] });

    const put = await s.call(`/api/captures/${j.id}/edits`, { method: 'PUT', body: JSON.stringify({ source: 'editor', edits: [{ id: 1, tx: 5 }] }), origin: s.base });
    expect(put.status).toBe(200);
    const edits = await (await s.call(`/api/edits/${j.id}`)).json(); // PR #4 alias
    expect(edits).toMatchObject({ snapshot: j.id, source: 'editor', edits: [{ id: 1, tx: 5 }] });
    expect((await (await s.call(`/api/snapshots/${j.id}`)).json()).url).toBe('https://getcultiva.com');
  });

  it('accepts an uploaded snapshot from an extension or a non-browser client', async () => {
    const ext = await post({ snapshot: { ...fakeSnap('https://app.example.com/dash'), source: 'extension' } }, 'chrome-extension://abcdefghijklmnop');
    expect(ext.status).toBe(201);
    const j = await ext.json();
    expect(j).toMatchObject({ source: 'extension', url: 'https://app.example.com/dash' });
    const putExt = await s.call(`/api/captures/${j.id}/edits`, { method: 'PUT', body: JSON.stringify({ edits: [] }), origin: 'chrome-extension://abcdefghijklmnop' });
    expect(putExt.status).toBe(200);
    const node = await s.call(`/api/captures/${j.id}/edits`, { method: 'PUT', body: JSON.stringify({ source: 'claude', edits: [{ id: 1 }] }) }); // no Origin: MCP server
    expect(node.status).toBe(200);
  });

  it('refuses extensions starting server captures, and other websites entirely', async () => {
    expect((await post({ url: 'https://getcultiva.com' }, 'chrome-extension://abc')).status).toBe(403);
    expect((await post({ url: 'https://getcultiva.com' }, 'https://evil.example')).status).toBe(403);
  });

  it('turns bad input into clear errors', async () => {
    expect(await (await post({ url: 'http://internal.example' })).json()).toMatchObject({ error: expect.stringMatching(/private or local/) });
    expect((await post({ url: '' })).status).toBe(400);
    expect((await post({ url: 'https://getcultiva.com', width: 99999 })).status).toBe(400);
    expect((await post({ snapshot: { format: 'nope' } })).status).toBe(400);
    expect((await s.call('/api/captures/does-not-exist')).status).toBe(404);
    expect((await s.call('/api/captures/..%2F..%2Fetc')).status).toBe(404);
    expect((await s.call('/api/captures/nope-123/edits', { method: 'PUT', body: '{"edits":[]}', origin: s.base })).status).toBe(404);
    expect((await s.call('/api/captures')).status).toBe(404); // no listing in the cloud
    expect((await s.call('/api/capture/open', { method: 'POST', body: '{}', origin: s.base })).status).toBe(404);
  });
});

describe('capture API limits', () => {
  it('rate limits captures per client', async () => {
    const s = await start({ capturesPerHour: 6 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await s.call('/api/captures', { method: 'POST', body: JSON.stringify({ url: 'https://a.example' }), origin: s.base })).status);
    s.close();
    expect(codes.slice(0, 3)).toEqual([201, 201, 201]);
    expect(codes.at(-1)).toBe(429);
  });

  it('does not charge quota for refused addresses', async () => {
    const s = await start({ capturesPerHour: 6 });
    for (let i = 0; i < 6; i++) await s.call('/api/captures', { method: 'POST', body: JSON.stringify({ url: 'http://internal.example' }), origin: s.base });
    const ok = await s.call('/api/captures', { method: 'POST', body: JSON.stringify({ url: 'https://a.example' }), origin: s.base });
    s.close();
    expect(ok.status).toBe(201);
  });

  it('local mode lists captures and refuses non-localhost Host headers (DNS rebinding)', async () => {
    const s = await start({ mode: 'local' });
    await s.call('/api/captures', { method: 'POST', body: JSON.stringify({ url: 'https://a.example' }), origin: s.base });
    const list = await (await s.call('/api/captures')).json();
    expect(list).toHaveLength(1);
    const status = await new Promise<number>(r => request(s.base + '/api/config', { headers: { host: 'evil.example' } }, res => { res.resume(); r(res.statusCode!); }).end());
    expect(status).toBe(403);
    s.close();
  });
});
