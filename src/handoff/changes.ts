/**
 * Edits -> code handoff. Turns the raw edits made in the editor (translate / size / scale / hide per
 * element) into design changes Claude can implement in the site's real source code:
 *
 *  - how to find each element in the codebase (id, classes, text, opening tag, ancestor path)
 *  - what changed, in plain words and numbers (moved 40px right, font-size 16px -> 20px)
 *  - the design intent behind it (new alignments, gaps to neighbours, reordering among siblings,
 *    moving into a different section), so the code can use real layout instead of transforms
 *  - a literal CSS fallback that reproduces the edit exactly
 *
 * Pure: works from the snapshot JSON and the edits JSON, in Node or the browser.
 */
import type { CapturedElement } from '../capture/flatten';

export interface Rect { x: number; y: number; w: number; h: number }

/** One saved edit, as the editor (or Claude through MCP) writes it. */
export interface SavedEdit {
  id: number; tx: number; ty: number; w?: number; h?: number; hidden?: boolean; k?: number;
  tag?: string; label?: string; before?: Rect; after?: Rect;
  fontSizeBefore?: number; fontSizeAfter?: number;
}
export interface EditsDoc {
  snapshot?: string; url?: string; updatedAt?: string;
  /** Who wrote this version: the editor (mouse / hands) or Claude through MCP. */
  source?: 'editor' | 'claude';
  edits: SavedEdit[];
}
export interface SnapshotLike {
  url: string; title: string; capturedAt: string; viewport: { w: number; h: number };
  html: string; elements: CapturedElement[];
}

export interface ElementRef {
  id: number; tag: string;
  /** Best-effort CSS selector, anchored on the nearest ancestor with an id. May match several elements. */
  selector: string;
  htmlId?: string; classes: string[];
  /** Visible text (or alt / aria-label) to search the source for. */
  text?: string;
  /** The element's opening tag as captured (data-md-* attributes removed), trimmed to 240 chars. */
  openingTag: string;
  /** Ancestors, outermost first, e.g. ["main", "section#pricing", "div.cards"]. */
  path: string[];
}
type Brief = { id: number; name: string };
type Edge = 'left' | 'right' | 'centerX' | 'top' | 'bottom' | 'centerY';

export interface DesignChange {
  element: ElementRef;
  /** One sentence describing the change and its intent. */
  summary: string;
  moved?: { dx: number; dy: number };
  resized?: { from: { w: number; h: number }; to: { w: number; h: number } };
  textScaled?: { factor: number; fontSizeBefore?: number; fontSizeAfter?: number };
  hidden?: true;
  before: Rect; after: Rect;
  /** Alignments that are new after the change (they didn't hold before). */
  alignedWith: { edge: Edge; with: Brief }[];
  /** Distance to the nearest element on each side after the change (and before, for comparison). */
  gaps: Partial<Record<'above' | 'below' | 'left' | 'right', { px: number; was?: number; to: Brief }>>;
  /** The element now comes before/after a different sibling in its parent's visual order. */
  reordered?: { nowAfter?: Brief; nowBefore?: Brief };
  /** Elements it now overlaps that it didn't before (often a sign the code should make room instead). */
  overlaps?: Brief[];
  /** The element was dragged out of its parent and now sits inside a different section. */
  movedInto?: { from: Brief; to: Brief };
  /** Literal CSS that reproduces the edit exactly on top of the original styles. */
  css: Record<string, string>;
}

export interface Handoff {
  page: { url: string; title: string; capturedAt: string; viewport: { w: number; h: number } };
  snapshot?: string; updatedAt?: string; editedBy?: 'editor' | 'claude';
  changes: DesignChange[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const TOL = 1;

// ---------- element info from the snapshot HTML

const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The captured opening tag of an element, found by its data-md-id attribute. */
export function openingTagFor(html: string, id: number): string {
  const at = html.indexOf(`data-md-id="${id}"`); if (at < 0) return '';
  const start = html.lastIndexOf('<', at); const end = html.indexOf('>', at);
  if (start < 0 || end < 0) return '';
  return html.slice(start, end + 1).replace(/\s+data-md-[a-z-]+="[^"]*"/g, '').replace(/\s+/g, ' ');
}
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`, 'i')); return m ? unesc(m[1]) : undefined; };

export class PageIndex {
  readonly byId = new Map<number, CapturedElement>();
  readonly children = new Map<number | null, CapturedElement[]>();
  private tags = new Map<number, string>();
  constructor(readonly snap: SnapshotLike) {
    for (const e of snap.elements) {
      this.byId.set(e.id, e);
      const list = this.children.get(e.parent) ?? []; list.push(e); this.children.set(e.parent, list);
    }
  }
  tagOf(id: number) { let t = this.tags.get(id); if (t === undefined) { t = openingTagFor(this.snap.html, id); this.tags.set(id, t); } return t; }
  /** "section#pricing" / "a.btn.btn-primary" */
  short(id: number): string {
    const el = this.byId.get(id); const t = this.tagOf(id);
    const tag = el?.tag ?? t.match(/^<([a-z0-9-]+)/i)?.[1]?.toLowerCase() ?? 'element';
    const hid = attr(t, 'id'); if (hid) return `${tag}#${cssIdent(hid)}`;
    const cls = classesOf(t).slice(0, 2).map(cssIdent);
    return tag + cls.map(c => '.' + c).join('');
  }
  /** Human name used in sentences: `h2 “Pricing”` or `div.card`. */
  name(id: number): string {
    const el = this.byId.get(id); const text = el?.label && !looksLikeClass(el.label, this.tagOf(id)) ? el.label : '';
    return text ? `${el!.tag} “${trimText(text, 40)}”` : this.short(id);
  }
  brief(id: number): Brief { return { id, name: this.name(id) }; }
  ancestors(id: number): number[] {
    const out: number[] = []; let p = this.byId.get(id)?.parent ?? null;
    while (p !== null && out.length < 50) { out.push(p); p = this.byId.get(p)?.parent ?? null; }
    return out; // nearest first
  }
  ref(id: number): ElementRef {
    const el = this.byId.get(id); const t = this.tagOf(id);
    const anc = this.ancestors(id);
    const withId = anc.find(a => attr(this.tagOf(a), 'id'));
    const own = this.short(id);
    const selector = attr(t, 'id') ? own.slice(own.indexOf('#')) : withId !== undefined ? `#${cssIdent(attr(this.tagOf(withId), 'id')!)} ${own}` : own;
    const text = el?.label && !looksLikeClass(el.label, t) ? el.label : attr(t, 'alt') ?? attr(t, 'aria-label') ?? undefined;
    return {
      id, tag: el?.tag ?? 'element', selector, htmlId: attr(t, 'id'), classes: classesOf(t), text,
      openingTag: t.length > 240 ? t.slice(0, 237) + '…' : t,
      path: anc.slice(0, 4).reverse().map(a => this.short(a)),
    };
  }
}
const classesOf = (tag: string) => (attr(tag, 'class') ?? '').split(/\s+/).filter(Boolean);
const cssIdent = (s: string) => s.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
const trimText = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
/** flatten.ts falls back to the first class name as the label; don't present that as text. */
const looksLikeClass = (label: string, tag: string) => classesOf(tag)[0] === label;

// ---------- geometry after edits

function editedRects(idx: PageIndex, edits: Map<number, SavedEdit>) {
  const cache = new Map<number, Rect>();
  /** Where an element shows on the edited page: its own edit plus every edited ancestor's. */
  const rectOf = (id: number): Rect | undefined => {
    const hit = cache.get(id); if (hit) return hit;
    const el = idx.byId.get(id); if (!el) return undefined;
    let r: Rect = { x: el.x, y: el.y, w: el.w, h: el.h };
    const own = edits.get(id);
    if (own) {
      if (own.after) r = { ...own.after };
      else { const k = own.k ?? 1; r = { x: el.x + own.tx, y: el.y + own.ty, w: (own.w ?? el.w) * k, h: (own.h ?? el.h) * k }; }
    }
    // ancestors' translate / scale move this element too (the editor's "after" already includes them)
    if (!own?.after) {
      for (const a of idx.ancestors(id)) {
        const e = edits.get(a); const ae = idx.byId.get(a); if (!e || !ae) continue;
        const k = e.k ?? 1;
        r = { x: ae.x + (r.x - ae.x) * k + e.tx, y: ae.y + (r.y - ae.y) * k + e.ty, w: r.w * k, h: r.h * k };
      }
    }
    cache.set(id, r); return r;
  };
  return rectOf;
}

const edgeVal = (r: Rect, e: Edge) => e === 'left' ? r.x : e === 'right' ? r.x + r.w : e === 'centerX' ? r.x + r.w / 2 : e === 'top' ? r.y : e === 'bottom' ? r.y + r.h : r.y + r.h / 2;
const contains = (o: Rect, i: Rect) => i.x >= o.x - TOL && i.y >= o.y - TOL && i.x + i.w <= o.x + o.w + TOL && i.y + i.h <= o.y + o.h + TOL;
const overlapX = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 2;
const overlapY = (a: Rect, b: Rect) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 2;
const overlapArea = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** Gap from rect to other on one side, or null if other isn't on that side. */
function gapTo(rect: Rect, r: Rect, which: 'above' | 'below' | 'left' | 'right'): number | null {
  if (which === 'above' && overlapX(r, rect) && r.y + r.h <= rect.y + TOL) return rect.y - (r.y + r.h);
  if (which === 'below' && overlapX(r, rect) && r.y >= rect.y + rect.h - TOL) return r.y - (rect.y + rect.h);
  if (which === 'left' && overlapY(r, rect) && r.x + r.w <= rect.x + TOL) return rect.x - (r.x + r.w);
  if (which === 'right' && overlapY(r, rect) && r.x >= rect.x + rect.w - TOL) return r.x - (rect.x + rect.w);
  return null;
}

// ---------- the handoff

export function buildHandoff(snap: SnapshotLike, doc: EditsDoc, snapshotName?: string): Handoff {
  const idx = new PageIndex(snap);
  const edits = new Map(doc.edits.filter(e => idx.byId.has(e.id)).map(e => [e.id, e]));
  const after = editedRects(idx, edits);
  const before = (id: number): Rect => { const e = idx.byId.get(id)!; return { x: e.x, y: e.y, w: e.w, h: e.h }; };
  const hidden = new Set([...edits.values()].filter(e => e.hidden).map(e => e.id));

  const changes: DesignChange[] = [];
  // outer elements first, then page order, so a moved section reads before its moved children
  const ordered = [...edits.values()].sort((a, b) => idx.ancestors(a.id).length - idx.ancestors(b.id).length || before(a.id).y - before(b.id).y);
  for (const e of ordered) {
    const el = idx.byId.get(e.id)!;
    const anc = new Set(idx.ancestors(e.id));
    const isDesc = (id: number) => idx.ancestors(id).includes(e.id);
    const b = before(e.id), a = after(e.id)!;
    // every other visible element is a reference (not this one, not its own content, not hidden ones)
    const others = snap.elements.filter(o => o.id !== e.id && !hidden.has(o.id) && !isDesc(o.id) && o.w * o.h > 4);

    const ch: DesignChange = { element: idx.ref(e.id), summary: '', before: round(b), after: round(a), alignedWith: [], gaps: {}, css: {} };
    if (e.tx || e.ty) ch.moved = { dx: r1(e.tx), dy: r1(e.ty) };
    if (e.w !== undefined || e.h !== undefined) ch.resized = { from: { w: r1(b.w), h: r1(b.h) }, to: { w: r1(e.w ?? b.w), h: r1(e.h ?? b.h) } };
    if (e.k !== undefined && e.k !== 1) ch.textScaled = { factor: r1(e.k * 100) / 100, fontSizeBefore: e.fontSizeBefore, fontSizeAfter: e.fontSizeAfter };
    if (e.hidden) ch.hidden = true;
    ch.css = literalCss(e);

    if (!e.hidden && (ch.moved || ch.resized || ch.textScaled)) {
      // new alignments: per edge, the nearest element that lines up now but didn't before
      for (const edge of ['left', 'centerX', 'right', 'top', 'centerY', 'bottom'] as Edge[]) {
        const horizontal = edge === 'left' || edge === 'right' || edge === 'centerX';
        let best: { id: number; d: number } | null = null;
        for (const o of others) {
          if (anc.has(o.id) && edge.startsWith('center')) continue; // "centred in its own container" is reported below
          const ra = after(o.id)!, rb = before(o.id);
          const same = (r: Rect, s: Rect) => Math.abs(edgeVal(r, edge) - edgeVal(s, edge)) <= TOL;
          if (!same(a, ra) || same(b, rb)) continue;
          const d = horizontal ? Math.abs((ra.y + ra.h / 2) - (a.y + a.h / 2)) : Math.abs((ra.x + ra.w / 2) - (a.x + a.w / 2));
          const score = d + (o.label ? 0 : 200) + (anc.has(o.id) ? 400 : 0);
          if (!best || score < best.d) best = { id: o.id, d: score };
        }
        if (best) ch.alignedWith.push({ edge, with: idx.brief(best.id) });
      }
      ch.alignedWith = dedupeAlignments(ch.alignedWith);

      // gaps to the nearest neighbour on each side (ignoring its own ancestors, which contain it)
      const sideGap = (rect: Rect, which: 'above' | 'below' | 'left' | 'right', exclude?: number) => {
        let best: { id: number; px: number } | null = null;
        for (const o of others) {
          if (anc.has(o.id) || o.id === exclude) continue;
          const r = rect === a ? after(o.id)! : before(o.id);
          if (contains(r, rect) || contains(rect, r)) continue;
          let px: number | null = null;
          if (which === 'above' && overlapX(r, rect) && r.y + r.h <= rect.y + TOL) px = rect.y - (r.y + r.h);
          if (which === 'below' && overlapX(r, rect) && r.y >= rect.y + rect.h - TOL) px = r.y - (rect.y + rect.h);
          if (which === 'left' && overlapY(r, rect) && r.x + r.w <= rect.x + TOL) px = rect.x - (r.x + r.w);
          if (which === 'right' && overlapY(r, rect) && r.x >= rect.x + rect.w - TOL) px = r.x - (rect.x + rect.w);
          if (px !== null && (!best || px < best.px - 0.01 || (Math.abs(px - best.px) < 0.01 && !idx.byId.get(best.id)!.label && o.label))) best = { id: o.id, px };
        }
        return best;
      };
      for (const side of ['above', 'below', 'left', 'right'] as const) {
        const now = sideGap(a, side); if (!now) continue;
        // "was" compares with the same neighbour, and only if it was on that side before too
        const was = gapTo(b, before(now.id), side);
        ch.gaps[side] = { px: r1(Math.max(0, now.px)), ...(was !== null ? { was: r1(Math.max(0, was)) } : {}), to: idx.brief(now.id) };
      }

      // new overlaps: elements it now covers (or is covered by) that it didn't touch before
      const hits: { id: number; area: number }[] = [];
      for (const o of others) {
        if (anc.has(o.id)) continue;
        const ra = after(o.id)!, rb = before(o.id);
        if (contains(ra, a) || contains(a, ra)) continue;
        const area = overlapArea(a, ra);
        if (area < 4 || overlapArea(b, rb) >= 4) continue;
        // when both elements were edited, report the overlap only on the one whose change caused it
        if (edits.has(o.id) && overlapArea(a, rb) < 4) continue;
        hits.push({ id: o.id, area: area + (o.label ? 1e6 : 0) });
      }
      // keep the outermost overlapped elements (not their children too)
      const top = hits.sort((p, q) => q.area - p.area).filter((h, _, all) => !all.some(o => o.id !== h.id && idx.ancestors(h.id).includes(o.id)));
      if (top.length) ch.overlaps = top.slice(0, 3).map(h => idx.brief(h.id));

      // visual order among siblings (same parent): did it move past one?
      const sibs = (idx.children.get(el.parent) ?? []).filter(s => !hidden.has(s.id) || s.id === e.id);
      if (sibs.length > 1) {
        const order = (rect: (id: number) => Rect) => [...sibs].sort((p, q) => { const rp = rect(p.id), rq = rect(q.id); return Math.abs(rp.y - rq.y) > 4 ? rp.y - rq.y : rp.x - rq.x; }).map(s => s.id);
        const ob = order(before), oa = order(id => after(id)!);
        const ib = ob.indexOf(e.id), ia = oa.indexOf(e.id);
        if (ib !== ia) {
          ch.reordered = {};
          if (ia > 0) ch.reordered.nowAfter = idx.brief(oa[ia - 1]);
          if (ia < oa.length - 1) ch.reordered.nowBefore = idx.brief(oa[ia + 1]);
        }
      }

      // dragged into a different section: smallest unmoved element that now contains it, if it isn't an ancestor
      if (ch.moved) {
        const smallest = (rect: Rect, rectOf: (id: number) => Rect) => {
          let best: { id: number; area: number } | null = null;
          for (const o of others) { const r = rectOf(o.id); const area = r.w * r.h; if (area > rect.w * rect.h && contains(r, rect) && (!best || area < best.area)) best = { id: o.id, area }; }
          return best?.id;
        };
        const to = smallest(a, id => after(id)!);
        if (to !== undefined && !anc.has(to)) {
          // report the section it entered and the closest ancestor it left
          const from = idx.ancestors(e.id).find(p => !idx.ancestors(to).includes(p) && p !== to && !contains(after(p)!, a)) ?? el.parent;
          if (from !== null && from !== undefined) ch.movedInto = { from: idx.brief(from), to: idx.brief(to) };
        }
      }
    }
    ch.summary = sentence(idx, e, ch);
    changes.push(ch);
  }
  return {
    page: { url: snap.url, title: snap.title, capturedAt: snap.capturedAt, viewport: snap.viewport },
    snapshot: snapshotName ?? doc.snapshot, updatedAt: doc.updatedAt, editedBy: doc.source, changes,
  };
}

const round = (r: Rect): Rect => ({ x: r1(r.x), y: r1(r.y), w: r1(r.w), h: r1(r.h) });

function dedupeAlignments(list: { edge: Edge; with: Brief }[]) {
  // keep at most one horizontal and one vertical alignment, preferring edges over centres
  const pick = (edges: Edge[]) => edges.map(ed => list.find(x => x.edge === ed)).find(Boolean);
  return [pick(['left', 'right', 'centerX']), pick(['top', 'bottom', 'centerY'])].filter(Boolean) as { edge: Edge; with: Brief }[];
}

export function literalCss(e: SavedEdit): Record<string, string> {
  const css: Record<string, string> = {};
  if (e.hidden) { css.visibility = 'hidden'; return css; }
  if (e.tx || e.ty) css.translate = `${r1(e.tx)}px ${r1(e.ty)}px`;
  if (e.w !== undefined) css.width = `${r1(e.w)}px`;
  if (e.h !== undefined) css.height = `${r1(e.h)}px`;
  if (e.w !== undefined || e.h !== undefined) css['box-sizing'] = 'border-box';
  if (e.k !== undefined && e.k !== 1) {
    if (e.fontSizeAfter) css['font-size'] = `${e.fontSizeAfter}px`;
    else { css.scale = String(r1(e.k * 100) / 100); css['transform-origin'] = '0 0'; }
  }
  return css;
}

const EDGE_WORDS: Record<Edge, string> = { left: 'left edge', right: 'right edge', centerX: 'horizontal centre', top: 'top edge', bottom: 'bottom edge', centerY: 'vertical centre' };

function sentence(idx: PageIndex, e: SavedEdit, ch: DesignChange): string {
  const who = idx.name(e.id);
  if (ch.hidden) return `Remove ${who} from the page (in the editor its space was kept; delete the element if the gap should close).`;
  const parts: string[] = [];
  if (ch.moved) {
    const { dx, dy } = ch.moved; const bits: string[] = [];
    if (dx) bits.push(`${Math.abs(dx)}px ${dx > 0 ? 'right' : 'left'}`);
    if (dy) bits.push(`${Math.abs(dy)}px ${dy > 0 ? 'down' : 'up'}`);
    parts.push(`Move ${who} ${bits.join(' and ')}`);
  }
  if (ch.resized) parts.push(`${parts.length ? 'resize it' : `Resize ${who}`} from ${ch.resized.from.w}×${ch.resized.from.h} to ${ch.resized.to.w}×${ch.resized.to.h}px`);
  if (ch.textScaled) {
    const t = ch.textScaled;
    const fs = t.fontSizeBefore && t.fontSizeAfter ? ` (font-size ${t.fontSizeBefore}px → ${t.fontSizeAfter}px)` : '';
    parts.push(`${parts.length ? 'scale it' : `Scale ${who}`} ${t.factor}×${fs}`);
  }
  let s = parts.join(', ');
  const why: string[] = [];
  if (ch.movedInto) why.push(`it moves out of ${ch.movedInto.from.name} into ${ch.movedInto.to.name}`);
  if (ch.reordered) why.push(ch.reordered.nowAfter ? `it now comes after ${ch.reordered.nowAfter.name}` : `it now comes before ${ch.reordered.nowBefore!.name}`);
  for (const al of ch.alignedWith) why.push(`its ${EDGE_WORDS[al.edge]} lines up with ${al.with.name}`);
  if (why.length) s += `; ${why.join(', and ')}`;
  if (ch.overlaps) s += `. It now overlaps ${names(ch.overlaps)}, so the surrounding layout probably needs to make room`;
  return s + '.';
}

// ---------- markdown for Claude

export function handoffMarkdown(h: Handoff): string {
  const L: string[] = [];
  L.push(`# Design changes for ${h.page.title || h.page.url}`, '');
  L.push(`Page: ${h.page.url} (captured ${h.page.capturedAt}, ${h.page.viewport.w}×${h.page.viewport.h} viewport)` + (h.updatedAt ? `. Last edited ${h.updatedAt}${h.editedBy ? ` by the ${h.editedBy === 'claude' ? 'MCP client' : 'user in the editor'}` : ''}.` : '.'));
  if (!h.changes.length) { L.push('', 'No edits yet. Ask the user to make changes in the editor, then call get_design_changes again.'); return L.join('\n'); }
  L.push('',
    'These edits were made visually on a static copy of the page, where nothing reflows. To apply them to the real site:',
    '1. Find each element in the source with its text, id, classes or opening tag (the selector is a hint, not guaranteed unique).',
    '2. Implement the **intent** with real layout (spacing, flex/grid order, alignment, font-size, moving the markup into another section) rather than transforms, so the result stays responsive.',
    '3. Use the "Exact CSS" line only as a fallback that reproduces the edit literally at this viewport width.',
    '4. Changes are listed outer elements first; a child\'s numbers are relative to where its moved parent puts it.', '');
  h.changes.forEach((c, i) => {
    const el = c.element;
    L.push(`## ${i + 1}. ${c.summary}`, '');
    L.push(`- **Element:** \`${el.selector}\`${el.text ? ` with text “${trimText(el.text, 80)}”` : ''}`);
    if (el.path.length) L.push(`- **Inside:** ${el.path.map(p => `\`${p}\``).join(' › ')}`);
    L.push(`- **Opening tag:** \`${el.openingTag.replace(/`/g, "'")}\``);
    if (!c.hidden) L.push(`- **Box:** ${fmtRect(c.before)} → ${fmtRect(c.after)}`);
    if (c.textScaled?.fontSizeBefore) L.push(`- **Font size:** ${c.textScaled.fontSizeBefore}px → ${c.textScaled.fontSizeAfter}px`);
    const gaps = Object.entries(c.gaps).map(([side, g]) => `${g!.px}px ${side === 'above' || side === 'below' ? side : 'to the ' + side} (${g!.to.name}${g!.was !== undefined && g!.was !== g!.px ? `, was ${g!.was}px` : ''})`);
    if (gaps.length) L.push(`- **Spacing now:** ${gaps.join('; ')}`);
    if (c.reordered) L.push(`- **Order:** now ${c.reordered.nowAfter ? `after ${c.reordered.nowAfter.name}` : ''}${c.reordered.nowAfter && c.reordered.nowBefore ? ' and ' : ''}${c.reordered.nowBefore ? `before ${c.reordered.nowBefore.name}` : ''} among its siblings`);
    if (c.overlaps) L.push(`- **Overlaps now:** ${names(c.overlaps)} (didn't before). Make room for it in the layout rather than letting it cover ${c.overlaps.length > 1 ? 'them' : 'it'}.`);
    if (c.movedInto) L.push(`- **Section:** moved out of ${c.movedInto.from.name} into ${c.movedInto.to.name} (likely means moving the markup)`);
    const css = Object.entries(c.css).map(([k, v]) => `${k}: ${v};`).join(' ');
    if (css) L.push(`- **Exact CSS${c.hidden ? ' (keeps its space, as in the editor)' : ''}:** \`${css}\``);
    L.push('');
  });
  return L.join('\n');
}
/** "div.card, 2× p “Hi”" */
function names(list: Brief[]): string {
  const counts = new Map<string, number>(); for (const b of list) counts.set(b.name, (counts.get(b.name) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${c}× ${n}` : n)).join(', ');
}
const fmtRect = (r: Rect) => `${r.w}×${r.h} at (${r.x}, ${r.y})`;
