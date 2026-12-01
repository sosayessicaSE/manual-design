/**
 * Manual Design MCP server (stdio).
 *
 * Lets Claude open any website in the Manual Design editor and, once the user has rearranged it
 * by hand, read the edits back as design changes it can implement in the site's real code.
 *
 *   open_in_editor        capture a URL (or reopen a snapshot) and open it in the editor
 *   list_snapshots        captured pages, newest first
 *   get_design_changes    the user's edits as an edits-to-code handoff (markdown or JSON)
 *   get_page_outline      the element tree of a captured page, with ids for apply_edits
 *   apply_edits           move / resize / scale / hide elements; they show up live in the editor
 *   prompt implement_design_changes   "read the changes and apply them to this codebase"
 *
 * It talks to the editor's HTTP API (the Vite dev server locally, or the cloud capture server),
 * set with MD_API_URL (default http://localhost:5173). Locally it starts the dev server if needed.
 *
 *   claude mcp add manual-design -- npx tsx /path/to/manual-design/src/mcp/server.ts
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHandoff, handoffMarkdown, EditsDoc } from '../handoff/changes';
import { outline } from './outline';
import { ApiClient } from './api';
import { applyOps, EditOp } from './ops';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const api = new ApiClient(process.env.MD_API_URL ?? 'http://localhost:5173');
const log = (...a: unknown[]) => console.error('[manual-design]', ...a); // stdout is the MCP channel

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

async function ensureServer(): Promise<void> {
  if (await api.reachable()) return;
  if (!api.isLocal) throw new Error(`The Manual Design API at ${api.base} is not reachable.`);
  log('starting the editor dev server in', ROOT);
  const child = spawn('npm', ['run', 'dev'], { cwd: ROOT, shell: true, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 500)); if (await api.reachable()) return; }
  throw new Error(`Started the editor (npm run dev in ${ROOT}) but ${api.base} didn't answer within 30s.`);
}

function openBrowser(url: string): boolean {
  if (process.env.MD_NO_OPEN) return false;
  try {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return true;
  } catch { return false; }
}

async function resolveSnapshot(name?: string): Promise<string> {
  if (name) return name;
  const list = await api.list();
  if (!list.length) throw new Error('No captured pages yet. Use open_in_editor with a URL first.');
  return list[0].name;
}

const server = new McpServer({ name: 'manual-design', version: '0.1.0' }, {
  instructions:
    'Manual Design is a free-form visual editor for live websites. Typical flow: open_in_editor with the URL the user names; ' +
    'the user rearranges the page in their browser (mouse or hand gestures); then get_design_changes returns what they changed, ' +
    'with how to find each element in the source and the design intent (alignment, spacing, order, section). ' +
    'Implement those changes in the user\'s codebase with real layout, not transforms. ' +
    'get_page_outline and apply_edits let you propose edits that appear live in the editor for the user to adjust.',
});

server.registerTool('open_in_editor', {
  title: 'Open a website in Manual Design',
  description: 'Capture a live web page (any http/https URL, including localhost dev servers) as an editable copy and open it in the Manual Design editor in the user\'s browser. Or reopen an existing snapshot by name. Afterwards, tell the user to make their changes and let you know, then call get_design_changes.',
  inputSchema: {
    url: z.string().optional().describe('Page to capture, e.g. https://getcultiva.com'),
    snapshot: z.string().optional().describe('Reopen this existing snapshot instead of capturing'),
    width: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default 1440)'),
    height: z.number().int().min(320).max(4000).optional().describe('Viewport height in px (default 900)'),
  },
}, async ({ url, snapshot, width, height }) => {
  try {
    if (!url && !snapshot) return fail('Give a url to capture or a snapshot name to reopen.');
    await ensureServer();
    let name = snapshot!, info = '';
    if (url) {
      const normal = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : 'https://' + url;
      const r = await api.capture(normal, width ?? 1440, height ?? 900);
      name = r.name; info = `Captured “${r.title || normal}” (${r.elements} elements) as snapshot "${name}". `;
    }
    const editorUrl = api.editorUrl(name);
    const opened = openBrowser(editorUrl);
    return text(`${info}${opened ? 'Opened' : 'Open'} the editor at ${editorUrl}${opened ? ' in the user\'s browser' : ''}. ` +
      'The user can now drag, resize, scale text (corner handles) and hide elements with the mouse or hand gestures; edits save automatically. ' +
      `When they're done, call get_design_changes with snapshot "${name}".`);
  } catch (e: any) { return fail(`Could not open the page: ${e.message}`); }
});

server.registerTool('list_snapshots', {
  title: 'List captured pages',
  description: 'List the pages captured in Manual Design, newest first, with how many edits each has.',
  inputSchema: {},
}, async () => {
  try {
    await ensureServer();
    const list = await api.list();
    if (!list.length) return text('No captured pages yet.');
    const rows = await Promise.all(list.slice(0, 30).map(async s => { const e = await api.edits(s.name).catch(() => ({ edits: [] } as EditsDoc)); return `- ${s.name}: ${e.edits.length} edits${e.updatedAt ? `, last edited ${e.updatedAt}` : ''}`; }));
    return text(rows.join('\n'));
  } catch (e: any) { return fail(e.message); }
});

server.registerTool('get_design_changes', {
  title: 'Get the design changes',
  description: 'Read the edits the user made in the editor as a design handoff: for each changed element, how to find it in the source (selector, id, classes, text, opening tag, ancestors), what changed (moved / resized / text scaled / removed, with numbers), the intent (new alignments, spacing to neighbours, reordering among siblings, moving into another section) and an exact-CSS fallback. Use it to implement the changes in the user\'s codebase.',
  inputSchema: {
    snapshot: z.string().optional().describe('Snapshot name (default: the most recent one)'),
    format: z.enum(['markdown', 'json']).optional().describe('markdown (default) or structured JSON'),
  },
}, async ({ snapshot, format }) => {
  try {
    await ensureServer();
    const name = await resolveSnapshot(snapshot);
    const [snap, edits] = await Promise.all([api.snapshot(name), api.edits(name)]);
    const h = buildHandoff(snap, edits, name);
    return text(format === 'json' ? JSON.stringify(h, null, 2) : handoffMarkdown(h));
  } catch (e: any) { return fail(e.message); }
});

server.registerTool('get_page_outline', {
  title: 'Outline a captured page',
  description: 'The element tree of a captured page: id, tag/classes, text and box (x, y, width × height in page px). Use the ids with apply_edits. Search by text with query, or expand one element with root.',
  inputSchema: {
    snapshot: z.string().optional().describe('Snapshot name (default: the most recent one)'),
    root: z.number().int().optional().describe('Only show this element and its descendants'),
    depth: z.number().int().min(1).max(30).optional().describe('Levels to show below the root (default 4)'),
    query: z.string().optional().describe('Only list elements whose text or classes contain this (case-insensitive)'),
  },
}, async ({ snapshot, root, depth, query }) => {
  try {
    await ensureServer();
    const name = await resolveSnapshot(snapshot);
    const snap = await api.snapshot(name);
    return text(outline(snap, { root, depth: depth ?? 4, query }));
  } catch (e: any) { return fail(e.message); }
});

const opSchema = z.object({
  id: z.number().int().describe('Element id from get_page_outline'),
  moveBy: z.object({ dx: z.number(), dy: z.number() }).optional().describe('Move relative to where it is now, in px'),
  moveTo: z.object({ x: z.number(), y: z.number() }).optional().describe('Put its top-left corner at this page position, in px'),
  width: z.number().positive().optional(), height: z.number().positive().optional(),
  scale: z.number().positive().max(10).optional().describe('Scale the element and its text (1 = original size)'),
  hidden: z.boolean().optional(),
  reset: z.boolean().optional().describe('Undo all edits on this element'),
});

server.registerTool('apply_edits', {
  title: 'Edit the page in the editor',
  description: 'Move, resize, scale or hide elements of a captured page. The changes appear live in the user\'s open editor (they can undo or adjust them) and are included in get_design_changes. Get element ids from get_page_outline.',
  inputSchema: { snapshot: z.string().optional().describe('Snapshot name (default: the most recent one)'), edits: z.array(opSchema).min(1).max(200) },
}, async ({ snapshot, edits: ops }) => {
  try {
    await ensureServer();
    const name = await resolveSnapshot(snapshot);
    const [snap, current] = await Promise.all([api.snapshot(name), api.edits(name)]);
    const { edits, notes } = applyOps(snap, current.edits, ops as EditOp[]);
    const doc: EditsDoc = { snapshot: name, url: snap.url, updatedAt: new Date().toISOString(), source: 'claude', edits };
    await api.putEdits(name, doc);
    return text(`Applied ${ops.length - notes.length} edit(s) to "${name}"; the editor shows them within a second.${notes.length ? '\n' + notes.join('\n') : ''}`);
  } catch (e: any) { return fail(e.message); }
});

server.registerPrompt('implement_design_changes', {
  title: 'Implement design changes',
  description: 'Read the edits made in Manual Design and implement them in this codebase.',
  argsSchema: { snapshot: z.string().optional().describe('Snapshot name (default: the most recent one)') },
}, ({ snapshot }) => ({
  messages: [{
    role: 'user', content: {
      type: 'text',
      text: `Call get_design_changes${snapshot ? ` with snapshot "${snapshot}"` : ''} from Manual Design, then implement every change in this codebase. ` +
        'For each one, find the element in the source (search for its text, id or classes), and change the layout so the page matches the "after" result: ' +
        'adjust spacing, alignment, flex/grid order, font sizes, or move markup into the section it was dragged into. Prefer responsive layout over transforms and fixed pixel offsets, ' +
        'and keep the existing styling approach (CSS files, Tailwind classes, CSS-in-JS). Summarise what you changed per item, and say which changes you could not map to the source.',
    },
  }],
}));

await server.connect(new StdioServerTransport());
log(`ready (API ${api.base})`);
