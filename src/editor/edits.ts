/** Per-element layout edits on a captured page: translate + optional fixed size + hidden. No reflow. */
export interface Edit {
  id: number;
  tx: number;
  ty: number;
  w?: number;
  h?: number;
  hidden?: boolean;
  /** Uniform scale of the element and its content (text grows with it). Anchored top-left. */
  k?: number;
}

const blank = (id: number): Edit => ({ id, tx: 0, ty: 0 });

export function isIdentity(e: Edit): boolean {
  return !e.tx && !e.ty && e.w === undefined && e.h === undefined && !e.hidden && (e.k === undefined || e.k === 1);
}

export function sameEdit(a: Edit, b: Edit): boolean {
  return a.id === b.id && a.tx === b.tx && a.ty === b.ty && a.w === b.w && a.h === b.h && !!a.hidden === !!b.hidden && (a.k ?? 1) === (b.k ?? 1);
}

function clean(e: Edit): Edit {
  const out: Edit = { id: e.id, tx: e.tx || 0, ty: e.ty || 0 };
  if (e.w !== undefined) out.w = e.w;
  if (e.h !== undefined) out.h = e.h;
  if (e.hidden) out.hidden = true;
  if (e.k !== undefined && e.k !== 1) out.k = e.k;
  return out;
}

/** Current edit per element plus an undo/redo history of (before, after) pairs. */
export class EditStore {
  private map = new Map<number, Edit>();
  private undoStack: Array<[Edit, Edit]> = [];
  private redoStack: Array<[Edit, Edit]> = [];
  constructor(private limit = 500) {}

  reset(edits: Edit[]): void {
    this.map.clear(); this.undoStack = []; this.redoStack = [];
    for (const e of edits) if (e && typeof e.id === 'number') this.set(clean(e));
  }
  get size(): number { return this.map.size; }
  all(): Edit[] { return [...this.map.values()].map(e => ({ ...e })); }
  get(id: number): Edit { const e = this.map.get(id); return e ? { ...e } : blank(id); }

  /** Set the live value without touching history (used while dragging). */
  preview(e: Edit): void { this.set(clean(e)); }

  /** Record a finished change. */
  commit(before: Edit, after: Edit): void {
    const b = clean(before), a = clean(after);
    this.set(a);
    if (sameEdit(b, a)) return;
    this.undoStack.push([b, a]);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }
  undo(): Edit | null {
    const step = this.undoStack.pop(); if (!step) return null;
    this.redoStack.push(step); this.set(step[0]); return { ...step[0] };
  }
  redo(): Edit | null {
    const step = this.redoStack.pop(); if (!step) return null;
    this.undoStack.push(step); this.set(step[1]); return { ...step[1] };
  }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  private set(e: Edit): void { if (isIdentity(e)) this.map.delete(e.id); else this.map.set(e.id, e); }
}

const ORIG = 'data-md-orig-style';

/** Apply an edit to a live element. An identity edit restores the element's original inline style. */
export function applyEdit(el: HTMLElement, e: Edit, win: Window): void {
  if (!el.hasAttribute(ORIG)) el.setAttribute(ORIG, el.getAttribute('style') ?? '');
  const orig = el.getAttribute(ORIG) ?? '';
  if (isIdentity(e)) {
    if (orig) el.setAttribute('style', orig); else el.removeAttribute('style');
    el.removeAttribute('data-md-edited');
    return;
  }
  el.setAttribute('style', orig);
  const s = el.style;
  s.setProperty('transition', 'none', 'important');
  const cs = win.getComputedStyle(el);
  const inline = cs.display === 'inline', sized = e.w !== undefined || e.h !== undefined || (e.k !== undefined && e.k !== 1);
  if (inline && !sized && cs.position === 'static') {
    // translate/scale don't apply to inline boxes; a relative offset moves them without changing how text wraps
    s.setProperty('position', 'relative', 'important'); s.setProperty('left', `${e.tx}px`, 'important'); s.setProperty('top', `${e.ty}px`, 'important');
  } else {
    if (inline) s.setProperty('display', 'inline-block', 'important');
    s.setProperty('translate', `${e.tx}px ${e.ty}px`, 'important');
  }
  if (e.w !== undefined || e.h !== undefined) {
    s.setProperty('box-sizing', 'border-box', 'important');
    if (e.w !== undefined) { s.setProperty('width', `${e.w}px`, 'important'); s.setProperty('min-width', '0', 'important'); s.setProperty('max-width', 'none', 'important'); }
    if (e.h !== undefined) { s.setProperty('height', `${e.h}px`, 'important'); s.setProperty('min-height', '0', 'important'); s.setProperty('max-height', 'none', 'important'); }
  }
  if (e.k !== undefined && e.k !== 1) { s.setProperty('scale', String(e.k), 'important'); s.setProperty('transform-origin', '0 0', 'important'); }
  if (e.hidden) s.setProperty('visibility', 'hidden', 'important');
  el.setAttribute('data-md-edited', '');
}
