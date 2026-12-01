/**
 * Home page: paste a URL, the server captures it in a headless browser (POST /api/captures),
 * then the editor opens it. Recent captures are remembered in this browser only, since in the
 * cloud a capture id is the key to the capture and there is no shared list.
 */
import { API_BASE } from '../apiBase';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('captureForm'), input = $<HTMLInputElement>('url'), go = $<HTMLButtonElement>('go');

interface Recent { id: string; title: string; url: string; at: string }
const RKEY = 'md.recentCaptures.v1';
const loadRecent = (): Recent[] => { try { return JSON.parse(localStorage.getItem(RKEY) || '[]'); } catch { return []; } };
const saveRecent = (r: Recent) => { try { localStorage.setItem(RKEY, JSON.stringify([r, ...loadRecent().filter(x => x.id !== r.id)].slice(0, 12))); } catch {} };

function renderRecent() {
  const list = loadRecent(); $('recentWrap').hidden = !list.length;
  const ul = $('recent'); ul.textContent = '';
  for (const r of list) {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = '/editor.html?capture=' + encodeURIComponent(r.id);
    const t = document.createElement('span'); t.className = 't'; t.textContent = r.title || r.url;
    const d = document.createElement('span'); d.className = 'd'; d.textContent = new URL(r.url).hostname.replace(/^www\./, '') + ' · ' + new Date(r.at).toLocaleDateString();
    a.append(t, d); li.append(a); ul.append(li);
  }
}

/** Accepts "example.com", "www.x.com/pricing", or a full URL. Returns null if it can't be a web address. */
export function normalizeUrl(raw: string): string | null {
  let s = raw.trim(); if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return u.href;
  } catch { return null; }
}

// the capture is one request; show what it is doing on a typical timeline so the wait feels alive
const STEPS: [number, number, string][] = [
  [0, 12, 'Opening the page in a cloud browser…'],
  [2500, 35, 'Waiting for it to finish loading…'],
  [6000, 60, 'Scrolling through so images and lazy sections appear…'],
  [10000, 80, 'Saving styles and images into an editable copy…'],
  [18000, 90, 'Big page. Still working…'],
];
let timers: number[] = [];
function progress(on: boolean) {
  timers.forEach(clearTimeout); timers = [];
  $('progress').hidden = !on; $('bar').style.width = '0';
  if (on) for (const [t, pct, label] of STEPS) timers.push(window.setTimeout(() => { $('bar').style.width = pct + '%'; $('step').textContent = label; }, t));
}
function error(msg: string | null) { $('error').hidden = !msg; $('error').textContent = msg ?? ''; }

form.addEventListener('submit', async e => {
  e.preventDefault(); error(null);
  const url = normalizeUrl(input.value);
  if (!url) { error('That doesn\'t look like a web address. Try something like example.com'); input.focus(); return; }
  input.value = url; go.disabled = true; input.disabled = true; progress(true);
  try {
    const width = Number($<HTMLSelectElement>('width').value);
    const r = await fetch(API_BASE + '/api/captures', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, width, height: width < 800 ? 844 : 900 }) });
    const j = await r.json().catch(() => ({ error: `The server answered ${r.status}` }));
    if (!r.ok) throw new Error(j.error ?? r.statusText);
    $('bar').style.width = '100%'; $('step').textContent = 'Opening the editor…';
    saveRecent({ id: j.id, title: j.title, url: j.url, at: new Date().toISOString() });
    location.href = j.editorUrl ?? '/editor.html?capture=' + encodeURIComponent(j.id);
  } catch (err: any) {
    progress(false);
    error(err?.message === 'Failed to fetch' ? 'Couldn\'t reach Manual Design. Check your connection and try again.' : String(err?.message ?? err));
    go.disabled = false; input.disabled = false; input.focus();
  }
});

// The free hosted site (Vercel) has no capture server: /api/config isn't there. Explain the
// alternatives instead of letting the paste box fail.
async function hasServer(): Promise<boolean> {
  try { const r = await fetch(API_BASE + '/api/config'); return r.ok && (await r.json())?.version === 1; } catch { return false; }
}
hasServer().then(ok => {
  document.documentElement.dataset.mode = ok ? 'server' : 'static';
  if (!ok) return;
  input.focus({ preventScroll: true });
  const q = new URLSearchParams(location.search).get('url');
  if (q) { input.value = q; form.requestSubmit(); }
});

// "Copy" buttons on code blocks: copy the commands without the "$ " prompts.
document.querySelectorAll<HTMLButtonElement>('button.copy').forEach(b => b.addEventListener('click', async () => {
  const text = (document.getElementById(b.dataset.copy!)?.textContent ?? '').replace(/^\$ /gm, '');
  const label = b.querySelector('span')!;
  try { await navigator.clipboard.writeText(text); label.textContent = 'Copied'; b.classList.add('done'); }
  catch { label.textContent = 'Select & copy'; }
  setTimeout(() => { label.textContent = 'Copy'; b.classList.remove('done'); }, 1600);
}));
renderRecent();
