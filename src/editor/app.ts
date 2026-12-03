/**
 * Manual Design editor: open a captured website snapshot full-screen and rearrange it freely
 * with hands or mouse. Edits are stored per element (translate + size), never reflowing the page.
 */
import { GestureEngine, GestureSettings, DEFAULT_SETTINGS, GestureState } from '../gesture/engine';
import { computeCalibration, sampleFrame, CalibrationSample } from '../gesture/calibration';
import { HandFrame, InputProvider } from '../input/types';
import { MediaPipeProvider } from '../input/mediapipe';
import { Snapper, DEFAULT_SNAP, SnapSettings, SnapResult, Rect } from './snap';
import { AxisLock, DEFAULT_AXIS_LOCK, AxisLockSettings } from './axisLock';
import { applyEdit, Edit, EditStore, sameEdit } from './edits';
import type { Snapshot } from '../capture/format';
import { buildHandoff, handoffMarkdown } from '../handoff/changes';
import { api, createStore } from './storage';
import { getServer, requestServerAccess, sendToApp } from '../extension/send';

type Src = 'hand' | 'mouse';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $('stage'), wrap = $('frameWrap'), iframe = $<HTMLIFrameElement>('page'), ov = $('ov');
const hoverBox = $('hoverBox'), selBox = $('selBox'), tag = $('tag'), guides = $('guides') as unknown as SVGSVGElement;
const ring = $('ring'), ringFill = $('ringFill');
const status = (s: string) => { const el = $('status'); el.textContent = s; el.title = s; };

// ---------- settings (shared with the playground, so calibration carries over)
const KEY = 'md.gesture.settings.v1', EKEY = 'md.editor.settings.v1';
function load<T>(key: string, fallback: T, merge: (s: any) => T): T { try { const s = JSON.parse(localStorage.getItem(key) || 'null'); if (s) return merge(s); } catch {} return fallback; }
const engine = new GestureEngine(innerWidth, innerHeight, load<GestureSettings>(KEY, structuredClone(DEFAULT_SETTINGS), s => ({ ...DEFAULT_SETTINGS, ...s, filter: { ...DEFAULT_SETTINGS.filter, ...s.filter }, thresholds: { ...DEFAULT_SETTINGS.thresholds, ...s.thresholds } })));
const editorSettings = load<{ snap: SnapSettings; lock: AxisLockSettings }>(EKEY, { snap: { ...DEFAULT_SNAP }, lock: { ...DEFAULT_AXIS_LOCK } }, s => ({ snap: { ...DEFAULT_SNAP, ...s.snap }, lock: { ...DEFAULT_AXIS_LOCK, ...s.lock } }));
const saveEditor = () => { try { localStorage.setItem(EKEY, JSON.stringify(editorSettings)); } catch {} };
const snapper = new Snapper(editorSettings.snap);
const axisLock = new AxisLock(editorSettings.lock);
addEventListener('resize', () => { engine.resize(innerWidth, innerHeight); fit(); });
let altDown = false, shiftDown = false, ctrlDown = false, handFine = false;
const fineNow = () => shiftDown || handFine;

// ---------- snapshot + document
let snap: Snapshot | null = null, snapName = '';
let doc: Document | null = null;
let scale = 1;
const store = new EditStore();
/** Local server (npm run dev) or, in the browser extension, this browser's own storage. */
const backend = createStore();

async function refreshList(select?: string) {
  const list = await backend.list().catch(() => []);
  const sel = $<HTMLSelectElement>('snapshots');
  sel.innerHTML = '<option value="">Saved snapshots…</option>';
  for (const s of list) {
    const o = document.createElement('option'); o.value = s.name;
    o.textContent = s.title && s.capturedAt ? `${s.title.slice(0, 50)} · ${new Date(s.capturedAt).toLocaleString()}` : s.name;
    sel.appendChild(o);
  }
  if (select) sel.value = select;
}
async function open(name: string) {
  status('Opening ' + name + '…');
  snap = await backend.get(name); snapName = name;
  const saved = await backend.getEdits(name).catch(() => ({ edits: [] as Edit[], updatedAt: '' }));
  knownVersion = saved.updatedAt ?? '';
  await new Promise<void>(res => { iframe.onload = () => res(); iframe.srcdoc = snap!.html; });
  doc = iframe.contentDocument!;
  // a static, non-scrolling document exactly the captured width: no responsive reflow
  const st = doc.createElement('style');
  st.textContent = 'html,body{overflow:hidden!important} *{scroll-behavior:auto!important} [data-md-edited]{transition:none!important;animation:none!important}';
  doc.head.appendChild(st);
  doc.querySelectorAll('a').forEach(a => a.addEventListener('click', e => e.preventDefault()));
  const w = snap.viewport.w;
  iframe.style.width = w + 'px';
  // docHeight is the content height measured at capture (scrollHeight is inflated by off-canvas tracks).
  // Viewport units are frozen at capture, so only allow a little late-layout growth here.
  // Measure once the frame is shown: inside display:none every rect is 0.
  wrap.style.display = 'block';
  let h = Math.max(snap.docHeight, snap.viewport.h);
  iframe.style.height = h + 'px';
  // wait for the embedded fonts: fallback text is taller and would leave a blank tail
  await Promise.race([(doc as any).fonts?.ready, new Promise(r => setTimeout(r, 1500))]).catch(() => {});
  h = Math.max(h, Math.min(contentBottom(doc, w), snap.docHeight * 1.03));
  iframe.style.height = h + 'px'; wrap.style.width = w + 'px'; wrap.style.height = h + 'px';
  wrap.style.display = 'block'; $('empty').hidden = true;
  store.reset(saved.edits ?? []);
  for (const e of store.all()) { const el = byId(e.id); if (el) applyEdit(el, e, doc.defaultView!); }
  selected = null; hovered = null; drawSelection(); fit();
  $<HTMLSelectElement>('snapshots').value = name;
  const lostSheets = backend.kind === 'local' ? doc.querySelectorAll('link[rel~="stylesheet"][href]').length : 0;
  status(`${snap.title || snap.url}: ${snap.elements.length} elements, captured ${new Date(snap.capturedAt).toLocaleString()}. ${store.size} saved edits.` +
    (lostSheets ? ` ${lostSheets} stylesheet(s) from another domain couldn't be copied, so sizes and fonts may differ. Press "Copy site styles", then capture the page again.` : ''));
  $('sheetsBtn').hidden = !lostSheets;
  history.replaceState(null, '', '?capture=' + encodeURIComponent(name));
}
function contentBottom(d: Document, w: number) {
  let bottom = 0;
  for (const el of Array.from(d.body.querySelectorAll('*'))) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.height > 30000 || r.left >= w || r.right <= 0) continue;
    if (r.bottom <= bottom) continue;
    if (getComputedStyle(el).visibility === 'hidden') continue;
    let fixed = false; // skip fixed overlays (cookie dialogs) and everything inside them
    for (let a: Element | null = el; a && a !== d.body; a = a.parentElement) if (getComputedStyle(a).position === 'fixed') { fixed = true; break; }
    if (!fixed) bottom = r.bottom;
  }
  return Math.ceil(bottom + (d.defaultView?.scrollY ?? 0));
}
function fit() {
  if (!snap) return;
  scale = Math.min(1, (stage.clientWidth - 24) / snap.viewport.w);
  wrap.style.transform = `scale(${scale})`;
  wrap.style.marginBottom = `${-(1 - scale) * parseFloat(wrap.style.height || '0')}px`; // collapse the unscaled height
  wrap.style.marginLeft = wrap.style.marginRight = 'auto';
  wrap.style.width = snap.viewport.w + 'px';
  stage.style.overflowX = 'hidden'; // the page is always scaled to fit the width; the unscaled box would add a scrollbar
  const side = Math.max(0, (stage.clientWidth - snap.viewport.w * scale) / 2);
  wrap.style.marginLeft = side + 'px';
}
const byId = (id: number) => doc?.querySelector<HTMLElement>(`[data-md-id="${id}"]`) ?? null;
const idOf = (el: Element) => Number(el.getAttribute('data-md-id'));

/** client (window) px -> document px */
function toDoc(cx: number, cy: number) { const r = iframe.getBoundingClientRect(); return { x: (cx - r.left) / scale, y: (cy - r.top) / scale }; }
function rectOf(el: Element): Rect { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }
function pick(x: number, y: number): HTMLElement | null {
  if (!doc) return null;
  let el = doc.elementFromPoint(x, y) as HTMLElement | null;
  while (el && !el.hasAttribute('data-md-id')) el = el.parentElement;
  return el;
}

// ---------- selection + overlay
let selected: HTMLElement | null = null, hovered: HTMLElement | null = null;
const childStack: HTMLElement[] = [];
function label(el: HTMLElement) {
  const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
  const r = rectOf(el); return `${el.tagName.toLowerCase()}${cls.slice(0, 40)}  ${Math.round(r.w)}×${Math.round(r.h)}  x ${Math.round(r.x)} y ${Math.round(r.y)}`;
}
function place(box: HTMLElement, r: Rect) { Object.assign(box.style, { display: 'block', left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }); }
function drawSelection() {
  if (hovered && hovered !== selected) place(hoverBox, rectOf(hovered)); else hoverBox.style.display = 'none';
  if (selected) { const r = rectOf(selected); place(selBox, r); tag.style.display = 'block'; tag.style.left = r.x + 'px'; tag.style.top = r.y + 'px'; tag.textContent = label(selected); tag.style.fontSize = 11 / scale + 'px'; }
  else { selBox.style.display = 'none'; tag.style.display = 'none'; }
  selBox.querySelectorAll<HTMLElement>('.h').forEach(h => { h.style.transform = `scale(${1 / scale})`; });
}
function select(el: HTMLElement | null, keepStack = false) { if (!keepStack) childStack.length = 0; selected = el; drawSelection(); }
function selectParent() {
  if (!selected) return; let p = selected.parentElement;
  while (p && !p.hasAttribute('data-md-id')) p = p.parentElement;
  if (p) { childStack.push(selected); select(p, true); }
}
function selectChild() { const c = childStack.pop(); if (c) select(c, true); }

// ---------- drag / resize (shared by mouse and hands)
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
interface Grab {
  el: HTMLElement; src: Src; mode: 'move' | 'resize' | 'scale'; handle?: Handle;
  start: Rect; e0: Edit; ox: number; oy: number; edges: { x: number[]; y: number[] };
  w0: number; h0: number; moved: boolean;
}
let grab: Grab | null = null;

function handleAt(x: number, y: number, src: Src): Handle | undefined {
  if (!selected) return;
  const r = rectOf(selected), tol = (src === 'hand' ? 14 : 7) / scale;
  const pts: [Handle, number, number][] = [['nw', r.x, r.y], ['n', r.x + r.w / 2, r.y], ['ne', r.x + r.w, r.y], ['e', r.x + r.w, r.y + r.h / 2],
    ['se', r.x + r.w, r.y + r.h], ['s', r.x + r.w / 2, r.y + r.h], ['sw', r.x, r.y + r.h], ['w', r.x, r.y + r.h / 2]];
  for (const [h, hx, hy] of pts) if (Math.abs(x - hx) <= tol && Math.abs(y - hy) <= tol) return h;
}
function snapTargets(el: HTMLElement): Rect[] {
  const parent = el.parentElement; const out: Rect[] = [];
  if (parent) { out.push(rectOf(parent)); for (const s of Array.from(parent.children)) if (s !== el && s.hasAttribute('data-md-id')) { const r = rectOf(s); if (r.w > 1 && r.h > 1) out.push(r); } }
  return out;
}
function down(cx: number, cy: number, src: Src) {
  if (!doc || grab) return;
  const { x, y } = toDoc(cx, cy);
  const handle = handleAt(x, y, src);
  const el = handle ? selected! : pick(x, y);
  if (!el || el === doc.body || el === doc.documentElement) { select(null); return; }
  if (el !== selected) select(el);
  const start = rectOf(el), e0 = store.get(idOf(el));
  const targets = snapTargets(el);
  snapper.begin(targets, { x: 0, y: 0, w: snap!.viewport.w, h: parseFloat(iframe.style.height) });
  axisLock.begin(start.x, start.y);
  const mode = !handle ? 'move' : handle.length === 2 && isText(el) && !ctrlDown ? 'scale' : 'resize';
  grab = { el, src, mode, handle, start, e0, ox: x - start.x, oy: y - start.y,
    edges: { x: targets.flatMap(r => [r.x, r.x + r.w / 2, r.x + r.w]), y: targets.flatMap(r => [r.y, r.y + r.h / 2, r.y + r.h]) },
    w0: start.w, h0: start.h, moved: false };
  selBox.classList.add('dragging');
}
const MEDIA = 'img,svg,video,canvas,picture,iframe,object,embed';
/** Text-like elements scale their content from the corners; boxes resize. */
function isText(el: HTMLElement) {
  if (!(el.textContent ?? '').trim() || el.matches(MEDIA) || el.querySelector(MEDIA)) return false;
  return Array.from(el.querySelectorAll('*')).length < 40;
}
function nearest(v: number, list: number[], thr: number) { let best = v, d = thr + 1; for (const c of list) { const dd = Math.abs(c - v); if (dd <= thr && dd < d) { best = c; d = dd; } } return best; }

function move(cx: number, cy: number, src: Src) {
  if (!grab || grab.src !== src || !doc) return;
  const { x, y } = toDoc(cx, cy); const g = grab; const bypass = altDown || !editorSettings.snap.enabled;
  let res: SnapResult | null = null, lockAxis: 'x' | 'y' | null = null;
  let next: Edit;
  if (g.mode === 'move') {
    const locked = axisLock.apply(x - g.ox, y - g.oy, { bypass: altDown });
    lockAxis = locked.axis;
    res = snapper.snap({ x: locked.x, y: locked.y, w: g.start.w, h: g.start.h }, { fine: fineNow(), bypass });
    next = { ...g.e0, tx: round(g.e0.tx + res.rect.x - g.start.x), ty: round(g.e0.ty + res.rect.y - g.start.y) };
  } else if (g.mode === 'scale') {
    const h = g.handle!, thr = (bypass ? 0 : editorSettings.snap.threshold * (fineNow() ? editorSettings.snap.fineFactor : 1));
    const ax = h.includes('w') ? g.start.x + g.start.w : g.start.x, ay = h.includes('n') ? g.start.y + g.start.h : g.start.y;
    const px = nearest(x, g.edges.x, thr), py = nearest(y, g.edges.y, thr);
    const f = Math.max(0.1, Math.min(10, Math.max(Math.abs(px - ax) / g.start.w, Math.abs(py - ay) / g.start.h)));
    const w = g.start.w * f, hh = g.start.h * f;
    const l = h.includes('w') ? ax - w : ax, t = h.includes('n') ? ay - hh : ay;
    next = { ...g.e0, k: Math.round((g.e0.k ?? 1) * f * 1000) / 1000, tx: round(g.e0.tx + (l - g.start.x)), ty: round(g.e0.ty + (t - g.start.y)) };
  } else {
    const h = g.handle!, thr = (bypass ? 0 : editorSettings.snap.threshold * (fineNow() ? editorSettings.snap.fineFactor : 1));
    let l = g.start.x, t = g.start.y, r = g.start.x + g.start.w, b = g.start.y + g.start.h;
    if (h.includes('w')) l = nearest(x, g.edges.x, thr); if (h.includes('e')) r = nearest(x, g.edges.x, thr);
    if (h.includes('n')) t = nearest(y, g.edges.y, thr); if (h.includes('s')) b = nearest(y, g.edges.y, thr);
    if (shiftDown && h.length === 2) { // keep aspect ratio on corners
      const k = Math.max((r - l) / g.start.w, (b - t) / g.start.h);
      if (h.includes('w')) l = r - g.start.w * k; else r = l + g.start.w * k;
      if (h.includes('n')) t = b - g.start.h * k; else b = t + g.start.h * k;
    }
    const w = Math.max(4, r - l), hh = Math.max(4, b - t);
    next = { ...g.e0, tx: round(g.e0.tx + (l - g.start.x)), ty: round(g.e0.ty + (t - g.start.y)), w: round(w), h: round(hh) };
  }
  applyEdit(g.el, next, doc.defaultView!); store.preview(next); g.moved = true;
  drawGuides(res, lockAxis); drawSelection(); autoScroll(cy);
}
function scaleBy(f: number) {
  if (!grab || !doc) return; const g = grab;
  const sz = snapper.snapSize(g.w0 * Math.max(0.1, Math.min(8, f)), g.h0 * Math.max(0.1, Math.min(8, f)), { fine: fineNow(), bypass: altDown || !editorSettings.snap.enabled });
  const cx = g.start.x + g.start.w / 2, cy = g.start.y + g.start.h / 2;
  if (isText(g.el)) { // text: scale the content around its centre
    const k = sz.w / g.w0;
    const next: Edit = { ...g.e0, k: Math.round((g.e0.k ?? 1) * k * 1000) / 1000, tx: round(g.e0.tx + (cx - sz.w / 2) - g.start.x), ty: round(g.e0.ty + (cy - g.h0 * k / 2) - g.start.y) };
    applyEdit(g.el, next, doc.defaultView!); store.preview(next); g.moved = true; drawSelection(); return;
  }
  const next: Edit = { ...g.e0, w: round(sz.w), h: round(sz.h), tx: round(g.e0.tx + (cx - sz.w / 2) - g.start.x), ty: round(g.e0.ty + (cy - sz.h / 2) - g.start.y) };
  applyEdit(g.el, next, doc.defaultView!); store.preview(next); g.moved = true; drawSelection();
}
function scaleEnd() { if (!grab) return; grab.start = rectOf(grab.el); grab.e0 = store.get(idOf(grab.el)); grab.w0 = grab.start.w; grab.h0 = grab.start.h; snapper.end(); axisLock.begin(grab.start.x, grab.start.y); }
function up(src: Src, at?: { x: number; y: number }) {
  if (!grab || grab.src !== src) return;
  if (at && grab.mode === 'move') move(at.x, at.y, src); // engine rewinds the release point
  const g = grab; grab = null; snapper.end(); clearGuides(); selBox.classList.remove('dragging');
  if (g.moved) { const after = store.get(idOf(g.el)); if (!sameEdit(after, g.e0)) { store.commit(g.e0, after); persist(); } }
  drawSelection();
}
const round = (v: number) => Math.round(v * 10) / 10;

let hoverAt = { x: 0, y: 0 };
function hover(cx: number, cy: number) {
  if (!doc || grab) return; hoverAt = { x: cx, y: cy };
  const { x, y } = toDoc(cx, cy); const el = pick(x, y);
  if (el !== hovered) { hovered = el; drawSelection(); }
}
function autoScroll(cy: number) {
  const r = stage.getBoundingClientRect(), edge = 40;
  if (cy < r.top + edge) stage.scrollTop -= (r.top + edge - cy) * 0.4;
  else if (cy > r.bottom - edge) stage.scrollTop += (cy - (r.bottom - edge)) * 0.4;
}

// ---------- guides
function clearGuides() { guides.innerHTML = ''; }
function drawGuides(res: SnapResult | null, lockAxis: 'x' | 'y' | null) {
  const parts: string[] = [];
  for (const g of res?.guides ?? []) {
    const [x1, y1, x2, y2] = g.axis === 'x' ? [g.pos, g.from - 8, g.pos, g.to + 8] : [g.from - 8, g.pos, g.to + 8, g.pos];
    parts.push(`<line class="guide ${g.kind}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
  }
  for (const m of res?.gaps ?? []) {
    const [x1, y1, x2, y2] = m.axis === 'x' ? [m.a, m.at, m.b, m.at] : [m.at, m.a, m.at, m.b];
    parts.push(`<line class="gap" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text class="gapLabel" style="font-size:${11 / scale}px" x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 5 / scale}">${Math.round(Math.abs(m.b - m.a))}</text>`);
  }
  if (lockAxis && grab) { const r = rectOf(grab.el); parts.push(lockAxis === 'x' ? `<line class="lock" x1="-9999" y1="${r.y + r.h / 2}" x2="99999" y2="${r.y + r.h / 2}"/>` : `<line class="lock" x1="${r.x + r.w / 2}" y1="-9999" x2="${r.x + r.w / 2}" y2="99999"/>`); }
  guides.innerHTML = parts.join('');
}

// ---------- persistence + undo
let saveTimer = 0;
/** updatedAt of the saved edits version this editor has seen (its own save, or Claude's). */
let knownVersion = '';
function persist() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    if (!snapName) return;
    await pullClaudeEdits(); // don't overwrite edits Claude saved since the last check
    const d = editsDoc(); knownVersion = d.updatedAt;
    backend.putEdits(snapName, d).catch(e => status('Could not save edits: ' + e.message));
  }, 300);
}
function editsDoc() { return { snapshot: snapName, url: snap?.url, updatedAt: new Date().toISOString(), source: 'editor', edits: describeEdits() }; }
/** Edits Claude writes through MCP (apply_edits) show up live, as undoable steps. */
let pulling = false;
async function pullClaudeEdits() {
  if (backend.kind !== 'server' || !snapName || !doc || grab || pulling) return;
  pulling = true;
  try {
    const name = snapName;
    const d = await api<{ edits?: Edit[]; updatedAt?: string; source?: string }>('/api/edits/' + encodeURIComponent(name)).catch(() => null);
    if (!d || name !== snapName || d.source !== 'claude' || !d.updatedAt || d.updatedAt === knownVersion) return;
    knownVersion = d.updatedAt;
    const incoming = new Map((d.edits ?? []).filter(e => e && typeof e.id === 'number').map(e => [e.id, e]));
    let n = 0;
    for (const id of new Set([...store.all().map(e => e.id), ...incoming.keys()])) {
      const before = store.get(id); const i = incoming.get(id);
      const after: Edit = i ? { id, tx: i.tx || 0, ty: i.ty || 0, w: i.w, h: i.h, hidden: i.hidden, k: i.k } : { id, tx: 0, ty: 0 };
      if (sameEdit(before, { ...after, hidden: !!after.hidden || undefined })) continue;
      store.commit(before, after); n++;
      const el = byId(id); if (el) applyEdit(el, store.get(id), doc.defaultView!);
    }
    if (n) { drawSelection(); status(`Claude made ${n} edit${n > 1 ? 's' : ''}. Ctrl+Z undoes them one by one.`); persist(); }
  } finally { pulling = false; }
}
setInterval(() => { pullClaudeEdits().catch(() => {}); }, 1000);
function describeEdits() {
  return store.all().map(e => {
    const el = byId(e.id); const orig = snap?.elements.find(x => x.id === e.id);
    const fs = el ? parseFloat(el.ownerDocument.defaultView!.getComputedStyle(el).fontSize) : NaN;
    const font = e.k && isFinite(fs) ? { fontSizeBefore: fs, fontSizeAfter: Math.round(fs * e.k * 10) / 10 } : {};
    return { ...e, ...font, tag: el?.tagName.toLowerCase(), label: orig?.label, before: orig && { x: orig.x, y: orig.y, w: orig.w, h: orig.h }, after: el ? rectOf(el) : undefined };
  });
}
function undoRedo(kind: 'undo' | 'redo') {
  const e = kind === 'undo' ? store.undo() : store.redo(); if (!e || !doc) return;
  const el = byId(e.id); if (el) { applyEdit(el, e, doc.defaultView!); select(el); }
  persist(); drawSelection();
}

// ---------- mouse
let mouseDown = false;
ov.addEventListener('pointerdown', e => { if (e.button !== 0) return; ov.setPointerCapture(e.pointerId); mouseDown = true; down(e.clientX, e.clientY, 'mouse'); });
ov.addEventListener('pointermove', e => { if (mouseDown) move(e.clientX, e.clientY, 'mouse'); else hover(e.clientX, e.clientY); });
ov.addEventListener('pointerup', e => { mouseDown = false; up('mouse', { x: e.clientX, y: e.clientY }); });
ov.addEventListener('pointerleave', () => { if (!mouseDown) { hovered = null; drawSelection(); } });
ov.addEventListener('dblclick', () => selectParent());
stage.addEventListener('scroll', () => { if (grab) return; hover(hoverAt.x, hoverAt.y); });
addEventListener('keydown', e => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'Shift') { shiftDown = true; engine.forceFine = true; }
  if (e.key === 'Alt') { altDown = true; e.preventDefault(); }
  if (e.key === 'Control' || e.key === 'Meta') ctrlDown = true;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { undoRedo(e.shiftKey ? 'redo' : 'undo'); e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { undoRedo('redo'); e.preventDefault(); return; }
  if (e.key === '[' || e.key === 'Escape') selectParent();
  if (e.key === ']') selectChild();
  if (e.key.toLowerCase() === 'h' && selected) hideSelected();
  const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
  if (d && selected && doc) {
    const m = e.shiftKey ? 10 : 1; const before = store.get(idOf(selected));
    const after = { ...before, tx: before.tx + d[0] * m, ty: before.ty + d[1] * m };
    applyEdit(selected, after, doc.defaultView!); store.commit(before, after); persist(); drawSelection(); e.preventDefault();
  }
});
addEventListener('keyup', e => { if (e.key === 'Shift') { shiftDown = false; engine.forceFine = false; } if (e.key === 'Alt') altDown = false; if (e.key === 'Control' || e.key === 'Meta') ctrlDown = false; });
addEventListener('blur', () => { altDown = shiftDown = ctrlDown = false; engine.forceFine = false; });
function hideSelected() {
  if (!selected || !doc) return; const before = store.get(idOf(selected)); const after = { ...before, hidden: !before.hidden };
  applyEdit(selected, after, doc.defaultView!); store.commit(before, after); persist(); drawSelection();
}

// ---------- hands
let provider: InputProvider | null = null;
let calib: { phase: 'open' | 'closed'; samples: CalibrationSample[]; open?: CalibrationSample[]; until: number } | null = null;
let barTarget: HTMLElement | null = null; // a toolbar button the hand pointer is over
let frames = 0, fpsT = performance.now(), fps = 0;
const canvas = $<HTMLCanvasElement>('overlay'); const ctx = canvas.getContext('2d')!;
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

function uiButtonAt(x: number, y: number): HTMLElement | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const b = el?.closest('button, select') as HTMLElement | null;
  return b && !(b as HTMLButtonElement).disabled ? b : null;
}
function onFrame(f: HandFrame) {
  frames++; if (f.t - fpsT > 1000) { fps = (frames * 1000) / (f.t - fpsT); frames = 0; fpsT = f.t; }
  drawLandmarks(f);
  if (calib) { stepCalibration(f); return; }
  const s = engine.update(f); handFine = s.fine;
  for (const ev of s.events) {
    if (ev.type === 'down') {
      const b = uiButtonAt(ev.x, ev.y); // point and pinch on toolbar buttons
      if (b) { b.click(); continue; }
      down(ev.x, ev.y, 'hand');
    } else if (ev.type === 'move') move(ev.x, ev.y, 'hand');
    else if (ev.type === 'up') {
      const dragged = grab?.src === 'hand' && grab.moved;
      up('hand', ev);
      if (ev.reason === 'lost' && dragged) status('Lost sight of your hand, so the element stays where you left it. Ctrl+Z undoes the move.');
    } else if (ev.type === 'scale') scaleBy(ev.scale!);
    else if (ev.type === 'scale-end') scaleEnd();
  }
  if (s.phase === 'hover') {
    hover(s.x, s.y);
    const b = uiButtonAt(s.x, s.y);
    if (b !== barTarget) { barTarget?.classList.remove('handHover'); b?.classList.add('handHover'); barTarget = b; }
    autoScrollHover(s.y, f.t);
  }
  ring.style.display = f.hands.length || s.phase === 'drag' ? 'flex' : 'none';
  ring.style.transform = `translate(${s.x}px, ${s.y}px)`;
  ring.className = [s.phase === 'drag' ? 'drag' : '', s.fine ? 'fine' : '', s.frozen ? 'frozen' : ''].join(' ');
  ringFill.style.transform = `scale(${s.phase === 'drag' ? 0.35 : s.progress * 0.8})`;
  $('hud').textContent = `${fps.toFixed(0)} fps · ${s.phase}${s.fine ? ' · FINE' : ''}`;
}
// hovering the hand near the top/bottom of the page for a moment scrolls it
let edgeSince = 0;
function autoScrollHover(y: number, t: number) {
  const r = stage.getBoundingClientRect(), edge = 50;
  const near = y < r.top + edge ? -1 : y > r.bottom - edge ? 1 : 0;
  if (!near) { edgeSince = 0; return; }
  if (!edgeSince) edgeSince = t;
  if (t - edgeSince > 350) stage.scrollTop += near * 14;
}
function drawLandmarks(f: HandFrame) {
  if (canvas.width !== 400) { canvas.width = 400; canvas.height = 225; }
  ctx.clearRect(0, 0, 400, 225);
  for (const h of f.hands) {
    ctx.strokeStyle = h.handedness === engine.s.pointerHand ? '#ff8a5c' : '#7fb0ff'; ctx.lineWidth = 2;
    for (const [a, b] of BONES) { ctx.beginPath(); ctx.moveTo(h.image[a].x * 400, h.image[a].y * 225); ctx.lineTo(h.image[b].x * 400, h.image[b].y * 225); ctx.stroke(); }
  }
}
$('camBtn').onclick = async () => {
  if (provider) { provider.stop(); provider = null; $('camBtn').textContent = 'Start camera'; ring.style.display = 'none'; $('preview').style.display = 'none'; return; }
  status('Starting camera… allow camera access if the browser asks (first load downloads the hand model, ~8 MB)');
  try {
    const p = new MediaPipeProvider(); await p.start(onFrame); provider = p;
    const v = $<HTMLVideoElement>('video'); v.srcObject = p.video.srcObject; v.play();
    $('preview').style.display = 'block'; $('camBtn').textContent = 'Stop camera'; $<HTMLButtonElement>('calBtn').disabled = false;
    status('Hands on. Point and pinch to grab; pinch toolbar buttons to press them.');
  } catch (e: any) { status('Could not start the camera: ' + (e?.message ?? e)); }
};
const CAL_MS = 2200;
$('calBtn').onclick = () => { calib = { phase: 'open', samples: [], until: performance.now() + CAL_MS + 800 }; $('calib').hidden = false; showCalib(); };
function showCalib() {
  if (!calib) return;
  $('calibTitle').textContent = calib.phase === 'open' ? 'Step 1 of 2: open hand' : 'Step 2 of 2: pinch';
  $('calibText').textContent = calib.phase === 'open' ? 'Hold your hand open, relaxed and still.' : 'Touch thumb and index together and hold still.';
}
function stepCalibration(f: HandFrame) {
  if (!calib) return;
  const left = calib.until - f.t;
  $('calibBar').style.width = `${Math.max(0, Math.min(100, 100 - (left / CAL_MS) * 100))}%`;
  if (left < CAL_MS) { const s = sampleFrame(f, engine.s.pointerHand, innerWidth, innerHeight); if (s) calib.samples.push(s); }
  if (left > 0) return;
  if (calib.phase === 'open') { calib = { phase: 'closed', samples: [], open: calib.samples, until: f.t + CAL_MS + 800 }; showCalib(); return; }
  try { const res = computeCalibration(calib.open!, calib.samples, engine.s); engine.applySettings(res); localStorage.setItem(KEY, JSON.stringify(engine.s)); status('Calibrated.'); }
  catch (e: any) { status(e.message); }
  calib = null; $('calib').hidden = true;
}

// ---------- toolbar
$('captureForm').addEventListener('submit', async e => {
  e.preventDefault(); const url = $<HTMLInputElement>('url').value.trim(); if (!url) return;
  const btn = $<HTMLButtonElement>('captureBtn'); btn.disabled = true; status(`Capturing ${url}… (opens it in Chrome in the background; big pages take ~20s)`);
  try { const r = await api<{ name: string; elements: number }>('/api/capture', { method: 'POST', body: JSON.stringify({ url, width: 1440, height: 900 }) }); await refreshList(r.name); await open(r.name); }
  catch (err: any) { status('Capture failed: ' + err.message); }
  finally { btn.disabled = false; }
});
let loginOpen = false;
$('loginBtn').onclick = async () => {
  const btn = $<HTMLButtonElement>('loginBtn');
  try {
    if (!loginOpen) {
      const url = $<HTMLInputElement>('url').value.trim(); if (!url) { status('Type the URL first.'); return; }
      await api('/api/capture/open', { method: 'POST', body: JSON.stringify({ url, width: 1440, height: 900 }) });
      loginOpen = true; btn.textContent = 'Capture that window'; btn.classList.add('on');
      status('A Chrome window opened. Sign in and go to the page you want, then press "Capture that window".');
    } else {
      status('Capturing the page in that window…');
      const r = await api<{ name: string }>('/api/capture/take', { method: 'POST', body: '{}' });
      await api('/api/capture/close', { method: 'POST', body: '{}' }).catch(() => {});
      loginOpen = false; btn.textContent = 'Sign in first…'; btn.classList.remove('on');
      await refreshList(r.name); await open(r.name);
    }
  } catch (err: any) { status('Failed: ' + err.message); loginOpen = false; btn.textContent = 'Sign in first…'; btn.classList.remove('on'); }
};
$<HTMLSelectElement>('snapshots').onchange = e => { const v = (e.target as HTMLSelectElement).value; if (v) open(v).catch(err => status(err.message)); };
$('parentBtn').onclick = () => selectParent();
$('hideBtn').onclick = () => hideSelected();
$('undoBtn').onclick = () => undoRedo('undo');
$('redoBtn').onclick = () => undoRedo('redo');
$('resetBtn').onclick = () => {
  if (!doc || !store.size) return;
  for (const e of store.all()) { const el = byId(e.id); if (el) applyEdit(el, { id: e.id, tx: 0, ty: 0 }, doc.defaultView!); }
  store.reset([]); persist(); drawSelection(); status('All edits removed.');
};
const syncToggles = () => { $('snapBtn').classList.toggle('on', editorSettings.snap.enabled); $('lockBtn').classList.toggle('on', editorSettings.lock.enabled); };
$('snapBtn').onclick = () => { editorSettings.snap.enabled = !editorSettings.snap.enabled; saveEditor(); syncToggles(); };
$('lockBtn').onclick = () => { editorSettings.lock.enabled = !editorSettings.lock.enabled; saveEditor(); syncToggles(); };
function download(name: string, text: string, type: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('exportBtn').onclick = () => {
  if (!doc) return; const clone = doc.documentElement.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-md-id]').forEach(el => { el.removeAttribute('data-md-id'); el.removeAttribute('data-md-orig-style'); el.removeAttribute('data-md-edited'); });
  download(`${snapName}-edited.html`, '<!doctype html>\n' + clone.outerHTML, 'text/html');
};
$('editsBtn').onclick = () => download(`${snapName}.edits.json`, JSON.stringify({ snapshot: snapName, url: snap?.url, edits: describeEdits() }, null, 2), 'application/json');

$('claudeBtn').onclick = async () => {
  if (!snap) return;
  const md = handoffMarkdown(buildHandoff(snap, { snapshot: snapName, updatedAt: new Date().toISOString(), source: 'editor', edits: describeEdits() }, snapName));
  try { await navigator.clipboard.writeText(md); status(`Copied ${store.size} change${store.size === 1 ? '' : 's'} for Claude. Paste them into Claude in your project to turn them into code.`); }
  catch { download(`${snapName}-changes.md`, md, 'text/markdown'); status('Clipboard blocked, so the changes were downloaded as a Markdown file instead.'); }
};
// ---------- browser extension mode: no capture server; pages arrive from the toolbar button
if (backend.kind === 'local') {
  $('captureForm').hidden = true; $('loginBtn').hidden = true; $('sendBtn').hidden = false;
  document.querySelectorAll<HTMLAnchorElement>('#bar a[href="/"]').forEach(a => { a.href = 'editor.html'; }); // no app home inside the extension
  $('empty').querySelector('p')!.textContent = 'Open any page (signed-in pages and localhost work too) and click the Manual Design button in the toolbar, or press Alt+Shift+D. The page stays in this browser until you press Save to Manual Design.';
  status('Pick a saved page, or use "Design this page" on any tab. Mouse works right away; Start camera for hands.');
  // one click grants the optional "read site stylesheets" access (needs the click's user gesture)
  $('sheetsBtn').onclick = () => {
    chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] }).then(ok => {
      status(ok ? 'Allowed. Go back to the page and click Design this page again for an exact copy.' : 'Not allowed: stylesheets from other domains will stay uncopied.');
      if (ok) $('sheetsBtn').hidden = true;
    }).catch(e => status(e.message));
  };
  $('sendBtn').onclick = async () => {
    if (!snap) { status('Open a page first.'); return; }
    const server = getServer();
    // permission prompts need the click's user gesture, so ask before anything slow
    if (!(await requestServerAccess(server).catch(() => false))) { status(`Not saved: access to ${server} was not allowed.`); return; }
    const btn = $<HTMLButtonElement>('sendBtn'); btn.disabled = true; status(`Saving to ${server}…`);
    try { const r = await sendToApp(snap, editsDoc(), server); status(`Saved to Manual Design. Opening ${r.editorUrl}`); window.open(r.editorUrl, '_blank'); }
    catch (e: any) { status('Save failed: ' + e.message + ' (change the address in the extension\'s options)'); }
    finally { btn.disabled = false; }
  };
}

syncToggles();
// cloud mode has no shared snapshot list and no local sign-in window (the extension covers that)
(backend.kind === 'server' ? api<{ mode: string }>('/api/config').catch(() => ({ mode: 'local' })) : Promise.resolve({ mode: 'local' })).then(cfg => {
  const cloud = cfg.mode === 'cloud';
  if (cloud) { $('loginBtn').hidden = true; $('snapshots').hidden = true; }
  return cloud ? undefined : refreshList();
}).then(() => { const p = new URLSearchParams(location.search), q = p.get('capture') ?? p.get('s'); if (q) open(q).catch(e => status(e.message)); });
(window as any).__md = { open, store, backend, editsDoc, sendToApp, get snap() { return snap; }, get doc() { return doc; }, down, move, up, scaleBy, scaleEnd }; // test hook
export type { GestureState };
